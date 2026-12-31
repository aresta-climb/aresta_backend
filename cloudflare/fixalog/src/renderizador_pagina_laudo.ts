// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  CATALOGO_IDIOMAS_OFICIAIS_ARESTA,
  type IdiomaOficialAresta,
} from "../../../aresta_api/openapi/generated/ts/idiomas_oficiais.ts";
import {
  LinhaChavesUsuarioFixalog,
  LinhaLaudosFixalog,
  LinhaVersoesLaudoFixalog,
} from "../../../aresta_api/sql/generated/ts/fixalog_d1_sql.ts";
import {
  extrairIdiomaEDirecaoXhtml,
  obterDicionarioLaudo,
  obterMetadadosIdiomaLaudo,
} from "./i18n_laudo.ts";

/**
 * Representa o conteúdo XHTML de um material anexo embutido dentro do `.epub` principal
 * (`OEBPS/materiais/<idMaterial>/relatorio.xhtml`) para impressão unificada no navegador.
 */
export interface MaterialAnexoXhtml {
  idMaterial: string;
  xhtml: string;
  prefixoInternoOebps?: string;
}

export type TipoErroPaginaLaudo =
  | "parametro_invalido"
  | "laudo_nao_encontrado"
  | "versao_nao_encontrada"
  | "laudo_bloqueado";

export const SCRIPT_LAUDO_PUBLICO =
  '(function(){var b=document.getElementById("btn-exportar-pdf");if(b){b.addEventListener("click",function(){window.print();});}if(window.location.search.indexOf("print=1")!==-1){window.addEventListener("load",function(){window.print();});}})();';

export const SCRIPT_EM_ANALISE_LAUDO =
  'setInterval(function(){fetch(window.location.href,{cache:"no-store"}).then(function(r){if(r.status===200||r.status===451){window.location.reload();}}).catch(function(){});},2500);';

export const CABECALHO_CSP_LAUDO_PUBLICO =
  "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; img-src 'self' data:; media-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'sha256-quPxUdF7r7d59WAd4DpTAa6lG4qy771i5jzc2siZuTI='";

export const CABECALHO_CSP_EM_ANALISE =
  "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; style-src 'self' 'unsafe-inline'; script-src 'sha256-5sse67SQQvw8tflvE9cdeMpZXkIK/xA6dtSLIMPNTR8='";

export const CABECALHO_CSP_PAGINA_ERRO =
  "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; style-src 'self' 'unsafe-inline'; script-src 'none'";

const ESTILOS_SELETOR_IDIOMA = `
    .seletor-idioma-fixalog {
      position: relative;
      display: inline-block;
    }
    .seletor-idioma-fixalog summary {
      list-style: none;
      cursor: pointer;
      padding: 3px 10px;
      border-radius: 999px;
      border: 1px solid #2e7d32;
      background: rgba(46, 125, 50, 0.22);
      color: #e8f5e9;
      font-size: 12px;
      font-weight: 700;
      user-select: none;
    }
    .seletor-idioma-fixalog summary::-webkit-details-marker {
      display: none;
    }
    .seletor-idioma-fixalog nav {
      position: absolute;
      inset-inline-end: 0;
      top: calc(100% + 6px);
      min-width: 170px;
      background: #1c1f22;
      border: 1px solid #2e343b;
      border-radius: 10px;
      padding: 6px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
      z-index: 40;
    }
    .seletor-idioma-fixalog ul {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .seletor-idioma-fixalog a {
      display: block;
      padding: 6px 10px;
      border-radius: 6px;
      color: #e5e7eb;
      text-decoration: none;
      font-size: 12.5px;
      text-align: start;
    }
    .seletor-idioma-fixalog a:hover,
    .seletor-idioma-fixalog a[aria-current="true"] {
      background: #2e7d32;
      color: #ffffff;
      font-weight: 700;
    }
`;

