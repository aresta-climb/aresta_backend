# Tasks

## 1. Índices compostos no contrato canônico e no D1 de produção

- [x] 1.1 Atualizar `aresta_api/sql/catalogo.sql` (substituindo `idx_catalogo_aresta_croqui` por `idx_catalogo_aresta_croqui_tipo`, `idx_catalogo_aresta_setor_tipo` e `idx_catalogo_aresta_grupo_tipo`), recompilar `sql/generated/` com `uv run python build.py`, atualizar `aresta_api/src/gerador_sql_test.py` (TDD) e verificar via `uv run pytest` + `uv run mypy` e integração via PR em `aresta_api`.
- [x] 1.2 Propagar o submódulo `aresta_api` em `aresta_db`, atualizar `scripts/gerar_catalogo_sqlite_lib.py`, `serving/sincronizar_d1_lib.py` (com `DROP INDEX IF EXISTS idx_catalogo_aresta_croqui`) e seus testes (TDD), verificando `uv run pytest` + `uv run mypy` e integrando via PR em `aresta_db`.
- [x] 1.3 Aplicar os 3 índices compostos e remover `idx_catalogo_aresta_croqui` no Cloudflare D1 `aresta-catalogo` de produção, verificando via `EXPLAIN QUERY PLAN` que as consultas de setor, grupo e croqui utilizam os novos índices compostos.

## 2. Otimização de leituras D1 no Worker `cloudflare/app-links`

- [x] 2.1 Estender `SnapshotIndiceServing` em `cloudflare/app-links/src/cliente_serving_cdn.ts` e `test/cliente_serving_cdn_fake.ts` para expor `mapaTotaisPorCroquiUid` e `tetoEntradasSitemap` extraídos de `v4/indice.binarypb`, cobrindo cenários com e sem `precomputados` em TDD e verificando 100% de cobertura em `cliente_serving_cdn_test.ts` e `cliente_serving_cdn_fake_test.ts`.
- [x] 2.2 Refatorar `listarCroquisVitrine` e `listarItensSitemap` em `cloudflare/app-links/src/resolvedor_entidade_d1.ts` (e atualizar `test/banco_d1_fake.ts` + `test/banco_d1_fake_test.ts`) para consultar apenas `catalogo_croquis` na vitrine `/croquis` usando totais pré-computados da CDN e fazer join em memória em `listarItensSitemap`, verificando `resolvedor_entidade_d1_test.ts` e `banco_d1_fake_test.ts`.
- [x] 2.3 Adicionar caminho rápido `0 rows_read` em `GET /croquis/sitemap.xml` (`src/renderizador_vitrine_indice.ts` e `src/index.ts`) quando `tetoEntradasSitemap <= MAX_URLS_POR_SUBSITEMAP` estiver disponível, mantendo consulta D1 para paginação acima do teto ou índice ausente, verificando `renderizador_vitrine_indice_test.ts` e `worker_test.ts`.

## 3. Persistência de cache, Cache Rule de 9 idiomas e higiene de crawlers

- [x] 3.1 Habilitar `cross_version_cache: true` em `cloudflare/app-links/wrangler.jsonc` e `cloudflare/catalogo/wrangler.jsonc`, atualizar `CONTEUDO_ROBOTS_TXT_ARESTA_CC` em `cloudflare/app-links/src/index.ts` bloqueando `Epochal-Search`, `MJ12bot` e `SemrushBot`, atualizar `cloudflare/app-links/README.md` e validar em `worker_test.ts`.
- [x] 3.2 Atualizar a Cache Rule da zona `arestaclimb.com` na Cloudflare para cobrir `/croquis*` e os 8 prefixos `/<lang>/croquis*` (ignorando query string) e criar WAF Custom Rule bloqueando `Epochal-Search`, `MJ12bot` e `SemrushBot`, verificando os rulesets ativos via API Cloudflare.
- [x] 3.3 Atualizar `public/robots.txt` e `src/estruturaDom.test.js` em `arestaclimb.com` (TDD) bloqueando `Epochal-Search`, `MJ12bot` e `SemrushBot` sem afetar buscadores principais, verificando `npm test` + `npm run build` e integrando via PR em `arestaclimb.com`.

## 4. Validação integrada e cobertura 100%

- [x] 4.1 Atualizar o submódulo `aresta_api` em `aresta_backend` e executar a suíte completa de testes Deno com cobertura 100% LCOV em `cloudflare/app-links` e `cloudflare/catalogo`, `validador_cabecalhos_spdx_test.ts`, `wrangler deploy --dry-run` e integração `workerd` (`scripts/workerd/executor_workerd.mjs`), verificando zero falhas e 100% de cobertura.

## Workflow follow-up

- Arquivar a mudança OpenSpec (`openspec-archive-change`) sincronizando o delta spec para `openspec/specs/app-links-vitrine-9-idiomas/spec.md`.
- Abrir PR em `aresta_backend` (com `- [x] **Dispensa PMA**` e commits DCO `-s`), aprovar via `/aprovar` e aguardar merge.
- Publicar `aresta-app-links` e `aresta-catalogo` na Cloudflare e verificar ao vivo headers `CF-Cache-Status: HIT`, `robots.txt` e planos de query D1.
