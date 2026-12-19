# Design Técnico — Fundação de Dados Dinâmicos, Orquestrador Multimodelo e Data Lake R2 (`aresta_backend`)

> **Referência normativa**: `PEA-0017` (`aresta_api/peas/PEA-0017-fundacao-previsao-climatica-multimodelo.md` e `aresta_api/peas/anexos/PEA-0017-anexo-tecnico.md`), contratos compilados em `aresta_api` (`proto/generated/ts/dinamico.ts`, `openapi/generated/ts/clima_dinamico.ts`, `openapi/generated/ts/clima.ts`) e `aresta_backend/AGENTS.md`.

## Contexto e Arquitetura Geral

A Edge Function `sincronizar-clima-picos` (agendada via `pg_cron` em `3-59/10 * * * *`) passa a operar como orquestrador único, declarativo e resiliente dentro do orçamento da Edge Function (`2 s` CPU / `256 MB` RAM):

```mermaid
flowchart TD
    Cron["pg_cron 10 min (:03..:53)"] --> Auth["Validar POST + Bearer + Credenciais R2 (Fail-Fast)"]
    Auth --> CheckInIni["Sentry Crons: in_progress"]
    CheckInIni --> CarregarEstado["Ler indice.binarypb + estado_orquestrador_clima"]
    CarregarEstado --> TempoReal["Coleta Tempo Real (CEMADEN + RainViewer + Incendios com cache 58m)"]
    TempoReal --> Planejador["Registro Declarativo + Slots + Backoff + Guarda Orcamento"]
    Planejador --> Previsoes["Previsoes (6 Open-Meteo + Met Norway) + Alertas INMET"]
    Planejador --> Pardig["PARDIG-NRT Zarr v3 + zstd (<= 2 quadros/tick sequenciais)"]
    Previsoes --> Montador["Montador Protobuf (IndiceDinamico + PrevisaoPicoDetalhada)"]
    TempoReal --> Montador
    Montador --> R2Pub["R2 Publico (SigV4 RFC 3986): previsoes alteradas -> indice.binarypb"]
    TempoReal --> DualWrite["Temporario PEA-0017: rotacionar_estado_clima_picos + historico_chuva_picos"]
    Previsoes --> Buffer["Acumular buffer_historico_clima_diario (data_utc > ultima_data_arquivada_utc)"]
    TempoReal --> Buffer
    Pardig --> Buffer
    Buffer --> Flush["Listar data_utc -> purgar >7d -> arquivar 1 dia por vez (.json.gz)"]
    Flush --> PersistirEstado["Persistir estado_orquestrador_clima + Sentry Saude + Check-in ok/error"]
    R2Pub --> PersistirEstado
    DualWrite --> PersistirEstado
```

## Decisões Arquiteturais

### 1. Contratos Canônicos (`aresta_api`) e Fronteira Zero-Duplicação
- Todos os tipos e serializadores binários de borda vêm diretamente de `../../../aresta_api/proto/generated/ts/dinamico.ts`.
- Todos os tipos do Data Lake histórico e rotas dinâmicas vêm diretamente de `../../../aresta_api/openapi/generated/ts/clima_dinamico.ts`.
- Validação de credenciais R2 (`R2_DINAMICO_ACCOUNT_ID`, `R2_DINAMICO_ACCESS_KEY_ID`, `R2_DINAMICO_SECRET_ACCESS_KEY`): executada **após** a validação de método (`405`) e autenticação (`401`), emitindo `relatarErroSentry` + check-in `error` no Sentry Crons antes de responder `HTTP 500` (Fail-Fast observável mesmo quando o `pg_cron` ignora o status HTTP).

### 2. Persistência Privada no Supabase (`20261219000000_estado_orquestrador_e_buffer_clima.sql`)
Ambas as tabelas têm `ENABLE ROW LEVEL SECURITY`, **zero** políticas para `anon`/`authenticated`, `REVOKE ALL FROM PUBLIC, anon, authenticated` e `GRANT SELECT, INSERT, UPDATE, DELETE TO service_role`:

