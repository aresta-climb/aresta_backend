# Design Técnico: Portal `fixalog.app/v/:id` em 9 Idiomas (`PMA-0055` — PR 3b)

## Arquitetura Modular
Seguindo o `AGENTS.md` de `aresta_backend` e a regra de exportação estrita do `workerd`/Miniflare 5 em `src/index.ts` (apenas `export default` e funções — zero constantes primitivas exportadas no entrypoint):

```mermaid
flowchart TD
    Req["GET /v/:id (?lang=, ?v=, Accept-Language)"] --> Val["Valida decodeURIComponent + idSessao + ?v= (/^[1-9]\\d*$/) -> 400 HTML"]
    Val --> D1["Consulta metadados leves no D1 (laudo, versaoExibida, status, contagem)"]
    D1 -- "404 / 202 / 451" --> Err["Renderiza 202 Em Análise ou 404/451 HTML localizado (no-store, noindex)"]
    D1 -- "ativo" --> Neg["i18n_laudo.ts: modo q (?lang=) | al (Accept-Language) | auto"]
    Neg --> CacheKey["Chave auto-invalidável: v + versao_atual + hash + totalLaudos + modo + lang"]
    CacheKey --> Hit{"Hit em cacheBorda?"}
    Hit -- "Sim" --> RetCache["Retorna resposta imutável já com cabeçalhos exatos"]
    Hit -- "Não" --> R2["Lê relatorio.xhtml (+ content.opf só se XHTML sem lang) + CSS + anexos"]
    R2 --> EpubLang["Extrai lang/dir do XHTML assinado (fallback content.opf, fallback miolo pt-BR/ltr)"]
    EpubLang --> Render["renderizador_pagina_laudo.ts (casca + seletor zero-JS + miolo isolado)"]
    Render --> PutCache["Armazena em cacheBorda + CSP SHA-256 + Vary (se modo != q)"]
```

## Decisões Técnicas Principais

1. **Módulo `cloudflare/fixalog/src/i18n_laudo.ts` (+ `test/i18n_laudo.test.ts`)**:
   - Consome `CATALOGO_IDIOMAS_OFICIAIS_ARESTA` e `IDIOMAS_OFICIAIS_ARESTA` de `aresta_api/openapi/generated/ts/idiomas_oficiais.ts`.
   - `normalizarIdiomaOficial(tag)`: extrai tag base (`pt-BR` → `pt`, `ar_SA` → `ar`) e valida contra `IDIOMAS_OFICIAIS_ARESTA`, retornando `IdiomaOficialAresta | null`.
   - `negociarIdiomaAcceptLanguage(cabecalho)`: analisa lista RFC 9110, descarta `q=0` ou `q` inválido (`NaN`/`<0`/`>1`), ordena por `q` decrescente preservando ordem em empates e retorna `IdiomaOficialAresta | null`.
   - `resolverIdiomaRequisicao({ queryLang, acceptLanguage })`: retorna:
     - `{ modo: "q", idioma: <oficial>, variarPorAcceptLanguage: false }` quando `?lang=` casa idioma oficial;
     - `{ modo: "al", idioma: <oficial>, variarPorAcceptLanguage: true }` quando `Accept-Language` casa idioma oficial;
     - `{ modo: "auto", idioma: null, variarPorAcceptLanguage: true }` quando nenhum dos dois casou (dependerá do idioma do EPUB ou fallback `"pt"`).
   - `extrairIdiomaEDirecaoXhtml(xhtml, fallbackOpfXml?)`:
     - **Prioridade 1 (assinado por XML-DSig)**: lê `lang` ou `xml:lang` e `dir` explícito (`ltr`/`rtl`) diretamente da tag `<html ...>` do XHTML assinado. Valida `lang` contra `/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/`.
     - **Prioridade 2 (fallback)**: somente se o XHTML não declarar `lang`/`xml:lang`, lê `<dc:language>...</dc:language>` de `fallbackOpfXml` (também validado pela regex BCP 47).
     - `idiomaEpubBruto`: tag válida encontrada ou `null` (usada na cascata `resolverIdiomaCascaLaudo` quando `modo === "auto"`, caindo para `"pt"` se `null` ou fora dos 9 oficiais).
     - `mioloLang`: tag válida encontrada ou **`"pt-BR"`** (garantindo que EPUBs legados sem `lang` jamais herdem `lang="ar"` da casca).
     - `mioloDir`: atributo `dir="ltr"|"rtl"` explícito no `<html>` assinado; se ausente, `"rtl"` quando a tag base de `mioloLang` pertencer a `{ar, he, fa, ur}`, caso contrário `"ltr"`.
   - Dicionário `DICIONARIOS_LAUDO_FIXALOG: Record<IdiomaOficialAresta, DicionarioLaudoFixalog>` cobrindo todos os textos da casca, selos XML-DSig/OIDC, protocolos, descrição OpenGraph, tela `em_analise`, páginas `400`/`404`/`451` e rótulos do seletor.

