# Camada Fria do Data Lake Climático e Migração `v1 -> v2` (`PEA-0040`)

Utilitários e rotinas diárias em Deno/TypeScript responsáveis por realizar backup diário no **Google Drive** de todos os dias fechados (`<= D-2`) em arquivos `.tar` POSIX `ustar` indexáveis por byte via HTTP `Range` (`IndiceTarArquivoFrio`), mantendo a janela quente de **14 dias** no Cloudflare R2 Privado (`aresta-clima-historico`) e expurgando do R2 em `<= D-14` somente após confirmar o `.tar` e `SHA-256` ativos no Drive, além de espelhar diariamente os ZIPs históricos oficiais do **INMET** (`HEAD` 24h) e executar a migração *one-off* `v1 -> v2`.

## Módulos

- `empacotador_tar_ustar.ts`: escritor e leitor POSIX.1-1988 (`ustar`, blocos `512 B`, `prefix` para caminhos `> 100 B`) preservando a chave R2 completa (`v2/...`) em `EntradaTarArquivoFrio.caminho` para leitura parcial por HTTP `Range` (`PEA-0044`).
- `cliente_r2_s3_datalake.ts` (+ `cliente_r2_s3_datalake_fake.ts`): cliente S3 SigV4 (`ListObjectsV2` paginado com RFC 3986, `GetObject`, `PutObject`, `DeleteObject`).
- `cliente_google_drive.ts` (+ `cliente_google_drive_fake.ts`): cliente OAuth 2.0 (`drive.file`), consultas com `trashed = false` + `mimeType`, upload *resumable* multi-chunk (`308 -> 200`, `PATCH` sem `parents`) e validação **Fail-Fast** de `sha256Checksum`.
- `arquivar_datalake_google_drive.ts`: executado diariamente às `06:00 UTC` via `.github/workflows/arquivar-datalake-google-drive.yml` (backup no Drive em `<= D-2` preservando janela quente no R2, expurgo no R2 em `<= D-14` após confirmação criptográfica no Drive, `--dry-run` e preservação total de `v2/meta/`).
- `sincronizar_inmet_historico.ts`: executado diariamente às `07:00 UTC` via `.github/workflows/sincronizar-inmet-historico.yml` (`HEAD` em `{ano}.zip`, mais `{ano - 1}.zip` em jan/fev UTC, validação ZIP `PK\x03\x04` + EOCD `PK\x05\x06` + `Content-Length`).
- `migrar_datalake_v1_para_v2.ts`: migração *one-off* (`--dry-run`, backup `backup_v1/` validado por `SHA-256`, preservação de `v2/` nativos da Fatia 1, drenagem opcional somente-leitura de `public.buffer_historico_clima_diario`, auditoria global relendo `v2/` no R2 antes de remover `v1/`).
- `configurar_oauth_google_drive.ts`: setup único local OAuth 2.0 (`drive.file`, modo `In Production`) que cria a pasta raiz `aresta-clima-historico` e imprime `GOOGLE_DRIVE_REFRESH_TOKEN` e `GOOGLE_DRIVE_PASTA_RAIZ_ID`.

## Variáveis de Ambiente / GitHub Secrets

| Variável / Secret | Obrigatória | Descrição |
| :--- | :---: | :--- |
| `R2_DINAMICO_ACCOUNT_ID` | Sim | Account ID da conta Cloudflare R2 |
| `R2_DINAMICO_ACCESS_KEY_ID` | Sim | Access Key ID do token S3 com permissão no bucket privado |
| `R2_DINAMICO_SECRET_ACCESS_KEY` | Sim | Secret Access Key do token S3 R2 |
| `R2_BUCKET_HISTORICO` | Não | Bucket privado do Data Lake (padrão: `aresta-clima-historico`) |
| `GOOGLE_DRIVE_CLIENT_ID` | Sim | Client ID OAuth 2.0 (app External em modo `In Production`) |
| `GOOGLE_DRIVE_CLIENT_SECRET` | Sim | Client Secret OAuth 2.0 |
| `GOOGLE_DRIVE_REFRESH_TOKEN` | Sim | Refresh token obtido via `configurar_oauth_google_drive.ts` (`drive.file`) |
| `GOOGLE_DRIVE_PASTA_RAIZ_ID` | Sim | ID da pasta raiz `aresta-clima-historico` criada pelo app |
| `SENTRY_DSN` | Recomendada | DSN Sentry para reporte imediato de falhas (serviços `aresta-backend-*`) |
| `SUPABASE_URL` / `SUPABASE_SECRET_KEY` | Opcional | Somente na migração *one-off* para drenar linhas residuais de `buffer_historico_clima_diario` |

## Setup Inicial OAuth 2.0 e Migração *One-Off*

```bash
# 1. Gerar URL de consentimento (escopo drive.file)
GOOGLE_DRIVE_CLIENT_ID=... GOOGLE_DRIVE_CLIENT_SECRET=... \
  deno run -A --config supabase/functions/deno.json scripts/datalake/configurar_oauth_google_drive.ts

# 2. Trocar code por refresh_token e criar pasta raiz 'aresta-clima-historico'
GOOGLE_DRIVE_CLIENT_ID=... GOOGLE_DRIVE_CLIENT_SECRET=... GOOGLE_DRIVE_AUTH_CODE=... \
  deno run -A --config supabase/functions/deno.json scripts/datalake/configurar_oauth_google_drive.ts

# 3. Simular migração one-off v1 -> v2 (--dry-run) e depois executar de fato
deno run -A --config supabase/functions/deno.json scripts/datalake/migrar_datalake_v1_para_v2.ts --dry-run
deno run -A --config supabase/functions/deno.json scripts/datalake/migrar_datalake_v1_para_v2.ts
```

## Testes

```bash
deno test -A --config supabase/functions/deno.json scripts/datalake/
```
