// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  ItemBuscaVitrine,
  ResumoCroquiVitrine,
} from "../../../aresta_api/openapi/generated/ts/app_links.ts";
import {
  CATALOGO_IDIOMAS_OFICIAIS_ARESTA,
  IdiomaOficialAresta,
} from "../../../aresta_api/openapi/generated/ts/idiomas_oficiais.ts";
import { ehNomeEscaladaPlaceholder } from "./enriquecedor_entidade_binarypb.ts";
import {
  construirCaminhoLocalizadoVitrine,
  construirUrlLocalizadaVitrine,
  obterDicionarioVitrine,
  obterMetadadosIdiomaVitrine,
  renderizarTagsHreflangVitrine,
} from "./i18n_vitrine.ts";
import {
  ESTILOS_BASE_DESIGN_SYSTEM,
  ID_WEBSITE_UMAMI,
  SCRIPT_ALTERNANCIA_TEMA,
  SCRIPT_INICIALIZACAO_TEMA,
  TAGS_FAVICON_SITE,
  URL_IMAGEM_PADRAO_OG,
  URL_SCRIPT_UMAMI,
  construirUrlThumbnailOg,
  escaparHtml,
  formatarLocalizacao,
  renderizarBotoesLojas,
  renderizarCabecalhoSite,
  renderizarEstilosFonteArabeSameOrigin,
  renderizarRodapeSite,
  serializarJsonSeguroParaScript,
} from "./renderizador_pagina_link.ts";
import {
  DOMINIO_VITRINE_CANONICO,
  construirCaminhoVitrineEntidade,
  construirSlugCanonicoEntidade,
  resolverUrlGoogleMapsCroqui,
} from "./slug_vitrine.ts";

export interface ItemEntradaSitemap extends ItemBuscaVitrine {
  croqui_uid?: string;
}

/** Limite seguro de URLs por sub-sitemap (mantendo < 10 MB e bem abaixo de 50.000 URLs / 50 MB do Google). */
export const MAX_URLS_POR_SUBSITEMAP = 25000;

interface EntradaSitemapElegivel {
  caminhoBase: string;
  lastmod: string | null;
}

function extrairMaiorLastmodGlobal(
  mapaLastmodPorCroquiUid?: ReadonlyMap<string, string>
): string | null {
  let maiorLastmodGlobal: string | null = null;
  if (mapaLastmodPorCroquiUid) {
    for (const dataIso of mapaLastmodPorCroquiUid.values()) {
      if (!maiorLastmodGlobal || dataIso > maiorLastmodGlobal) {
        maiorLastmodGlobal = dataIso;
      }
    }
  }
  return maiorLastmodGlobal;
}

function coletarEntradasSitemapElegiveis(
  itens: ItemEntradaSitemap[],
  mapaLastmodPorCroquiUid?: ReadonlyMap<string, string>
): { entradas: EntradaSitemapElegivel[]; maiorLastmodGlobal: string | null } {
  const maiorLastmodGlobal = extrairMaiorLastmodGlobal(mapaLastmodPorCroquiUid);

  const entradas: EntradaSitemapElegivel[] = [
    { caminhoBase: "/croquis", lastmod: maiorLastmodGlobal },
  ];

  for (const item of itens) {
    if (item.tipo === "escalada" && ehNomeEscaladaPlaceholder(item.nome)) {
      continue;
    }
    const caminhoBase = construirCaminhoVitrineEntidade(item.uid, item.slug);
    const chaveCroqui = item.croqui_uid ?? item.uid;
    const lastmod = mapaLastmodPorCroquiUid?.get(chaveCroqui) ?? null;
    entradas.push({ caminhoBase, lastmod });
  }

  return { entradas, maiorLastmodGlobal };
}

/**
 * Gera o `<sitemapindex>` principal (`GET /croquis/sitemap.xml`) diretamente a partir do
 * número conhecido de páginas por idioma e do mapa de `<lastmod>`, sem exigir enumeração
 * completa de entidades no D1.
 */
