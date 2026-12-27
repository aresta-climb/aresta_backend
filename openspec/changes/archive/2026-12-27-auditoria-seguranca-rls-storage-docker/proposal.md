# Proposal

## Why

A migração `20261225180000_blindagem_seguranca_rls_storage_funcoes.sql` endureceu RLS, privilégios de tabelas, funções `SECURITY DEFINER`, extensão `pg_net` e políticas do Supabase Storage, mas essas invariantes de segurança ainda não possuem uma suíte dedicada de regressão (Security Advisor SQL + Red-Team PostgREST/Storage) rodando no container Docker de CI. Sem essa auditoria automática, uma futura migração pode criar uma tabela sem RLS, uma função `SECURITY DEFINER` sem `search_path`, ou vazar linhas de `sugestoes_branches`, `auditoria_sessoes_previa`, `feedback_diagnosticos` e `processed_feedbacks`.

**Dispensa explícita de PEA (Princípio X):** trata-se exclusivamente de testes automatizados de auditoria de segurança sobre o banco Supabase Docker no CI, sem nova funcionalidade de produto nem alteração de contratos em `aresta_api`.

## What Changes

- Criar `supabase/tests/auditoria_seguranca_postgres_docker_test.ts` executando sobre o Supabase Docker efêmero já iniciado no CI:
  1. **Security Advisor SQL sobre o catálogo PostgreSQL**: verifica que 100% das tabelas do schema `public` possuem `rowsecurity = true`, que 100% das funções `SECURITY DEFINER` em `public` e `interno` fixam `search_path` explícito, que nenhuma função interna/trigger concede `EXECUTE` a `PUBLIC`/`anon`/`authenticated`, que nenhuma tabela em `public` concede `TRUNCATE`/`TRIGGER`/`REFERENCES` a `anon`/`authenticated`, que `pg_net` reside fora de `public` (`extensions`), e que os buckets `feedback_anexos` e `avatars` mantêm seus limites de tamanho e MIME.
  2. **Matriz Red-Team PostgREST e Storage**: cria 3 usuários reais no GoTrue (`usuarioA`, `usuarioB`, `membroEquipe` com `app_metadata.equipe_aresta = true`) e valida isolamento estrito (positivo e negativo) em `sugestoes_branches`, `auditoria_sessoes_previa`, `feedback_diagnosticos`, `processed_feedbacks` e `storage.objects` (bloqueio de listagem pública, bloqueio de MIME proibido como `text/html` e `image/svg+xml`, e bloqueio de upload acima do limite).
- Integrar a execução de `supabase/tests/auditoria_seguranca_postgres_docker_test.ts` no job `smoke-exclusao-conta-docker` de `.github/workflows/pr-code-validator.yml` reutilizando a mesma instância Supabase Docker sem custo de boot adicional.

## Capabilities

### New Capabilities
- `seguranca-postgres-rls`: Auditoria executável de catálogo PostgreSQL (Security Advisor SQL) e matriz Red-Team de RLS e Supabase Storage no CI em Docker.

### Modified Capabilities
- Nenhum requisito existente precisa ser alterado.

## Impact

- `supabase/tests/auditoria_seguranca_postgres_docker_test.ts`
- `.github/workflows/pr-code-validator.yml`
