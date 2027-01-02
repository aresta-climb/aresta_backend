// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertStringIncludes } from "@std/assert";
import {
  CATALOGO_IDIOMAS_OFICIAIS_ARESTA,
  IDIOMAS_OFICIAIS_ARESTA,
} from "../../../aresta_api/openapi/generated/ts/idiomas_oficiais.ts";
import {
  construirCaminhoLocalizadoVitrine,
  construirUrlLocalizadaVitrine,
  construirUrlSiteLocalizado,
  extrairPrefixoIdiomaVitrine,
  idiomasBcp47Equivalentes,
  inferirDirecaoTagBcp47,
  listarIdiomasDicionarioVitrine,
  negociarIdiomaAcceptLanguageVitrine,
  normalizarIdiomaOficialVitrine,
  obterDicionarioVitrine,
  obterMetadadosIdiomaVitrine,
  renderizarSeletorIdiomaVitrine,
  renderizarTagsHreflangVitrine,
  resolverIdiomaNegociadoVitrine,
  sanitizarTagBcp47Vitrine,
  traduzirModalidadeVitrine,
  traduzirTipoEntidadeVitrine,
} from "../src/i18n_vitrine.ts";

Deno.test("i18n_vitrine: paridade 1:1 do dicionario com CATALOGO_IDIOMAS_OFICIAIS_ARESTA e cobertura de todos os formatadores nos 9 idiomas", () => {
  assertEquals(
    [...listarIdiomasDicionarioVitrine()].sort(),
    [...IDIOMAS_OFICIAIS_ARESTA].sort(),
  );

  for (const meta of CATALOGO_IDIOMAS_OFICIAIS_ARESTA) {
    const lang = meta.codigo_base;
    const obtido = obterMetadadosIdiomaVitrine(lang);
    assertEquals(obtido.codigo_bcp47, meta.codigo_bcp47);
    assertEquals(obtido.og_locale, meta.og_locale);
    assertEquals(obtido.prefixo_web, meta.prefixo_web);

    const dic = obterDicionarioVitrine(lang);
    assertEquals(dic.nomeSite.trim().length > 0, true);
    assertEquals(dic.rotuloCroquis.trim().length > 0, true);
    assertEquals(dic.tituloIndice.trim().length > 0, true);
    assertEquals(dic.descricaoIndice(10, 250).includes("10"), true);
    assertEquals(dic.descricaoIndice(10, 250).includes("250"), true);
    assertEquals(dic.formatarContagemSetores(1).trim().length > 0, true);
    assertEquals(dic.formatarContagemSetores(4).includes("4"), true);
    assertEquals(dic.formatarContagemEscaladas(1).trim().length > 0, true);
    assertEquals(dic.formatarContagemEscaladas(7).includes("7"), true);
    assertEquals(dic.formatarContagemGuias(1).trim().length > 0, true);
    assertEquals(dic.formatarContagemGuias(3).includes("3"), true);
    assertEquals(dic.formatarTodosFiltro(12).includes("12"), true);
    assertEquals(dic.tituloCroquiOg("Cipó").includes("Cipó"), true);
    assertEquals(dic.tituloEntidadeGrauOg("Via", "7a", "Cipó").includes("7a"), true);
    assertEquals(dic.tituloEntidadeOg("Setor X", "Cipó").includes("Setor X"), true);
    assertEquals(dic.subtituloGraduacao("7a").includes("7a"), true);
    assertEquals(dic.metaModalidade("Boulder").includes("Boulder"), true);
    assertEquals(dic.metaSetor("Vale").includes("Vale"), true);
    assertEquals(dic.metaGrupo("Sul").includes("Sul"), true);
    assertEquals(dic.metaCroqui("Cipó").includes("Cipó"), true);
    assertEquals(dic.metaLocal("MG").includes("MG"), true);
    assertEquals(dic.cardCroquiTitulo("Cipó").includes("Cipó"), true);
    assertEquals(dic.cardGrupoTitulo("Sul").includes("Sul"), true);
    assertEquals(dic.cardSetorTitulo("Vale").includes("Vale"), true);
    assertEquals(dic.cardGraduacaoTitulo("7b").includes("7b"), true);
    assertEquals(dic.cardModalidadeTitulo("Boulder").includes("Boulder"), true);
    assertEquals(dic.cardLocalizacaoTitulo("MG").includes("MG"), true);
    assertEquals(dic.tituloSubentidadesCroqui(5).includes("5"), true);
    assertEquals(dic.tituloSubentidadesGrupo(3).includes("3"), true);
    assertEquals(dic.tituloSubentidadesSetor(9).includes("9"), true);
    assertEquals(dic.tituloViasIrmas(4).includes("4"), true);
    assertEquals(dic.metaSubSetorComGrupo("Sul").includes("Sul"), true);
    assertEquals(dic.formatarMaiorEnfiada(40).includes("40"), true);
    assertEquals(dic.formatarProtecoesIntermediarias(8).includes("8"), true);
    assertEquals(dic.formatarProtecoesParada(2).includes("2"), true);
    assertEquals(dic.formatarSufixoBetas(1, true).trim().length > 0, true);
    assertEquals(dic.formatarSufixoBetas(2, true).includes("2"), true);
    assertEquals(dic.formatarSufixoBetas(1, false).trim().length > 0, true);
    assertEquals(dic.formatarSufixoBetas(3, false).includes("3"), true);
    assertEquals(dic.barraConversaoMapasEscalada(1, "").trim().length > 0, true);
    assertEquals(dic.barraConversaoMapasEscalada(2, ", 1 beta").includes("2"), true);
    assertEquals(dic.barraConversaoMapasSetor(1, "").trim().length > 0, true);
    assertEquals(dic.barraConversaoMapasSetor(3, "").includes("3"), true);
    assertEquals(dic.barraConversaoViasVizinhas("").trim().length > 0, true);
    assertEquals(dic.botaoMapaInterativo("pico", 1).trim().length > 0, true);
    assertEquals(dic.botaoMapaInterativo("grupo", 2).includes("2"), true);
    assertEquals(dic.botaoMapaInterativo("setor", 3).includes("3"), true);
    assertEquals(dic.altMapaEscalada("Rapa Nui", "Cipó").includes("Rapa Nui"), true);
    assertEquals(dic.avisoConteudoOriginal("PT-BR").includes("PT-BR"), true);

    assertEquals(traduzirModalidadeVitrine("esportiva", lang) !== null, true);
    assertEquals(traduzirModalidadeVitrine("tradicional", lang) !== null, true);
    assertEquals(traduzirModalidadeVitrine("móvel", lang) !== null, true);
    assertEquals(traduzirModalidadeVitrine("boulder", lang) !== null, true);
    assertEquals(traduzirModalidadeVitrine("múltiplas enfiadas", lang) !== null, true);
    assertEquals(traduzirModalidadeVitrine("highline", lang) !== null, true);
    assertEquals(traduzirModalidadeVitrine("psicobloc", lang), "Psicobloc");
    assertEquals(traduzirModalidadeVitrine(null, lang), null);
    assertEquals(traduzirModalidadeVitrine("  ", lang), null);

    assertEquals(traduzirTipoEntidadeVitrine("croqui", null, lang).length > 0, true);
    assertEquals(traduzirTipoEntidadeVitrine("grupo", null, lang).length > 0, true);
    assertEquals(traduzirTipoEntidadeVitrine("setor", null, lang).length > 0, true);
    assertEquals(traduzirTipoEntidadeVitrine("escalada", "boulder", lang).length > 0, true);
    assertEquals(traduzirTipoEntidadeVitrine("escalada", "highline", lang).length > 0, true);
    assertEquals(traduzirTipoEntidadeVitrine("escalada", "esportiva", lang).length > 0, true);
  }
});

