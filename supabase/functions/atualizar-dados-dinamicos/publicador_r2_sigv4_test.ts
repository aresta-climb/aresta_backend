// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import { createHash, createHmac } from "node:crypto";
import http from "node:http";
import {
  calcularSha256Hex,
  codificarCaminhoRfc3986,
  PublicadorR2SigV4,
  TIMEOUT_R2_PADRAO_MS,
} from "./publicador_r2_sigv4.ts";

/** Recalcula independentemente a assinatura AWS SigV4 via `node:crypto` no lado receptor do teste. */
function calcularAssinaturaSigV4Independente(entrada: {
  secretAccessKey: string;
  metodo: string;
  caminhoCanonico: string;
  headersAssinados: Array<[string, string]>;
  amzDate: string;
  corpo: Uint8Array;
}): string {
  const hashCorpo = createHash("sha256").update(entrada.corpo).digest("hex");
  const ordenados = [...entrada.headersAssinados].sort((a, b) =>
    a[0].localeCompare(b[0])
  );
  const canonicalHeaders = ordenados.map(([k, v]) => `${k}:${v}\n`).join("");
  const signedHeaders = ordenados.map(([k]) => k).join(";");
  const canonicalRequest = [
    entrada.metodo,
    entrada.caminhoCanonico,
    "",
    canonicalHeaders,
    signedHeaders,
    hashCorpo,
  ].join("\n");
  const dataCurta = entrada.amzDate.slice(0, 8);
  const escopo = `${dataCurta}/auto/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    entrada.amzDate,
    escopo,
    createHash("sha256").update(canonicalRequest).digest("hex"),
  ].join("\n");
  const kDate = createHmac("sha256", `AWS4${entrada.secretAccessKey}`)
    .update(dataCurta)
    .digest();
  const kRegion = createHmac("sha256", kDate).update("auto").digest();
  const kService = createHmac("sha256", kRegion).update("s3").digest();
  const kSigning = createHmac("sha256", kService).update("aws4_request").digest();
  return createHmac("sha256", kSigning).update(stringToSign).digest("hex");
}

Deno.test("publicador_r2_sigv4: codifica cada segmento do CanonicalURI segundo RFC 3986 incluindo '=' -> '%3D'", () => {
  assertEquals(
    codificarCaminhoRfc3986(
      "aresta-clima-historico",
      "v1/previsoes/ano=2026/mes=12/dia=18/previsoes_2026-12-18.json.gz",
    ),
    "/aresta-clima-historico/v1/previsoes/ano%3D2026/mes%3D12/dia%3D18/previsoes_2026-12-18.json.gz",
  );
  assertEquals(
    codificarCaminhoRfc3986("aresta-dinamico", "/v1/indice.binarypb"),
    "/aresta-dinamico/v1/indice.binarypb",
  );
  assertEquals(
    codificarCaminhoRfc3986("b", "a!b'c(d)e*f"),
    "/b/a%21b%27c%28d%29e%2Af",
  );
});

Deno.test("publicador_r2_sigv4: assina PUT com AWS4-HMAC-SHA256, envia cabeçalhos canônicos e falha explicitamente em HTTP != 2xx", async () => {
  const requisicoes: Array<{
    metodo: string;
    url: string;
    headers: http.IncomingHttpHeaders;
    corpo: Uint8Array;
  }> = [];
  let statusResposta = 200;

  const servidor = http.createServer(async (req, res) => {
    const pedacos: Uint8Array[] = [];
    for await (const c of req) pedacos.push(c as Uint8Array);
    requisicoes.push({
      metodo: req.method ?? "",
      url: req.url ?? "",
      headers: req.headers,
      corpo: new Uint8Array(Buffer.concat(pedacos)),
    });
    res.writeHead(statusResposta, { ETag: '"etag-teste-123"' });
    res.end(statusResposta >= 400 ? "SignatureDoesNotMatch" : "");
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const porta = (servidor.address() as { port: number }).port;

  try {
    const publicador = new PublicadorR2SigV4({
      accountId: "conta123",
      accessKeyId: "AKIA_TESTE",
      secretAccessKey: "SEGREDO_TESTE_R2",
      urlBaseSobrescrita: `http://127.0.0.1:${porta}`,
      relogio: () => new Date("2026-12-19T12:34:56.000Z"),
    });

    const bytes = new Uint8Array([10, 20, 30, 40]);
    const shaEsperado = await calcularSha256Hex(bytes);

    const res1 = await publicador.publicarObjeto({
      bucket: "aresta-dinamico",
      chave: "v1/indice.binarypb",
      corpo: bytes,
      contentType: "application/x-protobuf",
      cacheControl: "public, max-age=300",
    });
    assertEquals(res1.statusHttp, 200);
    assertEquals(res1.etag, '"etag-teste-123"');
    assertEquals(requisicoes[0].metodo, "PUT");
    assertEquals(requisicoes[0].url, "/aresta-dinamico/v1/indice.binarypb");
    assertEquals(requisicoes[0].headers["content-type"], "application/x-protobuf");
    assertEquals(requisicoes[0].headers["cache-control"], "public, max-age=300");
    assertEquals(requisicoes[0].headers["x-amz-date"], "20261219T123456Z");
    assertEquals(requisicoes[0].headers["x-amz-content-sha256"], shaEsperado);
    const auth = String(requisicoes[0].headers["authorization"] ?? "");
    assertStringIncludes(
      auth,
      "AWS4-HMAC-SHA256 Credential=AKIA_TESTE/20261219/auto/s3/aws4_request",
    );
    assertStringIncludes(
      auth,
      "SignedHeaders=cache-control;content-type;host;x-amz-content-sha256;x-amz-date",
    );
    const sigEsperada1 = calcularAssinaturaSigV4Independente({
      secretAccessKey: "SEGREDO_TESTE_R2",
      metodo: "PUT",
      caminhoCanonico: "/aresta-dinamico/v1/indice.binarypb",
      headersAssinados: [
        ["cache-control", "public, max-age=300"],
        ["content-type", "application/x-protobuf"],
        ["host", `127.0.0.1:${porta}`],
        ["x-amz-content-sha256", shaEsperado],
        ["x-amz-date", "20261219T123456Z"],
      ],
      amzDate: "20261219T123456Z",
      corpo: bytes,
    });
    assertStringIncludes(auth, `Signature=${sigEsperada1}`);
    assertEquals(requisicoes[0].corpo, bytes);

    // Chave de Data Lake com '=' e Content-Encoding: gzip
    await publicador.publicarObjeto({
      bucket: "aresta-clima-historico",
      chave: "v1/previsoes/ano=2026/mes=12/dia=18/previsoes_2026-12-18.json.gz",
      corpo: bytes,
      contentType: "application/gzip",
      contentEncoding: "gzip",
    });
    assertEquals(
      requisicoes[1].url,
      "/aresta-clima-historico/v1/previsoes/ano%3D2026/mes%3D12/dia%3D18/previsoes_2026-12-18.json.gz",
    );
    assertEquals(requisicoes[1].headers["content-encoding"], "gzip");
    const sigEsperada2 = calcularAssinaturaSigV4Independente({
      secretAccessKey: "SEGREDO_TESTE_R2",
      metodo: "PUT",
      caminhoCanonico:
        "/aresta-clima-historico/v1/previsoes/ano%3D2026/mes%3D12/dia%3D18/previsoes_2026-12-18.json.gz",
      headersAssinados: [
        ["content-encoding", "gzip"],
        ["content-type", "application/gzip"],
        ["host", `127.0.0.1:${porta}`],
        ["x-amz-content-sha256", shaEsperado],
        ["x-amz-date", "20261219T123456Z"],
      ],
      amzDate: "20261219T123456Z",
      corpo: bytes,
    });
    assertStringIncludes(
      String(requisicoes[1].headers["authorization"]),
      `Signature=${sigEsperada2}`,
    );

    // Erro HTTP do R2 falha explicitamente
    statusResposta = 403;
    await assertRejects(
      () =>
        publicador.publicarObjeto({
          bucket: "aresta-dinamico",
          chave: "v1/indice.binarypb",
          corpo: bytes,
          contentType: "application/x-protobuf",
        }),
      Error,
      "HTTP 403",
    );

    // Construtor rejeita credenciais vazias sob Fail-Fast
    let lancou = false;
    try {
      new PublicadorR2SigV4({
        accountId: "",
        accessKeyId: "k",
        secretAccessKey: "s",
      });
    } catch {
      lancou = true;
    }
    assert(lancou);
  } finally {
    servidor.close();
  }
});

