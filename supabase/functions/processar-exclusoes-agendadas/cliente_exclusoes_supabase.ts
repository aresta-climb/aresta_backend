// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  ROTA_LISTAR_INTERACOES_COMUNIDADE,
} from "../../../aresta_api/openapi/generated/ts/interacoes_comunidade.ts";
import {
  ROTA_AGENDAR_EXCLUSAO_MINHA_CONTA,
  ROTA_CANCELAR_EXCLUSAO_MINHA_CONTA,
  ROTA_CONSULTAR_PERFIS,
} from "../../../aresta_api/openapi/generated/ts/perfil.ts";
import {
  type ParametrosPurgarContaAgendada,
  ROTA_OBTER_SCHEMA_OPENAPI_POSTGREST,
  ROTA_OBTER_USUARIO_ADMIN_AUTH,
  ROTA_PURGAR_CONTA_AGENDADA,
} from "../../../aresta_api/openapi/generated/ts/perfil_admin.ts";

export const UUID_SENTINELA_SAUDE_PURGA = "00000000-0000-0000-0000-000000000000";
export const LIMITE_CONTAS_POR_EXECUCAO = 100;

const PREFIXO_REST_V1 = ROTA_OBTER_SCHEMA_OPENAPI_POSTGREST.replace(/\/$/, "");

const CAMINHOS_OBRIGATORIOS_OPENAPI = [
  ROTA_LISTAR_INTERACOES_COMUNIDADE.slice(PREFIXO_REST_V1.length),
  ROTA_AGENDAR_EXCLUSAO_MINHA_CONTA.slice(PREFIXO_REST_V1.length),
  ROTA_CANCELAR_EXCLUSAO_MINHA_CONTA.slice(PREFIXO_REST_V1.length),
  ROTA_PURGAR_CONTA_AGENDADA.slice(PREFIXO_REST_V1.length),
] as const;

const CAMINHOS_LEGADOS_PROIBIDOS_OPENAPI = [
  "/rpc/excluir_minha_conta",
  "/fila_interacoes",
] as const;

export interface ContaExclusaoVencida {
  user_id: string;
  autor_id_publico: string;
  autor_nome_publico: string;
  exclusao_agendada_em: string;
  idioma_preferido: string | null;
}

export interface InterfaceClienteExclusoesSupabase {
  listarContasVencidas(agoraIso: string): Promise<ContaExclusaoVencida[]>;
  obterEmailUsuarioAuth(userId: string): Promise<string | null>;
  limparAvatarUrlPerfil(userId: string): Promise<void>;
  purgarContaAgendada(userId: string): Promise<boolean>;
  verificarSaudeBanco(): Promise<void>;
}

