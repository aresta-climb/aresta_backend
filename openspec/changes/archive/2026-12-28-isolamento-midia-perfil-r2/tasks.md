# Tasks

## 1. Worker Cloudflare `cloudflare/app-links` e Sonda `cloudflare/painel-api` (TDD)

- [x] 1.1 Atualizar `cloudflare/app-links/test/servico_midia_perfil_r2_test.ts`, `cloudflare/app-links/test/worker_test.ts` e `cloudflare/app-links/test/bucket_r2_midia_fake.ts` (Red) exigindo `PERFIL_BUCKET`, `URL_CDN_MIDIA_PERFIL`, chaves `{autor_id_publico}/avatar.webp`, despacho restrito a `url.hostname === "perfil.arestaclimb.com"` (rejeitando `serving.arestaclimb.com` e `aresta.cc`), `perfil.arestaclimb.com/robots.txt` (`Disallow: /` + `X-Robots-Tag: noindex, nofollow`) e ausência de `Disallow: /perfil/` em `serving.arestaclimb.com/robots.txt`.
- [x] 1.2 Atualizar `cloudflare/app-links/wrangler.jsonc`, `cloudflare/app-links/src/index.ts`, `cloudflare/app-links/src/servico_midia_perfil_r2.ts` e `cloudflare/app-links/README.md` (Green) removendo integralmente `SERVING_BUCKET` e rotas legadas de mídia em `serving.arestaclimb.com`, restringindo `/api/v1/perfil/midia*` ao host `perfil.arestaclimb.com`, preservando `preview_urls: false` e garantindo 100% de cobertura.
- [x] 1.3 Desacoplar `URL_SERVING_CANONICA` em `cloudflare/painel-api/src/sonda_uptime_backends.ts` de `midia_perfil.ts` (mantendo `https://serving.arestaclimb.com/v4/indice.binarypb` e `SERVING_BUCKET` intactos) e verificar `cloudflare/painel-api/test/sonda_uptime_backends_test.ts` verde.
- [x] 1.4 Atualizar `scripts/workerd/integracao_workers_workerd_test.mjs` para usar `r2Buckets: ["PERFIL_BUCKET"]`, validar `perfil.arestaclimb.com/api/v1/perfil/midia/avatar.webp` (`401`), rejeição em `serving.arestaclimb.com/api/v1/perfil/midia/avatar.webp` (`405`), `perfil.arestaclimb.com/robots.txt` e `serving.arestaclimb.com/robots.txt`, validando com `wrangler deploy --dry-run` + `workerd` para `app-links` e `painel-api`.

## 2. Edge Function `supabase/functions/processar-exclusoes-agendadas` (Corte Limpo `R2_PERFIL_*`)

- [x] 2.1 Atualizar `supabase/functions/processar-exclusoes-agendadas/cliente_midia_r2_sigv4_test.ts` e `index_test.ts` (Red) exigindo `BUCKET_PERFIL_PADRAO = "aresta-perfil"`, variáveis `R2_PERFIL_*` / `R2_BUCKET_PERFIL` / `R2_PERFIL_ENDPOINT_URL`, opção `urlEndpointR2Perfil`, chaves `{autor_id_publico}/...` e `verificarSaude()` na raiz do bucket (`max-keys=1` sem prefixo `perfil/`).
- [x] 2.2 Atualizar `supabase/functions/processar-exclusoes-agendadas/cliente_midia_r2_sigv4.ts`, `index.ts` e o `README.md` raiz (linhas 20, 41, 97-98 e 111) (Green) removendo em corte limpo qualquer referência a `R2_SERVING_*`, `urlEndpointR2Serving` ou `PREFIXO_PASTA_MIDIA_PERFIL`, mantendo 100% de cobertura.

## 3. Migração SQL Idempotente e Smoke Test Docker

- [x] 3.1 Criar `supabase/migrations/20261228170000_migrar_avatar_url_perfil_r2.sql` (com cabeçalho SPDX `MPL-2.0`) reescrevendo `public.perfis.avatar_url` e `public.interacoes_comunidade.autor_avatar_url` de `https://serving.arestaclimb.com/perfil/` para `https://perfil.arestaclimb.com/` e enfileirando via `UNION` todos os `pico_id` afetados em `public.picos_comunidade_pendentes`.
- [x] 3.2 Atualizar `supabase/tests/smoke_exclusao_conta_docker_test.ts` para exercitar `PERFIL_BUCKET`, `/aresta-perfil`, chaves `{autor_id_publico}/...`, credenciais `R2_PERFIL_*`, `urlEndpointR2Perfil` e validar a reescrita e idempotência reais da migração SQL contra o Postgres Docker.

## 4. Utilitário *One-Off* de Migração Verificada por SHA-256 (`scripts/migracoes/`) e Gates CI

- [x] 4.1 Implementar em TDD `scripts/migracoes/cliente_r2_migracao.ts`, `scripts/migracoes/cliente_r2_migracao_fake.ts`, `scripts/migracoes/cliente_r2_migracao_fake_test.ts` e `scripts/migracoes/cliente_r2_migracao_test.ts` (com `Accept-Encoding: identity`, captura exata de `Content-Type` e `Cache-Control` sem fallback silencioso, `ListObjectsV2` paginado, `PutObject` e `DeleteObject` via AWS SigV4).
- [x] 4.2 Implementar em TDD `scripts/migracoes/migrar_midia_perfil_r2.ts`, `scripts/migracoes/migrar_midia_perfil_r2_test.ts` e `scripts/migracoes/README.md` (incluindo jornada ponta a ponta contra servidores HTTP S3 locais, validação Fail-Fast de 3 segmentos + `autor_id_publico` + `.webp` + `Content-Type: image/webp` + assinatura WebP, verificação bit a bit SHA-256 e metadados na releitura `Accept-Encoding: identity`, precedência de `--dry-run` sobre `--limpar-origem`, e remoção na origem apenas após 100% de confirmação).
- [x] 4.3 Integrar `scripts/migracoes` em `.github/workflows/pr-code-validator.yml` (`lint-deno`, job `testar-migracoes-r2` com `--min-linhas 99 --min-branches 98 --critico cliente_r2_migracao.ts:100` encadeado em `validacao-geral` via `RES_MIGRACOES`, mais `--critico servico_midia_perfil_r2.ts:100` e `--critico cliente_midia_r2_sigv4.ts:100`), atualizar `supabase/functions/compartilhado/validador_cabecalhos_spdx_test.ts` e incluir `scripts/migracoes/` em `supabase/functions/compartilhado/auditor_mutacao.ts` + `auditor_mutacao_test.ts`.

## 5. Validação Completa Local (Lint, SPDX, Arquitetura, Cobertura e Workerd)

- [x] 5.1 Executar `deno lint`, `validador_cabecalhos_spdx_test.ts`, `validador_arquitetura_testes_test.ts`, `auditor_mutacao_test.ts`, testes + LCOV de `processar-exclusoes-agendadas`, `cloudflare/app-links`, `cloudflare/painel-api` e `scripts/migracoes`, além de `wrangler deploy --dry-run` e `workerd` para `app-links` e `painel-api`, garantindo 100% verde.