Deno.test("publicador_r2_sigv4: invalida cache de chave derivada SigV4 na virada de dia UTC e aplica AbortSignal.timeout", async () => {
  const sinaisRecebidos: Array<AbortSignal | null | undefined> = [];
  const autorizacoes: string[] = [];
  let dataAtual = new Date("2026-12-19T23:59:59.000Z");

  const publicador = new PublicadorR2SigV4({
    accountId: "conta123",
    accessKeyId: "AKIA_TESTE",
    secretAccessKey: "SEGREDO_TESTE_R2",
    urlBaseSobrescrita: "http://127.0.0.1:9999",
    relogio: () => dataAtual,
    timeoutMs: 2500,
    fetchFn: (_input, init) => {
      sinaisRecebidos.push(init?.signal);
      const headers = new Headers(init?.headers);
      autorizacoes.push(headers.get("authorization") ?? "");
      return Promise.resolve(new Response("", { status: 200 }));
    },
  });

  const corpo = new Uint8Array([1, 2, 3]);
  const sha = await calcularSha256Hex(corpo);

  // Dia 1 (duas publicações reutilizam chave derivada do dia 20261219)
  await publicador.publicarObjeto({
    bucket: "aresta-dinamico",
    chave: "v1/a.binarypb",
    corpo,
    contentType: "application/x-protobuf",
  });
  await publicador.publicarObjeto({
    bucket: "aresta-dinamico",
    chave: "v1/b.binarypb",
    corpo,
    contentType: "application/x-protobuf",
  });

  // Virada de dia UTC (20261220) DEVE derivar nova chave e assinar corretamente
  dataAtual = new Date("2026-12-20T00:00:05.000Z");
  await publicador.publicarObjeto({
    bucket: "aresta-dinamico",
    chave: "v1/c.binarypb",
    corpo,
    contentType: "application/x-protobuf",
  });

  // Terceiro dia UTC distinto (20261221) limpa cache limitado a 2 chaves diárias
  dataAtual = new Date("2026-12-21T00:00:05.000Z");
  await publicador.publicarObjeto({
    bucket: "aresta-dinamico",
    chave: "v1/d.binarypb",
    corpo,
    contentType: "application/x-protobuf",
  });

  assertEquals(sinaisRecebidos.length, 4);
  for (const sinal of sinaisRecebidos) {
    assert(sinal instanceof AbortSignal, "PUT R2 deve enviar AbortSignal.timeout");
  }

  const sigDia2 = calcularAssinaturaSigV4Independente({
    secretAccessKey: "SEGREDO_TESTE_R2",
    metodo: "PUT",
    caminhoCanonico: "/aresta-dinamico/v1/c.binarypb",
    headersAssinados: [
      ["content-type", "application/x-protobuf"],
      ["host", "127.0.0.1:9999"],
      ["x-amz-content-sha256", sha],
      ["x-amz-date", "20261220T000005Z"],
    ],
    amzDate: "20261220T000005Z",
    corpo,
  });
  assertStringIncludes(
    autorizacoes[2],
    "Credential=AKIA_TESTE/20261220/auto/s3/aws4_request",
  );
  assertStringIncludes(autorizacoes[2], `Signature=${sigDia2}`);
});

