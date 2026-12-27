# seguranca-postgres-rls Specification

## Purpose

Garantir via testes automatizados em PostgreSQL/PostgREST/GoTrue/Storage reais (Supabase Docker no CI) que todas as invariantes de segurança de catálogo, RLS e Storage permaneçam íntegras a cada Pull Request.

## Requirements

### Requirement: Auditoria de Catálogo PostgreSQL (Security Advisor SQL)
A suíte de auditoria em Docker SHALL consultar o catálogo real do PostgreSQL após a aplicação integral de `supabase/migrations/` e falhar o CI caso qualquer invariante estrutural de segurança seja violada.

#### Scenario: Todas as tabelas em `public` possuem RLS habilitado e privilégios perigosos revogados
- **WHEN** a auditoria inspeciona `pg_tables` e `information_schema.role_table_grants` no banco com todas as migrações aplicadas
- **THEN** 100% das tabelas do schema `public` possuem `rowsecurity = true` e zero tabelas concedem `TRUNCATE`, `TRIGGER` ou `REFERENCES` aos roles `anon` ou `authenticated`

#### Scenario: Funções `SECURITY DEFINER` fixam `search_path`, funções internas revogam `EXECUTE` e `pg_net` reside fora de `public`
- **WHEN** a auditoria inspeciona `pg_proc` e `pg_extension` nos schemas `public` e `interno`
- **THEN** toda função `SECURITY DEFINER` possui `search_path` explícito em `proconfig`, funções internas/triggers (`limpar_auditoria_sessoes_antigas`, `hidratar_avatar_interacoes_comunidade`, `validar_contribuicao_unica_alerta`) não concedem `EXECUTE` a `PUBLIC`/`anon`/`authenticated`, e a extensão `pg_net` não está instalada no schema `public`

### Requirement: Matriz Red-Team de RLS em PostgREST e Políticas de Storage
A suíte de auditoria em Docker MUST exercitar acessos reais autenticados e anônimos via PostgREST e Supabase Storage API comprovando isolamento entre usuários e rejeição de anexos fora dos limites configurados.

#### Scenario: Isolamento entre usuários em `sugestoes_branches`, `auditoria_sessoes_previa`, `feedback_diagnosticos` e `processed_feedbacks`
- **WHEN** requisições reais via PostgREST são executadas como `anon`, `usuarioA`, `usuarioB` e `membroEquipe` (`app_metadata.equipe_aresta = true`)
- **THEN** `anon` não lê nenhuma das tabelas restritas, `usuarioA` visualiza apenas seus próprios registros em `sugestoes_branches` e `auditoria_sessoes_previa` (sem conseguir alterar/excluir nem ver registros de `usuarioB`), usuário comum recebe lista vazia em `feedback_diagnosticos` e `processed_feedbacks`, e `membroEquipe` visualiza os registros de `feedback_diagnosticos`

#### Scenario: Supabase Storage bloqueia listagem pública, MIME proibido e arquivos acima do limite
- **WHEN** a auditoria valida `storage.buckets` e tenta listar `feedback_anexos` como `anon` ou enviar arquivos com MIME `text/html` / `image/svg+xml` ou tamanho acima do limite configurado
- **THEN** os limites de tamanho e MIME dos buckets `feedback_anexos` e `avatars` estão ativos, listagem pública retorna vazio ou erro de permissão, e uploads com MIME não autorizado ou tamanho excessivo são rejeitados pelo Storage real
