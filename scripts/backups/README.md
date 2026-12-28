# Backups Diários Automáticos Criptografados Pós-Quânticos (`PMA-0058`)

Este diretório implementa o motor diário de cópias de segurança criptografadas (`age` híbrido pós-quântico **X-Wing**: `ML-KEM-768` + `X25519`, combinado com compressão `zstd -3`) enviadas para o Google Drive dedicado (`aresta-backups`), além dos utilitários locais de restauração e purga emergencial imediata.

---

## 1. Arquitetura dos 5 Alvos e Layout no Google Drive

| Alvo | Origem | Formato no Drive | Retenção / Quarentena | Alerta Sentry |
| :--- | :--- | :--- | :--- | :--- |
| `supabase_postgres` | Supabase PostgreSQL 17 (`public`, `auth`, `storage`, `supabase_migrations`) | `snapshots/supabase_postgres/supabase_pg_AAAA-MM-DD.dump.zst.age` | 30 dias (`DELETE` sem Lixeira, piso mínimo 7 íntegros) | Falha isolada + Crons `error` |
| `cloudflare_d1` | Cloudflare D1 `aresta-catalogo` | `snapshots/cloudflare_d1/d1_aresta_catalogo_AAAA-MM-DD.sql.zst.age` | 30 dias (`DELETE` sem Lixeira, piso mínimo 7 íntegros) | Falha isolada + Crons `error` |
| `r2_aresta_perfil` | Bucket R2 `aresta-perfil` | `objetos/r2_aresta_perfil/{manifesto.json,ativos/<sha256>.age,_quarentena/AAAA-MM-DD/}` | Quarentena 30 dias em substituição/remoção → `DELETE` definitivo | `warning` se `removidos > 10` ou `> 10%` |
| `r2_fixalog_laudos` | Bucket R2 `fixalog-laudos` (prefixo estrito `laudos/`, isolando `staging/`) | `objetos/r2_fixalog_laudos/{manifesto.json,ativos/<sha256>.age,_quarentena/AAAA-MM-DD/}` | Espelho permanente; quarentena 30 dias em remoção → `DELETE` definitivo | `warning` imediato para `>= 1` remoção/substituição |
| `supabase_storage_feedback` | Supabase Storage `feedback_anexos` (`sb_secret_*` lazy via Management API) | `objetos/supabase_storage_feedback/{manifesto.json,ativos/<sha256>.age,_quarentena/AAAA-MM-DD/}` | Espelho permanente; quarentena 30 dias em remoção → `DELETE` definitivo | `warning` imediato para `>= 1` remoção/substituição |

---

## 2. Configuração Inicial (One-Off — Execução Humana Local)

### 2.1 Gerar o Par de Chaves Pós-Quânticas `age` (`v1.4.0+`) Localmente

Nunca gere nem envie a chave privada para o GitHub Actions ou servidores remotos:

```bash
age-keygen -pq -o chave-backup-aresta-pq.txt
```

- Salve o arquivo `chave-backup-aresta-pq.txt` no cofre pessoal (Bitwarden) **e** nas cópias físicas da Folha de Emergência em locais distintos.
- Copie **apenas** a chave pública iniciada por `age1pq1...` para o secret `BACKUP_AGE_PUBLIC_KEYS` do GitHub (aceita múltiplas chaves públicas, uma por linha, para facilitar rotação ou chave reserva).

### 2.2 Criar Aplicativo OAuth 2.0 Exclusivo de Backups no Google Cloud

Para manter isolamento absoluto da camada fria climática (`PEA-0040`), crie um **Client ID OAuth 2.0 separado** (`In Production`, escopo único `drive.file`) e execute o utilitário compartilhado com o namespace exclusivo `GOOGLE_DRIVE_BACKUP`:

```bash
GOOGLE_DRIVE_BACKUP_CLIENT_ID="..." \
GOOGLE_DRIVE_BACKUP_CLIENT_SECRET="..." \
  deno run -A --config supabase/functions/deno.json \
    scripts/compartilhado/configurar_oauth_google_drive.ts \
    --pasta aresta-backups \
    --prefixo-env GOOGLE_DRIVE_BACKUP
```