function escaparHtml(texto: string): string {
  return texto
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function removerControleEEspacosUrl(valorBruto: string): string {
  let resultado = "";
  for (let i = 0; i < valorBruto.length; i++) {
    const codigo = valorBruto.charCodeAt(i);
    if (codigo > 0x20) {
      resultado += valorBruto[i];
    }
  }
  return resultado.trim();
}

function ehUrlSeguraParaAtributo(valorBruto: string): boolean {
  const limpo = removerControleEEspacosUrl(valorBruto);
  if (!limpo) return false;
  const lower = limpo.toLowerCase();
  if (
    lower.startsWith("/") ||
    lower.startsWith("#") ||
    lower.startsWith("https://") ||
    lower.startsWith("http://") ||
    lower.startsWith("mailto:")
  ) {
    return !lower.startsWith("//");
  }
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=]+$/i.test(limpo)) {
    return true;
  }
  const idxDoisPontos = lower.indexOf(":");
  const idxBarra = lower.indexOf("/");
  return idxDoisPontos === -1 || (idxBarra !== -1 && idxBarra < idxDoisPontos);
}

/**
 * Sanitiza fragmentos XHTML extraídos de pacotes `.epub` de terceiros antes da renderização
 * em `fixalog.app/v/:id`, bloqueando Stored XSS (tags executáveis, manipuladores `on*`,
 * comentários condicionais e esquemas perigosos como `javascript:` / `vbscript:` / `data:text/html`).
 */
export function sanitizarHtmlLaudo(html: string): string {
  let limpo = html;

  limpo = limpo.replace(/<!--[\s\S]*?-->/g, "");

  const regexTagsComCorpo =
    /<\s*(script|style|iframe|object|embed|svg|math|template|noscript|form|textarea|select|button|option|applet|frameset|frame)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi;
  let anterior = "";
  while (limpo !== anterior) {
    anterior = limpo;
    limpo = limpo.replace(regexTagsComCorpo, "");
  }

  limpo = limpo.replace(
    /<\s*\/?\s*(script|style|iframe|object|embed|svg|math|template|noscript|form|input|textarea|select|button|option|link|meta|base|applet|frameset|frame)\b[^>]*>/gi,
    "",
  );

  limpo = limpo.replace(
    /\s+(?:on[a-z0-9_-]+|srcdoc|formaction|action|xlink:href)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
    "",
  );

  limpo = limpo.replace(
    /\b(href|src|poster)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    (_m, attr: string, v1?: string, v2?: string, v3?: string) => {
      const valor = v1 ?? v2 ?? v3 ?? "";
      if (!ehUrlSeguraParaAtributo(valor)) {
        return "";
      }
      return `${attr}="${escaparHtml(valor)}"`;
    },
  );

  return limpo;
}

/**
 * Sanitiza CSS extraído de `OEBPS/estilo.css` para impedir escape de `</style>`,
 * importações externas (`@import`), `expression(...)` e URLs executáveis/externas.
 */
