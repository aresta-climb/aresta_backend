// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { construirRotaAdminMidiaPerfil } from "../../../aresta_api/openapi/generated/ts/identidade_perfil.ts";
import {
  ROTA_VERIFICAR_SAUDE_ADMIN_MIDIA_PERFIL,
  type RespostaRemocaoMidiaPerfil,
  type RespostaSaudeAdminMidiaPerfil,
  URL_SERVIDOR_PADRAO as URL_WORKER_MIDIA_PADRAO,
} from "../../../aresta_api/openapi/generated/ts/midia_perfil.ts";

export interface InterfaceClienteMidiaAdminR2 {
  removerMidiaPerfil(autorIdPublico: string): Promise<RespostaRemocaoMidiaPerfil>;
  verificarSaude(): Promise<RespostaSaudeAdminMidiaPerfil>;
}

export interface OpcoesClienteMidiaAdminR2Http {
  tokenAdmin: string;
  urlBase?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Cliente HTTP autenticado para as rotas administrativas do Worker Cloudflare R2
 * (`serving.arestaclimb.com/api/v1/admin/perfil/*`), importando URLs e rotas
 * diretamente dos contratos gerados em `aresta_api`.
 */
export class ClienteMidiaAdminR2Http implements InterfaceClienteMidiaAdminR2 {
  private readonly tokenAdmin: string;
  private readonly urlBase: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(opcoes: OpcoesClienteMidiaAdminR2Http) {
    this.tokenAdmin = opcoes.tokenAdmin.trim();
    this.urlBase = (opcoes.urlBase ?? URL_WORKER_MIDIA_PADRAO)
      .trim()
      .replace(/\/+$/, "");
    this.fetchFn = opcoes.fetchFn ?? fetch;
    this.timeoutMs = opcoes.timeoutMs ?? 15_000;
  }

  public async removerMidiaPerfil(
    autorIdPublico: string,
  ): Promise<RespostaRemocaoMidiaPerfil> {
    const rota = construirRotaAdminMidiaPerfil(autorIdPublico);
    const resposta = await this.fetchFn(`${this.urlBase}${rota}`, {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${this.tokenAdmin}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!resposta.ok) {
      await resposta.body?.cancel();
      throw new Error(
        `Worker R2 falhou ao remover mídia do perfil ${autorIdPublico} (HTTP ${resposta.status}).`,
      );
    }
    return (await resposta.json()) as RespostaRemocaoMidiaPerfil;
  }

  public async verificarSaude(): Promise<RespostaSaudeAdminMidiaPerfil> {
    const resposta = await this.fetchFn(
      `${this.urlBase}${ROTA_VERIFICAR_SAUDE_ADMIN_MIDIA_PERFIL}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${this.tokenAdmin}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      },
    );
    if (!resposta.ok) {
      await resposta.body?.cancel();
      throw new Error(
        `Worker R2 retornou falha na verificação administrativa de saúde (HTTP ${resposta.status}).`,
      );
    }
    const dados = (await resposta.json()) as RespostaSaudeAdminMidiaPerfil;
    if (dados.status !== "ok") {
      throw new Error("Worker R2 retornou payload de saúde inválido.");
    }
    return dados;
  }
}
