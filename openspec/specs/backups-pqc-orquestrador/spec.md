# backups-pqc-orquestrador Specification

## Purpose

Define a camada executável da **PMA-0058** em `aresta_backend`: orquestrador diário dos 5 alvos de backup criptografados em PQC (`age` X-Wing) para o Google Drive, CLIs locais de restauração e purga emergencial, runbook operacional, workflow GitHub Actions com supply-chain verificada e smoke test E2E real de restauração em PostgreSQL 17 Docker + SQLite no CI.

## Requirements

### Requirement: Orquestração diária independente dos 5 alvos de backup PQC com isolamento de falhas e Sentry Crons
O módulo `scripts/backups/orquestrador_backups_drive.ts` SHALL orquestrar independentemente os 5 alvos com chaves `BACKUP_AGE_PUBLIC_KEYS` validadas, prefixo `"laudos/"` em `r2_fixalog_laudos`, resolução lazy de `sb_secret_*` no Alvo 5, sanitização de URIs `postgres(ql)://` em erros, retomada idempotente no Drive, Sentry Crons (`aresta-backend-backup-diario-drive`) e exit code 1 em falhas.

#### Scenario: Execução completa dos 5 alvos isola `laudos/` de `staging/`, confirma SHA-256, rotaciona e fecha check-in ok
- **WHEN** os 5 alvos executam com sucesso em modo real (`dryRun: false`) com objetos `laudos/...` e chunks efêmeros `staging/...` no bucket `fixalog-laudos`
- **THEN** o Alvo 4 SHALL listar estritamente o prefixo `"laudos/"` ignorando `staging/`; Postgres (`pg_dump` custom validado via `pg_restore --list`) e D1 (`exportarBancoD1` validado em SQLite `:memory:`) SHALL ser comprimidos com `zstd -3`, criptografados com `age` PQC, enviados com `sha256Checksum` e rotacionados (> 30d preservando piso 7); os 3 alvos de objetos SHALL mover substituídos para `_quarentena/AAAA-MM-DD/` antes do novo upload, enviar novos/alterados, mover removidos para quarentena, purgar quarentena > 30d via `DELETE` permanente, gravar `manifesto.json` confirmado e fechar check-in Sentry Crons (`checkInId` 32-hex) como `ok`

#### Scenario: Retomada idempotente pós-falha parcial de rede no Drive evita loop permanente
- **WHEN** uma execução anterior moveu um arquivo de `ativos/` para `_quarentena/` ou excluiu um item expirado antes de sofrer erro de rede ao gravar `manifesto.json`
- **THEN** a execução seguinte SHALL verificar presença em `ativos/` antes de `moverArquivo` (registrando em quarentena sem re-mover se já movido) e tratar `404`/inexistente como já purgado na exclusão definitiva, concluindo e atualizando `manifesto.json` com sucesso

#### Scenario: Falha em 1 dos 5 alvos (ou em `resolverChaveSecretaSupabase`) preserva os outros 4, sanitiza URIs e retorna exit 1
- **WHEN** 1 alvo falha (ex.: `pg_dump` com URI no `stderr`, `resolverChaveSecretaSupabase` fora do ar no Alvo 5, `invalid_grant` no OAuth, bucket vazio sobre manifesto populado ou divergência `sha256Checksum`)
- **THEN** o orquestrador SHALL sanitizar `dbUrl` e qualquer padrão `postgres(ql)://...` antes de reportar via `relator_sentry.ts` (`servico: "aresta-backend-backup-diario-drive"`), congelar rotação/manifesto apenas do alvo falho, continuar os outros 4 alvos, fechar check-in Sentry Crons como `error` e retornar `sucessoTotal: false` (exit code `1` na CLI)

#### Scenario: Modo `--dry-run` planeja sem mutar Drive nem poluir histórico do Sentry Crons
- **WHEN** o orquestrador executa com `dryRun: true`
- **THEN** SHALL validar dumps e planos de sincronização sem gravar, mover ou excluir arquivos no Google Drive e sem emitir check-in `ok`/`error` ao monitor de produção do Sentry Crons

