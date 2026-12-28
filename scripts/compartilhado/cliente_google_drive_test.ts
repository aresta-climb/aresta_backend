// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertRejects } from "@std/assert";
import http from "node:http";
import { calcularSha256Hex } from "../../supabase/functions/atualizar-dados-dinamicos/publicador_r2_sigv4.ts";
import { ClienteGoogleDriveOAuth } from "./cliente_google_drive.ts";

Deno.test("cliente_google_drive: renova OAuth2 com cache, usa trashed=false+mimeType, faz resumable multi-chunk 308->200, PATCH sem parents e valida sha256Checksum", async () => {
  let tokenChamadas = 0;
  let agoraMs = Date.parse("2026-12-26T06:00:00.000Z");
  const queriesList: string[] = [];
  const bodiesPatch: Record<string, unknown>[] = [];
  let seqId = 1;
  const itens = new Map<
    string,
    {
      id: string;
      name: string;
      mimeType: string;
      parent: string;
      trashed: boolean;
      bytes: Uint8Array;
      sha256: string;
    }
  >();
  const sessoes = new Map<
    string,
    {
      idExistente: string | null;
      name: string;
      parent: string;
      partes: Uint8Array[];
    }
  >();
  let modoShaCorrompido: string | null | "normal" = "normal";

  const servidor = http.createServer(async (req, res) => {
    res.setHeader("connection", "close");
    const pedacos: Uint8Array[] = [];
    for await (const c of req) pedacos.push(c as Uint8Array);
    const corpo = Buffer.concat(pedacos);
    const u = new URL(req.url ?? "/", "http://127.0.0.1");

    if (u.pathname === "/oauth2/token" && req.method === "POST") {
      tokenChamadas++;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          access_token: `tok_${tokenChamadas}`,
          expires_in: 3600,
          token_type: "Bearer",
        }),
      );
      return;
    }

    if (!u.pathname.startsWith("/upload/sessao/")) {
      assertEquals(req.headers.authorization, `Bearer tok_${tokenChamadas}`);
    }

    if (u.pathname === "/drive/v3/files" && req.method === "GET") {
      const q = u.searchParams.get("q") ?? "";
      queriesList.push(q);
      // Exige sempre filtro trashed = false
      assert(q.includes("trashed = false"), `Query sem trashed=false: ${q}`);
      const ehPasta = q.includes("mimeType = 'application/vnd.google-apps.folder'");
      const mNome = /name = '((?:\\.|[^'])*)'/.exec(q);
      const nomeBuscado = (mNome?.[1] ?? "").replace(/\\'/g, "'").replace(/\\\\/g, "\\");
      const mPai = /'([^']+)' in parents/.exec(q);
      const paiBuscado = mPai?.[1] ?? "root";
      const encontrados = [...itens.values()].filter(
        (it) =>
          !it.trashed &&
          it.name === nomeBuscado &&
          it.parent === paiBuscado &&
          (ehPasta
            ? it.mimeType === "application/vnd.google-apps.folder"
            : it.mimeType !== "application/vnd.google-apps.folder"),
      );
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          files: encontrados.map((f) => ({
            id: f.id,
            name: f.name,
            size: String(f.bytes.byteLength),
            sha256Checksum: f.sha256,
          })),
        }),
      );
      return;
    }

    if (u.pathname === "/drive/v3/files" && req.method === "POST") {
      const body = JSON.parse(corpo.toString("utf-8"));
      const id = `id_${seqId++}`;
      itens.set(id, {
        id,
        name: body.name,
        mimeType: body.mimeType,
        parent: body.parents?.[0] ?? "root",
        trashed: false,
        bytes: new Uint8Array(0),
        sha256: "",
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id, name: body.name }));
      return;
    }

    if (
      u.pathname === "/upload/drive/v3/files" &&
      req.method === "POST" &&
      u.searchParams.get("uploadType") === "resumable"
    ) {
      const body = JSON.parse(corpo.toString("utf-8"));
      const sid = `sess_${seqId++}`;
      sessoes.set(sid, {
        idExistente: null,
        name: body.name,
        parent: body.parents?.[0] ?? "root",
        partes: [],
      });
      const baseLocal = `http://127.0.0.1:${
        (servidor.address() as { port: number }).port
      }`;
      res.writeHead(200, { location: `${baseLocal}/upload/sessao/${sid}` }).end();
      return;
    }

    if (
      u.pathname.startsWith("/upload/drive/v3/files/") &&
      req.method === "PATCH" &&
      u.searchParams.get("uploadType") === "resumable"
    ) {
      const fileId = u.pathname.split("/").pop()!;
      const body = JSON.parse(corpo.toString("utf-8"));
      // Drive API v3 proíbe parents no PATCH!
      assertEquals("parents" in body, false);
      bodiesPatch.push(body);
      const existente = itens.get(fileId)!;
      const sid = `sess_${seqId++}`;
      sessoes.set(sid, {
        idExistente: fileId,
        name: body.name ?? existente.name,
        parent: existente.parent,
        partes: [],
      });
      const baseLocal = `http://127.0.0.1:${
        (servidor.address() as { port: number }).port
      }`;
      res.writeHead(200, { location: `${baseLocal}/upload/sessao/${sid}` }).end();
      return;
    }

    if (u.pathname.startsWith("/upload/sessao/") && req.method === "PUT") {
      const sid = u.pathname.split("/").pop()!;
      const sessao = sessoes.get(sid)!;
      sessao.partes.push(new Uint8Array(corpo));
      const cr = String(req.headers["content-range"] ?? "");
      const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(cr);
      const fim = m ? Number(m[2]) : 0;
      const total = m ? Number(m[3]) : 0;
      if (total > 0 && fim + 1 < total) {
        res.writeHead(308, { range: `bytes=0-${fim}` }).end();
        return;
      }
      const combinado = Buffer.concat(sessao.partes);
      const shaReal = await calcularSha256Hex(new Uint8Array(combinado));
      const shaRetornado = modoShaCorrompido === "normal"
        ? shaReal
        : modoShaCorrompido;
      const id = sessao.idExistente ?? `id_${seqId++}`;
      itens.set(id, {
        id,
        name: sessao.name,
        mimeType: "application/x-tar",
        parent: sessao.parent,
        trashed: false,
        bytes: new Uint8Array(combinado),
        sha256: shaReal,
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id,
          name: sessao.name,
          size: String(combinado.byteLength),
          ...(shaRetornado !== null ? { sha256Checksum: shaRetornado } : {}),
        }),
      );
      return;
    }

    res.writeHead(404).end();
  });

  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${
    (servidor.address() as { port: number }).port
  }`;

  try {
    const cliente = new ClienteGoogleDriveOAuth({
      clientId: "cid",
      clientSecret: "SEGREDO_SENSIVEL_123",
      refreshToken: "REFRESH_SENSIVEL_456",
      urlTokenOAuth: `${base}/oauth2/token`,
      urlBaseApi: `${base}/drive/v3`,
      urlBaseUpload: `${base}/upload/drive/v3`,
      tamanhoBlocoBytes: 256 * 1024, // 256 KiB para exercitar 308 multi-chunk!
      relogio: () => new Date(agoraMs),
    });

    const raiz = await cliente.criarPastaRaiz("aresta-clima-historico");
    const raizRepetida = await cliente.criarPastaRaiz("aresta-clima-historico");
    assertEquals(raizRepetida.id, raiz.id);
    const pastaMes = await cliente.garantirPasta(raiz.id, [
      "v2",
      "ano=2026",
      "mes=12",
    ]);
    assertEquals(tokenChamadas, 1);

    // Upload de arquivo vazio (0 bytes)
    const shaVazio = await calcularSha256Hex(new Uint8Array(0));
    const metaVazio = await cliente.enviarArquivoResumable({
      pastaPaiId: pastaMes,
      nomeArquivo: "vazio.bin",
      contentType: "application/octet-stream",
      bytes: new Uint8Array(0),
      sha256Esperado: shaVazio,
    });
    assertEquals(metaVazio.tamanhoBytes, 0);

    // Upload multi-chunk (> 256 KiB -> recebe 308 e depois 200)
    const grande = new Uint8Array(300 * 1024);
    for (let i = 0; i < grande.length; i++) grande[i] = i & 0xff;
    const shaGrande = await calcularSha256Hex(grande);
    const meta1 = await cliente.enviarArquivoResumable({
      pastaPaiId: pastaMes,
      nomeArquivo: "previsoes_2026-12-10.tar",
      contentType: "application/x-tar",
      bytes: grande,
      sha256Esperado: shaGrande,
    });
    assertEquals(meta1.sha256Checksum, shaGrande);

    // Idempotência: mesmo SHA-256 não sobe de novo
    const metaSkip = await cliente.enviarArquivoResumable({
      pastaPaiId: pastaMes,
      nomeArquivo: "previsoes_2026-12-10.tar",
      contentType: "application/x-tar",
      bytes: grande,
      sha256Esperado: shaGrande,
    });
    assertEquals(metaSkip.id, meta1.id);

    // PATCH in-place sem parents quando SHA-256 muda
    const menor = new TextEncoder().encode("atualizado");
    const shaMenor = await calcularSha256Hex(menor);
    const metaPatch = await cliente.enviarArquivoResumable({
      pastaPaiId: pastaMes,
      nomeArquivo: "previsoes_2026-12-10.tar",
      contentType: "application/x-tar",
      bytes: menor,
      sha256Esperado: shaMenor,
    });
    assertEquals(metaPatch.id, meta1.id);
    assertEquals(bodiesPatch.length, 1);

    // Renovação automática do token ao atingir exp - 60s
    agoraMs += 3550 * 1000;
    const pastaExistente = await cliente.garantirPasta(raiz.id, ["v2"]);
    assert(pastaExistente.length > 0);
    assertEquals(tokenChamadas, 2);

    // Fail-Fast em sha256Checksum divergente ou ausente
    modoShaCorrompido = "f".repeat(64);
    await assertRejects(
      () =>
        cliente.enviarArquivoResumable({
          pastaPaiId: pastaMes,
          nomeArquivo: "corrompido.tar",
          contentType: "application/x-tar",
          bytes: menor,
          sha256Esperado: shaMenor,
        }),
      Error,
      "SHA-256",
    );

    modoShaCorrompido = null;
    await assertRejects(
      () =>
        cliente.enviarArquivoResumable({
          pastaPaiId: pastaMes,
          nomeArquivo: "sem_sha.tar",
          contentType: "application/x-tar",
          bytes: menor,
          sha256Esperado: shaMenor,
        }),
      Error,
      "sha256Checksum",
    );

    // Fail-Fast em duplicata ativa homônima e escape de aspas simples em query q
    itens.set("dup_1", {
      id: "dup_1",
      name: "o'clock.tar",
      mimeType: "application/x-tar",
      parent: pastaMes,
      trashed: false,
      bytes: menor,
      sha256: shaMenor,
    });
    itens.set("dup_2", {
      id: "dup_2",
      name: "o'clock.tar",
      mimeType: "application/x-tar",
      parent: pastaMes,
      trashed: false,
      bytes: menor,
      sha256: shaMenor,
    });
    await assertRejects(
      () => cliente.buscarArquivoPorNome(pastaMes, "o'clock.tar"),
      Error,
      "duplicados",
    );
    assert(queriesList.some((q) => q.includes("o\\'clock.tar")));
  } finally {
    servidor.closeAllConnections?.();
    servidor.close();
  }
});

Deno.test("cliente_google_drive: falha Fail-Fast em credenciais vazias ou erro OAuth 401 sem vazar segredos", async () => {
  let falhouCtor = false;
  try {
    new ClienteGoogleDriveOAuth({
      clientId: "",
      clientSecret: "s",
      refreshToken: "r",
    });
  } catch {
    falhouCtor = true;
  }
  assert(falhouCtor);

  const servidor = http.createServer(async (req, res) => {
    res.setHeader("connection", "close");
    for await (const _ of req) { /* drena */ }
    res.writeHead(401).end('{"error":"invalid_grant"}');
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${
    (servidor.address() as { port: number }).port
  }`;

  try {
    const cliente = new ClienteGoogleDriveOAuth({
      clientId: "cid",
      clientSecret: "SEGREDO_QUE_NAO_VAZA",
      refreshToken: "TOKEN_QUE_NAO_VAZA",
      urlTokenOAuth: `${base}/oauth2/token`,
      urlBaseApi: `${base}/drive/v3`,
      urlBaseUpload: `${base}/upload/drive/v3`,
    });
    let msgErro = "";
    try {
      await cliente.criarPastaRaiz("aresta-clima-historico");
    } catch (e) {
      msgErro = e instanceof Error ? e.message : String(e);
    }
    assert(msgErro.includes("401"));
    assert(!msgErro.includes("SEGREDO_QUE_NAO_VAZA"));
    assert(!msgErro.includes("TOKEN_QUE_NAO_VAZA"));
  } finally {
    servidor.closeAllConnections?.();
    servidor.close();
  }
});

