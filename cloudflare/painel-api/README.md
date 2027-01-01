# `aresta-painel-api` — BFF Privado do Painel de Observabilidade Aresta (PEA-0044)

Cloudflare Worker privado acionado exclusivamente via **Cloudflare Service Binding** (`PAINEL_API`) pelo Worker de assets estáticos do repositório `aresta-climb/aresta_painel` (`https://painel.arestaclimb.com`), sem exposição direta em `workers.dev` e com `X-Robots-Tag: noindex, nofollow, noarchive` + `Cache-Control: no-store` em 100% das respostas.

## Contratos e Fronteiras

- **Contrato canônico:** `aresta_api/openapi/painel.yaml` → `aresta_api/openapi/generated/ts/painel.ts`, `aresta_api/openapi/generated/ts/clima_dinamico.ts` e `aresta_api/proto/generated/ts/{dinamico,indice}.ts`.
- **Autenticação & RBAC:** valida o JWT Bearer no Supabase Auth (`/auth/v1/user`) e consulta as RPCs transacionais `service_role` no Supabase Postgres (`resolver_sessao_painel`, `salvar_conta_painel`, `revogar_conta_painel`).
- **Logs diários operacionais (sem D1):** grava arquivos diários `.ndjson` por escritor único no bucket R2 privado `aresta-clima-historico` sob `logs_saude/` (`uptime_backends/`, `vm_gcp/` e `saude_clima/`) e compacta `D-1` para `.ndjson.gz` de forma não-destrutiva (mesclando e deduplicando por `ts`) após `00:05 UTC`.
- **Analytics Live (GA4 + Umami):** assina JWT RS256 via Web Crypto API nativa, fatia `batchRunReports` (`/v1beta/`) em lotes de `<= 5`, isola latência por tier (`latencia_pendente_cadastro_ga4`), aplica normalização histórica `2x → 1x` (`0.6.*` e `0.7.0–0.7.3`) e cache volátil (`300 s`) apenas sem falhas parciais.
- **Clima 3 Camadas e Dados Abertos:** lê saúde das 13 fontes (`estado_orquestrador_clima` com projeção enxuta + `logs_saude/saude_clima`), lista e serve epochs `atual` (`.binarypb` decodificado de `aresta-dinamico`), `hot` (`v2/` no R2) e `cold` (`IndiceTarArquivoFrio` + `GET Range` `HTTP 206` no Google Drive com resolução de células compartilhadas `previsoes ↔ calibracao`), além de navegar e fazer streaming bruto de `aresta-serving` e `aresta-dinamico`.
- **Observabilidade própria:** reporta erros críticos via `relator_sentry.ts` (`servico: painel-api`) + `@sentry/cloudflare` e monitora o cron `*/5 * * * *` via Sentry Crons (`aresta-painel-uptime-cron`).

## Rotas Disponíveis (18 rotas)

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
| `GET /api/v1/painel/analytics/panorama` | `admin`, `dev` | Panorama geral GA4 `/v1beta/` + Umami Web (até 730 dias, normalização `2x → 1x`) |
| `GET /api/v1/painel/analytics/croquis/{croqui_id}` | `admin`, `dev`, `autor_croqui` (escopado) | Métricas detalhadas por croqui com escopo de sessão corrigido |
| `GET /api/v1/painel/croquis/{croqui_id}/feedbacks` | `admin`, `dev`, `autor_croqui` (escopado) | Issues abertas `[Croqui]` em `aresta-climb/aresta_db` com filtro exato delimitado |
| `GET /api/v1/painel/clima/saude` | `admin`, `dev` | Saúde das 13 fontes climáticas, cota mensal BigQuery e UFs com falha CEMADEN |
| `GET /api/v1/painel/clima/epochs` | `admin`, `dev` | Catálogos `v2/catalogo/` + `v2/calibracao/catalogo/` e epochs das 3 camadas (`atual`/`hot`/`cold`, até 365 dias) |
| `GET /api/v1/painel/clima/epochs/conteudo` | `admin`, `dev` | Conteúdo decodificado (`atual`) ou `.json.gz` (`hot`/`cold` com `GET Range` `206` e fallback `previsoes ↔ calibracao`) |
| `GET /api/v1/painel/dados-abertos/listar` | `admin`, `dev` | Navegação hierárquica (`delimiter: "/"`) em `aresta-serving` e `aresta-dinamico` |
| `GET /api/v1/painel/dados-abertos/objeto` | `admin`, `dev` | Streaming binário bruto (`application/octet-stream`) para decodificação client-side |
| `POST /api/v1/painel/ingestao/vm-gcp` | Máquina (`PAINEL_INGESTAO_VM_TOKEN`) | Recebe snapshot a cada 5 min da VM GCP (`monitor-saude`) |
| `POST /api/v1/painel/ingestao/saude-clima` | Máquina (`PAINEL_INGESTAO_CLIMA_TOKEN`) | Recebe resumo por tick do orquestrador climático (`atualizar-dados-dinamicos`) |

## Variáveis e Segredos (Wrangler)

- **Vars (`wrangler.jsonc`):** `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SENTRY_ORG_SLUG`, `SENTRY_ENVIRONMENT`.
- **Secrets (`wrangler secret put`):**
  - `SUPABASE_SECRET_KEY` (`sb_secret_*`)
  - `SENTRY_DSN`
  - `SENTRY_API_TOKEN` (Internal Integration read-only: `org:read`, `project:read`, `event:read`)
  - `PAINEL_INGESTAO_VM_TOKEN` (token aleatório 64 hex compartilhado com `gcp/vm-servicos/.env`)
  - `CEMADEN_PROXY_CF_ACCESS_CLIENT_ID` / `CEMADEN_PROXY_CF_ACCESS_CLIENT_SECRET` *(opcionais — Service Token Zero Trust para sondar `cemaden-proxy.arestaclimb.com/health`)*
  - `OPEN_METEO_PROXY_CF_ACCESS_CLIENT_ID` / `OPEN_METEO_PROXY_CF_ACCESS_CLIENT_SECRET` *(opcionais — Service Token Zero Trust para sondar `open-meteo-proxy.arestaclimb.com/health`)*
  - `PAINEL_INGESTAO_CLIMA_TOKEN` (token aleatório 64 hex compartilhado com `atualizar-dados-dinamicos`)
  - `GA4_PROPERTY_ID` (opcional; padrão `540204745`)
  - `GA4_SERVICE_ACCOUNT_JSON` (Service Account JSON com papel `viewer` no GA4)
  - `GA4_OAUTH_CLIENT_ID`, `GA4_OAUTH_CLIENT_SECRET`, `GA4_OAUTH_REFRESH_TOKEN` (contingência explícita OAuth read-only)
  - `UMAMI_WEBSITE_ID`, `UMAMI_WEBSITE_ID_ARESTA_CC`, `UMAMI_API_TOKEN` (e `UMAMI_BASE_URL` opcional)
  - `PAINEL_GITHUB_APP_CLIENT_ID`, `PAINEL_GITHUB_APP_PRIVATE_KEY`, `PAINEL_GITHUB_APP_INSTALLATION_ID` (GitHub App read-only com `Issues: Read-only` para listar feedbacks de croqui em `aresta-climb/aresta_db`)
  - `PAINEL_GOOGLE_DRIVE_SA_JSON` (Service Account JSON com escopo `drive.readonly` para ler pastas compartilhadas como Leitor/Viewer no Google Drive — Data Lake e Backup)

## Testes Locais

```bash
deno test -A --config supabase/functions/deno.json cloudflare/painel-api/test/
```
