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

/** Evento capturado em memória para asserções determinísticas em testes. */
export interface EventoCapturadoSentryVm {
  mensagem: string;
  servico: string;
  ambiente: string;
  nivel: NivelAlertaSentryVm;
  fingerprint: string[];
  tags: Record<string, string>;
  extras: Record<string, unknown>;
}

/** Check-in capturado em memória para asserções determinísticas em testes. */
export interface CheckInCapturadoSentryVm {
  monitorSlug: string;
  checkInId: string;
  status: StatusCheckInSentryVm;
  ambiente: string;
  duracaoSegundos?: number;
  expressaoCron?: string;
}

/** Contrato comum entre o cliente HTTP de produção e o fake determinístico de testes. */
export interface InterfaceClienteSentryVm {
  enviarEvento(erro: unknown, opcoes: OpcoesEventoSentryVm): Promise<boolean>;
  enviarCheckIn(opcoes: OpcoesCheckInSentryVm): Promise<boolean>;
}

/**
 * Biblioteca Fake determinística em memória para validar eventos e check-ins
 * do monitor de saúde da VM GCP sem realizar requisições externas.
 */
export class ClienteSentryVmFake implements InterfaceClienteSentryVm {
  public readonly eventos: EventoCapturadoSentryVm[] = [];
  public readonly checkIns: CheckInCapturadoSentryVm[] = [];
  public readonly statusCheckInComFalha = new Set<StatusCheckInSentryVm>();
  public simularFalhaRede = false;

  public enviarEvento(
    erro: unknown,
    opcoes: OpcoesEventoSentryVm,
  ): Promise<boolean> {
    const dsn = opcoes.dsn?.trim() ?? "";
    if (!dsn || this.simularFalhaRede) {
      return Promise.resolve(false);
    }

    const mensagem = erro instanceof Error ? erro.message : String(erro);
    this.eventos.push({
      mensagem,
      servico: opcoes.servico,
      ambiente: opcoes.ambiente ?? "producao",
      nivel: opcoes.nivel ?? "error",
      fingerprint: [...(opcoes.fingerprint ?? [])],
      tags: { ...(opcoes.tags ?? {}) },
      extras: { ...(opcoes.extras ?? {}) },
    });
    return Promise.resolve(true);
  }

  public enviarCheckIn(opcoes: OpcoesCheckInSentryVm): Promise<boolean> {
    const dsn = opcoes.dsn?.trim() ?? "";
    if (
      !dsn ||
      this.simularFalhaRede ||
      this.statusCheckInComFalha.has(opcoes.status)
    ) {
      return Promise.resolve(false);
    }

    this.checkIns.push({
      monitorSlug: opcoes.monitorSlug,
      checkInId: opcoes.checkInId,
      status: opcoes.status,
      ambiente: opcoes.ambiente ?? "producao",
      ...(opcoes.duracaoSegundos !== undefined
        ? { duracaoSegundos: opcoes.duracaoSegundos }
        : {}),
      ...(opcoes.expressaoCron !== undefined
        ? { expressaoCron: opcoes.expressaoCron }
        : {}),
    });
    return Promise.resolve(true);
  }

  public limpar(): void {
    this.eventos.length = 0;
    this.checkIns.length = 0;
    this.statusCheckInComFalha.clear();
    this.simularFalhaRede = false;
  }
}
