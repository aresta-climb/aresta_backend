# Design

## Context

Veja `proposal.md` para a motivação e telemetria detalhada. Em produção, `aresta-catalogo` (Cloudflare D1) possui `32` croquis e `3.879` linhas em `catalogo_aresta` (`3.412` escaladas, `359` setores, `32` grupos, `76` botões), enquanto `v4/indice.binarypb` (já baixado via CDN pelo `aresta-app-links`) contém `precomputados.{total_grupos, total_setores, total_escaladas}` preenchidos com paridade exata para 100% dos croquis.

Restrições arquiteturais (`AGENTS.md`):
- Esquema SQLite/D1 canônico reside exclusivamente em `aresta_api/sql/catalogo.sql` (Princípio XI), propagado via submódulo para `aresta_db` e `aresta_backend`.
- Corte limpo sem fallbacks legados (Princípio VIII) e 100% de cobertura comportamental via TDD com Fakes determinísticos testados (Princípios III–V).
- Wrangler `4.177.0` instalado em `cloudflare/app-links` e `cloudflare/catalogo` suporta `cache.cross_version_cache: true` (introduzido no Wrangler `4.107.0`).

## Goals / Non-Goals

**Goals:**
- Reduzir o consumo diário de `rows_read` no D1 em >98% (de ~4,86M/dia em pico para < 50k/dia — < 1% da cota gratuita de 5M/dia).
- Eliminar o reset completo do Workers Cache a cada deploy de rotina e corrigir a cobertura de cache dos 8 idiomas localizados na zona `arestaclimb.com`.
- Bloquear crawlers ruidosos sem valor de busca (`Epochal-Search`, `MJ12bot`, `SemrushBot`) na borda e via `robots.txt`.

**Non-Goals:**
- Não alterar colunas de tabelas SQL, schemas `.proto`, rotas OpenAPI nem HTML/UX da vitrine.
- Não pré-gerar sitemaps XML estáticos em R2 neste ciclo (pode ser avaliado no futuro apenas se o catálogo crescer ordens de grandeza).
- Não investigar/alterar nesta mudança os `504` isolados de `nginx-ssl early hints` na zona `arestaclimb.com` (que não invocam o Worker nem tocam no D1).

## Decisions

1. **Índices compostos em `catalogo_aresta` com corte limpo de `idx_catalogo_aresta_croqui`:**
   - Adicionar `idx_catalogo_aresta_croqui_tipo(croqui_uid, tipo)`, `idx_catalogo_aresta_setor_tipo(setor_uid, tipo)` e `idx_catalogo_aresta_grupo_tipo(grupo_uid, tipo)` em `aresta_api/sql/catalogo.sql`, removendo o redundante `idx_catalogo_aresta_croqui(croqui_uid)` (coberto pelo prefixo esquerdo de `(croqui_uid, tipo)`).
   - Em `aresta_db/scripts/gerar_catalogo_sqlite_lib.py` e `aresta_db/serving/sincronizar_d1_lib.py`, executar `DROP INDEX IF EXISTS idx_catalogo_aresta_croqui` de forma idempotente (seguindo o mesmo padrão já adotado para `idx_catalogo_distancias_estrada_no`).
   - *Alternativa descartada:* manter `idx_catalogo_aresta_croqui` em paralelo desperdiçaria espaço no `catalogo.db` embarcado no app e aumentaria `rows_written` no D1 sem benefício de plano de consulta.

2. **Reuso de `v4/indice.binarypb` em `/croquis` e `/croquis/sitemap.xml`:**
   - `ClienteServingCdn.obterSnapshotIndice()` já decodifica `v4/indice.binarypb` na mesma requisição (`Promise.all`). Estender `SnapshotIndiceServing` com `mapaTotaisPorCroquiUid` e `tetoEntradasSitemap`.
   - `listarCroquisVitrine(db, mapaTotaisPorCroquiUid)` consulta exclusivamente `catalogo_croquis` (32 linhas) — sem `LEFT JOIN` nem `GROUP BY` em `catalogo_aresta`.
   - `GET /croquis/sitemap.xml` usa o invariante matemático `entradasElegiveis <= tetoEntradasSitemap`: quando `tetoEntradasSitemap !== null && tetoEntradasSitemap <= MAX_URLS_POR_SUBSITEMAP` (`25.000`), `totalPaginas` é garantidamente `1`, emitindo `<sitemapindex>` com `0` consultas ao D1. Quando `tetoEntradasSitemap` for `null` (índice ausente/sem pré-computados) ou `> 25.000`, consulta `listarItensSitemap(env.DB)` para paginação exata após exclusão de placeholders.
   - *Alternativa descartada:* `SELECT COUNT(*) FROM catalogo_aresta` no D1 ainda contabiliza todas as 3.879 linhas como `rows_read` no SQLite/D1.

