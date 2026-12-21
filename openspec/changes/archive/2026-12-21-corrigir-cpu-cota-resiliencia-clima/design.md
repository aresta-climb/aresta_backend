# Design: Corrigir CPU, Cota Open-Meteo e Resiliência do Pipeline Climático

## Context

A função `sincronizar-clima-picos` executa a cada 10 minutos (`3-59/10 * * * *`) no Supabase Edge Runtime (`sa-east-1`, Deno `v2.1.4`, limite rígido de `2.000 ms` de CPU ativa, `256 MB` RAM e `150 s` wall-clock). Logs reais de produção (`function_logs`) comprovaram que a média de CPU por tick está em `1.686 ms` (P95 `1.902 ms`), levando a dois *hard-kills* `HTTP 546 WORKER_RESOURCE_LIMIT / CPUTime` (`2.229 ms` e `2.003 ms`). Em paralelo, `open_meteo_ecmwf_aifs` e `open_meteo_ukmo` sofreram `HTTP 429` em rajadas com `concorrencia = 6` no IP compartilhado de egress do Supabase, e o CEMADEN sofreu timeout no download repetido de `311_24.json` (`2,24 MB`, 144×/dia) com alerta prematuro causado por duplicação da chave `cemaden` vs `cemaden_pluviometros`.

## Goals / Non-Goals

**Goals:**
- Derrubar o consumo de CPU da Edge Function de `~1.686 ms` para `< 800 ms` (margem > 2,5× abaixo do teto fatal de `2.000 ms`).
- Eliminar *hard-kills* silenciosos e travamentos de rede adicionando `AbortSignal.timeout` em 100% dos `fetch()`, guarda preventiva de CPU (`Deno.cpuUsage()` em `1.400 ms`), listener `beforeunload` e auditoria de `net._http_response` (`status >= 500`/`546`/`timed_out`) + tamanho do banco no Sentry.
- Eliminar estouros da fila de concorrência do Open-Meteo migrando para lotes multi-coordenadas sequenciais de até `50` picos (preservando `elevation` individual), separando o slot de `open_meteo_gem`, limitando a `1` fonte Open-Meteo por tick, lendo `reason`/`Retry-After` e adicionando suporte a proxy dedicado (`OPEN_METEO_PROXY_URL` + `OPEN_METEO_PROXY_TOKEN`) com fallback direto + reporte imediato ao Sentry.
- Eliminar downloads repetidos de `2,24 MB` de `311_24.json` via tabela dedicada `public.cache_cadastro_cemaden` (TTL `24 h`, derivado por `hash_picos`, cobrindo automaticamente todas as 27 UFs sem `ENVELOPES_UF` hardcoded, com reuso do cache anterior em falha de renovação reportado ao Sentry) e unificar as chaves de saúde (`cemaden` com `ciclosMinimos = 2` e `rainviewer` consolidado sem duplicatas).
- Corrigir a curva de backoff para margem anti-drift (`9 -> 19 -> 39 -> 59 min`, respeitando `Retry-After`) e impedir o incremento indevido de `falhasConsecutivas` em ticks pulados por backoff.

**Non-Goals:**
- Remoção definitiva da tabela legada `estado_clima_picos` e corte nos contratos `aresta_api`/`aresta_app` (escopo do Bloco 2 — Fase 2 da PEA-0017).
- Criação da pasta `gcp/vm-servicos/`, container Caddy/monitor e workflow de CD para a VM GCP (escopo do Bloco 3).

## Decisions

