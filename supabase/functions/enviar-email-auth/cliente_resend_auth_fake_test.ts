// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import { ErroEnvioEmailAuthResend } from "./cliente_resend_auth.ts";
import { ClienteResendAuthFake } from "./cliente_resend_auth_fake.ts";

Deno.test("ClienteResendAuthFake: registra emails enviados e simula falhas deterministas", async () => {
  const fake = new ClienteResendAuthFake();
  const res = await fake.enviarEmailAuth({
    userId: "u-1",
    acao: "magiclink",
    chaveIdempotencia: "k-1",
    destinatarioEmail: "a@exemplo.com",
    assunto: "Código",
    html: "<p>123456</p>",
    texto: "123456",
  });
  assertEquals(res.id, "resend-fake-1");
  assertEquals(fake.enviados.length, 1);
  assertEquals(fake.enviados[0].chaveIdempotencia, "k-1");

  fake.erroEnvio = new ErroEnvioEmailAuthResend("u-1", "magiclink", 503, 2);
  await assertRejects(
    () =>
      fake.enviarEmailAuth({
        userId: "u-1",
        acao: "magiclink",
        chaveIdempotencia: "k-2",
        destinatarioEmail: "a@exemplo.com",
        assunto: "Código",
        html: "<p>123456</p>",
        texto: "123456",
      }),
    ErroEnvioEmailAuthResend,
  );
});
