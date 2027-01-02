// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import {
  codificarPacoteTraducaoCroqui,
  OrigemTraducaoPacote_Enum,
} from "../../../aresta_api/proto/generated/ts/traducao_croqui.ts";
import {
  abreviarChecksumThumbnail,
  ClienteServingCdnHttp,
} from "../src/cliente_serving_cdn.ts";
import {
  construirBytesCroquiTeste,
  construirBytesIndiceTeste,
} from "./cliente_serving_cdn_fake.ts";

Deno.test("ClienteServingCdnHttp busca indice.binarypb, compilado.binarypb?v=<sha256> e thumbnails/<slug>.webp?v=<sha256> compartilhando cache imutável com aresta_app", async () => {
  const bytesIndice = construirBytesIndiceTeste([
    {
      id: "br_mg_cipo",
      croquiUid: "CROQUI12345678",
      caminhoRelativo: "br_mg_cipo/compilado.binarypb",
      checksumSha256Croqui:
        "168aa88571a5c011ea4ebb99a417e7736a311e8d4fa9677cf7d02fed12abe210",
      checksumSha256Thumbnail:
        "470aeac79c6fb93c1f0521b4bb5893477c221bf3a09f9b1a0131abf9f324e461",
      segundosUnix: 1764288000,
      precomputados: {
        totalGrupos: 2,
        totalSetores: 8,
        totalEscaladas: 95,
      },
    },
    {
      id: "br_sem_hash",
      croquiUid: "CROQUI87654321",
      precomputados: {
        totalGrupos: 0,
        totalSetores: 3,
        totalEscaladas: 20,
      },
    },
  ]);
  const bytesCroqui = construirBytesCroquiTeste({
    idSlug: "br_mg_cipo",
    croquiUid: "CROQUI12345678",
    nomeCroqui: "Serra do Cipó",
    descricaoCroqui: "Calcário clássico",
  });

  const chamadas: Array<{ url: string; metodo: string; cacheTtl?: number }> = [];
  const fetchFake: typeof fetch = (input, init) => {
    const url = String(input);
    const metodo = init?.method ?? "GET";
    const cf = (init as { cf?: { cacheTtl?: number } } | undefined)?.cf;
    chamadas.push({ url, metodo, cacheTtl: cf?.cacheTtl });

    if (url === "https://serving.arestaclimb.com/v4/indice.binarypb") {
      return Promise.resolve(new Response(new Uint8Array(bytesIndice), { status: 200 }));
    }
    if (
      url ===
      "https://serving.arestaclimb.com/v4/br_mg_cipo/compilado.binarypb?v=168aa88571a5c011ea4ebb99a417e7736a311e8d4fa9677cf7d02fed12abe210"
    ) {
      return Promise.resolve(new Response(new Uint8Array(bytesCroqui), { status: 200 }));
    }
    if (
      url ===
      "https://serving.arestaclimb.com/v4/thumbnails/br_mg_cipo.webp?v=470aeac79c6fb93c1f0521b4bb5893477c221bf3a09f9b1a0131abf9f324e461"
    ) {
      return Promise.resolve(
        new Response(metodo === "HEAD" ? null : new Uint8Array([82, 73, 70, 70]), {
          status: 200,
          headers: { "Content-Type": "image/webp" },
        })
      );
    }
    return Promise.resolve(new Response("Not Found", { status: 404 }));
  };

  const cliente = new ClienteServingCdnHttp(fetchFake);
  assertEquals(abreviarChecksumThumbnail("  "), null);

  const snapshot = await cliente.obterSnapshotIndice();
  assertEquals(snapshot.mapaLastmodPorCroquiUid.get("CROQUI12345678"), "2025-11-28");
  assertEquals(
    snapshot.mapaChecksumThumbnailCurtoPorSlug.get("br_mg_cipo"),
    "470aeac79c6f"
  );
  assertEquals(snapshot.mapaTotaisPorCroquiUid.get("CROQUI12345678"), {
    totalGrupos: 2,
    totalSetores: 8,
    totalEscaladas: 95,
  });
  // Teto: 1 (/croquis) + (1+2+8+95) + (1+0+3+20) = 131
  assertEquals(snapshot.tetoEntradasSitemap, 131);

  const pacote = await cliente.obterPacoteCroqui("br_mg_cipo");
  assertEquals(pacote.croqui?.uid, "CROQUI12345678");
  assertEquals(pacote.checksumThumbnailCurto, "470aeac79c6f");

  const thumbGet = await cliente.obterThumbnail("br_mg_cipo", "GET");
  assertEquals(thumbGet.status, 200);
  assertEquals(thumbGet.contentType, "image/webp");

  const thumbHead = await cliente.obterThumbnail("br_mg_cipo", "HEAD");
  assertEquals(thumbHead.corpo, null);

  // Verifica TTL de 1 ano (31536000) nas chamadas parametrizadas com ?v=<sha256>
  const chamadaCompilado = chamadas.find((c) => c.url.includes("compilado.binarypb?v="));
  const chamadaThumb = chamadas.find((c) => c.url.includes("thumbnails/br_mg_cipo.webp?v="));
  assertEquals(chamadaCompilado?.cacheTtl, 31536000);
  assertEquals(chamadaThumb?.cacheTtl, 31536000);
});

