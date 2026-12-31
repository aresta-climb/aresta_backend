# Proposta: Portal de Verificação de Laudos `fixalog.app/v/:id` em 9 Idiomas (`PMA-0055`)

## Governança PMA
- **PMA Aprovada**: `PMA-0055` (`aresta_api/pmas/PMA-0055-internacionalizacao-web-emails-lojas-ecossistema.md` e `aresta_api/pmas/anexos/PMA-0055-anexo-tecnico.md`, §3.2 — Fatia **PR 3b**).
- **Dependência de contrato**: `aresta-climb/aresta_api#66` (`CATALOGO_IDIOMAS_OFICIAIS_ARESTA` e `IDIOMAS_OFICIAIS_ARESTA` em `aresta_api/openapi/generated/ts/idiomas_oficiais.ts`).

## Por quê
Atualmente o portal público de verificação de laudos técnicos em `https://fixalog.app/v/:id` (`cloudflare/fixalog`) renderiza toda a casca HTML — barra de verificação XML-DSig/OIDC, seletor de versões, ações de download/impressão, tela `202 Accepted` de moderação em análise e páginas de erro `400`/`404`/`451` — exclusivamente em português (`pt-BR`). Como os QR Codes gravados fisicamente nas ancoragens e laudos não podem mudar de URL, o Worker precisa negociar e renderizar a casca nos **9 idiomas oficiais** (`pt`, `en`, `es`, `fr`, `de`, `it`, `nl`, `ja`, `ar`), preservando intacta a integridade criptográfica XML-DSig do miolo XHTML assinado e sem relaxar a CSP.

## O que muda
1. **Novo módulo `cloudflare/fixalog/src/i18n_laudo.ts` (+ `cloudflare/fixalog/test/i18n_laudo.test.ts`)**:
   - Dicionário completo nos 9 idiomas oficiais com paridade 1:1 contra `CATALOGO_IDIOMAS_OFICIAIS_ARESTA` (`pt`, `en`, `es`, `fr`, `de`, `it`, `nl`, `ja`, `ar`).
   - Negociação de idioma conforme `PMA-0055` §3.2:
     1. Query string explícita `?lang=<codigo>` (tag base normalizada validada contra `IDIOMAS_OFICIAIS_ARESTA`);
     2. Cabeçalho HTTP `Accept-Language` (ordenação por `q`-value conforme RFC 9110, ignorando `q=0` e preservando precedência em empates);
     3. Idioma nativo extraído prioritariamente do XHTML assinado (`<html lang/xml:lang>` em `OEBPS/relatorio.xhtml`) e, apenas como fallback quando ausente, de `<dc:language>` em `OEBPS/content.opf`/`content.opf`;
     4. Fallback obrigatório: `"pt"` (`pt-BR`).
   - Extração segura e isolada de `lang` (validado contra regex BCP 47 estrito, fallback `"pt-BR"`) e `dir` (priorizando `dir="ltr"|"rtl"` explícito no `<html>` antes da heurística de idioma RTL) do miolo XHTML assinado e de cada material anexo.
2. **Atualização de `cloudflare/fixalog/src/renderizador_pagina_laudo.ts` (+ `test/renderizador_pagina_laudo.test.ts`)**:
   - Localização integral nos 9 idiomas de `renderizarPaginaPublicaLaudo`, `renderizarPaginaEmAnaliseLaudo` e nova `renderizarPaginaErroLaudo` (`400`, `404` laudo/versão, `451` bloqueado/suspenso — todas com `noindex, nofollow` e `script-src 'none'`).
   - Seletor discreto de idioma no cabeçalho no formato `SIGLA · Autônimo` (sem bandeiras, com `lang` e `dir` por opção) usando exclusivamente `<details>`/`<summary>` + links `<a>` (`?lang=<base>`, preservando `?v=<versao>` quando aplicável; na página `400` usa `?lang=<base>` relativo sem refletir `idSessao` inválido), **sem adicionar JavaScript inline** — mantendo inalterados os hashes SHA-256 de `CABECALHO_CSP_LAUDO_PUBLICO` e `CABECALHO_CSP_EM_ANALISE`.
   - Preservação de `&lang=<base>` nos links do seletor de versões (`#seletor-versoes-laudo`) quando `?lang=` explícito válido estiver presente.
   - Isolamento do miolo assinado em `<div class="conteudo-laudo-epub" lang="<miolo.lang>" dir="<miolo.dir>">` e de cada anexo em `<article class="ficha-material-anexo" ... lang="..." dir="...">`, sem jamais reescrever o conteúdo pericial assinado por XML-DSig.
   - Suporte RTL completo para Árabe (`dir="rtl"`, `letter-spacing: 0` em selos/textos árabes, `dir="ltr"` em hashes, versões e timestamps ISO) e `<meta property="og:locale" content="<og_locale>">`.
3. **Atualização de `cloudflare/fixalog/src/index.ts` (+ `test/index.test.ts`), `scripts/workerd/integracao_workers_workerd_test.mjs`, `.github/workflows/pr-code-validator.yml` e `README.md`**:
   - Validação estrita de `decodeURIComponent` (`try/catch` → `400`) e `?v=` como inteiro positivo canônico (`/^[1-9]\d*$/` → `400`, prevenindo `D1_TYPE_ERROR` e chaves não canônicas).
   - Verificação de estado/metadados leves no D1 antes do `cacheBorda.match` (garantindo `404`/`202`/`451` imediatos em todos os PoPs) e chave de cache auto-invalidável segregada por `(versao, versao_atual, hash_epub, totalLaudos, modo q|al|auto, idioma)`, eliminando risco de colisão de cabeçalhos/mutação de `Headers` imutáveis no `workerd` e mantendo `invalidarCacheBordaLaudo` bem abaixo do limite de 50 subrequests da Cloudflare.
   - Leitura preguiçosa de `OEBPS/content.opf`/`content.opf` do R2 apenas quando `OEBPS/relatorio.xhtml` não declarar `lang`/`xml:lang`.
   - Cabeçalho `Vary: Accept-Language` em todas as respostas HTML sem `?lang=` explícito, `Cache-Control: no-store` nas páginas de erro `400`/`404`/`451`, e preservação de `?lang=` no redirect `/v/:id/pdf`.
   - Ampliação do teste real em `workerd`/Miniflare 5 (`scripts/workerd/integracao_workers_workerd_test.mjs`), `--critico i18n_laudo.ts:100` em `.github/workflows/pr-code-validator.yml` e documentação do Worker `cloudflare/fixalog` no `README.md`.

## Capacidades
### Novas Capacidades
- `fixalog-web-9-idiomas`: Localização da casca HTML do portal `fixalog.app/v/:id` nos 9 idiomas oficiais com negociação `?lang=` → `Accept-Language` → idioma do XHTML assinado / `content.opf` → `pt-BR`, seletor zero-JS `SIGLA · Autônimo`, isolamento bidirecional do miolo assinado XML-DSig, cache auto-invalidável segregado por modo/idioma e `Vary: Accept-Language`.

## Fora de Escopo
- Reassinatura ou alteração de conteúdo pericial dentro de pacotes `.epub` já assinados.
- Tradução das rotas JSON administrativas/API (`/api/v1/*`) ou alteração da URL canônica dos QR Codes (`/v/:id`).
