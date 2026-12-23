# Design: Integração WeatherNext 3 no Data Lake Privado e Horizontes Máximos (`PEA-0035`)

## Context

Veja `proposal.md` para a motivação e governança (`PEA-0035` + Adendo de 2026-12-23, contrato `aresta-climb/aresta_api#38`).

A Edge Function `supabase/functions/sincronizar-clima-picos/` roda a cada 10 minutos (`3-59/10 * * * *`) sob teto de `256 MB` de RAM, `2.000 ms` de CPU ativa (guarda preventiva em `1.400 ms`) e `150 s` de wall-clock (guarda em `90 s`). O banco gratuito do Supabase tem teto de `500 MB` em disco e `5 GB/mês` de egress.

### Orçamento Recalculado de Recursos (32 picos, 8 modelos no horizonte máximo)
- **Volume de valores/dia no buffer privado:** WeatherNext 3 (`4 × 32 × 22 × 360 + 20 × 32 × 22 × 48 ≈ 1,7 M` valores) + 6 modelos Open-Meteo (`~2,8 M` valores) + MET Norway (`~0,3 M` valores) ≈ `~4,8 M` valores/dia.
- **Impacto da política de arredondamento:** sem arredondamento (`K - 273.15` gera floats de 17 dígitos), um dia cru chegaria a `~45 MB`; com arredondamento fixo por unidade (`2` casas em `°C` e `km/h`, `4` casas em `mm/h`, `1` casa em `°`, `%`, `W/m²`, `hPa`), um dia inteiro fica em **`~25–30 MB` JSONB** no Postgres (~`175–210 MB` no pior caso de retenção de emergência de 7 dias, ainda com folga `< 45%` nos `500 MB`) e **`~2,5–3,5 MB/dia` gzip** no R2 privado (`~0,9–1,3 GB/ano`, `< 13%` dos `10 GB` gratuitos).
- **Pico de RAM e CPU no fechamento diário:** serialização em streaming chunk-a-chunk direto para `CompressionStream("gzip")` elimina as cópias extras de `JSON.stringify` (`~30 MB` string + `~30 MB` buffer UTF-8), mantendo folga dentro dos `256 MB` de RAM; validado por teste de recurso com dia sintético em tamanho real (32 picos × 8 modelos).
- **Egress Postgres entre `08:00` e `11:59 UTC`:** pré-checagem pelos ponteiros (`ultimoQuadroPardigUtc` e `ultimoInitWeatherNextUtc`) antes de chamar `carregarDia` zera as `~24` recargas diárias desnecessárias de `~30 MB` (~`720 MB/dia` economizados quando WeatherNext ainda está pendente ou sem credencial).

## Goals / Non-Goals

**Goals:**
- Modularizar a integração WeatherNext 3 em bibliotecas puras e testadas (`1:1`): `autenticacao_google_jwt.ts`, `cliente_bigquery_rest.ts`, `filtro_paises_restritos.ts`, `coletor_previsao_weathernext.ts` + Fake determinístico testado `cliente_bigquery_fake.ts`.
- Garantir barreira por **lista de permissão** (`exposicao === "PUBLICO_DINAMICO"`) em três camadas + recorte interno em `120 h` no montador público e em `estado_picos`.
- Garantir confirmação transacional de ponteiros (`ultimo_init_weathernext_utc` e `ultimo_quadro_pardig_utc`) **somente após** `acumular_buffer_historico_clima_diario` bem-sucedido, eliminando risco de perda silenciosa de rodadas/quadros.
- Eliminar churn de TOAST em `acumular_buffer_historico_clima_diario` via migração cirúrgica de curto-circuito para arrays de entrada vazios.

**Non-Goals:**
- Exposição de dados meteorológicos do WeatherNext 3 no app móvel ou em `dinamico.arestaclimb.com`.
- Transform Rule / Worker de geo-exclusão na Cloudflare (apenas referência futura no Anexo §5.2).
- Alterações em `aresta_app`, `aresta_db`, `proto/dinamico.proto` ou schema de colunas das tabelas do Supabase.

## Decisions

