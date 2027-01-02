// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  assertEquals,
  assertStringIncludes,
} from "@std/assert";
import workerDefault, {
  criarOpcoesSentry,
  processarRequisicao,
} from "../src/index.ts";

const CABECALHO_CACHE_WELL_KNOWN = "public, max-age=86400, s-maxage=31536000";
const CABECALHO_CACHE_PAGINA_LINK =
  "public, max-age=14400, s-maxage=604800, stale-while-revalidate=86400";
const CABECALHO_CACHE_REDIRECIONAMENTO_LONGO =
  "public, max-age=86400, s-maxage=2592000, stale-while-revalidate=86400";
const CABECALHO_CACHE_REDIRECIONAMENTO_HOST_PRIVADO = "private, max-age=86400";
const CABECALHO_CACHE_NEGOCIADO_PRIVADO = "private, max-age=300";
const CABECALHO_CACHE_THUMBNAIL_OG =
  "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400";
import { BancoD1Fake } from "./banco_d1_fake.ts";
import { BucketR2MidiaFake } from "./bucket_r2_midia_fake.ts";
import { VerificadorPerfilSupabaseFake } from "./verificador_perfil_supabase_fake.ts";
import { ClienteServingCdn } from "../src/cliente_serving_cdn.ts";
import {
  ClienteServingCdnFake,
  construirBytesCroquiTeste,
  construirBytesIndiceTeste,
} from "./cliente_serving_cdn_fake.ts";
import { PurgadorCacheFake } from "./purgador_cache_fake.ts";
import { RelatorSentryFake } from "../../../supabase/functions/compartilhado/relator_sentry_fake.ts";
import {
  GrauVia_GrauVia,
  TipoParede_TipoParede,
} from "../../../aresta_api/proto/generated/ts/croqui.ts";
import {
  codificarPacoteTraducaoCroqui,
  OrigemTraducaoPacote_Enum,
} from "../../../aresta_api/proto/generated/ts/traducao_croqui.ts";

function criarBancoComVia(): BancoD1Fake {
  const banco = new BancoD1Fake();
  banco.inserirCroqui({
    croqui_uid: "CROQUI12345678",
    id_slug: "br_mg_serra_do_cipo",
    nome: "Serra do Cipó",
    cidade: "Santana do Riacho",
    estado: "MG",
    latitude_e7: -193456780,
    longitude_e7: -436123450,
    url_google_maps: "https://maps.app.goo.gl/SerraDoCipo",
  });
  banco.inserirEntidade({
    uid: "SETOR123456789",
    tipo: "setor",
    croqui_uid: "CROQUI12345678",
    nome: "Setor Vale da Lua",
    escalada_grau: null,
    escalada_tipo: null,
    setor_uid: null,
    grupo_uid: null,
  });
  banco.inserirEntidade({
    uid: "ESCALA12345678",
    tipo: "escalada",
    croqui_uid: "CROQUI12345678",
    nome: "Rapa Nui",
    escalada_grau: "7b",
    escalada_tipo: "esportiva",
    setor_uid: "SETOR123456789",
    grupo_uid: null,
  });
  return banco;
}

Deno.test("worker app-links: responde a OPTIONS com 204 e rejeita POST/PUT/DELETE com 405", async () => {
  const resOptions = await processarRequisicao(
    new Request("https://aresta.cc/health", { method: "OPTIONS" })
  );
  assertEquals(resOptions.status, 204);
  assertEquals(resOptions.headers.get("Access-Control-Allow-Origin"), "*");

  for (const metodo of ["POST", "PUT", "DELETE"]) {
    const res = await processarRequisicao(
      new Request("https://aresta.cc/health", { method: metodo })
    );
    assertEquals(res.status, 405);
    assertEquals(res.headers.get("Allow"), "GET, HEAD, OPTIONS");
  }
});

Deno.test("worker app-links: GET /health retorna 200, aresta.cc e www.aresta.cc negociam idioma (302 private sem ?lang= / 301 longo com ?lang=) e /croquis fora do host canonico usa cache private", async () => {
  const resHealth = await workerDefault.fetch(
    new Request("https://aresta.cc/health"),
    {}
  );
  assertEquals(resHealth.status, 200);
  assertEquals(resHealth.headers.get("Cache-Control"), "no-store");
  assertStringIncludes(await resHealth.text(), "operacional");

  const resRaiz = await processarRequisicao(new Request("https://aresta.cc/"));
  assertEquals(resRaiz.status, 302);
  assertEquals(
    resRaiz.headers.get("Location"),
    "https://arestaclimb.com/croquis"
  );
  assertEquals(
    resRaiz.headers.get("Cache-Control"),
    CABECALHO_CACHE_NEGOCIADO_PRIVADO
  );
  assertEquals(resRaiz.headers.get("Vary"), "Accept-Language");

  const resRaizWww = await processarRequisicao(
    new Request("https://www.aresta.cc/?utm_source=bio")
  );
  assertEquals(resRaizWww.status, 302);
  assertEquals(
    resRaizWww.headers.get("Location"),
    "https://arestaclimb.com/croquis?utm_source=bio"
  );
  assertEquals(
    resRaizWww.headers.get("Cache-Control"),
    CABECALHO_CACHE_NEGOCIADO_PRIVADO
  );
  assertEquals(resRaizWww.headers.get("Vary"), "Accept-Language");

  const resRaizLangExplicito = await processarRequisicao(
    new Request("https://aresta.cc/?lang=ja&utm_source=bio")
  );
  assertEquals(resRaizLangExplicito.status, 301);
  assertEquals(
    resRaizLangExplicito.headers.get("Location"),
    "https://arestaclimb.com/ja/croquis?utm_source=bio"
  );
  assertEquals(
    resRaizLangExplicito.headers.get("Cache-Control"),
    "public, max-age=86400, s-maxage=31536000"
  );
  assertEquals(resRaizLangExplicito.headers.get("Vary"), null);

  const banco = criarBancoComVia();
  const resWwwCurto = await processarRequisicao(
    new Request("https://www.aresta.cc/s/ESCALA12345678?campanha=verao"),
    { DB: banco }
  );
  assertEquals(resWwwCurto.status, 302);
  assertEquals(
    resWwwCurto.headers.get("Location"),
    "https://arestaclimb.com/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui?campanha=verao&utm_source=compartilhamento&utm_medium=social"
  );
  assertEquals(
    resWwwCurto.headers.get("Cache-Control"),
    CABECALHO_CACHE_NEGOCIADO_PRIVADO
  );
  assertEquals(resWwwCurto.headers.get("Vary"), "Accept-Language");

  const resWwwCurtoExplicito = await processarRequisicao(
    new Request("https://www.aresta.cc/s/ESCALA12345678?lang=fr&campanha=verao"),
    { DB: banco }
  );
  assertEquals(resWwwCurtoExplicito.status, 301);
  assertEquals(
    resWwwCurtoExplicito.headers.get("Location"),
    "https://arestaclimb.com/fr/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui?campanha=verao&utm_source=compartilhamento&utm_medium=social"
  );
  assertEquals(
    resWwwCurtoExplicito.headers.get("Cache-Control"),
    CABECALHO_CACHE_REDIRECIONAMENTO_LONGO
  );
  assertEquals(resWwwCurtoExplicito.headers.get("Vary"), null);

  const urlsNaoCanonicasMesmoCaminho = [
    [
      "https://www.arestaclimb.com/",
      "https://arestaclimb.com/",
    ],
    [
      "https://www.arestaclimb.com/editor?utm_source=blog",
      "https://arestaclimb.com/editor?utm_source=blog",
    ],
    [
      "https://www.arestaclimb.com/robots.txt",
      "https://arestaclimb.com/robots.txt",
    ],
    [
      "https://www.arestaclimb.com/croquis?uf=MG",
      "https://arestaclimb.com/croquis?uf=MG",
    ],
    [
      "https://www.arestaclimb.com/fr/croquis/",
      "https://arestaclimb.com/fr/croquis",
    ],
    [
      "https://aresta.cc/croquis",
      "https://arestaclimb.com/croquis",
    ],
    [
      "https://aresta.cc/croquis/",
      "https://arestaclimb.com/croquis",
    ],
    [
      "https://www.aresta.cc/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui",
      "https://arestaclimb.com/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui",
    ],
  ];

  for (const [origem, destinoEsperado] of urlsNaoCanonicasMesmoCaminho) {
    const resHostNaoCanonico = await processarRequisicao(new Request(origem));
    assertEquals(resHostNaoCanonico.status, 301);
    assertEquals(resHostNaoCanonico.headers.get("Location"), destinoEsperado);
    assertEquals(
      resHostNaoCanonico.headers.get("Cache-Control"),
      CABECALHO_CACHE_REDIRECIONAMENTO_HOST_PRIVADO
    );
    assertEquals(CABECALHO_CACHE_REDIRECIONAMENTO_HOST_PRIVADO, "private, max-age=86400");
  }

  const resWwwBarraFinal = await processarRequisicao(
    new Request("https://www.arestaclimb.com/croquis/?uf=MG")
  );
  assertEquals(resWwwBarraFinal.status, 301);
  assertEquals(
    resWwwBarraFinal.headers.get("Location"),
    "https://arestaclimb.com/croquis?uf=MG"
  );

  // Invariante anti-loop: nenhum redirect publico com s-maxage pode apontar para o mesmo pathname da origem
  const paresPublicos = [
    ["https://aresta.cc/?lang=ja&utm_source=bio", resRaizLangExplicito],
    ["https://www.aresta.cc/s/ESCALA12345678?lang=fr&campanha=verao", resWwwCurtoExplicito],
    ["https://www.arestaclimb.com/croquis/?uf=MG", resWwwBarraFinal],
  ] as const;

  for (const [urlOrigem, resposta] of paresPublicos) {
    const cacheControl = resposta.headers.get("Cache-Control") ?? "";
    const location = resposta.headers.get("Location") ?? "";
    if (cacheControl.includes("public") || cacheControl.includes("s-maxage")) {
      assertEquals(
        new URL(location).pathname === new URL(urlOrigem).pathname,
        false
      );
    }
  }
});

