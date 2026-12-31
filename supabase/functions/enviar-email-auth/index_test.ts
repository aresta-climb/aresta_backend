// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals } from "@std/assert";
import { RelatorSentryFake } from "../compartilhado/relator_sentry_fake.ts";
import { ClientePerfilAuthFake } from "./cliente_perfil_auth_fake.ts";
import { ErroEnvioEmailAuthResend } from "./cliente_resend_auth.ts";
import { ClienteResendAuthFake } from "./cliente_resend_auth_fake.ts";
import { criarManipuladorEnviarEmailAuth } from "./index.ts";
import { assinarCorpoWebhookAuth } from "./verificador_webhook_auth.ts";

const SEGREDO_HOOK = `v1,whsec_${btoa("segredo-hook-aresta-32-bytes-ok!")}`;
const CHAVE_SECRETA_SB = "sb_secret_chave_teste_aresta_123";
const USER_UUID = "11111111-1111-4111-8111-111111111111";
const AGORA_SEGUNDOS = 1766950000;
const AGORA_MS = AGORA_SEGUNDOS * 1000;

function criarEnvMap(sobrescritas: Record<string, string | undefined> = {}) {
  const base: Record<string, string | undefined> = {
    SUPABASE_URL: "https://projeto.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: CHAVE_SECRETA_SB,
    RESEND_API_KEY: "re_chave_valida",
    SEND_EMAIL_HOOK_SECRET: SEGREDO_HOOK,
    SENTRY_DSN: "https://pub@o1.ingest.sentry.io/42",
    SENTRY_ENVIRONMENT: "teste",
    ...sobrescritas,
  };
  return (chave: string) => base[chave];
}

async function criarPostAssinado(
  corpo: string,
  opcoes: {
    segredo?: string;
    webhookId?: string;
    timestamp?: string;
  } = {},
): Promise<Request> {
  const webhookId = opcoes.webhookId ?? "msg_hook_1";
  const timestamp = opcoes.timestamp ?? String(AGORA_SEGUNDOS);
  const assinatura = await assinarCorpoWebhookAuth({
    segredo: opcoes.segredo ?? SEGREDO_HOOK,
    webhookId,
    webhookTimestamp: timestamp,
    corpoBruto: corpo,
  });
  return new Request("https://projeto.supabase.co/functions/v1/enviar-email-auth", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "webhook-id": webhookId,
      "webhook-timestamp": timestamp,
      "webhook-signature": assinatura,
    },
    body: corpo,
  });
}

Deno.test("enviar-email-auth: rejeita metodos HTTP nao suportados com HTTP 400 e cabecalho Allow", async () => {
  const manipulador = criarManipuladorEnviarEmailAuth({
    obterVariavelAmbiente: criarEnvMap(),
  });
  const res = await manipulador(
    new Request("https://projeto.supabase.co/functions/v1/enviar-email-auth", { method: "DELETE" }),
  );
  assertEquals(res.status, 400);
  assertEquals(res.headers.get("Allow"), "GET, POST");
  const corpo = await res.json();
  assertEquals(corpo.codigo, "metodo_invalido");
});