export function sanitizarCssLaudo(css: string): string {
  return css
    .replace(/<\/?\s*style\b[^>]*>/gi, "")
    .replace(/<\s*script\b[\s\S]*?<\s*\/\s*script\s*>/gi, "")
    .replace(/@(?:import|charset)\b[^;\n]*;?/gi, "")
    .replace(/expression\s*\([^)]*\)/gi, "none")
    .replace(/(?:-moz-binding|behavior)\s*:[^;\n}]*;?/gi, "")
    .replace(
      /url\s*\(\s*(['"]?)\s*(?:javascript:|vbscript:|data:|https?:|\/\/)[^)]*\)/gi,
      "none",
    );
}

/**
 * Serializa JSON-LD escapando `<`, `>`, `&` e separadores de linha Unicode para impedir
 * breakout do elemento `<script type="application/ld+json">`.
 */
export function serializarJsonLdSeguro(dados: unknown): string {
  return JSON.stringify(dados)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function obterNomeProtocoloAmigavel(
  idProtocolo: string,
  categoria: string,
  idioma: IdiomaOficialAresta,
): string {
  const dic = obterDicionarioLaudo(idioma);
  if (
    idProtocolo === "material_registration" ||
    categoria.toUpperCase() === "MATERIAL"
  ) {
    return dic.protocoloMaterial;
  }
  return dic.protocoloManutencao;
}

function extrairResumoMidiasDoIndice(indicesZipJson: string): {
  totalFotos: number;
  totalVideos: number;
  primeiraFotoCaminho: string | null;
} {
  let indice: Record<string, unknown> = {};
  try {
    indice = JSON.parse(indicesZipJson) as Record<string, unknown>;
  } catch {
    indice = {};
  }

  let totalFotos = 0;
  let totalVideos = 0;
  let primeiraFotoCaminho: string | null = null;
  let primeiroPosterCaminho: string | null = null;

  for (const chave of Object.keys(indice)) {
    const lower = chave.toLowerCase();
    if (!/midias?\//.test(lower)) {
      continue;
    }
    if (/_kf_\d+s\.jpe?g$/.test(lower)) {
      continue;
    }
    if (lower.endsWith("_poster.jpg")) {
      if (!primeiroPosterCaminho) {
        primeiroPosterCaminho = chave;
      }
      continue;
    }
    if (
      lower.endsWith(".webp") ||
      lower.endsWith(".jpg") ||
      lower.endsWith(".jpeg") ||
      lower.endsWith(".png")
    ) {
      totalFotos++;
      if (!primeiraFotoCaminho) {
        primeiraFotoCaminho = chave;
      }
    } else if (lower.endsWith(".mp4") || lower.endsWith(".webm")) {
      totalVideos++;
    }
  }

  return {
    totalFotos,
    totalVideos,
    primeiraFotoCaminho: primeiraFotoCaminho ?? primeiroPosterCaminho,
  };
}

function renderizarSeletorIdiomaLaudo(params: {
  idiomaAtivo: IdiomaOficialAresta;
  caminhoBase: string;
  versaoQueryExplicita?: number | null;
}): string {
  const dic = obterDicionarioLaudo(params.idiomaAtivo);
  const metaAtivo = obterMetadadosIdiomaLaudo(params.idiomaAtivo);
  const rotuloAtivo = `${metaAtivo.codigo_base.toUpperCase()} · ${metaAtivo.nome_autonimo}`;

  const itens = CATALOGO_IDIOMAS_OFICIAIS_ARESTA.map((item) => {
    const query = params.versaoQueryExplicita
      ? `?v=${params.versaoQueryExplicita}&lang=${item.codigo_base}`
      : `?lang=${item.codigo_base}`;
    const href = `${params.caminhoBase}${query}`;
    const atualAttr = item.codigo_base === params.idiomaAtivo ? ' aria-current="true"' : "";
    const rotulo = `${item.codigo_base.toUpperCase()} · ${item.nome_autonimo}`;
    const dirItem = item.eh_rtl ? "rtl" : "ltr";
    return `<li><a href="${escaparHtml(href)}" hreflang="${item.codigo_bcp47}" lang="${item.codigo_bcp47}" dir="${dirItem}"${atualAttr}>${escaparHtml(rotulo)}</a></li>`;
  }).join("");

  return `<details class="seletor-idioma-fixalog">
        <summary aria-label="${escaparHtml(`${dic.rotuloSeletorIdioma}: ${rotuloAtivo}`)}">${escaparHtml(rotuloAtivo)}</summary>
        <nav aria-label="${escaparHtml(dic.rotuloListaIdiomas)}">
          <ul>${itens}</ul>
        </nav>
      </details>`;
}

/**
 * Reescreve os caminhos internos de mídia (`midia/...` ou `midias/...`) e links de materiais (`materiais/<uuid>/relatorio.xhtml`)
 * do `OEBPS/relatorio.xhtml` para apontarem para as rotas Byte-Range e páginas públicas do Worker.
 */
export function reescreverCaminhosMidiaXhtml(params: {
  xhtml: string;
  idSessao: string;
  versao: number;
  prefixoInternoOebps?: string;
}): string {
  const { xhtml, idSessao, versao, prefixoInternoOebps = "OEBPS" } = params;
  const idSeguro = encodeURIComponent(idSessao);

  let transformado = xhtml.replace(
    /\b(src|poster|href)="(midias?)\/([^"]+)"/g,
    (_m, attr, pastaMidia, arquivo) =>
      `${attr}="/v/${idSeguro}/midias/${prefixoInternoOebps}/${pastaMidia}/${arquivo}?v=${versao}"`,
  );

  transformado = transformado.replace(
    /\bhref="materiais\/([^/"]+)\/(?:OEBPS\/)?relatorio\.xhtml"/g,
    (_m, uuidMat) => `href="/v/${encodeURIComponent(uuidMat)}"`,
  );

  return transformado;
}

