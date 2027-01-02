# Aresta App Links & Vitrine Web (`aresta.cc` e `arestaclimb.com[/<lang>]/croquis`)

Worker em borda (Cloudflare Worker + Cloudflare D1) responsável por atender tanto o encurtador `https://aresta.cc` (`www.aresta.cc` e placas legadas `app.arestaclimb.com`) quanto a vitrine pública indexável nos 9 idiomas oficiais do ecossistema (`pt-BR` na raiz `/croquis*` e `en`, `es`, `fr`, `de`, `it`, `nl`, `ja`, `ar` sob `/<lang>/croquis*`), provendo verificação de App Links / Universal Links, negociação de idioma sem cache poisoning, Mapão nacional leve de picos, JSON compacto para busca client-side, sitemap index + sub-sitemaps por idioma com `xhtml:link`, sobreposição de `PacoteTraducaoCroqui` e páginas HTML SSR de teaser com OpenGraph, suporte RTL e telemetria Umami.

---

## 🎯 Arquitetura, Cache Agressivo na CDN, i18n e SEO

1. **Vitrine Centralizada nos 9 Idiomas em `arestaclimb.com[/<lang>]/croquis*`**:
   - **`GET [/<lang>]/croquis`**: Renderiza o diretório público agrupado por estado unido ao **Mapão Nacional** (MapLibre GL JS + tiles vetoriais gratuitos do OpenFreeMap em modo claro/escuro), seletor zero-JS `SIGLA · Autônimo`, tags `<link rel="alternate" hreflang="...">` + `x-default` → `pt-BR` e barra de busca instantânea que consome `/croquis/busca.json` sob demanda no navegador.
   - **`GET [/<lang>]/croquis/busca.json`**: Índice compacto cacheado na CDN por 7 dias com croquis, grupos, setores e escaladas para filtragem em `0ms` sem acionar o Worker a cada tecla digitada.
   - **`GET /croquis/sitemap.xml` e `GET /croquis/sitemap-<lang>[-p<N>].xml`**: Sitemap Index (`<sitemapindex>`) apontando para sub-sitemaps particionados por idioma (e paginados em blocos de 25.000 URLs) com 10 `<xhtml:link rel="alternate">` recíprocos (`pt-BR`..`ar` + `x-default`), excluindo escaladas placeholder e injetando `<lastmod>` real de `v4/indice.binarypb`. Acessos a `/<lang>/croquis/sitemap.xml` redirecionam `301` para `/croquis/sitemap-<lang>.xml`.
   - **`GET [/<lang>]/croquis/<uid>/<slug>`**: Página SSR enriquecida sob demanda via CDN (`https://serving.arestaclimb.com/v4/<caminho_relativo>?v=<checksum_sha256_croqui>` com `cf.cacheEverything` e TTL de 1 ano, compartilhando exatamente o mesmo cache da borda com o `aresta_app`), sobrepondo `PacoteTraducaoCroqui` (`traducoes/<locale>.binarypb?v=<sha256>`) quando listado em `precomputados.idiomas_traducao_disponiveis` e `arquivos_externos`, com validação Fail-Fast pós-decodificação (`Cache-Control: no-store` + alerta no Sentry em inconsistências/falhas da CDN), selo transparente editorial, isolamento `lang`/`dir` seguro em fallback para o idioma original, suporte RTL com propriedades lógicas CSS e `NotoSansArabic` same-origin em `arestaclimb.com`, mantendo `aresta://` e `apple-itunes-app` estritamente sem prefixo de idioma para compatibilidade com o `aresta_app`.
   - **`POST /croquis/purgar-cache`**: Endpoint autenticado por `VITRINE_CACHE_PURGE_TOKEN` (Bearer) acionado pelo pipeline `aresta_db` para purgar tags (`vitrine-indice` e `croqui-<id_slug>`) no Workers Cache via `ctx.cache.purge({ tags })`.
2. **Negociação de Idioma em `aresta.cc`, `www.aresta.cc` e `app.arestaclimb.com` (1 pulo direto)**:
   - Tanto a raiz (`/`) quanto as rotas curtas `/{uid}` e `/{prefixo}/{uid}` (`m`, `s`, `sm`, `ms`, `q`, `qm`, `mq`) e placas legadas resolvem o idioma na cascata `?lang=` → `Accept-Language` (RFC 9110) → `pt-BR`.
   - Com `?lang=` explícito, redirecionam com `301 Moved Permanently` em cache longo público (sem `Vary`), removendo o parâmetro `lang` redundante.
   - Sem `?lang=` (negociação por `Accept-Language`), redirecionam com `302 Found`, `Cache-Control: private, max-age=300` e `Vary: Accept-Language` para evitar envenenamento do cache compartilhado da borda.
   - `/.well-known/assetlinks.json`, `/.well-known/apple-app-site-association` e `/og/<id_slug>.webp` permanecem respondendo `200 OK` diretamente em `aresta.cc`.
   - Como o Workers Caching (`"cache": { "enabled": true }`) utiliza `(entrypoint, versão, pathname + search)` sem `hostname` na chave de cache, acessos a `[/<lang>]/croquis*` fora do host canônico `arestaclimb.com` (`www.arestaclimb.com`, `aresta.cc`, `www.aresta.cc`) redirecionam `301` com `Cache-Control: private, max-age=86400` (`BYPASS` no cache compartilhado da borda) para impedir colisão/loop de cache por host.