### 1. Otimização de CPU e Latência
- **Cache de conversão de fuso horário (`montador_dinamico_protobuf.ts`):** criar cache de módulo `Map<string, Intl.DateTimeFormat>` para os formatadores por `fusoIana` e cache por invocação `Map<string, string>` indexado por `${fuso}:${instanteMs}` dentro de `montarIndiceDinamicoCompleto` / `calcularResumoDiasPrevisao`, reduzindo `26.880` instanciações de `Intl.DateTimeFormat` para no máximo `~120` formatações por fuso por tick (`~811 ms -> < 1 ms` CPU).
- **Amostragem pura de `mm/h` na grade (`radar_chuva_rainviewer.ts` + `fusao_contornos_chuva.ts`):** extrair `amostrarTaxaRadarMmHora(mosaico, lat, lon, meioPassoLat, meioPassoLon)` que evita as 5 projeções Mercator de `lerCoberturaRadar` quando apenas a intensidade `mm/h` é usada no loop `136×136` (mantendo `amostrarRadarComCobertura` para os 32 picos).
- **Publicação R2 otimizada (`index.ts` + `publicador_r2_sigv4.ts`):**
  - Rastrear `picosComAlteracaoPrevisao: Set<string>` durante o tick (picos cujas séries de previsão ou alertas INMET foram atualizados, ou cujo `checksum_sha256_previsao_publicado` ainda está vazio). Somente picos desse conjunto passam por `montarPrevisaoPicoDetalhadaBinario`, `serializarPrevisaoPicoParaYaml` e `PutObject`.
  - Paralelizar a publicação dos picos alterados com pool de concorrência limitada (`6` picos por vez), derrubando o wall-clock de ticks de previsão de `~35–40 s` para `~12–16 s`.
  - Em `PublicadorR2SigV4`, cachear a chave derivada `kAssinatura` (`Map<string, Uint8Array>` por `dataCurta` YYYYMMDD), eliminando ~260 operações `crypto.subtle.importKey/sign` repetidas por tick.
- **Timeouts em 100% dos `fetch()`:** adicionar `AbortSignal.timeout(...)` com valores conservadores e configuráveis: `8_000 ms` para RainViewer/INPE/NASA FIRMS/catálogo, `10_000 ms` para R2 `PutObject` e PostgREST/RPCs Supabase, `5_000 ms` para envelopes Sentry/Sentry Crons.

### 2. Coleta Open-Meteo em Lotes + Proxy com Fallback Explícito
- **Lotes multi-coordenadas de até `50` picos (`coletor_previsao_open_meteo.ts`):**
  - Agrupar os picos em fatias sequenciais de até `tamanhoLote = 50` (concorrência `1`). Para preservar `elevation` individual corretamente no Open-Meteo, se houver mistura de picos com e sem altitude conhecida, separar em sub-lotes (lotes com altitude enviam `elevation=e1,e2,...`; lotes sem altitude omitem `elevation` para usar o DEM 90 m padrão do Open-Meteo).
  - Aceitar tanto resposta array JSON (multi-coordenadas) quanto objeto único JSON (quando o lote tiver apenas 1 pico), mantendo 100% da fidelidade por pico.
  - Em `HTTP 429/403`, ler o corpo (truncado a 200 chars, extraindo `reason` quando JSON) e o cabeçalho `Retry-After` (segundos inteiros ou data HTTP), devolvendo `retryAfterSegundos` no resultado para alimentar o backoff.
- **Escalonamento sem colisão (`registro_fontes_clima.ts`):**
  - Mover `open_meteo_gem` de `slotPreferencial: 4` para `slotPreferencial: 5` (junto a `met_norway`, que usa host distinto `api.met.no`).
  - Limitar `selecionarFontesParaTick` para selecionar no máximo **`1` fonte `open_meteo_*`** por tick (mesmo em cold-start ou `atrasoSevero`), preservando `MAX_FONTES_PREVISAO_POR_TICK = 2` para permitir `1` Open-Meteo + `1` `met_norway` no mesmo tick.
