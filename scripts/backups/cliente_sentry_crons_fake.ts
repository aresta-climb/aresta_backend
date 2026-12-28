// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Biblioteca `test-only` de Fake determinístico em memória para `InterfaceClienteSentryCrons`.
 */

import type {
  InterfaceClienteSentryCrons,
  RequisicaoCheckInSentry,
} from "./cliente_sentry_crons.ts";

export type { InterfaceClienteSentryCrons, RequisicaoCheckInSentry };

export class ClienteSentryCronsFake implements InterfaceClienteSentryCrons {
  public readonly checkIns: RequisicaoCheckInSentry[] = [];
  public falharProximoEnvio = false;

  public enviarCheckIn(req: RequisicaoCheckInSentry): Promise<boolean> {
    if (this.falharProximoEnvio) {
      this.falharProximoEnvio = false;
      return Promise.resolve(false);
    }
    this.checkIns.push(req);
    return Promise.resolve(true);
  }
}