Deno.test("worker app-links: serve /.well-known/*, /robots.txt e /favicon.* com cache longo na borda", async () => {
  for (const hostWellKnown of [
    "aresta.cc",
    "www.arestaclimb.com",
    "app.arestaclimb.com",
  ]) {
    const resAndroid = await processarRequisicao(
      new Request(`https://${hostWellKnown}/.well-known/assetlinks.json`)
    );
    assertEquals(resAndroid.status, 200);
    assertEquals(
      resAndroid.headers.get("Cache-Control"),
      CABECALHO_CACHE_WELL_KNOWN
    );
    const jsonAndroid = await resAndroid.json();
    assertEquals(jsonAndroid.length, 2);
    assertEquals(jsonAndroid[0].target.package_name, "app.escalada.croquis");
    assertEquals(jsonAndroid[0].target.sha256_cert_fingerprints.length, 6);
    assertEquals(jsonAndroid[1].target.package_name, "com.arestaclimb.fixalog");
    assertEquals(jsonAndroid[1].target.sha256_cert_fingerprints.length, 6);

    const resIosHost = await processarRequisicao(
      new Request(
        `https://${hostWellKnown}/.well-known/apple-app-site-association`
      )
    );
    assertEquals(resIosHost.status, 200);
  }

  const bancoPlacas = new BancoD1Fake();
  bancoPlacas.inserirCroqui({
    croqui_uid: "CROQUIIGARAPE1",
    id_slug: "br_mg_igarape_pedra_grande",
    nome: "Pedra Grande",
    cidade: "Igarapé",
    estado: "MG",
    latitude_e7: -200700000,
    longitude_e7: -443000000,
    url_google_maps: null,
  });
  bancoPlacas.inserirEntidade({
    uid: "sQ7YgEG6ONsPXt",
    tipo: "setor",
    croqui_uid: "CROQUIIGARAPE1",
    nome: "Bloco Democracia",
    escalada_grau: null,
    escalada_tipo: null,
    setor_uid: null,
    grupo_uid: null,
  });
  const resPlacaIgarape = await processarRequisicao(
    new Request(
      "https://app.arestaclimb.com/br_mg_igarape_pedra_grande/bloco_democracia"
    ),
    { DB: bancoPlacas }
  );
  assertEquals(resPlacaIgarape.status, 302);
  assertEquals(resPlacaIgarape.headers.get("Vary"), "Accept-Language");
  assertEquals(
    resPlacaIgarape.headers.get("Cache-Control"),
    CABECALHO_CACHE_NEGOCIADO_PRIVADO
  );
  assertEquals(
    resPlacaIgarape.headers.get("Location"),
    "https://arestaclimb.com/croquis/sQ7YgEG6ONsPXt/mg-pedra-grande-bloco-democracia?utm_source=placa_rocha&utm_medium=qrcode"
  );

  const resIos = await processarRequisicao(
    new Request("https://aresta.cc/.well-known/apple-app-site-association")
  );
  assertEquals(resIos.status, 200);
  const jsonIos = await resIos.json();
  assertEquals(jsonIos.applinks.details[0].paths, ["/*"]);

  const resRobots = await processarRequisicao(
    new Request("https://aresta.cc/robots.txt")
  );
  assertEquals(resRobots.status, 200);
  assertEquals(
    resRobots.headers.get("Cache-Control"),
    CABECALHO_CACHE_REDIRECIONAMENTO_HOST_PRIVADO
  );
  const textoRobotsArestaCc = await resRobots.text();
  assertStringIncludes(textoRobotsArestaCc, "User-agent: Epochal-Search\nDisallow: /");
  assertStringIncludes(textoRobotsArestaCc, "User-agent: MJ12bot\nDisallow: /");
  assertStringIncludes(textoRobotsArestaCc, "User-agent: SemrushBot\nDisallow: /");
  assertStringIncludes(textoRobotsArestaCc, "User-agent: *");
  assertStringIncludes(textoRobotsArestaCc, "Disallow: /cdn-cgi/");

  for (const hostInterno of [
    "waha.arestaclimb.com",
    "ntfy.arestaclimb.com",
    "perfil.arestaclimb.com",
  ]) {
    const resInterno = await processarRequisicao(
      new Request(`https://${hostInterno}/robots.txt`)
    );
    assertEquals(resInterno.status, 200);
    assertEquals(
      resInterno.headers.get("Cache-Control"),
      CABECALHO_CACHE_REDIRECIONAMENTO_HOST_PRIVADO
    );
    assertEquals(resInterno.headers.get("X-Robots-Tag"), "noindex, nofollow");
    assertEquals(await resInterno.text(), "User-agent: *\nDisallow: /\n");
  }

  const resServingRobots = await processarRequisicao(
    new Request("https://serving.arestaclimb.com/robots.txt")
  );
  assertEquals(resServingRobots.status, 200);
  assertEquals(
    resServingRobots.headers.get("Cache-Control"),
    CABECALHO_CACHE_REDIRECIONAMENTO_HOST_PRIVADO
  );
  const textoServingRobots = await resServingRobots.text();
  assertStringIncludes(textoServingRobots, "Disallow: /$");
  assertStringIncludes(textoServingRobots, "Disallow: /cdn-cgi/");
  assertEquals(textoServingRobots.includes("Disallow: /perfil/"), false);
  assertStringIncludes(textoServingRobots, "Disallow: /*.binarypb$");
  assertStringIncludes(textoServingRobots, "Allow: /\n");

  const resSvg = await processarRequisicao(
    new Request("https://aresta.cc/favicon.svg")
  );
  assertEquals(resSvg.status, 200);
  assertEquals(resSvg.headers.get("Content-Type"), "image/svg+xml; charset=utf-8");
  assertStringIncludes(await resSvg.text(), "#ea5341");

  const resIco = await processarRequisicao(
    new Request("https://aresta.cc/favicon.ico")
  );
  assertEquals(resIco.status, 301);
  assertEquals(
    resIco.headers.get("Location"),
    "https://arestaclimb.com/favicon.ico"
  );
});