export function renderizarSitemapIndicePorTotalPaginas(
  totalPaginas: number,
  mapaLastmodPorCroquiUid?: ReadonlyMap<string, string>
): string {
  const paginasValidas = Math.max(1, totalPaginas);
  const maiorLastmodGlobal = extrairMaiorLastmodGlobal(mapaLastmodPorCroquiUid);
  const tagLastmod = maiorLastmodGlobal
    ? `\n    <lastmod>${escaparHtml(maiorLastmodGlobal)}</lastmod>`
    : "";

  const blocos: string[] = [];
  for (const meta of CATALOGO_IDIOMAS_OFICIAIS_ARESTA) {
    for (let pagina = 1; pagina <= paginasValidas; pagina++) {
      const sufixoPagina = pagina === 1 ? "" : `-p${pagina}`;
      const loc = `${DOMINIO_VITRINE_CANONICO}/croquis/sitemap-${meta.codigo_base}${sufixoPagina}.xml`;
      blocos.push(
        `  <sitemap>\n    <loc>${escaparHtml(loc)}</loc>${tagLastmod}\n  </sitemap>`
      );
    }
  }

  return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${blocos.join("\n")}\n</sitemapindex>\n`;
}

/**
 * Gera o `<sitemapindex>` principal (`GET /croquis/sitemap.xml`) listando os sub-sitemaps por
 * pathname para cada um dos 9 idiomas (`/croquis/sitemap-<lang>.xml`, paginados em `-p<N>.xml`
 * acima de `maxUrlsPorSubsitemap`), mantendo cada sub-sitemap dentro do teto de 50 MB / 50k URLs.
 */
export function renderizarSitemapIndiceVitrine(
  itens: ItemEntradaSitemap[],
  mapaLastmodPorCroquiUid?: ReadonlyMap<string, string>,
  maxUrlsPorSubsitemap = MAX_URLS_POR_SUBSITEMAP
): string {
  const { entradas } = coletarEntradasSitemapElegiveis(
    itens,
    mapaLastmodPorCroquiUid
  );
  const totalPaginas = Math.max(
    1,
    Math.ceil(entradas.length / maxUrlsPorSubsitemap)
  );
  return renderizarSitemapIndicePorTotalPaginas(
    totalPaginas,
    mapaLastmodPorCroquiUid
  );
}

/**
 * Gera um sub-sitemap `<urlset xmlns:xhtml>` particionado para um idioma e página específicos,
 * emitindo links `<xhtml:link rel="alternate">` recíprocos para os 9 idiomas + `x-default` → `pt-BR`.
 * Retorna `null` caso `pagina` esteja fora do intervalo válido.
 */
export function renderizarSubsitemapIdiomaVitrine(
  idioma: IdiomaOficialAresta,
  itens: ItemEntradaSitemap[],
  mapaLastmodPorCroquiUid?: ReadonlyMap<string, string>,
  pagina = 1,
  maxUrlsPorSubsitemap = MAX_URLS_POR_SUBSITEMAP
): string | null {
  const { entradas } = coletarEntradasSitemapElegiveis(
    itens,
    mapaLastmodPorCroquiUid
  );
  const totalPaginas = Math.max(
    1,
    Math.ceil(entradas.length / maxUrlsPorSubsitemap)
  );
  if (pagina < 1 || pagina > totalPaginas) {
    return null;
  }

  const inicio = (pagina - 1) * maxUrlsPorSubsitemap;
  const fatia = entradas.slice(inicio, inicio + maxUrlsPorSubsitemap);

  const urlsXml = fatia.map((ent) => {
    const loc = construirUrlLocalizadaVitrine(idioma, ent.caminhoBase);
    const tagLastmod = ent.lastmod
      ? `\n    <lastmod>${escaparHtml(ent.lastmod)}</lastmod>`
      : "";
    const linksAlternate = CATALOGO_IDIOMAS_OFICIAIS_ARESTA.map((meta) => {
      const href = construirUrlLocalizadaVitrine(meta.codigo_base, ent.caminhoBase);
      return `    <xhtml:link rel="alternate" hreflang="${meta.codigo_bcp47}" href="${escaparHtml(href)}"/>`;
    });
    const hrefPadrao = construirUrlLocalizadaVitrine("pt", ent.caminhoBase);
    linksAlternate.push(
      `    <xhtml:link rel="alternate" hreflang="x-default" href="${escaparHtml(hrefPadrao)}"/>`
    );
    return `  <url>\n    <loc>${escaparHtml(loc)}</loc>${tagLastmod}\n${linksAlternate.join("\n")}\n  </url>`;
  });

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urlsXml.join("\n")}\n</urlset>\n`;
}

