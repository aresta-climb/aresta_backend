// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Cliente HTTP autocontido para envio periódico dos snapshots de métricas da VM GCP
 * ao endpoint autenticado `POST /api/v1/painel/ingestao/vm-gcp` (PEA-0044).
 *
 * Mantém zero imports externos a `gcp/vm-servicos/` para compatibilidade com o
 * contexto enxuto do `Dockerfile.monitor`; a paridade com `aresta_api` é garantida
 * em tempo de teste por `cliente_ingestao_painel_test.ts`.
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

export const URL_INGESTAO_VM_PAINEL_PADRAO =
  "https://painel.arestaclimb.com/api/v1/painel/ingestao/vm-gcp";
export const TIMEOUT_INGESTAO_PAINEL_MS = 5_000;

export interface MetricasEntradaIngestaoVm {
  memoria: { percentualUso: number };
  disco: { percentualUso: number };
  carga: { media1m: number; media5m: number; media15m: number };
  containers: {
    saudaveis: string[];
    degradados: Array<{ nome: string; estado: string; status: string }>;
  };
}

/** Converte `MetricasVm` no payload canônico esperado por `POST /api/v1/painel/ingestao/vm-gcp`. */
export function montarSnapshotIngestaoPainel(
  metricas: MetricasEntradaIngestaoVm,
  tsIso: string,
): SnapshotIngestaoVmPainel {
  return {
    ts: tsIso,
    ram_pct: metricas.memoria.percentualUso,
    disco_pct: metricas.disco.percentualUso,
    load_1m: metricas.carga.media1m,
    load_5m: metricas.carga.media5m,
    load_15m: metricas.carga.media15m,
    containers_saudaveis: metricas.containers.saudaveis.length,
    containers_degradados: metricas.containers.degradados.map((c) => ({
      nome: c.nome,
      estado: c.estado,
      detalhe: c.status,
    })),
  };
}

/** Implementação HTTP de produção com `AbortSignal.timeout`. */
export class ClienteIngestaoPainelHttp implements InterfaceClienteIngestaoPainel {
  public async enviarSnapshot(
    opcoes: OpcoesEnvioIngestaoPainel,
  ): Promise<ResultadoEnvioIngestaoPainel> {
    const fetchFn = opcoes.fetchFn ?? fetch;
    const timeoutMs = opcoes.timeoutMs ?? TIMEOUT_INGESTAO_PAINEL_MS;
    try {
      const resp = await fetchFn(opcoes.urlDestino, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${opcoes.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(opcoes.snapshot),
        signal: AbortSignal.timeout(timeoutMs),
      });
      await resp.body?.cancel();
      if (!resp.ok) {
        return {
          enviado: false,
          statusHttp: resp.status,
          erro: `HTTP ${resp.status}`,
        };
      }
      return {
        enviado: true,
        statusHttp: resp.status,
        erro: null,
      };
    } catch (erro) {
      const mensagem = erro instanceof Error ? erro.message : String(erro);
      return {
        enviado: false,
        statusHttp: null,
        erro: mensagem,
      };
    }
  }
}

export const clienteIngestaoPainelPadrao = new ClienteIngestaoPainelHttp();