Deno.test("worker app-links: aresta.cc/<prefixo>/<uid> negocia Accept-Language (302 private + Vary) e usa 301 longo com ?lang= removendo lang redundante", async () => {
  const banco = criarBancoComVia();
  const reqNegociada = new Request(
    "https://aresta.cc/sm/ESCALA12345678?campanha=inverno",
    { headers: { "Accept-Language": "es-MX,es;q=0.9,en;q=0.8" } }
  );
  const resNegociada = await workerDefault.fetch(reqNegociada, { DB: banco });

  assertEquals(resNegociada.status, 302);
  assertEquals(
    resNegociada.headers.get("Cache-Control"),
    CABECALHO_CACHE_NEGOCIADO_PRIVADO
  );
  assertEquals(resNegociada.headers.get("Vary"), "Accept-Language");
  assertEquals(
    resNegociada.headers.get("Location"),
    "https://arestaclimb.com/es/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui?campanha=inverno&mapa=1&utm_source=compartilhamento&utm_medium=social"
  );
  assertEquals(banco.totalConsultasExecutadas, 1);

  const reqExplicita = new Request(
    "https://aresta.cc/sm/ESCALA12345678?lang=en&campanha=inverno"
  );
  const resExplicita = await workerDefault.fetch(reqExplicita, { DB: banco });
  assertEquals(resExplicita.status, 301);
  assertEquals(
    resExplicita.headers.get("Cache-Control"),
    CABECALHO_CACHE_REDIRECIONAMENTO_LONGO
  );
  assertEquals(resExplicita.headers.get("Vary"), null);
  assertEquals(
    resExplicita.headers.get("Location"),
    "https://arestaclimb.com/en/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui?campanha=inverno&mapa=1&utm_source=compartilhamento&utm_medium=social"
  );
});

Deno.test("worker vitrine: serve /croquis (diretorio + mapao), normaliza /croquis/ com 301, serve /croquis/busca.json e /croquis/sitemap.xml com cache de 7 dias", async () => {
  const banco = criarBancoComVia();
  const clienteServing = new ClienteServingCdnFake();

  const resBarra = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis/?utm_source=menu"),
    { DB: banco, clienteServing }
  );
  assertEquals(resBarra.status, 301);
  assertEquals(
    resBarra.headers.get("Location"),
    "https://arestaclimb.com/croquis?utm_source=menu"
  );

  const resIndice = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis"),
    { DB: banco, clienteServing }
  );
  assertEquals(resIndice.status, 200);
  assertEquals(
    resIndice.headers.get("Cache-Control"),
    CABECALHO_CACHE_PAGINA_LINK
  );
  const htmlIndice = await resIndice.text();
  assertStringIncludes(htmlIndice, "Serra do Cipó");
  assertStringIncludes(htmlIndice, 'id="mapaVitrineCroquis"');
  assertStringIncludes(htmlIndice, "/croquis/busca.json");

  const resBusca = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis/busca.json"),
    { DB: banco, clienteServing }
  );
  assertEquals(resBusca.status, 200);
  assertEquals(
    resBusca.headers.get("Content-Type"),
    "application/json; charset=utf-8"
  );
  assertEquals(
    resBusca.headers.get("Cache-Control"),
    CABECALHO_CACHE_PAGINA_LINK
  );
  const itensBusca = await resBusca.json();
  assertEquals(itensBusca.length, 3);
  assertEquals(
    itensBusca.some(
      (i: { uid: string; slug: string }) =>
        i.uid === "ESCALA12345678" && i.slug === "mg-serra-do-cipo-rapa-nui"
    ),
    true
  );

  const resSitemap = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis/sitemap.xml"),
    { DB: banco, clienteServing }
  );
  assertEquals(resSitemap.status, 200);
  assertEquals(
    resSitemap.headers.get("Content-Type"),
    "application/xml; charset=utf-8"
  );
  const xmlIndex = await resSitemap.text();
  assertStringIncludes(xmlIndex, "<sitemapindex");
  assertStringIncludes(
    xmlIndex,
    "<loc>https://arestaclimb.com/croquis/sitemap-pt.xml</loc>"
  );
  assertStringIncludes(
    xmlIndex,
    "<loc>https://arestaclimb.com/croquis/sitemap-ar.xml</loc>"
  );

  const resSubsitemapPt = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis/sitemap-pt.xml"),
    { DB: banco, clienteServing }
  );
  assertEquals(resSubsitemapPt.status, 200);
  assertEquals(
    resSubsitemapPt.headers.get("Content-Type"),
    "application/xml; charset=utf-8"
  );
  assertStringIncludes(
    await resSubsitemapPt.text(),
    "<loc>https://arestaclimb.com/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui</loc>"
  );
});

Deno.test("worker vitrine: usa precomputados de v4/indice.binarypb em /croquis e gera /croquis/sitemap.xml com 0 consultas D1 dentro do teto", async () => {
  const banco = criarBancoComVia();
  const clienteServing = new ClienteServingCdnFake();
  clienteServing.definirIndiceBytes(
    construirBytesIndiceTeste([
      {
        id: "br_mg_serra_do_cipo",
        croquiUid: "CROQUI12345678",
        segundosUnix: 1764288000,
        precomputados: {
          totalGrupos: 1,
          totalSetores: 12,
          totalEscaladas: 180,
        },
      },
    ])
  );

  // 1. /croquis consulta apenas catalogo_croquis (1 query) e exibe totais precomputados da CDN
  const resIndice = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis"),
    { DB: banco, clienteServing }
  );
  assertEquals(resIndice.status, 200);
  assertEquals(banco.totalConsultasExecutadas, 1);
  const htmlIndice = await resIndice.text();
  assertStringIncludes(htmlIndice, "12 setores");
  assertStringIncludes(htmlIndice, "180 escaladas");

  // 2. /croquis/sitemap.xml com teto <= 25000 nao executa nenhuma consulta no D1
  const consultasAntes = banco.totalConsultasExecutadas;
  const resSitemapRapido = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis/sitemap.xml"),
    { DB: banco, clienteServing }
  );
  assertEquals(resSitemapRapido.status, 200);
  assertEquals(banco.totalConsultasExecutadas, consultasAntes);
  const xmlRapido = await resSitemapRapido.text();
  assertStringIncludes(xmlRapido, "<sitemapindex");
  assertStringIncludes(xmlRapido, "<lastmod>2025-11-28</lastmod>");
  assertStringIncludes(xmlRapido, "<loc>https://arestaclimb.com/croquis/sitemap-pt.xml</loc>");

  // 3. Se o teto ultrapassar 25.000 entradas, consulta o D1 para paginação exata
  clienteServing.definirIndiceBytes(
    construirBytesIndiceTeste([
      {
        id: "br_mg_serra_do_cipo",
        croquiUid: "CROQUI12345678",
        segundosUnix: 1764288000,
        precomputados: {
          totalGrupos: 1,
          totalSetores: 100,
          totalEscaladas: 26000,
        },
      },
    ])
  );
  const resSitemapAcimaTeto = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis/sitemap.xml"),
    { DB: banco, clienteServing }
  );
  assertEquals(resSitemapAcimaTeto.status, 200);
  assertEquals(banco.totalConsultasExecutadas > consultasAntes, true);
});