2. **Seletor de Idioma `SIGLA · Autônimo` Zero-JS, Preservação de `&lang=` e CSP**:
   - `<details class="seletor-idioma-fixalog"><summary aria-label="${dic.rotuloSeletorIdioma}: ${sigla} · ${autonimo}">${sigla} · ${autonimo}</summary><nav aria-label="${dic.rotuloListaIdiomas}"><ul>...</ul></nav></details>`, com cada `<a>` anotado com `lang="${item.codigo_bcp47}" dir="${item.eh_rtl ? 'rtl' : 'ltr'}" hreflang="${item.codigo_bcp47}"`.
   - Em `renderizarPaginaPublicaLaudo`:
     - Recebe `idiomaExplicitoQuery?: IdiomaOficialAresta | null`. Quando presente, `linksVersoes` emite `/v/${idSessaoUrl}?v=${v.versao}&lang=${idiomaExplicitoQuery}`; quando ausente (`al`/`auto`), emite `/v/${idSessaoUrl}?v=${v.versao}` (compatibilidade 100% com testes e navegação limpa).
     - Seletor de idioma aponta para `/v/${idSessaoUrl}?lang=${item.codigo_base}` (ou `/v/${idSessaoUrl}?v=${versaoQuery}&lang=${item.codigo_base}` quando `?v=` foi solicitado).
     - Envolve `fpCurto` e `dataChave` em `dir="ltr"` na casca RTL.
   - Em `renderizarPaginaErroLaudo`:
     - Aceita `caminhoBaseSeletor` (`"/v/<id>"` em `404`/`451`, ou `""` em `400` gerando `href="?lang=<base>"` relativo sem refletir `idSessao` inválido).
     - Emite `<meta name="robots" content="noindex, nofollow" />` e `CABECALHO_CSP_PAGINA_ERRO` (`script-src 'none'`); o Worker retorna `"Cache-Control": "no-store"`.
   - `CABECALHO_CSP_LAUDO_PUBLICO` e `CABECALHO_CSP_EM_ANALISE` mantêm os mesmos hashes SHA-256 exatos; em `dir="rtl"`, `letter-spacing: 0` e `text-transform: none` em `.selo` e rótulos árabes.

3. **Validação Estrita de Rota, Cache Auto-Invalidável e Limite de 50 Subrequests (`src/index.ts`)**:
   - Decodificação segura de parâmetros de rota (`decodificarSegmentoRota`: envolve `decodeURIComponent` em `try/catch` → `null` → `400`).
   - Validação estrita de `?v=`: se presente, deve casar `/^[1-9]\d*$/` (caso contrário retorna `400` HTML localizado nas rotas `/v/:id` e `400` texto/erro em `/v/:id/midias` e `/v/:id/epub|pdf`).
   - Ordem em `GET /v/:id`:
     1. Valida `idSessao` e `?v=` (retornando `400` localizado `no-store` se inválido).
     2. Consulta D1 (`laudo`, `versaoExibida`, `reagendarModeracaoSeErroTecnico`): se ausente → `404` HTML localizado (`no-store`); se `em_analise` → `202` HTML localizado (`no-store`); se `!= ativo` → `451` HTML localizado (`no-store`).
     3. Consulta `todasVersoes` e `contagemRow` no D1, monta a chave de cache auto-invalidável:
        `https://fixalog.app/__cache/v/${id}?v=${versaoExibida.versao}&va=${laudo.versao_atual}&h=${versaoExibida.hash_epub_sha256.slice(0, 16)}&n=${totalLaudos}&m=${reqIdioma.modo}&l=${reqIdioma.idioma ?? "auto"}${versaoQueryExplicita ? "&vq=1" : ""}`
     4. Verifica `cacheBorda?.match(chaveCache)`: em hit, retorna diretamente a `Response` imutável (que já possui o `Vary` exato do respectivo `modo`, sem jamais mutar `hit.headers` no `workerd`!).
     5. Em miss: lê `OEBPS/relatorio.xhtml` do R2; somente se `relatorio.xhtml` não declarar `lang`/`xml:lang`, lê `OEBPS/content.opf` (ou `content.opf`) do R2; lê CSS e materiais anexos; renderiza HTML, grava em `cacheBorda.put(chaveCache, resposta.clone())` e retorna.
   - `invalidarCacheBordaLaudo`: purga apenas `/v/:id/epub`, `/v/:id/epub?v=1..maxVersao` (limitado ao `maxVersao` real, sem multiplicar por 10 idiomas!) e `/sitemap.xml` — ficando sempre em `<= 12` subrequests, muito abaixo do teto de 50 da Cloudflare.
   - `GET /v/:id/pdf`: propaga `&lang=<base>` no `Location` do redirect `302` quando `?lang=` válido estiver presente.

