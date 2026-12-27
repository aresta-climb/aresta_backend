// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { extrairConfiguracaoDsn } from "./relator_sentry.ts";

/** Status suportados pelo protocolo Sentry Crons (`type: "check_in"`). */
export type StatusCheckInSentry = "in_progress" | "ok" | "error";

/** Parâmetros para envio de um check-in do Sentry Crons. */
export interface OpcoesCheckInSentry {
  dsn?: string;
  monitorSlug: string;
  checkInId: string;
  status: StatusCheckInSentry;
  ambiente?: string;
  duracaoSegundos?: number;
  expressaoCron?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  maxTentativas?: number;
  esperarMs?: (ms: number) => Promise<void>;
  registrarDiagnostico?: (mensagem: string) => void;
}

/** Contrato comum para clientes de Sentry Crons (produção e fake determinístico). */
export interface InterfaceRelatorSentryCrons {
  enviarCheckIn(opcoes: OpcoesCheckInSentry): Promise<boolean>;
}

export const TIMEOUT_SENTRY_CRONS_PADRAO_MS = 5_000;
export const MAX_TENTATIVAS_SENTRY_CRONS_PADRAO = 3;
export const ATRASO_BASE_RETRY_SENTRY_CRONS_MS = 500;

/** Indica se o status HTTP do Sentry representa falha transitória elegível para nova tentativa. */
export function deveRetentarStatusHttpSentryCrons(status: number): boolean {
  return status === 429 || status >= 500;
}

/** Gera um identificador hexadecimal de 32 caracteres exigido pelo protocolo Sentry Crons. */
export function gerarIdCheckInSentry(): string {
  return crypto.randomUUID().replace(/-/g, "");
}

/**
 * Cliente HTTP leve para Sentry Crons (`type: "check_in"` via protocolo Envelope).
 * Permite detectar mortes abruptas de isolate (`hard-kill` / `504` / `WORKER_LIMIT`) fora do `catch`,
 * com retry exponencial curto em falhas transitórias (`429`, `5xx`, rede) e diagnóstico explícito
 * (sem silenciar perdas de check-in que geram falsos `missed`).
 */
export class RelatorSentryCrons implements InterfaceRelatorSentryCrons {
  public async enviarCheckIn(opcoes: OpcoesCheckInSentry): Promise<boolean> {
    const configDsn = extrairConfiguracaoDsn(opcoes.dsn);
    if (!configDsn) {
      return false;
    }

    const enviadoEm = new Date().toISOString();
    const cabecalhoEnvelope = JSON.stringify({
      sent_at: enviadoEm,
      dsn: configDsn.dsn,
    });
    const cabecalhoItem = JSON.stringify({
      type: "check_in",
      content_type: "application/json",
    });
    const payload: Record<string, unknown> = {
      check_in_id: opcoes.checkInId,
      monitor_slug: opcoes.monitorSlug,
      status: opcoes.status,
      environment: opcoes.ambiente ?? "producao",
      ...(opcoes.duracaoSegundos !== undefined
        ? { duration: opcoes.duracaoSegundos }
        : {}),
      ...(opcoes.expressaoCron
        ? {
          monitor_config: {
            schedule: {
              type: "crontab",
              value: opcoes.expressaoCron,
            },
            checkin_margin: 5,
            max_runtime: 5,
            timezone: "UTC",
          },
        }
        : {}),
    };

    const corpo = `${cabecalhoEnvelope}\n${cabecalhoItem}\n${
      JSON.stringify(payload)
    }\n`;
    const fetchFn = opcoes.fetchFn ?? fetch;
    const timeoutMs = opcoes.timeoutMs ?? TIMEOUT_SENTRY_CRONS_PADRAO_MS;
    const totalTentativas = Math.max(
      1,
      opcoes.maxTentativas ?? MAX_TENTATIVAS_SENTRY_CRONS_PADRAO,
    );
    const esperar = opcoes.esperarMs ??
      ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const registrar = opcoes.registrarDiagnostico ?? console.error;

    for (let tentativa = 1; tentativa <= totalTentativas; tentativa++) {
      try {
        const resp = await fetchFn(configDsn.urlEnvelope, {
          method: "POST",
          headers: { "Content-Type": "application/x-sentry-envelope" },
          body: corpo,
          signal: AbortSignal.timeout(timeoutMs),
        });
        await resp.body?.cancel();
        if (resp.ok) {
          return true;
        }
        if (!deveRetentarStatusHttpSentryCrons(resp.status)) {
          registrar(
            `[sentry-crons] Falha HTTP definitiva ${resp.status} ao enviar check-in '${opcoes.status}' para '${opcoes.monitorSlug}'.`,
          );
          return false;
        }
        registrar(
          `[sentry-crons] Falha HTTP transitória ${resp.status} ao enviar check-in '${opcoes.status}' para '${opcoes.monitorSlug}' (tentativa ${tentativa}/${totalTentativas}).`,
        );
      } catch (erro) {
        const detalhe = erro instanceof Error ? erro.message : String(erro);
        registrar(
          `[sentry-crons] Erro de rede ao enviar check-in '${opcoes.status}' para '${opcoes.monitorSlug}' (tentativa ${tentativa}/${totalTentativas}): ${detalhe}.`,
        );
      }

      if (tentativa < totalTentativas) {
        await esperar(
          ATRASO_BASE_RETRY_SENTRY_CRONS_MS * (2 ** (tentativa - 1)),
        );
      }
    }

    return false;
  }
}

export const relatorSentryCronsPadrao = new RelatorSentryCrons();

/** Função auxiliar para enviar check-in ao relator padrão ou a um fake injetado. */
export function enviarCheckInSentryCrons(
  opcoes: OpcoesCheckInSentry,
  relator: InterfaceRelatorSentryCrons = relatorSentryCronsPadrao,
): Promise<boolean> {
  return relator.enviarCheckIn(opcoes);
}