1. **`public.estado_orquestrador_clima`** (linha única `chave = 'principal'`, ~`1,5–2 MB` fixos):
   - `chave TEXT PRIMARY KEY CHECK (chave = 'principal')`
   - `ultima_atualizacao_por_fonte JSONB NOT NULL DEFAULT '{}'::jsonb` (`Record<string, string>` ISO-8601 UTC da última coleta válida)
   - `ultimo_quadro_pardig_utc TIMESTAMPTZ` (último quadro de 15 min processado ou pulado)
   - `ultima_data_arquivada_utc TEXT` (`YYYY-MM-DD`, marca imutável do último dia UTC fechado no R2 privado — bloqueia recriação/sobrescrita de dias `<= ultima_data_arquivada_utc`)
   - `backoff_por_fonte JSONB NOT NULL DEFAULT '{}'::jsonb` (`{ falhas_consecutivas, proximo_retry_em, ultimo_erro }`)
   - `saude_fontes JSONB NOT NULL DEFAULT '{}'::jsonb` (estado consolidado das fontes com `verificado_em`, `ultima_coleta_valida_em` e carimbos internos `[alerta_sentry_em=...]`)
   - `cache_met_norway_por_pico JSONB NOT NULL DEFAULT '{}'::jsonb` (`{ expires_em, last_modified }`)
   - `cache_estado_tempo_real JSONB NOT NULL DEFAULT '{}'::jsonb` (último snapshot válido de `bolhas_incendio`, `bolhas_chuva`, `chuva_24h_por_pico`, `picos_sob_radar` — preserva `bolhas_incendio` durante os 50 min entre execuções de `58 min` de `nasa_firms_inpe` e mantém o último mapa válido se `cemaden`/`rainviewer` entrarem em backoff)
   - `estado_picos JSONB NOT NULL DEFAULT '{}'::jsonb` (por `pico_id`: `{ checksum_sha256_previsao_publicado, atualizado_em, alertas_atualizados_em, series_por_fonte, alertas_inmet }`)
   - `atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()`

2. **`public.buffer_historico_clima_diario`** (1 linha por `data_utc TEXT PRIMARY KEY` formato `YYYY-MM-DD`, `< 5 MB/dia`):
   - `data_utc TEXT PRIMARY KEY CHECK (data_utc ~ '^\d{4}-\d{2}-\d{2}$')`
   - `picos_coordenadas JSONB NOT NULL DEFAULT '[]'::jsonb`
   - `rodadas JSONB NOT NULL DEFAULT '[]'::jsonb`
   - `ticks_tempo_real JSONB NOT NULL DEFAULT '[]'::jsonb`
   - `quadros_pardig JSONB NOT NULL DEFAULT '[]'::jsonb`
   - `alertas_inmet JSONB NOT NULL DEFAULT '[]'::jsonb`
   - `atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()`

3. **RPCs transacionais** (`EXECUTE` exclusivo de `service_role`, `SECURITY DEFINER SET search_path = public`):
   - `salvar_estado_orquestrador_clima(...)`: upsert atômico da linha `'principal'`.
   - `acumular_buffer_historico_clima_diario(p_data_utc, p_picos_coordenadas, p_rodadas, p_ticks_tempo_real, p_quadros_pardig, p_alertas_inmet)`:
     - Sobrescreve `picos_coordenadas` quando não vazio (nunca duplica);
     - Deduplica `quadros_pardig` por `quadro_utc`;
     - Deduplica `alertas_inmet` por `id_aviso` (mantendo a entrada mais recente em caso de retificação);
     - Deduplica `rodadas` por `(fonte_id, rodada_modelo_utc)` quando `rodada_modelo_utc` for não vazio, ou por `(fonte_id, coletado_em)` caso contrário;
     - Anexa `ticks_tempo_real` deduplicando por `coletado_em`.
   - `remover_buffer_historico_clima_diario(p_datas_utc TEXT[])`: purga atômica das datas confirmadas ou excedentes acima de 7 dias.

### 3. Registro Declarativo, Escalonamento por Slots, Continuidade de Saúde e Guarda de Orçamento (`registro_fontes_clima.ts`)

