# Proposal

## Why

O banco Cloudflare D1 `aresta-catalogo` atingiu 91%–97% da cota diária gratuita de 5.000.000 `rows_read` (4.863.356 leituras em 01/01/2027 e 2.887.757 até metade de 02/01/2027), mesmo com consumo irrisório do aplicativo móvel e do FixaLog (< 400 `rows_read`/dia). A causa raiz é 99,99% concentrada no Worker `aresta-app-links` devido à ausência de índices em `setor_uid`/`grupo_uid` e índice composto `(croqui_uid, tipo)` em `catalogo_aresta` (amplificação de 330× em setores, 83,1% do total), scans globais repetitivos em `/croquis`, `/croquis/sitemap.xml` e `/croquis/busca.json` (12,9%), invalidação completa do cache a cada deploy (`cross_version_cache: false`), Cache Rule da zona cobrindo apenas `/croquis` sem os 8 prefixos de idioma e rastreamento intenso de crawlers de baixo valor (`Epochal-Search`, `MJ12bot`, `SemrushBot`).

**Governança PMA:** **Dispensa PMA** (Princípio X do `AGENTS.md`). Trata-se exclusivamente de otimização de performance em banco D1, eficiência de cache de borda e higiene de crawlers sem criação de funcionalidade de produto nem alteração de contratos públicos, rotas, schemas de colunas ou formatos Protobuf/OpenAPI.

## What Changes

- **Camada 1 — Índices compostos em `catalogo_aresta` (`aresta_api`, `aresta_db` e D1 de produção):**
  - Substituir o índice simples `idx_catalogo_aresta_croqui(croqui_uid)` pelos índices compostos `idx_catalogo_aresta_croqui_tipo(croqui_uid, tipo)`, `idx_catalogo_aresta_setor_tipo(setor_uid, tipo)` e `idx_catalogo_aresta_grupo_tipo(grupo_uid, tipo)` no contrato canônico `aresta_api/sql/catalogo.sql`, recompilando os artefatos gerados (Python/Dart/TS), propagando em `aresta_db` (`gerar_catalogo_sqlite_lib.py` e `sincronizar_d1_lib.py` com `DROP INDEX IF EXISTS idx_catalogo_aresta_croqui`) e aplicando no D1 `aresta-catalogo` de produção.
- **Camada 2 — Eliminação e redução de scans globais na vitrine (`cloudflare/app-links`):**
  - Estender `SnapshotIndiceServing` (`cliente_serving_cdn.ts`) para extrair de `v4/indice.binarypb` (já baixado via CDN) os totais pré-computados por croqui (`total_setores`, `total_escaladas`, `total_grupos`) e o teto exato de entradas do sitemap (`tetoEntradasSitemap`).
  - Refatorar `listarCroquisVitrine` (`resolvedor_entidade_d1.ts`) para consultar apenas `catalogo_croquis` (32 linhas em vez de `LEFT JOIN catalogo_aresta` sobre 3.879 linhas — corte limpo sem `GROUP BY`), preenchendo `total_setores` e `total_escaladas` a partir de `SnapshotIndiceServing`.
  - Otimizar `GET /croquis/sitemap.xml` para emitir o `<sitemapindex>` de 1 página sem consultar o D1 (`0 rows_read`) sempre que `tetoEntradasSitemap <= MAX_URLS_POR_SUBSITEMAP` estiver disponível via `v4/indice.binarypb`, consultando o D1 apenas quando o catálogo ultrapassar o teto ou `indice.binarypb` não fornecer pré-computados.
  - Refatorar `listarItensSitemap` (`resolvedor_entidade_d1.ts`) para executar duas leituras independentes em paralelo (`catalogo_croquis` + `catalogo_aresta`) e efetuar o join em memória via `Map`, cortando pela metade as `rows_read` de `/croquis/busca.json` e `/croquis/sitemap-<lang>.xml` (de ~7.643 para ~3.835 linhas).
- **Camada 3 — Cache persistente entre deploys, cobertura dos 9 idiomas na Cache Rule e higiene de crawlers:**
  - Habilitar `cross_version_cache: true` em `cloudflare/app-links/wrangler.jsonc` e `cloudflare/catalogo/wrangler.jsonc` para evitar que cada deploy descarte o cache quente de todas as ~34.500 URLs da vitrine e dos deltas imutáveis de catálogo.
  - Atualizar a Cache Rule da zona `arestaclimb.com` na Cloudflare para incluir os 8 prefixos localizados (`/{en,es,fr,de,it,nl,ja,ar}/croquis*`) além de `/croquis*`, ignorando query strings na chave de cache.
  - Bloquear crawlers ruidosos sem valor de busca (`Epochal-Search`, `MJ12bot`, `SemrushBot`) em `robots.txt` (`aresta.cc` em `cloudflare/app-links` e `arestaclimb.com/public/robots.txt`) e via WAF Custom Rule na zona `arestaclimb.com`.

## Capabilities

### New Capabilities
<!-- Nenhuma nova capacidade de produto; apenas refinamento de eficiência, cache e higiene na capacidade existente. -->

### Modified Capabilities
- `app-links-vitrine-9-idiomas`: Adiciona requisitos de eficiência de consultas ao D1 (uso de pré-computados de `v4/indice.binarypb` para `/croquis` e `<sitemapindex>` sem scan global, join em memória para busca/sub-sitemaps), persistência de cache entre versões (`cross_version_cache: true`) e bloqueio explícito de crawlers ruidosos (`Epochal-Search`, `MJ12bot`, `SemrushBot`) em `robots.txt`.

## Impact

- **Repositórios afetados (ordem topológica):**
  1. `aresta_api`: `sql/catalogo.sql`, artefatos gerados em `sql/generated/` e `src/gerador_sql_test.py`.
  2. `aresta_db`: submódulo `aresta_api`, `scripts/gerar_catalogo_sqlite_lib.py`, `serving/sincronizar_d1_lib.py` e respectivos testes.
  3. `aresta_backend`: submódulo `aresta_api`, `cloudflare/app-links/` (`src/`, `test/`, `wrangler.jsonc`, `README.md`) e `cloudflare/catalogo/wrangler.jsonc`.
  4. `arestaclimb.com`: `public/robots.txt` e `src/estruturaDom.test.js`.
- **Infraestrutura Cloudflare:** índices no D1 `aresta-catalogo`, Cache Rule e WAF Custom Rule na zona `arestaclimb.com` e deploy atualizado dos Workers `aresta-app-links` e `aresta-catalogo`.
