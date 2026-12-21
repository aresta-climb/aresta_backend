# Proposal: Corrigir CPU, Cota Open-Meteo e Resiliência do Pipeline Climático

> **Governança PEA:** **Dispensa explícita de PEA** — correção de bugs de produção (GitHub Issues `#36`, `#37`, `#38` e `#41`), otimização de CPU/latência e hardening de observabilidade interna na Edge Function `sincronizar-clima-picos`, sem alteração de contratos públicos (`aresta_api`) nem novas funcionalidades de produto. Os dois *escape hatches* incluídos (fallback direto em falha do proxy Open-Meteo e reuso do cache vencido do cadastro CEMADEN em falha de renovação, ambos reportados ao Sentry) foram solicitados explicitamente pelo mantenedor.

## Why

As primeiras 24 horas de operação em produção da Edge Function `sincronizar-clima-picos` (PEA-0017) revelaram quatro falhas recorrentes registradas no Sentry e no GitHub:
1. **Hard-kill por limite de CPU (`HTTP 546 WORKER_RESOURCE_LIMIT / CPUTime`, Issue #38):** o consumo médio de CPU em produção está em `1.686 ms` (P95 `1.902 ms`, teto fatal `2.000 ms`), com duas mortes silenciosas (`2.229 ms` e `2.003 ms`) causadas principalmente por `26.880` instanciações de `new Intl.DateTimeFormat` por tick em `montador_dinamico_protobuf.ts` e projeções Mercator mortas na grade de `fusao_contornos_chuva.ts`.
2. **Throttling `HTTP 429` no Open-Meteo (Issues #36 e #37):** o coletor dispara 32 chamadas individuais com `concorrencia = 6` (no teto de fila ~6 por IP compartilhado do Supabase `sa-east-1`), colide `open_meteo_ukmo` e `open_meteo_gem` no slot `4`, permite 2 fontes Open-Meteo no mesmo tick e descarta `reason`/`Retry-After`.
3. **Timeout e falso alarme no CEMADEN (Issue #41):** o cadastro estático `311_24.json` (`2,24 MB`) é baixado 144 vezes por dia (sem cache) e a duplicação da chave de saúde (`cemaden` vs `cemaden_pluviometros`) furou o limiar `ciclosMinimos = 2` configurado contra *flapping*.
4. **Lacunas de observabilidade proativa e timeouts de rede:** diversos `fetch()` críticos não possuem `AbortSignal.timeout`, a guarda de orçamento não monitora CPU (`Deno.cpuUsage()`), falhas `546` em `net._http_response` não são auditadas e o backoff de `10 min` exatos sofre *drift* de milissegundos pulando retries para `20 min`.

## What Changes

- **Redução drástica de CPU e latência de borda (Issue #38):**
  - Cachear `(fusoIana, timestampHoraMs) -> YYYY-MM-DD` (e o formatador `Intl.DateTimeFormat` por fuso) em `montador_dinamico_protobuf.ts`, reduzindo o cálculo de consenso diário de `~840 ms` para `< 1 ms` de CPU.
  - Extrair amostragem pura de `mm/h` sem cálculo descartado de cobertura/baixa altitude no loop da grade `136×136` de `fusao_contornos_chuva.ts`.
  - Pular re-serialização Protobuf/SHA-256 de picos sem alteração de previsão/alerta no tick, cachear a chave derivada SigV4 por data UTC em `publicador_r2_sigv4.ts` e paralelizar uploads de previsões ao R2 com concorrência controlada (`6`).
  - Aplicar `AbortSignal.timeout` explícito em todos os `fetch()` hoje desprotegidos (`radar_chuva_rainviewer.ts`, `incendios_satelite.ts`, `publicador_r2_sigv4.ts`, `cliente_estado_orquestrador.ts`, `cliente_supabase_slots.ts`, `leitor_indice_catalogo.ts`, `relator_sentry.ts`, `sentry_crons.ts`).
- **Coleta Open-Meteo em lotes multi-coordenadas, proxy com fallback e diagnóstico completo (Issues #36 e #37):**
  - Coletar previsões Open-Meteo em lotes multi-coordenadas sequenciais de até `50` picos (concorrência `1`, preservando `latitude`, `longitude` e `elevation` individuais sem agrupar em polos, usando negociação nativa `br`/`gzip`).
  - Ler `reason` (JSON truncado) e `Retry-After` em `HTTP 429/403` e propagar `retryAfterSegundos` ao backoff.
  - Mover `open_meteo_gem` para `slotPreferencial: 5` e limitar execuções do host Open-Meteo a no máximo `1` fonte por tick.
  - Suportar proxy dedicado opcional (`OPEN_METEO_PROXY_URL` + `OPEN_METEO_PROXY_TOKEN`) com *escape hatch* explicitamente solicitado: se o proxy falhar (erro de rede/timeout/`5xx`/`401`/`403` do proxy), reportar imediatamente ao Sentry e executar fallback direto em `api.open-meteo.com`.
- **Cache inteligente de 24 h do CEMADEN (27 UFs automáticas), saúde canônica limpa e backoff anti-drift (Issue #41):**
  - Criar tabela privada `public.cache_cadastro_cemaden` (RLS estrito `service_role`) com RPCs de leitura/gravação e TTL de `24 h`, invalidando automaticamente quando `hash_picos` mudar.
  - Derivar as UFs alvo diretamente das coordenadas reais das 6.057 estações de `311_24.json` nas regiões dos picos (removendo `ENVELOPES_UF` hardcoded de 16 UFs e cobrindo todas as 27 UFs).
  - Reusar o cache anterior caso a renovação de `311_24.json` falhe (só substituir no sucesso), reportando falha de renovação em saúde/Sentry; detalhar exatamente quais UFs falharam em `getJson2.php` e reportar ao Sentry caso algum pico fique sem cobertura cadastral ou alguma UF falhe persistentemente.
  - Eliminar a duplicação de saúde (`cemaden_pluviometros` → apenas `cemaden` com `ciclosMinimos = 2`; `rainviewer` consolidando internamente cobertura/quadro anterior sem chaves duplicadas; remover `consolidarSaudeCanonica` e a leitura redundante `lerSaudeFontesAnteriorSupabase`).
  - Corrigir `saude_fontes.ts` para não incrementar `falhasConsecutivas` em fontes apenas propagadas (puladas por backoff/frescor) e aplicar curva de backoff anti-drift (`9 -> 19 -> 39 -> 59 min`, respeitando `Retry-After` quando maior).
- **Observabilidade proativa de infraestrutura Supabase no Sentry:**
  - Evoluir `GuardaOrcamentoExecucao` para monitorar CPU ativa (`Deno.cpuUsage()`, limite preventivo `1.400 ms` antes do *hard-kill* de `2.000 ms`) e registrar listener `beforeunload` para logar/reportar `event.detail?.reason`.
  - Criar RPC privada `auditar_saude_infra_clima` (`service_role`) consultada pelo orquestrador para detectar falhas HTTP `>= 500` (incluindo `546 WORKER_RESOURCE_LIMIT`) ou `timed_out` recentes em `net._http_response` e uso de disco Postgres (`> 80%` de `500 MB`), reportando ao Sentry com deduplicação por janela.

## Capabilities

### New Capabilities
- Nenhuma nova capacidade pública (apenas evolução das capacidades existentes de orquestração e publicação R2).

### Modified Capabilities
- `orquestracao-fontes-climaticas`: coleta Open-Meteo em lotes multi-coordenadas de até 50 picos com `elevation` individual, leitura de `reason`/`Retry-After`, teto de 1 modelo Open-Meteo por tick, proxy dedicado opcional com fallback reportado ao Sentry, cache inteligente de 24 h do cadastro CEMADEN cobrindo as 27 UFs com reuso em falha, saúde canônica sem duplicações, backoff anti-drift (`9 -> 19 -> 39 -> 59 min`) e observabilidade proativa de CPU/infraestrutura Supabase.
- `publicacao-dados-dinamicos-r2`: otimização de CPU no consenso diário (cache de fuso/timestamp), supressão de re-serialização de picos inalterados, cache diário de chave SigV4 e publicação paralela com concorrência controlada e timeout de rede.

## Impact

- **Código alterado (`aresta_backend`):**
  - `supabase/migrations/20261221000000_cache_cemaden_e_auditoria_infra_clima.sql` (nova tabela privada `cache_cadastro_cemaden` + RPCs `salvar_cache_cadastro_cemaden` e `auditar_saude_infra_clima`, RLS estrito `service_role`).
  - `supabase/functions/sincronizar-clima-picos/`: `montador_dinamico_protobuf.ts`, `fusao_contornos_chuva.ts`, `radar_chuva_rainviewer.ts`, `coletor_previsao_open_meteo.ts`, `registro_fontes_clima.ts`, `pluviometros_cemaden.ts`, `saude_fontes.ts`, `publicador_r2_sigv4.ts`, `cliente_estado_orquestrador.ts`, `cliente_supabase_slots.ts`, `leitor_indice_catalogo.ts`, `incendios_satelite.ts`, `index.ts`, `README.md` e todos os arquivos `*_test.ts` espelhados.
  - `supabase/functions/compartilhado/`: `relator_sentry.ts`, `sentry_crons.ts` (timeouts de `fetch`).
- **Compatibilidade:** sem alteração em `aresta_api` ou `aresta_app` neste bloco; `estado_clima_picos` continua rotacionando até o Bloco 2 (remoção multi-repo da Fase 2 da PEA-0017), enquanto o índice dinâmico R2 passa a publicar apenas chaves canônicas limpas (`cemaden`, `rainviewer`, etc.).
