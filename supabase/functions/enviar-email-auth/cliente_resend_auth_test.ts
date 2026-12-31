// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertRejects } from "@std/assert";
import {
  ATRASOS_RETENTATIVA_AUTH_MS,
  ClienteResendAuthHttp,
  ErroEnvioEmailAuthResend,
  REMETENTE_EMAIL_CONTA_ARESTA,
  RESPONDER_PARA_EMAIL_ARESTA,
  TIMEOUT_RESEND_AUTH_MS,
  URL_API_RESEND_EMAILS,
} from "./cliente_resend_auth.ts";

Deno.test("ClienteResendAuthHttp: envia com remetente canonico, Idempotency-Key e orcamento <= 1500ms + 1 retry 250ms", async () => {
  assertEquals(TIMEOUT_RESEND_AUTH_MS <= 1_500, true);
  assertEquals(ATRASOS_RETENTATIVA_AUTH_MS, [250]);

  let urlChamada = "";
  let cabecalhosRecebidos: Headers = new Headers();
  let corpoRecebido: Record<string, unknown> = {};

  const cliente = new ClienteResendAuthHttp({
    apiKey: "re_chave_teste",
    fetchFn: (input, init) => {
      urlChamada = String(input);
      cabecalhosRecebidos = new Headers(init?.headers);
      corpoRecebido = JSON.parse(String(init?.body ?? "{}"));
      assertEquals(init?.signal instanceof AbortSignal, true);
      return Promise.resolve(new Response(JSON.stringify({ id: "em_123" }), { status: 200 }));
    },
  });

  const resultado = await cliente.enviarEmailAuth({
    userId: "11111111-1111-4111-8111-111111111111",
    acao: "magiclink",
    chaveIdempotencia: "auth-email-msg_1",
    destinatarioEmail: "sigiloso@exemplo.com",
    assunto: "Seu código Aresta Climb",
    html: "<p>123456</p>",
    texto: "123456",
  });

  assertEquals(resultado, { id: "em_123" });
  assertEquals(urlChamada, URL_API_RESEND_EMAILS);
  assertEquals(cabecalhosRecebidos.get("Authorization"), "Bearer re_chave_teste");
  assertEquals(cabecalhosRecebidos.get("Idempotency-Key"), "auth-email-msg_1");
  assertEquals(corpoRecebido.from, REMETENTE_EMAIL_CONTA_ARESTA);
  assertEquals(corpoRecebido.reply_to, RESPONDER_PARA_EMAIL_ARESTA);
  assertEquals(corpoRecebido.to, ["sigiloso@exemplo.com"]);
});

Deno.test("ClienteResendAuthHttp: retenta 1 vez em 429/5xx/rede e lanca ErroEnvioEmailAuthResend sem PII", async () => {
  const atrasosRegistrados: number[] = [];
  let chamadas = 0;

  const clienteRecupera = new ClienteResendAuthHttp({
    apiKey: "re_teste",
    urlBase: "http://127.0.0.1:9999/emails",
    aguardarMs: (ms) => {
      atrasosRegistrados.push(ms);
      return Promise.resolve();
    },
    fetchFn: () => {
      chamadas++;
      if (chamadas === 1) {
        return Promise.resolve(new Response("rate limit", { status: 429 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ id: "em_ok" }), { status: 200 }));
    },
  });

  const ok = await clienteRecupera.enviarEmailAuth({
    userId: "u-1",
    acao: "signup",
    chaveIdempotencia: "k-1",
    destinatarioEmail: "privado@exemplo.com",
    assunto: "A",
    html: "H",
    texto: "T",
  });
  assertEquals(ok.id, "em_ok");
  assertEquals(atrasosRegistrados, [250]);

  // 400 não retenta e não vaza e-mail
  let chamadas400 = 0;
  const cliente400 = new ClienteResendAuthHttp({
    apiKey: "re_teste",
    aguardarMs: () => Promise.resolve(),
    fetchFn: () => {
      chamadas400++;
      return Promise.resolve(new Response("email privado@exemplo.com invalido", { status: 400 }));
    },
  });
  const erro400 = await assertRejects(
    () =>
      cliente400.enviarEmailAuth({
        userId: "u-2",
        acao: "recovery",
        chaveIdempotencia: "k-2",
        destinatarioEmail: "privado@exemplo.com",
        assunto: "A",
        html: "H",
        texto: "T",
      }),
    ErroEnvioEmailAuthResend,
  );
  assertEquals(chamadas400, 1);
  assertEquals(erro400.statusHttp, 400);
  assertEquals(erro400.tentativas, 1);
  assert(!erro400.message.includes("privado@exemplo.com"));

  // Falha de rede definitiva esgota 2 tentativas (1 inicial + 1 retry) sem vazar PII
  let chamadasRede = 0;
  const clienteRede = new ClienteResendAuthHttp({
    apiKey: "re_teste",
    aguardarMs: () => Promise.resolve(),
    fetchFn: () => {
      chamadasRede++;
      return Promise.reject(new Error("falha conexao privado@exemplo.com"));
    },
  });
  const erroRede = await assertRejects(
    () =>
      clienteRede.enviarEmailAuth({
        userId: "u-3",
        acao: "email_change",
        chaveIdempotencia: "k-3",
        destinatarioEmail: "privado@exemplo.com",
        assunto: "A",
        html: "H",
        texto: "T",
      }),
    ErroEnvioEmailAuthResend,
  );
  assertEquals(chamadasRede, 2);
  assertEquals(erroRede.statusHttp, null);
  assertEquals(erroRede.tentativas, 2);
  assert(!erroRede.message.includes("privado@exemplo.com"));

  // Resposta 200 sem campo id válido falha ruidosamente
  const clienteSemId = new ClienteResendAuthHttp({
    apiKey: "re_teste",
    aguardarMs: () => Promise.resolve(),
    fetchFn: () => Promise.resolve(new Response(JSON.stringify({ id: "" }), { status: 200 })),
  });
  await assertRejects(
    () =>
      clienteSemId.enviarEmailAuth({
        userId: "u-4",
        acao: "magiclink",
        chaveIdempotencia: "k-4",
        destinatarioEmail: "privado@exemplo.com",
        assunto: "A",
        html: "H",
        texto: "T",
      }),
    ErroEnvioEmailAuthResend,
  );

  // Exercita aguardador padrão de timer real com atraso curto de 1ms
  let chamadasTimerPadrao = 0;
  const clienteTimerPadrao = new ClienteResendAuthHttp({
    apiKey: "re_teste",
    atrasosRetentativaMs: [1],
    fetchFn: () => {
      chamadasTimerPadrao++;
      if (chamadasTimerPadrao === 1) {
        return Promise.resolve(new Response("503", { status: 503 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ id: "em_timer" }), { status: 200 }));
    },
  });
  assertEquals(
    (
      await clienteTimerPadrao.enviarEmailAuth({
        userId: "u-5",
        acao: "magiclink",
        chaveIdempotencia: "k-5",
        destinatarioEmail: "t@exemplo.com",
        assunto: "A",
        html: "H",
        texto: "T",
      })
    ).id,
    "em_timer",
  );
});
