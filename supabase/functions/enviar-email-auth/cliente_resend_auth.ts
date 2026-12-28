// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

export const REMETENTE_EMAIL_CONTA_ARESTA = "Aresta Climb <conta@arestaclimb.com>";
export const RESPONDER_PARA_EMAIL_ARESTA = "contato@arestaclimb.com";
export const URL_API_RESEND_EMAILS = "https://api.resend.com/emails";
export const TIMEOUT_RESEND_AUTH_MS = 1_500;
export const ATRASOS_RETENTATIVA_AUTH_MS: readonly number[] = [250];

export interface ParametrosEnvioEmailAuth {
  userId: string;
  acao: string;
  chaveIdempotencia: string;
  destinatarioEmail: string;
  assunto: string;
  html: string;
  texto: string;
}

export interface ResultadoEnvioEmailAuthResend {
  id: string;
}

export interface InterfaceClienteResendAuth {
  enviarEmailAuth(
    parametros: ParametrosEnvioEmailAuth,
  ): Promise<ResultadoEnvioEmailAuthResend>;
}

/**
 * Erro higienizado de entrega via Resend sem endereço de e-mail, código OTP ou corpo bruto
 * (zero PII para relato seguro no Sentry).
 */
export class ErroEnvioEmailAuthResend extends Error {
  public readonly userId: string;
  public readonly acao: string;
  public readonly statusHttp: number | null;
  public readonly tentativas: number;

  constructor(
    userId: string,
    acao: string,
    statusHttp: number | null,
    tentativas: number,
  ) {
    super(
      `Falha ao enviar e-mail de autenticação via Resend (user_id=${userId}, acao=${acao}, status=${
        statusHttp ?? "rede"
      }, tentativas=${tentativas}).`,
    );
    this.name = "ErroEnvioEmailAuthResend";
    this.userId = userId;
    this.acao = acao;
    this.statusHttp = statusHttp;
    this.tentativas = tentativas;
  }
}

export interface OpcoesClienteResendAuthHttp {
  apiKey: string;
  urlBase?: string;
  fetchFn?: typeof fetch;
  aguardarMs?: (ms: number) => Promise<void>;
  atrasosRetentativaMs?: readonly number[];
  timeoutMs?: number;
}

function ehStatusRetentavel(status: number): boolean {
  return status === 429 || status >= 500;
}

/**
 * Cliente HTTP oficial da API Resend (`POST /emails`) ajustado ao orçamento de 5 segundos
 * do Supabase Send Email Auth Hook (`1500 ms` por tentativa + no máximo 1 retentativa de `250 ms`).
 */
export class ClienteResendAuthHttp implements InterfaceClienteResendAuth {
  private readonly apiKey: string;
  private readonly urlEndpoint: string;
  private readonly fetchFn: typeof fetch;
  private readonly aguardarMs: (ms: number) => Promise<void>;
  private readonly atrasosRetentativaMs: readonly number[];
  private readonly timeoutMs: number;

  constructor(opcoes: OpcoesClienteResendAuthHttp) {
    this.apiKey = opcoes.apiKey.trim();
    this.urlEndpoint = (opcoes.urlBase ?? URL_API_RESEND_EMAILS).trim();
    this.fetchFn = opcoes.fetchFn ?? fetch;
    this.aguardarMs = opcoes.aguardarMs ??
      ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.atrasosRetentativaMs =
      opcoes.atrasosRetentativaMs ?? ATRASOS_RETENTATIVA_AUTH_MS;
    this.timeoutMs = opcoes.timeoutMs ?? TIMEOUT_RESEND_AUTH_MS;
  }

  public async enviarEmailAuth(
    parametros: ParametrosEnvioEmailAuth,
  ): Promise<ResultadoEnvioEmailAuthResend> {
    const corpo = JSON.stringify({
      from: REMETENTE_EMAIL_CONTA_ARESTA,
      to: [parametros.destinatarioEmail],
      reply_to: RESPONDER_PARA_EMAIL_ARESTA,
      subject: parametros.assunto,
      html: parametros.html,
      text: parametros.texto,
    });

    const maxTentativas = 1 + this.atrasosRetentativaMs.length;

    for (let tentativa = 1; ; tentativa++) {
      try {
        const resposta = await this.fetchFn(this.urlEndpoint, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            "Content-Type": "application/json",
            "Idempotency-Key": parametros.chaveIdempotencia,
          },
          body: corpo,
          signal: AbortSignal.timeout(this.timeoutMs),
        });

        if (resposta.ok) {
          const dados = (await resposta.json()) as { id?: unknown };
          if (typeof dados.id !== "string" || dados.id.trim().length === 0) {
            throw new ErroEnvioEmailAuthResend(
              parametros.userId,
              parametros.acao,
              resposta.status,
              tentativa,
            );
          }
          return { id: dados.id };
        }

        const statusResposta = resposta.status;
        await resposta.body?.cancel();

        if (!ehStatusRetentavel(statusResposta) || tentativa >= maxTentativas) {
          throw new ErroEnvioEmailAuthResend(
            parametros.userId,
            parametros.acao,
            statusResposta,
            tentativa,
          );
        }
      } catch (erro) {
        if (erro instanceof ErroEnvioEmailAuthResend) {
          throw erro;
        }
        if (tentativa >= maxTentativas) {
          throw new ErroEnvioEmailAuthResend(
            parametros.userId,
            parametros.acao,
            null,
            tentativa,
          );
        }
      }

      await this.aguardarMs(this.atrasosRetentativaMs[tentativa - 1]);
    }
  }
}