#### Scenario: Credenciais da CLI são estritamente isoladas sem fallback para Data Lake ou JWT legado
- **WHEN** `executarCliOrquestradorBackups` resolve variáveis de ambiente
- **THEN** SHALL ler exclusivamente `GOOGLE_DRIVE_BACKUP_*`, `R2_BACKUP_*`, `CLOUDFLARE_BACKUP_D1_API_TOKEN`, `BACKUP_AGE_PUBLIC_KEYS`, `SUPABASE_DB_POOLER_URL`, `SUPABASE_ACCESS_TOKEN`, `SUPABASE_PROJECT_ID`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_CATALOGO_D1_DATABASE_ID` e `SENTRY_DSN`, falhando Fail-Fast (com relato ao Sentry e check-in `error` quando `!dryRun`) sem jamais cair em `GOOGLE_DRIVE_*`, `R2_DINAMICO_*` ou `SUPABASE_SERVICE_ROLE_KEY`

### Requirement: Utilitário local de restauração de objetos com validação dupla de SHA-256
O módulo `scripts/backups/restaurar_objetos_backup.ts` SHALL autenticar no Drive de backup, ler e validar `manifesto.json` do alvo escolhido, selecionar entradas por `--chave <prefixo_ou_exata>` ou `--todos` (opcionalmente `--incluir-quarentena`), verificar `sha256_age` antes de descriptografar com `age -d -i`, verificar `sha256_origem` após descriptografar e reenviar ao R2 ou Supabase Storage de destino com `Content-Type` compatível.

#### Scenario: Restauração seletiva, completa e de quarentena valida integridade antes e depois da descriptografia
- **WHEN** o operador executa `restaurarObjetosDoBackup` para `r2_aresta_perfil`, `r2_fixalog_laudos` ou `supabase_storage_feedback` com `--chave` ou `--todos` (com ou sem `--incluir-quarentena` e `--dry-run`)
- **THEN** SHALL rejeitar combinações inválidas de flags ou filtro sem correspondências, falhar Fail-Fast se `sha256_age` ou `sha256_origem` divergir e reenviar os bytes íntegros ao destino quando `dryRun: false`

### Requirement: Utilitário local de purga emergencial imediata sem Lixeira, idempotente e sem PII
O módulo `scripts/backups/purgar_emergencia_drive.ts` SHALL remover definitivamente do Google Drive (sem Lixeira, tratando `404`/já ausente de forma idempotente) todas as cópias de uma chave exata encontradas em `ativos` e em `quarentena` do `manifesto.json`, exigindo `--confirmar-purga-permanente` fora de `--dry-run`, persistindo o manifesto atualizado com confirmação `sha256Checksum` e emitindo resumo sem PII.

#### Scenario: Purga emergencial elimina todas as cópias ativas e em quarentena e suporta retomada idempotente
- **WHEN** `purgarObjetoEmergencialDrive` recebe `--alvo`, `--chave` exata e `--confirmar-purga-permanente` para uma chave presente em `ativos` e/ou `quarentena` (mesmo que uma cópia já tenha sido removida em tentativa anterior interrompida)
- **THEN** SHALL invocar exclusão definitiva idempotente para cada `drive_file_id` encontrado, remover as entradas de `ativos` e `quarentena`, gravar `manifesto.json` confirmando `sha256Checksum` e imprimir resumo contendo apenas o alvo, o hash SHA-256 da chave e a contagem de arquivos excluídos

#### Scenario: Purga sem confirmação explícita ou para chave ausente falha Fail-Fast
- **WHEN** o comando é chamado sem `--confirmar-purga-permanente` (e sem `--dry-run`) ou com chave inexistente no manifesto
- **THEN** SHALL abortar imediatamente sem alterar o Google Drive nem o `manifesto.json`

### Requirement: Workflow diário GitHub Actions com cadeia de suprimentos verificada, PG 17 no PATH e Runbook operacional
O repositório SHALL fornecer `.github/workflows/backup-diario-google-drive.yml` (SPDX MPL-2.0, `cron: "0 5 * * *"`, `workflow_dispatch` com `dry_run`, `permissions: { contents: read }`, `concurrency` serializada, Actions SHA-40, `postgresql-client-17` com `/usr/lib/postgresql/17/bin` no `$GITHUB_PATH` e check `17.`, `zstd`, `sqlite3`, `age v1.4.0` validado por SHA-256 pinado e secrets dedicados) e `scripts/backups/README.md`.

#### Scenario: Auditoria estática verifica supply-chain, PG 17 no PATH, cron e isolamento de secrets do workflow de backup
- **WHEN** `validador_cabecalhos_spdx_test.ts` valida `.github/workflows/backup-diario-google-drive.yml` e `.github/workflows/pr-code-validator.yml`
- **THEN** SHALL confirmar cabeçalho SPDX MPL-2.0, Actions pinadas por SHA-40, `/usr/lib/postgresql/17/bin` no `$GITHUB_PATH` + `pg_dump --version | grep -E ' 17\.'`, verificação `sha256sum` do tarball `age`, `cron: "0 5 * * *"`, ausência de secrets do Data Lake (`GOOGLE_DRIVE_REFRESH_TOKEN` / `R2_DINAMICO_*` / `SUPABASE_SERVICE_ROLE_KEY`) e inclusão de `RES_SMOKE_BACKUP` em `validacao-geral`

### Requirement: Smoke Test E2E real de backup e restauração PQC em PostgreSQL 17 Docker e SQLite no CI
O repositório SHALL manter `supabase/tests/smoke_backup_restauracao_pqc_docker_test.ts` executado no job bloqueante `smoke-backup-restauracao-pqc` de `.github/workflows/pr-code-validator.yml`, provando backup + `zstd` + `age` PQC + descriptografia + restauração transacional compatível com role `postgres` sem `rolsuper` em PostgreSQL 17 e round-trip completo em SQLite (`DDL_COMPLETO` de `aresta_api`).

#### Scenario: Ciclo completo de backup PQC e restauração em Supabase Docker e SQLite preserva 100% dos registros
- **WHEN** o job `smoke-backup-restauracao-pqc` executa com `age-keygen -pq` efêmero, `postgresql-client-17` no `$GITHUB_PATH`, `zstd`, `sqlite3` e Supabase local
- **THEN** SHALL executar `pg_restore --data-only --no-owner --no-privileges --use-list=<lista> --file=-` em transação atômica `psql --single-transaction -v ON_ERROR_STOP=1` com `SET LOCAL session_replication_role = 'replica'` e `SET LOCAL storage.allow_delete_query = 'true'` após reset do banco, validando 100% dos registros restaurados em `auth.users`, `public.perfis`, `public.cadenas`, `public.interacoes_comunidade`, `public.pontos_calibracao_privados` e `storage.objects`, além de restauração real em `feedback_anexos` no Storage local, purga emergencial e round-trip completo das 4 tabelas canônicas D1 em SQLite