- **Proxy dedicado com fallback explícito (escape hatch autorizado):**
  - Ler `OPEN_METEO_PROXY_URL` e `OPEN_METEO_PROXY_TOKEN` via `obterVariavelAmbiente` (ou opções de teste).
  - Quando `OPEN_METEO_PROXY_URL` estiver configurada, enviar a requisição ao proxy com `Authorization: Bearer <token>`.
  - Se o proxy falhar por erro de rede, timeout ou HTTP `!= 200` diferente de `429` repassado do Open-Meteo (ou seja, `5xx`, `401`, `403`, erro de túnel): reportar imediatamente ao Sentry via `relatarErroSentry` (`fingerprint: ["open-meteo-proxy-fallback"]`, `tags: { fonte, origem_falha: "proxy_vm" }`) e reexecutar o mesmo lote diretamente contra `urlBase` (`https://api.open-meteo.com/v1/forecast`).
  - Manter `ciclosMinimos = 1` para fontes `open_meteo_*` (alerta no 1º `429`, agora com `reason` e `Retry-After`).

### 3. Cache Derivado de 24 h do CEMADEN (27 UFs Automáticas) e Saúde Canônica Limpa
- **Tabela dedicada `public.cache_cadastro_cemaden` (migration SQL):**
  - Linha única `chave = 'principal'` com colunas `atualizado_em TIMESTAMPTZ`, `hash_picos TEXT`, `ufs_alvo TEXT[]`, `estacoes JSONB` (tuplas compactas `[id, lat, lon, uf, nome]`).
  - RLS habilitado sem políticas públicas; `REVOKE ALL` de `PUBLIC`, `anon`, `authenticated`; `GRANT` exclusivo a `service_role`; RPC `salvar_cache_cadastro_cemaden` com `SECURITY DEFINER`, `SET search_path = public` e validação de tipos.
  - Em `143/144` ticks do dia (`hash_picos` igual e idade `< 24 h`), apenas `SELECT` (~111 KB, zero escrita no Postgres). Ao vencer `24 h` ou surgir pico novo (`hash_picos` diferente), baixa `311_24.json`, filtra estações dentro das regiões sinóticas dos picos (margem `0,25°`), deriva `ufs_alvo` automaticamente de todas as 27 UFs (removendo `ENVELOPES_UF` hardcoded) e salva **somente em sucesso**.
  - **Escape hatch solicitado:** se a renovação de `311_24.json` falhar e existir cache anterior com estações, reutiliza o cadastro anterior para manter `getJson2.php` operacional, marca status `parcial` com detalhe explícito da falha de renovação e reporta ao Sentry (respeitando `ciclosMinimos = 2`).
  - **Visibilidade por UF e cobertura:** registrar exatamente quais UFs falharam (`UF (erro)`) em `getJson2.php`, e reportar ao Sentry (deduplicado) se algum pico do catálogo ficar sem nenhuma estação CEMADEN na sua região sinótica (`ufs_alvo` vazia ou pico sem estação na janela regional).
- **Saúde canônica sem duplicações e backoff anti-drift:**
  - `pluviometros_cemaden.ts` registra diretamente sob a chave canônica `"cemaden"` (removendo `"cemaden_pluviometros"`). `CICLOS_MINIMOS_ALERTA_SENTRY_POR_FONTE` passa a usar `cemaden: 2`.
  - `radar_chuva_rainviewer.ts` e `fusao_contornos_chuva.ts` consolidam a saúde do radar exclusivamente sob `"rainviewer"` (incluindo eventuais falhas parciais de cobertura ou quadro anterior no `detalhe`, sem criar 4 chaves paralelas que duplicam issues no Sentry).
  - Remover `consolidarSaudeCanonica()` e a leitura redundante `lerSaudeFontesAnteriorSupabase()` de `index.ts`.
  - Em `saude_fontes.ts`, marcar fontes propagadas via `propagarNaoExecutadas` (`fontesPropagadas: Set<string>`) para que `reportarTransicoesSaudeSentry` **não** incremente `falhasConsecutivas` nem dispare transição de queda em ticks onde a fonte não executou (mantendo apenas o batimento de 6 h se já estava alertada).
  - Atualizar `atualizarBackoffAposFalha` para a curva anti-drift **`9 -> 19 -> 39 -> 59 min`** (`Math.min(60, 10 * 2^(n-1)) - 1`), usando `Math.max(atrasoMs, retryAfterSegundos * 1000)` limitado a `60 min` quando `retryAfterSegundos` for informado.

