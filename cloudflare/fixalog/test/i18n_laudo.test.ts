// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals } from "@std/assert";
import {
  CATALOGO_IDIOMAS_OFICIAIS_ARESTA,
  IDIOMAS_OFICIAIS_ARESTA,
} from "../../../aresta_api/openapi/generated/ts/idiomas_oficiais.ts";
import {
  extrairIdiomaEDirecaoXhtml,
  listarIdiomasDicionarioLaudo,
  negociarIdiomaAcceptLanguage,
  normalizarIdiomaOficial,
  obterDicionarioLaudo,
  obterMetadadosIdiomaLaudo,
  resolverIdiomaCascaLaudo,
  resolverIdiomaRequisicao,
} from "../src/i18n_laudo.ts";

Deno.test("i18n_laudo: paridade 1:1 do dicionario com CATALOGO_IDIOMAS_OFICIAIS_ARESTA de aresta_api", () => {
  assertEquals(
    [...listarIdiomasDicionarioLaudo()].sort(),
    [...IDIOMAS_OFICIAIS_ARESTA].sort(),
  );
  for (const meta of CATALOGO_IDIOMAS_OFICIAIS_ARESTA) {
    const dic = obterDicionarioLaudo(meta.codigo_base);
    assertEquals(obterMetadadosIdiomaLaudo(meta.codigo_base).codigo_bcp47, meta.codigo_bcp47);
    assertEquals(dic.seloIntegro.trim().length > 0, true);
    assertEquals(dic.atestadoOidc("GOOGLE").includes("GOOGLE"), true);
    assertEquals(dic.desdeData("2026-01-01").includes("2026-01-01"), true);
    assertEquals(dic.baixarEpub.trim().length > 0, true);
    assertEquals(dic.emAnaliseTituloAba("Via X", 2).includes("Via X"), true);
    assertEquals(dic.emAnaliseSelo(2).includes("2"), true);
    assertEquals(dic.emAnaliseTitulo.trim().length > 0, true);
    assertEquals(dic.emAnaliseParagrafo1("Via X").includes("Via X"), true);
    assertEquals(dic.descricaoOgAssinado(2).includes("2"), true);
    assertEquals(dic.rotuloCodigoErro(404).includes("404"), true);
    assertEquals(dic.erro404LaudoTitulo.trim().length > 0, true);
    assertEquals(dic.erro451Titulo.trim().length > 0, true);
    assertEquals(dic.formatarContagemLaudos(3).includes("3"), true);
    assertEquals(dic.formatarResumoMidias(2, 1).includes("2"), true);
  }
});

Deno.test("i18n_laudo: normaliza tags BCP 47 e negocia Accept-Language RFC 9110 por q-value", () => {
  assertEquals(normalizarIdiomaOficial("pt-BR"), "pt");
  assertEquals(normalizarIdiomaOficial("ar_SA"), "ar");
  assertEquals(normalizarIdiomaOficial("JA"), "ja");
  assertEquals(normalizarIdiomaOficial("zh-CN"), null);
  assertEquals(normalizarIdiomaOficial("../../xss"), null);
  assertEquals(normalizarIdiomaOficial(null), null);
  assertEquals(normalizarIdiomaOficial(""), null);

  assertEquals(negociarIdiomaAcceptLanguage(null), null);
  assertEquals(negociarIdiomaAcceptLanguage("   "), null);
  assertEquals(
    negociarIdiomaAcceptLanguage("fr-CA;q=0.5, de-DE;q=0.9, ar;q=0"),
    "de",
  );
  // Empate de q-value preserva ordem original
  assertEquals(
    negociarIdiomaAcceptLanguage("it;q=0.8, nl;q=0.8"),
    "it",
  );
  // q inválido (> 1, < 0, NaN) ou wildcard * ignorados com segurança
  assertEquals(
    negociarIdiomaAcceptLanguage("*;q=1, ko;q=0.9, en;q=NaN, fr;q=1.5, es;q=-0.2, ja;q=0.4"),
    "ja",
  );
  assertEquals(
    negociarIdiomaAcceptLanguage("zh-CN, ko-KR;q=0.9, , ;q=0.5"),
    null,
  );
});

