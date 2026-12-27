# Design

## Context

Ver `proposal.md` para motivação. O workflow `.github/workflows/pr-code-validator.yml` já sobe um stack Supabase Docker real no job `smoke-exclusao-conta-docker` com todas as migrações aplicadas (`PostgreSQL + PostgREST + GoTrue + Storage`) e exporta `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY` e `SUPABASE_DB_URL`.

## Goals / Non-Goals

**Goals:**
- Executar um "Security Advisor SQL" automatizado diretamente contra o catálogo do PostgreSQL real em todo PR.
- Exercitar casos negativos e positivos de RLS via HTTP PostgREST real com JWTs reais emitidos pelo GoTrue.
- Validar políticas e restrições reais do Supabase Storage (`feedback_anexos` e `avatars`).
- Reutilizar a mesma instância Supabase Docker já iniciada no CI, mantendo o acréscimo de tempo abaixo de 10 segundos.

**Non-Goals:**
- Alterar migrations existentes (salvo se a auditoria descobrir alguma brecha real no schema atual).
- Testar as Edge Functions `app-feedback` ou `git-proxy`/`create-pr` (escopo do PR 6).

## Decisions

1. **Arquivo dedicado `supabase/tests/auditoria_seguranca_postgres_docker_test.ts`**:
   - Mantém separação clara entre a jornada funcional de exclusão/comunidade/clima (`smoke_exclusao_conta_docker_test.ts`) e as invariantes transversais de segurança de banco/RLS/Storage.
   - Por terminar em `_test.ts`, cumpre nativamente o espelhamento 1:1 verificado por `validador_arquitetura_testes.ts`.
   - Utiliza cabeçalho SPDX `MPL-2.0` conforme `validador_cabecalhos_spdx_test.ts`.
2. **Isolamento de dados de teste por `crypto.randomUUID()`**:
   - Usuários e linhas de teste usam sufixos aleatórios e são limpos em bloco `finally` para não interferir com `smoke_exclusao_conta_docker_test.ts` rodando na mesma instância Supabase Docker.
3. **Verificação de Storage real via API HTTP (`/storage/v1/object/...`)**:
   - Testa a rejeição real de `text/html` e `image/svg+xml` no bucket `feedback_anexos` usando a chave secreta `sb_secret_*` (que ainda respeita `allowed_mime_types` e `file_size_limit` configurados no bucket!) e a ausência de listagem pública via `POST /storage/v1/object/list/feedback_anexos` como `anon`.

## Risks / Trade-offs

- [Falso positivo em funções criadas por extensões do Postgres em `public`] → Mitigado filtrando funções pertencentes a extensões (`NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')`) e inspecionando apenas funções autorais nos schemas `public` e `interno`.
