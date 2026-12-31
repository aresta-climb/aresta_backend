// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0
//
// Supabase Edge Function: enviar-email-auth (PMA-0055)
//
// Supabase Send Email Auth Hook em 9 idiomas oficiais:
// 1. POST: autentica assinatura HMAC-SHA256 Standard Webhooks (`SEND_EMAIL_HOOK_SECRET`),
//    valida UUID e payload do evento antes de acionar dependências, consulta `public.perfis.idioma_preferido`
//    (cascata perfis -> user_metadata -> pt-BR), renderiza templates localizados com RTL Gmail
//    (separando estritamente ações somente-OTP vs ações com link) e entrega via Resend dentro do
//    orçamento de 5 segundos do GoTrue (`Promise.all` para Secure Email Change duplo).
// 2. GET: sonda somente-leitura autenticada por `SUPABASE_SERVICE_ROLE_KEY` validando `RESEND_API_KEY`,
//    formato/entropia de `SEND_EMAIL_HOOK_SECRET` e leitura de `public.perfis.idioma_preferido`.

import type {
  ErroEnviarEmailAuth,
  EventoHookEnviarEmailAuth,
  RespostaHookEnviarEmailAuth,
  RespostaSaudeEnviarEmailAuth,
} from "../../../aresta_api/openapi/generated/ts/perfil_admin.ts";
import {
  type InterfaceRelatorSentry,
  obterDsnSentryPadrao,
  relatarErroSentry,
} from "../compartilhado/relator_sentry.ts";
import {
  ClientePerfilAuthHttp,
  type InterfaceClientePerfilAuth,
} from "./cliente_perfil_auth.ts";
import {
  ClienteResendAuthHttp,
  ErroEnvioEmailAuthResend,
  type InterfaceClienteResendAuth,
} from "./cliente_resend_auth.ts";
import {
  ErroPayloadEmailAuth,
  montarDespachosEmailAuth,
} from "./templates_email_auth.ts";
import {
  segredoWebhookEhValido,
  verificarAssinaturaWebhookAuth,
} from "./verificador_webhook_auth.ts";

const NOME_SERVICO_SENTRY = "supabase-enviar-email-auth";
const REGEX_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface OpcoesManipuladorEnviarEmailAuth {
  obterVariavelAmbiente?: (chave: string) => string | undefined;
  clientePerfil?: InterfaceClientePerfilAuth;
  clienteResend?: InterfaceClienteResendAuth;
  relatorSentry?: InterfaceRelatorSentry;
  relogio?: () => Date;
  agoraMs?: () => number;
  urlApiResend?: string;
  fetchFn?: typeof fetch;
}

function responderJson(
  corpo:
    | RespostaHookEnviarEmailAuth
    | RespostaSaudeEnviarEmailAuth
    | ErroEnviarEmailAuth,
  status: number,
  cabecalhosExtras?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...cabecalhosExtras,
    },
  });
}

function extrairTokenBearer(req: Request): string {
  const cabecalho = req.headers.get("Authorization")?.trim() ?? "";
  if (!cabecalho.toLowerCase().startsWith("bearer ")) {
    return "";
  }
  return cabecalho.slice(7).trim();
}

async function compararSegredoSha256TempoConstante(
  recebido: string,
  esperado: string,
): Promise<boolean> {
  const encoder = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(recebido)),
    crypto.subtle.digest("SHA-256", encoder.encode(esperado)),
  ]);
  const bytesA = new Uint8Array(hashA);
  const bytesB = new Uint8Array(hashB);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  return diff === 0;
}

function analisarEventoHook(corpoBruto: string): EventoHookEnviarEmailAuth {
  let bruto: unknown;
  try {
    bruto = JSON.parse(corpoBruto);
  } catch {
    throw new ErroPayloadEmailAuth("json_invalido", "Corpo JSON malformado.");
  }

  if (typeof bruto !== "object" || bruto === null || Array.isArray(bruto)) {
    throw new ErroPayloadEmailAuth(
      "payload_invalido",
      "O payload do hook deve ser um objeto JSON.",
    );
  }

  const registro = bruto as Record<string, unknown>;
  const usuario = registro.user;
  const emailData = registro.email_data;

  if (
    typeof usuario !== "object" ||
    usuario === null ||
    Array.isArray(usuario) ||
    typeof emailData !== "object" ||
    emailData === null ||
    Array.isArray(emailData)
  ) {
    throw new ErroPayloadEmailAuth(
      "payload_invalido",
      "Campos obrigatórios 'user' e 'email_data' ausentes ou inválidos.",
    );
  }

  const userObj = usuario as Record<string, unknown>;
  const emailObj = emailData as Record<string, unknown>;

  if (typeof userObj.id !== "string" || !REGEX_UUID.test(userObj.id.trim())) {
    throw new ErroPayloadEmailAuth(
      "user_id_invalido",
      "Campo obrigatório 'user.id' deve ser um UUID válido.",
    );
  }

  if (
    typeof emailObj.email_action_type !== "string" ||
    !emailObj.email_action_type.trim()
  ) {
    throw new ErroPayloadEmailAuth(
      "acao_ausente",
      "Campo obrigatório 'email_data.email_action_type' ausente.",
    );
  }

  return bruto as EventoHookEnviarEmailAuth;
}

