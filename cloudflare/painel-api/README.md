# `aresta-painel-api` — BFF Privado do Painel de Observabilidade Aresta (PEA-0044)

Cloudflare Worker privado acionado exclusivamente via **Cloudflare Service Binding** (`PAINEL_API`) pelo Worker de assets estáticos do repositório `aresta-climb/aresta_painel` (`https://painel.arestaclimb.com`), sem exposição direta em `workers.dev` e com `X-Robots-Tag: noindex, nofollow, noarchive` + `Cache-Control: no-store` em 100% das respostas.

## Contratos e Fronteiras

- **Contrato canônico:** `aresta_api/openapi/painel.yaml` → `aresta_api/openapi/generated/ts/painel.ts`.
- **Autenticação & RBAC:** valida o JWT Bearer no Supabase Auth (`/auth/v1/user`) e consulta as RPCs transacionais `service_role` no Supabase Postgres (`resolver_sessao_painel`, `salvar_conta_painel`, `revogar_conta_painel`).
- **Logs diários operacionais (sem D1):** grava arquivos diários `.ndjson` por escritor único no bucket R2 privado `aresta-clima-historico` sob `logs_saude/` (`uptime_backends/`, `vm_gcp/` e `saude_clima/`) e compacta `D-1` para `.ndjson.gz` de forma não-destrutiva (mesclando e deduplicando por `ts`) após `00:05 UTC`.
- **Observabilidade própria:** reporta erros críticos via `relator_sentry.ts` (`servico: painel-api`) + `@sentry/cloudflare` e monitora o cron `*/5 * * * *` via Sentry Crons (`aresta-painel-uptime-cron`).

## Rotas Disponíveis (Fatia 1)

| Método e Rota | Acesso | Descrição |
| :--- | :---: | :--- |
| `GET /robots.txt` | Aberto (bloqueio) | Responde `User-agent: *\nDisallow: /` |
| `GET /health` | Aberto | Sonda leve de saúde do Worker |
| `GET /api/v1/painel/sessao` | JWT Supabase | Valida sessão, vincula pré-cadastro confirmado e devolve papel/croquis |
| `GET /api/v1/painel/admin/contas` | `admin` | Lista contas RBAC, vínculos e auditoria recente |
| `PUT /api/v1/painel/admin/contas` | `admin` | Cria/atualiza conta/pré-cadastro com guarda anti-lockout (`409`) |
| `DELETE /api/v1/painel/admin/contas/{conta_id}` | `admin` | Revoga acesso gravando auditoria (bloqueia remoção do último `admin` vinculado) |
| `GET /api/v1/painel/saude/backends` | `admin`, `dev` | Agrega logs `.ndjson`/`.ndjson.gz` (máx. 90 dias) + snapshot `DESC` do Supabase |
| `GET /api/v1/painel/erros/sentry` | `admin`, `dev` | Proxy live Sentry Business REST API (`stats_v2`/`events-stats`/`issues`, cache interno 3 min) |
| `POST /api/v1/painel/ingestao/vm-gcp` | Máquina (`PAINEL_INGESTAO_VM_TOKEN`) | Recebe snapshot a cada 5 min da VM GCP (`monitor-saude`) |

## Variáveis e Segredos (Wrangler)

- **Vars (`wrangler.jsonc`):** `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SENTRY_ORG_SLUG`, `SENTRY_ENVIRONMENT`.
- **Secrets (`wrangler secret put`):**
  - `SUPABASE_SECRET_KEY` (`sb_secret_*`)
  - `SENTRY_DSN`
  - `SENTRY_API_TOKEN` (Internal Integration read-only: `org:read`, `project:read`, `event:read`)
  - `PAINEL_INGESTAO_VM_TOKEN` (token aleatório 64 hex compartilhado com `gcp/vm-servicos/.env`)
  - `CEMADEN_PROXY_CF_ACCESS_CLIENT_ID` / `CEMADEN_PROXY_CF_ACCESS_CLIENT_SECRET` *(opcionais — Service Token Zero Trust para sondar `cemaden-proxy.arestaclimb.com/health`)*
  - `OPEN_METEO_PROXY_CF_ACCESS_CLIENT_ID` / `OPEN_METEO_PROXY_CF_ACCESS_CLIENT_SECRET` *(opcionais — Service Token Zero Trust para sondar `open-meteo-proxy.arestaclimb.com/health`)*

## Testes Locais

```bash
deno test -A --config supabase/functions/deno.json cloudflare/painel-api/test/
```