Deno.test("i18n_laudo: extrai idioma e direcao prioritariamente do XHTML assinado com fallback em content.opf e pt-BR/ltr no miolo", () => {
  // 1. XHTML assinado em ar com dir explícito tem prioridade sobre content.opf não assinado em en
  const arAssinado = extrairIdiomaEDirecaoXhtml(
    '<!DOCTYPE html><html lang="ar-SA" dir="rtl"><body><h1>تقرير</h1></body></html>',
    "<package><metadata><dc:language>en-US</dc:language></metadata></package>",
  );
  assertEquals(arAssinado, {
    idiomaEpubBruto: "ar-SA",
    mioloLang: "ar-SA",
    mioloDir: "rtl",
    possuiLangNoXhtml: true,
  });

  // 2. dir="ltr" explícito no XHTML prevalece mesmo com idioma ar
  const arLtrExplicito = extrairIdiomaEDirecaoXhtml(
    '<html xml:lang="ar" dir="ltr"><body>Texto</body></html>',
  );
  assertEquals(arLtrExplicito, {
    idiomaEpubBruto: "ar",
    mioloLang: "ar",
    mioloDir: "ltr",
    possuiLangNoXhtml: true,
  });

  // 3. Sem dir explícito mas com lang="ar" infere dir="rtl", e aceita aspas simples em lang/dir
  const arInferido = extrairIdiomaEDirecaoXhtml('<html lang="ar"><body>نص</body></html>');
  assertEquals(arInferido.mioloDir, "rtl");

  const frAspasSimples = extrairIdiomaEDirecaoXhtml(
    "<html lang='fr' dir='ltr'><body>Rapport</body></html>",
  );
  assertEquals(frAspasSimples, {
    idiomaEpubBruto: "fr",
    mioloLang: "fr",
    mioloDir: "ltr",
    possuiLangNoXhtml: true,
  });

  // 4. XHTML sem lang recorre ao dc:language do content.opf (e lida com content.opf sem dc:language)
  const fallbackOpf = extrairIdiomaEDirecaoXhtml(
    "<html><body><h1>Inspection</h1></body></html>",
    "<package><metadata><dc:language>en-US</dc:language></metadata></package>",
  );
  assertEquals(fallbackOpf, {
    idiomaEpubBruto: "en-US",
    mioloLang: "en-US",
    mioloDir: "ltr",
    possuiLangNoXhtml: false,
  });

  const opfSemLanguage = extrairIdiomaEDirecaoXhtml(
    "<html><body><h1>Laudo</h1></body></html>",
    "<package><metadata></metadata></package>",
  );
  assertEquals(opfSemLanguage, {
    idiomaEpubBruto: null,
    mioloLang: "pt-BR",
    mioloDir: "ltr",
    possuiLangNoXhtml: false,
  });

  // 5. EPUB legado sem lang nem content.opf (ou tag maliciosa) cai em idiomaEpubBruto=null e miolo pt-BR/ltr
  const legado = extrairIdiomaEDirecaoXhtml("<html><body><h1>Laudo</h1></body></html>");
  assertEquals(legado, {
    idiomaEpubBruto: null,
    mioloLang: "pt-BR",
    mioloDir: "ltr",
    possuiLangNoXhtml: false,
  });

  const tagMaliciosa = extrairIdiomaEDirecaoXhtml(
    '<html lang="en&quot; onclick=alert(1)"><body>x</body></html>',
    "<dc:language>invalido_1234567890</dc:language>",
  );
  assertEquals(tagMaliciosa, {
    idiomaEpubBruto: null,
    mioloLang: "pt-BR",
    mioloDir: "ltr",
    possuiLangNoXhtml: false,
  });
});

Deno.test("i18n_laudo: cascata fechada ?lang= -> Accept-Language -> idioma do EPUB -> pt-BR e sinalizacao de modo/Vary", () => {
  const modoQ = resolverIdiomaRequisicao({
    queryLang: "ja",
    acceptLanguage: "es-ES,es;q=0.9",
  });
  assertEquals(modoQ, { modo: "q", idioma: "ja", variarPorAcceptLanguage: false });
  assertEquals(resolverIdiomaCascaLaudo(modoQ, "en"), "ja");

  const modoAl = resolverIdiomaRequisicao({
    queryLang: "invalido",
    acceptLanguage: "fr-FR,fr;q=0.9",
  });
  assertEquals(modoAl, { modo: "al", idioma: "fr", variarPorAcceptLanguage: true });
  assertEquals(resolverIdiomaCascaLaudo(modoAl, "en"), "fr");

  const modoAuto = resolverIdiomaRequisicao({
    queryLang: null,
    acceptLanguage: "ko-KR",
  });
  assertEquals(modoAuto, { modo: "auto", idioma: null, variarPorAcceptLanguage: true });
  assertEquals(resolverIdiomaCascaLaudo(modoAuto, "en-US"), "en");
  assertEquals(resolverIdiomaCascaLaudo(modoAuto, "zh-CN"), "pt");
  assertEquals(resolverIdiomaCascaLaudo(modoAuto, null), "pt");
});
