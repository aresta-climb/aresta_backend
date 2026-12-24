// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0
//
// Supabase Edge Function: processar-exclusoes-agendadas (PEA-0036)
//
// Processa contas com carência de exclusão vencida (`exclusao_agendada_em <= now()`):
// 1. Autentica `service_role` via comparação SHA-256 em tempo constante.
// 2. Valida Fail-Fast os segredos obrigatórios (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
//    `R2_SERVING_ACCOUNT_ID`, `R2_SERVING_ACCESS_KEY_ID`, `R2_SERVING_SECRET_ACCESS_KEY` e
//    `RESEND_API_KEY`).
// 3. Em `{"dry_run": true}`, executa auditoria somente-leitura (`modo: "saude"`) do bucket R2
//    via S3 SigV4 (`ListObjectsV2 max-keys=1`), colunas de `public.perfis`, catálogo OpenAPI
//    PostgREST (corte limpo) e no-op UUID zero.
// 4. Em execução normal (`modo: "execucao"`), com guarda de tempo e Sentry Crons:
//    consulta e-mail no GoTrue Admin, limpa mídia no R2 diretamente via S3 SigV4, executa
//    `purgar_conta_agendada` transacionalmente e envia e-mail de confirmação localizado
//    (9 idiomas) via Resend sem jamais vazar e-mail (PII) para o Sentry.

import type {
  ErroProcessarExclusoesAgendadas,
  RequisicaoProcessarExclusoesAgendadas,
  RespostaProcessarExclusoesAgendadas,
} from "../../../aresta_api/openapi/generated/ts/perfil_admin.ts";
import {
  type InterfaceRelatorSentry,
  obterDsnSentryPadrao,
  relatarErroSentry,
} from "../compartilhado/relator_sentry.ts";
import {
  enviarCheckInSentryCrons,
  gerarIdCheckInSentry,
  type InterfaceRelatorSentryCrons,
} from "../compartilhado/sentry_crons.ts";
import {
  ClienteExclusoesSupabaseHttp,
  type InterfaceClienteExclusoesSupabase,
} from "./cliente_exclusoes_supabase.ts";
import {
  BUCKET_SERVING_PADRAO,
  ClienteMidiaR2SigV4,
  type InterfaceClienteMidiaR2,
} from "./cliente_midia_r2_sigv4.ts";
import {
  ClienteResendHttp,
  ErroEnvioEmailResend,
  type InterfaceClienteResend,
} from "./cliente_resend.ts";
import { renderizarEmailConfirmacaoExclusao } from "./templates_email_exclusao.ts";

const NOME_SERVICO_SENTRY = "supabase-processar-exclusoes-agendadas";
const MONITOR_SLUG_SENTRY_CRONS_PADRAO = "processar-exclusoes-agendadas";
const EXPRESSAO_CRON_EXCLUSOES = "15 4 * * *";
const LIMITE_EXECUCAO_PADRAO_MS = 40_000;

export interface OpcoesManipuladorProcessarExclusoes {
  obterVariavelAmbiente?: (chave: string) => string | undefined;
  clienteSupabase?: InterfaceClienteExclusoesSupabase;
  clienteMidiaR2?: InterfaceClienteMidiaR2;
  clienteResend?: InterfaceClienteResend;
  relatorSentry?: InterfaceRelatorSentry;
  relatorSentryCrons?: InterfaceRelatorSentryCrons;
  relogio?: () => Date;
  agoraMs?: () => number;
  limiteExecucaoMs?: number;
  urlEndpointR2Serving?: string;
  urlApiResend?: string;
  fetchFn?: typeof fetch;
}