Deno.test("publicador_r2_sigv4: aplica timeout padrão de 20 s compatível com uploads .json.gz diários", () => {
  assertEquals(TIMEOUT_R2_PADRAO_MS, 20_000);
});

Deno.test("publicador_r2_sigv4: assina DELETE com SigV4 payload vazio aceitando 204/404 idempotentemente e falhando em 500", async () => {
  const requisicoes: Array<{
    metodo: string;
    url: string;
    headers: http.IncomingHttpHeaders;
  }> = [];
  let statusResposta = 204;

  const servidor = http.createServer(async (req, res) => {
    for await (const _ of req) {
      // drena corpo vazio
    }
    requisicoes.push({
      metodo: req.method ?? "",
      url: req.url ?? "",
      headers: req.headers,
    });
    res.writeHead(statusResposta);
    res.end(statusResposta >= 500 ? "InternalError" : "");
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const porta = (servidor.address() as { port: number }).port;

  try {
    const publicador = new PublicadorR2SigV4({
      accountId: "conta123",
      accessKeyId: "AKIA_TESTE",
      secretAccessKey: "SEGREDO_TESTE_R2",
      urlBaseSobrescrita: `http://127.0.0.1:${porta}`,
      relogio: () => new Date("2026-12-24T10:20:30.000Z"),
    });

    const hashVazio = await calcularSha256Hex(new Uint8Array(0));
    const res204 = await publicador.removerObjeto({
      bucket: "aresta-dinamico",
      chave: "v1/picos/br_mg_cipo/comunidade.binarypb",
    });
    assertEquals(res204.statusHttp, 204);
    assertEquals(requisicoes[0].metodo, "DELETE");
    assertEquals(
      requisicoes[0].url,
      "/aresta-dinamico/v1/picos/br_mg_cipo/comunidade.binarypb",
    );
    assertEquals(requisicoes[0].headers["x-amz-content-sha256"], hashVazio);
    const sigEsperada = calcularAssinaturaSigV4Independente({
      secretAccessKey: "SEGREDO_TESTE_R2",
      metodo: "DELETE",
      caminhoCanonico: "/aresta-dinamico/v1/picos/br_mg_cipo/comunidade.binarypb",
      headersAssinados: [
        ["host", `127.0.0.1:${porta}`],
        ["x-amz-content-sha256", hashVazio],
        ["x-amz-date", "20261224T102030Z"],
      ],
      amzDate: "20261224T102030Z",
      corpo: new Uint8Array(0),
    });
    assertStringIncludes(
      String(requisicoes[0].headers["authorization"] ?? ""),
      `Signature=${sigEsperada}`,
    );

    statusResposta = 404;
    const res404 = await publicador.removerObjeto({
      bucket: "aresta-dinamico",
      chave: "v1/picos/br_mg_cipo/comunidade.yaml",
    });
    assertEquals(res404.statusHttp, 404);

    statusResposta = 500;
    await assertRejects(
      () =>
        publicador.removerObjeto({
          bucket: "aresta-dinamico",
          chave: "v1/picos/br_mg_cipo/comunidade.binarypb",
        }),
      Error,
      "HTTP 500",
    );
  } finally {
    servidor.closeAllConnections?.();
    servidor.close();
  }
});

Deno.test("publicador_r2_sigv4: assina GET com SigV4 payload vazio retornando bytes em 200, null em 404 e falhando em 500", async () => {
  const requisicoes: Array<{
    metodo: string;
    url: string;
    headers: http.IncomingHttpHeaders;
  }> = [];
  let statusResposta = 200;
  const payloadEsperado = new Uint8Array([0x0a, 0x05, 0x61, 0x62, 0x63]);

  const servidor = http.createServer(async (req, res) => {
    for await (const _ of req) {
      // drena corpo vazio
    }
    requisicoes.push({
      metodo: req.method ?? "",
      url: req.url ?? "",
      headers: req.headers,
    });
    res.setHeader("connection", "close");
    if (statusResposta === 200) {
      res.writeHead(200, {
        "Content-Type": "application/x-protobuf",
        ETag: '"etag-get-01"',
      });
      res.end(payloadEsperado);
      return;
    }
    res.writeHead(statusResposta);
    res.end(statusResposta >= 500 ? "InternalError" : "NoSuchKey");
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const porta = (servidor.address() as { port: number }).port;

  try {
    const publicador = new PublicadorR2SigV4({
      accountId: "conta123",
      accessKeyId: "AKIA_TESTE",
      secretAccessKey: "SEGREDO_TESTE_R2",
      urlBaseSobrescrita: `http://127.0.0.1:${porta}`,
      relogio: () => new Date("2026-12-31T14:08:12.000Z"),
    });

    const hashVazio = await calcularSha256Hex(new Uint8Array(0));
    const res200 = await publicador.baixarObjeto({
      bucket: "aresta-dinamico",
      chave: "v2/meta/estado_consenso.binarypb",
    });
    assert(res200 !== null);
    assertEquals(res200.statusHttp, 200);
    assertEquals(res200.etag, '"etag-get-01"');
    assertEquals(res200.corpo, payloadEsperado);
    assertEquals(requisicoes[0].metodo, "GET");
    assertEquals(
      requisicoes[0].url,
      "/aresta-dinamico/v2/meta/estado_consenso.binarypb",
    );
    assertEquals(requisicoes[0].headers["x-amz-content-sha256"], hashVazio);
    const sigEsperada = calcularAssinaturaSigV4Independente({
      secretAccessKey: "SEGREDO_TESTE_R2",
      metodo: "GET",
      caminhoCanonico: "/aresta-dinamico/v2/meta/estado_consenso.binarypb",
      headersAssinados: [
        ["host", `127.0.0.1:${porta}`],
        ["x-amz-content-sha256", hashVazio],
        ["x-amz-date", "20261231T140812Z"],
      ],
      amzDate: "20261231T140812Z",
      corpo: new Uint8Array(0),
    });
    assertStringIncludes(
      String(requisicoes[0].headers["authorization"] ?? ""),
      `Signature=${sigEsperada}`,
    );

    statusResposta = 404;
    const res404 = await publicador.baixarObjeto({
      bucket: "aresta-dinamico",
      chave: "v2/meta/estado_consenso_sem_wn3.binarypb",
    });
    assertEquals(res404, null);

    statusResposta = 500;
    await assertRejects(
      () =>
        publicador.baixarObjeto({
          bucket: "aresta-dinamico",
          chave: "v2/meta/estado_consenso.binarypb",
        }),
      Error,
      "HTTP 500",
    );
  } finally {
    servidor.closeAllConnections?.();
    servidor.close();
  }
});
