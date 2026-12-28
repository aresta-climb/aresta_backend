# Aresta App Links & Vitrine Web (`aresta.cc` e `arestaclimb.com/croquis`)

Worker em borda (Cloudflare Worker + Cloudflare D1) responsável por atender tanto o encurtador `https://aresta.cc` (`www.aresta.cc`) quanto a vitrine pública indexável `https://arestaclimb.com/croquis*`, provendo verificação de App Links / Universal Links, redirecionamento permanente (`301`) preservando CGI args/UTMs, Mapão nacional leve de picos, JSON compacto para busca client-side, `sitemap.xml` e páginas HTML SSR de teaser com OpenGraph e telemetria Umami.

---

## 🎯 Arquitetura, Cache Agressivo na CDN e SEO

1. **Vitrine Centralizada em `arestaclimb.com/croquis*`**:
   - **`GET /croquis`**: Renderiza o diretório público agrupado por estado unido ao **Mapão Nacional** (MapLibre GL JS + tiles vetoriais gratuitos do OpenFreeMap em modo claro/escuro, sem chave de API nem marca d'água) e barra de busca instantânea que consome `/croquis/busca.json` sob demanda no navegador.
   - **`GET /croquis/busca.json`**: Índice compacto cacheado na CDN por 7 dias com croquis, grupos, setores e escaladas para filtragem em `0ms` sem acionar o Worker a cada tecla digitada.
   - **`GET /croquis/sitemap.xml`**: Sitemap XML dinâmico das URLs canônicas elegíveis (excluindo escaladas com nome placeholder e injetando `<lastmod>` real de `v4/indice.binarypb`) para indexação orgânica no Google.
   - **`GET /croquis/<uid>/<slug>`**: Página SSR enriquecida sob demanda via CDN (`https://serving.arestaclimb.com/v4/<caminho_relativo>?v=<checksum_sha256_croqui>` com `cf.cacheEverything` e TTL de 1 ano, compartilhando exatamente o mesmo cache da borda com o `aresta_app`), exibindo descrições Markdown sanitizadas, ficha técnica completa, equivalência de graus BR/FR/YDS, prévia estática de **1 único mapa** com máscara *spotlight* e highlight vetorial SVG nas páginas de escalada (ou banner escurecido `MapaThumbnail` com contagem singular/plural de mapas interativos em pico/grupo/setor, resolvendo todas as imagens via `Croqui.arquivos_externos` com `?v=<checksum_sha256>`), logística, créditos, vias irmãs do setor (`noindex, follow` em vias placeholder), `og:image` `600x600` versionada (`?v=<hash_curto>`) para invalidação imediata no WhatsApp/Telegram, `<link rel="canonical">`, JSON-LD `BreadcrumbList` e CTAs de download/abertura do app.
   - **`POST /croquis/purgar-cache`**: Endpoint autenticado por `VITRINE_CACHE_PURGE_TOKEN` (Bearer) acionado pelo pipeline `aresta_db` para purgar tags (`vitrine-indice` e `croqui-<id_slug>`) no Workers Cache via `ctx.cache.purge({ tags })`.
2. **Redirecionamento Permanente de `aresta.cc` e `www.aresta.cc` (1 pulo direto)**:
   - Tanto a raiz (`/`) quanto as rotas curtas `/{uid}` e `/{prefixo}/{uid}` (`m`, `s`, `sm`, `ms`, `q`, `qm`, `mq`) em `aresta.cc` e `www.aresta.cc` emitem `301 Moved Permanently` em **1 único salto** direto para `https://arestaclimb.com/croquis*` preservando query strings, `?mapa=1`, `utm_source` e `utm_medium`.
   - `/.well-known/assetlinks.json`, `/.well-known/apple-app-site-association` e `/og/<id_slug>.webp` permanecem respondendo `200 OK` diretamente em `aresta.cc`.
   - Como o Workers Caching (`"cache": { "enabled": true }`) utiliza `(entrypoint, versão, pathname + search)` sem `hostname` na chave de cache, acessos a `/croquis*` fora do host canônico `arestaclimb.com` (`www.arestaclimb.com`, `aresta.cc`, `www.aresta.cc`) redirecionam `301` com `Cache-Control: private, max-age=86400` (`BYPASS` no cache compartilhado da borda) para impedir colisão/loop de cache por host.
3. **Cache Key sem Query String + Telemetria Umami Client-Side**:
   - Com a Cache Rule ativa na zona `arestaclimb.com` (*Eligible for cache* + *Ignore query string*), o HTML SSR é entregue em `~15ms` diretamente da borda da Cloudflare CDN com zero invocações do Worker, enquanto o script no navegador lê `window.location.search` para registrar os parâmetros CGI/UTM no Umami e repassá-los ao link mobile `aresta://`.

---

## 🛣️ Rotas

| Domínio / Rota | Método | Descrição |
| :--- | :--- | :--- |
| `[www.]aresta.cc/` | `GET` | Redireciona (`301`) em 1 pulo para `https://arestaclimb.com/croquis` (preservando query string). |
| `www.arestaclimb.com/*` | `GET`, `HEAD` | Redireciona (`301`) qualquer rota `www.` para `https://arestaclimb.com/*` com `Cache-Control: private` (evitando duplicatas SEO e colisão no Workers Cache). |
| `{perfil,serving,waha,ntfy}.arestaclimb.com/robots.txt` | `GET` | Serve `robots.txt` dedicado por subdomínio (`Disallow: /` + `X-Robots-Tag: noindex, nofollow` em `perfil.`, `waha.` e `ntfy.`; regras de storage de croquis/instaladores em `serving.`). |
| `perfil.arestaclimb.com/api/v1/perfil/midia/avatar.webp` | `PUT` | Upload autenticado de avatar `512x512` WebP (`<= 512 KB`, magic bytes `RIFF....WEBP`) gravado em `{autor_id_publico}/avatar.webp` no bucket R2 dedicado `aresta-perfil` (`PERFIL_BUCKET`) sob validação RLS de `public.perfis`. |
| `perfil.arestaclimb.com/api/v1/perfil/midia` | `DELETE` | Limpa todos os objetos sob `{autor_id_publico}/` no bucket R2 dedicado `aresta-perfil` (`PERFIL_BUCKET`) antes de remover foto ou excluir conta. |
| `aresta.cc/health` | `GET` | Healthcheck operacional (`200 OK`, `Cache-Control: no-store`). |
| `aresta.cc/.well-known/*` | `GET` | Declarações Digital Asset Links (Android — Aresta e Fixalog) e AASA (iOS), também servidas diretamente (`200 OK`) em `www.arestaclimb.com` e `app.arestaclimb.com`. |
| `app.arestaclimb.com/br_mg_igarape_pedra_grande/*` | `GET` | Redireciona (`301`) em 1 pulo as 8 placas físicas legadas de Igarapé para `https://arestaclimb.com/croquis/<uid>/<slug>?utm_source=placa_rocha&utm_medium=qrcode`. |
| `aresta.cc/og/<id_slug>.webp` | `GET`, `HEAD` | Proxy de miniatura OpenGraph `600x600` WebP (`Cache-Tag: croqui-<id_slug>`, consumindo `thumbnails/<id_slug>.webp?v=<sha256>` na CDN). |
| `[www.]aresta.cc/[<prefixo>/]<uid>` | `GET` | Redireciona (`301`) em 1 pulo para `https://arestaclimb.com/croquis/<uid>/<slug>` preservando CGI args/UTMs. |
| `arestaclimb.com/croquis` | `GET` | Página índice com Mapão nacional, busca rápida e diretório por estado. |
| `arestaclimb.com/croquis/busca.json` | `GET` | Índice JSON compacto para busca client-side instantânea. |
| `arestaclimb.com/croquis/sitemap.xml` | `GET` | Sitemap XML completo do catálogo público elegível com `<lastmod>`. |
| `arestaclimb.com/croquis/purgar-cache` | `POST` | Purga seletiva de `Cache-Tag` no Workers Cache autenticada via `VITRINE_CACHE_PURGE_TOKEN`. |
| `arestaclimb.com/croquis/<uid>[/<slug>]` | `GET` | Página SSR hierárquica enriquecida via `.binarypb` (`301` automático para o `<slug>` canônico). |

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
