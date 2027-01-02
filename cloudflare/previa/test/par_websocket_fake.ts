// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import type { ContextoWorker } from "../src/index.ts";

/**
 * WebSocket determinístico em memória para testes de fronteira do Worker `previa`.
 */
export class WebSocketFake {
  public sent: string[] = [];
  public closed = false;
  public closeCode?: number;
  public closeReason?: string;
  private listeners: Record<string, ((...args: unknown[]) => void)[]> = {};

  send(data: string): void {
    if (this.closed) throw new Error("Socket fechado");
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closed = true;
    this.closeCode = code;
    this.closeReason = reason;
    this.dispatch("close", { code, reason });
  }

  addEventListener(event: string, cb: (...args: unknown[]) => void): void {
    if (!this.listeners[event]) this.listeners[event] = [];
    this.listeners[event].push(cb);
  }

  dispatch(event: string, data?: unknown): void {
    const cbs = this.listeners[event] || [];
    for (const cb of cbs) cb(data);
  }
}

/**
 * Cria um par bidirecional de WebSockets em memória compatível com `WebSocketPair`
 * do runtime Cloudflare Workers.
 */
export function criarParWebSocketFake(): {
  clientSocket: WebSocket;
  serverSocket: WebSocket;
} {
  const client = new EventTarget() as unknown as Record<string, unknown> & EventTarget;
  const server = new EventTarget() as unknown as Record<string, unknown> & EventTarget;

  client.send = (d: unknown) =>
    server.dispatchEvent(new MessageEvent("message", { data: d }));
  server.send = (d: unknown) =>
    client.dispatchEvent(new MessageEvent("message", { data: d }));
  client.close = (code?: number, reason?: string) => {
    client.dispatchEvent(new CloseEvent("close", { code, reason }));
    server.dispatchEvent(new CloseEvent("close", { code, reason }));
  };
  server.close = (code?: number, reason?: string) => {
    client.dispatchEvent(new CloseEvent("close", { code, reason }));
    server.dispatchEvent(new CloseEvent("close", { code, reason }));
  };
  server.accept = () => {};

  return {
    clientSocket: client as unknown as WebSocket,
    serverSocket: server as unknown as WebSocket,
  };
}

export interface UsuarioAuthPreviaFake {
  id: string;
  email: string;
  nomeCompleto?: string;
  bannedUntil?: string | null;
  appMetadata?: Record<string, unknown>;
}

/**
 * Gera um JWT estruturalmente válido (header.payload.sig) com `exp` futuro para
 * trafegar pelo `validarTokenJwt` real até a fronteira HTTP `/auth/v1/user`.
 */
export function criarJwtSintaticoTeste(
  sub: string,
  expSegundos = Math.floor(Date.now() / 1000) + 3600,
): string {
  const header = btoa(JSON.stringify({ alg: "HS256", typ: "JWT" }))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  const payload = btoa(JSON.stringify({ sub, exp: expSegundos }))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `${header}.${payload}.assinatura_fake`;
}

/**
 * Ambiente Fake determinístico das fronteiras externas do Worker `previa`
 * (Supabase Auth `/auth/v1/user`, Auditoria PostgREST e `WebSocketPair`).
 */
export function criarAmbientePreviaFake(
  usuariosPorToken: Record<string, UsuarioAuthPreviaFake> = {},
  opcoesExtras: Partial<ContextoWorker> = {},
): ContextoWorker & {
  requisicoesAuth: string[];
  requisicoesAuditoria: Array<{ url: string; metodo: string; corpo?: string }>;
} {
  const requisicoesAuth: string[] = [];
  const requisicoesAuditoria: Array<{ url: string; metodo: string; corpo?: string }> = [];

  const executarFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string"
      ? input
      : input instanceof URL
      ? input.toString()
      : input.url;

    if (url.endsWith("/auth/v1/user")) {
      requisicoesAuth.push(url);
      const headers = new Headers(init?.headers);
      const auth = headers.get("Authorization") ?? "";
      const token = auth.replace(/^Bearer\s+/i, "").trim();
      const usuario = usuariosPorToken[token];
      if (!usuario) {
        return new Response(JSON.stringify({ error: "invalid_jwt" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          id: usuario.id,
          email: usuario.email,
          banned_until: usuario.bannedUntil ?? null,
          app_metadata: usuario.appMetadata ?? {},
          user_metadata: usuario.nomeCompleto
            ? { nome_completo: usuario.nomeCompleto }
            : {},
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    if (url.includes("/rest/v1/auditoria_sessoes_previa")) {
      const metodo = init?.method ?? "GET";
      const corpo = typeof init?.body === "string" ? init.body : undefined;
      requisicoesAuditoria.push({ url, metodo, corpo });
      if (metodo === "POST") {
        return new Response(
          JSON.stringify([{ id: "uuid-audit-fake-0001" }]),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      if (metodo === "PATCH") {
        return new Response(null, { status: 204 });
      }
      if (metodo === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: { "content-range": "0-0/0" },
        });
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    throw new Error(`criarAmbientePreviaFake: URL não suportada: ${url}`);
  };

  return {
    SUPABASE_URL: "https://fake-previa.supabase.co",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_previa_fake",
    SUPABASE_SECRET_KEY: "sb_secret_previa_fake",
    criarParWebSocket: criarParWebSocketFake,
    executarFetch,
    requisicoesAuth,
    requisicoesAuditoria,
    ...opcoesExtras,
  };
}
