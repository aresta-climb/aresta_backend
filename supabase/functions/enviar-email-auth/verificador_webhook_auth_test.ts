// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertThrows } from "@std/assert";
import {
  assinarCorpoWebhookAuth,
  extrairChaveSegredoWebhook,
  segredoWebhookEhValido,
  verificarAssinaturaWebhookAuth,
} from "./verificador_webhook_auth.ts";

const SEGREDO_V1_VALIDO = `v1,whsec_${btoa("chave-secreta-aresta-32-bytes-01")}`;
const SEGREDO_WHSEC_VALIDO = `whsec_${btoa("outra-chave-aresta-32-bytes-0002")}`;

Deno.test("extrairChaveSegredoWebhook: aceita prefixos v1,whsec_ e whsec_ com >= 16 bytes e rejeita formatos invalidos", () => {
  const bytesV1 = extrairChaveSegredoWebhook(SEGREDO_V1_VALIDO);
  assertEquals(bytesV1.byteLength, 32);

  const bytesWhsec = extrairChaveSegredoWebhook(`  ${SEGREDO_WHSEC_VALIDO}  `);
  assertEquals(bytesWhsec.byteLength, 32);

  assertEquals(segredoWebhookEhValido(SEGREDO_V1_VALIDO), true);
  assertEquals(segredoWebhookEhValido(SEGREDO_WHSEC_VALIDO), true);

  const invalidos = [
    "",
    "   ",
    btoa("sem-prefixo-obrigatorio-de-32-bytes"),
    "v1,whsec_",
    `v1,whsec_${btoa("curto-15-bytes!")}`,
    "v1,whsec_***nao-base64***",
    "whsec_abc",
    "v1,whsec_abc=def=",
  ];

  for (const invalido of invalidos) {
    assertThrows(() => extrairChaveSegredoWebhook(invalido));
    assertEquals(segredoWebhookEhValido(invalido), false);
  }
});

Deno.test("verificarAssinaturaWebhookAuth: aprova assinatura HMAC Standard Webhooks valida inclusive em rotacao de chaves", async () => {
  const corpo = JSON.stringify({ user: { id: "u1" }, email_data: { email_action_type: "magiclink" } });
  const webhookId = "msg_01JXYZ";
  const timestamp = "1766950000";
  const agoraMs = 1766950120 * 1000;

  const assinaturaValida = await assinarCorpoWebhookAuth({
    segredo: SEGREDO_V1_VALIDO,
    webhookId,
    webhookTimestamp: timestamp,
    corpoBruto: corpo,
  });

  const headers = new Headers({
    "webhook-id": webhookId,
    "webhook-timestamp": timestamp,
    "webhook-signature": `v2,outra-versao v1,invalida== ${assinaturaValida}`,
  });

  const resultado = await verificarAssinaturaWebhookAuth({
    cabecalhos: headers,
    corpoBruto: corpo,
    segredo: SEGREDO_V1_VALIDO,
    agoraMs: () => agoraMs,
  });

  assertEquals(resultado, { valido: true, webhookId });
});

Deno.test("verificarAssinaturaWebhookAuth: rejeita cabecalhos ausentes, timestamp fora da janela, corpo adulterado e segredo errado", async () => {
  const corpo = '{"ok":true}';
  const webhookId = "msg_02";
  const timestamp = "1766950000";
  const assinatura = await assinarCorpoWebhookAuth({
    segredo: SEGREDO_V1_VALIDO,
    webhookId,
    webhookTimestamp: timestamp,
    corpoBruto: corpo,
  });

  // Cabeçalhos ausentes
  const semHeaders = await verificarAssinaturaWebhookAuth({
    cabecalhos: new Headers(),
    corpoBruto: corpo,
    segredo: SEGREDO_V1_VALIDO,
    agoraMs: () => 1766950000 * 1000,
  });
  assertEquals(semHeaders.valido, false);

  // Timestamp não numérico
  const tsInvalido = await verificarAssinaturaWebhookAuth({
    cabecalhos: new Headers({
      "webhook-id": webhookId,
      "webhook-timestamp": "abc",
      "webhook-signature": assinatura,
    }),
    corpoBruto: corpo,
    segredo: SEGREDO_V1_VALIDO,
    agoraMs: () => 1766950000 * 1000,
  });
  assertEquals(tsInvalido.valido, false);

  // Timestamp expirado (> 300s)
  const expirado = await verificarAssinaturaWebhookAuth({
    cabecalhos: new Headers({
      "webhook-id": webhookId,
      "webhook-timestamp": timestamp,
      "webhook-signature": assinatura,
    }),
    corpoBruto: corpo,
    segredo: SEGREDO_V1_VALIDO,
    agoraMs: () => (1766950000 + 301) * 1000,
  });
  assertEquals(expirado.valido, false);

  // Corpo adulterado
  const adulterado = await verificarAssinaturaWebhookAuth({
    cabecalhos: new Headers({
      "webhook-id": webhookId,
      "webhook-timestamp": timestamp,
      "webhook-signature": assinatura,
    }),
    corpoBruto: '{"ok":false}',
    segredo: SEGREDO_V1_VALIDO,
    agoraMs: () => 1766950000 * 1000,
  });
  assertEquals(adulterado.valido, false);

  // Segredo divergente ou sem assinatura v1
  const outroSegredo = await verificarAssinaturaWebhookAuth({
    cabecalhos: new Headers({
      "webhook-id": webhookId,
      "webhook-timestamp": timestamp,
      "webhook-signature": assinatura,
    }),
    corpoBruto: corpo,
    segredo: SEGREDO_WHSEC_VALIDO,
    agoraMs: () => 1766950000 * 1000,
  });
  assertEquals(outroSegredo.valido, false);

  const semV1 = await verificarAssinaturaWebhookAuth({
    cabecalhos: new Headers({
      "webhook-id": webhookId,
      "webhook-timestamp": timestamp,
      "webhook-signature": "v2,assinatura",
    }),
    corpoBruto: corpo,
    segredo: SEGREDO_V1_VALIDO,
    agoraMs: () => 1766950000 * 1000,
  });
  assertEquals(semV1.valido, false);

  // Base64 corrompido ou tamanho divergente na assinatura recebida não lança exceção não tratada
  const base64Ruim = await verificarAssinaturaWebhookAuth({
    cabecalhos: new Headers({
      "webhook-id": webhookId,
      "webhook-timestamp": timestamp,
      "webhook-signature": `v1,***invalido*** v1,${btoa("curto")}`,
    }),
    corpoBruto: corpo,
    segredo: SEGREDO_V1_VALIDO,
    agoraMs: () => 1766950000 * 1000,
  });
  assertEquals(base64Ruim.valido, false);

  // Relógio padrão funciona com timestamp atual
  const tsAtual = String(Math.floor(Date.now() / 1000));
  const assAtual = await assinarCorpoWebhookAuth({
    segredo: SEGREDO_V1_VALIDO,
    webhookId,
    webhookTimestamp: tsAtual,
    corpoBruto: corpo,
  });
  const okPadrao = await verificarAssinaturaWebhookAuth({
    cabecalhos: new Headers({
      "webhook-id": webhookId,
      "webhook-timestamp": tsAtual,
      "webhook-signature": assAtual,
    }),
    corpoBruto: corpo,
    segredo: SEGREDO_V1_VALIDO,
  });
  assertEquals(okPadrao.valido, true);
});
