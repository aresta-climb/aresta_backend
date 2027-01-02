// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  MetadadosRotaLink,
  ResumoEntidadeLink,
  SubentidadeVitrine,
} from "../../../aresta_api/openapi/generated/ts/app_links.ts";
import { IdiomaOficialAresta } from "../../../aresta_api/openapi/generated/ts/idiomas_oficiais.ts";
import {
  LinhaTrajeto_EstiloTraco,
  NoTrajeto_TipoNo,
} from "../../../aresta_api/proto/generated/ts/croqui.ts";
import {
  DetalhesEntidadeVitrine,
  FichaTecnicaEscaladaVitrine,
  TransparenciaTraducaoVitrine,
  ehNomeEscaladaPlaceholder,
} from "./enriquecedor_entidade_binarypb.ts";
import {
  BannerMapaThumbnailVitrine,
  ElementoDestaqueMapaVitrine,
  MarcadorLinhaSvgVitrine,
  PreviaMapaEscaladaVitrine,
} from "./extrator_previa_mapa_vitrine.ts";
import {
  construirCaminhoLocalizadoVitrine,
  construirUrlLocalizadaVitrine,
  construirUrlSiteLocalizado,
  obterDicionarioVitrine,
  obterMetadadosIdiomaVitrine,
  renderizarSeletorIdiomaVitrine,
  renderizarTagsHreflangVitrine,
  traduzirModalidadeVitrine,
  traduzirTipoEntidadeVitrine,
} from "./i18n_vitrine.ts";
import {
  DOMINIO_VITRINE_CANONICO,
  construirCaminhoVitrineEntidade,
  construirSlugCanonicoEntidade,
  construirUrlCanonicaVitrine,
  resolverUrlGoogleMapsCroqui,
} from "./slug_vitrine.ts";

export const URL_BASE_THUMBNAILS_OG = "https://aresta.cc/og";
export const URL_IMAGEM_PADRAO_OG = "https://arestaclimb.com/og.png";

/**
 * Constrói a URL pública da miniatura OpenGraph/card de um croqui, anexando `?v=<versao>`
 * quando o hash curto de `checksum_sha256_thumbnail` estiver disponível para forçar
 * crawlers externos (WhatsApp/Telegram) a invalidarem miniaturas antigas imediatamente.
 */
export function construirUrlThumbnailOg(
  idSlug: string,
  versaoThumbnail?: string | null
): string {
  const limpo = idSlug.trim();
  if (!limpo) {
    return URL_IMAGEM_PADRAO_OG;
  }
  const versaoLimpa = versaoThumbnail?.trim() ?? "";
  const sufixoVersao = versaoLimpa
    ? `?v=${encodeURIComponent(versaoLimpa)}`
    : "";
  return `${URL_BASE_THUMBNAILS_OG}/${encodeURIComponent(limpo)}.webp${sufixoVersao}`;
}
export const URL_LOGO_APP = "https://arestaclimb.com/assets/logo_app.png";
export const CONTEUDO_FAVICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="108" fill="#ea5341"/><path fill="#ffffff" fill-rule="evenodd" d="M 55.0 356.4 L 165.3 216.4 L 192.9 246.9 L 278.9 141.0 L 360.6 261.8 L 380.7 242.0 L 471.0 355.8 L 449.7 356.0 L 381.7 269.0 L 359.7 292.7 L 283.2 175.4 L 274.8 241.7 L 294.6 274.4 L 246.1 357.0 L 226.7 357.0 L 275.7 272.7 L 257.6 244.8 L 264.8 184.9 L 126.6 356.7 Z M 86.2 342.1 L 117.0 342.0 L 182.0 260.8 L 165.5 241.3 Z"/></svg>\n';
export const TAGS_FAVICON_SITE = `<link rel="icon" type="image/svg+xml" href="https://arestaclimb.com/favicon.svg">
  <link rel="icon" type="image/png" href="${URL_LOGO_APP}">
  <link rel="apple-touch-icon" href="${URL_LOGO_APP}">`;
export const URL_SITE_PRINCIPAL = DOMINIO_VITRINE_CANONICO;
export const URL_VITRINE_CROQUIS = `${DOMINIO_VITRINE_CANONICO}/croquis`;
export const URL_LOJA_IOS = "https://apps.apple.com/app/id6776467893";
export const URL_LOJA_ANDROID =
  "https://play.google.com/store/apps/details?id=app.escalada.croquis";
export const URL_SCRIPT_UMAMI = "https://analytics.arestaclimb.com/script.js";
export const ID_WEBSITE_UMAMI = "3ba79f5e-e49f-42d4-9283-586976189124";

/**
 * Emite `@font-face` same-origin para `NotoSansArabic` exclusivamente em páginas árabes servidas
 * em `arestaclimb.com`, evitando bloqueio CORS cross-origin em páginas 404 de `aresta.cc`/`app.arestaclimb.com`.
 */
export function renderizarEstilosFonteArabeSameOrigin(
  idioma: IdiomaOficialAresta,
  mesmaOrigemFontes: boolean
): string {
  if (idioma !== "ar" || !mesmaOrigemFontes) {
    return "";
  }
  return `
    @font-face {
      font-family: "Noto Sans Arabic";
      src: url("/fonts/NotoSansArabic-Regular.ttf") format("truetype");
      font-weight: 400;
      font-style: normal;
      font-display: swap;
    }
    @font-face {
      font-family: "Noto Sans Arabic";
      src: url("/fonts/NotoSansArabic-Bold.ttf") format("truetype");
      font-weight: 700;
      font-style: normal;
      font-display: swap;
    }`;
}

const SVG_APPLE_STORE =
  '<svg viewBox="0 0 384 512" aria-hidden="true"><path d="M318.7 268.7c-.2-36.7 16.4-64.4 50-84.8-18.8-26.9-47.2-41.7-84.7-44.6-35.5-2.8-74.3 20.7-88.5 20.7-15 0-49.4-19.7-76.4-19.7C63.3 141.2 4 184.8 4 273.5q0 39.3 14.4 81.2c12.8 36.7 59 126.7 107.2 125.2 25.2-.6 43-17.9 75.8-17.9 31.8 0 48.3 17.9 76.4 17.9 48.6-.7 90.4-82.5 102.6-119.3-65.2-30.7-61.7-90-61.7-91.9zm-56.6-164.2c27.3-32.4 24.8-61.9 24-72.5-24.1 1.4-52 16.4-67.9 34.9-17.5 19.8-27.8 44.3-25.6 71.9 26.1 2 49.9-11.4 69.5-34.3z"/></svg>';

const SVG_GOOGLE_PLAY =
  '<svg viewBox="0 0 512 512" aria-hidden="true"><path d="M325.3 234.3L104.6 13l280.8 161.2-60.1 60.1zM47 0C34 6.8 25.3 19.2 25.3 35.3v441.3c0 16.1 8.7 28.5 21.7 35.3l256.6-256L47 0zm425.2 225.6l-58.9-34.1-65.7 64.5 65.7 64.5 60.1-34.1c18-14.3 18-46.5-1.2-60.8zM104.6 499l280.8-161.2-60.1-60.1L104.6 499z"/></svg>';

