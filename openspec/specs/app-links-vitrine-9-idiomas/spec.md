# Especificação: Vitrine Web e Deep-Links `cloudflare/app-links` em 9 Idiomas

## Purpose
Internacionalizar a vitrine web indexável (`https://arestaclimb.com[/<lang>]/croquis*`) e os redirecionadores de links curtos (`aresta.cc`, `www.aresta.cc`, `app.arestaclimb.com`) nos 9 idiomas oficiais do ecossistema (`CATALOGO_IDIOMAS_OFICIAIS_ARESTA`), com suporte RTL seguro, sobreposição de `PacoteTraducaoCroqui`, sub-sitemaps particionados por idioma com `xhtml:link`, preservação de deep-links mobile `aresta://` e negociação de idioma sem envenenamento de cache na borda Cloudflare (`PMA-0055`).

## Requirements

### Requirement: Rotas localizadas, normalização de slug e prefixos canônicos da vitrine
O Worker `cloudflare/app-links` DEVE (MUST) declarar exatamente as 8 novas rotas `arestaclimb.com/{en,es,fr,de,it,nl,ja,ar}/croquis*` em `wrangler.jsonc` (`zone_name: "arestaclimb.com"`), servindo `pt-BR` sem prefixo em `/croquis*` e os outros 8 idiomas oficiais em `/<lang>/croquis*` com slugs canônicos idênticos, preservando o prefixo `/<lang>/` em redirecionamentos `301` de barra final, host não canônico e normalização de slug.

#### Scenario: Acesso à página índice e entidade em idioma localizado
- **GIVEN** um croqui publicado no D1 com slug canônico `mg-serra-do-cipo`
- **WHEN** o cliente requisita `GET https://arestaclimb.com/ja/croquis` ou `GET https://arestaclimb.com/ar/croquis/CROQUI12345678/mg-serra-do-cipo`
- **THEN** o Worker responde `200 OK` com `Cache-Control` público de 7 dias na borda (`CABECALHO_CACHE_PAGINA_LINK`), `Cache-Tag` idêntico ao de `pt-BR` (`vitrine-indice` ou `croqui-<id_slug>`), `<html lang="ja" dir="ltr">` ou `<html lang="ar" dir="rtl">`, `<meta property="og:locale">` correspondente em `CATALOGO_IDIOMAS_OFICIAIS_ARESTA` e sem `Vary: Accept-Language`

#### Scenario: Normalização de barra final, host não canônico e slug preservando `/<lang>/`
- **GIVEN** requisições para `https://arestaclimb.com/en/croquis/`, `https://www.arestaclimb.com/fr/croquis/`, `https://arestaclimb.com/de/croquis/SETOR123456789?mapa=1` ou `https://arestaclimb.com/es/croquis/SETOR123456789/slug-antigo?utm_source=google`
- **WHEN** o Worker processa cada requisição
- **THEN** responde `301` em um único salto preservando o prefixo de idioma e a query string (usando cache `private` em redirects de host não canônico e `CABECALHO_CACHE_REDIRECIONAMENTO_LONGO` em normalização de slug)

### Requirement: Paridade 1:1 de dicionário, SEO `hreflang`, preservação de deep-links mobile, seletor zero-JS e RTL seguro
Todo texto de interface da vitrine (UI, busca, enums, D1, mapas, selos e 404) DEVE (MUST) ter paridade 1:1 com `CATALOGO_IDIOMAS_OFICIAIS_ARESTA`, manter `aresta://` e `apple-itunes-app` sem prefixo de idioma, usar CSS lógico RTL sem `letter-spacing > 0`, carregar `NotoSansArabic` same-origin em `arestaclimb.com` e bloquear XSS/links `//`.

