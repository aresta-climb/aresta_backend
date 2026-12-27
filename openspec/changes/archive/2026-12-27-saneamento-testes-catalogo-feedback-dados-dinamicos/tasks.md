# Tasks

## 1. Saneamento de `cloudflare/feedback` e `cloudflare/catalogo`

- [x] 1.1 Injetar `fetchFn` e `cacheBorda` em `cloudflare/feedback/src/index.ts`, criar `cloudflare/feedback/test/cache_borda_fake.ts` + `cache_borda_fake_test.ts`, e migrar `cloudflare/feedback/test/worker_test.ts` para `Deno.serve` + `CacheBordaFake` (zero `globalThis.fetch =` e `globalThis.caches`).
- [x] 1.2 Criar `cloudflare/catalogo/test/banco_d1_fake.ts` + `banco_d1_fake_test.ts` com validação real de `.bind()`, e migrar `cloudflare/catalogo/test/worker_test.ts` para usá-lo.

## 2. Espelhamento 1:1 e Cobertura em `supabase/functions/atualizar-dados-dinamicos`

- [x] 2.1 Parametrizar `extrairCotasSrtm30m` em `altimetria_srtm.ts` (`urlBaseTerrarium` e `fetchFn`) e criar `altimetria_srtm_test.ts` cobrindo decodificação PNG Terrarium (filtros 0..4, RGB/RGBA, erros) e amostragem DEM 13×13.
- [x] 2.2 Criar `geometria_contornos_test.ts` e `malha_viaria_osm_test.ts`, consolidar os cenários exclusivos de `malha_e_incendios_test.ts` e `precisao_chuva_radar_test.ts` em `incendios_satelite_test.ts` e `fusao_contornos_chuva_test.ts`, e remover os dois arquivos monolíticos redundantes.

## 3. Zeragem Total das Allowlists e Validação Integral

- [x] 3.1 Zerar `DEBITO_SEM_ESPELHAMENTO_1_1 = []` e `DEBITO_PADROES_PROIBIDOS_TESTES = []` em `supabase/functions/compartilhado/validador_arquitetura_testes.ts` (todas as 4 listas vazias) e validar toda a suíte do `aresta_backend` + `validador_arquitetura_testes_test.ts` + `validador_cabecalhos_spdx_test.ts`.

## Workflow follow-up

- Sincronizar delta spec em `openspec/specs/qualidade-testes-backend/spec.md` e arquivar a mudança preservando SPDX MPL-2.0 no `.openspec.yaml`.
- Commitar com DCO (`git commit -s`), publicar a branch e abrir o PR 6 empilhado sobre o PR 5 (`refactor/saneamento-testes-previa-feedback-colaboracao`).