| `fonte_id` | Categoria | `nome_fonte` | Ciclo (min) | Resolução nativa (h) | Slot preferencial |
|---|---|---|---|---|---|
| `cemaden` | `MEDICAO_TEMPO_REAL` | `CEMADEN Pluviômetros` | `9` | `0` | Todos (`0..5`) |
| `rainviewer` | `MEDICAO_TEMPO_REAL` | `RainViewer Radar Doppler` | `9` | `0` | Todos (`0..5`) |
| `nasa_firms_inpe` | `MEDICAO_TEMPO_REAL` | `NASA FIRMS / INPE Queimadas` | `58` | `0` | `1` (ou vencido) |
| `pardig` | `MEDICAO_COM_ATRASO` | `Google DeepMind PARDIG-NRT` | `0` (contínuo) | `0` | Todos (`0..5`) |
| `inmet_avisos` | `ALERTA_OFICIAL` | `INMET Avisos Meteorológicos` | `28` | `0` | Todos (`0..5`) |
| `open_meteo_ecmwf_ifs` | `PREVISAO` | `ECMWF IFS 0.25°` | `358` | `3` | `0` |
| `open_meteo_ecmwf_aifs` | `PREVISAO` | `ECMWF AIFS 0.25°` | `358` | `6` | `1` |
| `open_meteo_gfs` | `PREVISAO` | `NOAA GFS Seamless` | `358` | `1` | `2` |
| `open_meteo_icon` | `PREVISAO` | `DWD ICON Global` | `358` | `1` | `3` |
| `open_meteo_ukmo` | `PREVISAO` | `UK Met Office Global 10 km` | `358` | `1` | `4` |
| `met_norway` | `PREVISAO` | `MET Norway Locationforecast` | `358` | `1` | `5` |
| `open_meteo_gem` | `PREVISAO` | `CMC GEM Global` | `718` | `3` | `4` (ou vencido) |

- **Seleção por tick**:
  - Slot atual `slot = Math.floor(agora.getUTCMinutes() / 10)` (`0..5`).
  - Fontes em backoff (`agoraMs < Date.parse(proximo_retry_em)`) são puladas preservando seu último dado válido em cache (`estado_picos` ou `cache_estado_tempo_real`).
  - Para `PREVISAO`, elegíveis: fontes vencidas com `slotPreferencial === slot` ou em atraso severo (nunca coletadas ou atraso `>= cicloMinutos + 60 min`), ordenadas por maior atraso e limitadas a `MAX_FONTES_PREVISAO_POR_TICK = 2`.
  - **Backoff exponencial**: na falha `k`, `atrasoMin = Math.min(60, 10 * 2^(k - 1))` (`10, 20, 40, 60 min`). No sucesso, remove entrada de backoff.
  - **Guarda de orçamento (`GuardaOrcamentoExecucao`)**: verifica `agoraWallClock() - inicioMs < limiteWallClockMs` (padrão `90_000 ms`, abaixo do timeout de `120 s` do `pg_cron`) antes de cada fonte/dia de arquivamento. Ao estourar, interrompe novas coletas, reporta evento `warning` ao Sentry e segue para publicação e persistência do que já foi obtido.
- **Continuidade de `saude_fontes` entre ticks**:
  - `RegistroSaudeFontes` passa a suportar `registrarParcialPreservado(fonte, verificadoEmIso, detalhe)` (além dos existentes `registrarSucessoPreservado` e `registrarFalhaPreservada`).
  - Antes de rodar `reportarTransicoesSaudeSentry`, o orquestrador propaga para `saude` o estado preservado de todas as fontes do registro que **não** foram executadas no tick atual (por frescor, slot ou backoff), mantendo intactos `status`, `verificado_em` e eventuais carimbos `[alerta_sentry_em=...]` / `[falhas_consecutivas=...]`. Assim, nenhuma fonte de 1h/6h/12h desaparece do `IndiceDinamico.saude_fontes` nem dispara re-alertas falsos no Sentry.
  - As chaves de saúde de tempo real preservam compatibilidade com o `aresta_app` (`radar_rainviewer`, `cemaden_pluviometros`, `historico_cemaden`) e também consolidam os `fonte_id` canônicos da PEA-0017 (`cemaden`, `rainviewer`, `nasa_firms_inpe`, `pardig`, `inmet_avisos`, `open_meteo_*`, `met_norway`, `publicacao_r2_dinamico`, `arquivamento_r2_historico`).
  - Ao serializar `SaudeFonteDinamica` no Protobuf público, `detalhe` sempre passa por `limparCarimboAlertaSentry` para nunca vazar marcadores internos `[alerta_sentry_em=...]` para clientes finais.