#### Scenario: Página em árabe renderiza RTL lógico, preserva deep-links mobile sem prefixo e evita XSS
- **GIVEN** uma entidade válida servida em `https://arestaclimb.com/ar/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui`
- **WHEN** o HTML SSR é renderizado
- **THEN** contém `<html lang="ar" dir="rtl">`, `@font-face` same-origin `/fonts/NotoSansArabic-*.ttf`, regra `html[dir="rtl"] * { letter-spacing: 0 !important; }`, propriedades CSS lógicas (`padding-inline-start`, `border-inline-end`, `text-align: start`, `margin-inline-start`), seletor zero-JS `SIGLA · Autônimo` preservando `/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui`, `<link rel="canonical">` e `og:url` localizados (`/ar/croquis/...`), os 9 `<link rel="alternate" hreflang="<bcp47>">` + `x-default` → `pt-BR`, e mantém `deepLinkApp`, `deepLinkMapaApp` (`aresta://arestaclimb.com/croquis/...`) e `<meta name="apple-itunes-app" content="app-id=6776467893, app-argument=https://arestaclimb.com/croquis/...">` estritamente sem prefixo de idioma
- **AND** uma página `404` em árabe servida em `https://aresta.cc/inexistente?lang=ar` omite `@font-face` cross-origin e usa stack de fontes árabes nativas do sistema

### Requirement: Sobreposição de `PacoteTraducaoCroqui`, suporte v4 raiz, transparência editorial e Fail-Fast sem cache envenenado
O Worker DEVE (MUST) suportar dual-read v4 raiz com fallback legado, validar `idioma_original` (regex BCP 47), consultar `precomputados.idiomas_traducao_disponiveis` e `arquivos_externos`, validar integridade pós-decodificação de `PacoteTraducaoCroqui`, avaliar transparência sobre campos exibidos e responder `no-store` após `relatarErroSentry` em falhas da CDN.

#### Scenario: Tradução disponível é aplicada com selo editorial proporcional aos campos exibidos
- **GIVEN** um croqui cujo `idioma_original` é `pt-BR`, com `en` listado em `precomputados.idiomas_traducao_disponiveis` e `traducoes/en.binarypb` listado em `arquivos_externos` com SHA-256 válido
- **WHEN** o cliente acessa `GET https://arestaclimb.com/en/croquis/<uid>/<slug>`
- **THEN** o Worker baixa e decodifica `PacoteTraducaoCroqui`, valida `croqui_uid` e equivalência de `idioma`, sobrepõe os campos traduzíveis (`resumo`, `paginas.{regras,explorar,comunidade}.conteudo`, `subpaginas.{titulo,subtitulo,conteudo}`, `descricao`, `tipo_ancoragem`, `protecoes_moveis`, `equipamento_recomendado`, `descricao_acesso`, `descricao_ancoragem`, `patrocinadores.mensagem`, `ponto.texto_visivel` e `og:description`) e exibe selo discreto de IA ou tradução desatualizada apenas quando há campo autoral não-vazio traduzido (omitindo selo em entidades sem campos autorais ou com pacote `TOTALMENTE_HUMANA` atualizado)

#### Scenario: Tradução ausente para croqui novo usa conteúdo original sem erro ao Sentry e com isolamento `lang`/`dir`
- **GIVEN** um croqui sem `ja` em `precomputados.idiomas_traducao_disponiveis` (ou sem campos traduzidos para aquela entidade específica)
- **WHEN** o cliente acessa `GET https://arestaclimb.com/ja/croquis/<uid>/<slug>`
- **THEN** o Worker NÃO faz requisição extra à CDN (quando ausente no manifesto), NÃO envia erro ao Sentry, mantém a casca em japonês com `CABECALHO_CACHE_PAGINA_LINK`, isola cada bloco autoral em fallback com `lang`/`dir` seguros do `idioma_original` e exibe aviso transparente de conteúdo no idioma original