Deno.test("i18n_vitrine: normalizacao BCP 47, sanitizacao anti-XSS, direcao RTL e negociacao Accept-Language RFC 9110", () => {
  assertEquals(normalizarIdiomaOficialVitrine("pt-BR"), "pt");
  assertEquals(normalizarIdiomaOficialVitrine("ar_SA"), "ar");
  assertEquals(normalizarIdiomaOficialVitrine("JA"), "ja");
  assertEquals(normalizarIdiomaOficialVitrine("zh-CN"), null);
  assertEquals(normalizarIdiomaOficialVitrine("../xss"), null);
  assertEquals(normalizarIdiomaOficialVitrine(null), null);

  assertEquals(sanitizarTagBcp47Vitrine(""), "pt-BR");
  assertEquals(sanitizarTagBcp47Vitrine("pt"), "pt-BR");
  assertEquals(sanitizarTagBcp47Vitrine("pt_br"), "pt-BR");
  assertEquals(sanitizarTagBcp47Vitrine("zh-hans-cn"), "zh-Hans-CN");
  assertEquals(sanitizarTagBcp47Vitrine("de-1996"), "de-1996");
  assertEquals(sanitizarTagBcp47Vitrine('en" onclick="alert(1)'), "pt-BR");

  assertEquals(inferirDirecaoTagBcp47("ar-SA"), "rtl");
  assertEquals(inferirDirecaoTagBcp47("he"), "rtl");
  assertEquals(inferirDirecaoTagBcp47("pt-BR"), "ltr");
  assertEquals(inferirDirecaoTagBcp47("ja"), "ltr");

  assertEquals(idiomasBcp47Equivalentes("pt", "pt-BR"), true);
  assertEquals(idiomasBcp47Equivalentes("pt-PT", "pt-BR"), true);
  assertEquals(idiomasBcp47Equivalentes("en-US", "en"), true);
  assertEquals(idiomasBcp47Equivalentes("ca", "CA"), true);
  assertEquals(idiomasBcp47Equivalentes("en", "ja"), false);

  assertEquals(negociarIdiomaAcceptLanguageVitrine(null), null);
  assertEquals(negociarIdiomaAcceptLanguageVitrine("  "), null);
  assertEquals(
    negociarIdiomaAcceptLanguageVitrine("fr-CA;q=0.4, de-DE;q=0.9, ar;q=0"),
    "de",
  );
  assertEquals(
    negociarIdiomaAcceptLanguageVitrine("it;q=0.7, nl;q=0.7"),
    "it",
  );
  assertEquals(
    negociarIdiomaAcceptLanguageVitrine("*;q=1, en;q=NaN, es;q=1.2, fr;q=-1, ja;q=0.5"),
    "ja",
  );
  assertEquals(negociarIdiomaAcceptLanguageVitrine("ko-KR, ;q=0.5"), null);

  assertEquals(resolverIdiomaNegociadoVitrine("fr", "en-US"), {
    idioma: "fr",
    explicitoQuery: true,
    variarPorAcceptLanguage: false,
  });
  assertEquals(resolverIdiomaNegociadoVitrine("invalido", "es-MX,es;q=0.9"), {
    idioma: "es",
    explicitoQuery: false,
    variarPorAcceptLanguage: true,
  });
  assertEquals(resolverIdiomaNegociadoVitrine(null, "ko-KR"), {
    idioma: "pt",
    explicitoQuery: false,
    variarPorAcceptLanguage: true,
  });
});