Deno.test("ClienteServingCdnHttp lida com 404, idSlug vazio, ausência de hash no índice e propaga erros 5xx (Fail-Fast)", async () => {
  // 1. Índice 404 -> mapa vazio e fallback sem ?v= (TTL 7 dias) retornando 404
  const cliente404 = new ClienteServingCdnHttp(() =>
    Promise.resolve(new Response(null, { status: 404 }))
  );
  const snap404 = await cliente404.obterSnapshotIndice();
  assertEquals(snap404.mapaLastmodPorCroquiUid.size, 0);
  assertEquals(snap404.mapaTotaisPorCroquiUid.size, 0);
  assertEquals(snap404.tetoEntradasSitemap, null);

  // Índice parcial sem precomputados em um croqui -> tetoEntradasSitemap null
  const bytesSemPrecomp = construirBytesIndiceTeste([
    {
      id: "br_sem_precomp",
      croquiUid: "CROQUI_SEM_PRE",
    },
  ]);
  const snapSemPrecomp = await new ClienteServingCdnHttp(() =>
    Promise.resolve(new Response(new Uint8Array(bytesSemPrecomp), { status: 200 }))
  ).obterSnapshotIndice();
  assertEquals(snapSemPrecomp.tetoEntradasSitemap, null);
  assertEquals(snapSemPrecomp.mapaTotaisPorCroquiUid.size, 0);
  assertEquals(await cliente404.obterPacoteCroqui("  "), {
    croqui: null,
    checksumThumbnailCurto: null,
  });
  assertEquals(await cliente404.obterPacoteCroqui("slug_ausente"), {
    croqui: null,
    checksumThumbnailCurto: null,
  });
  const thumbPadrao = await new ClienteServingCdnHttp((input) => {
    if (String(input).endsWith("indice.binarypb")) {
      return Promise.resolve(new Response(null, { status: 404 }));
    }
    return Promise.resolve(new Response(new Uint8Array([9]), { status: 200 }));
  }).obterThumbnail("slug_sem_ct", "GET");
  assertEquals(thumbPadrao.contentType, "image/webp");

  // 2. Erro 503 em indice.binarypb -> Fail-Fast
  const clienteIndice503 = new ClienteServingCdnHttp(() =>
    Promise.resolve(new Response("Unavailable", { status: 503 }))
  );
  await assertRejects(
    () => clienteIndice503.obterSnapshotIndice(),
    Error,
    "Falha HTTP 503 ao buscar indice.binarypb"
  );

  // 3. Erro 502 em compilado.binarypb -> Fail-Fast
  const clientePacote502 = new ClienteServingCdnHttp((input) => {
    if (String(input).endsWith("indice.binarypb")) {
      return Promise.resolve(new Response(null, { status: 404 }));
    }
    return Promise.resolve(new Response("Bad Gateway", { status: 502 }));
  });
  await assertRejects(
    () => clientePacote502.obterPacoteCroqui("br_mg_cipo"),
    Error,
    "Falha HTTP 502 ao buscar compilado.binarypb"
  );
});

