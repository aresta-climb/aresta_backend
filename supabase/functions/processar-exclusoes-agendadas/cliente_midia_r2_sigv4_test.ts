// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  assertEquals,
  assertMatch,
  assertRejects,
  assertThrows,
} from "@std/assert";
import {
  ClienteMidiaR2SigV4,
  analisarRespostaListObjectsV2Xml,
} from "./cliente_midia_r2_sigv4.ts";

Deno.test("ClienteMidiaR2SigV4: valida Fail-Fast credenciais e nome de bucket obrigatórios", () => {
  assertThrows(
    () =>
      new ClienteMidiaR2SigV4({
        accountId: "   ",
        accessKeyId: "ak",
        secretAccessKey: "sk",
      }),
    Error,
    "Credenciais R2 incompletas",
  );
  assertThrows(
    () =>
      new ClienteMidiaR2SigV4({
        accountId: "acc",
        accessKeyId: "",
        secretAccessKey: "sk",
      }),
    Error,
    "Credenciais R2 incompletas",
  );
  assertThrows(
    () =>
      new ClienteMidiaR2SigV4({
        accountId: "acc",
        accessKeyId: "ak",
        secretAccessKey: "sk",
        bucket: "   ",
      }),
    Error,
    "Credenciais R2 incompletas",
  );
});

Deno.test("analisarRespostaListObjectsV2Xml: decodifica entidades XML, paginação e falha em XML inválido ou sem token", () => {
  const xmlPaginado = `<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
  <IsTruncated>true</IsTruncated>
  <NextContinuationToken>tok&amp;1</NextContinuationToken>
  <Contents><Key>hv7YWgTBQGyWOX/a&amp;b&lt;c&gt;&quot;d&apos;.webp</Key></Contents>
</ListBucketResult>`;
  assertEquals(analisarRespostaListObjectsV2Xml(xmlPaginado), {
    chaves: [`hv7YWgTBQGyWOX/a&b<c>"d'.webp`],
    truncado: true,
    proximoToken: "tok&1",
  });

  assertThrows(
    () => analisarRespostaListObjectsV2Xml("<html>erro</html>"),
    Error,
    "XML inválida",
  );
  assertThrows(
    () =>
      analisarRespostaListObjectsV2Xml(
        "<ListBucketResult><IsTruncated>true</IsTruncated></ListBucketResult>",
      ),
    Error,
    "NextContinuationToken",
  );
});

Deno.test("ClienteMidiaR2SigV4: pagina ListObjectsV2 e remove objetos em aresta-perfil com assinatura AWS SigV4 via servidor HTTP local real", async () => {
  const objetos = new Set<string>([
    "hv7YWgTBQGyWOX/avatar.webp",
    "hv7YWgTBQGyWOX/extra.webp",
    "OUTRO123456789/avatar.webp",
  ]);
  const requisicoesRecebidas: Array<{
    metodo: string;
    caminho: string;
    query: string;
    auth: string;
    sha256: string;
    amzDate: string;
  }> = [];

  const ac = new AbortController();
  const servidor = Deno.serve(
    { port: 0, hostname: "127.0.0.1", signal: ac.signal, onListen: () => {} },
    (req) => {
      const url = new URL(req.url);
      const auth = req.headers.get("Authorization") ?? "";
      const sha256 = req.headers.get("x-amz-content-sha256") ?? "";
      const amzDate = req.headers.get("x-amz-date") ?? "";
      requisicoesRecebidas.push({
        metodo: req.method,
        caminho: url.pathname,
        query: url.search,
        auth,
        sha256,
        amzDate,
      });

      if (!auth.startsWith("AWS4-HMAC-SHA256 Credential=ak-teste/")) {
        return new Response("Assinatura ausente", { status: 403 });
      }

      if (req.method === "GET" && url.pathname === "/aresta-perfil") {
        const prefixo = url.searchParams.get("prefix") ?? "";
        const maxKeys = Number(url.searchParams.get("max-keys") ?? "1000");
        const token = url.searchParams.get("continuation-token");
        const correspondentes = [...objetos]
          .filter((k) => k.startsWith(prefixo))
          .sort();

        if (maxKeys === 1) {
          const itens = correspondentes.slice(0, 1)
            .map((k) => `<Contents><Key>${k}</Key></Contents>`)
            .join("");
          return new Response(
            `<ListBucketResult><IsTruncated>false</IsTruncated>${itens}</ListBucketResult>`,
            { status: 200, headers: { "Content-Type": "application/xml" } },
          );
        }

        const restantes = token
          ? correspondentes.filter((k) => k > token)
          : correspondentes;
        const fatia = restantes.slice(0, 1);
        const truncado = restantes.length > 1;
        const xmlItens = fatia
          .map((k) => `<Contents><Key>${k}</Key></Contents>`)
          .join("");
        const xmlToken = truncado
          ? `<NextContinuationToken>${fatia[0]}</NextContinuationToken>`
          : "";
        return new Response(
          `<ListBucketResult><IsTruncated>${truncado}</IsTruncated>${xmlToken}${xmlItens}</ListBucketResult>`,
          { status: 200, headers: { "Content-Type": "application/xml" } },
        );
      }

      if (req.method === "DELETE" && url.pathname.startsWith("/aresta-perfil/")) {
        const chave = decodeURIComponent(
          url.pathname.slice("/aresta-perfil/".length),
        );
        const existia = objetos.delete(chave);
        return new Response(null, { status: existia ? 204 : 404 });
      }

      return new Response("nao encontrado", { status: 404 });
    },
  );

  try {
    const datas = [
      new Date("2026-12-24T04:15:00.000Z"),
      new Date("2026-12-25T04:15:00.000Z"),
      new Date("2026-12-26T04:15:00.000Z"),
    ];
    let idxData = 0;

    const cliente = new ClienteMidiaR2SigV4({
      accountId: "conta-teste-r2",
      accessKeyId: "ak-teste",
      secretAccessKey: "sk-secreta-teste",
      urlEndpointSobrescrita: `http://127.0.0.1:${servidor.addr.port}`,
      relogio: () => datas[Math.min(idxData++, datas.length - 1)],
    });

    await cliente.verificarSaude();
    assertEquals(requisicoesRecebidas[0].query, "?list-type=2&max-keys=1");

    const resultado = await cliente.removerMidiaPerfil("hv7YWgTBQGyWOX");
    assertEquals(resultado, {
      autor_id_publico: "hv7YWgTBQGyWOX",
      arquivos_removidos: 2,
    });
    assertEquals(objetos.has("hv7YWgTBQGyWOX/avatar.webp"), false);
    assertEquals(objetos.has("hv7YWgTBQGyWOX/extra.webp"), false);
    assertEquals(objetos.has("OUTRO123456789/avatar.webp"), true);

    for (const r of requisicoesRecebidas) {
      assertMatch(
        r.auth,
        /^AWS4-HMAC-SHA256 Credential=ak-teste\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/,
      );
      assertEquals(
        r.sha256,
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      );
    }

    // Reexecução em pasta vazia é idempotente (0 arquivos removidos)
    const resultadoVazio = await cliente.removerMidiaPerfil("hv7YWgTBQGyWOX");
    assertEquals(resultadoVazio.arquivos_removidos, 0);
  } finally {
    ac.abort();
    await servidor.finished;
  }
});