export const ESTILOS_BASE_DESIGN_SYSTEM = `
    :root {
      --bg: #f4f1e9;
      --bg-soft: #ece7dd;
      --surface: #faf8f2;
      --surface-2: #e6e0d5;
      --text: #1d1c19;
      --muted: #6c675f;
      --line: #d6cfc2;
      --accent: #b53e29;
      --accent-2: #9d2e1b;
      --sage: #90a989;
      --sage-deep: #596e55;
      --shadow: 0 24px 70px rgba(57, 43, 33, 0.14);
      --shadow-sm: 0 8px 24px rgba(57, 43, 33, 0.08);
      --topo: rgba(109, 92, 72, 0.11);
      --radius-sm: 12px;
      --radius-md: 18px;
      --radius-lg: 28px;
      --radius-full: 9999px;
    }
    html[data-theme="dark"] {
      --bg: #11120f;
      --bg-soft: #171813;
      --surface: #1c1d18;
      --surface-2: #24251f;
      --text: #f3f0e8;
      --muted: #aaa69c;
      --line: #35362e;
      --accent: #cf563d;
      --accent-2: #b53e29;
      --sage: #90a989;
      --sage-deep: #8ca684;
      --shadow: 0 28px 90px rgba(0, 0, 0, 0.45);
      --shadow-sm: 0 8px 24px rgba(0, 0, 0, 0.28);
      --topo: rgba(144, 169, 137, 0.07);
    }
    *, *::before, *::after {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }
    html {
      color-scheme: light dark;
      scroll-behavior: smooth;
    }
    body {
      font-family: Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      background-color: var(--bg);
      background-image:
        radial-gradient(circle at 90% 10%, var(--topo), transparent 30%),
        radial-gradient(circle at 10% 80%, var(--topo), transparent 30%);
      color: var(--text);
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
      transition: background-color 0.2s ease, color 0.2s ease;
    }
    a {
      color: inherit;
      text-decoration: none;
    }
    .header {
      position: sticky;
      top: 0;
      z-index: 500;
      backdrop-filter: blur(18px);
      -webkit-backdrop-filter: blur(18px);
      background: color-mix(in srgb, var(--bg) 85%, transparent);
      border-bottom: 1px solid color-mix(in srgb, var(--line) 75%, transparent);
    }
    .nav {
      max-width: 1080px;
      margin: 0 auto;
      height: 64px;
      padding: 0 20px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .logo {
      display: inline-flex;
      align-items: center;
      gap: 9px;
      font-weight: 850;
      letter-spacing: -0.04em;
      font-size: 1rem;
      color: var(--text);
      white-space: nowrap;
      flex-shrink: 0;
    }
    .logo-img {
      width: 32px;
      height: 32px;
      border-radius: 8px;
      display: block;
      flex-shrink: 0;
    }
    .nav-actions {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .theme-toggle {
      width: 38px;
      height: 38px;
      border-radius: 50%;
      border: 1px solid var(--line);
      background: var(--surface);
      color: var(--text);
      display: grid;
      place-items: center;
      font-size: 1.05rem;
      cursor: pointer;
      flex-shrink: 0;
      transition: transform 0.15s ease, border-color 0.15s ease;
    }
    .theme-toggle:hover {
      transform: scale(1.05);
      border-color: var(--accent);
    }
    .btn-site {
      padding: 7px 13px;
      border-radius: var(--radius-full);
      background: var(--surface);
      border: 1px solid var(--line);
      color: var(--text);
      font-size: 0.82rem;
      font-weight: 650;
      white-space: nowrap;
      transition: border-color 0.15s ease;
    }
    .btn-site:hover {
      border-color: var(--accent);
    }
    .texto-desktop-curto {
      display: none;
    }
    @media (max-width: 520px) {
      .nav {
        padding: 0 14px;
        gap: 8px;
      }
      .logo {
        font-size: 0.92rem;
        gap: 7px;
      }
      .logo-img {
        width: 28px;
        height: 28px;
      }
      .theme-toggle {
        width: 34px;
        height: 34px;
        font-size: 0.95rem;
      }
      .btn-site {
        padding: 6px 11px;
        font-size: 0.78rem;
      }
      .texto-desktop-longo {
        display: none;
      }
      .texto-desktop-curto {
        display: inline;
      }
    }
    .store-badge-group {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
      width: 100%;
    }
    .store-badge {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 10px;
      padding: 11px 14px;
      border-radius: 14px;
      background: #0d0e0b;
      color: #ffffff;
      border: 1px solid rgba(255, 255, 255, 0.16);
      transition: transform 0.15s ease, border-color 0.15s ease;
    }
    .store-badge:hover {
      transform: translateY(-2px);
      border-color: var(--accent);
    }
    .store-badge svg {
      width: 22px;
      height: 22px;
      flex-shrink: 0;
      fill: currentColor;
    }
    .store-badge-text {
      display: flex;
      flex-direction: column;
      line-height: 1.15;
      text-align: start;
    }
    .store-badge-text small {
      font-size: 9px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      opacity: 0.78;
    }
    .store-badge-text strong {
      font-size: 13px;
      font-weight: 700;
    }
    .seletor-idioma {
      position: relative;
    }
    .seletor-idioma summary {
      list-style: none;
      cursor: pointer;
      padding: 6px 11px;
      border-radius: var(--radius-full);
      background: var(--surface);
      border: 1px solid var(--line);
      color: var(--text);
      font-size: 0.78rem;
      font-weight: 700;
      white-space: nowrap;
      user-select: none;
    }
    .seletor-idioma summary::-webkit-details-marker {
      display: none;
    }
    .seletor-idioma summary:hover {
      border-color: var(--accent);
    }
    .menu-idioma {
      position: absolute;
      inset-inline-end: 0;
      top: calc(100% + 6px);
      list-style: none;
      min-width: 170px;
      background: var(--surface);
      border: 1px solid var(--line);
      border-radius: var(--radius-sm);
      box-shadow: var(--shadow-sm);
      padding: 6px;
      display: flex;
      flex-direction: column;
      gap: 2px;
      z-index: 600;
    }
    .menu-idioma a {
      display: block;
      padding: 7px 10px;
      border-radius: 8px;
      font-size: 0.82rem;
      font-weight: 600;
      color: var(--text);
    }
    .menu-idioma a:hover,
    .menu-idioma a[aria-current="true"] {
      background: color-mix(in srgb, var(--accent) 16%, transparent);
      color: var(--accent);
    }
    .aviso-transparencia-traducao {
      padding: 10px 14px;
      border-radius: var(--radius-sm);
      background: color-mix(in srgb, var(--accent) 11%, var(--surface));
      border: 1px solid color-mix(in srgb, var(--accent) 32%, var(--line));
      color: var(--text);
      font-size: 12.5px;
      line-height: 1.45;
    }
    .subtitulo-secao-markdown {
      font-size: 12.5px;
      color: var(--muted);
      font-weight: 600;
    }
    html[dir="rtl"] body {
      font-family: "Noto Sans Arabic", "Geeza Pro", "Segoe UI", Tahoma, Inter, system-ui, sans-serif;
    }
    html[dir="rtl"] * {
      letter-spacing: 0 !important;
    }
    @media (max-width: 520px) {
      .seletor-autonimo {
        display: none;
      }
    }
    .site-footer {
      border-top: 1px solid var(--line);
      padding: 20px;
      color: var(--muted);
      font-size: 0.82rem;
    }
    .footer-inner {
      max-width: 1080px;
      margin: 0 auto;
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 12px;
    }
    .footer-links {
      display: flex;
      gap: 14px;
      flex-wrap: wrap;
    }
    .footer-links a:hover {
      color: var(--accent);
      text-decoration: underline;
    }
`;

export const SCRIPT_INICIALIZACAO_TEMA = `<script>try{var t=localStorage.getItem('aresta-theme')||(window.matchMedia('(prefers-color-scheme: light)').matches?'light':'dark');document.documentElement.setAttribute('data-theme',t);}catch(e){}</script>`;

export const SCRIPT_ALTERNANCIA_TEMA = `
      var btnTema = document.getElementById("themeToggle");
      if (btnTema) {
        btnTema.addEventListener("click", function () {
          var atual = document.documentElement.getAttribute("data-theme") || "dark";
          var proximo = atual === "dark" ? "light" : "dark";
          document.documentElement.setAttribute("data-theme", proximo);
          try { localStorage.setItem("aresta-theme", proximo); } catch (e) {}
        });
      }`;

/**
 * Escapa caracteres especiais HTML (`&`, `<`, `>`, `"`, `'`) contra XSS.
 */
