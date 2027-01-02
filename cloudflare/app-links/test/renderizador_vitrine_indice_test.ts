// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  assertEquals,
  assertStringIncludes,
} from "@std/assert";
import {
  renderizarPaginaIndiceVitrine,
  renderizarSitemapIndicePorTotalPaginas,
  renderizarSitemapIndiceVitrine,
  renderizarSubsitemapIdiomaVitrine,
} from "../src/renderizador_vitrine_indice.ts";
import {
  ResumoCroquiVitrine,
} from "../../../aresta_api/openapi/generated/ts/app_links.ts";

Deno.test("renderizador_vitrine_indice: gera sitemapindex nos 9 idiomas e sub-sitemaps particionados com xhtml:link reciprocos e x-default -> pt-BR", () => {
  const itens = [
    {
      uid: "CROQUI12345678",
      croqui_uid: "CROQUI12345678",
      tipo: "croqui" as const,
      nome: "Pedra Rachada",
      grau: null,
      modalidade: null,
      croqui_nome: "Pedra Rachada",
      localizacao: "Sabará - MG",
      slug: "mg-sabara-pedra-rachada",
    },
    {
      uid: "ESCALA12345678",
      croqui_uid: "CROQUI12345678",
      tipo: "escalada" as const,
      nome: "Feijão & Linguiça",
      grau: "7a",
      modalidade: "esportiva",
      croqui_nome: "Pedra Rachada",
      localizacao: "Sabará - MG",
      slug: "mg-pedra-rachada-feijao-linguica",
    },
    {
      uid: "ESC_PLACEHOLDR",
      croqui_uid: "CROQUI12345678",
      tipo: "escalada" as const,
      nome: "Via sem informação",
      grau: null,
      modalidade: "esportiva",
      croqui_nome: "Pedra Rachada",
      localizacao: "Sabará - MG",
      slug: "mg-pedra-rachada-via-sem-informacao",
    },
  ];

  const mapaLastmod = new Map<string, string>([
    ["CROQUI12345678", "2026-11-20"],
  ]);

  const xmlIndice = renderizarSitemapIndiceVitrine(itens, mapaLastmod);
  assertStringIncludes(xmlIndice, '<?xml version="1.0" encoding="UTF-8"?>');
  assertStringIncludes(xmlIndice, '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
  assertStringIncludes(xmlIndice, "<loc>https://arestaclimb.com/croquis/sitemap-pt.xml</loc>");
  assertStringIncludes(xmlIndice, "<loc>https://arestaclimb.com/croquis/sitemap-ja.xml</loc>");
  assertStringIncludes(xmlIndice, "<loc>https://arestaclimb.com/croquis/sitemap-ar.xml</loc>");
  assertStringIncludes(xmlIndice, "<lastmod>2026-11-20</lastmod>");
  assertEquals(renderizarSitemapIndicePorTotalPaginas(1, mapaLastmod), xmlIndice);
  assertStringIncludes(
    renderizarSitemapIndicePorTotalPaginas(2),
    "sitemap-pt-p2.xml"
  );

  const xmlSubJa = renderizarSubsitemapIdiomaVitrine("ja", itens, mapaLastmod);
  assertEquals(xmlSubJa !== null, true);
  assertStringIncludes(xmlSubJa!, 'xmlns:xhtml="http://www.w3.org/1999/xhtml"');
  assertStringIncludes(xmlSubJa!, "<loc>https://arestaclimb.com/ja/croquis</loc>");
  assertStringIncludes(
    xmlSubJa!,
    "<loc>https://arestaclimb.com/ja/croquis/ESCALA12345678/mg-pedra-rachada-feijao-linguica</loc>"
  );
  assertStringIncludes(
    xmlSubJa!,
    '<xhtml:link rel="alternate" hreflang="ar" href="https://arestaclimb.com/ar/croquis/ESCALA12345678/mg-pedra-rachada-feijao-linguica"/>'
  );
  assertStringIncludes(
    xmlSubJa!,
    '<xhtml:link rel="alternate" hreflang="x-default" href="https://arestaclimb.com/croquis/ESCALA12345678/mg-pedra-rachada-feijao-linguica"/>'
  );
  assertEquals(xmlSubJa!.includes("ESC_PLACEHOLDR"), false);
  assertEquals(xmlSubJa!.includes("<changefreq>"), false);
  assertEquals(xmlSubJa!.includes("<priority>"), false);

  // Paginação determinística quando limite < total de URLs (3 URLs elegíveis com limite 2 -> 2 páginas)
  const xmlIndicePaginado = renderizarSitemapIndiceVitrine(itens, undefined, 2);
  assertStringIncludes(xmlIndicePaginado, "sitemap-pt-p2.xml");
  assertEquals(xmlIndicePaginado.includes("<lastmod>"), false);
  const xmlPag2 = renderizarSubsitemapIdiomaVitrine("pt", itens, undefined, 2, 2);
  assertStringIncludes(xmlPag2!, "ESCALA12345678");
  assertEquals(xmlPag2!.includes("<lastmod>"), false);
  assertEquals(renderizarSubsitemapIdiomaVitrine("pt", itens, undefined, 3, 2), null);
});

Deno.test("renderizador_vitrine_indice: renderiza pagina /croquis com Mapao MapLibre + OpenFreeMap (sem API key), busca lazy busca.json e agrupamento por estado", () => {
  const croquis: ResumoCroquiVitrine[] = [
    {
      croqui_uid: "CROQUI_MG_1234",
      id_slug: "br_mg_sabara_pedra_rachada",
      nome: "Pedra Rachada",
      cidade: "Sabará",
      estado: "MG",
      latitude_e7: -198800000,
      longitude_e7: -438000000,
      url_google_maps: "https://maps.app.goo.gl/PedraRachada",
      total_setores: 12,
      total_escaladas: 180,
    },
    {
      croqui_uid: "CROQUI_SEM_GEO",
      id_slug: "",
      nome: "Pico Misterioso",
      cidade: null,
      estado: null,
      latitude_e7: null,
      longitude_e7: null,
      url_google_maps: null,
      total_setores: 1,
      total_escaladas: 1,
    },
  ];

  const html = renderizarPaginaIndiceVitrine(
    croquis,
    new Map([["br_mg_sabara_pedra_rachada", "f07945364407"]])
  );

  assertStringIncludes(
    html,
    'src="https://aresta.cc/og/br_mg_sabara_pedra_rachada.webp?v=f07945364407"'
  );

  assertStringIncludes(
    html,
    '<link rel="canonical" href="https://arestaclimb.com/croquis">'
  );
  assertStringIncludes(
    html,
    '<link rel="icon" type="image/svg+xml" href="https://arestaclimb.com/favicon.svg">'
  );
  assertStringIncludes(
    html,
    '<link rel="apple-touch-icon" href="https://arestaclimb.com/assets/logo_app.png">'
  );
  assertStringIncludes(html, 'id="campoBuscaVitrine"');
  assertStringIncludes(html, "/croquis/busca.json");
  assertStringIncludes(html, 'id="mapaVitrineCroquis"');
  assertStringIncludes(html, "maplibre-gl");
  assertStringIncludes(html, "https://tiles.openfreemap.org/styles/dark");
  assertStringIncludes(html, "https://tiles.openfreemap.org/styles/liberty");
  assertEquals(html.includes("cartocdn.com"), false);
  assertEquals(html.includes('<a href="/croquis" class="btn-site">Croquis</a>'), false);
  assertStringIncludes(
    html,
    "/croquis/CROQUI_MG_1234/mg-sabara-pedra-rachada"
  );
  assertStringIncludes(html, "Sabará - MG");
  assertStringIncludes(html, "12 setores");
  assertStringIncludes(html, "180 escaladas");
  assertStringIncludes(html, "1 setor");
  assertStringIncludes(html, "1 escalada");
  assertStringIncludes(html, "Outros");
});

Deno.test("renderizador_vitrine_indice: exibe estado vazio amigavel e renderiza indice RTL em arabe com hreflang e seletor zero-JS", () => {
  const htmlVazio = renderizarPaginaIndiceVitrine([]);
  assertStringIncludes(htmlVazio, "Nenhum croqui publicado no momento");
  assertEquals(htmlVazio.includes('id="mapaVitrineCroquis"'), false);

  const htmlAr = renderizarPaginaIndiceVitrine(
    [
      {
        croqui_uid: "CROQUI_AR_1234",
        id_slug: "br_mg_cipo",
        nome: "Serra do Cipó",
        cidade: null,
        estado: null,
        latitude_e7: -193456780,
        longitude_e7: -436123450,
        url_google_maps: null,
        total_setores: 2,
        total_escaladas: 15,
      },
    ],
    undefined,
    "ar"
  );
  assertStringIncludes(htmlAr, '<html lang="ar" dir="rtl" data-theme="dark">');
  assertStringIncludes(htmlAr, '<meta property="og:locale" content="ar_AR">');
  assertStringIncludes(htmlAr, '<link rel="canonical" href="https://arestaclimb.com/ar/croquis">');
  assertStringIncludes(htmlAr, '<link rel="alternate" hreflang="x-default" href="https://arestaclimb.com/croquis">');
  assertStringIncludes(htmlAr, "/fonts/NotoSansArabic-Regular.ttf");
  assertStringIncludes(htmlAr, "AR · العربية");
  assertStringIncludes(htmlAr, 'href="/ar/croquis/CROQUI_AR_1234/serra-do-cipo"');
  assertStringIncludes(htmlAr, "أخرى");
  assertStringIncludes(htmlAr, "البرازيل");
});
