// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import { ErroEnvioEmailResend } from "./cliente_resend.ts";
import { ClienteResendFake } from "./cliente_resend_fake.ts";

const PAYLOAD_BASE = {
  userId: "11111111-1111-1111-1111-111111111111",
  autorIdPublico: "hv7YWgTBQGyWOX",
  destinatarioEmail: "escalador@exemplo.org",
  assunto: "Conta excluída",
  html: "<p>Ok</p>",
  texto: "Ok",
};

Deno.test("ClienteResendFake: registra envio em memória com chave de idempotência determinística", async () => {
  const fake = new ClienteResendFake();
  const res = await fake.enviarEmailConfirmacaoExclusao(PAYLOAD_BASE);

  assertEquals(res.id, "resend_fake_1");
  assertEquals(fake.enviados.length, 1);
  assertEquals(
    fake.enviados[0].idempotencyKey,
    "exclusao-conta-11111111-1111-1111-1111-111111111111",
  );
});

Deno.test("ClienteResendFake: propaga erroSimulado sem registrar envio", async () => {
  const fake = new ClienteResendFake();
  fake.erroSimulado = new ErroEnvioEmailResend("hv7YWgTBQGyWOX", 503, 3);

  await assertRejects(
    () => fake.enviarEmailConfirmacaoExclusao(PAYLOAD_BASE),
    ErroEnvioEmailResend,
    "hv7YWgTBQGyWOX",
  );
  assertEquals(fake.enviados.length, 0);
});

Deno.test("ClienteResendFake: limpar zera fila de enviados e erroSimulado", async () => {
  const fake = new ClienteResendFake();
  await fake.enviarEmailConfirmacaoExclusao(PAYLOAD_BASE);
  fake.erroSimulado = new Error("falha");

  fake.limpar();

  assertEquals(fake.enviados.length, 0);
  assertEquals(fake.erroSimulado, null);
});
