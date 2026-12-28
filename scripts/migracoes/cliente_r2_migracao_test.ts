// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertMatch, assertRejects, assertThrows } from "@std/assert";
import { ClienteR2MigracaoSigV4 } from "./cliente_r2_migracao.ts";

Deno.test("ClienteR2MigracaoSigV4: valida Fail-Fast credenciais obrigatórias no construtor", () => {
  assertThrows(
    () =>
      new ClienteR2MigracaoSigV4({
        accountId: " ",
        accessKeyId: "ak",
        secretAccessKey: "sk",
      }),
    Error,
    "Credenciais R2 de migração incompletas",
  );
  assertThrows(
    () =>
      new ClienteR2MigracaoSigV4({
        accountId: "acc",
        accessKeyId: "",
        secretAccessKey: "sk",
      }),
    Error,
    "Credenciais R2 de migração incompletas",
  );
  assertThrows(
    () =>
      new ClienteR2MigracaoSigV4({
        accountId: "acc",
        accessKeyId: "ak",
        secretAccessKey: "   ",
      }),
    Error,
    "Credenciais R2 de migração incompletas",
  );
});

Deno.test("ClienteR2MigracaoSigV4: pagina ListObjectsV2, baixa com Accept-Encoding identity preservando metadados, grava e remove via servidor HTTP local", async () => {
  const armazenamento = new Map<
    string,
    { corpo: Uint8Array; contentType: string | null; cacheControl: string | null }
  >([
    [
      "/aresta-serving/perfil/AUTOR111111111/avatar.webp",
      {
        corpo: new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x01]),
        contentType: "image/webp",
        cacheControl: "public, max-age=31536000, immutable",
      },
    ],
    [
      "/aresta-serving/perfil/AUTOR222222222/a&b.webp",
      {
        corpo: new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x02]),
        contentType: "image/webp",
        cacheControl: null,
      },
    ],
  ]);
  const cabecalhosAcceptEncoding: Array<string | null> = [];
  const autorizacoes: string[] = [];

  const ac = new AbortController();
  const servidor = Deno.serve(
    { port: 0, hostname: "127.0.0.1", signal: ac.signal, onListen: () => {} },
    async (req) => {
      const url = new URL(req.url);
      const auth = req.headers.get("Authorization") ?? "";
      autorizacoes.push(auth);
      if (!auth.startsWith("AWS4-HMAC-SHA256 Credential=ak-mig/")) {
        return new Response("AccessDenied", { status: 403 });
      }

      if (req.method === "GET" && url.pathname === "/aresta-serving") {
        const prefixo = url.searchParams.get("prefix") ?? "";
        const token = url.searchParams.get("continuation-token");
        const chaves = [...armazenamento.keys()]
          .filter((k) => k.startsWith("/aresta-serving/"))
          .map((k) => k.slice("/aresta-serving/".length))
          .filter((k) => k.startsWith(prefixo))
          .sort();
        const restantes = token ? chaves.filter((k) => k > token) : chaves;
        const fatia = restantes.slice(0, 1);
        const truncado = restantes.length > 1;
        const itens = fatia
          .map((chave) => {
            const escaped = chave
              .replaceAll("&", "&amp;")
              .replaceAll("<", "&lt;")
              .replaceAll(">", "&gt;");
            const item = armazenamento.get(`/aresta-serving/${chave}`)!;
            return `<Contents><Key>${escaped}</Key><Size>${item.corpo.byteLength}</Size><LastModified>2026-12-28T00:00:00.000Z</LastModified></Contents>`;
          })
          .join("");
        const prox = truncado
          ? `<NextContinuationToken>${fatia[0]}</NextContinuationToken>`
          : "";
        return new Response(
          `<ListBucketResult><IsTruncated>${truncado}</IsTruncated>${prox}${itens}</ListBucketResult>`,
          { status: 200, headers: { "Content-Type": "application/xml" } },
        );
      }

      const chaveNormalizada = decodeURIComponent(url.pathname);
      if (req.method === "GET") {
        cabecalhosAcceptEncoding.push(req.headers.get("Accept-Encoding"));
        const reg = armazenamento.get(chaveNormalizada);
        if (!reg) return new Response("NotFound", { status: 404 });
        const headers = new Headers();
        if (reg.contentType !== null) headers.set("Content-Type", reg.contentType);
        if (reg.cacheControl !== null) headers.set("Cache-Control", reg.cacheControl);
        return new Response(new Uint8Array(reg.corpo), { status: 200, headers });
      }

      if (req.method === "PUT") {
        const corpo = new Uint8Array(await req.arrayBuffer());
        armazenamento.set(chaveNormalizada, {
          corpo,
          contentType: req.headers.get("Content-Type"),
          cacheControl: req.headers.get("Cache-Control"),
        });
        return new Response(null, { status: 200, headers: { ETag: '"etag1"' } });
      }

      if (req.method === "DELETE") {
        const existia = armazenamento.delete(chaveNormalizada);
        return new Response(null, { status: existia ? 204 : 404 });
      }

      return new Response("MethodNotAllowed", { status: 405 });
    },
  );

  try {
    const cliente = new ClienteR2MigracaoSigV4({
      accountId: "conta-mig",
      accessKeyId: "ak-mig",
      secretAccessKey: "sk-mig",
      urlBaseSobrescrita: `http://127.0.0.1:${servidor.addr.port}`,
      relogio: () => new Date("2026-12-28T17:00:00.000Z"),
    });

    const listados = await cliente.listarObjetos("aresta-serving", "/perfil/");
    assertEquals(listados.map((o) => o.chave), [
      "perfil/AUTOR111111111/avatar.webp",
      "perfil/AUTOR222222222/a&b.webp",
    ]);

    const baixado1 = await cliente.baixarObjeto(
      "aresta-serving",
      "perfil/AUTOR111111111/avatar.webp",
    );
    assertEquals(baixado1?.corpo, new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x01]));
    assertEquals(baixado1?.contentType, "image/webp");
    assertEquals(baixado1?.cacheControl, "public, max-age=31536000, immutable");
    assertEquals(cabecalhosAcceptEncoding[0], "identity");

    assertEquals(
      await cliente.baixarObjeto("aresta-serving", "perfil/inexistente.webp"),
      null,
    );

    await cliente.gravarObjeto({
      bucket: "aresta-perfil",
      chave: "AUTOR111111111/avatar.webp",
      corpo: baixado1!.corpo,
      contentType: "image/webp",
      cacheControl: "public, max-age=31536000, immutable",
    });

    const relido = await cliente.baixarObjeto(
      "aresta-perfil",
      "AUTOR111111111/avatar.webp",
    );
    assertEquals(relido?.corpo, baixado1!.corpo);
    assertEquals(relido?.contentType, "image/webp");
    assertEquals(relido?.cacheControl, "public, max-age=31536000, immutable");

    await cliente.removerObjeto("aresta-serving", "perfil/AUTOR111111111/avatar.webp");
    assertEquals(
      await cliente.baixarObjeto("aresta-serving", "perfil/AUTOR111111111/avatar.webp"),
      null,
    );

    for (const auth of autorizacoes) {
      assertMatch(auth, /^AWS4-HMAC-SHA256 Credential=ak-mig\/20261228\/auto\/s3\/aws4_request/);
    }
  } finally {
    ac.abort();
    await servidor.finished;
  }
});