export interface OpcoesClienteExclusoesSupabaseHttp {
  supabaseUrl: string;
  chaveServiceRole: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Cliente HTTP `service_role` para consultar contas vencidas em `public.perfis`
 * (lotes de até 100 contas), buscar o e-mail no GoTrue Admin, limpar `avatar_url` órfão,
 * executar a RPC transacional `purgar_conta_agendada` e auditar a saúde somente-leitura.
 */
export class ClienteExclusoesSupabaseHttp
  implements InterfaceClienteExclusoesSupabase {
  private readonly supabaseUrl: string;
  private readonly chaveServiceRole: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(opcoes: OpcoesClienteExclusoesSupabaseHttp) {
    this.supabaseUrl = opcoes.supabaseUrl.trim().replace(/\/+$/, "");
    this.chaveServiceRole = opcoes.chaveServiceRole.trim();
    this.fetchFn = opcoes.fetchFn ?? fetch;
    this.timeoutMs = opcoes.timeoutMs ?? 20_000;
  }

  private cabecalhosServiceRole(
    extras?: Record<string, string>,
  ): Record<string, string> {
    return {
      apikey: this.chaveServiceRole,
      Authorization: `Bearer ${this.chaveServiceRole}`,
      Accept: "application/json",
      ...extras,
    };
  }

  public async listarContasVencidas(
    agoraIso: string,
  ): Promise<ContaExclusaoVencida[]> {
    const query = new URLSearchParams({
      select:
        "user_id,autor_id_publico,autor_nome_publico,exclusao_agendada_em,idioma_preferido",
      exclusao_agendada_em: `lte.${agoraIso}`,
      order: "exclusao_agendada_em.asc",
      limit: String(LIMITE_CONTAS_POR_EXECUCAO),
    });
    const resposta = await this.fetchFn(
      `${this.supabaseUrl}${ROTA_CONSULTAR_PERFIS}?${query.toString()}`,
      {
        method: "GET",
        headers: this.cabecalhosServiceRole(),
        signal: AbortSignal.timeout(this.timeoutMs),
      },
    );
    if (!resposta.ok) {
      await resposta.body?.cancel();
      throw new Error(
        `Falha ao listar contas com exclusão vencida no PostgREST (HTTP ${resposta.status}).`,
      );
    }
    return (await resposta.json()) as ContaExclusaoVencida[];
  }

  public async obterEmailUsuarioAuth(userId: string): Promise<string | null> {
    const rotaUsuario = ROTA_OBTER_USUARIO_ADMIN_AUTH.replace(
      "{user_id}",
      encodeURIComponent(userId),
    );
    const resposta = await this.fetchFn(`${this.supabaseUrl}${rotaUsuario}`, {
      method: "GET",
      headers: this.cabecalhosServiceRole(),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (resposta.status === 404) {
      await resposta.body?.cancel();
      return null;
    }
    if (!resposta.ok) {
      await resposta.body?.cancel();
      throw new Error(
        `Falha ao consultar usuário no GoTrue Admin (user_id=${userId}, HTTP ${resposta.status}).`,
      );
    }
    const dados = (await resposta.json()) as { email?: unknown };
    if (typeof dados.email !== "string") {
      return null;
    }
    const emailLimpo = dados.email.trim();
    return emailLimpo.length > 0 ? emailLimpo : null;
  }

  public async limparAvatarUrlPerfil(userId: string): Promise<void> {
    const query = new URLSearchParams({
      user_id: `eq.${userId}`,
    });
    const resposta = await this.fetchFn(
      `${this.supabaseUrl}${ROTA_CONSULTAR_PERFIS}?${query.toString()}`,
      {
        method: "PATCH",
        headers: this.cabecalhosServiceRole({
          "Content-Type": "application/json",
          Prefer: "return=minimal",
        }),
        body: JSON.stringify({ avatar_url: null }),
        signal: AbortSignal.timeout(this.timeoutMs),
      },
    );
    if (!resposta.ok) {
      await resposta.body?.cancel();
      throw new Error(
        `Falha ao limpar avatar_url após cancelamento concorrente (user_id=${userId}, HTTP ${resposta.status}).`,
      );
    }
    await resposta.body?.cancel();
  }

  public async purgarContaAgendada(userId: string): Promise<boolean> {
    const payload: ParametrosPurgarContaAgendada = { p_user_id: userId };
    const resposta = await this.fetchFn(
      `${this.supabaseUrl}${ROTA_PURGAR_CONTA_AGENDADA}`,
      {
        method: "POST",
        headers: this.cabecalhosServiceRole({
          "Content-Type": "application/json",
        }),
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.timeoutMs),
      },
    );
    if (!resposta.ok) {
      await resposta.body?.cancel();
      throw new Error(
        `Falha ao executar purgar_conta_agendada (user_id=${userId}, HTTP ${resposta.status}).`,
      );
    }
    const resultado = await resposta.json();
    return resultado === true;
  }

  public async verificarSaudeBanco(): Promise<void> {
    // 1. Verifica colunas obrigatórias em public.perfis
    const resPerfis = await this.fetchFn(
      `${this.supabaseUrl}${ROTA_CONSULTAR_PERFIS}?select=exclusao_agendada_em,idioma_preferido&limit=1`,
      {
        method: "GET",
        headers: this.cabecalhosServiceRole(),
        signal: AbortSignal.timeout(this.timeoutMs),
      },
    );
    if (!resPerfis.ok) {
      await resPerfis.body?.cancel();
      throw new Error(
        `Falha ao auditar colunas de carência em public.perfis (HTTP ${resPerfis.status}).`,
      );
    }
    await resPerfis.body?.cancel();

    // 2. Audita catálogo OpenAPI do PostgREST (novas RPCs presentes e corte limpo da RPC legada)
    const resOpenApi = await this.fetchFn(
      `${this.supabaseUrl}${ROTA_OBTER_SCHEMA_OPENAPI_POSTGREST}`,
      {
        method: "GET",
        headers: this.cabecalhosServiceRole(),
        signal: AbortSignal.timeout(this.timeoutMs),
      },
    );
    if (!resOpenApi.ok) {
      await resOpenApi.body?.cancel();
      throw new Error(
        `Falha ao consultar documento OpenAPI do PostgREST (HTTP ${resOpenApi.status}).`,
      );
    }
    const documento = (await resOpenApi.json()) as {
      paths?: unknown;
    };
    if (
      !documento.paths ||
      typeof documento.paths !== "object" ||
      Array.isArray(documento.paths)
    ) {
      throw new Error(
        "Documento OpenAPI do PostgREST inválido: campo 'paths' ausente.",
      );
    }
    const caminhos = documento.paths as Record<string, unknown>;
    for (const caminhoObrigatorio of CAMINHOS_OBRIGATORIOS_OPENAPI) {
      if (!Object.prototype.hasOwnProperty.call(caminhos, caminhoObrigatorio)) {
        throw new Error(
          `Rota obrigatória ausente no catálogo PostgREST: ${caminhoObrigatorio}.`,
        );
      }
    }
    for (const caminhoLegado of CAMINHOS_LEGADOS_PROIBIDOS_OPENAPI) {
      if (Object.prototype.hasOwnProperty.call(caminhos, caminhoLegado)) {
        throw new Error(
          `Rota legada ${caminhoLegado} ainda exposta no PostgREST (violação de corte limpo PEA-0036/PEA-0037).`,
        );
      }
    }

    // 3. Executa no-op de purgar_conta_agendada com UUID sentinela zero esperando estritamente false
    const purgouSentinela = await this.purgarContaAgendada(
      UUID_SENTINELA_SAUDE_PURGA,
    );
    if (purgouSentinela !== false) {
      throw new Error(
        "Verificação no-op de purgar_conta_agendada retornou resultado inesperado diferente de false.",
      );
    }
  }
}
