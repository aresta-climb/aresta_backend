## ADDED Requirements

### Requirement: Empacotamento Wrangler Dry-Run e Integração Real em Workerd/Miniflare
O workflow `.github/workflows/pr-code-validator.yml` MUST executar `npm ci`, `npx wrangler deploy --dry-run --outdir=...` e a suíte de integração em `workerd` (Miniflare) para todos os Cloudflare Workers de `cloudflare/*`, validando o bundle final compilado contra os esquemas SQL canônicos em `aresta_api/sql/*.sql` (D1 SQLite real) e bindings reais de Durable Objects SQLite, R2, KV e Cache API.

#### Scenario: Worker compila via Wrangler e responde no runtime real `workerd`
- **WHEN** o job `testar-cloudflare-workers` executa para qualquer Worker em `cloudflare/*`
- **THEN** o bundle é compilado sem erros com `wrangler deploy --dry-run`, inicializado no `workerd` via Miniflare com seus bindings reais (D1/DO/R2/KV/Cache) e aprovado nos testes de rotas HTTP, segurança e persistência real