### 4. Coletores Modulares e Fidelidade aos Endpoints Reais

1. **`coletor_previsao_open_meteo.ts`**:
   - Faz 1 requisição HTTP por pico (`latitude`, `longitude`, `elevation` quando `altimetriaExistente[pico.id]?.cota_m` disponível, `models=<modelo>`, `hourly=...`, `forecast_hours=120`, `timezone=GMT`) com concorrência limitada (`<= 6`).
   - `rodada_modelo_utc`: mantido como `""` (vazio explícito, pois a API `/v1/forecast` do Open-Meteo não publica timestamp de inicialização da rodada — proibido sintetizar horário fictício sob o Princípio XI); `nome_fonte` e `resolucao_nativa_horas` vêm da tabela canônica do registro.
   - Normaliza `hourly.time[0]` (`"YYYY-MM-DDTHH:MM"` → `"YYYY-MM-DDTHH:MM:00Z"`).
   - Variáveis com 100% dos valores `null`/ausentes têm a chave omitida do objeto `SeriePrevisaoHistoricoR2` (`[]` no Protobuf). Lacunas pontuais permanecem `null`.
   - **Falhas parciais vs bloqueio de cota**: se `HTTP 429` ou `HTTP 403`, aborta imediatamente o restante dos picos da fonte e ativa backoff exponencial. Se `1..N-1` picos falharem por timeout/5xx, preserva o cache individual de cada pico falho e registra a fonte como `parcial`; se `N/N` falharem, registra `falha` + backoff.

2. **`coletor_previsao_met_norway.ts`**:
   - Envia `User-Agent: ArestaClimb/1.0 (+https://arestaclimb.com)` obrigatório; trunca `lat`/`lon` a 4 casas decimais (`toFixed(4)`) e envia `altitude` inteira quando disponível em `altimetriaExistente[pico.id]`.
   - Verifica `cache_met_norway_por_pico[pico.id]?.expires_em` antes da rede; se vigente e houver série em cache, pula HTTP sem degradar saúde.
   - Envia `If-Modified-Since` com `last_modified`; em `HTTP 304`, atualiza `expires_em` e preserva a série vigente (mantendo `coletado_em` original para não invalidar o SHA-256).
   - Em `HTTP 200`, usa `properties.meta.updated_at` como `rodada_modelo_utc`, `resolucao_nativa_horas = 1`, converte `wind_speed` e `wind_speed_of_gust` de `m/s` para `km/h` (`× 3,6`), extrai `next_1_hours.details.precipitation_amount` (e `next_6_hours.details.precipitation_amount` exatamente no marco de 6 h além da janela horária, preservando `null` nas horas intermediárias) e **omite integralmente** variáveis cujos 120 pontos sejam 100% `null`.
   - Trata `HTTP 429`/`403` com aborto imediato + backoff e falhas parciais de subconjunto de picos como `parcial` preservando o cache individual.

3. **`coletor_alertas_inmet.ts`**:
   - Consulta `https://apiprevmet3.inmet.gov.br/avisos/ativos` (`{ hoje?: [...], futuro?: [...] }`).
   - Descarta imediatamente o campo `icone` (PNG Base64 grande), filtra avisos com `encerrado === true` ou `fim_utc <= agora`, e deduplica retificações por `String(aviso.id_aviso ?? aviso.id)` priorizando o maior `(id_sequencia, id)`.
   - Mapeia os campos reais verificados:
     - `evento`: `String(aviso.descricao ?? "").trim()` (ex.: `"Tempestade"`, `"Chuvas Intensas"`).
     - `descricao`: `Array.isArray(aviso.instrucoes) ? aviso.instrucoes.join(" ").trim() : ""`.
     - `riscos`: `Array.isArray(aviso.riscos) ? aviso.riscos.map(String) : []`.
     - `inicio_utc` / `fim_utc`: analisa `inicio`/`fim` (`"YYYY-MM-DD HH:MM"`, fuso `-03:00`) ou fallback para `data_inicio.slice(0, 10)` + `hora_inicio` (`-03:00`) convertendo para ISO-8601 UTC.
     - `nivel`: `"Perigo Potencial"` → `PERIGO_POTENCIAL`, `"Perigo"` → `PERIGO`, `"Grande Perigo"` → `GRANDE_PERIGO`.
   - Analisa `poligono` (JSON string ou objeto GeoJSON `Polygon`/`MultiPolygon`), avaliando anel externo (`ring[0]`) e excluindo furos internos (`ring[1..k]`) com `pontoEmPoligono` de `geometria_contornos.ts`.