Deno.test("worker vitrine: redireciona 301 quando falta slug ou slug antigo diverge e renderiza HTML SSR 200 quando slug bate com o canonico", async () => {
  const banco = criarBancoComVia();
  const clienteServing = new ClienteServingCdnFake();

  const resSemSlug = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis/SETOR123456789?mapa=1"),
    { DB: banco, clienteServing }
  );
  assertEquals(resSemSlug.status, 301);
  assertEquals(
    resSemSlug.headers.get("Location"),
    "https://arestaclimb.com/croquis/SETOR123456789/mg-serra-do-cipo-setor-vale-da-lua?mapa=1"
  );

  const resSlugAntigo = await processarRequisicao(
    new Request(
      "https://arestaclimb.com/croquis/SETOR123456789/slug-velho?utm_source=google"
    ),
    { DB: banco, clienteServing }
  );
  assertEquals(resSlugAntigo.status, 301);
  assertEquals(
    resSlugAntigo.headers.get("Location"),
    "https://arestaclimb.com/croquis/SETOR123456789/mg-serra-do-cipo-setor-vale-da-lua?utm_source=google"
  );

  const resOk = await processarRequisicao(
    new Request(
      "https://arestaclimb.com/croquis/SETOR123456789/mg-serra-do-cipo-setor-vale-da-lua"
    ),
    { DB: banco, clienteServing }
  );
  assertEquals(resOk.status, 200);
  assertEquals(resOk.headers.get("Cache-Control"), CABECALHO_CACHE_PAGINA_LINK);
  const html = await resOk.text();
  assertStringIncludes(html, "Setor Vale da Lua");
  assertStringIncludes(html, "Rapa Nui");
  assertStringIncludes(html, "https://maps.app.goo.gl/SerraDoCipo");
});

Deno.test("worker app-links: GET e HEAD /og/<id_slug>.webp (com ou sem ?v=) servem miniatura com Cache-Tag croqui-<id_slug>, 404 quando ausente e 502 com Sentry em falha", async () => {
  const clienteServing = new ClienteServingCdnFake();
  const bytesWebp = new Uint8Array([82, 73, 70, 0, 87, 69, 66, 80]);
  clienteServing.inserirThumbnail("br_mg_serra_do_cipo", bytesWebp);

  const resGet = await processarRequisicao(
    new Request("https://aresta.cc/og/br_mg_serra_do_cipo.webp?v=470aeac79c6f"),
    { clienteServing }
  );
  assertEquals(resGet.status, 200);
  assertEquals(resGet.headers.get("Cache-Control"), CABECALHO_CACHE_THUMBNAIL_OG);
  assertEquals(resGet.headers.get("Cache-Tag"), "croqui-br_mg_serra_do_cipo");
  assertEquals(new Uint8Array(await resGet.arrayBuffer()), bytesWebp);

  const resHead = await processarRequisicao(
    new Request("https://aresta.cc/og/br_mg_serra_do_cipo.webp", {
      method: "HEAD",
    }),
    { clienteServing }
  );
  assertEquals(resHead.status, 200);
  assertEquals(resHead.headers.get("Cache-Tag"), "croqui-br_mg_serra_do_cipo");
  assertEquals(await resHead.text(), "");

  const res404 = await processarRequisicao(
    new Request("https://aresta.cc/og/croqui_inexistente.webp"),
    { clienteServing }
  );
  assertEquals(res404.status, 404);

  const relatorFake = new RelatorSentryFake();
  clienteServing.configurarFalha("Falha na CDN de thumbnails");
  const res502 = await processarRequisicao(
    new Request("https://aresta.cc/og/br_mg_serra_do_cipo.webp"),
    {
      clienteServing,
      SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
      relatorSentry: relatorFake,
    }
  );
  assertEquals(res502.status, 502);
  assertEquals(relatorFake.eventos.length, 1);

  const clienteComErroLiteral: ClienteServingCdn = {
    obterSnapshotIndice() {
      return Promise.reject("erro_rede_literal");
    },
    obterPacoteCroqui() {
      return Promise.reject("erro_rede_literal");
    },
    obterPacoteTraducaoCroqui() {
      return Promise.reject("erro_rede_literal");
    },
    obterThumbnail() {
      return Promise.reject("erro_rede_literal");
    },
  };
  const res502Literal = await processarRequisicao(
    new Request("https://aresta.cc/og/br_mg_serra_do_cipo.webp"),
    {
      clienteServing: clienteComErroLiteral,
      SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
      relatorSentry: relatorFake,
    }
  );
  assertEquals(res502Literal.status, 502);
  assertStringIncludes(await res502Literal.text(), "erro_rede_literal");
});

Deno.test("ClienteServingCdnHttp padrao e criarOpcoesSentry: instancia cliente HTTP por padrao quando env.clienteServing omitido e higieniza cabecalhos sensiveis", async () => {
  const banco = criarBancoComVia();
  const sinaisRecebidos: unknown[] = [];
  const fetchDeterministico: typeof fetch = (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    sinaisRecebidos.push(init?.signal);
    const url = String(input);
    if (url.endsWith("/indice.binarypb")) {
      return Promise.resolve(new Response(null, { status: 404 }));
    }
    return Promise.resolve(
      new Response(new Uint8Array([9]), {
        status: 200,
        headers: { "Content-Type": "image/webp" },
      })
    );
  };

  const resIndiceDefault = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis"),
    { DB: banco, fetchFn: fetchDeterministico }
  );
  assertEquals(resIndiceDefault.status, 200);

  const resDefault = await processarRequisicao(
    new Request("https://aresta.cc/og/br_mg_serra_do_cipo.webp"),
    { fetchFn: fetchDeterministico }
  );
  assertEquals(resDefault.status, 200);
  assertEquals(sinaisRecebidos.length >= 2, true);
  assertEquals(sinaisRecebidos.every((s) => s instanceof AbortSignal), true);

  const opcoesSentry = criarOpcoesSentry({
    SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
  });
  const eventoComHeaders = opcoesSentry.beforeSend({
    request: {
      headers: {
        authorization: "Bearer segredo",
        cookie: "sessao=123",
        "x-api-key": "chave",
        "user-agent": "WhatsApp/2.24",
      },
    },
  } as never);
  assertEquals(eventoComHeaders?.request?.headers, {
    "user-agent": "WhatsApp/2.24",
  });
  const eventoSemHeaders = opcoesSentry.beforeSend({ type: undefined } as never);
  assertEquals(eventoSemHeaders, { type: undefined });
});

