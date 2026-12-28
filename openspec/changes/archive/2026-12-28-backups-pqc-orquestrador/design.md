# Design: Orquestrador Diário de Backups PQC, CLIs, Workflow e Smoke E2E (PMA-0058 — Fatia 2/2)

## Context

Com a fundação da **Fatia 1** (`backups-pqc-fundacao`, PR #128) já concluída e testada com 100% de cobertura nos 12 módulos e Fakes críticos, a **Fatia 2** conecta todos os componentes no orquestrador diário dos 5 alvos, entrega os 2 utilitários locais de recuperação e purga emergencial, documenta o runbook operacional, adiciona o workflow agendado com cadeia de suprimentos verificada e instala um smoke test E2E real em Supabase Postgres 17 Docker + SQLite no CI.

## Goals / Non-Goals

**Goals:**
- Orquestrar os 5 alvos (`supabase_postgres`, `cloudflare_d1`, `r2_aresta_perfil`, `r2_fixalog_laudos` filtrado estritamente pelo prefixo `"laudos/"`, e `supabase_storage_feedback` com resolução *lazy* de `sb_secret_*` dentro do isolamento do Alvo 5) com isolamento total de falhas, validação pré-criptografia, anti-sobrescrita em substituições de objetos, retomada idempotente pós-falha parcial de rede no Drive, rotação 30d com piso 7, quarentena 30d sem Lixeira, alertas calibrados no Sentry (`servico: "aresta-backend-backup-diario-drive"`) e dead-man's switch no Sentry Crons (`aresta-backend-backup-diario-drive`, `checkInId` 32-hex).
- Fornecer `restaurar_objetos_backup.ts` (validação de `sha256_age` + `sha256_origem`, filtros `--chave`/`--todos`/`--incluir-quarentena`/`--dry-run`) e `purgar_emergencia_drive.ts` (`DELETE` definitivo idempotente em `ativos` e `quarentena`, `--confirmar-purga-permanente`, auditoria sem PII).
- Fixar `FiloSottile/age v1.4.0` por SHA-256 (`63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd`) e `postgresql-client-17` (via PGDG oficial com `/usr/lib/postgresql/17/bin` precedendo `$GITHUB_PATH` e asserção `pg_dump --version | grep -E ' 17\.'`) tanto no workflow diário quanto no job E2E do `pr-code-validator.yml`.
- Garantir **100.0% real de cobertura de linhas** nos 3 novos módulos críticos em `scripts/backups/` (exercitando inclusive `if (import.meta.main)` via subprocesso real `Deno.Command`), Mutation Score `>= 80%` nos 3 módulos novos e aprovação real no smoke test Docker do CI.

**Non-Goals:**
- Não inclui alterações em `arestaclimb.com` (já concluídas no PR #52) nem provisionamento manual de secrets/OAuth no GitHub e Google Cloud (listados no runbook e no relatório final para execução humana pós-merge).

## Decisions

1. **Isolamento estrito do prefixo `"laudos/"` no Alvo 4 (`r2_fixalog_laudos`)**:
   - Conforme `cloudflare/fixalog/src/index.ts`, o bucket `fixalog-laudos` armazena tanto laudos assinados permanentes sob `laudos/{idSessao}/v{versao}.epub` quanto fragmentos temporários de upload multipart sob `staging/{idSessao}/{sha256}/chunk_{index}` (removidos ao concluir o upload ou após 7 dias por `limparStagingExpiradoNoR2`).
   - O Alvo 4 chama estritamente `clienteR2.listarObjetos("fixalog-laudos", "laudos/")`, impedindo que chunks efêmeros `staging/` entrem em `manifesto.json`, gerem falsos-positivos de incidente no Sentry (`removidos >= 1`) ou acionem a trava Fail-Fast de listagem vazia.
2. **`pg_dump` sanitizado + restauração transacional compatível com role `postgres` sem `rolsuper` (Supabase Postgres 17)**:
   - `executarDumpPostgres` escreve o dump em arquivo temporário via `--file=<tmp>` (`--format=custom --compress=0 --no-owner --no-privileges --schema=public --schema=auth --schema=storage --schema=supabase_migrations`), remove o arquivo em `finally` e sanitiza explicitamente `dbUrl` e qualquer padrão `postgres(?:ql)?:\/\/[^\s'"]+` de `stderr` e exceções antes de propagar ou enviar ao Sentry (evitando vazamento de credenciais para Issues públicas via `aresta-alertas-worker`).
   - Valida `tamanho > 0` e `pg_restore --list <tmp>` exigindo `TABLE DATA public perfis` e `TABLE DATA auth users`.
   - Na imagem `supabase/postgres:17.x` (Docker e produção), a role `postgres` tem `rolsuper = false`, portanto `pg_restore --disable-triggers` aborta com `permission denied: "RI_ConstraintTrigger_..." is a system trigger` e `storage.protect_delete` bloqueia limpeza direta de `storage.*`.
   - Alinhado à `PMA-0058-anexo-tecnico.md` §§5–6, `filtrarListaRestauracaoPostgres(listagem)` remove entradas `TABLE DATA` e `SEQUENCE SET` de tabelas de controle de migração (`supabase_migrations.*`, `auth schema_migrations`, `storage migrations`). A restauração gera o stream SQL de dados via `pg_restore --data-only --no-owner --no-privileges --use-list=<lista> --file=- <dump>` (sem `--disable-triggers`) e executa em **transação atômica única** (`psql --single-transaction -v ON_ERROR_STOP=1`) contendo:
     1. `SET LOCAL session_replication_role = 'replica';`
     2. `SET LOCAL storage.allow_delete_query = 'true';`
     3. Bloco `DO $$ ... $$` executando `DELETE FROM %I.%I` dinâmico em todas as tabelas base em `public`, `auth` e `storage` exceto tabelas de controle de migração (`auth.schema_migrations`, `storage.migrations`, `supabase_migrations.*`) — evitando `SQLSTATE 42501` de `TRUNCATE ... RESTART IDENTITY` em sequences de propriedade de `supabase_auth_admin`/`supabase_storage_admin` (o stream `pg_restore` reajusta as sequences via `pg_catalog.setval`);
     4. Stream SQL de dados emitido pelo `pg_restore`;
     5. `SET LOCAL session_replication_role = 'origin';`
3. **Ordem anti-sobrescrita e retomada idempotente pós-falha parcial no Drive**:
   - Em `sincronizarAlvoObjetosNoDrive`, antes de `moverArquivo`, consulta o conjunto de `id`s presentes em `listarArquivosEmPasta(pastaAtivosId)`: se o `drive_file_id` já saiu de `ativos/` numa tentativa anterior interrompida antes de persistir `manifesto.json`, registra a entrada em `quarentena` sem re-executar `moverArquivo`.
   - Em `substituidosParaQuarentena`, o arquivo anterior é movido para `_quarentena/AAAA-MM-DD/` **antes** de enviar o novo `${sha256(chave)}.age` para `ativos/`.
   - Na exclusão definitiva (expurgo > 30d e `purgar_emergencia_drive.ts`), usa helper `excluirArquivoDriveIdempotente` que trata `HTTP 404` / `"não encontrado"` como já excluído (mantendo erros 401/403/5xx como Fail-Fast), evitando deadlock permanente caso o processo caia entre o `DELETE` e o upload final de `manifesto.json`.
   - `manifesto.json` só é gravado no Drive (confirmando `sha256Checksum`) ao final do alvo.
4. **Isolamento real do Alvo 5 (`resolverChaveSecretaSupabase` *lazy*) e erros fatais de configuração**:
   - Na CLI (`executarCliOrquestradorBackups`), o Alvo 5 (`supabase_storage_feedback`) recebe um provedor *lazy* que chama `resolverChaveSecretaSupabase` somente **dentro** do `try/catch` isolado do Alvo 5; assim, falha em `api.supabase.com` ou expiração de `SUPABASE_ACCESS_TOKEN` derruba exclusivamente o Alvo 5 e preserva os outros 4 alvos.
   - Falhas fatais de configuração global (ex.: `BACKUP_AGE_PUBLIC_KEYS` inválido ou credencial Drive ausente) são reportadas ao Sentry (`relator_sentry.ts`) e encerram o check-in do Sentry Crons como `error` quando `!dryRun` antes de retornar código `1`.
   - Em `--dry-run`, nenhum check-in é enviado ao monitor de produção `aresta-backend-backup-diario-drive`.
5. **Paridade `postgresql-client-17` no `ubuntu-latest` contornando `pg_wrapper`**:
   - Como runners `ubuntu-latest` (24.04) têm cluster local `16/main` pré-instalado, `/usr/bin/pg_dump` (`pg_wrapper`) seleciona PG 16 mesmo após instalar `postgresql-client-17`. Ambos os workflows (`backup-diario-google-drive.yml` e `smoke-backup-restauracao-pqc`) instalam `postgresql-client-17` via PGDG, adicionam `echo "/usr/lib/postgresql/17/bin" >> "$GITHUB_PATH"` e validam Fail-Fast com `pg_dump --version | grep -E ' 17\.'`.
6. **100.0% de cobertura real incluindo `if (import.meta.main)` e Regra do Escoteiro no `lint-deno`**:
   - Cada um dos 3 novos CLIs (`orquestrador_backups_drive.ts`, `restaurar_objetos_backup.ts`, `purgar_emergencia_drive.ts`) tem seu bloco `if (import.meta.main)` exercitado via subprocesso real `Deno.Command` no respectivo `_test.ts` (herdando `DENO_COVERAGE` do runner), permitindo exigir `--critico ...:100` nos 3 módulos no `pr-code-validator.yml` com consistência total.
   - Ao incluir `supabase/tests` no `lint-deno`, corrigimos também o import não utilizado `assert` em `supabase/tests/smoke_colaboracao_feedback_docker_test.ts:8` (Regra do Escoteiro — `AGENTS.md` Princípio VII).

## Matriz de Integração Transversal

| Ponto de Integração no Repositório | Estado Atual | Ação Obrigatória nesta Fatia |
| :--- | :--- | :--- |
| `scripts/compartilhado/cliente_google_drive.ts` & `cliente_r2_s3.ts` | Prontos na Fatia 1 (100% cobertos) | Consumidos diretamente por `orquestrador_backups_drive.ts`, `restaurar_objetos_backup.ts` e `purgar_emergencia_drive.ts` |
| `scripts/backups/{cliente_d1_export,cliente_storage_supabase,criptografador_age,manifesto_backup,cliente_sentry_crons}.ts` | Prontos na Fatia 1 (100% cobertos) | Compostos no orquestrador e nos CLIs locais (respeitando `MetadadosArquivoDrive.tamanhoBytes` e suporte a objetos `0 bytes`) |
| `cloudflare/fixalog/src/index.ts` (bucket `fixalog-laudos`) | Armazena `laudos/...` e `staging/...` no mesmo bucket | Alvo 4 lista estritamente prefixo `"laudos/"` isolando `staging/` (coberto em teste dedicado) |
| `supabase/functions/compartilhado/relator_sentry.ts` (`relatarErroSentry` + `RelatorSentryFake`) & `cloudflare/alertas/src/classificador_ambiente_sentry.ts` | Roteia por `servico` contendo `"backend"` e publica `erro.message` em Issues | Integrado no orquestrador com `servico: "aresta-backend-backup-diario-drive"` e sanitização estrita contra vazamento de URIs/credenciais |
| `aresta_api/sql/generated/ts/{fixalog_d1_sql,catalogo_d1_sql}.ts` | Submódulo `f1d68d5` | Consumido diretamente no E2E SQLite (`smoke_backup_restauracao_pqc_docker_test.ts`) |
| `.github/workflows/backup-diario-google-drive.yml` | Inexistente | Criar workflow diário `0 5 * * *` + `workflow_dispatch` (`dry_run`), SPDX MPL-2.0, Actions SHA-40, `age v1.4.0` SHA-256, `postgresql-client-17` no `$GITHUB_PATH` + check `17.` |
| `.github/workflows/pr-code-validator.yml` & `supabase/tests/smoke_colaboracao_feedback_docker_test.ts` | `testar-compartilhado-e-backups` (12 críticos); `supabase/tests` fora do `lint-deno` (1 import `assert` não usado) | Adicionar `--critico` 100% para os 3 novos CLIs, incluir `supabase/tests` no `lint-deno` (removendo `assert` não usado pela Regra do Escoteiro), adicionar job paralelo `smoke-backup-restauracao-pqc` + `RES_SMOKE_BACKUP` em `validacao-geral` |
| `supabase/functions/compartilhado/validador_cabecalhos_spdx_test.ts` | Valida SPDX e workflows PEA-0040 / GCP / deploy | Adicionar auditoria estática de `backup-diario-google-drive.yml` (SHA-40, SHA-256 `age`, `/usr/lib/postgresql/17/bin`, `pg_dump --version`, `cron: "0 5 * * *"`, secrets isolados) e `RES_SMOKE_BACKUP` em `pr-code-validator.yml` |
| `supabase/functions/compartilhado/auditor_mutacao.ts` + `_test.ts` | 8 alvos críticos | Adicionar `orquestrador_backups_drive.ts`, `restaurar_objetos_backup.ts` e `purgar_emergencia_drive.ts` em `ALVOS_MUTACAO_CRITICOS` (11 alvos) e atualizar `auditor_mutacao_test.ts` |
| `scripts/backups/README.md` e `README.md` raiz | `scripts/backups/README.md` inexistente | Criar runbook completo (setup, restauração Postgres sem `rolsuper`, limpeza prévia D1, token R2 escrita na restauração de objetos, purga emergencial) e referenciar no `README.md` raiz |
| Harnesses de caos, smoke test pós-build e jornada ponta a ponta | `smoke-exclusao-conta-docker` cobre contas/comunidade/feedback | Novo `smoke_backup_restauracao_pqc_docker_test.ts` prova jornada E2E real (Postgres 17 Docker + Storage local + SQLite D1 + `zstd` + `age` PQC + restauração transacional + purga); `orquestrador_backups_drive_test.ts` cobre matriz de caos determinística (incluindo retomada idempotente pós-falha parcial no Drive e falha lazy do Alvo 5); robô caótico mobile: `N/A` |

## Risks / Trade-offs

- **[Colisão de triggers/PKs ou ausência de `rolsuper` no `pg_restore` do Supabase Postgres 17]** → Mitigado usando transação atômica `psql --single-transaction` com `SET LOCAL session_replication_role = 'replica'; SET LOCAL storage.allow_delete_query = 'true';` + `DELETE FROM %I.%I` dinâmico (excluindo tabelas de controle de migração) + stream SQL de `pg_restore --data-only --no-owner --no-privileges --use-list=... --file=-`, validado continuamente em cada PR no job `smoke-backup-restauracao-pqc`.
- **[Divergência de versão do `pg_wrapper` no Ubuntu 24.04 (`pg_dump` 16 vs. servidor 17)]** → Mitigado instalando `postgresql-client-17` via PGDG, adicionando `/usr/lib/postgresql/17/bin` ao `$GITHUB_PATH` e falhando Fail-Fast se `pg_dump --version` não iniciar em `17.`.
- **[Falha parcial de rede entre mutação no Drive e gravação do `manifesto.json`]** → Mitigado pela retomada idempotente em `sincronizarAlvoObjetosNoDrive` e `purgar_emergencia_drive.ts` (checando `ativos/` antes de mover e tratando `404`/inexistente como já purgado).
