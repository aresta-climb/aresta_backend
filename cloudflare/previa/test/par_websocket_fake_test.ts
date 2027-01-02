// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects, assertThrows } from "@std/assert";
import {
  criarAmbientePreviaFake,
  criarJwtSintaticoTeste,
  criarParWebSocketFake,
  WebSocketFake,
} from "./par_websocket_fake.ts";

Deno.test("WebSocketFake: registra mensagens enviadas, dispara listeners e rejeita escrita após fechamento", () => {
  const ws = new WebSocketFake();
  let fechadoCom: { code?: number; reason?: string } | null = null;
  ws.addEventListener("close", (ev) => {
    fechadoCom = ev as { code?: number; reason?: string };
  });

  ws.send("ola");
  assertEquals(ws.sent, ["ola"]);

  ws.close(1000, "fim");
  assertEquals(ws.closed, true);
  assertEquals(fechadoCom, { code: 1000, reason: "fim" });
  assertThrows(() => ws.send("depois"), Error, "Socket fechado");
});

Deno.test("criarParWebSocketFake: entrega mensagens bidirecionalmente e propaga evento close entre client e server", () => {
  const { clientSocket, serverSocket } = criarParWebSocketFake();
  const recebidosServer: string[] = [];
  const recebidosClient: string[] = [];
  let closes = 0;

  serverSocket.addEventListener("message", (e) => {
    recebidosServer.push(String((e as MessageEvent).data));
  });
  clientSocket.addEventListener("message", (e) => {
    recebidosClient.push(String((e as MessageEvent).data));
  });
  serverSocket.addEventListener("close", () => closes++);
  clientSocket.addEventListener("close", () => closes++);

  (serverSocket as unknown as { accept: () => void }).accept();
  clientSocket.send("ping");
  serverSocket.send("pong");
  assertEquals(recebidosServer, ["ping"]);
  assertEquals(recebidosClient, ["pong"]);

  clientSocket.close(1000, "cliente saiu");
  assertEquals(closes, 2);

  const par2 = criarParWebSocketFake();
  let closes2 = 0;
  par2.clientSocket.addEventListener("close", () => closes2++);
  par2.serverSocket.addEventListener("close", () => closes2++);
  par2.serverSocket.close(1001, "servidor saiu");
  assertEquals(closes2, 2);
});

Deno.test("criarAmbientePreviaFake: responde /auth/v1/user, auditoria PostgREST e falha rápido em URL desconhecida", async () => {
  const jwt = criarJwtSintaticoTeste("usr_1");
  const env = criarAmbientePreviaFake({
    [jwt]: {
      id: "usr_1",
      email: "u@aresta.com",
      nomeCompleto: "Escalada",
      appMetadata: { editor_bloqueado: true },
    },
  });

  const resAuthOk = await env.executarFetch!(
    `${env.SUPABASE_URL}/auth/v1/user`,
    { headers: { Authorization: `Bearer ${jwt}` } },
  );
  assertEquals(resAuthOk.status, 200);
  const corpoAuthOk = await resAuthOk.json();
  assertEquals(corpoAuthOk.id, "usr_1");
  assertEquals(corpoAuthOk.app_metadata?.editor_bloqueado, true);

  const resAuth401 = await env.executarFetch!(
    `${env.SUPABASE_URL}/auth/v1/user`,
    { headers: { Authorization: "Bearer invalido" } },
  );
  assertEquals(resAuth401.status, 401);

  const resPost = await env.executarFetch!(
    `${env.SUPABASE_URL}/rest/v1/auditoria_sessoes_previa`,
    { method: "POST", body: "{}" },
  );
  assertEquals(resPost.status, 201);

  const resPatch = await env.executarFetch!(
    `${env.SUPABASE_URL}/rest/v1/auditoria_sessoes_previa?id=eq.1`,
    { method: "PATCH", body: "{}" },
  );
  assertEquals(resPatch.status, 204);

  const resHead = await env.executarFetch!(
    `${env.SUPABASE_URL}/rest/v1/auditoria_sessoes_previa?encerrado_em=is.null`,
    { method: "HEAD" },
  );
  assertEquals(resHead.status, 200);

  const resGet = await env.executarFetch!(
    `${env.SUPABASE_URL}/rest/v1/auditoria_sessoes_previa`,
  );
  assertEquals(resGet.status, 200);

  await assertRejects(
    () => env.executarFetch!("https://desconhecido.invalido/rota"),
    Error,
    "URL não suportada",
  );
});