Deno.test("worker app-links e vitrine: retornam 404 para rotas invalidas ou UIDs ausentes e 500 com Sentry quando DB ausente ou falha", async () => {
  const banco = criarBancoComVia();
  const clienteServing = new ClienteServingCdnFake();

  for (const url404 of [
    "https://aresta.cc/INEXISTENTE123",
    "https://aresta.cc/caminho/invalido/demais",
    "https://arestaclimb.com/croquis/INEXISTENTE123/qualquer",
    "https://arestaclimb.com/croquis/invalido",
  ]) {
    const res404 = await processarRequisicao(new Request(url404), {
      DB: banco,
      clienteServing,
    });
    assertEquals(res404.status, 404);
    assertStringIncludes(await res404.text(), "Link não encontrado");
  }

  const relatorFake = new RelatorSentryFake();
  for (const url500 of [
    "https://aresta.cc/ESCALA12345678",
    "https://arestaclimb.com/croquis",
    "https://arestaclimb.com/croquis/busca.json",
    "https://arestaclimb.com/croquis/sitemap.xml",
    "https://arestaclimb.com/croquis/ESCALA12345678/slug",
  ]) {
    const resSemDb = await processarRequisicao(new Request(url500), {
      clienteServing,
      SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
      relatorSentry: relatorFake,
    });
    assertEquals(resSemDb.status, 500);
    assertEquals(resSemDb.headers.get("Cache-Control"), "no-store");
  }

  const bancoComFalha = criarBancoComVia();
  bancoComFalha.configurarFalha("D1 fora do ar");
  for (const urlErro of [
    "https://aresta.cc/ESCALA12345678",
    "https://arestaclimb.com/croquis",
    "https://arestaclimb.com/croquis/busca.json",
    "https://arestaclimb.com/croquis/sitemap.xml",
    "https://arestaclimb.com/croquis/ESCALA12345678/slug",
  ]) {
    const resErro = await processarRequisicao(new Request(urlErro), {
      DB: bancoComFalha,
      clienteServing,
      SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
      relatorSentry: relatorFake,
    });
    assertEquals(resErro.status, 500);
    assertStringIncludes(await resErro.text(), "D1 fora do ar");
  }

  const bancoComExcecaoLiteral = {
    prepare() {
      return {
        bind() {
          return this;
        },
        all() {
          return Promise.reject("erro_literal_string");
        },
      };
    },
  };
  const resErroLiteral = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis"),
    {
      DB: bancoComExcecaoLiteral,
      clienteServing,
      SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
      relatorSentry: relatorFake,
    }
  );
  assertEquals(resErroLiteral.status, 500);
  assertStringIncludes(await resErroLiteral.text(), "erro_literal_string");
});

Deno.test("worker vitrine: enriquece SSR via ClienteServingCdn, versiona og:image com ?v=<hash>, inclui Cache-Tag e filtra placeholders com lastmod no sitemap.xml", async () => {
  const banco = criarBancoComVia();
  banco.inserirCroqui({
    croqui_uid: "CROQUISEMIDSLG",
    id_slug: "",
    nome: "Pico Rascunho",
    cidade: "Ouro Preto",
    estado: "MG",
    latitude_e7: null,
    longitude_e7: null,
    url_google_maps: null,
  });
  banco.inserirEntidade({
    uid: "CROQUISEMIDSLG",
    tipo: "croqui",
    croqui_uid: "CROQUISEMIDSLG",
    nome: "Pico Rascunho",
    escalada_grau: null,
    escalada_tipo: null,
    setor_uid: null,
    grupo_uid: null,
  });
  banco.inserirEntidade({
    uid: "ESCPLACEHLDR12",
    tipo: "escalada",
    croqui_uid: "CROQUI12345678",
    nome: "Sem nome",
    escalada_grau: null,
    escalada_tipo: "esportiva",
    setor_uid: "SETOR123456789",
    grupo_uid: null,
  });

  const clienteServing = new ClienteServingCdnFake();
  clienteServing.definirIndiceBytes(
    construirBytesIndiceTeste([
      {
        id: "br_mg_serra_do_cipo",
        croquiUid: "CROQUI12345678",
        caminhoRelativo: "br_mg_serra_do_cipo/compilado.binarypb",
        checksumSha256Croqui:
          "168aa88571a5c011ea4ebb99a417e7736a311e8d4fa9677cf7d02fed12abe210",
        checksumSha256Thumbnail:
          "470aeac79c6fb93c1f0521b4bb5893477c221bf3a09f9b1a0131abf9f324e461",
        segundosUnix: 1764288000, // 2025-11-28
      },
    ])
  );
  clienteServing.inserirPacoteCroqui(
    "br_mg_serra_do_cipo",
    construirBytesCroquiTeste({
      idSlug: "br_mg_serra_do_cipo",
      croquiUid: "CROQUI12345678",
      nomeCroqui: "Serra do Cipó",
      descricaoCroqui: "Calcário clássico de Minas Gerais.",
      arquivosExternos: [
        {
          caminho: "imagens/vale_da_lua_1.webp",
          checksumSha256: "sha256_vale_1",
        },
        {
          caminho: "imagens/vale_da_lua_2.webp",
          checksumSha256: "sha256_vale_2",
        },
      ],
      setor: {
        uid: "SETOR123456789",
        nome: "Setor Vale da Lua",
        descricao: "Parede sombreada à tarde.",
        mapas: [
          {
            caminhoImagem: "imagens/vale_da_lua_1.webp",
            largura: 1600,
            altura: 1200,
            destaquesVias: [
              {
                alvoUid: "ESCALA12345678",
                pontoUid: "POI_RAPA_1",
                cx: 650,
                cy: 520,
                raio: 36,
              },
            ],
          },
          {
            caminhoImagem: "imagens/vale_da_lua_2.webp",
            largura: 1600,
            altura: 1200,
          },
        ],
        vias: [
          {
            uid: "ESCALA12345678",
            nome: "Rapa Nui",
            grauEnum: GrauVia_GrauVia.BR_7B,
            paredeEnum: TipoParede_TipoParede.NEGATIVO,
            extensao: 25,
            protecoesIntermediarias: 10,
            protecoesParada: 2,
            conquistadores: ["Fulano Silva"],
            dataAbertura: "2004",
            descricao: "Crux atlético em agarras grandes.",
            destaque: true,
            betasFontes: [1],
          },
          {
            uid: "ESC_VIZINHA123",
            nome: " Lua Cheia ",
            grauEnum: GrauVia_GrauVia.BR_7A,
          },
        ],
      },
    })
  );

  const resIndice = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis"),
    { DB: banco, clienteServing }
  );
  assertEquals(resIndice.headers.get("Cache-Tag"), "vitrine-indice");
  assertStringIncludes(
    await resIndice.text(),
    "https://aresta.cc/og/br_mg_serra_do_cipo.webp?v=470aeac79c6f"
  );

  const resBusca = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis/busca.json"),
    { DB: banco, clienteServing }
  );
  assertEquals(resBusca.headers.get("Cache-Tag"), "vitrine-indice");

  const resSitemap = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis/sitemap.xml"),
    { DB: banco, clienteServing }
  );
  assertEquals(resSitemap.headers.get("Cache-Tag"), "vitrine-indice");
  const xml = await resSitemap.text();
  assertStringIncludes(xml, "<lastmod>2025-11-28</lastmod>");
  assertEquals(xml.includes("ESCPLACEHLDR12"), false);

  const resVia = await processarRequisicao(
    new Request(
      "https://arestaclimb.com/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui"
    ),
    { DB: banco, clienteServing }
  );
  assertEquals(resVia.status, 200);
  assertEquals(resVia.headers.get("Cache-Tag"), "croqui-br_mg_serra_do_cipo");
  const htmlVia = await resVia.text();
  assertStringIncludes(
    htmlVia,
    '<meta property="og:image" content="https://aresta.cc/og/br_mg_serra_do_cipo.webp?v=470aeac79c6f">'
  );
  assertStringIncludes(htmlVia, "Crux atlético em agarras grandes.");
  assertStringIncludes(htmlVia, "6c+");
  assertStringIncludes(htmlVia, "5.11c");
  assertStringIncludes(htmlVia, "Fulano Silva");
  assertStringIncludes(htmlVia, "Lua Cheia");
  assertStringIncludes(
    htmlVia,
    "https://serving.arestaclimb.com/v4/br_mg_serra_do_cipo/imagens/vale_da_lua_1.webp?v=sha256_vale_1"
  );
  assertStringIncludes(htmlVia, 'id="mascaraSpotlightMapa"');
  assertStringIncludes(
    htmlVia,
    "Prévia estática · Abra com zoom + mais 1 mapa deste setor, 1 vídeo de beta e modo offline no App →"
  );

  const resSetor = await processarRequisicao(
    new Request(
      "https://arestaclimb.com/croquis/SETOR123456789/mg-serra-do-cipo-setor-vale-da-lua"
    ),
    { DB: banco, clienteServing }
  );
  assertEquals(resSetor.status, 200);
  const htmlSetor = await resSetor.text();
  assertStringIncludes(
    htmlSetor,
    "🗺 Abrir os 2 mapas interativos deste setor no App"
  );
  assertStringIncludes(
    htmlSetor,
    "https://serving.arestaclimb.com/v4/br_mg_serra_do_cipo/imagens/vale_da_lua_1.webp?v=sha256_vale_1"
  );

  const resSemSlugId = await processarRequisicao(
    new Request(
      "https://arestaclimb.com/croquis/CROQUISEMIDSLG/mg-ouro-preto-pico-rascunho"
    ),
    { DB: banco, clienteServing }
  );
  assertEquals(resSemSlugId.status, 200);
  assertEquals(resSemSlugId.headers.get("Cache-Tag"), null);

  const resPlaceholder = await processarRequisicao(
    new Request(
      "https://arestaclimb.com/croquis/ESCPLACEHLDR12/mg-serra-do-cipo-sem-nome"
    ),
    { DB: banco, clienteServing }
  );
  assertEquals(resPlaceholder.status, 200);
  assertStringIncludes(
    await resPlaceholder.text(),
    '<meta name="robots" content="noindex, follow">'
  );
});

