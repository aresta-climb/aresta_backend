// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Biblioteca Fake determinística do cliente HTTP que envia snapshots de métricas da
 * VM GCP para `POST /api/v1/painel/ingestao/vm-gcp` (PEA-0044).
 */

import type {
  InterfaceClienteIngestaoPainel,
  OpcoesEnvioIngestaoPainel,
  ResultadoEnvioIngestaoPainel,
  SnapshotIngestaoVmPainel,
} from "./cliente_ingestao_painel.ts";

/** Fake determinístico em memória para testes de `monitor_saude.ts`. */
export class ClienteIngestaoPainelFake implements InterfaceClienteIngestaoPainel {
  public readonly envios: Array<{
    urlDestino: string;
    token: string;
    snapshot: SnapshotIngestaoVmPainel;
  }> = [];
  public falhaForcada: string | null = null;

  public enviarSnapshot(
    opcoes: OpcoesEnvioIngestaoPainel,
  ): Promise<ResultadoEnvioIngestaoPainel> {
    this.envios.push({
      urlDestino: opcoes.urlDestino,
      token: opcoes.token,
      snapshot: structuredClone(opcoes.snapshot),
    });
    if (this.falhaForcada) {
      return Promise.resolve({
        enviado: false,
        statusHttp: null,
        erro: this.falhaForcada,
      });
    }
    return Promise.resolve({
      enviado: true,
      statusHttp: 202,
      erro: null,
    });
  }
}
