# Proposta: Saneamento Final de `feedback`, `catalogo` e `atualizar-dados-dinamicos` e Zeragem Total das Allowlists (PR 6)

## Why

Após os PRs 3, 4 e 5, restam apenas 4 arquivos legados nas listas fechadas do `validador_arquitetura_testes.ts`:
- `DEBITO_PADROES_PROIBIDOS_TESTES`: `cloudflare/feedback/test/worker_test.ts` (mutações globais `globalThis.fetch =` e `Object.defineProperty(globalThis, "caches", ...)`).
- `DEBITO_SEM_ESPELHAMENTO_1_1`: `altimetria_srtm.ts` (0% de cobertura em produção!), `geometria_contornos.ts` e `malha_viaria_osm.ts` em `supabase/functions/atualizar-dados-dinamicos/`.
- Além disso, `cloudflare/catalogo/test/worker_test.ts` ainda usa `criarMockD1` inline que ignora parâmetros `.bind()`, e `atualizar-dados-dinamicos/` mantém dois arquivos de teste monolíticos fora do padrão 1:1 (`malha_e_incendios_test.ts` e `precisao_chuva_radar_test.ts`) usando `node:test`.

## What Changes

- **`cloudflare/feedback`**:
  - Injetar `fetchFn` e `cacheBorda` via `AmbienteFeedback` em `src/index.ts`.
  - Criar `test/cache_borda_fake.ts` + `test/cache_borda_fake_test.ts`.
  - Reescrever `test/worker_test.ts` usando servidor `Deno.serve` local e `CacheBordaFake`, eliminando 100% das mutações globais `globalThis.fetch` e `globalThis.caches`.
- **`cloudflare/catalogo`**:
  - Criar `test/banco_d1_fake.ts` + `test/banco_d1_fake_test.ts` implementando `BancoD1` em memória com validação real dos parâmetros de `.bind()` (`versao_hash IN (?, ?)` e `id > ? AND id <= ?`).
  - Migrar `test/worker_test.ts` para usar `BancoD1CatalogoFake`.
- **`supabase/functions/atualizar-dados-dinamicos`**:
  - Parametrizar `extrairCotasSrtm30m` com `opcoes?: { urlBaseTerrarium?: string; fetchFn?: typeof fetch }` (preservando defaults de produção).
  - Criar testes espelhados 1:1 em `Deno.test` + `@std/assert`: `altimetria_srtm_test.ts`, `geometria_contornos_test.ts` e `malha_viaria_osm_test.ts`.
  - Consolidar todos os cenários de `malha_e_incendios_test.ts` e `precisao_chuva_radar_test.ts` nos seus respectivos arquivos 1:1 (`malha_viaria_osm_test.ts`, `incendios_satelite_test.ts`, `fusao_contornos_chuva_test.ts`), removendo os dois arquivos monolíticos redundantes.
- **Zeragem definitiva das 4 allowlists do `validador_arquitetura_testes.ts`**:
  - `DEBITO_IMPORTS_FAKE_EM_PRODUCAO = []`, `DEBITO_FAKES_EM_SRC = []`, `DEBITO_SEM_ESPELHAMENTO_1_1 = []`, `DEBITO_PADROES_PROIBIDOS_TESTES = []`.

## Capabilities

### Modified Capabilities
- `qualidade-testes-backend`: exigir todas as 4 listas de débito legado permanentemente vazias (`[]`) no `aresta_backend`.

## Impact

- Apenas testes internos, Fakes determinísticos testados e injeção opcional de fronteiras sem alteração de contratos HTTP ou schemas (Dispensa PEA — Via Rápida).