Deno.test("worker vitrine: POST /croquis/purgar-cache autentica Bearer token, valida payload e aciona ctx.cache.purge", async () => {
  const purgador = new PurgadorCacheFake();
  const relatorFake = new RelatorSentryFake();

  // Método GET em /croquis/purgar-cache retorna 405
  const resMetodoInvalido = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis/purgar-cache", {
      method: "GET",
    }),
    { VITRINE_CACHE_PURGE_TOKEN: "segredo-123" }
  );
  assertEquals(resMetodoInvalido.status, 405);
  assertEquals(resMetodoInvalido.headers.get("Allow"), "POST, OPTIONS");

  // Sem segredo configurado ou token incorreto -> 401
  const resSemSegredo = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis/purgar-cache", {
      method: "POST",
      headers: { Authorization: "Bearer segredo-123" },
      body: JSON.stringify({ tags: ["vitrine-indice"] }),
    }),
    {}
  );
  assertEquals(resSemSegredo.status, 401);

  const resTokenErrado = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis/purgar-cache", {
      method: "POST",
      headers: { Authorization: "Bearer errado" },
      body: JSON.stringify({ tags: ["vitrine-indice"] }),
    }),
    { VITRINE_CACHE_PURGE_TOKEN: "segredo-123" }
  );
  assertEquals(resTokenErrado.status, 401);

  // JSON malformado ou tags vazias -> 400
  const resJsonRuim = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis/purgar-cache", {
      method: "POST",
      headers: { Authorization: "Bearer segredo-123" },
      body: "{nao-json",
    }),
    { VITRINE_CACHE_PURGE_TOKEN: "segredo-123" }
  );
  assertEquals(resJsonRuim.status, 400);

  const resTagsVazias = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis/purgar-cache", {
      method: "POST",
      headers: { Authorization: "Bearer segredo-123" },
      body: JSON.stringify({ tags: ["  "] }),
    }),
    { VITRINE_CACHE_PURGE_TOKEN: "segredo-123" }
  );
  assertEquals(resTagsVazias.status, 400);

  // Sem ctx.cache disponível -> 500 reportado ao Sentry
  const resSemCacheCtx = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis/purgar-cache", {
      method: "POST",
      headers: { Authorization: "Bearer segredo-123" },
      body: JSON.stringify({ tags: ["vitrine-indice"] }),
    }),
    {
      VITRINE_CACHE_PURGE_TOKEN: "segredo-123",
      SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
      relatorSentry: relatorFake,
    }
  );
  assertEquals(resSemCacheCtx.status, 500);
  assertEquals(relatorFake.eventos.length, 1);

  // Sucesso 200 OK com deduplicação de tags
  const resOk = await workerDefault.fetch(
    new Request("https://arestaclimb.com/croquis/purgar-cache", {
      method: "POST",
      headers: { Authorization: "Bearer segredo-123" },
      body: JSON.stringify({
        tags: ["vitrine-indice", "croqui-br_mg_cipo", "vitrine-indice"],
      }),
    }),
    { VITRINE_CACHE_PURGE_TOKEN: "segredo-123" },
    { waitUntil() {}, cache: purgador }
  );
  assertEquals(resOk.status, 200);
  assertEquals(resOk.headers.get("Cache-Control"), "no-store");
  assertEquals(await resOk.json(), {
    purgado: true,
    tags: ["vitrine-indice", "croqui-br_mg_cipo"],
  });
  assertEquals(purgador.chamadasPurga, [
    ["vitrine-indice", "croqui-br_mg_cipo"],
  ]);

  // Falha em ctx.cache.purge -> 500 reportado ao Sentry
  purgador.configurarFalha("Falha na purga");
  const resFalhaPurga = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis/purgar-cache", {
      method: "POST",
      headers: { Authorization: "Bearer segredo-123" },
      body: JSON.stringify({ tags: ["vitrine-indice"] }),
    }),
    {
      VITRINE_CACHE_PURGE_TOKEN: "segredo-123",
      SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
      relatorSentry: relatorFake,
    },
    { waitUntil() {}, cache: purgador }
  );
  assertEquals(resFalhaPurga.status, 500);
});