### 2.3 Provisionar Secrets Isolados no GitHub Actions (`aresta-climb/aresta_backend`)

| Secret | Finalidade | Observação de Menor Privilégio |
| :--- | :--- | :--- |
| `GOOGLE_DRIVE_BACKUP_CLIENT_ID` / `_SECRET` / `_REFRESH_TOKEN` / `_PASTA_RAIZ_ID` | Aplicativo OAuth dedicado aos backups (`aresta-backups`) | 100% isolado de `GOOGLE_DRIVE_*` (`PEA-0040`) |
| `BACKUP_AGE_PUBLIC_KEYS` | 1+ chaves públicas `age1pq1...` | Somente criptografia; incapaz de descriptografar |
| `SUPABASE_DB_POOLER_URL` | URI do **Session Pooler IPv4** (`:5432`) do Supabase | Compatível com `ubuntu-latest` (IPv4-only) |
| `SUPABASE_ACCESS_TOKEN` / `SUPABASE_PROJECT_ID` | Resolução dinâmica de `sb_secret_*` para `feedback_anexos` | Sem uso de JWT legado `service_role` |
| `CLOUDFLARE_ACCOUNT_ID` / `CLOUDFLARE_CATALOGO_D1_DATABASE_ID` / `CLOUDFLARE_BACKUP_D1_API_TOKEN` | Exportação SQL oficial do D1 `aresta-catalogo` | Token restrito à permissão D1 Read/Export |
| `R2_BACKUP_ACCOUNT_ID` / `R2_BACKUP_ACCESS_KEY_ID` / `R2_BACKUP_SECRET_ACCESS_KEY` | Listagem e download S3 dos buckets `aresta-perfil` e `fixalog-laudos` | Token R2 estritamente **somente-leitura** |
| `SENTRY_DSN` | Relato de falhas, alertas calibrados e Sentry Crons | Roteia como `aresta-backend-backup-diario-drive` |

### 2.4 Conferir o Monitor Sentry Crons (*Dead-Man's Switch*)

O orquestrador envia automaticamente `monitor_config` nos check-ins:
- **Slug:** `aresta-backend-backup-diario-drive`
- **Cron (UTC):** `0 5 * * *`
- **Margem de tolerância (`checkin_margin`):** `120` minutos
- **Tempo máximo (`max_runtime`):** `60` minutos

---

## 3. Runbook de Restauração de Desastre (Por Camada)

### 3.1 Camada 1 — Supabase PostgreSQL 17 (`supabase_postgres`)

> **Atenção (role `postgres` sem `rolsuper` no Supabase):** **não** passe `--disable-triggers` ao `pg_restore`, pois no Supabase Postgres 17 a role `postgres` não possui `rolsuper` e `ALTER TABLE ... DISABLE TRIGGER ALL` aborta em `RI_ConstraintTrigger_*` (`permission denied`). Execute a carga em transação atômica com `SET LOCAL session_replication_role = 'replica'` e `SET LOCAL storage.allow_delete_query = 'true'`.

1. Em um projeto Supabase limpo (ou após recriação do banco), aplique todas as migrations para subir extensões gerenciadas (`pg_net`, `pgcrypto`, `pgsodium`), roles e estrutura:
   ```bash
   supabase db push --remote --password "$SUPABASE_DB_PASSWORD" --yes
   ```
2. Baixe o snapshot `.dump.zst.age` desejado do Google Drive e descriptografe/descomprima localmente com sua chave privada fora da nuvem:
   ```bash
   age -d -i chave-backup-aresta-pq.txt supabase_pg_AAAA-MM-DD.dump.zst.age \
     | zstd -d > supabase_pg.dump
   ```
3. Gere a lista filtrada de restauração excluindo as tabelas internas de controle de migrações (`auth.schema_migrations`, `storage.migrations`, `supabase_migrations.*`) e tabelas internas somente-leitura do Storage (`storage.buckets_vectors`, `storage.vector_indexes`, `storage.buckets_analytics`), e extraia o stream SQL de dados (ou filtre tabelas específicas com `-t` em restauração seletiva):
   ```bash
   pg_restore --list supabase_pg.dump \
     | grep -Ev '\b(TABLE DATA|SEQUENCE SET) (auth schema_migrations|storage (migrations|buckets_vectors|vector_indexes|buckets_analytics)|supabase_migrations [^ ]+)\b' \
     > lista_restauracao.txt

   pg_restore --data-only --no-owner --no-privileges \
     --use-list=lista_restauracao.txt \
     --file=dados_restauracao.sql \
     supabase_pg.dump
   ```
