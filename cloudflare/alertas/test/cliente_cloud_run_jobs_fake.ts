// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import type {
  InterfaceClienteCloudRunJobs,
  OpcoesExecutarCloudRunJob,
  ResultadoExecutarCloudRunJob,
} from "../src/tipos.ts";

/**
 * Implementação Fake determinística em memória do cliente GCP Cloud Run Jobs para testes comportamentais.
 */
export class ClienteCloudRunJobsFake implements InterfaceClienteCloudRunJobs {
  public readonly execucoesSolicitadas: OpcoesExecutarCloudRunJob[] = [];
  public deveFalhar = false;
  public statusFalha = 503;
  public mensagemFalha = "Cloud Run Jobs API indisponível";

  async executarJob(
    opcoes: OpcoesExecutarCloudRunJob,
  ): Promise<ResultadoExecutarCloudRunJob> {
    this.execucoesSolicitadas.push({ ...opcoes });

    if (this.deveFalhar) {
      return {
        sucesso: false,
        statusHttp: this.statusFalha,
        erro: this.mensagemFalha,
      };
    }

    const numero = this.execucoesSolicitadas.length;
    return {
      sucesso: true,
      statusHttp: 200,
      operacaoNome:
        `projects/${opcoes.projectId}/locations/${opcoes.region}/operations/op-fake-${numero}`,
    };
  }

  limpar(): void {
    this.execucoesSolicitadas.length = 0;
    this.deveFalhar = false;
    this.statusFalha = 503;
    this.mensagemFalha = "Cloud Run Jobs API indisponível";
  }
}
