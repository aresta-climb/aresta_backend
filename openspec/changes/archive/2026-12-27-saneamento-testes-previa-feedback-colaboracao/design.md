# Design Técnico: Saneamento de Testes de `previa`, `app-feedback`, `create-pr`, `git-proxy` e `compartilhado`

## Decisões Arquiteturais

### 1. Fronteira de WebSocket e Auth em `cloudflare/previa`
- **Sem mock de produção**: `src/index.ts` não embute `// Fallback para ambiente Deno / Mock`. Em produção, `obterParWebSocket(env)` usa `env?.criarParWebSocket ?? criarParWebSocketNativo`, onde o nativo invoca `new WebSocketPair()` e lança erro explícito (Fail-Fast) se indisponível.
- **Fake testado de par WebSocket**: `cloudflare/previa/test/par_websocket_fake.ts` + `par_websocket_fake_test.ts` provê `criarParWebSocketFake()` em memória (baseado em `EventTarget` com fila bidirecional determinística) injetado via `env.criarParWebSocket`.
- **Auth real nos testes de integração do Worker**: Em vez de sobrescrever `env.validarJwt` (mock de função interna), os testes de `worker_test.ts` passam `env.SUPABASE_URL` + `env.SUPABASE_PUBLISHABLE_KEY` + `env.executarFetch` apontando para um stub de fronteira HTTP do Supabase Auth (`/auth/v1/user`) ou servidor `Deno.serve` local, exercitando o `validarTokenJwt` real ponta a ponta!
- **Divisão 1:1**:
  - `test/gerenciador_sessao_test.ts` → cobre `src/gerenciador_sessao.ts`
  - `test/validador_jwt_test.ts` → cobre `src/validador_jwt.ts`
  - `test/cliente_auditoria_supabase_test.ts` → cobre `src/cliente_auditoria_supabase.ts`
  - `test/worker_test.ts` → cobre `src/index.ts` (rotas preservadas conforme `aresta_api/openapi/previa.yaml`, usando `gerenciador.limparTodas()` em vez de `(gerenciador as any).sessoes.clear()`).

### 2. Injeção de Dependências de Fronteira em `supabase/functions/app-feedback`
- **Eliminação de estado global mutável de teste**: Removem-se `setCustomJWKSet`, `setCustomTokenProvider` e `resetRateLimits` de `handler.ts`.
- **Controlador de Rate Limit instanciável**: `ControladorRateLimit` (classe simples em `handler.ts`) permite a produção usar uma instância de módulo e os testes passarem instâncias isoladas em `OpcoesAppFeedback.rateLimiter` — sem estado compartilhado entre testes!
- **Injeção de fronteiras em `OpcoesAppFeedback`**:
  - `fetchFn?: typeof fetch` (repassado ao cliente Supabase via `global: { fetch: fetchFn }` e às chamadas GitHub API)
  - `jwksSet?: ReturnType<typeof createRemoteJWKSet> | ((header: any, token: any) => Promise<any>)`
  - `obterTokenGithub?: () => Promise<string>`
  - `rateLimiter?: ControladorRateLimit`
  - `relatorSentry?: InterfaceRelatorSentry`
  - `env?: Record<string, string | undefined>` (fallback para `Deno.env.get` apenas quando omitido, eliminando mutações globais de `Deno.env` nos testes!)
- **Corte limpo do fallback de 7 colunas**: Remove-se o retry silencioso que apagava 7 colunas de `feedback_diagnosticos` caso a migration não tivesse rodado (Princípio VIII — Fail-Fast; todas as colunas já existem nas migrations aplicadas).
- **Espelhamento 1:1 para `index.ts`**: `index.ts` protege o `Deno.serve` com `if (import.meta.main)` e exporta `tratarRequisicaoEntrada`, coberto por `index_test.ts`.

### 3. `ClienteGithubBotFake` e Integração Real em `create-pr` / `git-proxy`
- `supabase/functions/compartilhado/cliente_github_bot_fake.ts` + `cliente_github_bot_fake_test.ts` implementa um Fake determinístico da fronteira Octokit (`comoOctokit()`), suportando `repos.getBranch`, `repos.compareCommits`, `git.deleteRef`, `pulls.create`, `pulls.list` e simulação determinística de falhas (`404`, `422`, `401`, `500`), mantendo 100% de fidelidade com `cliente_github_bot.ts`.
- Em `git-proxy/index.ts`, remove-se `obterAutorOriginalBranch` (código morto que nunca existiu em produção e apenas duplicava a checagem de autoria).
- Em `create-pr/index_test.ts` e `git-proxy/index_test.ts`, utilizam-se `ClienteSupabaseControleFake` e `ClienteGithubBotFake` exercitando as funções reais de `cliente_supabase_controle.ts` e `cliente_github_bot.ts` em vez de lambdas ad-hoc.
- Removem-se os dois arquivos redundantes `supabase/functions/integracao_create_pr_test.ts` e `supabase/functions/integracao_git_proxy_test.ts`, migrando qualquer cenário exclusivo (ex.: repasse de `token_usuario_github`) para `create-pr/index_test.ts` e `git-proxy/index_test.ts`.
- Em `cliente_github_bot_test.ts` e `cliente_supabase_controle_test.ts`, toda mutação de `Deno.env` é encapsulada em `try/finally` restaurando os valores originais.
