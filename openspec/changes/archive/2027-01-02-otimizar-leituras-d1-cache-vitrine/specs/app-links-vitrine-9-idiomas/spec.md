## ADDED Requirements

### Requirement: Eficiência de leituras D1 na vitrine, persistência de cache entre deploys e higiene de crawlers
O Worker `cloudflare/app-links` DEVE (MUST) minimizar leituras no Cloudflare D1 aproveitando pré-computados de `v4/indice.binarypb` em `/croquis` e `/croquis/sitemap.xml`, evitando `JOIN` SQL multiplicativo em `/croquis/busca.json` e sub-sitemaps, habilitando `cross_version_cache: true` e bloqueando crawlers ruidosos (`Epochal-Search`, `MJ12bot`, `SemrushBot`) em `robots.txt`.

#### Scenario: Página índice `/croquis` usa totais pré-computados da CDN sem agregar `catalogo_aresta` no D1
- **GIVEN** um índice `v4/indice.binarypb` publicado com `precomputados.total_setores` e `precomputados.total_escaladas` para cada croqui e a tabela `catalogo_croquis` populada no D1
- **WHEN** o cliente requisita `GET https://arestaclimb.com/croquis` ou `GET https://arestaclimb.com/en/croquis`
- **THEN** o Worker renderiza os totais corretos de setores e escaladas a partir de `v4/indice.binarypb` consultando apenas `catalogo_croquis` no D1 (sem `LEFT JOIN` nem `GROUP BY` em `catalogo_aresta`)

#### Scenario: Sitemap index `/croquis/sitemap.xml` responde sem consultar D1 quando teto pré-computado cabe em 1 página
- **GIVEN** um índice `v4/indice.binarypb` cujos pré-computados somam até `25.000` entradas elegíveis (1 índice + croquis + grupos + setores + escaladas)
- **WHEN** o cliente requisita `GET https://arestaclimb.com/croquis/sitemap.xml`
- **THEN** o Worker retorna `200 OK` com o `<sitemapindex>` completo dos 9 idiomas e `<lastmod>` global com **0 consultas** ao Cloudflare D1
- **AND** caso o teto exceda `25.000` entradas ou o índice da CDN não contenha pré-computados válidos, o Worker consulta o D1 para calcular a paginação exata após excluir escaladas placeholder

#### Scenario: `busca.json` e sub-sitemaps por idioma evitam JOIN SQL multiplicativo e entregam resultado idêntico
- **GIVEN** croquis e entidades (`grupo`, `setor`, `escalada` e `botao`) no D1
- **WHEN** o cliente requisita `GET https://arestaclimb.com/croquis/busca.json` ou `GET https://arestaclimb.com/croquis/sitemap-pt.xml`
- **THEN** o Worker lê `catalogo_croquis` e `catalogo_aresta` em consultas separadas e realiza o enriquecimento em memória, ignorando botões e entidades órfãs e produzindo o mesmo JSON/XML canônico

#### Scenario: `robots.txt` em `aresta.cc` bloqueia crawlers ruidosos preservando buscadores principais
- **GIVEN** uma requisição `GET https://aresta.cc/robots.txt`
- **WHEN** o Worker gera o arquivo de diretivas
- **THEN** o conteúdo declara `Disallow: /` para `Epochal-Search`, `MJ12bot` e `SemrushBot`, mantendo `User-agent: *`, `Disallow: /cdn-cgi/`, `Allow: /` e a diretiva `Sitemap:` intactos
