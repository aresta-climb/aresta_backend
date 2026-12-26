# Cloudflare Worker: Proxy de Borda do CEMADEN (`aresta-cemaden-proxy`)

Proxy autenticado em borda (`https://cemaden-proxy.arestaclimb.com`) que intermedia a coleta das 27 UFs do CEMADEN (`getJson2.php`) e do cadastro nacional (`311_24.json`) para a Edge Function `atualizar-dados-dinamicos`.

## Por que existe (Issue `#92`)

O domínio `cemaden.gov.br` possui apenas dois servidores DNS autoritativos (`dns01` e `dns02`), e falhas de `SERVFAIL` no `dns02` provocam erros intermitentes de resolução e timeouts (`Signal timed out`) no resolvedor interno do container da Supabase Edge Function. Na Cloudflare, todas as subrequests utilizam o resolvedor `1.1.1.1` com *failover* automático entre servidores autoritativos e sem cobrança de egress.

## Arquitetura de baixíssimo custo (`< 2 ms` de CPU / `0,43%` da cota)

- **Lotes de até 15 UFs (padrão `9` UFs por chamada → `3` chamadas para as 27 UFs = `432` req/dia):** mantém folga ampla abaixo do teto de `50` subrequests por invocação do plano gratuito.
- **Zero `JSON.parse` na borda:** valida em `O(1)` que o corpo bruto começa com `[` e termina com `]` e concatena os bytes diretamente em `{"ok":{"UF":[...]},"erros":{"UF":"..."}}`.
- **Streaming puro no cadastro (`311_24.json`):** repassa `resp.body` diretamente sem bufferizar na memória do Worker.
- **Autenticação tempo-constante:** `Authorization: Bearer <CEMADEN_PROXY_TOKEN>` validado via HMAC-SHA256 efêmero (`crypto.subtle`), com *Fail-Fast* (`HTTP 500` + Sentry) caso o segredo não esteja configurado.

## Contrato Canônico

Especificado em `aresta_api/openapi/cemaden_proxy.yaml` (`openapi/generated/ts/cemaden_proxy.ts`):

- `GET /health` — healthcheck operacional (`200`)
- `GET /v1/cemaden/lote?ufs=AC,AL,...` — coleta em lote (até `15` UFs) autenticada por Bearer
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
```

## Testes locais

```bash
deno test -A --config ../../supabase/functions/deno.json test/
```