#### Scenario: Falha HTTP, inconsistência de manifesto ou Protobuf vazio/corrompido reporta ao Sentry e responde `no-store`
- **GIVEN** um croqui que declara `en` em `precomputados.idiomas_traducao_disponiveis`, mas `traducoes/en.binarypb` falta em `arquivos_externos`, retorna HTTP 500/404, vem com 0 bytes ou com `croqui_uid`/`idioma` divergente
- **WHEN** o cliente acessa `GET https://arestaclimb.com/en/croquis/<uid>/<slug>`
- **THEN** o Worker reporta o erro ao Sentry via `relatarErroSentry` (com `croqui_uid`, `id_slug` e `locale`), renderiza a página com segurança em fallback para `idioma_original` exibindo o aviso transparente e responde com `Cache-Control: no-store` (sem cachear página degradada na borda)

### Requirement: Sitemap Index e sub-sitemaps particionados por idioma dentro do teto de 50 MB / 50k URLs
`GET /croquis/sitemap.xml` DEVE (MUST) emitir `<sitemapindex>` apontando para sub-sitemaps por pathname `/croquis/sitemap-<lang>.xml` (paginados em `-p<N>.xml` acima de `25.000` URLs), cada qual com `<urlset xmlns:xhtml>`, `Cache-Tag: vitrine-indice`, sem placeholders e com 10 `<xhtml:link rel="alternate">` (`pt-BR`..`ar` + `x-default` → `pt-BR`).

#### Scenario: Sitemap index lista os 9 idiomas e sub-sitemaps contêm alternates recíprocos
- **GIVEN** uma entidade válida e uma escalada placeholder `"Sem nome"` no D1
- **WHEN** o cliente solicita `GET /croquis/sitemap.xml`, `GET /croquis/sitemap-ja.xml` e `GET /ja/croquis/sitemap.xml`
- **THEN** `/croquis/sitemap.xml` retorna `<sitemapindex>` listando os 9 sub-sitemaps `/croquis/sitemap-<lang>.xml` com `<lastmod>` global, `/ja/croquis/sitemap.xml` redireciona `301` para `/croquis/sitemap-ja.xml`, e `/croquis/sitemap-ja.xml` emite `<urlset>` em japonês com os 10 `<xhtml:link rel="alternate">` recíprocos omitindo a escalada placeholder

### Requirement: Negociação de idioma sem cache poisoning em `aresta.cc` e `app.arestaclimb.com`
Rotas sem prefixo de idioma (`aresta.cc/...`, `www.aresta.cc/...` e `app.arestaclimb.com/...`) DEVEM (MUST) resolver o idioma na cascata `?lang=` → `Accept-Language` → `pt-BR`, redirecionando para o prefixo correspondente em `arestaclimb.com` sem envenenar cache compartilhado na borda Cloudflare.

#### Scenario: Redirecionamento por `Accept-Language` (sem `?lang=`) usa `302`, `private` e `Vary: Accept-Language`
- **GIVEN** uma requisição `GET https://aresta.cc/q/ESCALA12345678` (ou `GET https://aresta.cc/`) com `Accept-Language: es-MX,es;q=0.9`
- **WHEN** o Worker resolve a rota
- **THEN** responde `302 Found` para `https://arestaclimb.com/es/croquis/...` com `Cache-Control: private, max-age=300` e `Vary: Accept-Language`

#### Scenario: Redirecionamento com `?lang=` explícito remove `lang` redundante e usa cache longo sem `Vary`
- **GIVEN** requisições `GET https://aresta.cc/sm/ESCALA12345678?lang=fr&campanha=verao` e `GET https://aresta.cc/?lang=fr&utm_source=bio`
- **WHEN** o Worker resolve cada rota
- **THEN** responde `301 Moved Permanently` para `https://arestaclimb.com/fr/croquis/ESCALA12345678/<slug>?campanha=verao&mapa=1&utm_source=compartilhamento&utm_medium=social` e `https://arestaclimb.com/fr/croquis?utm_source=bio` respectivamente, removendo o parâmetro `lang` redundante, com cache longo público e sem `Vary: Accept-Language`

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
