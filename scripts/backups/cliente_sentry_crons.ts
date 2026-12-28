// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Cliente nativo de check-ins do **Sentry Crons** (`type: "check_in"`) sobre o protocolo
 * HTTP Envelope do Sentry, reutilizando `extrairConfiguracaoDsn` de `relator_sentry.ts`
 * sem dependências externas (`PMA-0058`).
 */

import {
  extrairConfiguracaoDsn,
  TIMEOUT_SENTRY_PADRAO_MS,
} from "../../supabase/functions/compartilhado/relator_sentry.ts";

export type StatusCheckInSentry = "in_progress" | "ok" | "error";

export interface ConfigMonitorSentryCron {
  schedule: { type: "crontab"; value: string };
  checkinMarginMinutos?: number;
  maxRuntimeMinutos?: number;
  timezone?: string;
}

export interface RequisicaoCheckInSentry {
  dsn?: string;
  monitorSlug: string;
  checkInId: string;
  status: StatusCheckInSentry;
  ambiente?: string;
  duracaoSegundos?: number;
  monitorConfig?: ConfigMonitorSentryCron;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

export interface InterfaceClienteSentryCrons {
  enviarCheckIn(req: RequisicaoCheckInSentry): Promise<boolean>;
}

/** Envia check-ins do Sentry Crons (`in_progress`, `ok`, `error`) via protocolo Envelope. */
export class ClienteSentryCrons implements InterfaceClienteSentryCrons {
  public async enviarCheckIn(req: RequisicaoCheckInSentry): Promise<boolean> {
    const configDsn = extrairConfiguracaoDsn(req.dsn);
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
        check_in_id: req.checkInId,
        monitor_slug: req.monitorSlug,
        status: req.status,
        environment: req.ambiente ?? "producao",
      };
      if (req.duracaoSegundos !== undefined) {
        payload.duration = req.duracaoSegundos;
      }
      if (req.monitorConfig) {
        payload.monitor_config = {
          schedule: req.monitorConfig.schedule,
          ...(req.monitorConfig.checkinMarginMinutos !== undefined
            ? { checkin_margin: req.monitorConfig.checkinMarginMinutos }
            : {}),
          ...(req.monitorConfig.maxRuntimeMinutos !== undefined
            ? { max_runtime: req.monitorConfig.maxRuntimeMinutos }
            : {}),
          timezone: req.monitorConfig.timezone ?? "Etc/UTC",
        };
      }

      const corpo = `${cabecalhoEnvelope}\n${cabecalhoItem}\n${
        JSON.stringify(payload)
      }\n`;
      const fetchFn = req.fetchFn ?? fetch;
      const resp = await fetchFn(configDsn.urlEnvelope, {
        method: "POST",
        headers: { "Content-Type": "application/x-sentry-envelope" },
        body: corpo,
        signal: AbortSignal.timeout(req.timeoutMs ?? TIMEOUT_SENTRY_PADRAO_MS),
      });
      await resp.body?.cancel();
      return resp.ok;
    } catch {
      return false;
    }
  }
}
