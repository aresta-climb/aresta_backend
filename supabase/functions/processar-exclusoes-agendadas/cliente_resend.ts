// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

export const REMETENTE_EMAIL_CONTA_ARESTA = "Aresta Climb <conta@arestaclimb.com>";
export const RESPONDER_PARA_EMAIL_ARESTA = "contato@arestaclimb.com";
export const URL_API_RESEND_EMAILS = "https://api.resend.com/emails";
export const ATRASOS_RETENTATIVA_RESEND_MS: readonly number[] = [500, 1500];

export interface ParametrosEnvioEmailExclusao {
  userId: string;
  autorIdPublico: string;
  destinatarioEmail: string;
  assunto: string;
  html: string;
  texto: string;
}

export interface ResultadoEnvioEmailResend {
  id: string;
}

export interface InterfaceClienteResend {
  enviarEmailConfirmacaoExclusao(
    parametros: ParametrosEnvioEmailExclusao,
  ): Promise<ResultadoEnvioEmailResend>;
}

/**
 * Erro higienizado de entrega via Resend que jamais contém o endereço de e-mail
 * do destinatário ou o corpo bruto da API (zero PII para relato seguro no Sentry).
 */
export class ErroEnvioEmailResend extends Error {
  public readonly autorIdPublico: string;
  public readonly statusHttp: number | null;
  public readonly tentativas: number;

  constructor(
    autorIdPublico: string,
    statusHttp: number | null,
    tentativas: number,
  ) {
    super(
      `Falha ao enviar e-mail de confirmação de exclusão via Resend (autor_id_publico=${autorIdPublico}, status=${
        statusHttp ?? "rede"
      }, tentativas=${tentativas}).`,
    );
    this.name = "ErroEnvioEmailResend";
    this.autorIdPublico = autorIdPublico;
    this.statusHttp = statusHttp;
    this.tentativas = tentativas;
  }
}

export interface OpcoesClienteResendHttp {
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
 * Constrói a chave determinística `Idempotency-Key` para impedir envios duplicados
 * em caso de retentativa de rede ou reexecução do job.
 */
export function construirChaveIdempotenciaExclusao(userId: string): string {
  return `exclusao-conta-${userId}`;
}

/**
 * Cliente HTTP oficial da API Resend (`POST /emails`) com remetente dedicado
 * `conta@arestaclimb.com`, `reply_to` para `contato@arestaclimb.com`, `Idempotency-Key`
 * e até 2 retentativas rápidas (`500 ms`, `1500 ms`) em `429`/`5xx`/rede.
 */
export class ClienteResendHttp implements InterfaceClienteResend {
  private readonly apiKey: string;
  private readonly urlEndpoint: string;
  private readonly fetchFn: typeof fetch;
  private readonly aguardarMs: (ms: number) => Promise<void>;
  private readonly atrasosRetentativaMs: readonly number[];
  private readonly timeoutMs: number;

  constructor(opcoes: OpcoesClienteResendHttp) {
    this.apiKey = opcoes.apiKey.trim();
    this.urlEndpoint = (opcoes.urlBase ?? URL_API_RESEND_EMAILS).trim();
    this.fetchFn = opcoes.fetchFn ?? fetch;
    this.aguardarMs = opcoes.aguardarMs ??
      ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.atrasosRetentativaMs =
      opcoes.atrasosRetentativaMs ?? ATRASOS_RETENTATIVA_RESEND_MS;
    this.timeoutMs = opcoes.timeoutMs ?? 10_000;
  }

  public async enviarEmailConfirmacaoExclusao(
    parametros: ParametrosEnvioEmailExclusao,
  ): Promise<ResultadoEnvioEmailResend> {
    const idempotencyKey = construirChaveIdempotenciaExclusao(parametros.userId);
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
            "Idempotency-Key": idempotencyKey,
          },
          body: corpo,
          signal: AbortSignal.timeout(this.timeoutMs),
        });

        if (resposta.ok) {
          const dados = (await resposta.json()) as { id?: unknown };
          if (typeof dados.id !== "string" || dados.id.trim().length === 0) {
            throw new ErroEnvioEmailResend(
              parametros.autorIdPublico,
              resposta.status,
              tentativa,
            );
          }
          return { id: dados.id };
        }

        const statusResposta = resposta.status;
        await resposta.body?.cancel();

        if (!ehStatusRetentavel(statusResposta) || tentativa >= maxTentativas) {
          throw new ErroEnvioEmailResend(
            parametros.autorIdPublico,
            statusResposta,
            tentativa,
          );
        }
      } catch (erro) {
        if (erro instanceof ErroEnvioEmailResend) {
          throw erro;
        }
        if (tentativa >= maxTentativas) {
          throw new ErroEnvioEmailResend(
            parametros.autorIdPublico,
            null,
            tentativa,
          );
        }
      }

      await this.aguardarMs(this.atrasosRetentativaMs[tentativa - 1]);
    }
  }
}
