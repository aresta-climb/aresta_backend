// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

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

/** Registro capturado em memória para validação determinística em testes. */
export interface CheckInCapturadoSentry {
  monitorSlug: string;
  checkInId: string;
  status: StatusCheckInSentry;
  ambiente: string;
  duracaoSegundos?: number;
  expressaoCron?: string;
}

/** Contrato comum para clientes de Sentry Crons (produção e fake determinístico). */
export interface InterfaceRelatorSentryCrons {
  enviarCheckIn(opcoes: OpcoesCheckInSentry): Promise<boolean>;
}

/**
 * Biblioteca Fake determinística em memória para validar check-ins do Sentry Crons
 * sem realizar requisições externas.
 */
export class RelatorSentryCronsFake implements InterfaceRelatorSentryCrons {
  public readonly checkIns: CheckInCapturadoSentry[] = [];
  public simularFalhaRede = false;

  public enviarCheckIn(opcoes: OpcoesCheckInSentry): Promise<boolean> {
    const dsn = opcoes.dsn?.trim() ?? "";
    if (!dsn || this.simularFalhaRede) {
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
    this.checkIns.length = 0;
    this.simularFalhaRede = false;
  }
}