Deno.test("ClienteMidiaR2SigV4: usa endpoint padrão da Cloudflare em aresta-perfil, aceita 404 em DeleteObject, bloqueia chave fora do prefixo e propaga falhas HTTP", async () => {
  const urlsCapturadas: string[] = [];
  const clientePadrao = new ClienteMidiaR2SigV4({
    accountId: "acc123",
    accessKeyId: "ak",
    secretAccessKey: "sk",
    fetchFn: (input, init) => {
      urlsCapturadas.push(String(input));
      if (init?.method === "GET") {
        return Promise.resolve(
          new Response(
            "<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>hv7YWgTBQGyWOX/sumiu.webp</Key></Contents></ListBucketResult>",
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    },
  });

  const res404 = await clientePadrao.removerMidiaPerfil("hv7YWgTBQGyWOX");
  assertEquals(res404.arquivos_removidos, 1);
  assertEquals(
    urlsCapturadas[0],
    "https://acc123.r2.cloudflarestorage.com/aresta-perfil?list-type=2&prefix=hv7YWgTBQGyWOX%2F",
  );
  assertEquals(
    urlsCapturadas[1],
    "https://acc123.r2.cloudflarestorage.com/aresta-perfil/hv7YWgTBQGyWOX/sumiu.webp",
  );

  // Defesa em profundidade: bloqueia chave fora do prefixo `{autor_id_publico}/`
  const clienteChaveFora = new ClienteMidiaR2SigV4({
    accountId: "acc123",
    accessKeyId: "ak",
    secretAccessKey: "sk",
    fetchFn: () =>
      Promise.resolve(
        new Response(
          "<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>OUTRO123456789/avatar.webp</Key></Contents></ListBucketResult>",
          { status: 200 },
        ),
      ),
  });
  await assertRejects(
    () => clienteChaveFora.removerMidiaPerfil("hv7YWgTBQGyWOX"),
    Error,
    "fora do prefixo autorizado",
  );

  // Erro HTTP em ListObjectsV2 (sem prefixo na raiz durante verificarSaude e com prefixo em removerMidiaPerfil)
  const clienteErroList = new ClienteMidiaR2SigV4({
    accountId: "acc123",
    accessKeyId: "ak",
    secretAccessKey: "sk",
    fetchFn: () => Promise.resolve(new Response("AccessDenied", { status: 403 })),
  });
  await assertRejects(() => clienteErroList.verificarSaude(), Error, "HTTP 403");
  await assertRejects(
    () => clienteErroList.removerMidiaPerfil("hv7YWgTBQGyWOX"),
    Error,
    "HTTP 403",
  );

  // Erro HTTP em DeleteObject
  const clienteErroDel = new ClienteMidiaR2SigV4({
    accountId: "acc123",
    accessKeyId: "ak",
    secretAccessKey: "sk",
    fetchFn: (_input, init) => {
      if (init?.method === "GET") {
        return Promise.resolve(
          new Response(
            "<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>hv7YWgTBQGyWOX/a.webp</Key></Contents></ListBucketResult>",
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response("InternalError", { status: 500 }));
    },
  });
  await assertRejects(
    () => clienteErroDel.removerMidiaPerfil("hv7YWgTBQGyWOX"),
    Error,
    "HTTP 500",
  );

  // Validação Fail-Fast de autor_id_publico inválido
  await assertRejects(
    () => clientePadrao.removerMidiaPerfil("invalido"),
    Error,
    "autor_id_publico",
  );
});
