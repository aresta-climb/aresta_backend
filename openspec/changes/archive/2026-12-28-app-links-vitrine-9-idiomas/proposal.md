# Proposta: Vitrine Web e Deep-Links `cloudflare/app-links` em 9 Idiomas (`PMA-0055` — PR 3c)

## Governança PMA
- **PMA Aprovada**: `PMA-0055` (`aresta_api/pmas/PMA-0055-internacionalizacao-web-emails-lojas-ecossistema.md` + `aresta_api/pmas/anexos/PMA-0055-anexo-tecnico.md` §3.3).
- **Dependência de Merge**: `aresta-climb/aresta_api#66` (`CATALOGO_IDIOMAS_OFICIAIS_ARESTA`) e `aresta-climb/arestaclimb.com#51` (links cruzados `/<lang>/` e fontes `NotoSansArabic` em `/fonts/`).

## Por quê
A vitrine web de croquis (`https://arestaclimb.com/croquis*`) e os links curtos / QR codes (`aresta.cc`, `app.arestaclimb.com`) atualmente renderizam toda a interface, os metadados OpenGraph, o `sitemap.xml` e o conteúdo dos croquis exclusivamente em `pt-BR`. Com a compilação dos pacotes `traducoes/<locale>.binarypb` na CDN (`serving.arestaclimb.com/v4`) e o portal institucional multilíngue em `arestaclimb.com`, a camada de borda `cloudflare/app-links` precisa servir a vitrine nos 9 idiomas oficiais do ecossistema com sobreposição de tradução dos croquis, transparência editorial, SEO multilíngue (`hreflang` + `x-default` → `pt-BR`), sitemap particionado dentro dos limites de 50 MB / 50k URLs, RTL em árabe e negociação segura de idioma nos deep-links.

## O que muda
1. **8 novas rotas em `cloudflare/app-links/wrangler.jsonc`**: `arestaclimb.com/{en,es,fr,de,it,nl,ja,ar}/croquis*` (`zone_name: "arestaclimb.com"`), mantendo `/` sem prefixo para `pt-BR` e slugs canônicos idênticos entre idiomas (incluindo preservação do prefixo `/<lang>/` no `301` de normalização de slug).
2. **Motor i18n canônico (`cloudflare/app-links/src/i18n_vitrine.ts`)**: dicionário completo nos 9 idiomas com paridade 1:1 contra `CATALOGO_IDIOMAS_OFICIAIS_ARESTA` de `aresta_api`, negociação RFC 9110 `Accept-Language`, extração/construção de prefixos web, seletor zero-JS `SIGLA · Autônimo` (sem bandeiras), `hreflang` + `x-default` → `pt-BR`, CSS lógico RTL (`dir="rtl"`, `letter-spacing: 0`) e carregamento same-origin de `NotoSansArabic` em `arestaclimb.com` (sem bloqueio CORS em 404 de `aresta.cc`/`app.arestaclimb.com`).
3. **Leitura na borda, dual-read v4 e overlay de `PacoteTraducaoCroqui`**:
   - Extensão de `ClienteServingCdn` com `obterPacoteTraducaoCroqui(idSlug, locale, checksumSha256, croquiUidEsperado?)` usando `decodificarPacoteTraducaoCroqui` (`aresta_api/proto/generated/ts/traducao_croqui.ts`), cache imutável de 1 ano e validação Fail-Fast pós-decodificação (rejeitando payload vazio, `croqui_uid` divergente ou `idioma` incompatível).
   - Consulta a `croqui.precomputados.idiomas_traducao_disponiveis` e `croqui.arquivos_externos`; leitura dual-read v4 (`croqui.resumo`, `croqui.paginas`, `croqui.setores_ou_grupos`, `croqui.mapas_gerais`, `croqui.patrocinadores`, `croqui.nome_associacao`, `croqui.url_filiacao_associacao`, `croqui.precomputados` com fallback para `croqui.picos`/`descricao`/`botoes`); overlay de todos os campos traduzíveis + localização de todos os rótulos técnicos/D1/`busca.json`; transparência editorial avaliada estritamente sobre os campos não-vazios da entidade renderizada; reporte obrigatório ao Sentry + `Cache-Control: no-store` quando ocorrer falha/inconsistência da CDN de tradução.
4. **Sitemap Index + sub-sitemaps particionados, Deep-Links mobile preservados e Negociação anti-Cache Poisoning**:
   - `GET /croquis/sitemap.xml` passa a servir `<sitemapindex>` apontando para sub-sitemaps por idioma (`/croquis/sitemap-<lang>.xml`, pagináveis em `/croquis/sitemap-<lang>-p<N>.xml` acima de `25.000` URLs), com `xmlns:xhtml` e 10 `<xhtml:link rel="alternate">` por URL, garantindo < 10 MB e < 25k URLs por arquivo.
   - Deep-links mobile (`aresta://arestaclimb.com/croquis/...`) e `apple-itunes-app` (`app-argument`) permanecem estritamente sem prefixo de idioma para total compatibilidade com `aresta_app`.
   - Negociação `?lang=` → `Accept-Language` → `pt-BR` em `aresta.cc` e `app.arestaclimb.com`, usando `302 Found` + `Cache-Control: private, max-age=300` + `Vary: Accept-Language` quando sem `?lang=`, e `301` longo (removendo `lang` redundante) quando `?lang=` explícito.

## Fora de escopo
- Tradução de slugs de URL (`mg-serra-do-cipo-...` permanece imutável e canônico em todos os idiomas).
- Modificação de rotas `/api/v1/perfil/midia*`, `/.well-known/*`, `/og/*` ou `/robots.txt`.
- Mudanças nos contratos `.proto` ou compilador do `aresta_db`.