Deno.test("worker app-links: roteia PUT e DELETE de /api/v1/perfil/midia* apenas em perfil.arestaclimb.com para PERFIL_BUCKET e recusa hosts irmãos", async () => {
  const bucket = new BucketR2MidiaFake();
  const verificador = new VerificadorPerfilSupabaseFake();
  verificador.registrarSessao("jwt-perfil-1", "hv7YWgTBQGyWOX");
  const webp = new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00,
    0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
  ]);

  // Hosts fora de perfil.arestaclimb.com não podem alcançar PERFIL_BUCKET
  for (const hostNaoAutorizado of [
    "serving.arestaclimb.com",
    "aresta.cc",
    "www.arestaclimb.com",
  ]) {
    const resPutRecusado = await processarRequisicao(
      new Request(`https://${hostNaoAutorizado}/api/v1/perfil/midia/avatar.webp`, {
        method: "PUT",
        headers: { Authorization: "Bearer jwt-perfil-1" },
        body: webp,
      }),
      { PERFIL_BUCKET: bucket, verificadorPerfil: verificador },
    );
    assertEquals(resPutRecusado.status, 405);

    const resDelRecusado = await processarRequisicao(
      new Request(`https://${hostNaoAutorizado}/api/v1/perfil/midia`, {
        method: "DELETE",
        headers: { Authorization: "Bearer jwt-perfil-1" },
      }),
      { PERFIL_BUCKET: bucket, verificadorPerfil: verificador },
    );
    assertEquals(resDelRecusado.status, 405);
  }
  assertEquals(bucket.obterRegistro("hv7YWgTBQGyWOX/avatar.webp"), undefined);

  const resPut = await processarRequisicao(
    new Request("https://perfil.arestaclimb.com/api/v1/perfil/midia/avatar.webp", {
      method: "PUT",
      headers: { Authorization: "Bearer jwt-perfil-1" },
      body: webp,
    }),
    { PERFIL_BUCKET: bucket, verificadorPerfil: verificador },
  );
  assertEquals(resPut.status, 200);
  assertEquals(
    bucket.obterRegistro("hv7YWgTBQGyWOX/avatar.webp")?.httpMetadata?.contentType,
    "image/webp",
  );

  const resDel = await processarRequisicao(
    new Request("https://perfil.arestaclimb.com/api/v1/perfil/midia", {
      method: "DELETE",
      headers: { Authorization: "Bearer jwt-perfil-1" },
    }),
    { PERFIL_BUCKET: bucket, verificadorPerfil: verificador },
  );
  assertEquals(resDel.status, 200);
  assertEquals((await resDel.json()).arquivos_removidos, 1);
});

Deno.test("worker vitrine 9 idiomas: serve /<lang>/croquis*, normaliza slug/barra preservando /<lang>/, roteia sub-sitemaps e preserva aresta:// sem prefixo", async () => {
  const banco = criarBancoComVia();
  const clienteServing = new ClienteServingCdnFake();

  // Normalização de barra final em idioma localizado
  const resBarraEn = await processarRequisicao(
    new Request("https://arestaclimb.com/en/croquis/?uf=MG"),
    { DB: banco, clienteServing }
  );
  assertEquals(resBarraEn.status, 301);
  assertEquals(
    resBarraEn.headers.get("Location"),
    "https://arestaclimb.com/en/croquis?uf=MG"
  );

  // Normalização de slug preservando /de/
  const resSlugDe = await processarRequisicao(
    new Request(
      "https://arestaclimb.com/de/croquis/ESCALA12345678/slug-antigo?utm_source=google"
    ),
    { DB: banco, clienteServing }
  );
  assertEquals(resSlugDe.status, 301);
  assertEquals(
    resSlugDe.headers.get("Location"),
    "https://arestaclimb.com/de/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui?utm_source=google"
  );

  // Página índice em árabe (RTL + @font-face same-origin + sem Vary)
  const resIndiceAr = await processarRequisicao(
    new Request("https://arestaclimb.com/ar/croquis"),
    { DB: banco, clienteServing }
  );
  assertEquals(resIndiceAr.status, 200);
  assertEquals(resIndiceAr.headers.get("Cache-Tag"), "vitrine-indice");
  assertEquals(resIndiceAr.headers.get("Vary"), null);
  const htmlIndiceAr = await resIndiceAr.text();
  assertStringIncludes(htmlIndiceAr, '<html lang="ar" dir="rtl" data-theme="dark">');
  assertStringIncludes(htmlIndiceAr, "/fonts/NotoSansArabic-Regular.ttf");
  assertStringIncludes(
    htmlIndiceAr,
    '<link rel="alternate" hreflang="x-default" href="https://arestaclimb.com/croquis">'
  );

  // Página de entidade em japonês preservando deep-link mobile sem prefixo
  const resViaJa = await processarRequisicao(
    new Request(
      "https://arestaclimb.com/ja/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui"
    ),
    { DB: banco, clienteServing }
  );
  assertEquals(resViaJa.status, 200);
  const htmlViaJa = await resViaJa.text();
  assertStringIncludes(htmlViaJa, '<html lang="ja" dir="ltr" data-theme="dark">');
  assertStringIncludes(
    htmlViaJa,
    'aresta://arestaclimb.com/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui'
  );
  assertStringIncludes(
    htmlViaJa,
    'app-argument=https://arestaclimb.com/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui'
  );

  // /<lang>/croquis/sitemap.xml -> 301 para /croquis/sitemap-<lang>.xml
  const resSitemapJaRedirect = await processarRequisicao(
    new Request("https://arestaclimb.com/ja/croquis/sitemap.xml"),
    { DB: banco, clienteServing }
  );
  assertEquals(resSitemapJaRedirect.status, 301);
  assertEquals(
    resSitemapJaRedirect.headers.get("Location"),
    "https://arestaclimb.com/croquis/sitemap-ja.xml"
  );

  // Sub-sitemap válido e página inexistente (404)
  const resSubJa = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis/sitemap-ja.xml"),
    { DB: banco, clienteServing }
  );
  assertEquals(resSubJa.status, 200);
  assertEquals(resSubJa.headers.get("Cache-Tag"), "vitrine-indice");
  const xmlJa = await resSubJa.text();
  assertStringIncludes(
    xmlJa,
    "<loc>https://arestaclimb.com/ja/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui</loc>"
  );
  assertStringIncludes(
    xmlJa,
    '<xhtml:link rel="alternate" hreflang="x-default" href="https://arestaclimb.com/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui"/>'
  );

  const resSubPaginaInvalida = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis/sitemap-pt-p2.xml"),
    { DB: banco, clienteServing }
  );
  assertEquals(resSubPaginaInvalida.status, 404);

  // Falha de DB no subsitemap -> 500 com Sentry
  const relatorFake = new RelatorSentryFake();
  const resSubSemDb = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis/sitemap-en.xml"),
    {
      clienteServing,
      SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
      relatorSentry: relatorFake,
    }
  );
  assertEquals(resSubSemDb.status, 500);

  const bancoFalha = criarBancoComVia();
  bancoFalha.configurarFalha("D1 indisponivel no subsitemap");
  const resSubErroDb = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis/sitemap-en.xml"),
    {
      DB: bancoFalha,
      clienteServing,
      SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
      relatorSentry: relatorFake,
    }
  );
  assertEquals(resSubErroDb.status, 500);

  // 404 em árabe no host aresta.cc omite @font-face cross-origin e varia corretamente
  const res404ArArestaCc = await processarRequisicao(
    new Request("https://aresta.cc/INEXISTENTE123?lang=ar"),
    { DB: banco, clienteServing }
  );
  assertEquals(res404ArArestaCc.status, 404);
  assertEquals(res404ArArestaCc.headers.get("Vary"), null);
  const html404Ar = await res404ArArestaCc.text();
  assertStringIncludes(html404Ar, '<html lang="ar" dir="rtl" data-theme="dark">');
  assertEquals(html404Ar.includes("@font-face"), false);

  const res404Negociado = await processarRequisicao(
    new Request("https://aresta.cc/caminho/invalido/demais", {
      headers: { "Accept-Language": "ja,en;q=0.5" },
    }),
    { DB: banco, clienteServing }
  );
  assertEquals(res404Negociado.status, 404);
  assertEquals(res404Negociado.headers.get("Vary"), "Accept-Language");
  assertEquals(
    res404Negociado.headers.get("Cache-Control"),
    CABECALHO_CACHE_NEGOCIADO_PRIVADO
  );
});

