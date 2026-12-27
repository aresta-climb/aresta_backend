# Proposal

## Why

Atualmente, os 8 Cloudflare Workers do `aresta_backend` são testados apenas sob o runtime Deno com Fakes em memória e `npm clean-install --dry-run` no CI, sem validar o empacotamento real do Wrangler (`wrangler deploy --dry-run`) nem executar os bundles finais no runtime real `workerd` (Miniflare) acoplado a D1 SQLite, Durable Objects SQLite, R2, KV e Cache API. Uma incompatibilidade de bundling esbuild, uma query SQL divergente do esquema canônico em `aresta_api/sql/*.sql` ou uma falha de binding `workerd` só seria descoberta no deploy em produção.

**Governança PEA**: Dispensa PEA — evolução exclusivamente de infraestrutura de verificação contínua e testes de integração em borda (`workerd`/Miniflare), sem alteração de contrato público nem introdução de nova funcionalidade de produto.

## What Changes

- Atualizar o job `testar-cloudflare-workers` em `.github/workflows/pr-code-validator.yml` para instalar dependências via `npm ci` (com cache npm via `actions/setup-node`), executar `npx wrangler deploy --dry-run --outdir=...` para validar o bundle e bindings reais de cada um dos 8 Workers e rodar a suíte de integração real em `workerd` (Miniflare 5).
- Criar biblioteca reutilizável `scripts/workerd/executor_workerd.mjs` (com teste unitário espelhado `scripts/workerd/executor_workerd_test.mjs`) para compilar bundles via Wrangler, aplicar esquemas SQL canônicos (`aresta_api/sql/*.sql`) no D1 real e gerenciar instâncias `Miniflare` usando o pacote já embutido no `wrangler` (zero novas dependências npm).
- Criar suíte de integração `scripts/workerd/integracao_workers_workerd_test.mjs` exercitando todos os 8 Workers (`alertas`, `app-links`, `catalogo`, `cemaden-proxy`, `feedback`, `fixalog`, `painel-api`, `previa`) sobre `workerd` real com D1 SQLite, Durable Objects SQLite, R2, KV e Cache API.

## Capabilities

### New Capabilities
- Nenhuma nova capacidade de produto.

### Modified Capabilities
- `qualidade-testes-backend`: adicionar requisito de empacotamento `wrangler deploy --dry-run` e testes de integração reais em `workerd`/Miniflare para todos os Cloudflare Workers do repositório.

## Impact

- `.github/workflows/pr-code-validator.yml` (job `testar-cloudflare-workers`).
- `scripts/workerd/executor_workerd.mjs`, `scripts/workerd/executor_workerd_test.mjs` e `scripts/workerd/integracao_workers_workerd_test.mjs`.
- `supabase/functions/compartilhado/validador_cabecalhos_spdx_test.ts` (garantia de conformidade SPDX nos arquivos `.mjs` sob `scripts/workerd/`).
