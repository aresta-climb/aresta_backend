// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Contrato e biblioteca Fake determinística do cliente de Feedbacks abertos `[Croqui]`
 * na GitHub REST API (`aresta-climb/aresta_db`).
 */

import type {
  FeedbackAbertoCroqui,
  RespostaFeedbacksCroqui,
} from "../../../aresta_api/openapi/generated/ts/painel.ts";

export interface InterfaceClienteGithubFeedbacks {
  listarFeedbacksAbertosCroqui(croquiId: string): Promise<RespostaFeedbacksCroqui>;
}

/**
 * Fake determinístico em memória para testes do roteador e jornada ponta a ponta
 * sem dependência de rede externa contra a GitHub REST API.
 */
export class ClienteGithubFeedbacksFake implements InterfaceClienteGithubFeedbacks {
  public erroForcado: string | null = null;
  public chamadas: string[] = [];
  public issuesPorCroqui: Map<string, FeedbackAbertoCroqui[]> = new Map([
    [
      "br_mg_cipo",
      [
        {
          numero: 42,
          titulo: "[Croqui | br_mg_cipo] Revisar graduação da Via Clássica",
          criado_em: "2026-12-20T14:00:00Z",
          labels: ["feedback:croqui", "pico:br_mg_cipo"],
          html_url: "https://github.com/aresta-climb/aresta_db/issues/42",
          comentarios: 2,
        },
      ],
    ],
  ]);

  public listarFeedbacksAbertosCroqui(
    croquiId: string,
  ): Promise<RespostaFeedbacksCroqui> {
    this.chamadas.push(croquiId);
    if (this.erroForcado) {
      return Promise.reject(new Error(this.erroForcado));
    }
    const itens = (this.issuesPorCroqui.get(croquiId) ?? []).map((item) => ({
      ...item,
      labels: [...item.labels],
    }));
    return Promise.resolve({
      croqui_id: croquiId,
      total_abertos: itens.length,
      itens,
      consultado_em: "2026-12-26T00:00:00Z",
    });
  }
}