interface PinoMapaCroqui {
  nome: string;
  local: string | null;
  lat: number;
  lng: number;
  href: string;
  urlMaps: string | null;
  resumoContagem: string;
}

/**
 * Renderiza a página índice `GET https://arestaclimb.com[/<lang>]/croquis` nos 9 idiomas oficiais,
 * unindo Mapão nacional leve, busca instantânea (`/croquis/busca.json` sob demanda) e diretório por estado.
 */
export function renderizarPaginaIndiceVitrine(
  croquis: ResumoCroquiVitrine[],
  mapaChecksumThumbnailPorSlug?: ReadonlyMap<string, string>,
  idioma: IdiomaOficialAresta = "pt"
): string {
  const metaIdioma = obterMetadadosIdiomaVitrine(idioma);
  const dic = obterDicionarioVitrine(idioma);
  const dir = metaIdioma.eh_rtl ? "rtl" : "ltr";
  const prefixoWeb = metaIdioma.prefixo_web;
  const urlCanonicaIndice = construirUrlLocalizadaVitrine(idioma, "/croquis");

  const totalCroquis = croquis.length;
  const totalEscaladasGlobal = croquis.reduce(
    (acc, c) => acc + c.total_escaladas,
    0
  );

  const gruposPorEstado = new Map<string, ResumoCroquiVitrine[]>();
  const pinosMapa: PinoMapaCroqui[] = [];

  for (const c of croquis) {
    const chaveEstado = c.estado?.trim() || dic.estadoOutros;
    const listaAtual = gruposPorEstado.get(chaveEstado) ?? [];
    listaAtual.push(c);
    gruposPorEstado.set(chaveEstado, listaAtual);

    const slug = construirSlugCanonicoEntidade({
      tipo: "croqui",
      nome: c.nome,
      croqui_nome: c.nome,
      cidade: c.cidade ?? null,
      estado: c.estado ?? null,
    });
    const href = construirCaminhoLocalizadoVitrine(
      idioma,
      construirCaminhoVitrineEntidade(c.croqui_uid, slug)
    );

    if (
      c.latitude_e7 !== null &&
      c.latitude_e7 !== undefined &&
      c.longitude_e7 !== null &&
      c.longitude_e7 !== undefined &&
      (c.latitude_e7 !== 0 || c.longitude_e7 !== 0)
    ) {
      pinosMapa.push({
        nome: c.nome,
        local: formatarLocalizacao(c.cidade ?? null, c.estado ?? null),
        lat: Number((c.latitude_e7 / 1e7).toFixed(6)),
        lng: Number((c.longitude_e7 / 1e7).toFixed(6)),
        href,
        urlMaps: resolverUrlGoogleMapsCroqui(c),
        resumoContagem: `${dic.formatarContagemSetores(c.total_setores)} · ${dic.formatarContagemEscaladas(c.total_escaladas)}`,
      });
    }
  }

  const ufsDisponiveis = Array.from(gruposPorEstado.keys());
  const temMapa = pinosMapa.length > 0;

  const chipsUfHtml =
    ufsDisponiveis.length > 1
      ? `<div class="filtros-uf" role="group" aria-label="${escaparHtml(dic.filtrarPorEstadoAria)}">
          <button type="button" class="chip-uf ativo" data-uf-filtro="">${escaparHtml(dic.formatarTodosFiltro(totalCroquis))}</button>
          ${ufsDisponiveis
            .map(
              (uf) =>
                `<button type="button" class="chip-uf" data-uf-filtro="${escaparHtml(uf)}">${escaparHtml(uf)} (${gruposPorEstado.get(uf)!.length})</button>`
            )
            .join("")}
        </div>`
      : "";

  const secoesEstadosHtml: string[] = [];
  for (const [uf, listaCroquis] of gruposPorEstado.entries()) {
    const cardsHtml = listaCroquis.map((c) => {
      const slug = construirSlugCanonicoEntidade({
        tipo: "croqui",
        nome: c.nome,
        croqui_nome: c.nome,
        cidade: c.cidade ?? null,
        estado: c.estado ?? null,
      });
      const href = construirCaminhoLocalizadoVitrine(
        idioma,
        construirCaminhoVitrineEntidade(c.croqui_uid, slug)
      );
      const local =
        formatarLocalizacao(c.cidade ?? null, c.estado ?? null) ??
        dic.paisPadrao;
      const thumb = construirUrlThumbnailOg(
        c.id_slug,
        mapaChecksumThumbnailPorSlug?.get(c.id_slug)
      );
      const textoSetores = dic.formatarContagemSetores(c.total_setores);
      const textoEscaladas = dic.formatarContagemEscaladas(c.total_escaladas);

      return `<a class="card-pico-vitrine" href="${escaparHtml(href)}" data-busca="${escaparHtml(`${c.nome} ${local}`.toLowerCase())}">
              <img class="thumb-pico-vitrine" src="${escaparHtml(thumb)}" alt="${escaparHtml(c.nome)}" loading="lazy" width="88" height="88">
              <div class="info-pico-vitrine">
                <strong>${escaparHtml(c.nome)}</strong>
                <span class="local-pico-vitrine">${escaparHtml(local)}</span>
                <div class="metricas-pico-vitrine">
                  <span>${escaparHtml(textoSetores)}</span>
                  <span>•</span>
                  <span>${escaparHtml(textoEscaladas)}</span>
                </div>
              </div>
            </a>`;
    });

    secoesEstadosHtml.push(
      `<section class="secao-uf" data-secao-uf="${escaparHtml(uf)}">
          <div class="cabecalho-uf">
            <h2>${escaparHtml(uf)}</h2>
            <span>${escaparHtml(dic.formatarContagemGuias(listaCroquis.length))}</span>
          </div>
          <div class="grade-picos">
            ${cardsHtml.join("\n            ")}
          </div>
        </section>`
    );
  }

  const conteudoPrincipalHtml =
    totalCroquis === 0
      ? `<p class="estado-vazio">${escaparHtml(dic.estadoVazioCatalogo)}</p>`
      : secoesEstadosHtml.join("\n        ");

  const maplibreHeadHtml = temMapa
    ? `<link rel="stylesheet" href="https://unpkg.com/maplibre-gl@5.3.0/dist/maplibre-gl.css" crossorigin="">`
    : "";

  const blocoMapaHtml = temMapa
    ? `<section class="painel-mapa" aria-label="${escaparHtml(dic.mapaPicosAria)}">
          <div id="mapaVitrineCroquis" class="mapa-vitrine"></div>
        </section>`
    : "";

  const scriptMapaJson = serializarJsonSeguroParaScript(pinosMapa);
  const configBuscaJsJson = serializarJsonSeguroParaScript({
    prefixoWeb,
    semResultados: dic.buscaSemResultados,
    rotuloCroqui: dic.buscaRotuloCroqui,
    tipos: dic.buscaTipos,
    modalidades: {
      esportiva: dic.modalidadeEsportiva,
      tradicional: dic.modalidadeTradicional,
      boulder: dic.modalidadeBoulder,
      multiplas_enfiadas: dic.modalidadeMultiplas,
      highline: dic.modalidadeHighline,
    },
    verGuia: dic.popupVerGuia,
  });
  const scriptMaplibreHtml = temMapa
    ? `<script defer src="https://unpkg.com/maplibre-gl@5.3.0/dist/maplibre-gl.js" crossorigin=""></script>`
    : "";

  const titulo = dic.tituloIndice;
  const descricao = dic.descricaoIndice(totalCroquis, totalEscaladasGlobal);

  return `<!DOCTYPE html>
<html lang="${metaIdioma.codigo_bcp47}" dir="${dir}" data-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escaparHtml(titulo)}</title>
  <meta name="description" content="${escaparHtml(descricao)}">
  <link rel="canonical" href="${escaparHtml(urlCanonicaIndice)}">
  ${renderizarTagsHreflangVitrine("/croquis")}
  <meta property="og:type" content="website">
  <meta property="og:locale" content="${metaIdioma.og_locale}">
  <meta property="og:site_name" content="${escaparHtml(dic.nomeSite)}">
  <meta property="og:title" content="${escaparHtml(titulo)}">
  <meta property="og:description" content="${escaparHtml(descricao)}">
  <meta property="og:url" content="${escaparHtml(urlCanonicaIndice)}">
  <meta property="og:image" content="${URL_IMAGEM_PADRAO_OG}">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta name="twitter:card" content="summary_large_image">
  ${TAGS_FAVICON_SITE}
  ${SCRIPT_INICIALIZACAO_TEMA}
  ${maplibreHeadHtml}
  <script defer src="${URL_SCRIPT_UMAMI}" data-website-id="${ID_WEBSITE_UMAMI}"></script>
  ${scriptMaplibreHtml}
  <style>${renderizarEstilosFonteArabeSameOrigin(idioma, true)}${ESTILOS_BASE_DESIGN_SYSTEM}
    .vitrine-main {
      flex: 1;
      width: 100%;
      max-width: 1080px;
      margin: 0 auto;
      padding: 28px 20px 56px;
      display: flex;
      flex-direction: column;
      gap: 24px;
    }
    .hero-vitrine {
      display: grid;
      grid-template-columns: 1fr;
      gap: 18px;
      background: var(--surface);
      border: 1px solid var(--line);
      border-radius: var(--radius-lg);
      padding: 24px;
      box-shadow: var(--shadow-sm);
    }
    .hero-vitrine h1 {
      font-size: clamp(26px, 5vw, 36px);
      font-weight: 900;
      letter-spacing: -0.03em;
      line-height: 1.1;
    }
    .hero-vitrine p {
      color: var(--muted);
      font-size: 14.5px;
      margin-top: 6px;
    }
    .barra-pesquisa-wrap {
      position: relative;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .campo-busca {
      width: 100%;
      padding: 13px 16px;
      border-radius: var(--radius-md);
      border: 1px solid var(--line);
      background: var(--bg);
      color: var(--text);
      font-size: 15px;
      outline: none;
    }
    .campo-busca:focus {
      border-color: var(--accent);
    }
    .dropdown-busca {
      display: none;
      list-style: none;
      background: var(--surface);
      border: 1px solid var(--line);
      border-radius: var(--radius-md);
      box-shadow: var(--shadow);
      max-height: 340px;
      overflow-y: auto;
      divide-y: 1px solid var(--line);
    }
    .dropdown-busca.visivel {
      display: block;
    }
    .item-resultado-busca {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 11px 16px;
      border-bottom: 1px solid color-mix(in srgb, var(--line) 55%, transparent);
    }
    .item-resultado-busca:hover {
      background: var(--bg-soft);
    }
    .res-info {
      display: flex;
      flex-direction: column;
      min-width: 0;
    }
    .res-info strong {
      font-size: 14px;
      font-weight: 750;
    }
    .res-info span {
      font-size: 12px;
      color: var(--muted);
    }
    .res-badge {
      padding: 3px 9px;
      border-radius: var(--radius-full);
      background: color-mix(in srgb, var(--accent) 15%, transparent);
      color: var(--accent);
      font-size: 11.5px;
      font-weight: 800;
      text-transform: uppercase;
      flex-shrink: 0;
    }
    .filtros-uf {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .chip-uf {
      padding: 6px 13px;
      border-radius: var(--radius-full);
      border: 1px solid var(--line);
      background: var(--surface);
      color: var(--text);
      font-size: 12.5px;
      font-weight: 700;
      cursor: pointer;
    }
    .chip-uf.ativo, .chip-uf:hover {
      border-color: var(--accent);
      background: color-mix(in srgb, var(--accent) 16%, transparent);
      color: var(--accent);
    }
    .painel-mapa {
      border-radius: var(--radius-lg);
      overflow: hidden;
      border: 1px solid var(--line);
      box-shadow: var(--shadow-sm);
      background: var(--bg-soft);
    }
    .mapa-vitrine {
      width: 100%;
      height: 360px;
      z-index: 1;
    }
    .pino-mapa-aresta {
      width: 18px;
      height: 18px;
      border-radius: 50%;
      background: var(--accent);
      border: 2.5px solid #ffffff;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.45);
      cursor: pointer;
      padding: 0;
    }
    .maplibregl-popup-content {
      background: var(--surface) !important;
      color: var(--text) !important;
      border: 1px solid var(--line);
      border-radius: 14px !important;
      padding: 12px 14px !important;
      box-shadow: var(--shadow-sm) !important;
      font-family: inherit;
    }
    .maplibregl-popup-tip {
      border-top-color: var(--surface) !important;
      border-bottom-color: var(--surface) !important;
    }
    .popup-pico {
      display: flex;
      flex-direction: column;
      gap: 4px;
      font-size: 12.5px;
    }
    .popup-pico strong {
      font-size: 14px;
      font-weight: 800;
    }
    .popup-pico span {
      color: var(--muted);
    }
    .popup-acoes {
      display: flex;
      gap: 10px;
      margin-top: 4px;
    }
    .popup-link-acao {
      color: var(--accent);
      font-weight: 750;
    }
    .popup-link-acao:hover {
      text-decoration: underline;
    }
    .secao-uf {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .cabecalho-uf {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      border-bottom: 1px solid var(--line);
      padding-bottom: 6px;
    }
    .cabecalho-uf h2 {
      font-size: 20px;
      font-weight: 850;
    }
    .cabecalho-uf span {
      font-size: 12.5px;
      color: var(--muted);
    }
    .grade-picos {
      display: grid;
      grid-template-columns: 1fr;
      gap: 12px;
    }
    .card-pico-vitrine {
      display: flex;
      align-items: center;
      gap: 14px;
      padding: 12px;
      border-radius: var(--radius-md);
      background: var(--surface);
      border: 1px solid var(--line);
      transition: border-color 0.15s ease, transform 0.15s ease;
    }
    .card-pico-vitrine:hover {
      border-color: var(--accent);
      transform: translateY(-2px);
    }
    .thumb-pico-vitrine {
      width: 76px;
      height: 76px;
      border-radius: 12px;
      object-fit: cover;
      flex-shrink: 0;
      background: var(--bg-soft);
    }
    .info-pico-vitrine {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .info-pico-vitrine strong {
      font-size: 15.5px;
      font-weight: 800;
    }
    .local-pico-vitrine {
      font-size: 12.5px;
      color: var(--sage-deep);
      font-weight: 700;
    }
    .metricas-pico-vitrine {
      display: flex;
      gap: 6px;
      font-size: 12px;
      color: var(--muted);
      margin-top: 2px;
    }
    .estado-vazio {
      padding: 32px;
      text-align: center;
      color: var(--muted);
    }
    @media (min-width: 820px) {
      .hero-vitrine {
        grid-template-columns: 1.3fr 1fr;
        align-items: center;
        padding: 30px 34px;
      }
      .grade-picos {
        grid-template-columns: repeat(2, 1fr);
      }
      .mapa-vitrine {
        height: 420px;
      }
    }
  </style>
</head>
<body>
  ${renderizarCabecalhoSite(true, idioma, "/croquis")}
  <main class="vitrine-main">
    <section class="hero-vitrine">
      <div>
        <h1>${escaparHtml(dic.heroIndiceTitulo)}</h1>
        <p>${escaparHtml(dic.heroIndiceSubtitulo)}</p>
      </div>
      <div>
        ${renderizarBotoesLojas(idioma)}
      </div>
    </section>

    <section class="barra-pesquisa-wrap" aria-label="${escaparHtml(dic.pesquisarCatalogoAria)}">
      <input id="campoBuscaVitrine" class="campo-busca" type="search" placeholder="${escaparHtml(dic.placeholderBusca)}" autocomplete="off">
      <ul id="resultadosBuscaInstantanea" class="dropdown-busca" aria-live="polite"></ul>
      ${chipsUfHtml}
    </section>

    ${blocoMapaHtml}

    <div id="diretorioEstados">
      ${conteudoPrincipalHtml}
    </div>
  </main>
  ${renderizarRodapeSite(idioma)}
  <script>
    (function () {${SCRIPT_ALTERNANCIA_TEMA}
      var i18nBusca = ${configBuscaJsJson};
      function normalizar(txt) {
        return (txt || "").normalize("NFD").replace(/[\\u0300-\\u036f]/g, "").toLowerCase();
      }
      var campo = document.getElementById("campoBuscaVitrine");
      var listaDropdown = document.getElementById("resultadosBuscaInstantanea");
      var cacheBusca = null;
      var carregandoBusca = false;
      var ufAtiva = "";

      function esc(s) {
        return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
      }

      function aplicarFiltroCards(termoNorm) {
        var secoes = document.querySelectorAll("[data-secao-uf]");
        for (var i = 0; i < secoes.length; i++) {
          var sec = secoes[i];
          var ufSec = sec.getAttribute("data-secao-uf") || "";
          if (ufAtiva && ufSec !== ufAtiva) {
            sec.style.display = "none";
            continue;
          }
          var cards = sec.querySelectorAll(".card-pico-vitrine");
          var visiveis = 0;
          for (var j = 0; j < cards.length; j++) {
            var alvo = normalizar(cards[j].getAttribute("data-busca") || "");
            var bate = !termoNorm || alvo.indexOf(termoNorm) !== -1;
            cards[j].style.display = bate ? "" : "none";
            if (bate) visiveis++;
          }
          sec.style.display = visiveis > 0 ? "" : "none";
        }
      }

      function renderizarDropdown(termoNorm) {
        if (!listaDropdown) return;
        if (!cacheBusca || termoNorm.length < 2) {
          listaDropdown.classList.remove("visivel");
          listaDropdown.innerHTML = "";
          return;
        }
        var achados = [];
        for (var i = 0; i < cacheBusca.length && achados.length < 25; i++) {
          var it = cacheBusca[i];
          if (it._n.indexOf(termoNorm) !== -1) achados.push(it);
        }
        if (achados.length === 0) {
          listaDropdown.innerHTML = '<li class="item-resultado-busca"><div class="res-info"><span>' + esc(i18nBusca.semResultados) + '</span></div></li>';
          listaDropdown.classList.add("visivel");
          return;
        }
        var html = "";
        for (var k = 0; k < achados.length; k++) {
          var r = achados[k];
          var sub = r.tipo === "croqui" ? (r.localizacao || i18nBusca.rotuloCroqui) : (r.croqui_nome + (r.localizacao ? " • " + r.localizacao : ""));
          var badge = r.grau ? r.grau : ((i18nBusca.tipos && i18nBusca.tipos[r.tipo]) || r.tipo);
          html += '<li><a class="item-resultado-busca" href="' + esc(i18nBusca.prefixoWeb) + '/croquis/' + esc(r.uid) + '/' + esc(r.slug) + '"><div class="res-info"><strong>' + esc(r.nome) + '</strong><span>' + esc(sub) + '</span></div><span class="res-badge">' + esc(badge) + '</span></a></li>';
        }
        listaDropdown.innerHTML = html;
        listaDropdown.classList.add("visivel");
      }

      function garantirIndiceBusca() {
        if (cacheBusca || carregandoBusca) return;
        carregandoBusca = true;
        fetch("/croquis/busca.json")
          .then(function (r) { return r.ok ? r.json() : []; })
          .then(function (dados) {
            cacheBusca = (dados || []).map(function (d) {
              var modLoc = (i18nBusca.modalidades && d.modalidade && i18nBusca.modalidades[d.modalidade]) || "";
              d._n = normalizar([d.nome, d.grau, d.modalidade, modLoc, d.croqui_nome, d.localizacao].join(" "));
              return d;
            });
            if (campo && campo.value) {
              renderizarDropdown(normalizar(campo.value.trim()));
            }
          })
          .catch(function () { carregandoBusca = false; });
      }

      if (campo) {
        campo.addEventListener("focus", garantirIndiceBusca);
        campo.addEventListener("input", function () {
          garantirIndiceBusca();
          var t = normalizar(campo.value.trim());
          aplicarFiltroCards(t);
          renderizarDropdown(t);
        });
      }

      var botoesUf = document.querySelectorAll("[data-uf-filtro]");
      for (var b = 0; b < botoesUf.length; b++) {
        botoesUf[b].addEventListener("click", function (ev) {
          var btn = ev.currentTarget;
          ufAtiva = btn.getAttribute("data-uf-filtro") || "";
          for (var x = 0; x < botoesUf.length; x++) botoesUf[x].classList.remove("ativo");
          btn.classList.add("ativo");
          aplicarFiltroCards(normalizar(campo ? campo.value.trim() : ""));
        });
      }

      var pinos = ${scriptMapaJson};
      var instanciaMapa = null;
      function obterEstiloMapa() {
        var tema = document.documentElement.getAttribute("data-theme") || "dark";
        return tema === "dark"
          ? "https://tiles.openfreemap.org/styles/dark"
          : "https://tiles.openfreemap.org/styles/liberty";
      }
      function iniciarMapa() {
        var elMapa = document.getElementById("mapaVitrineCroquis");
        if (!elMapa || !window.maplibregl || pinos.length === 0) return;
        var mapa = new window.maplibregl.Map({
          container: elMapa,
          style: obterEstiloMapa(),
          center: [-44.0, -19.9],
          zoom: 5,
          attributionControl: true
        });
        instanciaMapa = mapa;
        mapa.scrollZoom.disable();
        mapa.addControl(new window.maplibregl.NavigationControl({ showCompass: false }), "top-left");
        var limites = new window.maplibregl.LngLatBounds();
        for (var i = 0; i < pinos.length; i++) {
          var p = pinos[i];
          limites.extend([p.lng, p.lat]);
          var elPino = document.createElement("button");
          elPino.type = "button";
          elPino.className = "pino-mapa-aresta";
          elPino.setAttribute("aria-label", p.nome);
          var linkMaps = p.urlMaps ? '<a class="popup-link-acao" href="' + esc(p.urlMaps) + '" target="_blank" rel="noopener noreferrer">Google Maps ↗</a>' : '';
          var metaLinha = (p.local ? esc(p.local) + ' · ' : '') + esc(p.resumoContagem);
          var popup = new window.maplibregl.Popup({ offset: 12, closeButton: false, maxWidth: "260px" })
            .setHTML('<div class="popup-pico"><strong>' + esc(p.nome) + '</strong><span>' + metaLinha + '</span><div class="popup-acoes"><a class="popup-link-acao" href="' + esc(p.href) + '">' + esc(i18nBusca.verGuia) + '</a>' + linkMaps + '</div></div>');
          new window.maplibregl.Marker({ element: elPino })
            .setLngLat([p.lng, p.lat])
            .setPopup(popup)
            .addTo(mapa);
        }
        if (pinos.length === 1) {
          mapa.jumpTo({ center: [pinos[0].lng, pinos[0].lat], zoom: 11 });
        } else {
          mapa.fitBounds(limites, { padding: 42, maxZoom: 12, duration: 0 });
        }
      }
      var btnTemaMapa = document.getElementById("themeToggle");
      if (btnTemaMapa) {
        btnTemaMapa.addEventListener("click", function () {
          if (instanciaMapa) instanciaMapa.setStyle(obterEstiloMapa());
        });
      }
      if (document.readyState === "complete") {
        iniciarMapa();
      } else {
        window.addEventListener("load", iniciarMapa);
      }
    })();
  </script>
</body>
</html>`;
}
