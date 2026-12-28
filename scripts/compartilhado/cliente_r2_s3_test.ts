// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertRejects } from "@std/assert";
import http from "node:http";
import { comprimirJsonGzip } from "../../supabase/functions/atualizar-dados-dinamicos/arquivador_datalake_r2.ts";
import { ClienteR2S3SigV4 } from "./cliente_r2_s3.ts";

Deno.test("cliente_r2_s3: pagina ListObjectsV2 via ContinuationToken com RFC 3986, decodifica XML+ETag, baixa (404 -> null e .json.gz bruto com Content-Encoding: gzip), publica e remove", async () => {
  const queriesRecebidas: string[] = [];
  const authRecebidas: string[] = [];
  const acceptEncodingRecebidos: Array<string | undefined> = [];
  const objetos = new Map<string, Uint8Array>();

  const servidor = http.createServer(async (req, res) => {
    res.setHeader("connection", "close");
    const pedacos: Uint8Array[] = [];
    for await (const c of req) pedacos.push(c as Uint8Array);
    const corpo = Buffer.concat(pedacos);

    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    authRecebidas.push(String(req.headers.authorization ?? ""));

    if (req.method === "GET" && u.searchParams.get("list-type") === "2") {
      queriesRecebidas.push(u.search);
      const token = u.searchParams.get("continuation-token");
      res.writeHead(200, { "content-type": "application/xml" });
      if (!token) {
        res.end(`<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult>
  <IsTruncated>true</IsTruncated>
  <NextContinuationToken>tok+1/a=b</NextContinuationToken>
  <Contents>
    <Key>v2/previsoes/ano=2026/mes=12/dia=10/gfs_a&amp;b_&amp;lt;x&amp;gt;_&amp;quot;q&amp;quot;.json.gz</Key>
    <Size>123</Size>
    <ETag>&quot;abc123&quot;</ETag>
    <LastModified>2026-12-10T01:00:00.000Z</LastModified>
  </Contents>
</ListBucketResult>`);
      } else {
        assertEquals(token, "tok+1/a=b");
        res.end(`<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult>
  <IsTruncated>false</IsTruncated>
  <Contents>
    <Key>v2/previsoes/ano=2026/mes=12/dia=10/met.json.gz</Key>
    <Size>456</Size>
    <LastModified>2026-12-10T02:00:00.000Z</LastModified>
  </Contents>
</ListBucketResult>`);
      }
      return;
    }

    if (req.method === "PUT") {
      objetos.set(u.pathname, new Uint8Array(corpo));
      res.writeHead(200, { etag: '"ok"' }).end();
      return;
    }

    if (req.method === "GET") {
      acceptEncodingRecebidos.push(
        typeof req.headers["accept-encoding"] === "string"
          ? req.headers["accept-encoding"]
          : undefined,
      );
      const encontrado = objetos.get(u.pathname);
      if (!encontrado) {
        res.writeHead(404).end();
        return;
      }
      // Simula R2 retornando metadado Content-Encoding: gzip em objetos .json.gz (ex.: v1/ e início v2/)
      if (u.pathname.endsWith(".json.gz")) {
        res.writeHead(200, {
          "content-type": "application/gzip",
          "content-encoding": "gzip",
        }).end(encontrado);
        return;
      }
      res.writeHead(200).end(encontrado);
      return;
    }

    if (req.method === "DELETE") {
      const existia = objetos.delete(u.pathname);
      res.writeHead(existia ? 204 : 404).end();
      return;
    }

    res.writeHead(405).end();
  });

  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${
    (servidor.address() as { port: number }).port
  }`;

  try {
    const cliente = new ClienteR2S3SigV4({
      accountId: "acc123",
      accessKeyId: "ak123",
      secretAccessKey: "sk123",
      urlBaseSobrescrita: base,
      relogio: () => new Date("2026-12-26T06:00:00.000Z"),
    });

    const lista = await cliente.listarObjetos(
      "aresta-clima-historico",
      "v2/previsoes/ano=2026/",
    );
    assertEquals(lista, [
      {
        chave: "v2/previsoes/ano=2026/mes=12/dia=10/gfs_a&b_&lt;x&gt;_&quot;q&quot;.json.gz",
        tamanhoBytes: 123,
        etag: '"abc123"',
        modificadoEm: "2026-12-10T01:00:00.000Z",
      },
      {
        chave: "v2/previsoes/ano=2026/mes=12/dia=10/met.json.gz",
        tamanhoBytes: 456,
        etag: "",
        modificadoEm: "2026-12-10T02:00:00.000Z",
      },
    ]);
    assertEquals(queriesRecebidas.length, 2);
    assert(authRecebidas.every((a) => a.startsWith("AWS4-HMAC-SHA256 ")));

    await cliente.publicarObjeto({
      bucket: "aresta-clima-historico",
      chave: "v2/meta/estado.json",
      corpo: new TextEncoder().encode('{"ok":true}'),
      contentType: "application/json",
    });
    const baixado = await cliente.baixarObjeto(
      "aresta-clima-historico",
      "v2/meta/estado.json",
    );
    assertEquals(new TextDecoder().decode(baixado!), '{"ok":true}');

    // Objeto .json.gz servido pelo R2 com Content-Encoding: gzip deve voltar em gzip bruto (0x1f 0x8b) sem auto-descompressão do fetch!
    const gzOriginal = await comprimirJsonGzip({ versao: 1, ok: true });
    await cliente.publicarObjeto({
      bucket: "aresta-clima-historico",
      chave: "v1/previsoes/ano=2026/mes=12/dia=10/previsoes_2026-12-10.json.gz",
      corpo: gzOriginal,
      contentType: "application/gzip",
    });
    const gzBaixado = await cliente.baixarObjeto(
      "aresta-clima-historico",
      "v1/previsoes/ano=2026/mes=12/dia=10/previsoes_2026-12-10.json.gz",
    );
    assertEquals(gzBaixado, gzOriginal);
    assertEquals(gzBaixado![0], 0x1f);
    assertEquals(gzBaixado![1], 0x8b);
    assert(acceptEncodingRecebidos.every((h) => h === "identity"));

    assertEquals(
      await cliente.baixarObjeto("aresta-clima-historico", "v2/ausente.json"),
      null,
    );

    const rem = await cliente.removerObjeto({
      bucket: "aresta-clima-historico",
      chave: "v2/meta/estado.json",
    });
    assertEquals(rem.statusHttp, 204);
  } finally {
    servidor.closeAllConnections?.();
    servidor.close();
  }
});

Deno.test("cliente_r2_s3: falha Fail-Fast em credenciais vazias, HTTP 500 ou IsTruncated sem NextContinuationToken", async () => {
  let falhouCred = false;
  try {
    new ClienteR2S3SigV4({
      accountId: "",
      accessKeyId: "a",
      secretAccessKey: "b",
    });
  } catch {
    falhouCred = true;
  }
  assert(falhouCred);

  let modo: "500" | "sem_token" | "html_invalido" = "500";
  const servidor = http.createServer((_req, res) => {
    res.setHeader("connection", "close");
    if (modo === "500") {
      res.writeHead(500).end("erro interno");
      return;
    }
    if (modo === "html_invalido") {
      res.writeHead(200, { "content-type": "text/html" }).end(
        "<html><body>502 Bad Gateway</body></html>",
      );
      return;
    }
    res.writeHead(200, { "content-type": "application/xml" }).end(
      "<ListBucketResult><IsTruncated>true</IsTruncated></ListBucketResult>",
    );
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${
    (servidor.address() as { port: number }).port
  }`;

  try {
    const cliente = new ClienteR2S3SigV4({
      accountId: "acc",
      accessKeyId: "ak",
      secretAccessKey: "sk",
      urlBaseSobrescrita: base,
    });
    await assertRejects(
      () => cliente.listarObjetos("aresta-clima-historico", "v2/"),
      Error,
      "HTTP 500",
    );
    await assertRejects(
      () => cliente.baixarObjeto("aresta-clima-historico", "v2/a"),
      Error,
      "HTTP 500",
    );
    modo = "sem_token";
    await assertRejects(
      () => cliente.listarObjetos("aresta-clima-historico", "v2/"),
      Error,
      "NextContinuationToken",
    );
    modo = "html_invalido";
    await assertRejects(
      () => cliente.listarObjetos("aresta-clima-historico", "v2/"),
      Error,
      "<ListBucketResult>",
    );
  } finally {
    servidor.closeAllConnections?.();
    servidor.close();
  }
});