### 1. Arquitetura modular *Library-First* + Fake Determinístico (`AGENTS.md` II e V)
- **`autenticacao_google_jwt.ts`:** faz parse/validação da chave JSON da Service Account (`client_email`, `private_key`, `token_uri`), importa PKCS#8 via `crypto.subtle.importKey("pkcs8", ...)`, assina JWT `RS256` (`RSASSA-PKCS1-v1_5` / `SHA-256`) com escopo `https://www.googleapis.com/auth/bigquery`, troca em `POST token_uri` e mantém cache em memória (`exp - 60 s`, mapa injetável nos testes).
- **`cliente_bigquery_rest.ts`:** encapsula chamadas `POST /bigquery/v2/projects/{projectId}/queries` enviando **sempre** `useLegacySql: false`, `parameterMode: "NAMED"`, `location: "US"`, `jobCreationMode: "JOB_CREATION_REQUIRED"`, e `useQueryCache` explícito (`false` no Passo 1). Trata:
  - Polling limitado por `guardaOrcamento`/`timeoutMs` quando `jobComplete === false` via `GET /queries/{jobId}?location=US`;
  - Paginação integral via `GET /queries/{jobId}?location=US&pageToken=...` até esgotar `pageToken` (validando consistência com `totalRows`);
  - Leitura estrita (INT64 não negativo) de `totalBytesBilled`: `0` se `cacheHit === true`; se ausente na resposta do `/queries`, consulta `GET /jobs/{jobId}?location=US&fields=statistics.query(totalBytesBilled,totalBytesProcessed,cacheHit)`; se ausente junto de `jobId` ou inválido, lança erro Fail-Fast;
  - Parsing seguro de células `f`/`v` (incluindo strings científicas como `"1.0E-5"`, convertendo `"NaN"`/`"Infinity"`/`null` para `null` sem fabricar `0`).
- **`filtro_paises_restritos.ts`:** aplica a dupla camada (prefixos ISO `jp_`, `kr_`, `id_`, `cu_`, `ir_`, `kp_` + caixas geográficas conservadoras do Anexo §4) e deduplica coordenadas na grade `0.1°` (`Math.round(v * 10) / 10`) produzindo `chaveCelula -> pico_id[]` e literal `MULTIPOINT(...)` construído apenas de números finitos validados.
- **`coletor_previsao_weathernext.ts`:** orquestra agenda, janelas (`7h10`/`7h55`), cold-start (`truncarParaHoraUtc(agora - 8h)`), bloqueio `> ultima_data_arquivada_utc`, salto único em atrasos `> 24 h`, Passo 1 (verificando `horizonte_h >= 360` em principais e `>= 48` em intermediárias), Passo 2 (até `2` rodadas do mesmo dia UTC, `FORMAT_TIMESTAMP('%Y-%m-%dT%H:%M:%SZ', t.init_time)`, checagem de completude de cada par célula × rodada marcando `parcial` + Sentry se algum faltar, posicionamento em `f.hours - 1`, `inicio_utc = rodada + 1h`), política de arredondamento e acumulador mensal de cota (`879_609_302_220` bytes = `80%` de `1 TiB`, alerta `warning` deduplicado ao Sentry sem pausar).
- **`cliente_bigquery_fake.ts` (`test-only` + `_test.ts`):** Fake determinístico de OAuth2 + BigQuery utilizável via `fetchFn` ou servidor HTTP local (`http.createServer`), que verifica a assinatura JWT `RS256` contra a chave pública real, exige `useLegacySql: false` + `parameterMode: "NAMED"` + `location: "US"`, codifica respostas em formato `f`/`v` real, e simula `jobComplete: false`, `pageToken`, ausência de `totalBytesBilled`, falhas HTTP e valores sentinela.

### 2. Política Explícita de Arredondamento das 21 Métricas do WeatherNext 3
- Temperatura / ponto de orvalho (`K - 273.15`): `2` casas decimais (`°C`).
- Precipitação / IMERG (`m/h × 1000`): `4` casas decimais (`mm/h`, alinhado ao PARDIG).
- Vento (`m/s × 3.6`): `2` casas decimais (`km/h`, alinhado ao MET Norway).
- Direção do vento (`(atan2(-u, -v) × 180 / π + 360) % 360`): `1` casa decimal (`360 -> 0`; `null` se `u` ou `v` ausente).
- Nuvens (`fração × 100`): `1` casa decimal (`%`).
- Radiação solar (`J/m² ÷ 3600`): `1` casa decimal (`W/m²`).
- Pressão ao nível do mar (`Pa ÷ 100`): `1` casa decimal (`hPa`).

### 3. Barreira por Lista de Permissão (`PUBLICO_DINAMICO`) e Recorte em `120 h`
- Em `montador_dinamico_protobuf.ts`, `validarFontePublicaPermitida(chaveMapa, serie)` verifica:
  1. `chaveMapa === serie.fonte_id`;
  2. `obterDefinicaoFonte(serie.fonte_id)?.exposicao === "PUBLICO_DINAMICO"`.
  Qualquer violação (fonte `PRIVADO_DATALAKE`, fonte não registrada ou chave divergente) lança erro Fail-Fast tanto em `montarPrevisaoPicoDetalhadaBinario` quanto em `calcularResumoDiasPrevisao`.