4. **`coletor_pardig_zarr.ts`**:
   - Dataset público verificado em `https://storage.googleapis.com/pardig_1/NRT/zarr/2026_to_present/`.
   - Calcula próximos quadros de 15 min UTC a partir de `ultimo_quadro_pardig_utc + 15 min` (ou boot inicial: `floor15m(agora - 6 h)`), estritamente **sequencial** e limitado a `MAX_QUADROS_PARDIG_POR_TICK = 2`.
   - Verifica `HEAD .../<stamp>/success`:
     - `200`: baixa `.../<stamp>/predictions.zarr/precipitation/c/0/0`, descomprime com `fzstd.decompress`, valida `buf.byteLength === 1801 * 3600 * 4` e lê obrigatoriamente com `new DataView(buf.buffer, buf.byteOffset, buf.byteLength)` (evitando bug de `byteOffset = 12` do `fzstd`), usando `idxLat = clamp(round((lat + 90) * 10), 0, 1800)` e `idxLon = round((((lon % 360) + 360) % 360) * 10) % 3600`. Converte `m h**-1` para acumulado de 15 min em `mm` (`valor * 250`, arredondado a 4 casas; `NaN` ou `< 0` → `null`). Libera referência ao buffer antes do quadro seguinte.
     - `404` dentro de `<= 12 h`: quadro ainda não publicado → interrompe loop normalmente.
     - `404` com idade `> 12 h`: lacuna permanente detectada → avança o ponteiro sobre a lacuna (até 2 passos por tick), registra `pardig` como `parcial` em `saude_fontes` e emite alerta explícito ao Sentry (eliminando deadlock eterno).

5. **Observações por pico de CEMADEN e RainViewer para o Data Lake**:
   - `pluviometros_cemaden.ts` expõe `ultimos10mMm` e `acumulado1hBrutoMm` (`number | null`) em `EstacaoPluviometricaCemaden`.
   - `fusao_contornos_chuva.ts` aceita opcionalmente `observacoesRadarPorPico` preenchido a partir dos tiles já decodificados para cada pico: quando `coberto === false`, grava `taxa_mm_h: null` (nunca `0`); quando o pico não está sob bolha com `fonte_deslocamento === "radar"`, grava `deslocamento_rumo_graus: null` e `deslocamento_kmh: null`.

### 5. Publicação R2 (SigV4 RFC 3986), Protobuf, Consenso e Confirmação de SHA-256
- **`publicador_r2_sigv4.ts`** + **`publicador_r2_fake.ts`**:
  - Assina `PUT` com AWS SigV4 (`us-east-1`, serviço `s3`) usando exclusivamente Web Crypto API (`crypto.subtle`).
  - Codifica cada segmento do `CanonicalURI` com `codificarSegmentoRfc3986` (`encodeURIComponent(seg).replace(/[!'()*]/g, ...)` — garante `=` → `%3D`, crítico para as chaves `ano=AAAA/mes=MM/dia=DD` do Data Lake).
