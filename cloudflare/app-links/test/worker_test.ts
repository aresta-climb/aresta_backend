// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.192.0/testing/asserts.ts";
import workerDefault, {
  CABECALHO_CACHE_PAGINA_LINK,
  CABECALHO_CACHE_REDIRECIONAMENTO_HOST_PRIVADO,
  CABECALHO_CACHE_REDIRECIONAMENTO_LONGO,
  CABECALHO_CACHE_THUMBNAIL_OG,
  CABECALHO_CACHE_WELL_KNOWN,
  ClienteThumbnailHttp,
  criarOpcoesSentry,
  processarRequisicao,
} from "../src/index.ts";
import { BancoD1Fake } from "./banco_d1_fake.ts";
import {
  BucketR2Fake,
  construirBytesCroquiTeste,
  construirBytesIndiceTeste,
} from "./bucket_r2_fake.ts";
import { ClienteThumbnailFake } from "./cliente_thumbnail_fake.ts";
import { PurgadorCacheFake } from "./purgador_cache_fake.ts";
import { RelatorSentryFake } from "../../../supabase/functions/compartilhado/relator_sentry_fake.ts";
import {
  GrauVia_GrauVia,
  TipoParede_TipoParede,
} from "../../../aresta_api/proto/generated/ts/croqui.ts";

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

