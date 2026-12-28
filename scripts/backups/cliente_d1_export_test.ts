// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertRejects } from "@std/assert";
import http from "node:http";
import { DDL_COMPLETO as DDL_CATALOGO } from "../../aresta_api/sql/generated/ts/catalogo_d1_sql.ts";
import { DDL_COMPLETO as DDL_FIXALOG } from "../../aresta_api/sql/generated/ts/fixalog_d1_sql.ts";
import {
  ClienteD1ExportHttp,
  redigirUrlAssinada,
  TABELAS_CANONICAS_D1,
  validarDumpSqlD1ComSqlite,
} from "./cliente_d1_export.ts";

const SQL_CANONICO_COMPLETO = `${DDL_FIXALOG}\n\n${DDL_CATALOGO}\n`;

Deno.test("cliente_d1_export: executa polling via at_bookmark até complete, baixa signed_url e valida tabelas canônicas SQLite", async () => {
  const corposPost: Record<string, unknown>[] = [];
  const acceptEncodingDownload: Array<string | undefined> = [];
  const sqlBytes = new TextEncoder().encode(SQL_CANONICO_COMPLETO);
  let chamadasPost = 0;

  const servidor = http.createServer(async (req, res) => {
    res.setHeader("connection", "close");
    const pedacos: Uint8Array[] = [];
    for await (const c of req) pedacos.push(c as Uint8Array);
    const corpoTexto = Buffer.concat(pedacos).toString("utf-8");
    const u = new URL(req.url ?? "/", "http://127.0.0.1");

    if (
      req.method === "POST" &&
      u.pathname === "/client/v4/accounts/acc-1/d1/database/db-1/export"
    ) {
      assertEquals(req.headers.authorization, "Bearer tok-d1-teste");
      corposPost.push(JSON.parse(corpoTexto));
      chamadasPost++;
      res.writeHead(200, { "content-type": "application/json" });
      if (chamadasPost === 1) {
        res.end(
          JSON.stringify({
            success: true,
            result: {
              status: "active",
              at_bookmark: "bm-001",
            },
          }),
        );
      } else {
        const baseLocal = `http://127.0.0.1:${
          (servidor.address() as { port: number }).port
        }`;
        res.end(
          JSON.stringify({
            success: true,
            result: {
              status: "complete",
              result: {
                signed_url:
                  `${baseLocal}/download/export.sql?X-Amz-Signature=SEGREDO_ASSINADO`,
              },
            },
          }),
        );
      }
      return;
    }

    if (req.method === "GET" && u.pathname === "/download/export.sql") {
      acceptEncodingDownload.push(
        typeof req.headers["accept-encoding"] === "string"
          ? req.headers["accept-encoding"]
          : undefined,
      );
      res.writeHead(200, { "content-type": "application/sql" });
      res.end(sqlBytes);
      return;
    }

    res.writeHead(404).end();
  });

  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${
    (servidor.address() as { port: number }).port
  }`;

  try {
    const cliente = new ClienteD1ExportHttp({
      accountId: "acc-1",
      databaseId: "db-1",
      apiToken: "tok-d1-teste",
      urlBaseApi: `${base}/client/v4`,
      intervaloPollingMs: 1,
      aguardarFn: () => Promise.resolve(),
    });

    const baixado = await cliente.exportarBancoSql();
    assertEquals(baixado, sqlBytes);
    assertEquals(corposPost, [
      { output_format: "polling" },
      { output_format: "polling", current_bookmark: "bm-001" },
    ]);
    assertEquals(acceptEncodingDownload, ["identity"]);

    // Validação SQLite determinística via executor injetável recebe o DDL canônico completo
    let stdinRecebido = "";
    const tabelas = await validarDumpSqlD1ComSqlite(baixado, {
      executarComando: (cmd, args, entrada) => {
        assertEquals(cmd, "sqlite3");
        assertEquals(args, ["-bail", ":memory:"]);
        stdinRecebido = new TextDecoder().decode(entrada);
        return Promise.resolve({
          sucesso: true,
          codigo: 0,
          stdout: new TextEncoder().encode(
            `${TABELAS_CANONICAS_D1.join("\n")}\n`,
          ),
          stderr: new Uint8Array(0),
        });
      },
    });
    assert(stdinRecebido.includes("CREATE TABLE IF NOT EXISTS laudos_fixalog"));
    assert(stdinRecebido.includes("CREATE TABLE IF NOT EXISTS deltas_catalogo"));
    assertEquals(tabelas, [...TABELAS_CANONICAS_D1].sort());
  } finally {
    servidor.closeAllConnections?.();
    servidor.close();
  }
});

Deno.test("cliente_d1_export: falha Fail-Fast em credenciais vazias, erros de API/polling, download sem vazar signed_url e dump SQL inválido", async () => {
  assertEquals(
    redigirUrlAssinada("https://r2.example.com/dump.sql?X-Amz-Signature=SEGREDO"),
    "https://r2.example.com/dump.sql",
  );
  assertEquals(redigirUrlAssinada("nao-eh-url"), "[url-invalida]");

  let falhouCred = false;
  try {
    new ClienteD1ExportHttp({ accountId: "", databaseId: "db", apiToken: "t" });
  } catch {
    falhouCred = true;
  }
  assert(falhouCred);

  let modo:
    | "http_500"
    | "success_false"
    | "status_error"
    | "sem_bookmark"
    | "loop_eterno"
    | "sem_signed_url"
    | "download_403"
    | "download_vazio" = "http_500";

  const servidor = http.createServer(async (req, res) => {
    res.setHeader("connection", "close");
    for await (const _ of req) { /* drena */ }
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    const baseLocal = `http://127.0.0.1:${
      (servidor.address() as { port: number }).port
    }`;

    if (u.pathname.endsWith("/export")) {
      if (modo === "http_500") {
        res.writeHead(500).end("erro d1");
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      if (modo === "success_false") {
        res.end(
          JSON.stringify({
            success: false,
            errors: [{ message: "token invalido" }],
          }),
        );
        return;
      }
      if (modo === "status_error") {
        res.end(
          JSON.stringify({
            success: true,
            result: { status: "error", error: "export abortado" },
          }),
        );
        return;
      }
      if (modo === "sem_bookmark") {
        res.end(JSON.stringify({ success: true, result: { status: "active" } }));
        return;
      }
      if (modo === "loop_eterno") {
        res.end(
          JSON.stringify({
            success: true,
            result: { status: "active", at_bookmark: "bm-x" },
          }),
        );
        return;
      }
      if (modo === "sem_signed_url") {
        res.end(
          JSON.stringify({
            success: true,
            result: { status: "complete", result: {} },
          }),
        );
        return;
      }
      res.end(
        JSON.stringify({
          success: true,
          result: {
            status: "complete",
            result: {
              signed_url:
                `${baseLocal}/dl.sql?X-Amz-Signature=SEGREDO_NAO_VAZAR`,
            },
          },
        }),
      );
      return;
    }

    if (u.pathname === "/dl.sql") {
      if (modo === "download_403") {
        res.writeHead(403).end("assinatura expirada");
        return;
      }
      res.writeHead(200).end(new Uint8Array(0));
      return;
    }

    res.writeHead(404).end();
  });

  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${
    (servidor.address() as { port: number }).port
  }`;

  const criarCliente = (maxTentativasPolling = 2) =>
    new ClienteD1ExportHttp({
      accountId: "acc",
      databaseId: "db",
      apiToken: "tok",
      urlBaseApi: `${base}/client/v4`,
      maxTentativasPolling,
      aguardarFn: () => Promise.resolve(),
    });

  try {
    await assertRejects(() => criarCliente().exportarBancoSql(), Error, "HTTP 500");

    modo = "success_false";
    await assertRejects(
      () => criarCliente().exportarBancoSql(),
      Error,
      "token invalido",
    );

    modo = "status_error";
    await assertRejects(
      () => criarCliente().exportarBancoSql(),
      Error,
      "export abortado",
    );

    modo = "sem_bookmark";
    await assertRejects(
      () => criarCliente().exportarBancoSql(),
      Error,
      "at_bookmark",
    );

    modo = "loop_eterno";
    await assertRejects(
      () => criarCliente(2).exportarBancoSql(),
      Error,
      "limite",
    );

    modo = "sem_signed_url";
    await assertRejects(
      () => criarCliente().exportarBancoSql(),
      Error,
      "signed_url",
    );

    // Download 403 deve redigir query string assinada da URL
    modo = "download_403";
    let msgDownload = "";
    try {
      await criarCliente().exportarBancoSql();
    } catch (e) {
      msgDownload = e instanceof Error ? e.message : String(e);
    }
    assert(msgDownload.includes("HTTP 403"));
    assert(msgDownload.includes("/dl.sql"));
    assert(!msgDownload.includes("SEGREDO_NAO_VAZAR"));

    modo = "download_vazio";
    await assertRejects(
      () => criarCliente().exportarBancoSql(),
      Error,
      "vazio",
    );

    // Validação SQLite Fail-Fast: vazio, erro de sintaxe e tabela canônica ausente
    await assertRejects(
      () => validarDumpSqlD1ComSqlite(new Uint8Array(0)),
      Error,
      "vazio",
    );

    await assertRejects(
      () =>
        validarDumpSqlD1ComSqlite(new TextEncoder().encode("SQL QUEBRADO"), {
          executarComando: () =>
            Promise.resolve({
              sucesso: false,
              codigo: 1,
              stdout: new Uint8Array(0),
              stderr: new TextEncoder().encode("near SQL: syntax error"),
            }),
        }),
      Error,
      "syntax error",
    );

    await assertRejects(
      () =>
        validarDumpSqlD1ComSqlite(new TextEncoder().encode("SELECT 1;"), {
          executarComando: () =>
            Promise.resolve({
              sucesso: true,
              codigo: 0,
              stdout: new TextEncoder().encode("laudos_fixalog\n"),
              stderr: new Uint8Array(0),
            }),
        }),
      Error,
      "deltas_catalogo",
    );
  } finally {
    servidor.closeAllConnections?.();
    servidor.close();
  }
});
