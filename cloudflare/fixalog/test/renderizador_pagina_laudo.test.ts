// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals } from "@std/assert";
import {
  CABECALHO_CSP_EM_ANALISE,
  CABECALHO_CSP_LAUDO_PUBLICO,
  CABECALHO_CSP_PAGINA_ERRO,
  reescreverCaminhosMidiaXhtml,
  renderizarPaginaEmAnaliseLaudo,
  renderizarPaginaErroLaudo,
  renderizarPaginaPublicaLaudo,
  sanitizarCssLaudo,
  sanitizarHtmlLaudo,
  SCRIPT_EM_ANALISE_LAUDO,
  SCRIPT_LAUDO_PUBLICO,
  serializarJsonLdSeguro,
} from "../src/renderizador_pagina_laudo.ts";

Deno.test("renderizador_pagina_laudo: reescreve caminhos de mídia e materiais e injeta barra de verificação criptográfica, meta tags OpenGraph e materiais anexos para impressão", () => {
  const xhtml = `<html><body>
    <img src="midia/foto_1.webp" />
    <img src="midias/foto_2.webp" />
    <a href="midias/foto_2.webp">Abrir</a>
    <video src="midia/video_1.mp4" poster="midia/video_1.jpg"></video>
    <video poster="midias/v2_poster.jpg"><source src="midias/v2.mp4" type="video/mp4" /></video>
    <a href="materiais/mat_123/relatorio.xhtml">Material 1</a>
    <a href="materiais/mat_456/OEBPS/relatorio.xhtml">Material 2</a>
  </body></html>`;

  const reescrito = reescreverCaminhosMidiaXhtml({
    xhtml,
    idSessao: "sessao_1",
    versao: 2,
  });
  assertEquals(
    reescrito.includes('src="/v/sessao_1/midias/OEBPS/midia/foto_1.webp?v=2"'),
    true,
  );
  assertEquals(
    reescrito.includes('src="/v/sessao_1/midias/OEBPS/midias/foto_2.webp?v=2"'),
    true,
  );
  assertEquals(
    reescrito.includes('href="/v/sessao_1/midias/OEBPS/midias/foto_2.webp?v=2"'),
    true,
  );
  assertEquals(
    reescrito.includes('poster="/v/sessao_1/midias/OEBPS/midia/video_1.jpg?v=2"'),
    true,
  );
  assertEquals(
    reescrito.includes('poster="/v/sessao_1/midias/OEBPS/midias/v2_poster.jpg?v=2"'),
    true,
  );
  assertEquals(
    reescrito.includes('src="/v/sessao_1/midias/OEBPS/midias/v2.mp4?v=2"'),
    true,
  );
  assertEquals(reescrito.includes('href="/v/mat_123"'), true);
  assertEquals(reescrito.includes('href="/v/mat_456"'), true);

  const v1 = {
    id_sessao: "sessao_1",
    versao: 1,
    r2_key: "laudos/sessao_1/v1.epub",
    tamanho_bytes: 100,
    hash_epub_sha256: "h1",
    fingerprint_chave: "abcdef0123456789abcdef0123456789",
    nome_mantenedor: "Renato Ferreira",
    clube_mantenedor: "FEMERJ",
    indices_zip_json: JSON.stringify({
      "OEBPS/relatorio.xhtml": { offset: 0, length: 100, compressionMethod: 0 },
      "OEBPS/midia/foto_1.webp": { offset: 100, length: 50, compressionMethod: 0 },
      "OEBPS/midia/video_1.mp4": { offset: 150, length: 200, compressionMethod: 0 },
    }),
    materiais_referenciados_json: '["mat_123"]',
    status_moderacao: "ativo",
    motivo_moderacao: null,
    criado_em: "2026-11-08T00:00:00Z",
  };
  const v2 = { ...v1, versao: 2, r2_key: "laudos/sessao_1/v2.epub" };

  const html = renderizarPaginaPublicaLaudo({
    laudo: {
      id_sessao: "sessao_1",
      user_id: "usr_1",
      categoria: "MANUTENCAO",
      id_protocolo: "manutencao_ferragens",
      titulo: "Via Teste",
      escalada_uid: null,
      latitude: null,
      longitude: null,
      versao_atual: 2,
      criado_em: "2026-11-08T00:00:00Z",
      atualizado_em: "2026-11-08T01:00:00Z",
    },
    versaoExibida: v2,
    todasVersoes: [v1, v2],
    chaveInfo: {
      fingerprint_sha256: v1.fingerprint_chave,
      user_id: "usr_1",
      chave_publica_pem: "PEM",
      certificado_x509_pem: "X509",
      atestado_oidc_jwt: "JWT",
      provedor_oidc: "google",
      nome_declarado: "Renato Ferreira",
      clube_declarado: "FEMERJ",
      criado_em: "2026-01-01T00:00:00Z",
    },
    totalLaudosAssinadosPelaChave: 7,
    xhtmlOriginal: xhtml,
    cssOriginal: "body { margin: 0; }",
    materiaisAnexosXhtml: [
      {
        idMaterial: "mat_123",
        xhtml: '<html><body><h2>Ficha do Material Anexado</h2><img src="midia/mat_foto.webp" /></body></html>',
      },
    ],
  });

  assertEquals(
    html.includes("Assinatura XML-DSig ECDSA P-256 Íntegra"),
    true,
  );
  assertEquals(
    html.includes("7 laudo(s) assinado(s) por esta chave"),
    true,
  );
  assertEquals(html.includes('href="/v/sessao_1?v=1"'), true);
  assertEquals(html.includes('href="/v/sessao_1?v=2"'), true);
  assertEquals(html.includes('property="og:title"'), true);
  assertEquals(html.includes('property="og:description"'), true);
  assertEquals(
    html.includes(
      'property="og:image" content="https://fixalog.app/v/sessao_1/midias/OEBPS/midia/foto_1.webp?v=2"',
    ),
    true,
  );
  assertEquals(
    html.includes('property="og:url" content="https://fixalog.app/v/sessao_1"'),
    true,
  );
  assertEquals(html.includes('class="anexo-materiais-impressao"'), true);
  assertEquals(html.includes("Ficha do Material Anexado"), true);
  assertEquals(html.includes("window.print()"), true);
  assertEquals(
    html.includes('<link rel="canonical" href="https://fixalog.app/v/sessao_1" />'),
    true,
  );
  assertEquals(
    html.includes('<meta name="robots" content="index, follow" />'),
    true,
  );
  assertEquals(html.includes('"@type":"TechArticle"'), true);

  const htmlEmAnalise = renderizarPaginaEmAnaliseLaudo({
    laudo: {
      id_sessao: "sessao_1",
      user_id: "usr_1",
      categoria: "MANUTENCAO",
      id_protocolo: "manutencao_ferragens",
      titulo: "Via Teste",
      escalada_uid: null,
      latitude: null,
      longitude: null,
      versao_atual: 2,
      criado_em: "2026-11-08T00:00:00Z",
      atualizado_em: "2026-11-08T01:00:00Z",
    },
    versaoExibida: { ...v2, status_moderacao: "em_analise" },
  });
  assertEquals(htmlEmAnalise.includes('http-equiv="refresh"'), true);
  assertEquals(
    htmlEmAnalise.includes('<meta name="robots" content="noindex, nofollow" />'),
    true,
  );
  assertEquals(htmlEmAnalise.includes("window.location.reload()"), true);
  assertEquals(htmlEmAnalise.includes("Renato Ferreira"), true);
});