4. Execute a limpeza das tabelas de dados (`public`, `auth` e `storage`, preservando tabelas de migração) e a carga em **transação atômica única**:
   ```bash
   psql "$SUPABASE_DB_POOLER_URL" --single-transaction -v ON_ERROR_STOP=1 <<'SQL'
   SET LOCAL session_replication_role = 'replica';
   SET LOCAL storage.allow_delete_query = 'true';
   DO $$
   DECLARE r RECORD;
   BEGIN
     FOR r IN
       SELECT schemaname, tablename
       FROM pg_tables
       WHERE schemaname IN ('public', 'auth', 'storage')
         AND NOT (schemaname = 'auth' AND tablename = 'schema_migrations')
         AND NOT (schemaname = 'storage' AND tablename = 'migrations')
         AND has_table_privilege(current_user, format('%I.%I', schemaname, tablename), 'DELETE')
         AND has_table_privilege(current_user, format('%I.%I', schemaname, tablename), 'INSERT')
     LOOP
       EXECUTE format('DELETE FROM %I.%I', r.schemaname, r.tablename);
     END LOOP;
   END $$;
   \i dados_restauracao.sql
   SET LOCAL session_replication_role = 'origin';
   SQL
   ```
5. Valide contagens nas tabelas críticas:
   ```bash
   psql "$SUPABASE_DB_POOLER_URL" -c "
     SELECT 'auth.users' AS tabela, count(*) FROM auth.users
     UNION ALL SELECT 'public.perfis', count(*) FROM public.perfis
     UNION ALL SELECT 'public.cadenas', count(*) FROM public.cadenas
     UNION ALL SELECT 'public.interacoes_comunidade', count(*) FROM public.interacoes_comunidade
     UNION ALL SELECT 'public.pontos_calibracao_privados', count(*) FROM public.pontos_calibracao_privados
     UNION ALL SELECT 'storage.objects', count(*) FROM storage.objects;
   "
   ```

### 3.2 Camada 2 — Cloudflare D1 (`aresta-catalogo`)

1. Descriptografe e descomprima localmente:
   ```bash
   age -d -i chave-backup-aresta-pq.txt d1_aresta_catalogo_AAAA-MM-DD.sql.zst.age \
     | zstd -d > d1_aresta_catalogo.sql
   ```
2. **Se restaurar sobre um banco `aresta-catalogo` já existente**, limpe primeiro as 4 tabelas canônicas (pois a API `/export` do D1 emite `CREATE TABLE` sem `IF NOT EXISTS`):
   ```bash
   wrangler d1 execute aresta-catalogo --remote --command \
     "DROP TABLE IF EXISTS versoes_laudo_fixalog; DROP TABLE IF EXISTS laudos_fixalog; DROP TABLE IF EXISTS chaves_usuario_fixalog; DROP TABLE IF EXISTS deltas_catalogo;"
   ```
3. Aplique o dump e confira as contagens:
   ```bash
   wrangler d1 execute aresta-catalogo --remote --file=d1_aresta_catalogo.sql
   wrangler d1 execute aresta-catalogo --remote --command \
     "SELECT 'chaves_usuario_fixalog', count(*) FROM chaves_usuario_fixalog UNION ALL SELECT 'laudos_fixalog', count(*) FROM laudos_fixalog UNION ALL SELECT 'versoes_laudo_fixalog', count(*) FROM versoes_laudo_fixalog UNION ALL SELECT 'deltas_catalogo', count(*) FROM deltas_catalogo;"
   ```

### 3.3 Camada 3 — Objetos (`r2_aresta_perfil`, `r2_fixalog_laudos`, `supabase_storage_feedback`)

> **Atenção:** para alvos R2, a restauração exige um token S3 com permissão de **escrita** (`R2_RESTAURACAO_*`), distinto do token somente-leitura `R2_BACKUP_*` usado no GitHub Actions.

