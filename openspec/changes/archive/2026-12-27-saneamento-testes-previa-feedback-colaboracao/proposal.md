# Proposta: Saneamento de Testes de `previa`, `app-feedback`, `create-pr`, `git-proxy` e `compartilhado` (PR 5)

## Why

Após o PR 4 zerar `DEBITO_IMPORTS_FAKE_EM_PRODUCAO` e `DEBITO_FAKES_EM_SRC`, ainda restam violações críticas do `AGENTS.md` (Princípios I, III, IV, V, VIII) em quatro blocos do `aresta_backend`:

1. **`cloudflare/previa`**: testes monolíticos em `test/worker.test.ts` (sem espelhamento 1:1 para `gerenciador_sessao.ts`, `validador_jwt.ts` e `cliente_auditoria_supabase.ts`), acesso privado `(gerenciador as any).sessoes`, injeção de mock interno `validarJwt`, e bloco de teste embutido em produção (`// Fallback para ambiente Deno / Mock` em `src/index.ts`).
2. **`supabase/functions/app-feedback`**: falta de espelhamento 1:1 para `index.ts`, hooks mutáveis globais de teste em código de produção (`setCustomJWKSet`, `setCustomTokenProvider`, `resetRateLimits`), 13 mutações globais `globalThis.fetch =`, 12 mutações de `Deno.env` sem `try/finally`, nomes de funções em inglês em `handler.ts`, e fallback legado de 7 colunas no insert em `feedback_diagnosticos`.
3. **`supabase/functions/create-pr`, `git-proxy` e `compartilhado`**: código morto `obterAutorOriginalBranch`/`autorMock` em `git-proxy/index.ts`, stubs ad-hoc repetidos nos testes em vez de Fakes determinísticos testados (`ClienteGithubBotFake` + `ClienteSupabaseControleFake`), arquivos redundantes de stub `integracao_create_pr_test.ts` e `integracao_git_proxy_test.ts`, e mutações de `Deno.env` sem restauração em `compartilhado/*_test.ts`.
4. **Higiene de testes de contrato CI**: preservar os invariantes de segurança/SPDX em `validador_cabecalhos_spdx_test.ts` evitando asserções frágeis desnecessárias.

## What Changes

- **`cloudflare/previa`**:
  - Dividir `test/worker.test.ts` em arquivos espelhados 1:1: `test/gerenciador_sessao_test.ts`, `test/validador_jwt_test.ts`, `test/cliente_auditoria_supabase_test.ts` e `test/worker_test.ts` (com `test/par_websocket_fake.ts` + `test/par_websocket_fake_test.ts`).
  - Substituir `(gerenciador as any).sessoes.clear()` pelo método público `gerenciador.limparTodas()`.
  - Remover o fallback `// Fallback para ambiente Deno / Mock` de `src/index.ts`, usando injeção explícita de fronteira `criarParWebSocket` no `ContextoWorker` (em produção usa `WebSocketPair` nativo do Cloudflare Workers — Fail-Fast caso ausente).
  - Exercitar `validarTokenJwt` real contra servidor `Deno.serve` local nos testes HTTP do Worker em vez de mockar a função interna `validarJwt` (preservando integralmente todas as rotas documentadas em `aresta_api/openapi/previa.yaml`).
- **`supabase/functions/app-feedback`**:
  - Remover os hooks mutáveis globais de produção (`setCustomJWKSet`, `setCustomTokenProvider`, `resetRateLimits`) e o fallback legado de 7 colunas em `feedback_diagnosticos`.
  - Injetar dependências explícitas de fronteira via `OpcoesAppFeedback` (`fetchFn`, `jwksSet`, `obterTokenGithub`, `controladorRateLimit`, `env`, `relatorSentry`, `supabaseClient`) e adicionar `index_test.ts` (espelhamento 1:1).
  - Eliminar 100% dos `globalThis.fetch =` e mutações desprotegidas de `Deno.env` em `handler.test.ts`, usando `Deno.serve` local / Fakes de fronteira e `try/finally`.
- **`supabase/functions/compartilhado`, `create-pr` e `git-proxy`**:
  - Criar biblioteca testada `supabase/functions/compartilhado/cliente_github_bot_fake.ts` + `cliente_github_bot_fake_test.ts`.
  - Remover `obterAutorOriginalBranch` / `autorMock` (código morto de teste em produção) de `git-proxy/index.ts`.
  - Migrar `create-pr/index_test.ts`, `git-proxy/index_test.ts` e `cliente_github_bot_test.ts` para usar `ClienteSupabaseControleFake` e `ClienteGithubBotFake` + `try/finally` para `Deno.env`.
  - Remover `supabase/functions/integracao_create_pr_test.ts` e `supabase/functions/integracao_git_proxy_test.ts` (cujos cenários já são cobertos com maior fidelidade pelos testes espelhados 1:1 com Fakes reais).
- **Drenagem de `validador_arquitetura_testes.ts`**:
  - Remover `cloudflare/previa/src/{cliente_auditoria_supabase,gerenciador_sessao,validador_jwt}.ts` e `supabase/functions/app-feedback/index.ts` de `DEBITO_SEM_ESPELHAMENTO_1_1`.
  - Remover `cloudflare/previa/test/worker.test.ts` e `supabase/functions/app-feedback/handler.test.ts` de `DEBITO_PADROES_PROIBIDOS_TESTES`.

## Capabilities

### Modified Capabilities
- `qualidade-testes-backend`: ampliar a cobertura efetiva do guardrail de espelhamento 1:1 e proibição de mocks/mutações globais eliminando os débitos de `previa` e `app-feedback`.

## Impact

- Apenas testes internos, injeção limpa de dependências de fronteira e remoção de código morto/hooks de teste em produção.
- Zero mudança de rotas HTTP/WebSocket ou contratos de `aresta_api` (Dispensa PEA — Via Rápida).
