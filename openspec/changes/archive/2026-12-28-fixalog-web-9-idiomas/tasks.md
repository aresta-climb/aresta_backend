# Tarefas: Portal `fixalog.app/v/:id` em 9 Idiomas (`PMA-0055` — PR 3b)

## 1. Motor i18n e Negociação de Idioma (TDD)
- [x] 1.1 Criar `cloudflare/fixalog/src/i18n_laudo.ts` e `cloudflare/fixalog/test/i18n_laudo.test.ts` com paridade 1:1 contra `CATALOGO_IDIOMAS_OFICIAIS_ARESTA`, negociação `Accept-Language` RFC 9110 por `q`-value, resolução de modo (`q` | `al` | `auto`), extração prioritária de `lang`/`dir` do XHTML assinado com fallback em `content.opf` e fallback `pt-BR`/`ltr` para miolo legado, e dicionário completo nos 9 idiomas.

## 2. Renderizador Localizado, Seletor Zero-JS, RTL e Isolamento do Miolo (TDD)
- [x] 2.1 Atualizar `cloudflare/fixalog/src/renderizador_pagina_laudo.ts` e `cloudflare/fixalog/test/renderizador_pagina_laudo.test.ts` para localizar `renderizarPaginaPublicaLaudo`, `renderizarPaginaEmAnaliseLaudo` e adicionar `renderizarPaginaErroLaudo` (`400`/`404`/`451` com `noindex, nofollow` e `CABECALHO_CSP_PAGINA_ERRO`), seletor `SIGLA · Autônimo` zero-JS com `lang`/`dir` por opção e href relativo em `400`, preservação de `&lang=` em `linksVersoes` quando modo `q`, isolamento `lang`/`dir` do miolo assinado e anexos, `dir="ltr"` em `fpCurto`/`dataChave`, `og:locale`, RTL sem `letter-spacing` e preservação dos hashes SHA-256 de CSP.

## 3. Roteamento Seguro, Cache Auto-Invalidável e Integração Workerd (TDD)
- [x] 3.1 Atualizar `cloudflare/fixalog/src/index.ts` e `cloudflare/fixalog/test/index.test.ts` com validação segura de `decodeURIComponent` e `?v=` (`/^[1-9]\d*$/`), consulta leve no D1 antes do `cacheBorda.match`, chave auto-invalidável segregada por `(v, va, h, n, modo, lang)` sem mutar `Headers` imutáveis, leitura preguiçosa de `content.opf` no R2 somente quando `relatorio.xhtml` omitir idioma, `invalidarCacheBordaLaudo` enxuto (`< 50` subrequests), `Vary: Accept-Language` quando modo `!= q`, páginas HTML `400`/`404`/`451` (`no-store`) e preservação de `?lang=` no redirect `/v/:id/pdf`.
- [x] 3.2 Ampliar `scripts/workerd/integracao_workers_workerd_test.mjs` (`fixalog`) validando `?lang=ar`, `Accept-Language: ja`, `?lang=ja` (sem colisão nem erro de `Headers` imutáveis), `?v=abc` → `400`, `Vary: Accept-Language`, isolamento `dir="ltr"` do miolo e CSP estrita.

## 4. Guardrails, Documentação e Verificação Completa
- [x] 4.1 Adicionar `--critico i18n_laudo.ts:100` em `.github/workflows/pr-code-validator.yml`, documentar `cloudflare/fixalog` no `README.md` e executar `deno lint`, `validador_cabecalhos_spdx_test.ts`, `validador_arquitetura_testes_test.ts`, `deno test --coverage` + `validador_cobertura_lcov.ts`, `wrangler deploy --dry-run` + `integracao_workers_workerd_test.mjs` e `npx openspec validate fixalog-web-9-idiomas --strict`.
