# Tasks

## 1. Suíte de Auditoria de Segurança PostgreSQL / RLS / Storage

- [x] 1.1 Criar `supabase/tests/auditoria_seguranca_postgres_docker_test.ts` com cabeçalho SPDX MPL-2.0 cobrindo: (a) Security Advisor SQL sobre catálogo PostgreSQL (`pg_tables`, `pg_proc`, `role_table_grants`, `pg_extension`, `storage.buckets`), (b) matriz Red-Team PostgREST para `sugestoes_branches`, `auditoria_sessoes_previa`, `feedback_diagnosticos` e `processed_feedbacks`, e (c) testes de Storage real (`feedback_anexos` e `avatars`)
- [x] 1.2 Integrar `supabase/tests/auditoria_seguranca_postgres_docker_test.ts` no job `smoke-exclusao-conta-docker` de `.github/workflows/pr-code-validator.yml` e verificar conformidade com `validador_arquitetura_testes_test.ts`, `validador_cabecalhos_spdx_test.ts` e type-check Deno (`deno check`)

## Workflow follow-up

- Arquivar a mudança OpenSpec sincronizando `openspec/specs/seguranca-postgres-rls/spec.md`.
- Abrir Pull Request com commit DCO (`-s`), validar execução real no Supabase Docker do CI e realizar merge na `main`.
