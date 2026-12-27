## ADDED Requirements

### Requirement: Smoke Test Docker de Colaboração (`git-proxy`/`create-pr`) e Feedback (`app-feedback`)
O job `smoke-exclusao-conta-docker` em `.github/workflows/pr-code-validator.yml` MUST executar `supabase/tests/smoke_colaboracao_feedback_docker_test.ts` contra o PostgreSQL, PostgREST, GoTrue e Storage reais do Supabase Docker.

#### Scenario: Fluxos reais de `app-feedback`, `git-proxy` e `create-pr` passam contra Supabase Docker
- **WHEN** `smoke_colaboracao_feedback_docker_test.ts` executa sobre a instância local do Supabase CLI com todas as migrations aplicadas
- **THEN** `processed_feedbacks` garante idempotência `23505`, `feedback_diagnosticos` aplica isolamento RLS, `feedback_anexos` persiste PNG válido rejeitando assinatura adulterada (400), e `git-proxy`/`create-pr` autenticam via GoTrue real com isolamento de posse em `sugestoes_branches`

### Requirement: Smoke Sintético Read-Only Pós-Deploy na Borda
O repositório SHALL manter a biblioteca `supabase/functions/compartilhado/verificador_smoke_borda.ts` (com teste espelhado 1:1) e o workflow `.github/workflows/smoke-pos-deploy-borda.yml` para sondar de forma somente-leitura a disponibilidade HTTP e cabeçalhos obrigatórios de segurança em `arestaclimb.com` e nos Cloudflare Workers públicos.

#### Scenario: Verificação sintética detecta indisponibilidade ou remoção de cabeçalhos de segurança na borda
- **WHEN** qualquer alvo público retorna status HTTP divergente, falha de rede/timeout ou omite cabeçalho obrigatório (`Content-Security-Policy`, `X-Content-Type-Options`, `X-Frame-Options`, `X-Robots-Tag`, `Cache-Control`)
- **THEN** `executarSmokeBorda` reporta todos os alvos reprovados com diagnóstico explícito e o executável retorna código de saída não zero