- `HORIZONTE_PUBLICO_MAX_HORAS = 120` é imposto **internamente** em `converterSerieParaProto` (fatiando todos os vetores para `Math.min(120, serie.horizonte_horas)`), em `calcularResumoDiasPrevisao` e no helper `recortarSerieParaPublicacaoPublica(serie)` usado por `index.ts` antes de gravar `estado_picos`.
- Em `coletor_previsao_met_norway.ts`, `CacheMetNorwayPico` ganha `ultimo_horizonte_horas?: number`, **preservado explicitamente** tanto no branch `HTTP 304` quanto no `HTTP 200`, permitindo detectar `mesmaRodada` com precisão mesmo com `estado_picos` recortado em `120 h`.

### 4. Ordem de Execução em `index.ts`, Propagação Segura de Saúde e Confirmação Transacional de Ponteiros
- A etapa `7b` (`weathernext_3`) executa **após** a publicação pública no R2 (`passo 7`) e **antes** do passo 8 (buffer + arquivamento do Data Lake), protegida por `guardaOrcamento` e `timeoutMs` limitado!
  - **Por quê (S2):** garante que qualquer latência ou timeout do BigQuery jamais atrase a publicação de `v1/indice.binarypb` ou `v1/picos/{pico_id}/previsao.binarypb` para os celulares.
  - **Correção crítica de propagação de saúde (B6):** como `RegistroSaudeFontes.registrar()` só permite piorar status já inseridos na mesma instância (`PESO_STATUS[anterior] >= PESO_STATUS[status]`), o passo 6 (`saude.propagarNaoExecutadas`) **exclui explicitamente `"weathernext_3"`** da lista propagada antes do passo 7. No passo 7, `montarIndiceDinamicoCompleto` recebe uma visão somente-leitura combinando `saude.paraJson()` com `saudeFontesAnterior.weathernext_3` (quando existir), sem jamais mutar `saude`. Em seguida, na etapa `7b`, o coletor registra livremente o novo status (`ok`, `parcial` ou `falha`, permitindo recuperação plena `falha -> ok` e atualização de `verificado_em`), e **somente após `7b`** chama-se `saude.propagarNaoExecutadas(saudeFontesAnterior, ["weathernext_3"])` para cobrir ticks em que `weathernext_3` não rodou (backoff ou guarda de orçamento). Na etapa 10, `reportarTransicoesSaudeSentry` alerta o Sentry imediatamente no mesmo tick e `estadoOrq.saude_fontes` persiste o novo status. O `detalhe` de `saude_fontes["weathernext_3"]` permanece estritamente genérico (nunca inclui corpo de resposta do BigQuery).
- **Alerta de divergência de horizonte no Passo 1 (S15):** se o Passo 1 continuar retornando uma rodada com `horizonte_h < horizonteEsperado` (`360` principais / `48` intermediárias) mais de `1 h` após sua janela oficial (`agora > init + janelaMinima + 1h`), o coletor emite aviso dedicado deduplicado ao Sentry (`fingerprint: ["weathernext-horizonte-menor-que-esperado"]`) antes que eventual expiração de `12 h` a trate como lacuna.
- **Confirmação transacional de ponteiros (B2 + Regra do Escoteiro no PARDIG):**
  - Nem `ultimo_init_weathernext_utc` nem `ultimo_quadro_pardig_utc` são gravados em `estadoOrq` durante a coleta.
  - No passo 8, o orquestrador acumula cada `data_utc` aberta no `buffer_historico_clima_diario`. Somente após o `acumular` de **todas** as datas afetadas por `weathernext_3` (ou descartadas por `<= ultima_data_arquivada_utc`) retornar `HTTP 200` é que `estadoOrq.cache_estado_tempo_real.ultimo_init_weathernext_utc` é avançado. A mesma garantia é aplicada a `estadoOrq.ultimo_quadro_pardig_utc`.
  - Já `bytes_cobrados_bigquery_mes` é sempre atualizado após a consulta ao BigQuery (os bytes já foram faturados pelo Google independentemente de erro posterior no Supabase).