export function escaparHtml(texto: string): string {
  return texto
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Formata e localiza a modalidade de escalada para o idioma alvo.
 */
export function formatarModalidade(
  modalidade: string | null,
  idioma: IdiomaOficialAresta = "pt"
): string | null {
  return traduzirModalidadeVitrine(modalidade, idioma);
}

/**
 * Remove prefixos redundantes (`Setor ` ou `Grupo `) do início do nome.
 */
export function removerPrefixoRedundante(
  nome: string,
  prefixo: "Setor" | "Grupo"
): string {
  return nome.trim().replace(new RegExp(`^${prefixo}\\s+`, "i"), "");
}

/**
 * Resolve o rótulo semântico principal da entidade no idioma alvo.
 */
export function obterRotuloTipoEntidade(
  entidade: ResumoEntidadeLink,
  idioma: IdiomaOficialAresta = "pt"
): string {
  return traduzirTipoEntidadeVitrine(
    entidade.tipo,
    entidade.escalada_tipo,
    idioma
  );
}

export function formatarLocalizacao(
  cidade: string | null,
  estado: string | null
): string | null {
  if (cidade && estado) {
    return `${cidade} - ${estado}`;
  }
  return cidade || estado || null;
}

function construirTituloOpenGraph(
  entidade: ResumoEntidadeLink,
  idioma: IdiomaOficialAresta
): string {
  const dic = obterDicionarioVitrine(idioma);
  if (entidade.tipo === "croqui") {
    return dic.tituloCroquiOg(entidade.nome);
  }
  if (entidade.tipo === "escalada" && entidade.escalada_grau) {
    return dic.tituloEntidadeGrauOg(
      entidade.nome,
      entidade.escalada_grau,
      entidade.croqui_nome
    );
  }
  return dic.tituloEntidadeOg(entidade.nome, entidade.croqui_nome);
}

function construirDescricaoOpenGraph(
  entidade: ResumoEntidadeLink,
  abrirMapa: boolean,
  textoResumoPlano?: string | null,
  idioma: IdiomaOficialAresta = "pt"
): string {
  const dic = obterDicionarioVitrine(idioma);
  const partes: string[] = [obterRotuloTipoEntidade(entidade, idioma)];
  const modalidadeFormatada = formatarModalidade(
    entidade.escalada_tipo,
    idioma
  );

  if (modalidadeFormatada) {
    partes.push(dic.metaModalidade(modalidadeFormatada));
  }
  if (entidade.setor_nome) {
    partes.push(
      dic.metaSetor(removerPrefixoRedundante(entidade.setor_nome, "Setor"))
    );
  }
  if (entidade.grupo_nome) {
    partes.push(
      dic.metaGrupo(removerPrefixoRedundante(entidade.grupo_nome, "Grupo"))
    );
  }
  if (entidade.tipo !== "croqui") {
    partes.push(dic.metaCroqui(entidade.croqui_nome));
  }

  const localizacao = formatarLocalizacao(entidade.cidade, entidade.estado);
  if (localizacao) {
    partes.push(dic.metaLocal(localizacao));
  }

  if (abrirMapa) {
    partes.push(dic.mapaInterativo);
  }

  const sufixoResumo = textoResumoPlano ? ` ${textoResumoPlano}` : "";
  return `${partes.join(" • ")}.${sufixoResumo} ${dic.sufixoDescricaoOg}`;
}

export function renderizarBotoesLojas(
  idioma: IdiomaOficialAresta = "pt"
): string {
  const dic = obterDicionarioVitrine(idioma);
  return `<div class="store-badge-group">
              <a class="store-badge" href="${URL_LOJA_IOS}" target="_blank" rel="noopener noreferrer" aria-label="${escaparHtml(dic.baixarAppStoreAria)}">
                ${SVG_APPLE_STORE}
                <span class="store-badge-text">
                  <small>${escaparHtml(dic.disponivelNa)}</small>
                  <strong>App Store</strong>
                </span>
              </a>
              <a class="store-badge" href="${URL_LOJA_ANDROID}" target="_blank" rel="noopener noreferrer" aria-label="${escaparHtml(dic.baixarGooglePlayAria)}">
                ${SVG_GOOGLE_PLAY}
                <span class="store-badge-text">
                  <small>${escaparHtml(dic.disponivelNa)}</small>
                  <strong>Google Play</strong>
                </span>
              </a>
            </div>`;
}

export function renderizarCabecalhoSite(
  naPaginaIndice = false,
  idioma: IdiomaOficialAresta = "pt",
  caminhoBaseSeletor = "/croquis"
): string {
  const dic = obterDicionarioVitrine(idioma);
  const urlSite = construirUrlSiteLocalizado(idioma);
  const hrefCroquis = construirCaminhoLocalizadoVitrine(idioma, "/croquis");
  const botaoCroquis = naPaginaIndice
    ? ""
    : `\n        <a href="${escaparHtml(hrefCroquis)}" class="btn-site">${escaparHtml(dic.rotuloCroquis)}</a>`;
  return `<header class="header">
    <div class="nav">
      <a href="${escaparHtml(urlSite)}" class="logo" aria-label="${escaparHtml(dic.logoAria)}">
        <img src="${URL_LOGO_APP}" alt="Aresta Climb Logo" class="logo-img" width="32" height="32">
        <span>ARESTA CLIMB</span>
      </a>
      <div class="nav-actions">
        ${renderizarSeletorIdiomaVitrine(idioma, caminhoBaseSeletor)}
        <button class="theme-toggle" id="themeToggle" type="button" aria-label="${escaparHtml(dic.alternarTemaAria)}">◐</button>${botaoCroquis}
        <a href="${escaparHtml(urlSite)}" class="btn-site"><span class="texto-desktop-longo">${escaparHtml(dic.conhecerAppLongo)}</span><span class="texto-desktop-curto">${escaparHtml(dic.conhecerAppCurto)}</span></a>
      </div>
    </div>
  </header>`;
}

export function renderizarRodapeSite(
  idioma: IdiomaOficialAresta = "pt"
): string {
  const dic = obterDicionarioVitrine(idioma);
  const urlSite = construirUrlSiteLocalizado(idioma);
  const hrefCroquis = construirCaminhoLocalizadoVitrine(idioma, "/croquis");
  return `<footer class="site-footer">
    <div class="footer-inner">
      <span>${escaparHtml(dic.rodapeTexto)}</span>
      <div class="footer-links">
        <a href="${escaparHtml(hrefCroquis)}">${escaparHtml(dic.rodapeExplorarCroquis)}</a>
        <a href="${escaparHtml(urlSite)}">arestaclimb.com</a>
        <a href="${URL_LOJA_IOS}" target="_blank" rel="noopener noreferrer">App Store</a>
        <a href="${URL_LOJA_ANDROID}" target="_blank" rel="noopener noreferrer">Google Play</a>
      </div>
    </div>
  </footer>`;
}

interface ItemBreadcrumb {
  nome: string;
  caminho: string | null;
}

function construirBreadcrumbs(
  entidade: ResumoEntidadeLink,
  idioma: IdiomaOficialAresta
): ItemBreadcrumb[] {
  const dic = obterDicionarioVitrine(idioma);
  const itens: ItemBreadcrumb[] = [
    {
      nome: dic.rotuloCroquis,
      caminho: construirCaminhoLocalizadoVitrine(idioma, "/croquis"),
    },
  ];

  if (entidade.tipo !== "croqui") {
    const slugCroqui = construirSlugCanonicoEntidade({
      tipo: "croqui",
      nome: entidade.croqui_nome,
      croqui_nome: entidade.croqui_nome,
      cidade: entidade.cidade,
      estado: entidade.estado,
    });
    itens.push({
      nome: entidade.croqui_nome,
      caminho: construirCaminhoLocalizadoVitrine(
        idioma,
        construirCaminhoVitrineEntidade(entidade.croqui_uid, slugCroqui)
      ),
    });
  }

  if (entidade.tipo !== "grupo" && entidade.grupo_uid && entidade.grupo_nome) {
    const slugGrupo = construirSlugCanonicoEntidade({
      tipo: "grupo",
      nome: entidade.grupo_nome,
      croqui_nome: entidade.croqui_nome,
      cidade: entidade.cidade,
      estado: entidade.estado,
    });
    itens.push({
      nome: removerPrefixoRedundante(entidade.grupo_nome, "Grupo"),
      caminho: construirCaminhoLocalizadoVitrine(
        idioma,
        construirCaminhoVitrineEntidade(entidade.grupo_uid, slugGrupo)
      ),
    });
  }

  if (entidade.tipo === "escalada" && entidade.setor_uid && entidade.setor_nome) {
    const slugSetor = construirSlugCanonicoEntidade({
      tipo: "setor",
      nome: entidade.setor_nome,
      croqui_nome: entidade.croqui_nome,
      cidade: entidade.cidade,
      estado: entidade.estado,
    });
    itens.push({
      nome: removerPrefixoRedundante(entidade.setor_nome, "Setor"),
      caminho: construirCaminhoLocalizadoVitrine(
        idioma,
        construirCaminhoVitrineEntidade(entidade.setor_uid, slugSetor)
      ),
    });
  }

  itens.push({ nome: entidade.nome, caminho: null });
  return itens;
}

/** Serializa JSON com escape estrito para injeção segura dentro de blocos `<script>`. */
export function serializarJsonSeguroParaScript(valor: unknown): string {
  return JSON.stringify(valor)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function renderizarJsonLdBreadcrumbs(
  itens: ItemBreadcrumb[],
  urlCanonico: string
): string {
  const payload = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: itens.map((item, idx) => ({
      "@type": "ListItem",
      position: idx + 1,
      name: item.nome,
      item: item.caminho
        ? `${DOMINIO_VITRINE_CANONICO}${item.caminho}`
        : urlCanonico,
    })),
  };
  return `<script type="application/ld+json">${serializarJsonSeguroParaScript(payload)}</script>`;
}

function renderizarSecaoSubentidades(
  entidade: ResumoEntidadeLink,
  subentidades: SubentidadeVitrine[],
  idioma: IdiomaOficialAresta,
  tituloCustomizado?: string
): string {
  if (subentidades.length === 0) {
    return "";
  }
  const dic = obterDicionarioVitrine(idioma);
  const tituloSecao =
    tituloCustomizado ??
    (entidade.tipo === "croqui"
      ? dic.tituloSubentidadesCroqui(subentidades.length)
      : entidade.tipo === "grupo"
        ? dic.tituloSubentidadesGrupo(subentidades.length)
        : dic.tituloSubentidadesSetor(subentidades.length));

  const itensHtml = subentidades.map((sub) => {
    const slugSub = construirSlugCanonicoEntidade({
      tipo: sub.tipo,
      nome: sub.nome,
      croqui_nome: entidade.croqui_nome,
      cidade: entidade.cidade,
      estado: entidade.estado,
    });
    const hrefSub = construirCaminhoLocalizadoVitrine(
      idioma,
      construirCaminhoVitrineEntidade(sub.uid, slugSub)
    );
    const modSub = formatarModalidade(sub.escalada_tipo ?? null, idioma);
    const metaPartes: string[] = [];
    if (sub.tipo === "grupo") metaPartes.push(dic.metaSubGrupo);
    if (sub.tipo === "setor") {
      metaPartes.push(
        sub.grupo_nome
          ? dic.metaSubSetorComGrupo(
              removerPrefixoRedundante(sub.grupo_nome, "Grupo")
            )
          : dic.metaSubSetor
      );
    }
    if (modSub) metaPartes.push(modSub);

    const badgeGrauHtml = sub.escalada_grau
      ? `<span class="sub-grau" dir="ltr">${escaparHtml(sub.escalada_grau)}</span>`
      : `<span class="sub-seta" aria-hidden="true">→</span>`;

    return `<li>
            <a class="item-subentidade" href="${escaparHtml(hrefSub)}">
              <div class="sub-info">
                <strong>${escaparHtml(sub.nome)}</strong>
                ${metaPartes.length > 0 ? `<span>${escaparHtml(metaPartes.join(" • "))}</span>` : ""}
              </div>
              ${badgeGrauHtml}
            </a>
          </li>`;
  });

  return `<section class="secao-subentidades" aria-label="${escaparHtml(tituloSecao)}">
        <div class="cabecalho-subentidades">
          <h2>${escaparHtml(tituloSecao)}</h2>
          <span>${escaparHtml(dic.subtituloSubentidades)}</span>
        </div>
        <ul class="lista-subentidades">
          ${itensHtml.join("\n          ")}
        </ul>
      </section>`;
}

function renderizarBlocoFichaTecnicaEscalada(
  ficha: FichaTecnicaEscaladaVitrine | undefined,
  idioma: IdiomaOficialAresta
): string {
  if (!ficha) {
    return "";
  }
  const dic = obterDicionarioVitrine(idioma);
  const linhasFicha: Array<[string, string]> = [];
  if (ficha.equivalenciaGrau) {
    const eq = ficha.equivalenciaGrau;
    const partesGrau = [`${dic.fichaGrauBr} ${eq.br}`];
    if (eq.fr) partesGrau.push(`${dic.fichaGrauFr} ${eq.fr}`);
    if (eq.yds) partesGrau.push(`${dic.fichaGrauYds} ${eq.yds}`);
    linhasFicha.push([dic.fichaEquivalenciaGrau, partesGrau.join(" · ")]);
  } else if (ficha.grauBoulder) {
    linhasFicha.push([dic.fichaGrauVScale, ficha.grauBoulder]);
  }
  if (ficha.grauArtificial) {
    linhasFicha.push([dic.fichaGrauArtificial, ficha.grauArtificial]);
  }
  if (ficha.tipoParede) {
    linhasFicha.push([dic.fichaInclinacaoParede, ficha.tipoParede]);
  }
  if (ficha.extensaoMetros) {
    linhasFicha.push([dic.fichaExtensao, `${ficha.extensaoMetros} m`]);
  }
  if (ficha.alturaMetros) {
    linhasFicha.push([dic.fichaAltura, `${ficha.alturaMetros} m`]);
  }
  if (ficha.numeroEnfiadas) {
    const sufixoMaior = ficha.comprimentoMaiorEnfiadaMetros
      ? dic.formatarMaiorEnfiada(ficha.comprimentoMaiorEnfiadaMetros)
      : "";
    linhasFicha.push([dic.fichaEnfiadas, `${ficha.numeroEnfiadas}${sufixoMaior}`]);
  }
  if (ficha.estiloProtecaoMultiplas) {
    linhasFicha.push([dic.fichaEstiloProtecao, ficha.estiloProtecaoMultiplas]);
  }
  if (ficha.protecoesIntermediarias || ficha.protecoesParada) {
    const partesProt: string[] = [];
    if (ficha.protecoesIntermediarias) {
      partesProt.push(
        dic.formatarProtecoesIntermediarias(ficha.protecoesIntermediarias)
      );
    }
    if (ficha.protecoesParada) {
      partesProt.push(dic.formatarProtecoesParada(ficha.protecoesParada));
    }
    linhasFicha.push([dic.fichaProtecoesFixas, partesProt.join(" · ")]);
  }
  if (ficha.tipoAncoragem) {
    linhasFicha.push([dic.fichaAncoragem, ficha.tipoAncoragem]);
  }
  if (ficha.equipamentoMovel) {
    linhasFicha.push([dic.fichaEquipamentoMovel, ficha.equipamentoMovel]);
  }
  if (ficha.exposicao) {
    linhasFicha.push([dic.fichaExposicao, ficha.exposicao]);
  }
  if (ficha.duracao) {
    linhasFicha.push([dic.fichaDuracao, ficha.duracao]);
  }
  if (ficha.conquistadores.length > 0) {
    linhasFicha.push([dic.fichaConquista, ficha.conquistadores.join(", ")]);
  }
  if (ficha.dataAbertura) {
    linhasFicha.push([dic.fichaDataAbertura, ficha.dataAbertura]);
  }
  if (ficha.dataManutencao) {
    linhasFicha.push([dic.fichaUltimaManutencao, ficha.dataManutencao]);
  }

  if (!ficha.destaque && linhasFicha.length === 0) {
    return "";
  }

  const seloDestaque = ficha.destaque
    ? `<div class="selo-destaque-via">${escaparHtml(dic.seloDestaqueSetor)}</div>`
    : "";
  const itensDl = linhasFicha
    .map(
      ([chave, valor]) =>
        `<div class="item-ficha-tecnica"><dt>${escaparHtml(chave)}</dt><dd>${escaparHtml(valor)}</dd></div>`
    )
    .join("\n              ");

  return `<section class="painel-detalhes-binarypb" aria-label="${escaparHtml(dic.fichaTecnicaAria)}">
            <div class="topo-ficha-tecnica">
              <h2>${escaparHtml(dic.fichaTecnicaTitulo)}</h2>
              ${seloDestaque}
            </div>
            ${linhasFicha.length > 0 ? `<dl class="grade-ficha-tecnica">\n              ${itensDl}\n            </dl>` : ""}
          </section>`;
}

function renderizarBannerTransparenciaTraducao(
  transparencia: TransparenciaTraducaoVitrine | undefined,
  idioma: IdiomaOficialAresta
): string {
  if (!transparencia || transparencia.status === "nenhum") {
    return "";
  }
  const dic = obterDicionarioVitrine(idioma);
  let mensagem: string;
  if (transparencia.status === "desatualizada") {
    mensagem = dic.avisoTraducaoDesatualizada;
  } else if (transparencia.status === "ia") {
    mensagem = dic.avisoTraducaoIa;
  } else {
    mensagem = dic.avisoConteudoOriginal(transparencia.idiomaOriginal.toUpperCase());
  }
  return `<p class="aviso-transparencia-traducao" role="note">${escaparHtml(mensagem)}</p>`;
}

function renderizarBlocosEnriquecidosBinaryPb(
  detalhes: DetalhesEntidadeVitrine | null | undefined,
  idioma: IdiomaOficialAresta
): string {
  if (!detalhes) {
    return "";
  }
  const dic = obterDicionarioVitrine(idioma);
  const secoes: string[] = [];

  const bannerTransparencia = renderizarBannerTransparenciaTraducao(
    detalhes.transparenciaTraducao,
    idioma
  );
  if (bannerTransparencia) {
    secoes.push(bannerTransparencia);
  }

  // 1. Pílulas de contagem por modalidade + logística do setor
  const chips: string[] = detalhes.estatisticasModalidades.map(
    (m) => `<span class="chip-detalhe">${m.quantidade} ${escaparHtml(m.rotulo)}</span>`
  );
  if (detalhes.logisticaSetor) {
    const log = detalhes.logisticaSetor;
    if (log.sinalDeCelular) {
      chips.push(`<span class="chip-detalhe">${escaparHtml(dic.logisticaSinalCelular)}</span>`);
    }
    if (log.amigavelACriancas) {
      chips.push(`<span class="chip-detalhe">${escaparHtml(dic.logisticaCriancas)}</span>`);
    }
    if (log.amigavelABebes) {
      chips.push(`<span class="chip-detalhe">${escaparHtml(dic.logisticaBebes)}</span>`);
    }
  }
  if (chips.length > 0) {
    secoes.push(
      `<div class="lista-chips-detalhes" aria-label="${escaparHtml(dic.resumoLogisticaAria)}">${chips.join("")}</div>`
    );
  }

  // 2. Ficha técnica da escalada
  const htmlFicha = renderizarBlocoFichaTecnicaEscalada(
    detalhes.fichaTecnicaEscalada,
    idioma
  );
  if (htmlFicha) {
    secoes.push(htmlFicha);
  }

  // 3. Descrições Markdown autorais e seções extras (isolando lang/dir apenas nos blocos em fallback original)
  if (detalhes.descricoesHtml.length > 0 || detalhes.secoesExtras.length > 0) {
    const attrFallback = detalhes.transparenciaTraducao
      ? ` lang="${escaparHtml(detalhes.transparenciaTraducao.idiomaOriginal)}" dir="${detalhes.transparenciaTraducao.dirConteudoOriginal}"`
      : "";
    const usarFallbackLegado =
      detalhes.transparenciaTraducao?.status === "original_fallback";

    const corpoDescricoes = detalhes.descricoesHtml
      .map((htmlBloco, idx) => {
        const blocoEmOriginal =
          detalhes.descricoesEmIdiomaOriginal?.[idx] ?? usarFallbackLegado;
        return blocoEmOriginal && attrFallback
          ? `<div class="bloco-idioma-original"${attrFallback}>${htmlBloco}</div>`
          : htmlBloco;
      })
      .join("\n            ");

    const corpoExtras = detalhes.secoesExtras
      .map((sec) => {
        const attrTitulo =
          sec.tituloEmIdiomaOriginal && attrFallback ? attrFallback : "";
        const attrSubtitulo =
          sec.subtituloEmIdiomaOriginal && attrFallback ? attrFallback : "";
        const corpoEmOriginal = sec.emIdiomaOriginal ?? usarFallbackLegado;
        const subHtml = sec.subtitulo
          ? `<p class="subtitulo-secao-markdown"${attrSubtitulo}>${escaparHtml(sec.subtitulo)}</p>`
          : "";
        const corpoSecHtml =
          corpoEmOriginal && attrFallback
            ? `<div class="bloco-idioma-original"${attrFallback}>${sec.html}</div>`
            : sec.html;
        return `<div class="subsecao-markdown"><h3${attrTitulo}>${escaparHtml(sec.titulo)}</h3>${subHtml}${corpoSecHtml}</div>`;
      })
      .join("\n            ");

    secoes.push(
      `<section class="painel-detalhes-binarypb prosa-markdown" aria-label="${escaparHtml(dic.secaoSobreAria)}">
            <h2>${escaparHtml(dic.secaoSobreTitulo)}</h2>
            <div class="conteudo-autoral-croqui">
            ${corpoDescricoes}
            ${corpoExtras}
            </div>
          </section>`
    );
  }

  // 4. Créditos, associação local e apoiadores do pico
  if (detalhes.institucionalPico) {
    const inst = detalhes.institucionalPico;
    const blocosInst: string[] = [];
    if (inst.creditos.length > 0) {
      blocosInst.push(
        `<p class="linha-institucional"><strong>${escaparHtml(dic.rotuloCreditosGuia)}</strong> ${escaparHtml(inst.creditos.join(", "))}</p>`
      );
    }
    if (inst.nomeAssociacao) {
      const linkAssoc = inst.urlFiliacaoAssociacao
        ? `<a class="link-abrir-app" href="${escaparHtml(inst.urlFiliacaoAssociacao)}" target="_blank" rel="noopener noreferrer">${escaparHtml(inst.nomeAssociacao)} ↗</a>`
        : escaparHtml(inst.nomeAssociacao);
      blocosInst.push(
        `<p class="linha-institucional"><strong>${escaparHtml(dic.rotuloAssociacaoLocal)}</strong> ${linkAssoc}</p>`
      );
    }
    if (inst.patrocinadores.length > 0) {
      const itensPat = inst.patrocinadores
        .map((p) => {
          const rotulo = p.mensagem
            ? `${escaparHtml(p.nome)} (${escaparHtml(p.mensagem)})`
            : escaparHtml(p.nome);
          return p.urlLink
            ? `<a class="link-abrir-app" href="${escaparHtml(p.urlLink)}" target="_blank" rel="noopener noreferrer">${rotulo} ↗</a>`
            : rotulo;
        })
        .join(" · ");
      blocosInst.push(
        `<p class="linha-institucional"><strong>${escaparHtml(dic.rotuloApoioLocal)}</strong> ${itensPat}</p>`
      );
    }
    secoes.push(
      `<section class="painel-detalhes-binarypb" aria-label="${escaparHtml(dic.secaoInstitucionalAria)}">
            <h2>${escaparHtml(dic.secaoInstitucionalTitulo)}</h2>
            ${blocosInst.join("\n            ")}
          </section>`
    );
  }

  return secoes.join("\n          ");
}

const MAPA_DASH_ESTILO_TRACO = new Map<number, string>([
  [LinhaTrajeto_EstiloTraco.TRACEJADO, ' stroke-dasharray="12 6"'],
  [LinhaTrajeto_EstiloTraco.PONTILHADO, ' stroke-dasharray="3 5"'],
  [LinhaTrajeto_EstiloTraco.CAMINHADA, ' stroke-dasharray="8 4"'],
]);

const MAPA_SIMBOLO_PADRAO_MARCADOR = new Map<number, string>([
  [NoTrajeto_TipoNo.INICIO_AGACHADO, "SS"],
  [NoTrajeto_TipoNo.FIM_TOP, "T"],
  [NoTrajeto_TipoNo.PROTECAO_FIXA, "X"],
  [NoTrajeto_TipoNo.PARADA_INTERMEDIARIA, "XX"],
  [NoTrajeto_TipoNo.TOP_PARADA, "XX"],
  [NoTrajeto_TipoNo.CRUX, "★"],
  [NoTrajeto_TipoNo.PROTECAO_MOVEL, "△"],
  [NoTrajeto_TipoNo.PROTECAO_PITON, "P"],
  [NoTrajeto_TipoNo.PROTECAO_FITA, "O"],
  [NoTrajeto_TipoNo.BURACO_CLIFF, "•"],
  [NoTrajeto_TipoNo.SETA_DIRECIONAL, "▲"],
]);

function renderizarTextoRotuloSvg(
  x: number,
  y: number,
  texto: string,
  tamanhoFonte: number
): string {
  return `<text x="${x}" y="${y}" text-anchor="middle" dominant-baseline="central" fill="#ffffff" stroke="#000000" stroke-width="3" paint-order="stroke" font-size="${tamanhoFonte}" font-weight="800">${escaparHtml(texto)}</text>`;
}

function renderizarMarcadorLinhaSvg(
  m: MarcadorLinhaSvgVitrine,
  corBase: string,
  corDestaque: string
): string {
  const attrTransform =
    m.anguloGraus !== 0
      ? ` transform="rotate(${m.anguloGraus} ${m.x} ${m.y})"`
      : "";
  const textoSimbolo =
    m.rotulo || MAPA_SIMBOLO_PADRAO_MARCADOR.get(m.tipo) || "";
  const tagTexto = textoSimbolo
    ? `<text x="${m.x}" y="${m.y}" text-anchor="middle" dominant-baseline="central" fill="#11120f" font-size="${m.tamanhoFonte}" font-weight="900">${escaparHtml(textoSimbolo)}</text>`
    : "";
  return `<g${attrTransform}><circle cx="${m.x}" cy="${m.y}" r="${m.raio + 3}" fill="none" stroke="${corDestaque}" stroke-opacity="0.7" stroke-width="4" /><circle cx="${m.x}" cy="${m.y}" r="${m.raio}" fill="${corBase}" stroke="#11120f" stroke-width="2" />${tagTexto}</g>`;
}

function renderizarElementoDestaqueSvg(
  el: ElementoDestaqueMapaVitrine
): string {
  if (el.tipo === "linha") {
    const attrDash = MAPA_DASH_ESTILO_TRACO.get(el.estilo) ?? "";
    const dEscapado = escaparHtml(el.caminhoSvg);
    const marcadoresSvg = el.marcadores
      .map((m) => renderizarMarcadorLinhaSvg(m, el.corBase, el.corDestaque))
      .join("");
    return `<g><path d="${dEscapado}" fill="none" stroke="${el.corDestaque}" stroke-opacity="0.55" stroke-width="${el.espessura + 6}" stroke-linecap="round" stroke-linejoin="round" /><path d="${dEscapado}" fill="none" stroke="#000000" stroke-opacity="0.72" stroke-width="${el.espessura + 2.5}" stroke-linecap="round" stroke-linejoin="round"${attrDash} /><path d="${dEscapado}" fill="none" stroke="${el.corBase}" stroke-width="${el.espessura}" stroke-linecap="round" stroke-linejoin="round"${attrDash} />${marcadoresSvg}</g>`;
  }

  if (el.tipo === "circulo") {
    const opacidadeFill = el.preenchido ? "0.28" : "0";
    const rotuloSvg = el.textoVisivel
      ? renderizarTextoRotuloSvg(el.cx, el.cy, el.textoVisivel, el.tamanhoFonte)
      : "";
    return `<g><circle cx="${el.cx}" cy="${el.cy}" r="${el.raio + 2}" fill="none" stroke="${el.corDestaque}" stroke-opacity="0.65" stroke-width="6" /><circle cx="${el.cx}" cy="${el.cy}" r="${el.raio}" fill="${el.corBase}" fill-opacity="${opacidadeFill}" stroke="${el.corBase}" stroke-width="3" />${rotuloSvg}</g>`;
  }

  if (el.tipo === "retangulo") {
    const x = el.cx - el.largura / 2;
    const y = el.cy - el.altura / 2;
    const attrRot =
      el.anguloGraus !== 0
        ? ` transform="rotate(${el.anguloGraus} ${el.cx} ${el.cy})"`
        : "";
    const opacidadeFill = el.preenchido ? "0.28" : "0";
    const rotuloSvg = el.textoVisivel
      ? renderizarTextoRotuloSvg(el.cx, el.cy, el.textoVisivel, el.tamanhoFonte)
      : "";
    return `<g${attrRot}><rect x="${x}" y="${y}" width="${el.largura}" height="${el.altura}" rx="4" fill="none" stroke="${el.corDestaque}" stroke-opacity="0.65" stroke-width="6" /><rect x="${x}" y="${y}" width="${el.largura}" height="${el.altura}" rx="4" fill="${el.corBase}" fill-opacity="${opacidadeFill}" stroke="${el.corBase}" stroke-width="3" />${rotuloSvg}</g>`;
  }

  const opacidadeFill = el.preenchido ? "0.28" : "0";
  const pontosEscapados = escaparHtml(el.pontosSvg);
  const rotuloSvg = el.textoVisivel
    ? renderizarTextoRotuloSvg(
        el.centroX,
        el.centroY,
        el.textoVisivel,
        el.tamanhoFonte
      )
    : "";
  return `<g><polygon points="${pontosEscapados}" fill="none" stroke="${el.corDestaque}" stroke-opacity="0.65" stroke-width="6" stroke-linejoin="round" /><polygon points="${pontosEscapados}" fill="${el.corBase}" fill-opacity="${opacidadeFill}" stroke="${el.corBase}" stroke-width="3" stroke-linejoin="round" />${rotuloSvg}</g>`;
}

function renderizarPreviaMapaEscaladaHtml(
  previa: PreviaMapaEscaladaVitrine,
  entidade: ResumoEntidadeLink,
  deepLinkMapaApp: string,
  idioma: IdiomaOficialAresta
): string {
  const w = previa.larguraMapa;
  const h = previa.alturaMapa;
  const razao = (w / h).toFixed(5);
  const j = previa.janelaSpotlight;
  const camadaSpotlightSvg = j
    ? `<defs><filter id="desfoqueSpotlightMapa" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="${j.desfoque}" /></filter><mask id="mascaraSpotlightMapa"><rect x="0" y="0" width="${w}" height="${h}" fill="#ffffff" /><rect x="${j.x}" y="${j.y}" width="${j.largura}" height="${j.altura}" rx="${j.raioBorda}" ry="${j.raioBorda}" fill="#000000" filter="url(#desfoqueSpotlightMapa)" /></mask></defs><rect x="0" y="0" width="${w}" height="${h}" fill="#000000" fill-opacity="0.44" mask="url(#mascaraSpotlightMapa)" />`
    : "";
  const elementosSvg = previa.elementosDestaque
    .map(renderizarElementoDestaqueSvg)
    .join("");
  const altMapa = obterDicionarioVitrine(idioma).altMapaEscalada(
    entidade.nome,
    entidade.croqui_nome
  );

  return `<figure class="previa-mapa-escalada">
          <div class="palco-mapa-estatico" style="aspect-ratio: ${w} / ${h}; --razao-mapa: ${razao};">
            <img class="imagem-mapa-estatico" src="${escaparHtml(previa.urlImagem)}" width="${w}" height="${h}" alt="${escaparHtml(altMapa)}" loading="eager" decoding="async">
            <svg class="camada-destaque-mapa" viewBox="0 0 ${w} ${h}" aria-hidden="true" focusable="false">${camadaSpotlightSvg}${elementosSvg}</svg>
          </div>
          <figcaption class="barra-conversao-mapa">
            <a class="link-conversao-mapa link-abrir-mapa-app" href="#bannerDownloadApp" data-deep-link="${escaparHtml(deepLinkMapaApp)}">
              <span class="texto-conversao-mapa">${escaparHtml(previa.textoBarraConversao)}</span>
            </a>
          </figcaption>
        </figure>`;
}

function renderizarBannerMapaThumbnailHtml(
  banner: BannerMapaThumbnailVitrine | undefined,
  deepLinkMapaApp: string
): string {
  if (!banner) {
    return "";
  }
  return `<a class="banner-mapa-thumbnail link-abrir-mapa-app" href="#bannerDownloadApp" data-deep-link="${escaparHtml(deepLinkMapaApp)}">
            <img class="imagem-fundo-mapa-thumbnail" src="${escaparHtml(banner.urlImagemFundo)}" alt="" aria-hidden="true" loading="lazy" decoding="async">
            <span class="velo-escuro-mapa-thumbnail" aria-hidden="true"></span>
            <span class="botao-central-mapa-thumbnail">${escaparHtml(banner.textoBotao)}</span>
          </a>`;
}

/**
 * Renderiza a página HTML SSR de uma entidade (`croqui`, `grupo`, `setor` ou `escalada`)
 * na rota `https://arestaclimb.com[/<lang>]/croquis/<uid>/<slug>`, preservando `aresta://`
 * e `apple-itunes-app` sem prefixo de idioma para compatibilidade total com `aresta_app`.
 */
export function renderizarPaginaEntidade(
  entidade: ResumoEntidadeLink,
  rota: MetadadosRotaLink,
  detalhesBinaryPb?: DetalhesEntidadeVitrine | null,
  versaoThumbnail?: string | null,
  idioma: IdiomaOficialAresta = "pt"
): string {
  const metaIdioma = obterMetadadosIdiomaVitrine(idioma);
  const dic = obterDicionarioVitrine(idioma);
  const dir = metaIdioma.eh_rtl ? "rtl" : "ltr";

  const tituloOg = escaparHtml(construirTituloOpenGraph(entidade, idioma));
  const descricaoOg = escaparHtml(
    construirDescricaoOpenGraph(
      entidade,
      rota.abrir_mapa,
      detalhesBinaryPb?.textoResumoPlano,
      idioma
    )
  );
  const metaRobotsPlaceholder =
    entidade.tipo === "escalada" && ehNomeEscaladaPlaceholder(entidade.nome)
      ? `\n  <meta name="robots" content="noindex, follow">`
      : "";
  const possuiThumbnailPropria = Boolean(entidade.id_slug);
  const imagemOg = construirUrlThumbnailOg(entidade.id_slug, versaoThumbnail);
  const tipoImagemOg = possuiThumbnailPropria ? "image/webp" : "image/png";
  const larguraImagemOg = possuiThumbnailPropria ? "600" : "1200";
  const alturaImagemOg = possuiThumbnailPropria ? "600" : "630";

  const slugCanonico = construirSlugCanonicoEntidade(entidade);
  const caminhoCanonico = construirCaminhoVitrineEntidade(
    entidade.uid,
    slugCanonico
  );
  const urlCanonicaPt = construirUrlCanonicaVitrine(entidade);
  const urlLocalizada = construirUrlLocalizadaVitrine(idioma, caminhoCanonico);
  const deepLinkApp = `aresta://arestaclimb.com${caminhoCanonico}`;
  const deepLinkMapaApp = `${deepLinkApp}?mapa=1`;

  const breadcrumbs = construirBreadcrumbs(entidade, idioma);
  const breadcrumbsHtml = breadcrumbs
    .map((b) =>
      b.caminho
        ? `<a href="${escaparHtml(b.caminho)}">${escaparHtml(b.nome)}</a>`
        : `<span aria-current="page">${escaparHtml(b.nome)}</span>`
    )
    .join('<span class="sep-bc" aria-hidden="true">›</span>');

  const localizacao = formatarLocalizacao(entidade.cidade, entidade.estado);
  const rotuloTipo = obterRotuloTipoEntidade(entidade, idioma);
  const modalidadeFormatada = formatarModalidade(
    entidade.escalada_tipo,
    idioma
  );
  const nomeSetorLimpo = entidade.setor_nome
    ? removerPrefixoRedundante(entidade.setor_nome, "Setor")
    : null;
  const nomeGrupoLimpo = entidade.grupo_nome
    ? removerPrefixoRedundante(entidade.grupo_nome, "Grupo")
    : null;
  const urlGoogleMaps = resolverUrlGoogleMapsCroqui(entidade);

  const partesSubtitulo: string[] = [];
  if (localizacao) partesSubtitulo.push(localizacao);
  if (modalidadeFormatada) partesSubtitulo.push(modalidadeFormatada);
  if (entidade.escalada_grau) {
    partesSubtitulo.push(dic.subtituloGraduacao(entidade.escalada_grau));
  }
  if (partesSubtitulo.length === 0) partesSubtitulo.push(rotuloTipo);
  const subtituloResumo = escaparHtml(partesSubtitulo.join(" • "));

  // Não serializa parâmetros crus da query string (utm_source/utm_medium) no HTML SSR cacheável:
  // o script client-side abaixo lê `window.location.search` no navegador, evitando XSS refletido / cache poisoning.
  const payloadTelemetriaJson = serializarJsonSeguroParaScript({
    uid: entidade.uid,
    tipo: entidade.tipo,
    id_slug: entidade.id_slug,
    abrir_mapa: false,
    origem_link: null,
    utm_source: null,
    utm_medium: null,
  });

  const cardsContextoHtml: string[] = [];
  if (entidade.tipo !== "croqui") {
    const hrefCroqui = construirCaminhoLocalizadoVitrine(
      idioma,
      construirCaminhoVitrineEntidade(
        entidade.croqui_uid,
        construirSlugCanonicoEntidade({
          tipo: "croqui",
          nome: entidade.croqui_nome,
          croqui_nome: entidade.croqui_nome,
          cidade: entidade.cidade,
          estado: entidade.estado,
        })
      )
    );
    cardsContextoHtml.push(
      `<li><a class="card-contexto card-contexto-link" href="${escaparHtml(hrefCroqui)}">
              <span class="icone-contexto" aria-hidden="true">⛰</span>
              <div class="texto-contexto">
                <strong>${escaparHtml(dic.cardCroquiTitulo(entidade.croqui_nome))}</strong>
                <span>${escaparHtml(dic.cardCroquiSub)}</span>
              </div>
            </a></li>`
    );
  }
  if (nomeGrupoLimpo) {
    const hrefGrupo = entidade.grupo_uid
      ? construirCaminhoLocalizadoVitrine(
          idioma,
          construirCaminhoVitrineEntidade(
            entidade.grupo_uid,
            construirSlugCanonicoEntidade({
              tipo: "grupo",
              nome: entidade.grupo_nome!,
              croqui_nome: entidade.croqui_nome,
              cidade: entidade.cidade,
              estado: entidade.estado,
            })
          )
        )
      : null;
    const conteudoGrupo = `<span class="icone-contexto" aria-hidden="true">🧭</span>
              <div class="texto-contexto">
                <strong>${escaparHtml(dic.cardGrupoTitulo(nomeGrupoLimpo))}</strong>
                <span>${escaparHtml(dic.cardGrupoSub)}</span>
              </div>`;
    cardsContextoHtml.push(
      hrefGrupo
        ? `<li><a class="card-contexto card-contexto-link" href="${escaparHtml(hrefGrupo)}">${conteudoGrupo}</a></li>`
        : `<li class="card-contexto">${conteudoGrupo}</li>`
    );
  }
  if (nomeSetorLimpo) {
    const hrefSetor = entidade.setor_uid
      ? construirCaminhoLocalizadoVitrine(
          idioma,
          construirCaminhoVitrineEntidade(
            entidade.setor_uid,
            construirSlugCanonicoEntidade({
              tipo: "setor",
              nome: entidade.setor_nome!,
              croqui_nome: entidade.croqui_nome,
              cidade: entidade.cidade,
              estado: entidade.estado,
            })
          )
        )
      : null;
    const conteudoSetor = `<span class="icone-contexto" aria-hidden="true">📍</span>
              <div class="texto-contexto">
                <strong>${escaparHtml(dic.cardSetorTitulo(nomeSetorLimpo))}</strong>
                <span>${escaparHtml(dic.cardSetorSub)}</span>
              </div>`;
    cardsContextoHtml.push(
      hrefSetor
        ? `<li><a class="card-contexto card-contexto-link" href="${escaparHtml(hrefSetor)}">${conteudoSetor}</a></li>`
        : `<li class="card-contexto">${conteudoSetor}</li>`
    );
  }
  if (entidade.escalada_grau) {
    cardsContextoHtml.push(
      `<li class="card-contexto">
              <span class="icone-contexto badge-grau" dir="ltr" aria-hidden="true">${escaparHtml(entidade.escalada_grau)}</span>
              <div class="texto-contexto">
                <strong>${escaparHtml(dic.cardGraduacaoTitulo(entidade.escalada_grau))}</strong>
                <span>${escaparHtml(dic.cardGraduacaoSub)}</span>
              </div>
            </li>`
    );
  }
  if (modalidadeFormatada) {
    cardsContextoHtml.push(
      `<li class="card-contexto">
              <span class="icone-contexto" aria-hidden="true">🧗</span>
              <div class="texto-contexto">
                <strong>${escaparHtml(dic.cardModalidadeTitulo(modalidadeFormatada))}</strong>
                <span>${escaparHtml(dic.cardModalidadeSub)}</span>
              </div>
            </li>`
    );
  }
  if (urlGoogleMaps) {
    cardsContextoHtml.push(
      `<li><a class="card-contexto card-contexto-link" href="${escaparHtml(urlGoogleMaps)}" target="_blank" rel="noopener noreferrer">
              <span class="icone-contexto" aria-hidden="true">🗺</span>
              <div class="texto-contexto">
                <strong>${escaparHtml(dic.cardMapsTitulo)}</strong>
                <span>${localizacao ? `${escaparHtml(localizacao)} • ` : ""}${escaparHtml(dic.cardMapsSub)}</span>
              </div>
            </a></li>`
    );
  } else if (localizacao) {
    cardsContextoHtml.push(
      `<li class="card-contexto">
              <span class="icone-contexto" aria-hidden="true">🗺</span>
              <div class="texto-contexto">
                <strong>${escaparHtml(dic.cardLocalizacaoTitulo(localizacao))}</strong>
                <span>${escaparHtml(dic.cardLocalizacaoSub)}</span>
              </div>
            </li>`
    );
  }

  const blocosEnriquecidosHtml = renderizarBlocosEnriquecidosBinaryPb(
    detalhesBinaryPb,
    idioma
  );
  const previaMapa =
    entidade.tipo === "escalada"
      ? detalhesBinaryPb?.previaMapaEscalada
      : undefined;
  const classeCartao = previaMapa
    ? "cartao-entidade cartao-com-previa-mapa"
    : "cartao-entidade";
  const blocoMidiaHeroHtml = previaMapa
    ? renderizarPreviaMapaEscaladaHtml(
        previaMapa,
        entidade,
        deepLinkMapaApp,
        idioma
      )
    : `<div class="hero-midia">
          <img class="miniatura" src="${escaparHtml(imagemOg)}" alt="${tituloOg}">
          <div class="hero-gradiente"></div>
        </div>`;
  const bannerMapaThumbnailHtml = renderizarBannerMapaThumbnailHtml(
    detalhesBinaryPb?.bannerMapaThumbnail,
    deepLinkMapaApp
  );

  const listaRelacionadas =
    entidade.tipo === "escalada"
      ? (detalhesBinaryPb?.viasIrmasSetor ?? [])
      : (entidade.subentidades ?? []);
  const tituloRelacionadas =
    entidade.tipo === "escalada" && listaRelacionadas.length > 0
      ? dic.tituloViasIrmas(listaRelacionadas.length)
      : undefined;
  const secaoSubentidadesHtml = renderizarSecaoSubentidades(
    entidade,
    listaRelacionadas,
    idioma,
    tituloRelacionadas
  );

  return `<!DOCTYPE html>
<html lang="${metaIdioma.codigo_bcp47}" dir="${dir}" data-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">${metaRobotsPlaceholder}
  <title>${tituloOg}</title>
  <meta name="description" content="${descricaoOg}">
  <link rel="canonical" href="${escaparHtml(urlLocalizada)}">
  ${renderizarTagsHreflangVitrine(caminhoCanonico)}
  <meta property="og:type" content="website">
  <meta property="og:locale" content="${metaIdioma.og_locale}">
  <meta property="og:site_name" content="${escaparHtml(dic.nomeSite)}">
  <meta property="og:title" content="${tituloOg}">
  <meta property="og:description" content="${descricaoOg}">
  <meta property="og:url" content="${escaparHtml(urlLocalizada)}">
  <meta property="og:image" content="${escaparHtml(imagemOg)}">
  <meta property="og:image:secure_url" content="${escaparHtml(imagemOg)}">
  <meta property="og:image:type" content="${tipoImagemOg}">
  <meta property="og:image:width" content="${larguraImagemOg}">
  <meta property="og:image:height" content="${alturaImagemOg}">
  <meta property="og:image:alt" content="${tituloOg}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${tituloOg}">
  <meta name="twitter:description" content="${descricaoOg}">
  <meta name="twitter:image" content="${escaparHtml(imagemOg)}">
  <meta name="twitter:image:alt" content="${tituloOg}">
  <meta name="apple-itunes-app" content="app-id=6776467893, app-argument=${escaparHtml(urlCanonicaPt)}">
  ${TAGS_FAVICON_SITE}
  ${renderizarJsonLdBreadcrumbs(breadcrumbs, urlLocalizada)}
  ${SCRIPT_INICIALIZACAO_TEMA}
  <script defer src="${URL_SCRIPT_UMAMI}" data-website-id="${ID_WEBSITE_UMAMI}"></script>
  <style>${renderizarEstilosFonteArabeSameOrigin(idioma, true)}${ESTILOS_BASE_DESIGN_SYSTEM}
    .pagina-main {
      flex: 1;
      width: 100%;
      display: flex;
      flex-direction: column;
      align-items: center;
    }
    .envoltorio-vitrine {
      width: 100%;
      max-width: 960px;
      display: flex;
      flex-direction: column;
      gap: 24px;
    }
    .cartao-entidade {
      width: 100%;
      max-width: 540px;
      margin: 0 auto;
      display: flex;
      flex-direction: column;
    }
    .hero-midia {
      width: 100%;
      aspect-ratio: 1 / 1;
      position: relative;
      overflow: hidden;
      background: var(--bg-soft);
    }
    .miniatura {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }
    .hero-gradiente {
      position: absolute;
      inset: 0;
      background: linear-gradient(
        to bottom,
        transparent 52%,
        color-mix(in srgb, var(--bg) 82%, transparent) 84%,
        var(--bg) 100%
      );
      pointer-events: none;
    }
    .conteudo-entidade {
      position: relative;
      z-index: 2;
      margin-top: -54px;
      padding: 0 20px 28px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .cartao-com-previa-mapa .conteudo-entidade {
      margin-top: 0;
      padding-top: 20px;
    }
    .previa-mapa-escalada {
      width: 100%;
      background: #0d0e0b;
      display: flex;
      flex-direction: column;
      border-bottom: 1px solid var(--line);
    }
    .palco-mapa-estatico {
      position: relative;
      width: 100%;
      max-width: min(100%, calc(640px * var(--razao-mapa, 1)));
      margin: 0 auto;
      overflow: hidden;
      background: #0d0e0b;
      user-select: none;
    }
    .imagem-mapa-estatico {
      width: 100%;
      height: 100%;
      display: block;
    }
    .camada-destaque-mapa {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      pointer-events: none;
    }
    .barra-conversao-mapa {
      background: color-mix(in srgb, var(--accent) 14%, var(--surface));
      border-top: 1px solid color-mix(in srgb, var(--accent) 36%, var(--line));
    }
    .link-conversao-mapa {
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 11px 16px;
      text-align: center;
      font-size: 12.8px;
      font-weight: 750;
      line-height: 1.4;
      color: var(--accent);
      transition: background-color 0.15s ease;
    }
    .link-conversao-mapa:hover {
      background: color-mix(in srgb, var(--accent) 22%, var(--surface));
    }
    .banner-mapa-thumbnail {
      position: relative;
      width: 100%;
      height: 164px;
      border-radius: var(--radius-md);
      overflow: hidden;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
      background: #141612;
      border: 1px solid var(--line);
      box-shadow: var(--shadow-sm);
    }
    .imagem-fundo-mapa-thumbnail {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: cover;
      filter: blur(3px) brightness(0.62);
      transform: scale(1.06);
    }
    .velo-escuro-mapa-thumbnail {
      position: absolute;
      inset: 0;
      background: rgba(0, 0, 0, 0.34);
    }
    .botao-central-mapa-thumbnail {
      position: relative;
      z-index: 1;
      padding: 11px 20px;
      border-radius: var(--radius-full);
      background: color-mix(in srgb, var(--accent) 88%, #000000);
      border: 1px solid rgba(255, 255, 255, 0.28);
      color: #ffffff;
      font-size: 13.5px;
      font-weight: 800;
      text-align: center;
      box-shadow: 0 8px 22px rgba(0, 0, 0, 0.38);
      transition: transform 0.15s ease, background-color 0.15s ease;
    }
    .banner-mapa-thumbnail:hover .botao-central-mapa-thumbnail {
      transform: translateY(-1px);
      background: var(--accent);
    }
    .breadcrumbs {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      font-size: 12.5px;
      color: var(--muted);
    }
    .breadcrumbs a:hover {
      color: var(--accent);
      text-decoration: underline;
    }
    .sep-bc {
      opacity: 0.6;
    }
    .etiqueta {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: 0.1em;
      color: var(--accent);
      margin-bottom: 4px;
    }
    .etiqueta::before {
      content: "";
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--accent);
    }
    h1 {
      font-size: clamp(26px, 6vw, 34px);
      line-height: 1.1;
      font-weight: 900;
      letter-spacing: -0.03em;
      color: var(--text);
    }
    .subtitulo-entidade {
      font-size: 13px;
      font-weight: 750;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--sage-deep);
    }
    .banner-app {
      background: var(--surface);
      border: 1px solid var(--line);
      border-radius: var(--radius-md);
      padding: 18px;
      box-shadow: var(--shadow-sm);
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .banner-app-topo {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 11.5px;
      font-weight: 850;
      letter-spacing: 0.09em;
      text-transform: uppercase;
      color: var(--accent);
    }
    .banner-app-desc {
      font-size: 13.5px;
      color: var(--muted);
      line-height: 1.45;
    }
    .acao-abrir-app-mobile {
      padding-top: 4px;
      text-align: center;
      font-size: 13px;
      color: var(--muted);
    }
    .link-abrir-app {
      color: var(--accent);
      font-weight: 700;
      margin-inline-start: 4px;
    }
    .link-abrir-app:hover {
      text-decoration: underline;
    }
    .lista-cards-contexto {
      list-style: none;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .card-contexto {
      background: var(--surface);
      border: 1px solid var(--line);
      border-radius: var(--radius-md);
      padding: 12px 14px;
      display: flex;
      align-items: center;
      gap: 14px;
      transition: border-color 0.15s ease, transform 0.15s ease;
    }
    .card-contexto-link:hover {
      border-color: var(--accent);
      transform: translateY(-1px);
    }
    .icone-contexto {
      width: 42px;
      height: 42px;
      border-radius: 12px;
      background: color-mix(in srgb, var(--accent) 14%, transparent);
      color: var(--accent);
      display: grid;
      place-items: center;
      font-size: 18px;
      font-weight: 800;
      flex-shrink: 0;
    }
    .icone-contexto.badge-grau {
      font-size: 14px;
      border: 1px solid color-mix(in srgb, var(--accent) 45%, transparent);
    }
    .texto-contexto {
      display: flex;
      flex-direction: column;
      min-width: 0;
    }
    .texto-contexto strong {
      font-size: 14.5px;
      font-weight: 750;
      color: var(--text);
    }
    .texto-contexto span {
      font-size: 12.5px;
      color: var(--muted);
    }
    .secao-subentidades {
      width: 100%;
      max-width: 540px;
      margin: 0 auto 36px;
      padding: 0 20px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .cabecalho-subentidades h2 {
      font-size: 19px;
      font-weight: 850;
      letter-spacing: -0.02em;
    }
    .cabecalho-subentidades span {
      font-size: 13px;
      color: var(--muted);
    }
    .lista-subentidades {
      list-style: none;
      display: grid;
      grid-template-columns: 1fr;
      gap: 8px;
    }
    .item-subentidade {
      background: var(--surface);
      border: 1px solid var(--line);
      border-radius: var(--radius-sm);
      padding: 12px 16px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      transition: border-color 0.15s ease, transform 0.15s ease;
    }
    .item-subentidade:hover {
      border-color: var(--accent);
      transform: translateY(-1px);
    }
    .sub-info {
      display: flex;
      flex-direction: column;
      min-width: 0;
    }
    .sub-info strong {
      font-size: 14.5px;
      font-weight: 750;
    }
    .sub-info span {
      font-size: 12px;
      color: var(--muted);
    }
    .sub-grau {
      padding: 4px 10px;
      border-radius: var(--radius-full);
      background: color-mix(in srgb, var(--accent) 14%, transparent);
      border: 1px solid color-mix(in srgb, var(--accent) 40%, transparent);
      color: var(--accent);
      font-size: 12.5px;
      font-weight: 800;
      flex-shrink: 0;
    }
    .sub-seta {
      color: var(--muted);
      font-weight: 700;
    }
    .lista-chips-detalhes {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .chip-detalhe {
      padding: 5px 11px;
      border-radius: var(--radius-full);
      background: var(--surface);
      border: 1px solid var(--line);
      font-size: 12.5px;
      font-weight: 700;
      color: var(--text);
    }
    .painel-detalhes-binarypb {
      background: var(--surface);
      border: 1px solid var(--line);
      border-radius: var(--radius-md);
      padding: 16px 18px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .painel-detalhes-binarypb h2 {
      font-size: 15.5px;
      font-weight: 850;
      letter-spacing: -0.01em;
    }
    .topo-ficha-tecnica {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
    }
    .selo-destaque-via {
      padding: 3px 10px;
      border-radius: var(--radius-full);
      background: color-mix(in srgb, var(--accent) 16%, transparent);
      color: var(--accent);
      font-size: 11.5px;
      font-weight: 800;
    }
    .grade-ficha-tecnica {
      display: grid;
      grid-template-columns: 1fr;
      gap: 8px;
    }
    .item-ficha-tecnica {
      display: flex;
      flex-direction: column;
      gap: 1px;
      padding-top: 6px;
      border-top: 1px solid color-mix(in srgb, var(--line) 60%, transparent);
    }
    .item-ficha-tecnica dt {
      font-size: 11.5px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--muted);
      font-weight: 700;
    }
    .item-ficha-tecnica dd {
      font-size: 14px;
      font-weight: 650;
      color: var(--text);
    }
    .prosa-markdown p, .prosa-markdown ul, .prosa-markdown ol {
      font-size: 14px;
      line-height: 1.6;
      color: var(--text);
    }
    .prosa-markdown ul, .prosa-markdown ol {
      padding-inline-start: 20px;
    }
    .prosa-markdown h3, .prosa-markdown h4 {
      font-size: 14px;
      font-weight: 800;
      margin-top: 4px;
    }
    .prosa-markdown small {
      color: var(--muted);
      font-size: 12.5px;
    }
    .prosa-markdown a {
      color: var(--accent);
      text-decoration: underline;
    }
    .subsecao-markdown {
      padding-top: 8px;
      border-top: 1px solid color-mix(in srgb, var(--line) 60%, transparent);
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .linha-institucional {
      font-size: 13.5px;
      color: var(--muted);
    }
    .linha-institucional strong {
      color: var(--text);
    }
    @media (min-width: 820px) {
      .pagina-main {
        padding: 40px 24px;
      }
      .cartao-entidade {
        max-width: 960px;
        display: grid;
        grid-template-columns: 400px 1fr;
        background: var(--surface);
        border: 1px solid var(--line);
        border-radius: var(--radius-lg);
        box-shadow: var(--shadow);
        overflow: hidden;
        align-items: stretch;
      }
      .cartao-entidade.cartao-com-previa-mapa {
        grid-template-columns: minmax(360px, 460px) 1fr;
        align-items: start;
      }
      .cartao-com-previa-mapa .previa-mapa-escalada {
        border-bottom: none;
        border-inline-end: 1px solid var(--line);
      }
      .hero-midia {
        height: 100%;
        min-height: 420px;
      }
      .hero-gradiente {
        display: none;
      }
      .conteudo-entidade {
        margin-top: 0;
        padding: 32px 36px;
      }
      .banner-app, .card-contexto, .painel-detalhes-binarypb, .chip-detalhe {
        background: var(--bg);
      }
      .grade-ficha-tecnica {
        grid-template-columns: 1fr 1fr;
        gap: 10px 18px;
      }
      .acao-abrir-app-mobile {
        display: none;
      }
      .secao-subentidades {
        max-width: 960px;
        padding: 0;
      }
      .lista-subentidades {
        grid-template-columns: 1fr 1fr;
      }
    }
  </style>
</head>
<body>
  ${renderizarCabecalhoSite(false, idioma, caminhoCanonico)}
  <main class="pagina-main">
    <div class="envoltorio-vitrine">
      <article class="${classeCartao}">
        ${blocoMidiaHeroHtml}
        <div class="conteudo-entidade">
          <nav class="breadcrumbs" aria-label="${escaparHtml(dic.navegacaoEstruturalAria)}">${breadcrumbsHtml}</nav>
          <div class="cabecalho-entidade">
            <div class="etiqueta">${escaparHtml(rotuloTipo)}${rota.abrir_mapa ? ` • ${escaparHtml(dic.mapaInterativo)}` : ""}</div>
            <h1>${escaparHtml(entidade.nome)}${entidade.escalada_grau ? ` (${escaparHtml(entidade.escalada_grau)})` : ""}</h1>
          </div>
          <p class="subtitulo-entidade">${subtituloResumo}</p>
          ${bannerMapaThumbnailHtml}
          ${blocosEnriquecidosHtml}
          <section class="banner-app" id="bannerDownloadApp" aria-label="${escaparHtml(dic.bannerAppAria)}">
            <div class="banner-app-topo">
              <span aria-hidden="true">☁</span>
              <span>${escaparHtml(dic.bannerAppTopo)}</span>
            </div>
            <p class="banner-app-desc">
              ${escaparHtml(dic.bannerAppDesc)}
            </p>
            ${renderizarBotoesLojas(idioma)}
            <div class="acao-abrir-app-mobile">
              ${escaparHtml(dic.jaTemApp)}
              <a class="link-abrir-app" id="linkAbrirAppMobile" href="${escaparHtml(deepLinkApp)}">${escaparHtml(dic.abrirNoApp)}</a>
            </div>
          </section>
          <ul class="lista-cards-contexto">
            ${cardsContextoHtml.join("\n            ")}
          </ul>
        </div>
      </article>
      ${secaoSubentidadesHtml}
    </div>
  </main>
  ${renderizarRodapeSite(idioma)}
  <script>
    (function () {${SCRIPT_ALTERNANCIA_TEMA}
      var dadosBase = ${payloadTelemetriaJson};
      var params = new URLSearchParams(window.location.search);
      var mapaParam = (params.get("mapa") || "").toLowerCase();
      if (mapaParam === "1" || mapaParam === "true") {
        dadosBase.abrir_mapa = true;
      }
      if (params.get("utm_source")) {
        dadosBase.utm_source = params.get("utm_source");
      }
      if (params.get("utm_medium")) {
        dadosBase.utm_medium = params.get("utm_medium");
      }
      var queryAtual = params.toString();
      var linkMobile = document.getElementById("linkAbrirAppMobile");
      if (linkMobile && queryAtual) {
        linkMobile.setAttribute("href", linkMobile.getAttribute("href") + "?" + queryAtual);
      }
      if (window.matchMedia && window.matchMedia("(max-width: 819px)").matches) {
        var linksMapa = document.querySelectorAll(".link-abrir-mapa-app");
        for (var i = 0; i < linksMapa.length; i++) {
          var alvoApp = linksMapa[i].getAttribute("data-deep-link");
          if (alvoApp) linksMapa[i].setAttribute("href", alvoApp);
        }
      }
      function registrarTelemetria() {
        if (window.umami && typeof window.umami.track === "function") {
          window.umami.track("app-link-acesso", dadosBase);
        }
      }
      if (document.readyState === "complete") {
        registrarTelemetria();
      } else {
        window.addEventListener("load", registrarTelemetria);
      }
    })();
  </script>
</body>
</html>`;
}

/**
 * Renderiza uma página HTML amigável para status `404 Not Found` localizada nos 9 idiomas.
 */
export function renderizarPaginaNaoEncontrada(
  idioma: IdiomaOficialAresta = "pt",
  opcoes?: { mesmaOrigemFontes?: boolean; caminhoBaseSeletor?: string }
): string {
  const metaIdioma = obterMetadadosIdiomaVitrine(idioma);
  const dic = obterDicionarioVitrine(idioma);
  const dir = metaIdioma.eh_rtl ? "rtl" : "ltr";
  const mesmaOrigemFontes = opcoes?.mesmaOrigemFontes ?? true;
  const caminhoBaseSeletor = opcoes?.caminhoBaseSeletor ?? "/croquis";
  const urlExplorar = construirUrlLocalizadaVitrine(idioma, "/croquis");

  return `<!DOCTYPE html>
<html lang="${metaIdioma.codigo_bcp47}" dir="${dir}" data-theme="dark">
<head>
  ${SCRIPT_INICIALIZACAO_TEMA}
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  ${TAGS_FAVICON_SITE}
  <title>${escaparHtml(dic.erro404TituloAba)}</title>
  <meta name="robots" content="noindex">
  <style>${renderizarEstilosFonteArabeSameOrigin(idioma, mesmaOrigemFontes)}${ESTILOS_BASE_DESIGN_SYSTEM}
    .pagina-404 {
      flex: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 32px 20px;
    }
    .cartao-404 {
      max-width: 480px;
      width: 100%;
      background: var(--surface);
      border: 1px solid var(--line);
      border-radius: var(--radius-lg);
      padding: 36px 28px;
      text-align: center;
      box-shadow: var(--shadow);
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 14px;
    }
    .badge-erro {
      display: inline-block;
      padding: 5px 12px;
      border-radius: var(--radius-full);
      background: color-mix(in srgb, var(--accent) 15%, transparent);
      color: var(--accent);
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }
    h1 {
      font-size: 26px;
      font-weight: 850;
      letter-spacing: -0.03em;
    }
    p {
      color: var(--muted);
      font-size: 15px;
      line-height: 1.55;
      margin-bottom: 6px;
    }
    .btn-primario {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 100%;
      padding: 13px 20px;
      border-radius: var(--radius-full);
      background: var(--accent);
      color: #ffffff;
      font-weight: 700;
      font-size: 15px;
      transition: background-color 0.15s ease;
    }
    .btn-primario:hover {
      background: var(--accent-2);
    }
  </style>
</head>
<body>
  ${renderizarCabecalhoSite(false, idioma, caminhoBaseSeletor)}
  <main class="pagina-404">
    <section class="cartao-404">
      <span class="badge-erro">${escaparHtml(dic.erro404Badge)}</span>
      <h1>${escaparHtml(dic.erro404Titulo)}</h1>
      <p>${escaparHtml(dic.erro404Descricao)}</p>
      <a class="btn-primario" href="${escaparHtml(urlExplorar)}">${escaparHtml(dic.erro404BotaoExplorar)}</a>
      ${renderizarBotoesLojas(idioma)}
    </section>
  </main>
  ${renderizarRodapeSite(idioma)}
  <script>
    (function () {${SCRIPT_ALTERNANCIA_TEMA}
    })();
  </script>
</body>
</html>`;
}