Deno.test("enviar-email-auth GET saude: valida Bearer service_role, segredos com formato Standard Webhooks e PostgREST", async () => {
  const perfilFake = new ClientePerfilAuthFake();
  const sentryFake = new RelatorSentryFake();

  // Sem SUPABASE_URL / SERVICE_ROLE -> 500 + Sentry (cobrindo defaults sem opções e SENTRY_ENVIRONMENT ausente)
  const manipuladorPadrao = criarManipuladorEnviarEmailAuth();
  assertEquals(
    (await manipuladorPadrao(new Request("https://projeto.supabase.co/functions/v1/enviar-email-auth", { method: "PUT" }))).status,
    400,
  );
  const semSupabase = criarManipuladorEnviarEmailAuth({
    obterVariavelAmbiente: criarEnvMap({
      SUPABASE_URL: undefined,
      SUPABASE_SERVICE_ROLE_KEY: "",
      SENTRY_ENVIRONMENT: undefined,
    }),
    relatorSentry: sentryFake,
  });
  assertEquals(
    (await semSupabase(new Request("https://projeto.supabase.co/functions/v1/enviar-email-auth"))).status,
    500,
  );
  assertEquals(sentryFake.eventos.length, 1);

  // Sem Bearer, esquema não-Bearer ou Bearer errado -> 401
  const manipuladorOk = criarManipuladorEnviarEmailAuth({
    obterVariavelAmbiente: criarEnvMap(),
    clientePerfil: perfilFake,
    relatorSentry: sentryFake,
    relogio: () => new Date("2026-12-28T18:00:00.000Z"),
  });
  assertEquals(
    (await manipuladorOk(new Request("https://projeto.supabase.co/functions/v1/enviar-email-auth"))).status,
    401,
  );
  assertEquals(
    (
      await manipuladorOk(
        new Request("https://projeto.supabase.co/functions/v1/enviar-email-auth", {
          headers: { Authorization: "Basic dXNlcjpwYXNz" },
        }),
      )
    ).status,
    401,
  );
  assertEquals(
    (
      await manipuladorOk(
        new Request("https://projeto.supabase.co/functions/v1/enviar-email-auth", {
          headers: { Authorization: "Bearer token-errado" },
        }),
      )
    ).status,
    401,
  );

  // Tudo íntegro -> 200 RespostaSaudeEnviarEmailAuth
  const resOk = await manipuladorOk(
    new Request("https://projeto.supabase.co/functions/v1/enviar-email-auth", {
      headers: { Authorization: `Bearer ${CHAVE_SECRETA_SB}` },
    }),
  );
  assertEquals(resOk.status, 200);
  assertEquals(await resOk.json(), {
    modo: "saude",
    verificado_em: "2026-12-28T18:00:00.000Z",
    resend_configurado: true,
    hook_secret_configurado: true,
  });

  // Segredo malformado (sem prefixo ou curto) -> 503 + Sentry
  const semHookValido = criarManipuladorEnviarEmailAuth({
    obterVariavelAmbiente: criarEnvMap({ SEND_EMAIL_HOOK_SECRET: "segredo-sem-prefixo" }),
    clientePerfil: perfilFake,
    relatorSentry: sentryFake,
  });
  const res503Secret = await semHookValido(
    new Request("https://projeto.supabase.co/functions/v1/enviar-email-auth", {
      headers: { Authorization: `Bearer ${CHAVE_SECRETA_SB}` },
    }),
  );
  assertEquals(res503Secret.status, 503);
  assertEquals((await res503Secret.json()).codigo, "configuracao_ausente");

  // PostgREST indisponível na verificação de saúde -> 503 + Sentry
  perfilFake.erroSaude = new Error("PostgREST 503");
  const res503Db = await manipuladorOk(
    new Request("https://projeto.supabase.co/functions/v1/enviar-email-auth", {
      headers: { Authorization: `Bearer ${CHAVE_SECRETA_SB}` },
    }),
  );
  assertEquals(res503Db.status, 503);
  assertEquals((await res503Db.json()).codigo, "dependencia_indisponivel");
});