3. **Cache Key sem Query String, Persistência Entre Deploys (`cross_version_cache`) e Eficiência no D1**:
   - Com a Cache Rule ativa na zona `arestaclimb.com` cobrindo `/croquis*` e os 8 prefixos `/<lang>/croquis*` (*Eligible for cache* + *Ignore query string*) e `"cross_version_cache": true` no Workers Cache, o HTML SSR permanece quente mesmo entre deploys de rotina e é entregue em `~15ms` diretamente da borda da Cloudflare CDN, enquanto atualizações de dados continuam usando purga seletiva via `POST /croquis/purgar-cache` e o script no navegador lê `window.location.search` para Umami e `aresta://`.
   - As consultas ao D1 utilizam índices compostos (`(croqui_uid, tipo)`, `(setor_uid, tipo)` e `(grupo_uid, tipo)`), totais pré-computados de `v4/indice.binarypb` na listagem `/croquis` e no caminho rápido `0 rows_read` de `/croquis/sitemap.xml`, além de join em memória em `/croquis/busca.json` e sub-sitemaps por idioma.
   - Crawlers ruidosos sem valor de busca (`Epochal-Search`, `MJ12bot`, `SemrushBot`) são bloqueados em `robots.txt` e via WAF Custom Rule na zona `arestaclimb.com`.

---

## 🛣️ Rotas

| Domínio / Rota | Método | Descrição |
| :--- | :--- | :--- |
| `[www.]aresta.cc/` | `GET` | Negocia idioma (`?lang=` → `Accept-Language` → `pt-BR`) e redireciona em 1 pulo (`301` com `?lang=`, `302 private` + `Vary` sem `?lang=`) para `https://arestaclimb.com[/<lang>]/croquis`. |
| `www.arestaclimb.com/*` | `GET`, `HEAD` | Redireciona (`301`) qualquer rota `www.` para `https://arestaclimb.com/*` preservando prefixo `/<lang>/` e com `Cache-Control: private` (evitando duplicatas SEO e colisão no Workers Cache). |
| `{perfil,serving,waha,ntfy}.arestaclimb.com/robots.txt` | `GET` | Serve `robots.txt` dedicado por subdomínio (`Disallow: /` + `X-Robots-Tag: noindex, nofollow` em `perfil.`, `waha.` e `ntfy.`; regras de storage de croquis/instaladores em `serving.`). |
| `perfil.arestaclimb.com/api/v1/perfil/midia/avatar.webp` | `PUT` | Upload autenticado de avatar `512x512` WebP (`<= 512 KB`, magic bytes `RIFF....WEBP`) gravado em `{autor_id_publico}/avatar.webp` no bucket R2 dedicado `aresta-perfil` (`PERFIL_BUCKET`) sob validação RLS de `public.perfis`. |
| `perfil.arestaclimb.com/api/v1/perfil/midia` | `DELETE` | Limpa todos os objetos sob `{autor_id_publico}/` no bucket R2 dedicado `aresta-perfil` (`PERFIL_BUCKET`) antes de remover foto ou excluir conta. |
| `aresta.cc/health` | `GET` | Healthcheck operacional (`200 OK`, `Cache-Control: no-store`). |
| `aresta.cc/.well-known/*` | `GET` | Declarações Digital Asset Links (Android — Aresta e Fixalog) e AASA (iOS), também servidas diretamente (`200 OK`) em `www.arestaclimb.com` e `app.arestaclimb.com`. |
| `app.arestaclimb.com/br_mg_igarape_pedra_grande/*` | `GET` | Negocia idioma (`?lang=` → `Accept-Language` → `pt-BR`) e redireciona em 1 pulo as 8 placas físicas legadas de Igarapé para `https://arestaclimb.com[/<lang>]/croquis/<uid>/<slug>?utm_source=placa_rocha&utm_medium=qrcode`. |
| `aresta.cc/og/<id_slug>.webp` | `GET`, `HEAD` | Proxy de miniatura OpenGraph `600x600` WebP (`Cache-Tag: croqui-<id_slug>`, consumindo `thumbnails/<id_slug>.webp?v=<sha256>` na CDN). |
| `[www.]aresta.cc/[<prefixo>/]<uid>` | `GET` | Negocia idioma e redireciona em 1 pulo (`301` com `?lang=`, `302 private` + `Vary` sem `?lang=`) para `https://arestaclimb.com[/<lang>]/croquis/<uid>/<slug>` preservando CGI args/UTMs. |
| `arestaclimb.com[/<lang>]/croquis` | `GET` | Página índice nos 9 idiomas com Mapão nacional, busca rápida, seletor de idioma e diretório por estado. |
| `arestaclimb.com[/<lang>]/croquis/busca.json` | `GET` | Índice JSON compacto para busca client-side instantânea. |
| `arestaclimb.com/croquis/sitemap.xml` | `GET` | Sitemap Index (`<sitemapindex>`) apontando para os sub-sitemaps particionados por idioma. |
| `arestaclimb.com/croquis/sitemap-<lang>[-p<N>].xml` | `GET` | Sub-sitemap XML de um idioma com `xmlns:xhtml` e `<xhtml:link rel="alternate">` recíprocos (paginado acima de 25.000 URLs). |
| `arestaclimb.com/croquis/purgar-cache` | `POST` | Purga seletiva de `Cache-Tag` no Workers Cache autenticada via `VITRINE_CACHE_PURGE_TOKEN`. |
| `arestaclimb.com[/<lang>]/croquis/<uid>[/<slug>]` | `GET` | Página SSR hierárquica nos 9 idiomas enriquecida via `.binarypb` + `PacoteTraducaoCroqui` (`301` preservando `/<lang>/` para o `<slug>` canônico). |

---

## 🧪 Testes Automatizados (TDD e 100% de Cobertura)

```bash
cd cloudflare/app-links
deno test -A --coverage test/
```

---

## 🚀 Publicação na Cloudflare

```bash
cd cloudflare/app-links
npx wrangler deploy
```