Deno.test("worker app-links: GET /health retorna 200, aresta.cc e www.aresta.cc redirecionam 301 em 1 pulo e /croquis fora do host canonico usa cache private", async () => {
  const resHealth = await workerDefault.fetch(
    new Request("https://aresta.cc/health"),
    {}
  );
  assertEquals(resHealth.status, 200);
  assertEquals(resHealth.headers.get("Cache-Control"), "no-store");
  assertStringIncludes(await resHealth.text(), "operacional");

  const resRaiz = await processarRequisicao(new Request("https://aresta.cc/"));
  assertEquals(resRaiz.status, 301);
  assertEquals(
    resRaiz.headers.get("Location"),
    "https://arestaclimb.com/croquis"
  );
  assertEquals(
    resRaiz.headers.get("Cache-Control"),
    "public, max-age=86400, s-maxage=31536000"
  );

  const resRaizWww = await processarRequisicao(
    new Request("https://www.aresta.cc/?utm_source=bio")
  );
  assertEquals(resRaizWww.status, 301);
  assertEquals(
    resRaizWww.headers.get("Location"),
    "https://arestaclimb.com/croquis?utm_source=bio"
  );
  assertEquals(
    resRaizWww.headers.get("Cache-Control"),
    "public, max-age=86400, s-maxage=31536000"
  );

  const banco = criarBancoComVia();
  const resWwwCurto = await processarRequisicao(
    new Request("https://www.aresta.cc/s/ESCALA12345678?campanha=verao"),
    { DB: banco }
  );
  assertEquals(resWwwCurto.status, 301);
  assertEquals(
    resWwwCurto.headers.get("Location"),
    "https://arestaclimb.com/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui?campanha=verao&utm_source=compartilhamento&utm_medium=social"
  );
  assertEquals(
    resWwwCurto.headers.get("Cache-Control"),
    CABECALHO_CACHE_REDIRECIONAMENTO_LONGO
  );

  const urlsNaoCanonicasMesmoCaminho = [
    [
      "https://www.arestaclimb.com/croquis?uf=MG",
      "https://arestaclimb.com/croquis?uf=MG",
    ],
    [
      "https://aresta.cc/croquis",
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
    ["https://aresta.cc/", resRaiz],
    ["https://www.aresta.cc/?utm_source=bio", resRaizWww],
    ["https://www.aresta.cc/s/ESCALA12345678?campanha=verao", resWwwCurto],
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
  const resAndroid = await processarRequisicao(
    new Request("https://aresta.cc/.well-known/assetlinks.json")
  );
  assertEquals(resAndroid.status, 200);
  assertEquals(resAndroid.headers.get("Cache-Control"), CABECALHO_CACHE_WELL_KNOWN);
  const jsonAndroid = await resAndroid.json();
  assertEquals(jsonAndroid[0].target.package_name, "app.escalada.croquis");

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
  assertStringIncludes(await resRobots.text(), "User-agent: *");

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

Deno.test("worker app-links: aresta.cc/<prefixo>/<uid> redireciona com 301 (cache 30d) para arestaclimb.com/croquis/<uid>/<slug> preservando CGI args, mapa e UTMs", async () => {
  const banco = criarBancoComVia();
  const req = new Request(
    "https://aresta.cc/sm/ESCALA12345678?campanha=inverno"
  );
  const res = await workerDefault.fetch(req, { DB: banco });

  assertEquals(res.status, 301);
  assertEquals(
    res.headers.get("Cache-Control"),
    CABECALHO_CACHE_REDIRECIONAMENTO_LONGO
  );
  assertEquals(
    res.headers.get("Location"),
    "https://arestaclimb.com/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui?campanha=inverno&mapa=1&utm_source=compartilhamento&utm_medium=social"
  );
  assertEquals(banco.totalConsultasExecutadas, 1);
});

Deno.test("worker vitrine: serve /croquis (diretorio + mapao), normaliza /croquis/ com 301, serve /croquis/busca.json e /croquis/sitemap.xml com cache de 7 dias", async () => {
  const banco = criarBancoComVia();

  const resBarra = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis/?utm_source=menu"),
    { DB: banco }
  );
  assertEquals(resBarra.status, 301);
  assertEquals(
    resBarra.headers.get("Location"),
    "https://arestaclimb.com/croquis?utm_source=menu"
  );

  const resIndice = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis"),
    { DB: banco }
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
    { DB: banco }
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
    { DB: banco }
  );
  assertEquals(resSitemap.status, 200);
  assertEquals(
    resSitemap.headers.get("Content-Type"),
    "application/xml; charset=utf-8"
  );
  assertStringIncludes(
    await resSitemap.text(),
    "<loc>https://arestaclimb.com/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui</loc>"
  );
});

Deno.test("worker vitrine: redireciona 301 quando falta slug ou slug antigo diverge e renderiza HTML SSR 200 quando slug bate com o canonico", async () => {
  const banco = criarBancoComVia();

  const resSemSlug = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis/SETOR123456789?mapa=1"),
    { DB: banco }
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
    { DB: banco }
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
    { DB: banco }
  );
  assertEquals(resOk.status, 200);
  assertEquals(resOk.headers.get("Cache-Control"), CABECALHO_CACHE_PAGINA_LINK);
  const html = await resOk.text();
  assertStringIncludes(html, "Setor Vale da Lua");
  assertStringIncludes(html, "Rapa Nui");
  assertStringIncludes(html, "https://maps.app.goo.gl/SerraDoCipo");
});

Deno.test("worker app-links: GET e HEAD /og/<id_slug>.webp servem miniatura com cache de 7 dias, 404 quando ausente e 502 com Sentry em falha", async () => {
  const clienteThumb = new ClienteThumbnailFake();
  const bytesWebp = new Uint8Array([82, 73, 70, 0, 87, 69, 66, 80]);
  clienteThumb.inserirThumbnail("br_mg_serra_do_cipo", bytesWebp);

  const resGet = await processarRequisicao(
    new Request("https://aresta.cc/og/br_mg_serra_do_cipo.webp"),
    { clienteThumbnail: clienteThumb }
  );
  assertEquals(resGet.status, 200);
  assertEquals(resGet.headers.get("Cache-Control"), CABECALHO_CACHE_THUMBNAIL_OG);
  assertEquals(new Uint8Array(await resGet.arrayBuffer()), bytesWebp);

  const resHead = await processarRequisicao(
    new Request("https://aresta.cc/og/br_mg_serra_do_cipo.webp", {
      method: "HEAD",
    }),
    { clienteThumbnail: clienteThumb }
  );
  assertEquals(resHead.status, 200);
  assertEquals(await resHead.text(), "");

  const res404 = await processarRequisicao(
    new Request("https://aresta.cc/og/croqui_inexistente.webp"),
    { clienteThumbnail: clienteThumb }
  );
  assertEquals(res404.status, 404);

  const relatorFake = new RelatorSentryFake();
  clienteThumb.configurarFalha("Falha na CDN de thumbnails");
  const res502 = await processarRequisicao(
    new Request("https://aresta.cc/og/br_mg_serra_do_cipo.webp"),
    {
      clienteThumbnail: clienteThumb,
      SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
      relatorSentry: relatorFake,
    }
  );
  assertEquals(res502.status, 502);
  assertEquals(relatorFake.eventos.length, 1);

  const clienteComErroLiteral: ClienteThumbnailFake = {
    obterThumbnail() {
      return Promise.reject("erro_rede_literal");
    },
  } as unknown as ClienteThumbnailFake;
  const res502Literal = await processarRequisicao(
    new Request("https://aresta.cc/og/br_mg_serra_do_cipo.webp"),
    {
      clienteThumbnail: clienteComErroLiteral,
      SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
      relatorSentry: relatorFake,
    }
  );
  assertEquals(res502Literal.status, 502);
  assertStringIncludes(await res502Literal.text(), "erro_rede_literal");
});

Deno.test("ClienteThumbnailHttp e criarOpcoesSentry: busca miniatura na CDN e higieniza cabecalhos sensiveis", async () => {
  let urlRequisitada = "";
  let metodoRequisitado = "";

  const fetchSimulado: typeof fetch = (
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    urlRequisitada = String(input);
    metodoRequisitado = init?.method || "GET";
    return Promise.resolve(
      new Response(
        metodoRequisitado === "HEAD" ? null : new Uint8Array([1, 2, 3]),
        { status: 200, headers: { "Content-Type": "image/webp" } }
      )
    );
  };

  const cliente = new ClienteThumbnailHttp(fetchSimulado);
  const resOk = await cliente.obterThumbnail("br_mg_serra_do_cipo", "GET");
  assertEquals(
    urlRequisitada,
    "https://serving.arestaclimb.com/v4/thumbnails/br_mg_serra_do_cipo.webp"
  );
  assertEquals(resOk.status, 200);

  const resHead = await cliente.obterThumbnail("br_mg_serra_do_cipo", "HEAD");
  assertEquals(resHead.corpo, null);

  const fetchSemContentType: typeof fetch = (): Promise<Response> =>
    Promise.resolve(new Response(new Uint8Array([9]), { status: 200 }));
  const clienteSemHeader = new ClienteThumbnailHttp(fetchSemContentType);
  const resPadrao = await clienteSemHeader.obterThumbnail("slug", "GET");
  assertEquals(resPadrao.contentType, "image/webp");

  const fetchOriginal = globalThis.fetch;
  globalThis.fetch = fetchSemContentType;
  try {
    const resDefault = await processarRequisicao(
      new Request("https://aresta.cc/og/br_mg_serra_do_cipo.webp")
    );
    assertEquals(resDefault.status, 200);
  } finally {
    globalThis.fetch = fetchOriginal;
  }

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

  for (const url404 of [
    "https://aresta.cc/INEXISTENTE123",
    "https://aresta.cc/caminho/invalido/demais",
    "https://arestaclimb.com/croquis/INEXISTENTE123/qualquer",
    "https://arestaclimb.com/croquis/invalido",
  ]) {
    const res404 = await processarRequisicao(new Request(url404), { DB: banco });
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
      SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
      relatorSentry: relatorFake,
    }
  );
  assertEquals(resErroLiteral.status, 500);
  assertStringIncludes(await resErroLiteral.text(), "erro_literal_string");
});

