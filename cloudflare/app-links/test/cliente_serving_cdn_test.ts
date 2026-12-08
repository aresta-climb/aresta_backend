// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "jsr:@std/assert@1";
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
    },
    {
      id: "br_sem_hash",
      croquiUid: "CROQUI87654321",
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
  assertEquals((await cliente404.obterSnapshotIndice()).mapaLastmodPorCroquiUid.size, 0);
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