Deno.test("worker vitrine 9 idiomas: aplica PacoteTraducaoCroqui, trata traducao ausente sem Sentry e responde no-store + Sentry em manifesto inconsistente ou falha CDN", async () => {
  const banco = criarBancoComVia();
  const clienteServing = new ClienteServingCdnFake();
  const relatorFake = new RelatorSentryFake();

  clienteServing.inserirPacoteCroqui(
    "br_mg_serra_do_cipo",
    construirBytesCroquiTeste({
      idSlug: "br_mg_serra_do_cipo",
      croquiUid: "CROQUI12345678",
      nomeCroqui: "Serra do Cipó",
      idiomaOriginal: "pt-BR",
      resumo: "Calcário clássico de Minas Gerais.",
      idiomasTraducaoDisponiveis: ["en", "fr"],
      arquivosExternos: [
        { caminho: "traducoes/en.binarypb", checksumSha256: "sha256_en_ok" },
        // Nota: "fr" está listado em idiomas_traducao_disponiveis, mas falta em arquivos_externos -> inconsistência!
      ],
      setor: {
        uid: "SETOR123456789",
        nome: "Setor Vale da Lua",
        vias: [
          {
            uid: "ESCALA12345678",
            nome: "Rapa Nui",
            grauEnum: GrauVia_GrauVia.BR_7B,
            descricao: "Crux atlético em agarras grandes.",
          },
        ],
      },
    })
  );

  clienteServing.inserirPacoteTraducao(
    "br_mg_serra_do_cipo",
    "en",
    codificarPacoteTraducaoCroqui({
      croqui_uid: "CROQUI12345678",
      idioma: "en",
      idioma_original: "pt-BR",
      precomputados: {
        origem_geral: OrigemTraducaoPacote_Enum.TOTALMENTE_IA,
        contem_traducao_desatualizada: true,
        total_campos_traduzidos: 1,
        total_campos_desatualizados: 1,
      },
      entidades: {
        ESCALA12345678: {
          campos: { descricao: "Athletic crux on big holds." },
        },
      },
    })
  );

  // 1. Tradução disponível em inglês (desatualizada) -> sobrepõe texto, exibe selo desatualizada e cacheia 7 dias
  const resEn = await processarRequisicao(
    new Request(
      "https://arestaclimb.com/en/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui"
    ),
    {
      DB: banco,
      clienteServing,
      SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
      relatorSentry: relatorFake,
    }
  );
  assertEquals(resEn.status, 200);
  assertEquals(resEn.headers.get("Cache-Control"), CABECALHO_CACHE_PAGINA_LINK);
  assertEquals(resEn.headers.get("Cache-Tag"), "croqui-br_mg_serra_do_cipo");
  const htmlEn = await resEn.text();
  assertStringIncludes(htmlEn, "Athletic crux on big holds.");
  assertStringIncludes(htmlEn, "outdated");
  assertEquals(relatorFake.eventos.length, 0);

  // 1b. Tradução em inglês atualizada de IA -> exibe selo de IA
  clienteServing.inserirPacoteTraducao(
    "br_mg_serra_do_cipo",
    "en",
    codificarPacoteTraducaoCroqui({
      croqui_uid: "CROQUI12345678",
      idioma: "en",
      idioma_original: "pt-BR",
      precomputados: {
        origem_geral: OrigemTraducaoPacote_Enum.TOTALMENTE_IA,
        contem_traducao_desatualizada: false,
        total_campos_traduzidos: 1,
        total_campos_desatualizados: 0,
      },
      entidades: {
        ESCALA12345678: {
          campos: { descricao: "Athletic crux on big holds." },
        },
      },
    })
  );
  const resEnIa = await processarRequisicao(
    new Request(
      "https://arestaclimb.com/en/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui"
    ),
    {
      DB: banco,
      clienteServing,
      SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
      relatorSentry: relatorFake,
    }
  );
  assertEquals(resEnIa.status, 200);
  assertStringIncludes(await resEnIa.text(), "AI-assisted translation");

  // 2. Tradução ausente (ja não está em idiomas_traducao_disponiveis) -> 0 chamadas CDN, 0 Sentry, cache 7d + isolamento lang="pt-BR"
  const chamadasAntesJa = clienteServing.requisicoesTraducao.length;
  const resJa = await processarRequisicao(
    new Request(
      "https://arestaclimb.com/ja/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui"
    ),
    {
      DB: banco,
      clienteServing,
      SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
      relatorSentry: relatorFake,
    }
  );
  assertEquals(resJa.status, 200);
  assertEquals(resJa.headers.get("Cache-Control"), CABECALHO_CACHE_PAGINA_LINK);
  assertEquals(clienteServing.requisicoesTraducao.length, chamadasAntesJa);
  assertEquals(relatorFake.eventos.length, 0);
  const htmlJa = await resJa.text();
  assertStringIncludes(htmlJa, 'lang="pt-BR" dir="ltr"');
  assertStringIncludes(htmlJa, "Crux atlético em agarras grandes.");

  // 3. Manifesto inconsistente (fr sem entrada em arquivos_externos) -> Sentry com contexto + Cache-Control: no-store
  const resFrInconsistente = await processarRequisicao(
    new Request(
      "https://arestaclimb.com/fr/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui"
    ),
    {
      DB: banco,
      clienteServing,
      SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
      relatorSentry: relatorFake,
    }
  );
  assertEquals(resFrInconsistente.status, 200);
  assertEquals(resFrInconsistente.headers.get("Cache-Control"), "no-store");
  assertEquals(resFrInconsistente.headers.get("Cache-Tag"), null);
  assertEquals(relatorFake.eventos.length, 1);
  assertEquals(relatorFake.eventos[0].extras?.croqui_uid, "CROQUI12345678");
  assertEquals(relatorFake.eventos[0].extras?.locale, "fr");

  // 4. Falha HTTP na CDN ao baixar tradução -> Sentry + Cache-Control: no-store + fallback seguro
  clienteServing.configurarFalhaTraducao("CDN 503 temporario");
  const resEnFalhaCdn = await processarRequisicao(
    new Request(
      "https://arestaclimb.com/en/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui"
    ),
    {
      DB: banco,
      clienteServing,
      SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
      relatorSentry: relatorFake,
    }
  );
  assertEquals(resEnFalhaCdn.status, 200);
  assertEquals(resEnFalhaCdn.headers.get("Cache-Control"), "no-store");
  assertEquals(relatorFake.eventos.length, 2);
  assertEquals(relatorFake.eventos[1].extras?.id_slug, "br_mg_serra_do_cipo");
  assertStringIncludes(
    await resEnFalhaCdn.text(),
    "Crux atlético em agarras grandes."
  );
});
