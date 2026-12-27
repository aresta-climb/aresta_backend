# Tasks

## 1. Saneamento 1:1 e Remoção de Mocks em `cloudflare/previa`

- [x] 1.1 Remover `// Fallback para ambiente Deno / Mock` de `cloudflare/previa/src/index.ts` (expondo `criarParWebSocket` em `ContextoWorker` com Fail-Fast no nativo), criar `cloudflare/previa/test/par_websocket_fake.ts` + `par_websocket_fake_test.ts`.
- [x] 1.2 Dividir `cloudflare/previa/test/worker.test.ts` em `test/gerenciador_sessao_test.ts`, `test/validador_jwt_test.ts`, `test/cliente_auditoria_supabase_test.ts` e `test/worker_test.ts`, substituindo `(gerenciador as any).sessoes` por `gerenciador.limparTodas()` e exercitando `validarTokenJwt` real em vez de mock interno `validarJwt`.

## 2. Saneamento de `supabase/functions/app-feedback`

- [x] 2.1 Remover hooks mutáveis globais (`setCustomJWKSet`, `setCustomTokenProvider`, `resetRateLimits`) e fallback legado de 7 colunas de `supabase/functions/app-feedback/handler.ts`, injetando fronteiras via `OpcoesAppFeedback` (`fetchFn`, `jwksSet`, `obterTokenGithub`, `rateLimiter`, `env`, `relatorSentry`) e criando `supabase/functions/app-feedback/index_test.ts`.
- [x] 2.2 Eliminar todas as 13 mutações `globalThis.fetch =` e 12 mutações de `Deno.env` em `supabase/functions/app-feedback/handler.test.ts` usando `OpcoesAppFeedback` / `Deno.serve` local, mantendo 100% dos comportamentos cobertos.

## 3. Fakes de Fronteira e Limpeza em `compartilhado`, `create-pr` e `git-proxy`

- [x] 3.1 Criar `supabase/functions/compartilhado/cliente_github_bot_fake.ts` + `cliente_github_bot_fake_test.ts`, migrar `cliente_github_bot_test.ts` para usá-lo e isolar mutações de `Deno.env` com `try/finally` em `cliente_github_bot_test.ts` e `cliente_supabase_controle_test.ts`.
- [x] 3.2 Remover `obterAutorOriginalBranch` / `autorMock` de `supabase/functions/git-proxy/index.ts`, migrar `create-pr/index_test.ts` e `git-proxy/index_test.ts` para usar `ClienteSupabaseControleFake` e `ClienteGithubBotFake`, e remover os arquivos redundantes `integracao_create_pr_test.ts` e `integracao_git_proxy_test.ts`.
- [x] 3.3 Atualizar `validador_arquitetura_testes.ts` removendo `previa` e `app-feedback` de `DEBITO_SEM_ESPELHAMENTO_1_1` e `DEBITO_PADROES_PROIBIDOS_TESTES`, e validar toda a suíte + `validador_cabecalhos_spdx_test.ts` + `validador_arquitetura_testes_test.ts`.

## Workflow follow-up

- Sincronizar delta spec em `openspec/specs/qualidade-testes-backend/spec.md` e arquivar a mudança preservando SPDX MPL-2.0 no `.openspec.yaml`.
- Commitar com DCO (`git commit -s`), publicar a branch e abrir o PR 5 empilhado sobre o PR 4 (`fix/inverter-fakes-fidelidade-e-bugs-p0-backend`).
