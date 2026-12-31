// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals } from "@std/assert";
import { ROTA_CONSULTAR_PERFIS, ROTA_VERIFICAR_OTP_AUTH } from "../../aresta_api/openapi/generated/ts/perfil.ts";
import { criarManipuladorEnviarEmailAuth } from "./enviar-email-auth/index.ts";
import { assinarCorpoWebhookAuth } from "./enviar-email-auth/verificador_webhook_auth.ts";

const SEGREDO_HOOK = `v1,whsec_${btoa("chave-integracao-aresta-32-bytes")}`;
const CHAVE_SERVICE = "sb_secret_integracao_teste_12345";
const USER_JA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_AR = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const USER_FALLBACK = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const AGORA_SEGUNDOS = 1766950000;

Deno.test("integracao enviar-email-auth: jornada ponta a ponta via HTTP real (PostgREST, Resend, Sentry e HMAC)", async () => {
  const emailsResend: Array<{ idempotencyKey: string; corpo: Record<string, unknown> }> = [];
  const envelopesSentry: string[] = [];
  let forcarErroResend = false;
  let forcarErroPostgrest = false;

  const servidorSimulado = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    async (req) => {
      const url = new URL(req.url);

      if (url.pathname === ROTA_CONSULTAR_PERFIS) {
        if (forcarErroPostgrest) {
          return new Response("erro banco", { status: 503 });
        }
        const filtro = url.searchParams.get("user_id") ?? "";
        if (filtro === `eq.${USER_JA}`) {
          return new Response(JSON.stringify([{ idioma_preferido: "ja-JP" }]), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("[]", {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (url.pathname === "/emails" && req.method === "POST") {
        const corpoTexto = await req.text();
        if (forcarErroResend) {
          return new Response("erro resend", { status: 500 });
        }
        emailsResend.push({
          idempotencyKey: req.headers.get("Idempotency-Key") ?? "",
          corpo: JSON.parse(corpoTexto),
        });
        return new Response(JSON.stringify({ id: `em_int_${emailsResend.length}` }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (url.pathname === "/api/42/envelope/" && req.method === "POST") {
        envelopesSentry.push(await req.text());
        return new Response("{}", { status: 200 });
      }

      return new Response("nao encontrado", { status: 404 });
    },
  );

  try {
    const porta = (servidorSimulado.addr as Deno.NetAddr).port;
    const baseUrl = `http://127.0.0.1:${porta}`;
    const envVars: Record<string, string> = {
      SUPABASE_URL: baseUrl,
      SUPABASE_SERVICE_ROLE_KEY: CHAVE_SERVICE,
      RESEND_API_KEY: "re_chave_integracao",
      SEND_EMAIL_HOOK_SECRET: SEGREDO_HOOK,
      RESEND_API_URL: `${baseUrl}/emails`,
      SENTRY_DSN: `http://pubKey@127.0.0.1:${porta}/42`,
      SENTRY_ENVIRONMENT: "integracao",
    };

    const manipulador = criarManipuladorEnviarEmailAuth({
      obterVariavelAmbiente: (chave) => envVars[chave],
      agoraMs: () => AGORA_SEGUNDOS * 1000,
      relogio: () => new Date(AGORA_SEGUNDOS * 1000),
    });

    const enviarHookAssinado = async (webhookId: string, payload: unknown) => {
      const corpo = JSON.stringify(payload);
      const assinatura = await assinarCorpoWebhookAuth({
        segredo: SEGREDO_HOOK,
        webhookId,
        webhookTimestamp: String(AGORA_SEGUNDOS),
        corpoBruto: corpo,
      });
      return await manipulador(
        new Request(`${baseUrl}/functions/v1/enviar-email-auth`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "webhook-id": webhookId,
            "webhook-timestamp": String(AGORA_SEGUNDOS),
            "webhook-signature": assinatura,
          },
          body: corpo,
        }),
      );
    };

    // 1. Sonda GET autenticada -> 200
    const resSaude = await manipulador(
      new Request(`${baseUrl}/functions/v1/enviar-email-auth`, {
        method: "GET",
        headers: { Authorization: `Bearer ${CHAVE_SERVICE}` },
      }),
    );
    assertEquals(resSaude.status, 200);
    assertEquals((await resSaude.json()).hook_secret_configurado, true);

    // 2. Login OTP: perfil JA prevalece sobre user_metadata EN; zero link /auth/v1/verify
    const resJa = await enviarHookAssinado("msg_int_ja", {
      user: {
        id: USER_JA,
        email: "climber-ja@exemplo.com",
        user_metadata: { idioma_preferido: "en" },
      },
      email_data: {
        email_action_type: "magiclink",
        token: "839201",
        token_hash: "hash-unico-que-nao-pode-vazar",
      },
    });
    assertEquals(resJa.status, 200);
    assertEquals(await resJa.json(), {});
    assertEquals(emailsResend.length, 1);
    assert(String(emailsResend[0].corpo.html).includes('lang="ja"'));
    assert(String(emailsResend[0].corpo.html).includes("839201"));
    assert(!String(emailsResend[0].corpo.html).includes(ROTA_VERIFICAR_OTP_AUTH));

    // 3. Secure Email Change duplo com idioma árabe RTL via user_metadata (sem linha em perfis)
    const resAr = await enviarHookAssinado("msg_int_ar", {
      user: {
        id: USER_AR,
        email: "antigo-ar@exemplo.com",
        new_email: "novo-ar@exemplo.com",
        user_metadata: { idioma_preferido: "ar-SA" },
      },
      email_data: {
        email_action_type: "email_change",
        token: "112233",
        token_hash: "hash-novo-ar",
        token_new: "445566",
        token_hash_new: "hash-antigo-ar",
      },
    });
    assertEquals(resAr.status, 200);
    assertEquals(emailsResend.length, 3);
    const envioAtual = emailsResend.find((e) => e.idempotencyKey === "auth-email-msg_int_ar-atual");
    const envioNovo = emailsResend.find((e) => e.idempotencyKey === "auth-email-msg_int_ar-novo");
    assert(envioAtual && envioNovo);
    assertEquals(envioAtual.corpo.to, ["antigo-ar@exemplo.com"]);
    assert(String(envioAtual.corpo.html).includes("112233"));
    assert(String(envioAtual.corpo.html).includes("token=hash-antigo-ar"));
    assert(String(envioAtual.corpo.html).includes('dir="rtl"'));
    assertEquals(envioNovo.corpo.to, ["novo-ar@exemplo.com"]);
    assert(String(envioNovo.corpo.html).includes("445566"));
    assert(String(envioNovo.corpo.html).includes("token=hash-novo-ar"));

    // 4. Idioma não suportado ("ko-KR") faz fallback obrigatório para pt-BR (nunca en)
    const resFallback = await enviarHookAssinado("msg_int_pt", {
      user: {
        id: USER_FALLBACK,
        email: "climber-ko@exemplo.com",
        user_metadata: { idioma_preferido: "ko-KR" },
      },
      email_data: {
        email_action_type: "signup",
        token: "909090",
      },
    });
    assertEquals(resFallback.status, 200);
    assert(String(emailsResend[3].corpo.html).includes('lang="pt-BR"'));

    // 5. Erro definitivo no Resend retorna 500 e relata ao Sentry SEM PII nem webhook-signature
    forcarErroResend = true;
    const resErroResend = await enviarHookAssinado("msg_int_erro_resend", {
      user: { id: USER_FALLBACK, email: "nao-vazar-pii@exemplo.com" },
      email_data: { email_action_type: "magiclink", token: "554433" },
    });
    assertEquals(resErroResend.status, 500);
    assertEquals(envelopesSentry.length, 1);
    assert(!envelopesSentry[0].includes("nao-vazar-pii@exemplo.com"));
    assert(!envelopesSentry[0].includes("554433"));
    assert(envelopesSentry[0].includes('"webhook-signature":"[REDACTED]"'));

    // 6. Erro PostgREST derruba sonda GET com 503
    forcarErroResend = false;
    forcarErroPostgrest = true;
    const resSaude503 = await manipulador(
      new Request(`${baseUrl}/functions/v1/enviar-email-auth`, {
        method: "GET",
        headers: { Authorization: `Bearer ${CHAVE_SERVICE}` },
      }),
    );
    assertEquals(resSaude503.status, 503);
  } finally {
    await servidorSimulado.shutdown();
  }
});
