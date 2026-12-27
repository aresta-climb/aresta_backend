// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  extrairConfiguracaoDsnVm,
  type InterfaceClienteSentryVm,
  type NivelAlertaSentryVm,
  type OpcoesCheckInSentryVm,
  type OpcoesEventoSentryVm,
  type StatusCheckInSentryVm,
} from "./cliente_sentry_vm.ts";

export type {
  InterfaceClienteSentryVm,
  NivelAlertaSentryVm,
  OpcoesCheckInSentryVm,
  OpcoesEventoSentryVm,
  StatusCheckInSentryVm,
};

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
    if (!extrairConfiguracaoDsnVm(opcoes.dsn) || this.simularFalhaRede) {
      return Promise.resolve(false);
    }

    const mensagem = erro instanceof Error ? erro.message : String(erro);
    this.eventos.push({
      mensagem,
      servico: opcoes.servico,
      ambiente: opcoes.ambiente ?? "producao",
      nivel: opcoes.nivel ?? "error",
      fingerprint: [...(opcoes.fingerprint ?? [])],
      tags: {
        servico: opcoes.servico,
        ...(opcoes.tags ?? {}),
      },
      extras: { ...(opcoes.extras ?? {}) },
    });
    return Promise.resolve(true);
  }

  public enviarCheckIn(opcoes: OpcoesCheckInSentryVm): Promise<boolean> {
    if (
      !extrairConfiguracaoDsnVm(opcoes.dsn) ||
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
