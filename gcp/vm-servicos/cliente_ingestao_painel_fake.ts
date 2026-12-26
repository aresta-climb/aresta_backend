// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Contrato e biblioteca Fake determinística do cliente HTTP que envia snapshots de
 * métricas da VM GCP para `POST /api/v1/painel/ingestao/vm-gcp` (PEA-0044).
 */

export interface ContainerDegradadoIngestaoVm {
  nome: string;
  estado: string;
  detalhe?: string | null;
}

export interface SnapshotIngestaoVmPainel {
  ts?: string;
  ram_pct: number;
  disco_pct: number;
  load_1m: number;
  load_5m: number;
  load_15m: number;
  containers_saudaveis: number;
  containers_degradados: ContainerDegradadoIngestaoVm[];
}

export interface OpcoesEnvioIngestaoPainel {
  urlDestino: string;
  token: string;
  snapshot: SnapshotIngestaoVmPainel;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

export interface ResultadoEnvioIngestaoPainel {
  enviado: boolean;
  statusHttp: number | null;
  erro: string | null;
}

export interface InterfaceClienteIngestaoPainel {
  enviarSnapshot(
    opcoes: OpcoesEnvioIngestaoPainel,
  ): Promise<ResultadoEnvioIngestaoPainel>;
}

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