function responderJson(
  corpo: RespostaProcessarExclusoesAgendadas | ErroProcessarExclusoesAgendadas,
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

async function lerRequisicaoBody(
  req: Request,
): Promise<{ ok: true; dryRun: boolean } | { ok: false; mensagem: string }> {
  const texto = (await req.text()).trim();
  if (!texto) {
    return { ok: true, dryRun: false };
  }
  let bruto: unknown;
  try {
    bruto = JSON.parse(texto);
  } catch {
    return { ok: false, mensagem: "Corpo JSON malformado." };
  }
  if (typeof bruto !== "object" || bruto === null || Array.isArray(bruto)) {
    return { ok: false, mensagem: "O corpo da requisição deve ser um objeto JSON." };
  }
  const requisicao = bruto as RequisicaoProcessarExclusoesAgendadas;
  if (
    requisicao.dry_run !== undefined &&
    typeof requisicao.dry_run !== "boolean"
  ) {
    return { ok: false, mensagem: "O campo 'dry_run' deve ser booleano." };
  }
  return { ok: true, dryRun: requisicao.dry_run === true };
}

/**
 * Cria o manipulador HTTP da Edge Function `processar-exclusoes-agendadas`, permitindo
 * injeção determinística de clientes, relógio e relatores Sentry nos testes e smoke tests.
 */
export function criarManipuladorProcessarExclusoes(
  opcoes: OpcoesManipuladorProcessarExclusoes = {},
): (req: Request) => Promise<Response> {
  const obterEnv =
    opcoes.obterVariavelAmbiente ?? ((chave: string) => Deno.env.get(chave));
  const relogio = opcoes.relogio ?? (() => new Date());
  const agoraMs = opcoes.agoraMs ?? Date.now;
  const limiteExecucaoMs = opcoes.limiteExecucaoMs ?? LIMITE_EXECUCAO_PADRAO_MS;

  return async (req: Request): Promise<Response> => {
    if (req.method !== "POST") {
      return responderJson(
        { erro: "metodo_nao_permitido", mensagem: "Use POST para acionar o processamento." },
        405,
        { Allow: "POST" },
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
          erro: "configuracao_ausente",
          mensagem: "Configuração obrigatória do Supabase ausente.",
        },
        500,
      );
    }

    const tokenRecebido = extrairTokenBearer(req);
    if (
      !tokenRecebido ||
      !(await compararSegredoSha256TempoConstante(tokenRecebido, chaveServiceRole))
    ) {
      return responderJson(
        { erro: "nao_autorizado", mensagem: "Autenticação service_role inválida ou ausente." },
        401,
      );
    }

    const entrada = await lerRequisicaoBody(req);
    if (!entrada.ok) {
      return responderJson(
        { erro: "payload_invalido", mensagem: entrada.mensagem },
        400,
      );
    }

    const r2AccountId = (obterEnv("R2_SERVING_ACCOUNT_ID") ?? "").trim();
    const r2AccessKeyId = (obterEnv("R2_SERVING_ACCESS_KEY_ID") ?? "").trim();
    const r2SecretAccessKey = (obterEnv("R2_SERVING_SECRET_ACCESS_KEY") ?? "").trim();
    const r2Bucket = (obterEnv("R2_BUCKET_SERVING") ?? "").trim() || BUCKET_SERVING_PADRAO;
    const chaveResend = (obterEnv("RESEND_API_KEY") ?? "").trim();
    if (!r2AccountId || !r2AccessKeyId || !r2SecretAccessKey || !chaveResend) {
      const erroSegredos = new Error(
        "Segredos obrigatórios ausentes ou inválidos (R2_SERVING_ACCOUNT_ID, R2_SERVING_ACCESS_KEY_ID, R2_SERVING_SECRET_ACCESS_KEY e RESEND_API_KEY).",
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
          erro: "configuracao_ausente",
          mensagem: erroSegredos.message,
        },
        500,
      );
    }

    const clienteSupabase: InterfaceClienteExclusoesSupabase =
      opcoes.clienteSupabase ??
      new ClienteExclusoesSupabaseHttp({
        supabaseUrl,
        chaveServiceRole,
        fetchFn: opcoes.fetchFn,
      });

    const clienteMidiaR2: InterfaceClienteMidiaR2 =
      opcoes.clienteMidiaR2 ??
      new ClienteMidiaR2SigV4({
        accountId: r2AccountId,
        accessKeyId: r2AccessKeyId,
        secretAccessKey: r2SecretAccessKey,
        bucket: r2Bucket,
        urlEndpointSobrescrita:
          opcoes.urlEndpointR2Serving ?? obterEnv("R2_SERVING_ENDPOINT_URL"),
        relogio,
        fetchFn: opcoes.fetchFn,
      });

    const clienteResend: InterfaceClienteResend =
      opcoes.clienteResend ??
      new ClienteResendHttp({
        apiKey: chaveResend,
        urlBase: opcoes.urlApiResend ?? obterEnv("RESEND_API_URL"),
        fetchFn: opcoes.fetchFn,
      });

    const verificadoEm = relogio().toISOString();

    if (entrada.dryRun) {
      try {
        await clienteMidiaR2.verificarSaude();
        await clienteSupabase.verificarSaudeBanco();
        return responderJson(
          {
            modo: "saude",
            verificado_em: verificadoEm,
            total_vencidas: 0,
            purgadas: 0,
            canceladas_antes_purga: 0,
            adiadas_erro_r2: 0,
            emails_enviados: 0,
            emails_com_falha: 0,
          },
          200,
        );
      } catch (erroSaude: unknown) {
        await relatarErroSentry(
          erroSaude,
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
            erro: "dependencia_indisponivel",
            mensagem: String(erroSaude),
          },
          503,
        );
      }
    }

    const monitorSlug =
      (obterEnv("SENTRY_CRONS_MONITOR_SLUG") ?? "").trim() ||
      MONITOR_SLUG_SENTRY_CRONS_PADRAO;
    const checkInId = gerarIdCheckInSentry();
    const inicioMs = agoraMs();

    await enviarCheckInSentryCrons(
      {
        dsn: dsnSentry,
        monitorSlug,
        checkInId,
        status: "in_progress",
        ambiente: ambienteSentry,
        expressaoCron: EXPRESSAO_CRON_EXCLUSOES,
      },
      opcoes.relatorSentryCrons,
    );

    try {
      const contasVencidas = await clienteSupabase.listarContasVencidas(verificadoEm);
      let purgadas = 0;
      let canceladasAntesPurga = 0;
      let adiadasErroR2 = 0;
      let emailsEnviados = 0;
      let emailsComFalha = 0;

      for (let i = 0; i < contasVencidas.length; i++) {
        if (agoraMs() - inicioMs >= limiteExecucaoMs) {
          const contasRestantes = contasVencidas.length - i;
          await relatarErroSentry(
            new Error(
              `Guarda de tempo acionada no lote de exclusões (${contasRestantes} conta(s) restante(s) para o próximo ciclo).`,
            ),
            {
              dsn: dsnSentry,
              servico: NOME_SERVICO_SENTRY,
              ambiente: ambienteSentry,
              nivel: "warning",
              extras: {
                contas_restantes: contasRestantes,
                limite_execucao_ms: limiteExecucaoMs,
              },
            },
            opcoes.relatorSentry,
          );
          break;
        }

        const conta = contasVencidas[i];

        // 1. Consulta e-mail no GoTrue antes da purga em cascata de auth.users
        let emailUsuario: string | null;
        try {
          emailUsuario = await clienteSupabase.obterEmailUsuarioAuth(conta.user_id);
        } catch (erroAuth: unknown) {
          await relatarErroSentry(
            erroAuth,
            {
              dsn: dsnSentry,
              servico: NOME_SERVICO_SENTRY,
              ambiente: ambienteSentry,
              extras: { autor_id_publico: conta.autor_id_publico, etapa: "gotrue_admin" },
            },
            opcoes.relatorSentry,
          );
          continue;
        }

        // 2. Remove mídias do perfil no R2 via S3 SigV4 privado (falha adia apenas esta conta)
        try {
          await clienteMidiaR2.removerMidiaPerfil(conta.autor_id_publico);
        } catch (erroR2: unknown) {
          adiadasErroR2++;
          await relatarErroSentry(
            erroR2,
            {
              dsn: dsnSentry,
              servico: NOME_SERVICO_SENTRY,
              ambiente: ambienteSentry,
              extras: { autor_id_publico: conta.autor_id_publico, etapa: "limpeza_r2" },
            },
            opcoes.relatorSentry,
          );
          continue;
        }

        // 3. Executa purga transacional definitiva no PostgreSQL (`FOR UPDATE`)
        let foiPurgada: boolean;
        try {
          foiPurgada = await clienteSupabase.purgarContaAgendada(conta.user_id);
        } catch (erroPurga: unknown) {
          await relatarErroSentry(
            erroPurga,
            {
              dsn: dsnSentry,
              servico: NOME_SERVICO_SENTRY,
              ambiente: ambienteSentry,
              extras: { autor_id_publico: conta.autor_id_publico, etapa: "purga_banco" },
            },
            opcoes.relatorSentry,
          );
          continue;
        }

        if (!foiPurgada) {
          canceladasAntesPurga++;
          try {
            await clienteSupabase.limparAvatarUrlPerfil(conta.user_id);
          } catch (erroLimparAvatar: unknown) {
            await relatarErroSentry(
              erroLimparAvatar,
              {
                dsn: dsnSentry,
                servico: NOME_SERVICO_SENTRY,
                ambiente: ambienteSentry,
                extras: {
                  autor_id_publico: conta.autor_id_publico,
                  etapa: "limpar_avatar_pos_cancelamento",
                },
              },
              opcoes.relatorSentry,
            );
          }
          await relatarErroSentry(
            new Error(
              `Conta ${conta.autor_id_publico} cancelou a exclusão entre a limpeza do R2 e o bloqueio FOR UPDATE; avatar_url foi limpo.`,
            ),
            {
              dsn: dsnSentry,
              servico: NOME_SERVICO_SENTRY,
              ambiente: ambienteSentry,
              nivel: "warning",
              extras: {
                autor_id_publico: conta.autor_id_publico,
                etapa: "cancelamento_concorrente_pos_r2",
              },
            },
            opcoes.relatorSentry,
          );
          continue;
        }

        purgadas++;

        // 4. Envia e-mail transacional de confirmação localizado via Resend (sem PII no Sentry)
        if (!emailUsuario) {
          await relatarErroSentry(
            new Error(
              `Conta ${conta.autor_id_publico} purgada sem endereço de e-mail disponível no GoTrue; confirmação por e-mail ignorada.`,
            ),
            {
              dsn: dsnSentry,
              servico: NOME_SERVICO_SENTRY,
              ambiente: ambienteSentry,
              nivel: "warning",
              extras: {
                autor_id_publico: conta.autor_id_publico,
                etapa: "email_ausente",
              },
            },
            opcoes.relatorSentry,
          );
          continue;
        }

        const emailRenderizado = renderizarEmailConfirmacaoExclusao({
          autorNomePublico: conta.autor_nome_publico,
          idiomaPreferido: conta.idioma_preferido,
        });

        try {
          await clienteResend.enviarEmailConfirmacaoExclusao({
            userId: conta.user_id,
            autorIdPublico: conta.autor_id_publico,
            destinatarioEmail: emailUsuario,
            assunto: emailRenderizado.assunto,
            html: emailRenderizado.html,
            texto: emailRenderizado.texto,
          });
          emailsEnviados++;
        } catch (erroEmail: unknown) {
          emailsComFalha++;
          const erroHigienizado =
            erroEmail instanceof ErroEnvioEmailResend
              ? erroEmail
              : new ErroEnvioEmailResend(conta.autor_id_publico, null, 1);
          await relatarErroSentry(
            erroHigienizado,
            {
              dsn: dsnSentry,
              servico: NOME_SERVICO_SENTRY,
              ambiente: ambienteSentry,
              extras: {
                autor_id_publico: erroHigienizado.autorIdPublico,
                status_http: erroHigienizado.statusHttp,
                tentativas: erroHigienizado.tentativas,
                etapa: "envio_email_resend",
              },
            },
            opcoes.relatorSentry,
          );
        }
      }

      await enviarCheckInSentryCrons(
        {
          dsn: dsnSentry,
          monitorSlug,
          checkInId,
          status: "ok",
          ambiente: ambienteSentry,
          duracaoSegundos: Math.max(0, (agoraMs() - inicioMs) / 1000),
        },
        opcoes.relatorSentryCrons,
      );

      return responderJson(
        {
          modo: "execucao",
          verificado_em: verificadoEm,
          total_vencidas: contasVencidas.length,
          purgadas,
          canceladas_antes_purga: canceladasAntesPurga,
          adiadas_erro_r2: adiadasErroR2,
          emails_enviados: emailsEnviados,
          emails_com_falha: emailsComFalha,
        },
        200,
      );
    } catch (erroFatal: unknown) {
      await relatarErroSentry(
        erroFatal,
        {
          dsn: dsnSentry,
          servico: NOME_SERVICO_SENTRY,
          ambiente: ambienteSentry,
          requisicao: req,
          tags: { modo: "execucao" },
        },
        opcoes.relatorSentry,
      );
      await enviarCheckInSentryCrons(
        {
          dsn: dsnSentry,
          monitorSlug,
          checkInId,
          status: "error",
          ambiente: ambienteSentry,
          duracaoSegundos: Math.max(0, (agoraMs() - inicioMs) / 1000),
        },
        opcoes.relatorSentryCrons,
      );
      return responderJson(
        {
          erro: "falha_interna_exclusoes",
          mensagem: String(erroFatal),
        },
        500,
      );
    }
  };
}

if (import.meta.main) {
  Deno.serve(criarManipuladorProcessarExclusoes());
}
