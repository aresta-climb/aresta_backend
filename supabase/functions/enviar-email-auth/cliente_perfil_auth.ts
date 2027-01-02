// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { ROTA_CONSULTAR_PERFIS } from "../../../aresta_api/openapi/generated/ts/perfil.ts";

export const TIMEOUT_PERFIL_AUTH_MS = 1_200;

export interface InterfaceClientePerfilAuth {
  obterIdiomaPreferido(userId: string): Promise<string | null>;
  verificarSaudeBanco(): Promise<void>;
}

export interface OpcoesClientePerfilAuthHttp {
  supabaseUrl: string;
  chaveServiceRole: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Cliente HTTP somente-leitura para consultar `public.perfis.idioma_preferido`
 * dentro do orçamento rígido de 5 segundos do Supabase Send Email Auth Hook.
 */
export class ClientePerfilAuthHttp implements InterfaceClientePerfilAuth {
  private readonly supabaseUrl: string;
  private readonly chaveServiceRole: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(opcoes: OpcoesClientePerfilAuthHttp) {
    this.supabaseUrl = opcoes.supabaseUrl.trim().replace(/\/+$/, "");
    this.chaveServiceRole = opcoes.chaveServiceRole.trim();
    this.fetchFn = opcoes.fetchFn ?? fetch;
    this.timeoutMs = opcoes.timeoutMs ?? TIMEOUT_PERFIL_AUTH_MS;
  }

  private cabecalhos(): Record<string, string> {
    return {
      apikey: this.chaveServiceRole,
      Authorization: `Bearer ${this.chaveServiceRole}`,
      Accept: "application/json",
    };
  }

  public async obterIdiomaPreferido(userId: string): Promise<string | null> {
    const query = new URLSearchParams({
      select: "idioma_preferido",
      user_id: `eq.${userId}`,
      limit: "1",
    });
    const resposta = await this.fetchFn(
      `${this.supabaseUrl}${ROTA_CONSULTAR_PERFIS}?${query.toString()}`,
      {
        method: "GET",
        headers: this.cabecalhos(),
        signal: AbortSignal.timeout(this.timeoutMs),
      },
    );

    if (!resposta.ok) {
      await resposta.body?.cancel();
      throw new Error(
        `Falha ao consultar idioma_preferido em public.perfis (user_id=${userId}, HTTP ${resposta.status}).`,
      );
    }

    const dados = (await resposta.json()) as unknown;
    if (!Array.isArray(dados)) {
      throw new Error(
        `Resposta inesperada do PostgREST ao consultar public.perfis (user_id=${userId}).`,
      );
    }
    if (dados.length === 0) {
      return null;
    }
    const primeiro = dados[0] as { idioma_preferido?: unknown };
    if (typeof primeiro?.idioma_preferido !== "string") {
      return null;
    }
    const limpo = primeiro.idioma_preferido.trim();
    return limpo.length > 0 ? limpo : null;
  }

  public async verificarSaudeBanco(): Promise<void> {
    const resposta = await this.fetchFn(
      `${this.supabaseUrl}${ROTA_CONSULTAR_PERFIS}?select=idioma_preferido&limit=1`,
      {
        method: "GET",
        headers: this.cabecalhos(),
        signal: AbortSignal.timeout(this.timeoutMs),
      },
    );
    if (!resposta.ok) {
      await resposta.body?.cancel();
      throw new Error(
        `Falha ao verificar coluna idioma_preferido em public.perfis (HTTP ${resposta.status}).`,
      );
    }
    await resposta.body?.cancel();
  }
}