/**
 * Renderiza a página pública HTML5 de visualização do laudo (`GET /v/:id`) nos 9 idiomas oficiais:
 * - Sanitização estrita de XHTML, CSS e JSON-LD contra Stored XSS
 * - Meta tags OpenGraph (`og:title`, `og:description`, `og:image`, `og:url`, `og:locale`)
 * - Seletor de idioma zero-JS `SIGLA · Autônimo` preservando os hashes SHA-256 de CSP
 * - Isolamento bidirecional (`lang`/`dir`) do miolo XHTML assinado e anexos sem alterar o conteúdo pericial
 */
export function renderizarPaginaPublicaLaudo(params: {
  laudo: LinhaLaudosFixalog;
  versaoExibida: LinhaVersoesLaudoFixalog;
  todasVersoes: LinhaVersoesLaudoFixalog[];
  chaveInfo: LinhaChavesUsuarioFixalog | null;
  totalLaudosAssinadosPelaChave: number;
  xhtmlOriginal: string;
  cssOriginal: string;
  materiaisAnexosXhtml?: MaterialAnexoXhtml[];
  idiomaCasca?: IdiomaOficialAresta;
  idiomaExplicitoQuery?: IdiomaOficialAresta | null;
  versaoQueryExplicita?: number | null;
  contentOpfXml?: string | null;
}): string {
  const {
    laudo,
    versaoExibida,
    todasVersoes,
    chaveInfo,
    totalLaudosAssinadosPelaChave,
    xhtmlOriginal,
    cssOriginal,
    materiaisAnexosXhtml = [],
    idiomaCasca = "pt",
    idiomaExplicitoQuery = null,
    versaoQueryExplicita = null,
    contentOpfXml = null,
  } = params;

  const metaCasca = obterMetadadosIdiomaLaudo(idiomaCasca);
  const dic = obterDicionarioLaudo(idiomaCasca);
  const dirCasca = metaCasca.eh_rtl ? "rtl" : "ltr";
  const mioloMeta = extrairIdiomaEDirecaoXhtml(xhtmlOriginal, contentOpfXml);

  const xhtmlReescrito = reescreverCaminhosMidiaXhtml({
    xhtml: xhtmlOriginal,
    idSessao: laudo.id_sessao,
    versao: versaoExibida.versao,
  });

  const matchBody = xhtmlReescrito.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  const corpoRelatorio = sanitizarHtmlLaudo(
    matchBody ? matchBody[1] : xhtmlReescrito,
  );
  const cssSeguro = sanitizarCssLaudo(cssOriginal);

  const provedorOidc = (chaveInfo?.provedor_oidc ?? "google").toUpperCase();
  const fpCurto = versaoExibida.fingerprint_chave.slice(0, 16);
  const dataChave = chaveInfo?.criado_em ?? versaoExibida.criado_em;
  const clubeTexto = versaoExibida.clube_mantenedor
    ? ` (${escaparHtml(versaoExibida.clube_mantenedor)})`
    : "";

  const nomeProtocolo = obterNomeProtocoloAmigavel(
    laudo.id_protocolo,
    laudo.categoria,
    idiomaCasca,
  );
  const resumoMidias = extrairResumoMidiasDoIndice(
    versaoExibida.indices_zip_json,
  );
  const idSessaoUrl = encodeURIComponent(laudo.id_sessao);
  const urlCanonica = `https://fixalog.app/v/${idSessaoUrl}`;
  const ogTitle = `${escaparHtml(laudo.titulo)} — ${escaparHtml(nomeProtocolo)} (Fixalog v${versaoExibida.versao})`;
  const ogDescription = `${escaparHtml(dic.rotuloAutor)}: ${escaparHtml(versaoExibida.nome_mantenedor)}${clubeTexto} • ${escaparHtml(dic.formatarResumoMidias(resumoMidias.totalFotos, resumoMidias.totalVideos))} • ${escaparHtml(dic.descricaoOgAssinado(versaoExibida.versao))}`;
  const caminhoPrimeiraFotoSeguro = resumoMidias.primeiraFotoCaminho
    ? resumoMidias.primeiraFotoCaminho
        .split("/")
        .map((segmento) => encodeURIComponent(segmento))
        .join("/")
    : null;
  const metaOgImage = caminhoPrimeiraFotoSeguro
    ? `\n  <meta property="og:image" content="${escaparHtml(`https://fixalog.app/v/${idSessaoUrl}/midias/${caminhoPrimeiraFotoSeguro}?v=${versaoExibida.versao}`)}" />`
    : "";

  const linksVersoes = todasVersoes
    .map((v) => {
      const ativa = v.versao === versaoExibida.versao;
      const classe = ativa ? "pilula-versao ativa" : "pilula-versao";
      const sufixoLang = idiomaExplicitoQuery
        ? `&amp;lang=${idiomaExplicitoQuery}`
        : "";
      return `<a class="${classe}" href="/v/${idSessaoUrl}?v=${v.versao}${sufixoLang}">v${v.versao}</a>`;
    })
    .join(" ");

  const seletorIdiomaHtml = renderizarSeletorIdiomaLaudo({
    idiomaAtivo: idiomaCasca,
    caminhoBase: `/v/${idSessaoUrl}`,
    versaoQueryExplicita,
  });

  const secaoMateriaisAnexos =
    materiaisAnexosXhtml.length > 0
      ? `<section class="anexo-materiais-impressao">
    ${materiaisAnexosXhtml
      .map((mat) => {
        const metaMat = extrairIdiomaEDirecaoXhtml(mat.xhtml);
        const langMat = metaMat.possuiLangNoXhtml
          ? metaMat.mioloLang
          : mioloMeta.mioloLang;
        const dirMat = metaMat.possuiLangNoXhtml
          ? metaMat.mioloDir
          : mioloMeta.mioloDir;
        const reescritoMat = reescreverCaminhosMidiaXhtml({
          xhtml: mat.xhtml,
          idSessao: laudo.id_sessao,
          versao: versaoExibida.versao,
          prefixoInternoOebps:
            mat.prefixoInternoOebps ??
            `OEBPS/materiais/${encodeURIComponent(mat.idMaterial)}`,
        });
        const matchBodyMat = reescritoMat.match(
          /<body[^>]*>([\s\S]*?)<\/body>/i,
        );
        const corpoMat = sanitizarHtmlLaudo(
          matchBodyMat ? matchBodyMat[1] : reescritoMat,
        );
        return `<article class="ficha-material-anexo" data-material-id="${escaparHtml(mat.idMaterial)}" lang="${escaparHtml(langMat)}" dir="${dirMat}">${corpoMat}</article>`;
      })
      .join("\n    ")}
  </section>`
      : "";

  const jsonLd = serializarJsonLdSeguro({
    "@context": "https://schema.org",
    "@type": "TechArticle",
    headline: laudo.titulo,
    datePublished: laudo.criado_em,
    dateModified: versaoExibida.criado_em,
    version: String(versaoExibida.versao),
    author: {
      "@type": "Person",
      name: versaoExibida.nome_mantenedor,
    },
    mainEntityOfPage: urlCanonica,
  });

  const dataChaveHtml = `<span dir="ltr">${escaparHtml(dataChave)}</span>`;

  return `<!DOCTYPE html>
<html lang="${metaCasca.codigo_bcp47}" dir="${dirCasca}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="index, follow" />
  <meta name="description" content="${ogDescription}" />
  <link rel="canonical" href="${urlCanonica}" />
  <title>${escaparHtml(laudo.titulo)} — Fixalog v${versaoExibida.versao}</title>
  <meta property="og:type" content="article" />
  <meta property="og:locale" content="${metaCasca.og_locale}" />
  <meta property="og:title" content="${ogTitle}" />
  <meta property="og:description" content="${ogDescription}" />
  <meta property="og:url" content="${urlCanonica}" />
  <meta name="twitter:card" content="summary_large_image" />${metaOgImage}
  <script type="application/ld+json">${jsonLd}</script>
  <style>
    ${cssSeguro}
    .barra-verificacao-fixalog {
      background: #121814;
      color: #e8f5e9;
      border-bottom: 2px solid #2e7d32;
      padding: 14px 20px;
      font-family: system-ui, -apple-system, sans-serif;
      font-size: 13px;
    }
    .barra-verificacao-fixalog .linha-topo {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
    }
    .barra-verificacao-fixalog .controles-topo {
      display: inline-flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
    }
    .selo-integro {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      background: #1b5e20;
      color: #a5d6a7;
      padding: 4px 10px;
      border-radius: 999px;
      font-weight: 700;
    }
    .seletor-versoes {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .pilula-versao {
      color: #a5d6a7;
      text-decoration: none;
      padding: 2px 8px;
      border: 1px solid #2e7d32;
      border-radius: 4px;
    }
    .pilula-versao.ativa {
      background: #2e7d32;
      color: #ffffff;
      font-weight: 700;
    }
    .acoes-laudo {
      margin-top: 8px;
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      align-items: center;
    }
    .acoes-laudo a {
      color: #ffb74d;
      font-weight: 600;
      text-decoration: none;
    }
    .acoes-laudo .acao-secundaria-pdf {
      color: #90a4ae;
      font-weight: 400;
      font-size: 12px;
      cursor: pointer;
      background: transparent;
      border: 1px solid #37474f;
      border-radius: 4px;
      padding: 2px 8px;
    }
    .anexo-materiais-impressao {
      margin-top: 32px;
      border-top: 2px dashed #ccc;
      padding-top: 24px;
    }
    ${ESTILOS_SELETOR_IDIOMA}
    @media print {
      .barra-verificacao-fixalog {
        display: none !important;
      }
      .anexo-materiais-impressao,
      .ficha-material-anexo {
        page-break-before: always;
        break-before: page;
      }
    }
  </style>
</head>
<body>
  <header id="barra-verificacao-criptografica" class="barra-verificacao-fixalog">
    <div class="linha-topo">
      <div>
        <span class="selo-integro">${escaparHtml(dic.seloIntegro)}</span>
        <span> • ${escaparHtml(dic.atestadoOidc(provedorOidc))}</span>
        <span> • ${escaparHtml(dic.rotuloAutor)}: <strong>${escaparHtml(versaoExibida.nome_mantenedor)}</strong>${clubeTexto}</span>
      </div>
      <div class="controles-topo">
        <div id="seletor-versoes-laudo" class="seletor-versoes">
          <span>${escaparHtml(dic.rotuloVersoes)}</span>
          ${linksVersoes}
        </div>
        ${seletorIdiomaHtml}
      </div>
    </div>
    <div class="acoes-laudo">
      <span>${escaparHtml(dic.rotuloChaveEcdsa)} <code dir="ltr">${escaparHtml(fpCurto)}…</code> (${dic.desdeData(dataChaveHtml)}) • <strong>${escaparHtml(dic.formatarContagemLaudos(totalLaudosAssinadosPelaChave))}</strong></span>
      <a href="/v/${idSessaoUrl}/epub?v=${versaoExibida.versao}">${escaparHtml(dic.baixarEpub)}</a>
      <button type="button" id="btn-exportar-pdf" class="acao-secundaria-pdf">${escaparHtml(dic.exportarPdf)}</button>
    </div>
  </header>
  <div class="conteudo-laudo-epub" lang="${escaparHtml(mioloMeta.mioloLang)}" dir="${mioloMeta.mioloDir}">${corpoRelatorio}</div>
  ${secaoMateriaisAnexos}
  <script>${SCRIPT_LAUDO_PUBLICO}</script>
</body>
</html>`;
}

