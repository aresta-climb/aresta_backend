// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals } from "@std/assert";
import {
  analisarRotaLink,
  analisarRotaSubsitemapVitrine,
  analisarRotaVitrineEntidade,
  extrairSlugThumbnailOg,
} from "../src/analisador_rota_link.ts";

const UID_VALIDO = "AbCdEfGh123456";

Deno.test("analisador_rota_link: resolve rota direta /<uid> sem prefixo nem UTMs", () => {
  const resultado = analisarRotaLink(new URL(`https://aresta.cc/${UID_VALIDO}`));

  assertEquals(resultado, {
    uid: UID_VALIDO,
    prefixo: null,
    abrir_mapa: false,
    origem_link: null,
    utm_source: null,
    utm_medium: null,
  });
});

Deno.test("analisador_rota_link: resolve rota /m/<uid> ativando abertura no mapa sem origem de campanha", () => {
  const resultado = analisarRotaLink(new URL(`https://aresta.cc/m/${UID_VALIDO}`));

  assertEquals(resultado, {
    uid: UID_VALIDO,
    prefixo: "m",
    abrir_mapa: true,
    origem_link: null,
    utm_source: null,
    utm_medium: null,
  });
});

Deno.test("analisador_rota_link: resolve rota /s/<uid> como compartilhamento social sem abrir mapa", () => {
  const resultado = analisarRotaLink(new URL(`https://aresta.cc/s/${UID_VALIDO}`));

  assertEquals(resultado, {
    uid: UID_VALIDO,
    prefixo: "s",
    abrir_mapa: false,
    origem_link: "compartilhamento",
    utm_source: "compartilhamento",
    utm_medium: "social",
  });
});

Deno.test("analisador_rota_link: resolve rotas /sm/<uid> e /ms/<uid> como compartilhamento com abertura no mapa", () => {
  for (const prefixo of ["sm", "ms"]) {
    const resultado = analisarRotaLink(
      new URL(`https://aresta.cc/${prefixo}/${UID_VALIDO}`)
    );

    assertEquals(resultado, {
      uid: UID_VALIDO,
      prefixo,
      abrir_mapa: true,
      origem_link: "compartilhamento",
      utm_source: "compartilhamento",
      utm_medium: "social",
    });
  }
});

Deno.test("analisador_rota_link: resolve rota /q/<uid> como placa QR Code na rocha sem abrir mapa", () => {
  const resultado = analisarRotaLink(new URL(`https://aresta.cc/q/${UID_VALIDO}`));

  assertEquals(resultado, {
    uid: UID_VALIDO,
    prefixo: "q",
    abrir_mapa: false,
    origem_link: "qrcode",
    utm_source: "placa_rocha",
    utm_medium: "qrcode",
  });
});

Deno.test("analisador_rota_link: resolve rotas /qm/<uid> e /mq/<uid> como QR Code na rocha com abertura no mapa", () => {
  for (const prefixo of ["qm", "mq"]) {
    const resultado = analisarRotaLink(
      new URL(`https://aresta.cc/${prefixo}/${UID_VALIDO}`)
    );

    assertEquals(resultado, {
      uid: UID_VALIDO,
      prefixo,
      abrir_mapa: true,
      origem_link: "qrcode",
      utm_source: "placa_rocha",
      utm_medium: "qrcode",
    });
  }
});

Deno.test("analisador_rota_link: prioriza query params utm_source e utm_medium explicitos sobre o padrao do prefixo", () => {
  const resultado = analisarRotaLink(
    new URL(
      `https://aresta.cc/s/${UID_VALIDO}?utm_source=whatsapp&utm_medium=grupo_escalada`
    )
  );

  assertEquals(resultado, {
    uid: UID_VALIDO,
    prefixo: "s",
    abrir_mapa: false,
    origem_link: "compartilhamento",
    utm_source: "whatsapp",
    utm_medium: "grupo_escalada",
  });
});

Deno.test("analisador_rota_link: ignora barras finais na rota ao extrair segmentos", () => {
  const resultado = analisarRotaLink(
    new URL(`https://aresta.cc/s/${UID_VALIDO}/`)
  );

  assertEquals(resultado?.uid, UID_VALIDO);
  assertEquals(resultado?.prefixo, "s");
});

Deno.test("analisador_rota_link: resolve as 8 rotas legadas das placas físicas de Igarapé para seus UIDs com origem qrcode", () => {
  const placasEsperadas: Array<[string, string]> = [
    ["br_mg_igarape_pedra_grande/bloco_democracia", "sQ7YgEG6ONsPXt"],
    ["br_mg_igarape_pedra_grande/bloco_viva_o_climb", "xNOT4evG3tUx7A"],
    ["br_mg_igarape_pedra_grande/grupo_sherpa", "cqT5nqQ4pvPub7"],
    ["br_mg_igarape_pedra_grande/setor_estacionamento", "hv7YWgTBQGyWOX"],
    ["br_mg_igarape_pedra_grande/setor_familia_i", "ZTPu3KeCXIJisV"],
    ["br_mg_igarape_pedra_grande/setor_familia_ii", "4GJDAcwWEJb4Ca"],
    ["br_mg_igarape_pedra_grande/bloco_fugitivos_i", "7TPrkAyBIkfebu"],
    ["br_mg_igarape_pedra_grande/bloco_fugitivos_ii", "jPzv6byW0dO0Gj"],
  ];

  for (const [caminho, uidEsperado] of placasEsperadas) {
    const resultado = analisarRotaLink(
      new URL(`https://app.arestaclimb.com/${caminho}/`)
    );
    assertEquals(resultado, {
      uid: uidEsperado,
      prefixo: null,
      abrir_mapa: false,
      origem_link: "qrcode",
      utm_source: "placa_rocha",
      utm_medium: "qrcode",
    });
  }

  const comMaiusculas = analisarRotaLink(
    new URL("https://app.arestaclimb.com/BR_MG_IGARAPE_PEDRA_GRANDE/BLOCO_DEMOCRACIA")
  );
  assertEquals(comMaiusculas?.uid, "sQ7YgEG6ONsPXt");
  assertEquals(comMaiusculas?.origem_link, "qrcode");
});