3. **Join em memória para `listarItensSitemap` (`/croquis/busca.json` e sub-sitemaps):**
   - Executar `SELECT ... FROM catalogo_croquis` (32 linhas) e `SELECT ... FROM catalogo_aresta WHERE tipo IN ('grupo', 'setor', 'escalada')` (3.803 linhas) em paralelo (`Promise.all`) e combinar via `Map<string, LinhaCroquiBase>` em TypeScript. Reduz `rows_read` de ~7.643 para ~3.835 (−50%) sem alterar a saída.

4. **`cross_version_cache: true` + Cache Rule dos 9 idiomas + WAF/robots.txt:**
   - Ativar `cross_version_cache: true` em `cloudflare/app-links/wrangler.jsonc` e `cloudflare/catalogo/wrangler.jsonc`. Atualizações de dados já purgam tags (`vitrine-indice`, `croqui-<id_slug>`) via `POST /croquis/purgar-cache`; alterações visuais de HTML podem purgar `vitrine-indice` ou expirar no TTL de 7 dias.
   - Expandir a Cache Rule da zona `arestaclimb.com` para cobrir `/croquis*` e os 8 prefixos `/{en,es,fr,de,it,nl,ja,ar}/croquis*` mantendo exclusão de query strings na chave.
   - Bloquear `Epochal-Search`, `MJ12bot` e `SemrushBot` em `robots.txt` (`arestaclimb.com/public/robots.txt` e `aresta.cc` em `cloudflare/app-links`) e via WAF Custom Rule na zona `arestaclimb.com`.

## Risks / Trade-offs

- [Com `cross_version_cache: true`, uma futura mudança puramente visual no HTML SSR da vitrine pode levar até 7 dias para refletir em páginas já cacheadas] → Quando houver mudança visual urgente de template, acionar `POST /croquis/purgar-cache` ou purgar o cache da zona; atualizações de dados de croquis continuam com purga imediata via `update_serving.py`.
- [Se `v4/indice.binarypb` não contiver um croqui recém-inserido no D1, `total_setores`/`total_escaladas` aparecerão como `0` na lista `/croquis` até o índice atualizar] → `update_serving.py` publica `indice.binarypb` e sincroniza D1 no mesmo pipeline, e hoje 32/32 croquis possuem `precomputados` idênticos ao D1.
- [Bloquear `Epochal-Search`, `MJ12bot` e `SemrushBot` via WAF] → Nenhum deles é buscador relevante para escaladores (Googlebot, Bingbot e DuckDuckBot permanecem 100% liberados).

## Migration Plan

1. Integrar índices em `aresta_api` (`PR #1`) e propagar para `aresta_db` (`PR #2`).
2. Aplicar DDL dos 3 novos índices e `DROP INDEX IF EXISTS idx_catalogo_aresta_croqui` no D1 `aresta-catalogo` de produção, validando com `EXPLAIN QUERY PLAN`.
3. Atualizar Cache Rule (9 idiomas) e criar WAF Custom Rule na zona `arestaclimb.com`.
4. Integrar otimizações de query, `cross_version_cache` e `robots.txt` em `aresta_backend` (`PR #3`) e publicar `aresta-app-links` e `aresta-catalogo`.
5. Atualizar `public/robots.txt` em `arestaclimb.com` (`PR #4`).
6. Validar respostas HTTP ao vivo, `CF-Cache-Status: HIT` e `EXPLAIN QUERY PLAN` pós-deploy.