Deno.test("ClienteServingCdnHttp.obterPacoteTraducaoCroqui baixa traducoes/<locale>.binarypb?v=<sha256> com TTL 1 ano e aplica Fail-Fast em 404/5xx/vazio/UID ou idioma divergente", async () => {
  const bytesTraducao = codificarPacoteTraducaoCroqui({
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
      CROQUI12345678: { campos: { resumo: "Classic limestone in Minas Gerais." } },
    },
  });

  let urlChamada = "";
  let ttlChamado: number | undefined;
  const clienteOk = new ClienteServingCdnHttp((input, init) => {
    urlChamada = String(input);
    ttlChamado = (init as { cf?: { cacheTtl?: number } } | undefined)?.cf?.cacheTtl;
    return Promise.resolve(new Response(new Uint8Array(bytesTraducao), { status: 200 }));
  });

  const pacote = await clienteOk.obterPacoteTraducaoCroqui(
    "br_mg_cipo",
    "en",
    "sha256_en_abc",
    "CROQUI12345678"
  );
  assertEquals(
    urlChamada,
    "https://serving.arestaclimb.com/v4/br_mg_cipo/traducoes/en.binarypb?v=sha256_en_abc"
  );
  assertEquals(ttlChamado, 31536000);
  assertEquals(pacote.entidades["CROQUI12345678"].campos["resumo"], "Classic limestone in Minas Gerais.");

  // Parâmetros vazios
  await assertRejects(
    () => clienteOk.obterPacoteTraducaoCroqui(" ", "en", "sha"),
    Error,
    "Parâmetros inválidos"
  );

  // HTTP 500 ou 404
  const cliente500 = new ClienteServingCdnHttp(() =>
    Promise.resolve(new Response("Erro", { status: 500 }))
  );
  await assertRejects(
    () => cliente500.obterPacoteTraducaoCroqui("br_mg_cipo", "en", "sha"),
    Error,
    "Falha HTTP 500"
  );

  // Payload vazio (0 bytes)
  const clienteVazio = new ClienteServingCdnHttp(() =>
    Promise.resolve(new Response(new Uint8Array(0), { status: 200 }))
  );
  await assertRejects(
    () => clienteVazio.obterPacoteTraducaoCroqui("br_mg_cipo", "en", "sha"),
    Error,
    "vazio (0 bytes)"
  );

  // Idioma divergente
  await assertRejects(
    () => clienteOk.obterPacoteTraducaoCroqui("br_mg_cipo", "ja", "sha", "CROQUI12345678"),
    Error,
    "diverge do solicitado"
  );

  // croqui_uid divergente
  await assertRejects(
    () => clienteOk.obterPacoteTraducaoCroqui("br_mg_cipo", "en", "sha", "OUTRO_UID_1234"),
    Error,
    "croqui_uid"
  );

  // Vinculação estrita de `this === globalThis` (compatibilidade com workerd)
  let receptorRecebido: unknown = null;
  const fetchEstritoWorkerd = function (this: unknown) {
    receptorRecebido = this;
    return Promise.resolve(new Response(null, { status: 404 }));
  } as unknown as typeof fetch;
  await new ClienteServingCdnHttp(fetchEstritoWorkerd).obterSnapshotIndice();
  assertEquals(receptorRecebido, globalThis);
});
