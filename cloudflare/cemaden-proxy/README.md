# Cloudflare Worker: Proxy de Borda do CEMADEN (`aresta-cemaden-proxy`)

Proxy autenticado em borda (`https://cemaden-proxy.arestaclimb.com`) que intermedia a coleta das 27 UFs do CEMADEN (`getJson2.php`) e do cadastro nacional (`311_24.json`) para a Edge Function `atualizar-dados-dinamicos`.

## Por que existe (Issue `#92`)

O domínio `cemaden.gov.br` possui apenas dois servidores DNS autoritativos (`dns01` e `dns02`), e falhas de `SERVFAIL` no `dns02` provocam erros intermitentes de resolução e timeouts (`Signal timed out`) no resolvedor interno do container da Supabase Edge Function. Na Cloudflare, todas as subrequests utilizam o resolvedor `1.1.1.1` com *failover* automático entre servidores autoritativos e sem cobrança de egress.

## Arquitetura de baixíssimo custo (`< 2 ms` de CPU / `0,43%` da cota)

- **Lotes de até 15 UFs (padrão `9` UFs por chamada → `3` chamadas para as 27 UFs canônicas de `aresta_api/ufs_brasil` = `432` req/dia):** mantém folga ampla abaixo do teto de `50` subrequests por invocação do plano gratuito.
- **Circuit-breaker intra-lote + orçamento de `20 s` (`8 s` por UF):** aborta mini-lotes restantes se o 1º mini-lote falhar 100% (`~8 s` em timeout de transporte / `~16 s` em HTTP `503`) e garante resposta `HTTP 200`/`502` dentro de `20 s` (sempre abaixo do timeout de `26 s` da Edge Function). Oscilações transitórias do upstream `gov.br` (`HTTP 502`) são consolidadas pelo limiar de 3 ciclos consecutivos em `saude_fontes.ts` da Edge Function (evitando alertas P1 duplicados a partir do Worker *stateless*, enquanto erros de configuração `HTTP 500` e exceções internas seguem reportados diretamente ao Sentry).
- **Zero `JSON.parse` na borda:** valida em `O(1)` que o corpo bruto começa com `[` e termina com `]` e concatena os bytes diretamente em `{"ok":{"UF":[...]},"erros":{"UF":"..."}}`.
- **Streaming puro no cadastro (`311_24.json`):** repassa `resp.body` diretamente sem bufferizar na memória do Worker (2 tentativas de `10 s`, cobertas pelo timeout de `25 s` da Edge Function).
- **Proteção em duas camadas (Zero Trust + Bearer):** protegido na borda por **Cloudflare Access Zero Trust** (`Service Auth` via `CF-Access-Client-Id` + `CF-Access-Client-Secret`, bloqueando tráfego não autorizado antes de invocar o Worker) + `Authorization: Bearer <CEMADEN_PROXY_TOKEN>` validado via HMAC-SHA256 em tempo constante (`crypto.subtle`), com *Fail-Fast* (`HTTP 500` + Sentry) caso o segredo não esteja configurado.

## Contrato Canônico

Especificado em `aresta_api/openapi/cemaden_proxy.yaml` (`openapi/generated/ts/cemaden_proxy.ts`) e `aresta_api/src/ufs_brasil.py` (`openapi/generated/ts/ufs_brasil.ts`):

- `GET /health` — healthcheck operacional (`200`)
- `GET /v1/cemaden/lote?ufs=AC,AL,...` — coleta em lote (até `15` UFs) autenticada por Zero Trust + Bearer
- `GET /v1/cemaden/cadastro` — streaming autenticado de `311_24.json`

## Secrets necessários

No Cloudflare Worker (`aresta-cemaden-proxy`):
```bash
wrangler secret put CEMADEN_PROXY_TOKEN
wrangler secret put SENTRY_DSN
```

Na Edge Function `atualizar-dados-dinamicos` (Supabase Secrets):
```bash
supabase secrets set CEMADEN_PROXY_URL="https://cemaden-proxy.arestaclimb.com"
supabase secrets set CEMADEN_PROXY_TOKEN="<mesmo-token>"
supabase secrets set CEMADEN_PROXY_CF_ACCESS_CLIENT_ID="<service-token-client-id>"
supabase secrets set CEMADEN_PROXY_CF_ACCESS_CLIENT_SECRET="<service-token-client-secret>"
```

## Testes locais

```bash
deno test -A --config ../../supabase/functions/deno.json test/
```
