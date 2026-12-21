// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { extrairConfiguracaoDsn } from "./relator_sentry.ts";
import type {
  InterfaceRelatorSentryCrons,
  OpcoesCheckInSentry,
  StatusCheckInSentry,
} from "./sentry_crons_fake.ts";

export type {
  InterfaceRelatorSentryCrons,
  OpcoesCheckInSentry,
  StatusCheckInSentry,
};

export const TIMEOUT_SENTRY_CRONS_PADRAO_MS = 5_000;

/** Gera um identificador hexadecimal de 32 caracteres exigido pelo protocolo Sentry Crons. */
export function gerarIdCheckInSentry(): string {
  return crypto.randomUUID().replace(/-/g, "");
}

/**
 * Cliente HTTP leve para Sentry Crons (`type: "check_in"` via protocolo Envelope).
 * Permite detectar mortes abruptas de isolate (`hard-kill` / `504` / `WORKER_LIMIT`) fora do `catch`.
 */
export class RelatorSentryCrons implements InterfaceRelatorSentryCrons {
  public async enviarCheckIn(opcoes: OpcoesCheckInSentry): Promise<boolean> {
    const configDsn = extrairConfiguracaoDsn(opcoes.dsn);
    if (!configDsn) {
      return false;
    }

    try {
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
      const resp = await fetchFn(configDsn.urlEnvelope, {
        method: "POST",
        headers: { "Content-Type": "application/x-sentry-envelope" },
        body: corpo,
        signal: AbortSignal.timeout(
          opcoes.timeoutMs ?? TIMEOUT_SENTRY_CRONS_PADRAO_MS,
        ),
      });
      await resp.body?.cancel();
      return resp.ok;
    } catch {
      return false;
    }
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