- **`montador_dinamico_protobuf.ts`**:
  - Resolvedor puro `resolverFusoHorarioPico(pico)`: resolve fuso IANA do pico a partir do prefixo UF de `pico.id` (`br_ac_*` → `America/Rio_Branco`, `br_am_*`/`br_ro_*`/`br_rr_*` → `America/Manaus`, `br_mt_*` → `America/Cuiaba`, `br_ms_*` → `America/Campo_Grande`, `br_fn_*` → `America/Noronha`, padrão `America/Sao_Paulo`).
  - `Chuva24hPicoDinamico`: quando `status !== "medido"`, `mm = Number.NaN`; quando sem estação associada (`distanciaKm === undefined`), `distancia_km = Number.NaN` (alinhado a `dinamico.proto:90`).
  - `ResumoDiaPrevisao` (`D+0..D+4` no fuso local do pico):
    - Para `D+0`, filtra apenas horas com `instanteUtcMs >= truncarParaHoraUtc(agora).getTime()` para que modelos coletados em slots distintos votem sobre a mesma janela restante do dia.
    - Modelo conta em `total_modelos` se tiver ao menos uma leitura finita de `chuva_mm` no dia e vota em `modelos_com_chuva` se acumulado `>= 1,0 mm`. Dias sem dados válidos recebem `Number.NaN`.
  - `PrevisaoPicoDetalhada`:
    - `series` ordenadas por `fonte_id`, `alertas_inmet` ordenados por `id_aviso`.
    - `gerado_em` = maior timestamp entre `[estadoPico.alertas_atualizados_em, ...series.map(s => s.coletado_em)]`, onde `alertas_atualizados_em` só muda quando o vetor normalizado de `AlertaOficialInmet` do pico efetivamente muda (evita 48 invalidações espúrias/dia pelo INMET).
    - `checksum_sha256_previsao` calculado via `crypto.subtle.digest("SHA-256", bytesPrevisao)`.
    - **Confirmação transacional de publicação**: o `PutObject` de `v1/picos/{pico_id}/previsao.binarypb` só é chamado quando `checksumCalculado !== estadoPico.checksum_sha256_previsao_publicado`. Somente após `HTTP 200` confirmado `checksum_sha256_previsao_publicado` é atualizado; em caso de falha, o checksum publicado anterior é mantido em `estado_orquestrador_clima` e em `v1/indice.binarypb`, garantindo retry automático no próximo tick.

### 6. Data Lake Histórico Diário (`arquivador_datalake_r2.ts`)
- **Fluxo livre de OOM (`< 256 MB` RAM)**:
  1. Consulta apenas `SELECT data_utc FROM buffer_historico_clima_diario ORDER BY data_utc ASC` (payload de poucos bytes).
  2. Se o número de datas `< dataUtcAtual` exceder `7`, purga imediatamente os excedentes mais antigos via `remover_buffer_historico_clima_diario` (sem carregar JSONB em memória) e envia evento `error` crítico ao Sentry.
  3. Para cada `data_utc` elegível (`data_utc > ultima_data_arquivada_utc` e `agora >= ${data_utc + 1d}T08:00:00Z`), checando `GuardaOrcamentoExecucao`:
     - Carrega **1 única linha** de `buffer_historico_clima_diario` por vez;
     - Verifica se `quadros_pardig` contém `${data_utc}T23:45:00Z` (ou `23:45:00.000Z`). Se ausente e `agora < ${data_utc + 1d}T12:00:00Z`, aguarda.
     - Se pronto (`08:00+` com `23:45Z` → `pardig_completo: true`) ou no teto rígido (`12:00+` → `pardig_completo: false` + `pardig` marcado `parcial`):
       - Comprime `ArquivoDiarioPrevisoesR2` e `ArquivoDiarioObservacoesR2` (`versao_schema: 1`) com `CompressionStream("gzip")` e envia via `PutObject` SigV4 (RFC 3986) para `aresta-clima-historico`.
       - Somente após `HTTP 200` confirmado em **ambos** os arquivos: purga `data_utc` do buffer, atualiza `ultima_data_arquivada_utc = data_utc` e, quando fechou forçadamente sem `23:45Z`, avança `ultimo_quadro_pardig_utc` para pelo menos `${data_utc}T23:45:00Z` (impedindo sobrescrita destrutiva posterior).

### 7. Sentry Crons (`supabase/functions/compartilhado/sentry_crons.ts`)
- Reutiliza `extrairConfiguracaoDsn` de `relator_sentry.ts` para enviar envelopes `type: "check_in"` (`check_in_id`, `monitor_slug`, `status: "in_progress" | "ok" | "error"`, `duration`, `environment`, `monitor_config` com schedule `3-59/10 * * * *`) sem dependências externas.
- Acompanhado de `sentry_crons_fake.ts` + `sentry_crons_fake_test.ts` + `sentry_crons_test.ts`.