Deno.test("worker vitrine: enriquece SSR com .binarypb do R2, inclui Cache-Tag e filtra placeholders com lastmod no sitemap.xml", async () => {
  const banco = criarBancoComVia();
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

  const bucket = new BucketR2Fake();
  bucket.inserirObjeto(
    "v4/indice.binarypb",
    construirBytesIndiceTeste([
      {
        id: "br_mg_serra_do_cipo",
        croquiUid: "CROQUI12345678",
        segundosUnix: 1764288000, // 2025-11-28
      },
    ])
  );
  bucket.inserirObjeto(
    "v4/br_mg_serra_do_cipo/compilado.binarypb",
    construirBytesCroquiTeste({
      idSlug: "br_mg_serra_do_cipo",
      croquiUid: "CROQUI12345678",
      nomeCroqui: "Serra do Cipó",
      descricaoCroqui: "Calcário clássico de Minas Gerais.",
      setor: {
        uid: "SETOR123456789",
        nome: "Setor Vale da Lua",
        descricao: "Parede sombreada à tarde.",
        tempoAproximacao: "15 min",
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
    { DB: banco, SERVING_BUCKET: bucket }
  );
  assertEquals(resIndice.headers.get("Cache-Tag"), "vitrine-indice");

  const resBusca = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis/busca.json"),
    { DB: banco, SERVING_BUCKET: bucket }
  );
  assertEquals(resBusca.headers.get("Cache-Tag"), "vitrine-indice");

  const resSitemap = await processarRequisicao(
    new Request("https://arestaclimb.com/croquis/sitemap.xml"),
    { DB: banco, SERVING_BUCKET: bucket }
  );
  assertEquals(resSitemap.headers.get("Cache-Tag"), "vitrine-indice");
  const xml = await resSitemap.text();
  assertStringIncludes(xml, "<lastmod>2025-11-28</lastmod>");
  assertEquals(xml.includes("ESCPLACEHLDR12"), false);

  const resVia = await processarRequisicao(
    new Request(
      "https://arestaclimb.com/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui"
    ),
    { DB: banco, SERVING_BUCKET: bucket }
  );
  assertEquals(resVia.status, 200);
  assertEquals(resVia.headers.get("Cache-Tag"), "croqui-br_mg_serra_do_cipo");
  const htmlVia = await resVia.text();
  assertStringIncludes(htmlVia, "Crux atlético em agarras grandes.");
  assertStringIncludes(htmlVia, "6c+");
  assertStringIncludes(htmlVia, "5.11c");
  assertStringIncludes(htmlVia, "Fulano Silva");
  assertStringIncludes(htmlVia, "Lua Cheia");

  const resPlaceholder = await processarRequisicao(
    new Request(
      "https://arestaclimb.com/croquis/ESCPLACEHLDR12/mg-serra-do-cipo-sem-nome"
    ),
    { DB: banco, SERVING_BUCKET: bucket }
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
