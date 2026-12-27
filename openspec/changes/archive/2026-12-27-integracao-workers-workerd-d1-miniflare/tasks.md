# Tasks

## 1. Biblioteca Reutilizável de Execução `workerd` / Miniflare

- [x] 1.1 Escrever `scripts/workerd/executor_workerd_test.mjs` (Red) e implementar `scripts/workerd/executor_workerd.mjs` (Green) com parser de DDL SQL para D1, seleção de Workers alvo, invocação `wrangler deploy --dry-run` e ciclo de vida `Miniflare`

## 2. Suíte de Integração Real em `workerd` para os 8 Cloudflare Workers

- [x] 2.1 Implementar `scripts/workerd/integracao_workers_workerd_test.mjs` validando `catalogo`, `app-links`, `fixalog`, `alertas`, `previa`, `feedback`, `cemaden-proxy` e `painel-api` no runtime real `workerd` com D1 (`aresta_api/sql/*.sql`), Durable Objects SQLite, R2, KV e Cache API, executando todos os 8 localmente

## 3. Integração no CI e Validação Completa

- [x] 3.1 Atualizar `.github/workflows/pr-code-validator.yml` (`testar-cloudflare-workers`) para executar `setup-node` com cache, `npm ci`, `npm audit --audit-level=high`, `npx --no-install wrangler deploy --dry-run` e a suíte `workerd` do Worker da matriz
- [x] 3.2 Validar `node --test scripts/workerd/*_test.mjs`, `validador_cabecalhos_spdx_test.ts` e `validador_arquitetura_testes_test.ts`, arquivar o OpenSpec e abrir PR com CI 100% verde
