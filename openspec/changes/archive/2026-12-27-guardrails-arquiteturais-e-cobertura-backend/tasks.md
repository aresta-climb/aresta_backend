# Tasks

## 1. Higiene de Imports (`@std/assert`), Scripts dos Workers e Wrangler

- [x] 1.1 Migrar os 26 arquivos de teste que importam `deno.land/std@*` para `@std/assert` e verificar que toda a suíte Deno passa com `--config supabase/functions/deno.json`.
- [x] 1.2 Padronizar o script `"test"` nos `package.json` e `deno.json` dos 6 Cloudflare Workers (`alertas`, `app-links`, `catalogo`, `feedback`, `fixalog`, `previa`) para usar `--config ../../supabase/functions/deno.json test/`, configurar `"preview_urls": false` / `preview_urls = false` nos 6 `wrangler.*` e alinhar a nomenclatura no `AGENTS.md`.

## 2. Validador Arquitetural de Testes do Backend

- [x] 2.1 Implementar `supabase/functions/compartilhado/validador_arquitetura_testes.ts` e `validador_arquitetura_testes_test.ts` em TDD (com cabeçalho SPDX MPL-2.0 e 100% de cobertura sobre árvores temporárias reais + repositório real), validando isolamento produção→fake, proibição de Fakes em `src/`, espelhamento 1:1, proibição de mocks/mutações globais/`deno.land/std@`/tags sintéticas e ausência de entradas obsoletas nas listas fechadas de débito legado.

## 3. Cobertura no CI e Verificação Integrada

- [x] 3.1 Atualizar `.github/workflows/pr-code-validator.yml` para coletar e exibir relatório de cobertura (`--coverage` + `deno coverage`) nos jobs de Edge Functions, Cloudflare Workers, GCP e Datalake, mantendo compatibilidade total com `validador_cabecalhos_spdx_test.ts`.
- [x] 3.2 Executar `validador_cabecalhos_spdx_test.ts`, `validador_arquitetura_testes_test.ts` (com `--coverage` 100%) e as suítes afetadas dos Workers e Edge Functions, confirmando 100% de passagem.

## Workflow follow-up

- Sincronizar delta specs para `openspec/specs/qualidade-testes-backend/spec.md` e arquivar a mudança via `openspec-archive-change` preservando o cabeçalho SPDX MPL-2.0 no `.openspec.yaml`.
- Commitar com DCO (`git commit -s`), publicar a branch e abrir o PR 3 em `aresta-climb/aresta_backend`.