Deno.test("ClienteR2MigracaoSigV4: falha em Fail-Fast em HTTP 5xx, XML inválido, truncado sem token e trata entidades XML", async () => {
  const urls: string[] = [];
  const clienteXmlCompleto = new ClienteR2MigracaoSigV4({
    accountId: "acc999",
    accessKeyId: "ak",
    secretAccessKey: "sk",
    fetchFn: (input) => {
      urls.push(String(input));
      return Promise.resolve(
        new Response(
          `<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>perfil/A&quot;B&apos;C&lt;D&gt;&amp;E.webp</Key><Size>nan</Size><LastModified>2026-12-28T00:00:00Z</LastModified></Contents></ListBucketResult>`,
          { status: 200 },
        ),
      );
    },
  });
  const itens = await clienteXmlCompleto.listarObjetos("aresta-serving", "perfil/");
  assertEquals(itens[0].chave, `perfil/A"B'C<D>&E.webp`);
  assertEquals(itens[0].tamanhoBytes, 0);
  assertMatch(urls[0], /^https:\/\/acc999\.r2\.cloudflarestorage\.com\/aresta-serving\?/);

  const clienteSemTags = new ClienteR2MigracaoSigV4({
    accountId: "acc999",
    accessKeyId: "ak",
    secretAccessKey: "sk",
    fetchFn: () =>
      Promise.resolve(
        new Response(
          `<ListBucketResult><IsTruncated>false</IsTruncated><Contents></Contents></ListBucketResult>`,
          { status: 200 },
        ),
      ),
  });
  assertEquals(await clienteSemTags.listarObjetos("aresta-serving", "perfil/"), [
    { chave: "", tamanhoBytes: 0, modificadoEm: "" },
  ]);

  const clienteErroHttp = new ClienteR2MigracaoSigV4({
    accountId: "acc999",
    accessKeyId: "ak",
    secretAccessKey: "sk",
    fetchFn: () => Promise.resolve(new Response("Erro interno", { status: 500 })),
  });
  await assertRejects(
    () => clienteErroHttp.listarObjetos("aresta-serving", "perfil/"),
    Error,
    "HTTP 500",
  );
  await assertRejects(
    () => clienteErroHttp.baixarObjeto("aresta-serving", "perfil/a.webp"),
    Error,
    "HTTP 500",
  );

  const clienteXmlInvalido = new ClienteR2MigracaoSigV4({
    accountId: "acc999",
    accessKeyId: "ak",
    secretAccessKey: "sk",
    fetchFn: () => Promise.resolve(new Response("<html>erro</html>", { status: 200 })),
  });
  await assertRejects(
    () => clienteXmlInvalido.listarObjetos("aresta-serving", "perfil/"),
    Error,
    "ListBucketResult",
  );

  const clienteTruncadoSemToken = new ClienteR2MigracaoSigV4({
    accountId: "acc999",
    accessKeyId: "ak",
    secretAccessKey: "sk",
    fetchFn: () =>
      Promise.resolve(
        new Response(
          `<ListBucketResult><IsTruncated>true</IsTruncated></ListBucketResult>`,
          { status: 200 },
        ),
      ),
  });
  await assertRejects(
    () => clienteTruncadoSemToken.listarObjetos("aresta-serving", "perfil/"),
    Error,
    "NextContinuationToken",
  );
});