Deno.test("cliente_google_drive: falha Fail-Fast em respostas HTTP/JSON anômalas (OAuth sem token, list 500, criarPasta 500, resumable sem Location, PUT 500, metadado sem id)", async () => {
  type ModoErro =
    | "oauth_sem_token"
    | "list_500"
    | "list_sem_id"
    | "criar_pasta_500"
    | "resumable_500"
    | "resumable_sem_location"
    | "put_500";
  let modo: ModoErro = "oauth_sem_token";

  const servidor = http.createServer(async (req, res) => {
    res.setHeader("connection", "close");
    for await (const _ of req) { /* drena */ }
    const u = new URL(req.url ?? "/", "http://127.0.0.1");

    if (u.pathname === "/oauth2/token") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify(
          modo === "oauth_sem_token"
            ? { expires_in: 0 }
            : { access_token: "tok_err", expires_in: 3600 },
        ),
      );
      return;
    }

    if (u.pathname === "/drive/v3/files" && req.method === "GET") {
      if (modo === "list_500") {
        res.writeHead(500).end("list err");
        return;
      }
      if (modo === "list_sem_id") {
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({ files: [{ name: "sem_id.tar" }] }),
        );
        return;
      }
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({ files: [] }),
      );
      return;
    }

    if (u.pathname === "/drive/v3/files" && req.method === "POST") {
      res.writeHead(500).end("mkdir err");
      return;
    }

    if (u.pathname === "/upload/drive/v3/files" && req.method === "POST") {
      if (modo === "resumable_500") {
        res.writeHead(500).end("start err");
        return;
      }
      if (modo === "resumable_sem_location") {
        res.writeHead(200).end();
        return;
      }
      const baseLocal = `http://127.0.0.1:${
        (servidor.address() as { port: number }).port
      }`;
      res.writeHead(200, { location: `${baseLocal}/upload/sessao/s1` }).end();
      return;
    }

    if (u.pathname.startsWith("/upload/sessao/") && req.method === "PUT") {
      res.writeHead(500).end("put err");
      return;
    }

    res.writeHead(404).end();
  });

  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${
    (servidor.address() as { port: number }).port
  }`;

  try {
    const novoCliente = () =>
      new ClienteGoogleDriveOAuth({
        clientId: "cid",
        clientSecret: "csec",
        refreshToken: "rtok",
        urlTokenOAuth: `${base}/oauth2/token`,
        urlBaseApi: `${base}/drive/v3`,
        urlBaseUpload: `${base}/upload/drive/v3`,
      });

    modo = "oauth_sem_token";
    await assertRejects(
      () => novoCliente().criarPastaRaiz("raiz"),
      Error,
      "access_token",
    );

    modo = "list_500";
    await assertRejects(
      () => novoCliente().buscarArquivoPorNome("p1", "a.tar"),
      Error,
      "HTTP 500",
    );

    modo = "list_sem_id";
    await assertRejects(
      () => novoCliente().buscarArquivoPorNome("p1", "sem_id.tar"),
      Error,
      "sem id ou name",
    );

    modo = "criar_pasta_500";
    await assertRejects(
      () => novoCliente().criarPastaRaiz("raiz"),
      Error,
      "HTTP 500",
    );

    const bytes = new Uint8Array([1, 2, 3]);
    const sha = await calcularSha256Hex(bytes);

    modo = "resumable_500";
    await assertRejects(
      () =>
        novoCliente().enviarArquivoResumable({
          pastaPaiId: "p1",
          nomeArquivo: "a.tar",
          contentType: "application/x-tar",
          bytes,
          sha256Esperado: sha,
        }),
      Error,
      "HTTP 500",
    );

    modo = "resumable_sem_location";
    await assertRejects(
      () =>
        novoCliente().enviarArquivoResumable({
          pastaPaiId: "p1",
          nomeArquivo: "a.tar",
          contentType: "application/x-tar",
          bytes,
          sha256Esperado: sha,
        }),
      Error,
      "Location",
    );

    modo = "put_500";
    await assertRejects(
      () =>
        novoCliente().enviarArquivoResumable({
          pastaPaiId: "p1",
          nomeArquivo: "a.tar",
          contentType: "application/x-tar",
          bytes,
          sha256Esperado: sha,
        }),
      Error,
      "HTTP 500",
    );
  } finally {
    servidor.closeAllConnections?.();
    servidor.close();
  }
});

Deno.test("cliente_google_drive: lista paginado via nextPageToken, baixa com Accept-Encoding identity, move entre pastas e exclui definitivamente sem Lixeira", async () => {
  const fieldsRecebidos: string[] = [];
  const acceptEncodingRecebidos: Array<string | undefined> = [];
  const operacoes: string[] = [];
  const bytesOriginais = new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 1, 2, 3, 4]);
  const sha = await calcularSha256Hex(bytesOriginais);
  let modoErro: "nenhum" | "list_500" | "get_404" | "patch_500" | "delete_500" =
    "nenhum";

  const servidor = http.createServer(async (req, res) => {
    res.setHeader("connection", "close");
    for await (const _ of req) { /* drena */ }
    const u = new URL(req.url ?? "/", "http://127.0.0.1");

    if (u.pathname === "/oauth2/token" && req.method === "POST") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ access_token: "tok_ext", expires_in: 3600 }));
      return;
    }

    if (u.pathname === "/drive/v3/files" && req.method === "GET") {
      if (modoErro === "list_500") {
        res.writeHead(500).end("erro lista");
        return;
      }
      fieldsRecebidos.push(u.searchParams.get("fields") ?? "");
      const q = u.searchParams.get("q") ?? "";
      assert(q.includes("trashed = false"));
      assert(q.includes("mimeType != 'application/vnd.google-apps.folder'"));
      const pageToken = u.searchParams.get("pageToken");
      res.writeHead(200, { "content-type": "application/json" });
      if (!pageToken) {
        res.end(
          JSON.stringify({
            nextPageToken: "pag_2",
            files: [{
              id: "f1",
              name: "a.age",
              size: "8",
              sha256Checksum: sha,
            }],
          }),
        );
      } else {
        assertEquals(pageToken, "pag_2");
        res.end(
          JSON.stringify({
            files: [{
              id: "f2",
              name: "b.age",
              size: "16",
              sha256Checksum: sha,
            }],
          }),
        );
      }
      return;
    }

    if (
      u.pathname === "/drive/v3/files/f1" && req.method === "GET" &&
      u.searchParams.get("alt") === "media"
    ) {
      acceptEncodingRecebidos.push(
        typeof req.headers["accept-encoding"] === "string"
          ? req.headers["accept-encoding"]
          : undefined,
      );
      if (modoErro === "get_404") {
        res.writeHead(404).end("nao encontrado");
        return;
      }
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end(bytesOriginais);
      return;
    }

    if (u.pathname === "/drive/v3/files/f1" && req.method === "PATCH") {
      if (modoErro === "patch_500") {
        res.writeHead(500).end("erro patch");
        return;
      }
      operacoes.push(
        `PATCH:${u.searchParams.get("removeParents")}->${
          u.searchParams.get("addParents")
        }`,
      );
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "f1", parents: ["pasta_quarentena"] }));
      return;
    }

    if (u.pathname === "/drive/v3/files/f1" && req.method === "DELETE") {
      if (modoErro === "delete_500") {
        res.writeHead(500).end("erro delete");
        return;
      }
      operacoes.push("DELETE:f1");
      res.writeHead(204).end();
      return;
    }

    res.writeHead(404).end();
  });

  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${
    (servidor.address() as { port: number }).port
  }`;

  try {
    // Mensagem de erro de credenciais não acopla variável específica do Data Lake
    let msgCred = "";
    try {
      new ClienteGoogleDriveOAuth({
        clientId: "",
        clientSecret: "s",
        refreshToken: "r",
      });
    } catch (e) {
      msgCred = e instanceof Error ? e.message : String(e);
    }
    assert(!msgCred.includes("GOOGLE_DRIVE_CLIENT_ID"));

    const drive = new ClienteGoogleDriveOAuth({
      clientId: "cid",
      clientSecret: "csec",
      refreshToken: "rt",
      urlTokenOAuth: `${base}/oauth2/token`,
      urlBaseApi: `${base}/drive/v3`,
      urlBaseUpload: `${base}/upload/drive/v3`,
    });

    const listados = await drive.listarArquivosEmPasta("pasta_ativos");
    assertEquals(listados.map((f) => f.id), ["f1", "f2"]);
    assertEquals(fieldsRecebidos.length, 2);
    assert(fieldsRecebidos.every((f) => f.includes("nextPageToken")));

    const baixados = await drive.baixarArquivo("f1");
    assertEquals(baixados, bytesOriginais);
    assertEquals(acceptEncodingRecebidos, ["identity"]);

    await drive.moverArquivo("f1", "pasta_ativos", "pasta_quarentena");
    await drive.excluirArquivoDefinitivamente("f1");
    assertEquals(operacoes, [
      "PATCH:pasta_ativos->pasta_quarentena",
      "DELETE:f1",
    ]);

    // Validações Fail-Fast de parâmetros vazios e erros HTTP
    await assertRejects(() => drive.listarArquivosEmPasta(" "), Error);
    await assertRejects(() => drive.baixarArquivo(""), Error);
    await assertRejects(() => drive.moverArquivo("", "a", "b"), Error);
    await assertRejects(() => drive.excluirArquivoDefinitivamente(" "), Error);

    modoErro = "list_500";
    await assertRejects(
      () => drive.listarArquivosEmPasta("pasta_ativos"),
      Error,
      "HTTP 500",
    );
    modoErro = "get_404";
    await assertRejects(() => drive.baixarArquivo("f1"), Error, "HTTP 404");
    modoErro = "patch_500";
    await assertRejects(
      () => drive.moverArquivo("f1", "pasta_ativos", "pasta_quarentena"),
      Error,
      "HTTP 500",
    );
    modoErro = "delete_500";
    await assertRejects(
      () => drive.excluirArquivoDefinitivamente("f1"),
      Error,
      "HTTP 500",
    );
  } finally {
    servidor.closeAllConnections?.();
    servidor.close();
  }
});
