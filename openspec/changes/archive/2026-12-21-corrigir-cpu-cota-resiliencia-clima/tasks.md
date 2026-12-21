# Tasks

## 1. Migração SQL Privada (Cache CEMADEN e Auditoria de Infraestrutura)

- [x] 1.1 Criar migração `supabase/migrations/20261221000000_cache_cemaden_e_auditoria_infra_clima.sql` com tabela `public.cache_cadastro_cemaden` (RLS estrito `service_role`), RPC `salvar_cache_cadastro_cemaden` e RPC `auditar_saude_infra_clima` (`net._http_response` + `pg_database_size`), verificando aprovação em `deno test -A --config supabase/functions/deno.json --filter "escopo migracoes SQL" supabase/functions/compartilhado/validador_cabecalhos_spdx_test.ts`.

## 2. Otimização de CPU, Timeouts de Rede e Publicação R2

- [x] 2.1 Cachear `Intl.DateTimeFormat` por fuso e o mapeamento `(fuso, timestampHoraMs) -> YYYY-MM-DD` em `montador_dinamico_protobuf.ts` (TDD em `montador_dinamico_protobuf_test.ts`), verificando aprovação dos testes unitários e redução drástica de CPU no cálculo de consenso.
- [x] 2.2 Extrair `amostrarTaxaRadarMmHora` sem projeções de cobertura em `radar_chuva_rainviewer.ts` para uso no loop da grade em `fusao_contornos_chuva.ts`, unificar saúde do radar sob a chave canônica `"rainviewer"` e adicionar `AbortSignal.timeout` em todos os `fetch()` de `radar_chuva_rainviewer.ts` e `incendios_satelite.ts` (atualizando `precisao_chuva_radar_test.ts`, `fusao_contornos_chuva_test.ts` e `malha_e_incendios_test.ts`).
- [x] 2.3 Cachear chave derivada SigV4 por data UTC e adicionar `AbortSignal.timeout` em `publicador_r2_sigv4.ts` (TDD em `publicador_r2_sigv4_test.ts`), além de adicionar `AbortSignal.timeout` em `cliente_estado_orquestrador.ts`, `cliente_supabase_slots.ts`, `leitor_indice_catalogo.ts`, `compartilhado/relator_sentry.ts` e `compartilhado/sentry_crons.ts` (verificando testes espelhados correspondentes).

## 3. Escalonamento, Saúde Canônica, Backoff Anti-Drift e Guarda de CPU

- [x] 3.1 Atualizar `registro_fontes_clima.ts`: mover `open_meteo_gem` para slot `5`, limitar a `1` fonte `open_meteo_*` por tick, ajustar `atualizarBackoffAposFalha` para `9 -> 19 -> 39 -> 59 min` respeitando `retryAfterSegundos` (teto `60 min`) e evoluir `GuardaOrcamentoExecucao` para vigiar CPU ativa (`limiteCpuMs = 1400`, `Deno.cpuUsage()`) além de wall-clock (TDD em `registro_fontes_clima_test.ts`).
- [x] 3.2 Atualizar `saude_fontes.ts`: migrar `CICLOS_MINIMOS_ALERTA_SENTRY_POR_FONTE` para `cemaden: 2` e rastrear fontes propagadas via `propagarNaoExecutadas` para não incrementar `falhasConsecutivas` nem disparar transição de queda em ticks pulados por backoff ou frescor (TDD em `saude_fontes_test.ts`).

## 4. Open-Meteo em Lotes Multi-Coordenadas e Proxy com Fallback

- [x] 4.1 Refatorar `coletor_previsao_open_meteo.ts` para lotes sequenciais de até `50` picos com `elevation` individual (concorrência `1`), ler `reason` truncado e `Retry-After` em `HTTP 429/403`, e suportar `urlProxy`/`tokenProxy` com reporte imediato ao Sentry e fallback explícito para `api.open-meteo.com` quando o proxy falhar (TDD em `coletor_previsao_open_meteo_test.ts`).

## 5. Cache Derivado de 24 h do CEMADEN (27 UFs Automáticas) e Diagnóstico por UF

- [x] 5.1 Adicionar clientes de `cache_cadastro_cemaden` e `auditar_saude_infra_clima` em `cliente_estado_orquestrador.ts` (TDD em `cliente_estado_orquestrador_test.ts`) e refatorar `pluviometros_cemaden.ts` para usar o cache derivado por `hash_picos` cobrindo automaticamente todas as 27 UFs (removendo `ENVELOPES_UF`), reusar o cache anterior em falha de renovação com registro `parcial` sob `"cemaden"`, detalhar UFs falhas em `getJson2.php` e alertar Sentry quando houver picos sem cobertura cadastral regional (TDD em `pluviometros_cemaden_test.ts`).

## 6. Orquestrador, Auditoria de Infraestrutura, Documentação e Verificação Integral

- [x] 6.1 Integrar todas as evoluções em `index.ts` (remover `consolidarSaudeCanonica` e `lerSaudeFontesAnteriorSupabase`, paralelizar R2 com concorrência `6` apenas para picos alterados, ligar proxy/fallback Open-Meteo, cache CEMADEN, guarda de CPU + `beforeunload`, e auditoria de `net._http_response`/`pg_database_size` no Sentry), atualizar `README.md` e validar a suíte completa de fronteira (`index_test.ts` + todos os testes da função + `validador_cabecalhos_spdx_test.ts`).

## Workflow follow-up

- Sincronizar delta specs, arquivar a change `corrigir-cpu-cota-resiliencia-clima` via `/openspec-archive-change`, abrir Pull Request com `Dispensa PEA` e `Fixes #36 #37 #38 #41`, aguardar CI verde e realizar merge na `main`.