## Matriz de Integração Transversal

| Dimensão | Ponto de Integração no `aresta_backend` | Ação nesta Mudança |
|---|---|---|
| **Contratos `aresta_api`** | `aresta_api/openapi/generated/ts/idiomas_oficiais.ts` | Submódulo no commit `198c494` (`aresta_api#66`); paridade 1:1 validada por teste contra `CATALOGO_IDIOMAS_OFICIAIS_ARESTA`. |
| **Worker Entrypoint (`workerd`)** | `cloudflare/fixalog/src/index.ts` | Preserva regra de exportação do Miniflare 5 (`export default` + funções somente); nenhum `*_fake.ts` importado em `src/`. |
| **Bundle Wrangler + Workerd** | `cloudflare/fixalog/wrangler.toml`, `scripts/workerd/integracao_workers_workerd_test.mjs` | Validação real com `wrangler deploy --dry-run` e extensão do teste `fixalog` em `integracao_workers_workerd_test.mjs` cobrindo `?lang=ar`, `Accept-Language: ja`, `?lang=ja` (verificando ausência de colisão/erro de headers imutáveis), `Vary: Accept-Language`, `?v=abc` → `400`, isolamento `dir="ltr"` do miolo e CSP. |
| **CI Guardrails** | `.github/workflows/pr-code-validator.yml`, `validador_cabecalhos_spdx_test.ts`, `validador_arquitetura_testes_test.ts` | SPDX MPL-2.0 em todos os arquivos novos (incluindo `.openspec.yaml`), espelhamento 1:1 `i18n_laudo.ts` ↔ `i18n_laudo.test.ts`, `--critico i18n_laudo.ts:100` no `pr-code-validator.yml`, `deno lint` zerado e cobertura LCOV acima dos pisos. |
| **Cache API & Subrequests** | `cacheBorda` e `invalidarCacheBordaLaudo` em `src/index.ts` | Chave auto-invalidável por `(v, va, h, n, modo, lang)` após consulta leve no D1: zero colisão entre `q` e `al`, zero mutação de `Headers`, bloqueio `451` instantâneo globalmente e `invalidarCacheBordaLaudo` sob `< 15` subrequests. |
| **Segurança & XSS/CSP** | `renderizador_pagina_laudo.ts`, `index.ts` | Sanitização XHTML/CSS/JSON-LD preservada, `decodeURIComponent` protegido contra `URIError`, `?v=` estrito `/^[1-9]\d*$/`, erro `400` sem refletir `idSessao` inválido, verificação dos hashes SHA-256 de CSP nos testes. |
| **Documentação** | `README.md` | Inclusão do Worker `cloudflare/fixalog` (`fixalog.app`) na listagem de Workers e árvore de pastas do `README.md`. |
| **Caos / Fuzzing / Escala** | `i18n_laudo.test.ts`, `renderizador_pagina_laudo.test.ts`, `index.test.ts` | `Accept-Language` malformado (`q=NaN`, `q=9`), `?lang=../../xss`, `?v=01`/`?v=abc`, `%E0%A4%A` (`URIError`), `content.opf` tentando sobrescrever `relatorio.xhtml` assinado, EPUB sem `lang`, miolo RTL vs casca LTR e XSS em títulos/atributos. Sem coleções grandes em UI (`N/A`). |
