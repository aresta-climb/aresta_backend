// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertRejects } from "@std/assert";
import http from "node:http";
import {
  ClienteStorageSupabaseHttp,
  resolverChaveSecretaSupabase,
} from "./cliente_storage_supabase.ts";

Deno.test("cliente_storage_supabase: resolve sb_secret_* via Management API sem fallback service_role e rejeita chave legada", async () => {
  let modo: "ok" | "sem_secret" | "jwt_legado" | "http_401" = "ok";

  const servidor = http.createServer((req, res) => {
    res.setHeader("connection", "close");
    assertEquals(req.headers.authorization, "Bearer sbp_token_mgmt");
    if (modo === "http_401") {
      res.writeHead(401).end("unauthorized");
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    if (modo === "ok") {
      res.end(
        JSON.stringify([
          { name: "service_role", type: "legacy", api_key: "eyJ.legado" },
          { name: "default", type: "publishable", api_key: "sb_publishable_123" },
          { name: "default", type: "secret", api_key: "sb_secret_chave_moderna_123" },
        ]),
      );
      return;
    }
    if (modo === "sem_secret") {
      res.end(
        JSON.stringify([
          { name: "service_role", type: "legacy", api_key: "eyJ.legado" },
        ]),
      );
      return;
    }
    res.end(
      JSON.stringify([
        { name: "default", type: "secret", api_key: "eyJ_formato_invalido" },
      ]),
    );
  });

  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${
    (servidor.address() as { port: number }).port
  }`;

  try {
    const chave = await resolverChaveSecretaSupabase({
      accessToken: "sbp_token_mgmt",
      projectId: "proj-1",
      urlManagementApi: base,
    });
    assertEquals(chave, "sb_secret_chave_moderna_123");

    modo = "sem_secret";
    await assertRejects(
      () =>
        resolverChaveSecretaSupabase({
          accessToken: "sbp_token_mgmt",
          projectId: "proj-1",
          urlManagementApi: base,
        }),
      Error,
      "sb_secret_",
    );

    modo = "jwt_legado";
    await assertRejects(
      () =>
        resolverChaveSecretaSupabase({
          accessToken: "sbp_token_mgmt",
          projectId: "proj-1",
          urlManagementApi: base,
        }),
      Error,
      "sb_secret_",
    );

    modo = "http_401";
    await assertRejects(
      () =>
        resolverChaveSecretaSupabase({
          accessToken: "sbp_token_mgmt",
          projectId: "proj-1",
          urlManagementApi: base,
        }),
      Error,
      "HTTP 401",
    );

    await assertRejects(
      () =>
        resolverChaveSecretaSupabase({
          accessToken: "",
          projectId: "proj-1",
          urlManagementApi: base,
        }),
      Error,
    );
  } finally {
    servidor.closeAllConnections?.();
    servidor.close();
  }
});

Deno.test("cliente_storage_supabase: lista recursivamente com sortBy+paginação+metadata.eTag, envia apikey+Authorization, baixa com identity (404->null) e faz upload x-upsert", async () => {
  const bodiesList: Record<string, unknown>[] = [];
  const objetos = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const bytesPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2]);
  objetos.set("2026/a.png", { bytes: bytesPng, contentType: "image/png" });
  let modoErro:
    | "nenhum"
    | "list_500"
    | "get_500"
    | "get_400_not_found"
    | "get_400_status_404"
    | "get_400_erro_not_found"
    | "get_400_invalido_json"
    | "get_400_texto"
    | "get_400_nulo"
    | "upload_415" = "nenhum";

  const servidor = http.createServer(async (req, res) => {
    res.setHeader("connection", "close");
    const pedacos: Uint8Array[] = [];
    for await (const c of req) pedacos.push(c as Uint8Array);
    const corpo = Buffer.concat(pedacos);
    const u = new URL(req.url ?? "/", "http://127.0.0.1");

    // Toda chamada /storage/v1/ DEVE enviar ambos apikey e Authorization: Bearer sb_secret_*
    assertEquals(req.headers.apikey, "sb_secret_storage_teste");
    assertEquals(req.headers.authorization, "Bearer sb_secret_storage_teste");

    if (
      req.method === "POST" &&
      u.pathname === "/storage/v1/object/list/feedback_anexos"
    ) {
      if (modoErro === "list_500") {
        res.writeHead(500).end("erro lista");
        return;
      }
      const body = JSON.parse(corpo.toString("utf-8"));
      bodiesList.push(body);
      assertEquals(body.sortBy, { column: "name", order: "asc" });
      res.writeHead(200, { "content-type": "application/json" });
      if (body.prefix === "" && body.offset === 0) {
        // Página cheia (limit=2): 1 pasta + 1 arquivo na raiz
        res.end(
          JSON.stringify([
            { id: null, name: "2026" },
            {
              id: "obj-root-1",
              name: "raiz.webp",
              updated_at: "2026-12-27T10:00:00Z",
              metadata: { size: 42, eTag: '"etag-raiz"' },
            },
          ]),
        );
        return;
      }
      if (body.prefix === "" && body.offset === 2) {
        res.end(JSON.stringify([]));
        return;
      }
      if (body.prefix === "2026" && body.offset === 0) {
        res.end(
          JSON.stringify([
            { id: "ignorar-sem-nome", name: "" },
            {
              id: "obj-sub-1",
              name: "a.png",
              updated_at: "2026-12-28T01:00:00Z",
              metadata: { size: 6, eTag: '"etag-sub"' },
            },
            {
              id: "obj-sub-2",
              name: "b.bin",
              metadata: null,
            },
          ]),
        );
        return;
      }
      res.end(JSON.stringify([]));
      return;
    }

    if (
      req.method === "GET" &&
      u.pathname.startsWith("/storage/v1/object/feedback_anexos/")
    ) {
      assertEquals(req.headers["accept-encoding"], "identity");
      if (modoErro === "get_500") {
        res.writeHead(500).end("erro get");
        return;
      }
      if (modoErro === "get_400_not_found") {
        res.writeHead(400, { "content-type": "application/json" }).end(
          JSON.stringify({
            statusCode: "404",
            error: "not_found",
            message: "Object not found",
          }),
        );
        return;
      }
      if (modoErro === "get_400_status_404") {
        res.writeHead(400, { "content-type": "application/json" }).end(
          JSON.stringify({ statusCode: "404" }),
        );
        return;
      }
      if (modoErro === "get_400_erro_not_found") {
        res.writeHead(400, { "content-type": "application/json" }).end(
          JSON.stringify({ error: "not_found" }),
        );
        return;
      }
      if (modoErro === "get_400_invalido_json") {
        res.writeHead(400, { "content-type": "application/json" }).end(
          JSON.stringify({ statusCode: "400", error: "invalid_key" }),
        );
        return;
      }
      if (modoErro === "get_400_texto") {
        res.writeHead(400, { "content-type": "text/plain" }).end("bad request");
        return;
      }
      if (modoErro === "get_400_nulo") {
        res.writeHead(400, { "content-type": "application/json" }).end("null");
        return;
      }
      const chave = decodeURIComponent(
        u.pathname.slice("/storage/v1/object/feedback_anexos/".length),
      );
      const item = objetos.get(chave);
      if (!item) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { "content-type": item.contentType });
      res.end(item.bytes);
      return;
    }

    if (
      req.method === "POST" &&
      u.pathname.startsWith("/storage/v1/object/feedback_anexos/")
    ) {
      if (modoErro === "upload_415") {
        res.writeHead(415).end("mime proibido");
        return;
      }
      assertEquals(req.headers["x-upsert"], "true");
      const chave = decodeURIComponent(
        u.pathname.slice("/storage/v1/object/feedback_anexos/".length),
      );
      objetos.set(chave, {
        bytes: new Uint8Array(corpo),
        contentType: String(req.headers["content-type"] ?? ""),
      });
      res.writeHead(200, { "content-type": "application/json" }).end("{}");
      return;
    }

    res.writeHead(404).end();
  });

  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${
    (servidor.address() as { port: number }).port
  }`;

  try {
    // Rejeita URL inválida ou chave JWT legada no construtor
    let rejeitouLegada = false;
    try {
      new ClienteStorageSupabaseHttp({
        urlSupabase: base,
        chaveSecreta: "eyJ_jwt_legado",
      });
    } catch {
      rejeitouLegada = true;
    }
    assert(rejeitouLegada);

    let rejeitouUrl = false;
    try {
      new ClienteStorageSupabaseHttp({
        urlSupabase: "ftp://invalido",
        chaveSecreta: "sb_secret_ok",
      });
    } catch {
      rejeitouUrl = true;
    }
    assert(rejeitouUrl);

    const cliente = new ClienteStorageSupabaseHttp({
      urlSupabase: base,
      chaveSecreta: "sb_secret_storage_teste",
      limitePagina: 2,
    });

    const listados = await cliente.listarObjetos("feedback_anexos");
    assertEquals(listados, [
      {
        chave: "2026/a.png",
        tamanhoBytes: 6,
        etag: '"etag-sub"',
        atualizadoEm: "2026-12-28T01:00:00Z",
      },
      {
        chave: "2026/b.bin",
        tamanhoBytes: 0,
        etag: "",
        atualizadoEm: "",
      },
      {
        chave: "raiz.webp",
        tamanhoBytes: 42,
        etag: '"etag-raiz"',
        atualizadoEm: "2026-12-27T10:00:00Z",
      },
    ]);
    assertEquals(bodiesList.length, 4);

    assertEquals(await cliente.baixarObjeto("feedback_anexos", "2026/a.png"), bytesPng);
    assertEquals(await cliente.baixarObjeto("feedback_anexos", "ausente.png"), null);

    const novoPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9]);
    await cliente.enviarObjeto("feedback_anexos", "2026/restaurado.png", novoPng, "image/png");
    assertEquals(
      await cliente.baixarObjeto("feedback_anexos", "2026/restaurado.png"),
      novoPng,
    );

    await assertRejects(
      () => cliente.enviarObjeto("feedback_anexos", "a.png", novoPng, " "),
      Error,
      "contentType",
    );

    modoErro = "get_400_not_found";
    assertEquals(
      await cliente.baixarObjeto("feedback_anexos", "2026/a.png"),
      null,
    );
    modoErro = "get_400_status_404";
    assertEquals(
      await cliente.baixarObjeto("feedback_anexos", "2026/a.png"),
      null,
    );
    modoErro = "get_400_erro_not_found";
    assertEquals(
      await cliente.baixarObjeto("feedback_anexos", "2026/a.png"),
      null,
    );
    modoErro = "get_400_invalido_json";
    await assertRejects(
      () => cliente.baixarObjeto("feedback_anexos", "2026/a.png"),
      Error,
      "HTTP 400",
    );
    modoErro = "get_400_texto";
    await assertRejects(
      () => cliente.baixarObjeto("feedback_anexos", "2026/a.png"),
      Error,
      "HTTP 400",
    );
    modoErro = "get_400_nulo";
    await assertRejects(
      () => cliente.baixarObjeto("feedback_anexos", "2026/a.png"),
      Error,
      "HTTP 400",
    );
    modoErro = "nenhum";

    modoErro = "list_500";
    await assertRejects(() => cliente.listarObjetos("feedback_anexos"), Error, "HTTP 500");
    modoErro = "get_500";
    await assertRejects(
      () => cliente.baixarObjeto("feedback_anexos", "2026/a.png"),
      Error,
      "HTTP 500",
    );
    modoErro = "upload_415";
    await assertRejects(
      () => cliente.enviarObjeto("feedback_anexos", "2026/a.png", novoPng, "image/png"),
      Error,
      "HTTP 415",
    );
  } finally {
    servidor.closeAllConnections?.();
    servidor.close();
  }
});