```bash
# Simulação (--dry-run) de um laudo específico (incluindo itens em _quarentena/)
GOOGLE_DRIVE_BACKUP_CLIENT_ID="..." \
GOOGLE_DRIVE_BACKUP_CLIENT_SECRET="..." \
GOOGLE_DRIVE_BACKUP_REFRESH_TOKEN="..." \
GOOGLE_DRIVE_BACKUP_PASTA_RAIZ_ID="..." \
R2_RESTAURACAO_ACCOUNT_ID="..." \
R2_RESTAURACAO_ACCESS_KEY_ID="..." \
R2_RESTAURACAO_SECRET_ACCESS_KEY="..." \
  deno run -A --config supabase/functions/deno.json \
    scripts/backups/restaurar_objetos_backup.ts \
    --alvo r2_fixalog_laudos \
    --chave laudos/<id_sessao>/v1.epub \
    --incluir-quarentena \
    --chave-privada ./chave-backup-aresta-pq.txt \
    --dry-run

# Restauração completa de feedback_anexos para o Supabase Storage
GOOGLE_DRIVE_BACKUP_CLIENT_ID="..." \
GOOGLE_DRIVE_BACKUP_CLIENT_SECRET="..." \
GOOGLE_DRIVE_BACKUP_REFRESH_TOKEN="..." \
GOOGLE_DRIVE_BACKUP_PASTA_RAIZ_ID="..." \
SUPABASE_URL="https://<ref>.supabase.co" \
SUPABASE_ACCESS_TOKEN="..." \
SUPABASE_PROJECT_ID="<ref>" \
  deno run -A --config supabase/functions/deno.json \
    scripts/backups/restaurar_objetos_backup.ts \
    --alvo supabase_storage_feedback \
    --todos \
    --chave-privada ./chave-backup-aresta-pq.txt
```

---

## 4. Purga Emergencial Imediata Pré-30 Dias (CSAM / Ordem Judicial)

### 4.1 Objetos no Google Drive (`purgar_emergencia_drive.ts`)

Remove definitivamente (via `DELETE /drive/v3/files/{id}`, **sem passar pela Lixeira**) todas as cópias da chave exata encontradas em `ativos/` e em `_quarentena/`, atualizando `manifesto.json` e imprimindo resumo redigido sem PII:

```bash
# 1) Conferir quantas cópias existem (--dry-run)
deno run -A --config supabase/functions/deno.json \
  scripts/backups/purgar_emergencia_drive.ts \
  --alvo r2_fixalog_laudos \
  --chave laudos/<id_sessao>/v1.epub \
  --dry-run

# 2) Executar exclusão definitiva imediata
deno run -A --config supabase/functions/deno.json \
  scripts/backups/purgar_emergencia_drive.ts \
  --alvo r2_fixalog_laudos \
  --chave laudos/<id_sessao>/v1.epub \
  --confirmar-purga-permanente
```

### 4.2 Registros em Snapshots de Banco (`supabase_postgres` / `cloudflare_d1`)

1. Remova definitivamente o registro na base de produção (Supabase Postgres ou Cloudflare D1).
2. Acione manualmente `workflow_dispatch` em `.github/workflows/backup-diario-google-drive.yml` (`dry_run: false`) para gerar e validar o novo snapshot limpo do dia.
3. Confirme que o novo snapshot foi enviado com `sha256Checksum` validado no Google Drive.
4. Somente após confirmar o snapshot limpo, execute `DELETE` definitivo (sem Lixeira) nos snapshots anteriores do intervalo afetado dentro de `aresta-backups/snapshots/{alvo}/`.

---

## 5. Exercício Semestral de Verificação

A cada 6 meses, valide manualmente na máquina local da manutenção:
1. Baixar o snapshot mais recente de `supabase_postgres` e `cloudflare_d1` do Google Drive;
2. Descriptografar localmente usando a chave privada guardada no Bitwarden (e conferir integridade física das cópias da Folha de Emergência);
3. Conferir `pg_restore --list` no dump Postgres e `sqlite3 :memory:` no dump D1;
4. Conferir que o monitor `aresta-backend-backup-diario-drive` no Sentry Crons está sem atrasos nem falhas silenciosas.