### 4. Observabilidade Proativa Supabase → Sentry
- **Guarda de CPU + wall-clock (`registro_fontes_clima.ts` + `index.ts`):**
  - Evoluir `GuardaOrcamentoExecucao` para aceitar `limiteCpuMs` (padrão `1.400 ms`) e `lerCpuMs` (padrão baseado em `Deno.cpuUsage()`, protegido por checagem de disponibilidade da API em runtime).
  - Quando CPU ou wall-clock atingir o limiar preventivo, interromper novas coletas adiáveis e enviar alerta `warning` ao Sentry com `cpu_ms` e `decorrido_ms` exatos antes do *hard-kill* de `2.000 ms`.
  - Registrar listener `beforeunload` na inicialização da Edge Function para logar e tentar reportar `event.detail?.reason` quando diferente de `EarlyDrop`/`Idle`.
- **Auditoria de infraestrutura via RPC `auditar_saude_infra_clima`:**
  - RPC privada (`service_role`, `SECURITY DEFINER`, `SET search_path = public`) que consulta:
    1. Falhas recentes em `net._http_response` (`created > p_desde` com `status_code >= 500 OR timed_out = true`, retornando `id`, `status_code`, `timed_out`, `error_msg`, `content` truncado a 200 chars e `created`).
    2. Tamanho atual do banco (`pg_database_size(current_database())`).
  - O orquestrador guarda `ultimo_http_response_auditado_id` (em `estado_orquestrador_clima.cache_estado_tempo_real` ou campo de estado) para nunca re-alertar o mesmo erro `546`, envia erro crítico ao Sentry para cada falha `5xx`/`546`/`timed_out` detectada e envia aviso (com deduplicação de 6 h) se o banco ultrapassar `80%` de `500 MB` (`400 MB`).

## Risks / Trade-offs

- **Consumo de `net._http_response` dentro de função `SECURITY DEFINER`:** em Postgres no Supabase, a extensão `pg_net` armazena respostas em `net._http_response` com retenção curta (~6 h). A RPC `auditar_saude_infra_clima` deve tratar `to_regclass('net._http_response') IS NULL` de forma segura (retornando lista vazia em ambientes de teste sem `pg_net`) e ler no máximo os últimos 10 registros com falha para custo `O(1)`.
- **Fallback do proxy Open-Meteo:** caso a VM GCP caia, o fallback garante continuidade operacional, mas o Sentry receberá alerta imediato a cada rodada enquanto o proxy não voltar (intencional para visibilidade).
- **Lote multi-coordenadas Open-Meteo:** se um único pico dentro de um lote de 50 tiver coordenada inválida, o lote inteiro falharia; como todos os picos vêm do `indice.binarypb` validado em CI pelo `aresta_db`, esse risco é desprezível, e o lote é limitado a 50 picos para respeitar limites de URL/payload.

## Migration Plan

1. Aplicar a migration `supabase/migrations/20261221000000_cache_cemaden_e_auditoria_infra_clima.sql` via pipeline CI (`supabase db push`) antes do deploy da Edge Function.
2. Como a Edge Function trata tabela `cache_cadastro_cemaden` vazia como cold-start legítimo (baixando `311_24.json` uma vez e populando o cache), o deploy é 100% compatível sem backfill manual.
3. Após o merge na `main`, acompanhar `function_logs` (`cpu_time_used`) e Sentry Crons para confirmar queda da média de CPU para `< 800 ms` e ausência de novos `546`/`429`.