/**
 * Cria o manipulador HTTP da Edge Function `enviar-email-auth`, permitindo injeção
 * determinística de clientes, relógio e relator Sentry nos testes e integrações.
 */
export function criarManipuladorEnviarEmailAuth(
  opcoes: OpcoesManipuladorEnviarEmailAuth = {},
): (req: Request) => Promise<Response> {
  const obterEnv =
    opcoes.obterVariavelAmbiente ?? ((chave: string) => Deno.env.get(chave));
  const relogio = opcoes.relogio ?? (() => new Date());
  const agoraMs = opcoes.agoraMs ?? Date.now;

  return async (req: Request): Promise<Response> => {
    if (req.method !== "GET" && req.method !== "POST") {
      return responderJson(
        {
          erro: "Método HTTP não suportado. Utilize POST para o hook ou GET para verificação de saúde.",
          codigo: "metodo_invalido",
        },
        400,
        { Allow: "GET, POST" },
      );
    }

    const dsnSentry = obterDsnSentryPadrao(obterEnv("SENTRY_DSN"));
    const ambienteSentry = obterEnv("SENTRY_ENVIRONMENT") ?? "producao";

    const supabaseUrl = (obterEnv("SUPABASE_URL") ?? "").trim().replace(/\/+$/, "");
    const chaveServiceRole = (obterEnv("SUPABASE_SERVICE_ROLE_KEY") ?? "").trim();
    if (!supabaseUrl || !chaveServiceRole) {
      await relatarErroSentry(
        new Error("Variáveis SUPABASE_URL ou SUPABASE_SERVICE_ROLE_KEY ausentes."),
        {
          dsn: dsnSentry,
          servico: NOME_SERVICO_SENTRY,
          ambiente: ambienteSentry,
          requisicao: req,
        },
        opcoes.relatorSentry,
      );
      return responderJson(
        {
          erro: "Configuração obrigatória do Supabase ausente.",
          codigo: "configuracao_ausente",
        },
        500,
      );
    }

    const chaveResend = (obterEnv("RESEND_API_KEY") ?? "").trim();
    const segredoHook = (obterEnv("SEND_EMAIL_HOOK_SECRET") ?? "").trim();
    const resendConfigurado = chaveResend.length > 0;
    const hookSecretConfigurado = segredoWebhookEhValido(segredoHook);

    const clientePerfil: InterfaceClientePerfilAuth =
      opcoes.clientePerfil ??
      new ClientePerfilAuthHttp({
        supabaseUrl,
        chaveServiceRole,
        fetchFn: opcoes.fetchFn,
      });

    // Sonda somente-leitura GET autenticada por service_role
    if (req.method === "GET") {
      const tokenRecebido = extrairTokenBearer(req);
      if (
        !tokenRecebido ||
        !(await compararSegredoSha256TempoConstante(tokenRecebido, chaveServiceRole))
      ) {
        return responderJson(
          {
            erro: "Autorização administrativa inválida ou ausente.",
            codigo: "nao_autorizado",
          },
          401,
        );
      }

      if (!resendConfigurado || !hookSecretConfigurado) {
        const erroConfig = new Error(
          `Segredos obrigatórios ausentes ou malformados em enviar-email-auth (resend=${resendConfigurado}, hook_secret=${hookSecretConfigurado}).`,
        );
        await relatarErroSentry(
          erroConfig,
          {
            dsn: dsnSentry,
            servico: NOME_SERVICO_SENTRY,
            ambiente: ambienteSentry,
            requisicao: req,
            tags: { modo: "saude" },
          },
          opcoes.relatorSentry,
        );
        return responderJson(
          {
            erro: erroConfig.message,
            codigo: "configuracao_ausente",
          },
          503,
        );
      }

      try {
        await clientePerfil.verificarSaudeBanco();
      } catch (erroBanco: unknown) {
        await relatarErroSentry(
          erroBanco,
          {
            dsn: dsnSentry,
            servico: NOME_SERVICO_SENTRY,
            ambiente: ambienteSentry,
            requisicao: req,
            tags: { modo: "saude" },
          },
          opcoes.relatorSentry,
        );
        return responderJson(
          {
            erro: "Falha ao verificar conectividade com public.perfis.",
            codigo: "dependencia_indisponivel",
          },
          503,
        );
      }

      return responderJson(
        {
          modo: "saude",
          verificado_em: relogio().toISOString(),
          resend_configurado: true,
          hook_secret_configurado: true,
        },
        200,
      );
    }

    // POST — Send Email Auth Hook
    if (!resendConfigurado || !hookSecretConfigurado) {
      const erroSegredos = new Error(
        "Segredos obrigatórios ausentes ou inválidos (RESEND_API_KEY e SEND_EMAIL_HOOK_SECRET).",
      );
      await relatarErroSentry(
        erroSegredos,
        {
          dsn: dsnSentry,
          servico: NOME_SERVICO_SENTRY,
          ambiente: ambienteSentry,
          requisicao: req,
        },
        opcoes.relatorSentry,
      );
      return responderJson(
        {
          erro: erroSegredos.message,
          codigo: "configuracao_ausente",
        },
        500,
      );
    }

    const corpoBruto = await req.text();
    const verificacao = await verificarAssinaturaWebhookAuth({
      cabecalhos: req.headers,
      corpoBruto,
      segredo: segredoHook,
      agoraMs,
    });
    if (!verificacao.valido) {
      return responderJson(
        {
          erro: "Assinatura HMAC Standard Webhooks ausente ou inválida.",
          codigo: "assinatura_invalida",
        },
        401,
      );
    }

    let evento: EventoHookEnviarEmailAuth;
    try {
      evento = analisarEventoHook(corpoBruto);
      // Pré-valida ação e credenciais antes de acionar PostgREST/Resend
      montarDespachosEmailAuth({
        evento,
        idiomaPerfil: null,
        supabaseUrl,
        webhookId: verificacao.webhookId,
      });
    } catch (erroPayload: unknown) {
      const erroTipado = erroPayload as ErroPayloadEmailAuth;
      return responderJson(
        {
          erro: erroTipado.message,
          codigo: erroTipado.codigo,
        },
        400,
      );
    }

    const userId = evento.user.id.trim();
    let idiomaPerfil: string | null;
    try {
      idiomaPerfil = await clientePerfil.obterIdiomaPreferido(userId);
    } catch (erroPerfil: unknown) {
      await relatarErroSentry(
        erroPerfil,
        {
          dsn: dsnSentry,
          servico: NOME_SERVICO_SENTRY,
          ambiente: ambienteSentry,
          requisicao: req,
          extras: { user_id: userId, etapa: "consulta_perfil" },
        },
        opcoes.relatorSentry,
      );
      return responderJson(
        {
          erro: "Falha ao consultar preferência de idioma do perfil.",
          codigo: "falha_consulta_perfil",
        },
        500,
      );
    }

    const despachos = montarDespachosEmailAuth({
      evento,
      idiomaPerfil,
      supabaseUrl,
      webhookId: verificacao.webhookId,
    });

    const clienteResend: InterfaceClienteResendAuth =
      opcoes.clienteResend ??
      new ClienteResendAuthHttp({
        apiKey: chaveResend,
        urlBase: opcoes.urlApiResend ?? obterEnv("RESEND_API_URL"),
        fetchFn: opcoes.fetchFn,
      });

    try {
      await Promise.all(
        despachos.map((despacho) =>
          clienteResend.enviarEmailAuth({
            userId,
            acao: despacho.acao,
            chaveIdempotencia: despacho.chaveIdempotencia,
            destinatarioEmail: despacho.destinatarioEmail,
            assunto: despacho.assunto,
            html: despacho.html,
            texto: despacho.texto,
          }),
        ),
      );
    } catch (erroEnvio: unknown) {
      const acao = despachos[0].acao;
      const erroHigienizado =
        erroEnvio instanceof ErroEnvioEmailAuthResend
          ? erroEnvio
          : new ErroEnvioEmailAuthResend(userId, acao, null, 1);
      await relatarErroSentry(
        erroHigienizado,
        {
          dsn: dsnSentry,
          servico: NOME_SERVICO_SENTRY,
          ambiente: ambienteSentry,
          requisicao: req,
          extras: {
            user_id: erroHigienizado.userId,
            acao: erroHigienizado.acao,
            status_http: erroHigienizado.statusHttp,
            tentativas: erroHigienizado.tentativas,
            etapa: "envio_email_resend",
          },
        },
        opcoes.relatorSentry,
      );
      return responderJson(
        {
          erro: "Falha ao entregar e-mail de autenticação via Resend.",
          codigo: "falha_envio_resend",
        },
        500,
      );
    }

    return responderJson({}, 200);
  };
}

if (import.meta.main) {
  Deno.serve(criarManipuladorEnviarEmailAuth());
}
