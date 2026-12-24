// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import {
  ClienteResendHttp,
  ErroEnvioEmailResend,
  REMETENTE_EMAIL_CONTA_ARESTA,
  RESPONDER_PARA_EMAIL_ARESTA,
} from "./cliente_resend.ts";

Deno.test("ClienteResendHttp: envia POST /emails com from, reply_to e Idempotency-Key contra servidor local", async () => {
  const requisicoesRecebidas: Array<{
    auth: string | null;
    idempotencyKey: string | null;
    corpo: Record<string, unknown>;
  }> = [];

  const ac = new AbortController();
  const servidor = Deno.serve(
    { port: 0, hostname: "127.0.0.1", signal: ac.signal, onListen: () => {} },
    async (req) => {
      const corpo = (await req.json()) as Record<string, unknown>;
      requisicoesRecebidas.push({
        auth: req.headers.get("Authorization"),
        idempotencyKey: req.headers.get("Idempotency-Key"),
        corpo,
      });
      return new Response(JSON.stringify({ id: "email_real_123" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  );

  try {
    const cliente = new ClienteResendHttp({
      apiKey: "re_chave_teste_123",
      urlBase: `http://127.0.0.1:${servidor.addr.port}/emails`,
    });

    const resultado = await cliente.enviarEmailConfirmacaoExclusao({
      userId: "22222222-2222-2222-2222-222222222222",
      autorIdPublico: "hv7YWgTBQGyWOX",
      destinatarioEmail: "sigiloso@privaterelay.appleid.com",
      assunto: "Sua conta foi excluída",
      html: "<p>Confirmado</p>",
      texto: "Confirmado",
    });

    assertEquals(resultado.id, "email_real_123");
    assertEquals(requisicoesRecebidas.length, 1);
    assertEquals(requisicoesRecebidas[0].auth, "Bearer re_chave_teste_123");
    assertEquals(
      requisicoesRecebidas[0].idempotencyKey,
      "exclusao-conta-22222222-2222-2222-2222-222222222222",
    );
    assertEquals(requisicoesRecebidas[0].corpo.from, REMETENTE_EMAIL_CONTA_ARESTA);
    assertEquals(requisicoesRecebidas[0].corpo.reply_to, RESPONDER_PARA_EMAIL_ARESTA);
    assertEquals(requisicoesRecebidas[0].corpo.to, [
      "sigiloso@privaterelay.appleid.com",
    ]);
  } finally {
    ac.abort();
    await servidor.finished;
  }
});

Deno.test("ClienteResendHttp: falha em Fail-Fast quando resposta 2xx não contém id válido", async () => {
  const cliente = new ClienteResendHttp({
    apiKey: "re_chave_teste",
    aguardarMs: () => Promise.resolve(),
    fetchFn: () =>
      Promise.resolve(
        new Response(JSON.stringify({}), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
  });

  const erro = await assertRejects(
    () =>
      cliente.enviarEmailConfirmacaoExclusao({
        userId: "22222222-2222-2222-2222-222222222222",
        autorIdPublico: "SEM_ID_RESEND1",
        destinatarioEmail: "sigiloso@exemplo.com",
        assunto: "Assunto",
        html: "<p>Oi</p>",
        texto: "Oi",
      }),
    ErroEnvioEmailResend,
  );
  assertEquals(erro.statusHttp, 200);
  assertEquals(erro.message.includes("sigiloso@exemplo.com"), false);
});

Deno.test("ClienteResendHttp: retenta 2x (500ms, 1500ms) em 429 e 5xx sem vazar e-mail", async () => {
  const atrasosRegistrados: number[] = [];
  let chamadas = 0;

  const cliente = new ClienteResendHttp({
    apiKey: "re_chave_teste",
    aguardarMs: (ms) => {
      atrasosRegistrados.push(ms);
      return Promise.resolve();
    },
    fetchFn: () => {
      chamadas++;
      const status = chamadas === 1 ? 429 : 503;
      return Promise.resolve(
        new Response(
          JSON.stringify({
            message: "Erro contendo sigiloso@exemplo.com no corpo bruto",
          }),
          { status },
        ),
      );
    },
  });

  const erro = await assertRejects(
    () =>
      cliente.enviarEmailConfirmacaoExclusao({
        userId: "33333333-3333-3333-3333-333333333333",
        autorIdPublico: "AUTOR123456789",
        destinatarioEmail: "sigiloso@exemplo.com",
        assunto: "Assunto",
        html: "<p>Oi</p>",
        texto: "Oi",
      }),
    ErroEnvioEmailResend,
  );
  assertEquals(chamadas, 3);
  assertEquals(atrasosRegistrados, [500, 1500]);
  assertEquals(erro.statusHttp, 503);
  assertEquals(erro.autorIdPublico, "AUTOR123456789");
  assertEquals(erro.tentativas, 3);
  assertEquals(erro.message.includes("sigiloso@exemplo.com"), false);
  assertEquals(erro.message.includes("AUTOR123456789"), true);
});

Deno.test("ClienteResendHttp: falha imediatamente em 400 definitivo sem retentar e sem vazar e-mail", async () => {
  let chamadas = 0;
  const cliente = new ClienteResendHttp({
    apiKey: "re_chave_teste",
    aguardarMs: () => Promise.resolve(),
    fetchFn: () => {
      chamadas++;
      return Promise.resolve(
        new Response("bad request sigiloso@exemplo.com", { status: 400 }),
      );
    },
  });

  const erro = await assertRejects(
    () =>
      cliente.enviarEmailConfirmacaoExclusao({
        userId: "44444444-4444-4444-4444-444444444444",
        autorIdPublico: "AUTOR987654321",
        destinatarioEmail: "sigiloso@exemplo.com",
        assunto: "Assunto",
        html: "<p>Oi</p>",
        texto: "Oi",
      }),
    ErroEnvioEmailResend,
  );
  assertEquals(chamadas, 1);
  assertEquals(erro.statusHttp, 400);
  assertEquals(erro.message.includes("sigiloso@exemplo.com"), false);
});

Deno.test("ClienteResendHttp: retenta em erro de rede usando atraso padrão configurável e preserva zero PII", async () => {
  let chamadas = 0;
  const cliente = new ClienteResendHttp({
    apiKey: "re_chave_teste",
    atrasosRetentativaMs: [1, 1],
    fetchFn: () => {
      chamadas++;
      return Promise.reject(new Error("falha TCP para sigiloso@exemplo.com"));
    },
  });

  const erro = await assertRejects(
    () =>
      cliente.enviarEmailConfirmacaoExclusao({
        userId: "55555555-5555-5555-5555-555555555555",
        autorIdPublico: "AUTORREDE12345",
        destinatarioEmail: "sigiloso@exemplo.com",
        assunto: "Assunto",
        html: "<p>Oi</p>",
        texto: "Oi",
      }),
    ErroEnvioEmailResend,
  );
  assertEquals(chamadas, 3);
  assertEquals(erro.statusHttp, null);
  assertEquals(erro.message.includes("sigiloso@exemplo.com"), false);
});
