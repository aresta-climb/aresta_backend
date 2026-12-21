// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import type {
  InterfaceClienteSentryVm,
  OpcoesCheckInSentryVm,
  OpcoesEventoSentryVm,
} from "./cliente_sentry_vm_fake.ts";

export type {
  InterfaceClienteSentryVm,
  OpcoesCheckInSentryVm,
  OpcoesEventoSentryVm,
};

export const TIMEOUT_SENTRY_VM_PADRAO_MS = 5_000;

/** Componentes extraídos de um DSN válido do Sentry. */
export interface ConfiguracaoDsnSentryVm {
  dsn: string;
  chavePublica: string;
  idProjeto: string;
  urlEnvelope: string;
}

/**
 * Extrai a chave pública, o ID do projeto e a URL de ingestão Envelope (`/api/<id>/envelope/`)
 * de um DSN do Sentry. Retorna `null` caso esteja ausente ou malformado.
 */
export function extrairConfiguracaoDsnVm(
  dsnBruto?: string,
): ConfiguracaoDsnSentryVm | null {
  const dsn = dsnBruto?.trim() ?? "";
  if (!dsn) return null;

  try {
    const url = new URL(dsn);
    const chavePublica = url.username.trim();
    const partes = url.pathname.split("/").filter(Boolean);
    const idProjeto = partes[partes.length - 1] ?? "";
    if (!chavePublica || !idProjeto) {
      return null;
    }

    const prefixoBase = partes.slice(0, -1).join("/");
    const caminhoApi = prefixoBase
      ? `/${prefixoBase}/api/${idProjeto}/envelope/`
      : `/api/${idProjeto}/envelope/`;

    return {
      dsn,
      chavePublica,
      idProjeto,
      urlEnvelope: `${url.protocol}//${url.host}${caminhoApi}`,
    };
  } catch {
    return null;
  }
}

/** Gera identificador hexadecimal de 32 caracteres exigido pelo protocolo Sentry Crons. */
export function gerarIdCheckInSentryVm(): string {
  return crypto.randomUUID().replace(/-/g, "");
}

/**
 * Cliente HTTP autocontido para envio de eventos e check-ins Crons ao Sentry Envelope API
 * diretamente a partir do contêiner `monitor-saude` na VM GCP (zero dependências externas).
 */
export class ClienteSentryVmHttp implements InterfaceClienteSentryVm {
  public async enviarEvento(
    erro: unknown,
    opcoes: OpcoesEventoSentryVm,
  ): Promise<boolean> {
    const configDsn = extrairConfiguracaoDsnVm(opcoes.dsn);
    if (!configDsn) {
      return false;
    }

    try {
      const ehErro = erro instanceof Error;
      const tipoErro = ehErro ? erro.name || "Error" : "Error";
      const mensagem = ehErro ? erro.message : String(erro);
      const eventId = gerarIdCheckInSentryVm();
      const enviadoEm = new Date().toISOString();

      const cabecalhoEnvelope = JSON.stringify({
        event_id: eventId,
        sent_at: enviadoEm,
        dsn: configDsn.dsn,
      });
      const cabecalhoItem = JSON.stringify({
        type: "event",
        content_type: "application/json",
      });
      const payload: Record<string, unknown> = {
        event_id: eventId,
        timestamp: enviadoEm,
        platform: "javascript",
        level: opcoes.nivel ?? "error",
        environment: opcoes.ambiente ?? "producao",
        server_name: opcoes.servico,
        tags: {
          servico: opcoes.servico,
          ...(opcoes.tags ?? {}),
        },
        extra: {
          ...(opcoes.extras ?? {}),
        },
        exception: {
          values: [{ type: tipoErro, value: mensagem }],
        },
        ...(opcoes.fingerprint && opcoes.fingerprint.length > 0
          ? { fingerprint: opcoes.fingerprint }
          : {}),
      };

      return await this.postarEnvelope(
        configDsn.urlEnvelope,
        `${cabecalhoEnvelope}\n${cabecalhoItem}\n${JSON.stringify(payload)}\n`,
        opcoes.fetchFn,
        opcoes.timeoutMs,
      );
    } catch {
      return false;
    }
  }

  public async enviarCheckIn(opcoes: OpcoesCheckInSentryVm): Promise<boolean> {
    const configDsn = extrairConfiguracaoDsnVm(opcoes.dsn);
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
              schedule: { type: "crontab", value: opcoes.expressaoCron },
              checkin_margin: 5,
              max_runtime: 5,
              timezone: "UTC",
            },
          }
          : {}),
      };

      return await this.postarEnvelope(
        configDsn.urlEnvelope,
        `${cabecalhoEnvelope}\n${cabecalhoItem}\n${JSON.stringify(payload)}\n`,
        opcoes.fetchFn,
        opcoes.timeoutMs,
      );
    } catch {
      return false;
    }
  }

  private async postarEnvelope(
    urlEnvelope: string,
    corpo: string,
    fetchFn: typeof fetch = fetch,
    timeoutMs: number = TIMEOUT_SENTRY_VM_PADRAO_MS,
  ): Promise<boolean> {
    const resposta = await fetchFn(urlEnvelope, {
      method: "POST",
      headers: { "Content-Type": "application/x-sentry-envelope" },
      body: corpo,
      signal: AbortSignal.timeout(timeoutMs),
    });
    await resposta.body?.cancel();
    return resposta.ok;
  }
}

export const clienteSentryVmPadrao = new ClienteSentryVmHttp();
