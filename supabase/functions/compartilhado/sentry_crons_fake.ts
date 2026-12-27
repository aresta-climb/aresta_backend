// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { extrairConfiguracaoDsn } from "./relator_sentry.ts";
import type {
  InterfaceRelatorSentryCrons,
  OpcoesCheckInSentry,
  StatusCheckInSentry,
} from "./sentry_crons.ts";

export type {
  InterfaceRelatorSentryCrons,
  OpcoesCheckInSentry,
  StatusCheckInSentry,
};

/** Registro capturado em memória para validação determinística em testes. */
export interface CheckInCapturadoSentry {
  monitorSlug: string;
  checkInId: string;
  status: StatusCheckInSentry;
  ambiente: string;
  duracaoSegundos?: number;
  expressaoCron?: string;
}

/**
 * Biblioteca Fake determinística em memória para validar check-ins do Sentry Crons
 * sem realizar requisições externas.
 */
export class RelatorSentryCronsFake implements InterfaceRelatorSentryCrons {
  public readonly checkIns: CheckInCapturadoSentry[] = [];
  public simularFalhaRede = false;

  public enviarCheckIn(opcoes: OpcoesCheckInSentry): Promise<boolean> {
    if (!extrairConfiguracaoDsn(opcoes.dsn) || this.simularFalhaRede) {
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
