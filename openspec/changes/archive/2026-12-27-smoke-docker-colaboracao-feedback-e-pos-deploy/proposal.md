# Proposal

## Why

O job `smoke-exclusao-conta-docker` do CI já sobe uma instância Docker real completa do Supabase (PostgreSQL + PostgREST + GoTrue + Storage com 100% das migrations aplicadas), mas hoje cobre apenas exclusão de conta, RBAC do painel e auditoria estática/Red-Team de RLS — deixando de fora os fluxos críticos de produção das Edge Functions `app-feedback` (idempotência PK `23505`, persistência em `feedback_diagnosticos` e upload no bucket `feedback_anexos`) e `git-proxy`/`create-pr` (autenticação GoTrue real, registro/isolamento RLS em `sugestoes_branches` e atualização de metadados de PR). Além disso, após um deploy real, não existe ainda um smoke sintético read-only verificando saúde HTTP e cabeçalhos de segurança na borda real (`arestaclimb.com` e Cloudflare Workers públicos).

**Governança PEA**: Dispensa PEA — expansão da suíte de smoke tests Docker e criação de verificação sintética read-only pós-deploy, sem alteração de contrato público ou nova funcionalidade de produto.

## What Changes

- Criar `supabase/tests/smoke_colaboracao_feedback_docker_test.ts` executando `app-feedback`, `git-proxy` e `create-pr` contra a instância real do Supabase Docker no CI (PostgREST, GoTrue e Storage reais).
- Integrar `supabase/tests/smoke_colaboracao_feedback_docker_test.ts` ao job `smoke-exclusao-conta-docker` em `.github/workflows/pr-code-validator.yml`.
- Criar biblioteca reutilizável e executável `supabase/functions/compartilhado/verificador_smoke_borda.ts` (com teste unitário 1:1 `verificador_smoke_borda_test.ts`) para auditoria sintética read-only de saúde HTTP e cabeçalhos de segurança (`Content-Security-Policy`, `X-Content-Type-Options`, `X-Frame-Options`, `X-Robots-Tag`, `Cache-Control`) em `arestaclimb.com` e nos Cloudflare Workers públicos.
- Criar workflow `.github/workflows/smoke-pos-deploy-borda.yml` (disparado via `workflow_dispatch`, agenda diária e conclusão do workflow de deploy, com Actions pinadas por SHA e cabeçalho SPDX MPL-2.0).

## Capabilities

### New Capabilities
- Nenhuma nova capacidade de produto.

### Modified Capabilities
- `qualidade-testes-backend`: incluir requisito de smoke test Docker para `app-feedback` + `git-proxy`/`create-pr` no CI e verificação sintética read-only pós-deploy na borda.

## Impact

- `supabase/tests/smoke_colaboracao_feedback_docker_test.ts`
- `supabase/functions/compartilhado/verificador_smoke_borda.ts` e `verificador_smoke_borda_test.ts`
- `.github/workflows/pr-code-validator.yml` e `.github/workflows/smoke-pos-deploy-borda.yml`