Deno.test("renderizador_pagina_laudo: neutraliza Stored XSS em XHTML, CSS e JSON-LD e gera CSP estrita com hash SHA-256 exato dos scripts estáticos", async () => {
  const xhtmlMalicioso = `<html><body>
    <h1>Laudo Seguro</h1>
    <script>alert("xss1")</script>
    <img src="midias/foto_1.webp" onerror="fetch('https://evil.test')" onload="alert(1)" />
    <a href="javascript:alert(2)">Link malicioso</a>
    <a href="https://arestaclimb.com">Link seguro</a>
    <iframe src="https://evil.test/phish"></iframe>
    <svg onload="alert(3)"><script>alert(4)</script></svg>
    <object data="https://evil.test/x.swf"></object>
  </body></html>`;

  const htmlLimpo = sanitizarHtmlLaudo(xhtmlMalicioso);
  assertEquals(htmlLimpo.includes("<script"), false);
  assertEquals(htmlLimpo.includes("onerror"), false);
  assertEquals(htmlLimpo.includes("onload"), false);
  assertEquals(htmlLimpo.includes("javascript:"), false);
  assertEquals(htmlLimpo.includes("<iframe"), false);
  assertEquals(htmlLimpo.includes("<svg"), false);
  assertEquals(htmlLimpo.includes("<object"), false);
  assertEquals(htmlLimpo.includes("<h1>Laudo Seguro</h1>"), true);
  assertEquals(htmlLimpo.includes('href="https://arestaclimb.com"'), true);

  const cssMalicioso = `
    body { color: #222; background: url("javascript:alert(1)"); }
    @import url("https://evil.test/steal.css");
    </style><script>alert("css_breakout")</script><style>
    .x { width: expression(alert(1)); }
  `;
  const cssLimpo = sanitizarCssLaudo(cssMalicioso);
  assertEquals(cssLimpo.toLowerCase().includes("</style"), false);
  assertEquals(cssLimpo.toLowerCase().includes("<script"), false);
  assertEquals(cssLimpo.toLowerCase().includes("@import"), false);
  assertEquals(cssLimpo.toLowerCase().includes("javascript:"), false);
  assertEquals(cssLimpo.toLowerCase().includes("expression("), false);
  assertEquals(cssLimpo.includes("color: #222"), true);

  const jsonLdSeguro = serializarJsonLdSeguro({
    headline: 'Via </script><script>alert("jsonld")</script>',
  });
  assertEquals(jsonLdSeguro.includes("</script>"), false);
  assertEquals(jsonLdSeguro.includes("\\u003c/script\\u003e"), true);

  const v1 = {
    id_sessao: "sessao_xss",
    versao: 1,
    r2_key: "laudos/sessao_xss/v1.epub",
    tamanho_bytes: 100,
    hash_epub_sha256: "h1",
    fingerprint_chave: "abcdef0123456789abcdef0123456789",
    nome_mantenedor: "Renato",
    clube_mantenedor: null,
    indices_zip_json: JSON.stringify({
      'OEBPS/midias/x"><meta http-equiv="refresh" content="0;url=https://evil.test/phish"><meta a=".webp': {
        offset: 0,
        length: 10,
        metodo: 0,
        tamanhoDescomprimido: 10,
        mimeType: "image/webp",
      },
    }),
    materiais_referenciados_json: "[]",
    status_moderacao: "ativo",
    motivo_moderacao: null,
    criado_em: "2026-11-08T00:00:00Z",
  };
  const pagina = renderizarPaginaPublicaLaudo({
    laudo: {
      id_sessao: "sessao_xss",
      user_id: "usr_1",
      categoria: "MANUTENCAO",
      id_protocolo: "manutencao_ferragens",
      titulo: 'Via </script><script>alert(1)</script>',
      escalada_uid: null,
      latitude: null,
      longitude: null,
      versao_atual: 1,
      criado_em: "2026-11-08T00:00:00Z",
      atualizado_em: "2026-11-08T00:00:00Z",
    },
    versaoExibida: v1,
    todasVersoes: [v1],
    chaveInfo: null,
    totalLaudosAssinadosPelaChave: 1,
    xhtmlOriginal: xhtmlMalicioso,
    cssOriginal: cssMalicioso,
  });

  // Página renderizada não possui onclick inline nem payloads XSS / meta refresh injetados
  assertEquals(pagina.includes('onclick="'), false);
  assertEquals(pagina.includes('alert("xss1")'), false);
  assertEquals(pagina.includes('alert("css_breakout")'), false);
  assertEquals(pagina.includes("javascript:alert(2)"), false);
  assertEquals(pagina.includes('http-equiv="refresh"'), false);
  const matchOgImage = pagina.match(/<meta property="og:image" content="([^"]*)" \/>/);
  assertEquals(matchOgImage !== null, true);
  assertEquals(
    matchOgImage![1].startsWith(
      "https://fixalog.app/v/sessao_xss/midias/OEBPS/midias/x%22%3E%3Cmeta",
    ),
    true,
  );
  assertEquals(matchOgImage![1].includes("<"), false);
  assertEquals(matchOgImage![1].includes(">"), false);

  // Verifica que os hashes SHA-256 das constantes CSP correspondem exatamente aos scripts inline estáticos
  const calcularHashCsp = async (script: string): Promise<string> => {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(script));
    let bin = "";
    for (const b of new Uint8Array(buf)) bin += String.fromCharCode(b);
    return `'sha256-${btoa(bin)}'`;
  };
  assertEquals(
    CABECALHO_CSP_LAUDO_PUBLICO.includes(await calcularHashCsp(SCRIPT_LAUDO_PUBLICO)),
    true,
  );
  assertEquals(
    CABECALHO_CSP_EM_ANALISE.includes(await calcularHashCsp(SCRIPT_EM_ANALISE_LAUDO)),
    true,
  );
  assertEquals(CABECALHO_CSP_LAUDO_PUBLICO.includes("'unsafe-inline'"), true);
  assertEquals(
    CABECALHO_CSP_LAUDO_PUBLICO.includes("script-src 'unsafe-inline'"),
    false,
  );
  assertEquals(CABECALHO_CSP_PAGINA_ERRO.includes("script-src 'none'"), true);
});

