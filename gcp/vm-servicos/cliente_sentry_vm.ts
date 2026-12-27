// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/** Níveis de severidade suportados pelo cliente Sentry da VM de serviços GCP. */
export type NivelAlertaSentryVm = "warning" | "error" | "fatal";

/** Status suportados pelo protocolo Sentry Crons (`type: "check_in"`). */
export type StatusCheckInSentryVm = "in_progress" | "ok" | "error";

/** Opções para envio de evento de erro/alerta ao Sentry Envelope API. */
export interface OpcoesEventoSentryVm {
  dsn?: string;
  servico: string;
  ambiente?: string;
  nivel?: NivelAlertaSentryVm;
  fingerprint?: string[];
  tags?: Record<string, string>;
  extras?: Record<string, unknown>;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  maxTentativas?: number;
  esperarMs?: (ms: number) => Promise<void>;
  registrarDiagnostico?: (mensagem: string) => void;
}

/** Opções para envio de check-in periódico ao Sentry Crons. */
export interface OpcoesCheckInSentryVm {
  dsn?: string;
  monitorSlug: string;
  checkInId: string;
  status: StatusCheckInSentryVm;
  ambiente?: string;
  duracaoSegundos?: number;
  expressaoCron?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  maxTentativas?: number;
  esperarMs?: (ms: number) => Promise<void>;
  registrarDiagnostico?: (mensagem: string) => void;
}

/** Contrato comum entre o cliente HTTP de produção e o fake determinístico de testes. */
export interface InterfaceClienteSentryVm {
  enviarEvento(erro: unknown, opcoes: OpcoesEventoSentryVm): Promise<boolean>;
  enviarCheckIn(opcoes: OpcoesCheckInSentryVm): Promise<boolean>;
}

export const TIMEOUT_SENTRY_VM_PADRAO_MS = 5_000;
export const MAX_TENTATIVAS_SENTRY_VM_PADRAO = 3;
export const ATRASO_BASE_RETRY_SENTRY_VM_MS = 1_000;

/** Indica se o status HTTP do Sentry representa falha transitória elegível para nova tentativa. */
export function deveRetentarStatusHttpSentry(status: number): boolean {
  return status === 429 || status >= 500;
}

interface OpcoesEnvioEnvelope {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  maxTentativas?: number;
  esperarMs?: (ms: number) => Promise<void>;
  registrarDiagnostico?: (mensagem: string) => void;
}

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
  public enviarEvento(
    erro: unknown,
    opcoes: OpcoesEventoSentryVm,
  ): Promise<boolean> {
    const configDsn = extrairConfiguracaoDsnVm(opcoes.dsn);
    if (!configDsn) {
      return Promise.resolve(false);
    }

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

    return this.postarEnvelope(
      configDsn.urlEnvelope,
      `${cabecalhoEnvelope}\n${cabecalhoItem}\n${JSON.stringify(payload)}\n`,
      opcoes,
    );
  }

  public enviarCheckIn(opcoes: OpcoesCheckInSentryVm): Promise<boolean> {
    const configDsn = extrairConfiguracaoDsnVm(opcoes.dsn);
    if (!configDsn) {
      return Promise.resolve(false);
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
            schedule: { type: "crontab", value: opcoes.expressaoCron },
            checkin_margin: 5,
            max_runtime: 5,
            timezone: "UTC",
          },
        }
        : {}),
    };

    return this.postarEnvelope(
      configDsn.urlEnvelope,
      `${cabecalhoEnvelope}\n${cabecalhoItem}\n${JSON.stringify(payload)}\n`,
      opcoes,
    );
  }

  private async postarEnvelope(
    urlEnvelope: string,
    corpo: string,
    opcoes: OpcoesEnvioEnvelope,
  ): Promise<boolean> {
    const fetchFn = opcoes.fetchFn ?? fetch;
    const timeoutMs = opcoes.timeoutMs ?? TIMEOUT_SENTRY_VM_PADRAO_MS;
    const totalTentativas = Math.max(
      1,
      opcoes.maxTentativas ?? MAX_TENTATIVAS_SENTRY_VM_PADRAO,
    );
    const esperar = opcoes.esperarMs ??
      ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const registrar = opcoes.registrarDiagnostico ?? console.error;

    for (let tentativa = 1; tentativa <= totalTentativas; tentativa++) {
      try {
        const resposta = await fetchFn(urlEnvelope, {
          method: "POST",
          headers: { "Content-Type": "application/x-sentry-envelope" },
          body: corpo,
          signal: AbortSignal.timeout(timeoutMs),
        });
        await resposta.body?.cancel();
        if (resposta.ok) {
          return true;
        }
        if (!deveRetentarStatusHttpSentry(resposta.status)) {
          registrar(
            `[cliente-sentry-vm] Falha HTTP definitiva ${resposta.status} ao enviar envelope para ${urlEnvelope}.`,
          );
          return false;
        }
        registrar(
          `[cliente-sentry-vm] Falha HTTP transitória ${resposta.status} na tentativa ${tentativa}/${totalTentativas}.`,
        );
      } catch (erro) {
        const detalhe = erro instanceof Error ? erro.message : String(erro);
        registrar(
          `[cliente-sentry-vm] Erro de rede na tentativa ${tentativa}/${totalTentativas}: ${detalhe}.`,
        );
      }

      if (tentativa < totalTentativas) {
        await esperar(ATRASO_BASE_RETRY_SENTRY_VM_MS * (2 ** (tentativa - 1)));
      }
    }

    return false;
  }
}

export const clienteSentryVmPadrao = new ClienteSentryVmHttp();