Deno.test("i18n_vitrine: prefixos de rota, URLs localizadas, hreflang com x-default -> pt-BR e seletor zero-JS", () => {
  assertEquals(extrairPrefixoIdiomaVitrine("/croquis"), {
    idioma: "pt",
    caminhoBase: "/croquis",
    possuiPrefixo: false,
  });
  assertEquals(extrairPrefixoIdiomaVitrine("/croquis/abc"), {
    idioma: "pt",
    caminhoBase: "/croquis/abc",
    possuiPrefixo: false,
  });
  assertEquals(extrairPrefixoIdiomaVitrine("/ja/croquis"), {
    idioma: "ja",
    caminhoBase: "/croquis",
    possuiPrefixo: true,
  });
  assertEquals(extrairPrefixoIdiomaVitrine("/ar/croquis/UID12345678901/slug"), {
    idioma: "ar",
    caminhoBase: "/croquis/UID12345678901/slug",
    possuiPrefixo: true,
  });
  assertEquals(extrairPrefixoIdiomaVitrine("/pt/croquis"), null);
  assertEquals(extrairPrefixoIdiomaVitrine("/zz/croquis"), null);
  assertEquals(extrairPrefixoIdiomaVitrine("/en/outro"), null);

  assertEquals(construirCaminhoLocalizadoVitrine("pt", "/croquis"), "/croquis");
  assertEquals(construirCaminhoLocalizadoVitrine("ar", "/croquis/x"), "/ar/croquis/x");
  assertEquals(
    construirUrlLocalizadaVitrine("en", "/croquis/x"),
    "https://arestaclimb.com/en/croquis/x",
  );
  assertEquals(construirUrlSiteLocalizado("pt"), "https://arestaclimb.com");
  assertEquals(construirUrlSiteLocalizado("ja"), "https://arestaclimb.com/ja/");

  const hreflangs = renderizarTagsHreflangVitrine("/croquis/UID12345678901/mg-cipo");
  for (const meta of CATALOGO_IDIOMAS_OFICIAIS_ARESTA) {
    assertStringIncludes(
      hreflangs,
      `<link rel="alternate" hreflang="${meta.codigo_bcp47}" href="https://arestaclimb.com${meta.prefixo_web}/croquis/UID12345678901/mg-cipo">`,
    );
  }
  assertStringIncludes(
    hreflangs,
    '<link rel="alternate" hreflang="x-default" href="https://arestaclimb.com/croquis/UID12345678901/mg-cipo">',
  );

  const seletor = renderizarSeletorIdiomaVitrine("ar", "/croquis/UID12345678901/mg-cipo");
  assertStringIncludes(seletor, "AR · العربية");
  assertStringIncludes(seletor, 'href="/croquis/UID12345678901/mg-cipo" lang="pt-BR" dir="ltr"');
  assertStringIncludes(
    seletor,
    'href="/ar/croquis/UID12345678901/mg-cipo" lang="ar" dir="rtl" aria-current="true"',
  );
});