Deno.test("renderizador_pagina_laudo: renderiza casca nos 9 idiomas, RTL arabe com isolamento bidi do miolo e paginas de erro 400/404/451", () => {
  const v1 = {
    id_sessao: "sessao_i18n",
    versao: 1,
    r2_key: "laudos/sessao_i18n/v1.epub",
    tamanho_bytes: 100,
    hash_epub_sha256: "h1",
    fingerprint_chave: "abcdef0123456789abcdef0123456789",
    nome_mantenedor: "Renato Ferreira",
    clube_mantenedor: null,
    indices_zip_json: "{}",
    materiais_referenciados_json: "[]",
    status_moderacao: "ativo",
    motivo_moderacao: null,
    criado_em: "2026-11-08T00:00:00Z",
  };
  const laudoBase = {
    id_sessao: "sessao_i18n",
    user_id: "usr_1",
    categoria: "MATERIAL",
    id_protocolo: "material_registration",
    titulo: "Parabolt Inox 316L",
    escalada_uid: null,
    latitude: null,
    longitude: null,
    versao_atual: 1,
    criado_em: "2026-11-08T00:00:00Z",
    atualizado_em: "2026-11-08T01:00:00Z",
  };

  // Casca RTL Árabe envolvendo miolo LTR Português legado (sem lang) + links de versão preservando &lang=ar
  const htmlAr = renderizarPaginaPublicaLaudo({
    laudo: laudoBase,
    versaoExibida: v1,
    todasVersoes: [v1],
    chaveInfo: null,
    totalLaudosAssinadosPelaChave: 2,
    xhtmlOriginal: "<html><body><h1>Conteúdo Pericial Assinado</h1></body></html>",
    cssOriginal: "",
    materiaisAnexosXhtml: [
      { idMaterial: "mat_ar", xhtml: '<html lang="en"><body><p>Bolt</p></body></html>' },
    ],
    idiomaCasca: "ar",
    idiomaExplicitoQuery: "ar",
    versaoQueryExplicita: 1,
  });

  assertEquals(htmlAr.includes('<html lang="ar" dir="rtl">'), true);
  assertEquals(htmlAr.includes('<meta property="og:locale" content="ar_AR" />'), true);
  assertEquals(htmlAr.includes("AR · العربية"), true);
  assertEquals(htmlAr.includes('href="/v/sessao_i18n?v=1&amp;lang=ar"'), true);
  assertEquals(htmlAr.includes('href="/v/sessao_i18n?v=1&amp;lang=ja"'), true);
  assertEquals(htmlAr.includes('<div class="conteudo-laudo-epub" lang="pt-BR" dir="ltr">'), true);
  assertEquals(htmlAr.includes('data-material-id="mat_ar" lang="en" dir="ltr"'), true);
  assertEquals(htmlAr.includes('<span dir="ltr">2026-11-08T00:00:00Z</span>'), true);

  // Casca LTR Inglês envolvendo miolo RTL Árabe assinado
  const htmlEnComMioloAr = renderizarPaginaPublicaLaudo({
    laudo: laudoBase,
    versaoExibida: v1,
    todasVersoes: [v1],
    chaveInfo: null,
    totalLaudosAssinadosPelaChave: 1,
    xhtmlOriginal: '<html lang="ar" dir="rtl"><body><h1>تقرير فني</h1></body></html>',
    cssOriginal: "",
    idiomaCasca: "en",
  });
  assertEquals(htmlEnComMioloAr.includes('<html lang="en" dir="ltr">'), true);
  assertEquals(htmlEnComMioloAr.includes('<meta property="og:locale" content="en_US" />'), true);
  assertEquals(htmlEnComMioloAr.includes('<div class="conteudo-laudo-epub" lang="ar" dir="rtl">'), true);
  assertEquals(htmlEnComMioloAr.includes('href="/v/sessao_i18n?v=1"'), true);

  // Tela Em Análise em árabe RTL sem letter-spacing em texto árabe
  const emAnaliseAr = renderizarPaginaEmAnaliseLaudo({
    laudo: laudoBase,
    versaoExibida: { ...v1, status_moderacao: "em_analise" },
    idiomaCasca: "ar",
  });
  assertEquals(emAnaliseAr.includes('<html lang="ar" dir="rtl">'), true);
  assertEquals(emAnaliseAr.includes('html[dir="rtl"] .selo'), true);
  assertEquals(emAnaliseAr.includes("AR · العربية"), true);

  // Páginas de erro 400 (href relativo ?lang=), 404 (laudo e versão) e 451 em japonês e árabe
  const erro400 = renderizarPaginaErroLaudo({
    tipoErro: "parametro_invalido",
    idiomaCasca: "ja",
    caminhoBaseSeletor: "",
  });
  assertEquals(erro400.includes('<html lang="ja" dir="ltr">'), true);
  assertEquals(erro400.includes('<meta name="robots" content="noindex, nofollow" />'), true);
  assertEquals(erro400.includes('href="?lang=en"'), true);

  const erro404Laudo = renderizarPaginaErroLaudo({
    tipoErro: "laudo_nao_encontrado",
    idiomaCasca: "de",
    caminhoBaseSeletor: "/v/inexistente",
  });
  assertEquals(erro404Laudo.includes('<html lang="de" dir="ltr">'), true);
  assertEquals(erro404Laudo.includes('href="/v/inexistente?lang=fr"'), true);

  const erro404Versao = renderizarPaginaErroLaudo({
    tipoErro: "versao_nao_encontrada",
    idiomaCasca: "es",
    caminhoBaseSeletor: "/v/sessao_i18n",
  });
  assertEquals(erro404Versao.includes('<html lang="es" dir="ltr">'), true);

  const erro451 = renderizarPaginaErroLaudo({
    tipoErro: "laudo_bloqueado",
    idiomaCasca: "ar",
    caminhoBaseSeletor: "/v/sessao_i18n",
  });
  assertEquals(erro451.includes('<html lang="ar" dir="rtl">'), true);
});