Deno.test("analisador_rota_link: retorna null para UIDs fora do padrao de 14 caracteres alfanumericos ou prefixos invalidos", () => {
  const urlsInvalidas = [
    "https://aresta.cc/",
    "https://aresta.cc/curto123",
    "https://aresta.cc/longo1234567890123",
    "https://aresta.cc/AbCdEfGh12345!",
    `https://aresta.cc/x/${UID_VALIDO}`,
    `https://aresta.cc/s/${UID_VALIDO}/extra`,
  ];

  for (const urlTexto of urlsInvalidas) {
    assertEquals(analisarRotaLink(new URL(urlTexto)), null);
  }
});

Deno.test("analisador_rota_link: extrairSlugThumbnailOg extrai id_slug valido de /og/<slug>.webp e rejeita caminhos invalidos", () => {
  assertEquals(
    extrairSlugThumbnailOg("/og/br_mg_serra_do_cipo.webp"),
    "br_mg_serra_do_cipo"
  );
  assertEquals(
    extrairSlugThumbnailOg("/og/br_mg_igarape_pedra_grande_2026.webp"),
    "br_mg_igarape_pedra_grande_2026"
  );

  assertEquals(extrairSlugThumbnailOg("/og/"), null);
  assertEquals(extrairSlugThumbnailOg("/og/.webp"), null);
  assertEquals(extrairSlugThumbnailOg("/og/MAIUSCULA.webp"), null);
  assertEquals(extrairSlugThumbnailOg("/og/br-mg-hifen.webp"), null);
  assertEquals(extrairSlugThumbnailOg("/og/../segredo.webp"), null);
  assertEquals(extrairSlugThumbnailOg("/og/br_mg_cipo.png"), null);
  assertEquals(extrairSlugThumbnailOg("/thumbnails/br_mg_cipo.webp"), null);
});

Deno.test("analisador_rota_link: analisarRotaVitrineEntidade extrai idioma, UID na frente, slug opcional, mapa e UTMs em [/<lang>]/croquis/<uid>[/<slug>]", () => {
  const semSlug = analisarRotaVitrineEntidade(
    new URL(`https://arestaclimb.com/croquis/${UID_VALIDO}`)
  );
  assertEquals(semSlug, {
    idioma: "pt",
    slugInformado: null,
    metadados: {
      uid: UID_VALIDO,
      prefixo: null,
      abrir_mapa: false,
      origem_link: null,
      utm_source: null,
      utm_medium: null,
    },
  });

  const comSlugMapaCompartilhamento = analisarRotaVitrineEntidade(
    new URL(
      `https://arestaclimb.com/ja/croquis/${UID_VALIDO}/mg-pedra-rachada?mapa=1&utm_source=compartilhamento&utm_medium=social`
    )
  );
  assertEquals(comSlugMapaCompartilhamento, {
    idioma: "ja",
    slugInformado: "mg-pedra-rachada",
    metadados: {
      uid: UID_VALIDO,
      prefixo: null,
      abrir_mapa: true,
      origem_link: "compartilhamento",
      utm_source: "compartilhamento",
      utm_medium: "social",
    },
  });

  const comQrCodeTrue = analisarRotaVitrineEntidade(
    new URL(
      `https://arestaclimb.com/ar/croquis/${UID_VALIDO}/setor?mapa=true&utm_source=placa_rocha&utm_medium=qrcode`
    )
  );
  assertEquals(comQrCodeTrue?.idioma, "ar");
  assertEquals(comQrCodeTrue?.metadados.abrir_mapa, true);
  assertEquals(comQrCodeTrue?.metadados.origem_link, "qrcode");

  for (const invalida of [
    "https://arestaclimb.com/",
    "https://arestaclimb.com/croquis",
    "https://arestaclimb.com/pt/croquis/" + UID_VALIDO,
    "https://arestaclimb.com/croquis/busca.json",
    "https://arestaclimb.com/croquis/sitemap.xml",
    `https://arestaclimb.com/outro/${UID_VALIDO}`,
    `https://arestaclimb.com/croquis/${UID_VALIDO}/slug/extra`,
  ]) {
    assertEquals(analisarRotaVitrineEntidade(new URL(invalida)), null);
  }
});

Deno.test("analisador_rota_link: analisarRotaSubsitemapVitrine valida idiomas oficiais e paginacao estrita (p>=2)", () => {
  assertEquals(analisarRotaSubsitemapVitrine("/croquis/sitemap-pt.xml"), {
    idioma: "pt",
    pagina: 1,
  });
  assertEquals(analisarRotaSubsitemapVitrine("/croquis/sitemap-ar.xml"), {
    idioma: "ar",
    pagina: 1,
  });
  assertEquals(analisarRotaSubsitemapVitrine("/croquis/sitemap-ja-p2.xml"), {
    idioma: "ja",
    pagina: 2,
  });
  for (const invalida of [
    "/croquis/sitemap.xml",
    "/croquis/sitemap-zz.xml",
    "/croquis/sitemap-pt-p0.xml",
    "/croquis/sitemap-pt-p1.xml",
    "/croquis/sitemap-pt-pabc.xml",
    "/en/croquis/sitemap-en.xml",
  ]) {
    assertEquals(analisarRotaSubsitemapVitrine(invalida), null);
  }
});
