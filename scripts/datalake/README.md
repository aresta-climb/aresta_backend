# Camada Fria do Data Lake Climático (`PEA-0040`)

Utilitários e rotinas diárias em Deno/TypeScript responsáveis por realizar backup diário no **Google Drive** de todos os dias fechados (`<= D-2`) em arquivos `.tar` POSIX `ustar` indexáveis por byte via HTTP `Range` (`IndiceTarArquivoFrio`), mantendo a janela quente de **14 dias** no Cloudflare R2 Privado (`aresta-clima-historico`) e expurgando do R2 em `<= D-14` somente após confirmar o `.tar` e `SHA-256` ativos no Drive, além de espelhar diariamente os ZIPs históricos oficiais do **INMET** (`HEAD` 24h).

## Módulos

- `empacotador_tar_ustar.ts`: escritor e leitor POSIX.1-1988 (`ustar`, blocos `512 B`, `prefix` para caminhos `> 100 B`) preservando a chave R2 completa (`v2/...`) em `EntradaTarArquivoFrio.caminho` para leitura parcial por HTTP `Range` (`PEA-0044`).
- `../compartilhado/cliente_r2_s3.ts` (+ `cliente_r2_s3_fake.ts`): cliente S3 SigV4 compartilhado (`ListObjectsV2` paginado com RFC 3986 + `etag`, `GetObject` com `Accept-Encoding: identity`, `PutObject`, `DeleteObject`).
- `../compartilhado/cliente_google_drive.ts` (+ `cliente_google_drive_fake.ts`): cliente OAuth 2.0 (`drive.file`) compartilhado com consultas `trashed = false` + `mimeType`, paginação `nextPageToken`, upload *resumable* multi-chunk (`308 -> 200`, `PATCH` sem `parents`) e validação **Fail-Fast** de `sha256Checksum`.
- `arquivar_datalake_google_drive.ts`: executado diariamente às `06:00 UTC` via `.github/workflows/arquivar-datalake-google-drive.yml` (backup no Drive em `<= D-2` preservando janela quente no R2, expurgo no R2 em `<= D-14` após confirmação criptográfica no Drive, `--dry-run` e preservação total de `v2/meta/`).
- `sincronizar_inmet_historico.ts`: executado diariamente às `07:00 UTC` via `.github/workflows/sincronizar-inmet-historico.yml` (`HEAD` em `{ano}.zip`, mais `{ano - 1}.zip` em jan/fev UTC, validação ZIP `PK\x03\x04` + EOCD `PK\x05\x06` + `Content-Length`).
- `../compartilhado/configurar_oauth_google_drive.ts`: setup único local OAuth 2.0 (`drive.file`, modo `In Production`) parametrizado por `--pasta` e `--prefixo-env` (cria `aresta-clima-historico` com `GOOGLE_DRIVE_*` ou `aresta-backups` com `GOOGLE_DRIVE_BACKUP_*`).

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

## Setup Inicial OAuth 2.0

```bash
# 1. Gerar URL de consentimento (escopo drive.file)
GOOGLE_DRIVE_CLIENT_ID=... GOOGLE_DRIVE_CLIENT_SECRET=... \
  deno run -A --config supabase/functions/deno.json scripts/compartilhado/configurar_oauth_google_drive.ts

# 2. Trocar code por refresh_token e criar pasta raiz 'aresta-clima-historico'
GOOGLE_DRIVE_CLIENT_ID=... GOOGLE_DRIVE_CLIENT_SECRET=... GOOGLE_DRIVE_AUTH_CODE=... \
  deno run -A --config supabase/functions/deno.json scripts/compartilhado/configurar_oauth_google_drive.ts
```

## Testes

```bash
deno test -A --config supabase/functions/deno.json scripts/datalake/
```
