# Tasks

## 1. Biblioteca e Workflow de Smoke Sintético Read-Only Pós-Deploy

- [x] 1.1 Escrever `supabase/functions/compartilhado/verificador_smoke_borda_test.ts` (Red) e implementar `supabase/functions/compartilhado/verificador_smoke_borda.ts` (Green) com 100% de cobertura comportamental e `AbortSignal.timeout`
- [x] 1.2 Criar `.github/workflows/smoke-pos-deploy-borda.yml` com cabeçalho SPDX MPL-2.0, actions pinadas por SHA e gatilhos `workflow_dispatch`, `schedule` e `workflow_run`

## 2. Smoke Test Docker de Colaboração e Feedback

- [x] 2.1 Implementar `supabase/tests/smoke_colaboracao_feedback_docker_test.ts` cobrindo `app-feedback` (`processed_feedbacks` 23505, `feedback_diagnosticos` RLS, `feedback_anexos` Storage e assinatura binária) e `git-proxy`/`create-pr` (GoTrue JWT real, `sugestoes_branches` RLS e posse fail-closed)
- [x] 2.2 Integrar `supabase/tests/smoke_colaboracao_feedback_docker_test.ts` no job `smoke-exclusao-conta-docker` em `.github/workflows/pr-code-validator.yml` e validar tipo/sintaxe (`deno check`), testes unitários, SPDX e arquitetura

## 3. Validação, Arquivamento e PR

- [x] 3.1 Validar OpenSpec, arquivar mudança sincronizando `openspec/specs/qualidade-testes-backend/spec.md`, abrir PR com DCO (`-s`), aguardar CI Docker 100% verde e realizar merge