/**
 * Renderiza a página de espera (`202 Accepted`) nos 9 idiomas exibida enquanto a versão do
 * laudo está em análise assíncrona de segurança (`status_moderacao === 'em_analise'`).
 */
export function renderizarPaginaEmAnaliseLaudo(params: {
  laudo: LinhaLaudosFixalog;
  versaoExibida: LinhaVersoesLaudoFixalog;
  idiomaCasca?: IdiomaOficialAresta;
  versaoQueryExplicita?: number | null;
}): string {
  const {
    laudo,
    versaoExibida,
    idiomaCasca = "pt",
    versaoQueryExplicita = null,
  } = params;
  const metaCasca = obterMetadadosIdiomaLaudo(idiomaCasca);
  const dic = obterDicionarioLaudo(idiomaCasca);
  const dirCasca = metaCasca.eh_rtl ? "rtl" : "ltr";
  const clubeTexto = versaoExibida.clube_mantenedor
    ? ` (${escaparHtml(versaoExibida.clube_mantenedor)})`
    : "";
  const idSessaoUrl = encodeURIComponent(laudo.id_sessao);
  const seletorIdiomaHtml = renderizarSeletorIdiomaLaudo({
    idiomaAtivo: idiomaCasca,
    caminhoBase: `/v/${idSessaoUrl}`,
    versaoQueryExplicita,
  });

  return `<!DOCTYPE html>
<html lang="${metaCasca.codigo_bcp47}" dir="${dirCasca}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="noindex, nofollow" />
  <meta http-equiv="refresh" content="3" />
  <title>${escaparHtml(dic.emAnaliseTituloAba(laudo.titulo, versaoExibida.versao))}</title>
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #121416;
      color: #f3f0e8;
      font-family: system-ui, -apple-system, sans-serif;
      padding: 20px;
    }
    .cartao-analise {
      max-width: 520px;
      width: 100%;
      background: #1c1f22;
      border: 1px solid #2e343b;
      border-top: 3px solid #ffb74d;
      border-radius: 16px;
      padding: 32px 26px;
      text-align: center;
      box-shadow: 0 20px 60px rgba(0, 0, 0, 0.45);
    }
    .topo-seletor {
      display: flex;
      justify-content: flex-end;
      margin-bottom: 12px;
    }
    .spinner {
      width: 42px;
      height: 42px;
      margin: 0 auto 18px;
      border: 4px solid rgba(255, 183, 77, 0.2);
      border-top-color: #ffb74d;
      border-radius: 50%;
      animation: girar 0.9s linear infinite;
    }
    @keyframes girar {
      to { transform: rotate(360deg); }
    }
    .selo {
      display: inline-block;
      background: rgba(255, 183, 77, 0.14);
      color: #ffb74d;
      font-size: 12px;
      font-weight: 700;
      padding: 4px 12px;
      border-radius: 999px;
      margin-bottom: 12px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
    }
    html[dir="rtl"] .selo {
      letter-spacing: 0;
      text-transform: none;
    }
    h1 {
      font-size: 21px;
      margin: 0 0 10px;
      color: #ffffff;
    }
    p {
      font-size: 14.5px;
      line-height: 1.55;
      color: #b0b8c1;
      margin: 0 0 14px;
    }
    .meta-autor {
      font-size: 13px;
      color: #8c96a2;
      border-top: 1px solid #2e343b;
      padding-top: 14px;
      margin-top: 16px;
    }
    ${ESTILOS_SELETOR_IDIOMA}
  </style>
</head>
<body>
  <main class="cartao-analise">
    <div class="topo-seletor">${seletorIdiomaHtml}</div>
    <div class="spinner" aria-hidden="true"></div>
    <span class="selo">${escaparHtml(dic.emAnaliseSelo(versaoExibida.versao))}</span>
    <h1>${escaparHtml(dic.emAnaliseTitulo)}</h1>
    <p>${dic.emAnaliseParagrafo1(escaparHtml(laudo.titulo))}</p>
    <p>${escaparHtml(dic.emAnaliseParagrafo2)}</p>
    <div class="meta-autor">
      ${escaparHtml(dic.emAnaliseAutorVerificado)}: <strong>${escaparHtml(versaoExibida.nome_mantenedor)}</strong>${clubeTexto}
    </div>
  </main>
  <script>${SCRIPT_EM_ANALISE_LAUDO}</script>
</body>
</html>`;
}