Deno.test("enviar-email-auth POST: valida segredos, HMAC 401, payload/UUID 400 e envia em cascata de idioma e email_change duplo", async () => {
  const perfilFake = new ClientePerfilAuthFake({
    idiomasPorUsuario: { [USER_UUID]: "ja" },
  });
  const resendFake = new ClienteResendAuthFake();
  const sentryFake = new RelatorSentryFake();

  // Segredos ausentes no POST -> 500 + Sentry
  const semSegredos = criarManipuladorEnviarEmailAuth({
    obterVariavelAmbiente: criarEnvMap({ RESEND_API_KEY: "" }),
    relatorSentry: sentryFake,
  });
  assertEquals((await semSegredos(await criarPostAssinado("{}"))).status, 500);

  const manipulador = criarManipuladorEnviarEmailAuth({
    obterVariavelAmbiente: criarEnvMap(),
    clientePerfil: perfilFake,
    clienteResend: resendFake,
    relatorSentry: sentryFake,
    agoraMs: () => AGORA_MS,
  });

  // Assinatura inválida -> 401
  const res401 = await manipulador(
    new Request("https://projeto.supabase.co/functions/v1/enviar-email-auth", {
      method: "POST",
      headers: {
        "webhook-id": "msg_1",
        "webhook-timestamp": String(AGORA_SEGUNDOS),
        "webhook-signature": "v1,assinatura_errada==",
      },
      body: "{}",
    }),
  );
  assertEquals(res401.status, 401);

  // JSON malformado, não-objeto, user ausente, UUID inválido ou ação inválida -> 400 (sem chamar PostgREST/Resend)
  for (const corpoInvalido of [
    "{invalido",
    "[]",
    JSON.stringify({ user: null, email_data: {} }),
    JSON.stringify({
      user: { id: "nao-e-uuid", email: "a@b.com" },
      email_data: { email_action_type: "magiclink", token: "123456" },
    }),
    JSON.stringify({
      user: { id: USER_UUID, email: "a@b.com" },
      email_data: {},
    }),
    JSON.stringify({
      user: { id: USER_UUID, email: "a@b.com" },
      email_data: { email_action_type: "invalida", token: "123456" },
    }),
  ]) {
    const res400 = await manipulador(await criarPostAssinado(corpoInvalido));
    assertEquals(res400.status, 400);
  }
  assertEquals(perfilFake.consultasRegistradas.length, 0);
  assertEquals(resendFake.enviados.length, 0);

  // Sucesso: login OTP com idioma do perfil ("ja") e resposta {}
  const resOk = await manipulador(
    await criarPostAssinado(
      JSON.stringify({
        user: {
          id: USER_UUID,
          email: "escalador@exemplo.com",
          user_metadata: { idioma_preferido: "en" },
        },
        email_data: {
          email_action_type: "magiclink",
          token: "654321",
          token_hash: "hash-ignorado-em-otp",
        },
      }),
    ),
  );
  assertEquals(resOk.status, 200);
  assertEquals(await resOk.json(), {});
  assertEquals(resendFake.enviados.length, 1);
  assert(resendFake.enviados[0].html.includes('lang="ja"'));

  // Sucesso: email_change duplo (Secure Email Change) com fallback user_metadata ("ar")
  const outroUuid = "22222222-2222-4222-8222-222222222222";
  const resChange = await manipulador(
    await criarPostAssinado(
      JSON.stringify({
        user: {
          id: outroUuid,
          email: "antigo@exemplo.com",
          new_email: "novo@exemplo.com",
          user_metadata: { idioma_preferido: "ar-SA" },
        },
        email_data: {
          email_action_type: "email_change",
          token: "111222",
          token_hash: "h-novo",
          token_new: "333444",
          token_hash_new: "h-antigo",
        },
      }),
      { webhookId: "msg_change_duplo" },
    ),
  );
  assertEquals(resChange.status, 200);
  assertEquals(resendFake.enviados.length, 3);
  assertEquals(resendFake.enviados[1].destinatarioEmail, "antigo@exemplo.com");
  assertEquals(resendFake.enviados[2].destinatarioEmail, "novo@exemplo.com");
  assert(resendFake.enviados[1].html.includes('dir="rtl"'));
});

Deno.test("enviar-email-auth POST: falha no PostgREST ou Resend retorna HTTP 500 e relata ao Sentry sem PII", async () => {
  const perfilFake = new ClientePerfilAuthFake();
  const resendFake = new ClienteResendAuthFake();
  const sentryFake = new RelatorSentryFake();

  const manipulador = criarManipuladorEnviarEmailAuth({
    obterVariavelAmbiente: criarEnvMap(),
    clientePerfil: perfilFake,
    clienteResend: resendFake,
    relatorSentry: sentryFake,
    agoraMs: () => AGORA_MS,
  });

  const payload = JSON.stringify({
    user: { id: USER_UUID, email: "segredo-pii@exemplo.com" },
    email_data: { email_action_type: "magiclink", token: "777888" },
  });

  // Falha PostgREST (403)
  perfilFake.erroConsulta = new Error("Falha ao consultar public.perfis (HTTP 403)");
  const resDb = await manipulador(await criarPostAssinado(payload));
  assertEquals(resDb.status, 500);
  assertEquals((await resDb.json()).codigo, "falha_consulta_perfil");
  assertEquals(sentryFake.eventos.length, 1);

  // Falha Resend (ErroEnvioEmailAuthResend e erro genérico)
  perfilFake.erroConsulta = null;
  resendFake.erroEnvio = new ErroEnvioEmailAuthResend(USER_UUID, "magiclink", 503, 2);
  const resResend = await manipulador(await criarPostAssinado(payload));
  assertEquals(resResend.status, 500);
  assertEquals((await resResend.json()).codigo, "falha_envio_resend");
  assertEquals(sentryFake.eventos.length, 2);
  const ultimoErro = String(sentryFake.eventos[1].erro);
  assert(!ultimoErro.includes("segredo-pii@exemplo.com"));
  assert(!ultimoErro.includes("777888"));

  // Erro genérico não-instância de ErroEnvioEmailAuthResend é higienizado antes do Sentry
  resendFake.erroEnvio = new Error("timeout segredo-pii@exemplo.com 777888");
  const resGenerico = await manipulador(await criarPostAssinado(payload));
  assertEquals(resGenerico.status, 500);
  const erroHigienizado = String(sentryFake.eventos[2].erro);
  assert(!erroHigienizado.includes("segredo-pii@exemplo.com"));
  assert(!erroHigienizado.includes("777888"));
});