### 5. Otimização Anti-TOAST na RPC SQL, Pré-Checagem no Arquivador e Gzip em Streaming
- **Migração `20261223000000_otimizar_acumular_buffer_clima_vazio.sql`:** mantém assinatura e semântica 100% idênticas de `acumular_buffer_historico_clima_diario`, mas trava a linha sem detoast de `%ROWTYPE` (`SELECT 1 ... FOR UPDATE`), só lê e re-agrega cada coluna JSONB quando `jsonb_array_length(p_...) > 0`, e no `UPDATE` referencia diretamente a coluna da tabela (`CASE WHEN jsonb_array_length(p_rodadas) > 0 THEN v_rodadas ELSE buffer_historico_clima_diario.rodadas END`) para reaproveitar o ponteiro TOAST original sem regravar `~30 MB` nos ~100 ticks/dia sem novas rodadas.
- **Pré-checagem e memoização em `arquivador_datalake_r2.ts`:** recebe `ultimoInitWeatherNextUtc` (além de `ultimoQuadroPardigUtc`) e `datasIncompletasAteTeto` (persistido em `cache_estado_tempo_real.datas_buffer_incompletas_ate_teto`, limpo para datas `<= ultima_data_arquivada_utc`). Quando `abertura08UtcMs <= agoraMs < teto12UtcMs`:
  1. Se `ultimoQuadroPardigUtc` for `null` ou `< ${dataUtc}T23:45:00`, **ou** `ultimoInitWeatherNextUtc` for `null` ou `< ${dataUtc}T23:00:00`, pula `carregarDia(dataUtc)` diretamente (`0` bytes lidos do Postgres).
  2. Se `dataUtc` já consta em `datasIncompletasAteTeto` (já verificado após os ponteiros passarem do fim do dia `D` que alguma lacuna saltada tornou impossível completar `D`), também pula `carregarDia(dataUtc)` até `12:00 UTC`.
  3. Caso contrário carrega `dia`: se após a carga ainda faltar PARDIG `23:45Z` ou alguma das 24 rodadas do WeatherNext 3 (mesmo com ambos os ponteiros já além do fim de `D`), inclui `dataUtc` em `datasIncompletasAteTeto` para evitar recargas de `~30 MB` nos ticks seguintes até `12:00 UTC`.
- **Compressão gzip em streaming (`comprimirArquivoDiarioGzipStreaming`):** escreve o envelope JSON e cada elemento de `rodadas` (ou `ticks_tempo_real` / `quadros_pardig`) incrementalmente via `ReadableStream<Uint8Array>` direto para `CompressionStream("gzip")`, mantendo o pico de memória baixo mesmo com dias de `~30 MB` (validado em teste de recurso com dia sintético de 32 picos × 8 modelos / ~`4,8 M` valores arredondados exigindo aumento de heap `<= 128 MB` e saída `.json.gz` íntegra).

## Risks / Trade-offs

- **[Risco] `saude_fontes["weathernext_3"]` aparecer em `v1/indice.binarypb` com 1 tick (10 min) de defasagem por executar após o passo 7** → **Mitigação:** o alerta no Sentry continua em tempo real (mesmo tick, passo 10), a resposta HTTP JSON do cron já devolve o status atualizado, e a publicação pública para os celulares nunca sofre atraso por latência do BigQuery.
- **[Risco] Estouro de memória no fechamento diário com crescimento do número de picos (32 → 100+)** → **Mitigação:** arredondamento fixo reduz `~45 -> ~25–30 MB`, pré-checagem evita recargas repetidas, streaming gzip elimina cópias duplas de `JSON.stringify`, migração anti-TOAST previne timeouts no buffer, e teste dedicado de recurso valida dia sintético completo.
- **[Risco] Ausência de `GCP_WEATHERNEXT_SA_JSON` após deploy** → **Mitigação:** falha isolada com backoff exponencial + pré-checagem evitando egress no arquivador + fechamento automático às `12:00 UTC` com `weathernext_completo: false`.

## Migration Plan

1. Integrar `aresta-climb/aresta_api#38` na `main` do `aresta_api`.
2. Atualizar o ponteiro do submódulo `aresta_api` no PR do `aresta_backend` para o commit da `main`, tirar o PR de Draft e integrar após aprovação.
3. O workflow `deploy-functions.yml` aplica a migração cirúrgica `20261223000000_otimizar_acumular_buffer_clima_vazio.sql` e faz deploy da Edge Function `sincronizar-clima-picos`.
4. O mantenedor gera a chave JSON da Service Account `aresta-clima@app-escalada-croquis.iam.gserviceaccount.com` no GCP e salva `GCP_WEATHERNEXT_SA_JSON` nos secrets do Supabase.
5. **Rollback:** remover `GCP_WEATHERNEXT_SA_JSON` interrompe isoladamente consultas ao BigQuery sem impacto público; reverter o commit restaura o comportamento anterior com compatibilidade total da RPC SQL.