/**
 * Renderiza páginas HTML de erro (`400`, `404` e `451`) nos 9 idiomas oficiais,
 * sem JavaScript inline (`script-src 'none'`) e com `noindex, nofollow`.
 */
export function renderizarPaginaErroLaudo(params: {
  tipoErro: TipoErroPaginaLaudo;
  idiomaCasca?: IdiomaOficialAresta;
  caminhoBaseSeletor?: string;
}): string {
  const {
    tipoErro,
    idiomaCasca = "pt",
    caminhoBaseSeletor = "",
  } = params;
  const metaCasca = obterMetadadosIdiomaLaudo(idiomaCasca);
  const dic = obterDicionarioLaudo(idiomaCasca);
  const dirCasca = metaCasca.eh_rtl ? "rtl" : "ltr";

  let status = 404;
  let titulo = dic.erro404LaudoTitulo;
  let descricao = dic.erro404LaudoDescricao;
  if (tipoErro === "parametro_invalido") {
    status = 400;
    titulo = dic.erro400Titulo;
    descricao = dic.erro400Descricao;
  } else if (tipoErro === "versao_nao_encontrada") {
    status = 404;
    titulo = dic.erro404VersaoTitulo;
    descricao = dic.erro404VersaoDescricao;
  } else if (tipoErro === "laudo_bloqueado") {
    status = 451;
    titulo = dic.erro451Titulo;
    descricao = dic.erro451Descricao;
  }

  const seletorIdiomaHtml = renderizarSeletorIdiomaLaudo({
    idiomaAtivo: idiomaCasca,
    caminhoBase: caminhoBaseSeletor,
  });

  return `<!DOCTYPE html>
<html lang="${metaCasca.codigo_bcp47}" dir="${dirCasca}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="noindex, nofollow" />
  <title>${escaparHtml(titulo)} — Fixalog</title>
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #121416;
      color: #f3f0e8;
      font-family: system-ui, -apple-system, sans-serif;
      padding: 20px;
    }
    .cartao-erro {
      max-width: 520px;
      width: 100%;
      background: #1c1f22;
      border: 1px solid #2e343b;
      border-top: 3px solid #cf563d;
      border-radius: 16px;
      padding: 32px 26px;
      text-align: center;
      box-shadow: 0 20px 60px rgba(0, 0, 0, 0.45);
    }
    .topo-seletor {
      display: flex;
      justify-content: flex-end;
      margin-bottom: 12px;
    }
    .selo {
      display: inline-block;
      background: rgba(207, 86, 61, 0.16);
      color: #ffab91;
      font-size: 12px;
      font-weight: 700;
      padding: 4px 12px;
      border-radius: 999px;
      margin-bottom: 12px;
    }
    h1 {
      font-size: 21px;
      margin: 0 0 10px;
      color: #ffffff;
    }
    p {
      font-size: 14.5px;
      line-height: 1.55;
      color: #b0b8c1;
      margin: 0;
    }
    ${ESTILOS_SELETOR_IDIOMA}
  </style>
</head>
<body>
  <main class="cartao-erro">
    <div class="topo-seletor">${seletorIdiomaHtml}</div>
    <span class="selo" dir="ltr">${escaparHtml(dic.rotuloCodigoErro(status))}</span>
    <h1>${escaparHtml(titulo)}</h1>
    <p>${escaparHtml(descricao)}</p>
  </main>
</body>
</html>`;
}
