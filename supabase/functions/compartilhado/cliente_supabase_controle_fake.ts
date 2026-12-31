// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { SupabaseClient } from "@supabase/supabase-js";
import { RegistroBranchSugestao } from "./cliente_supabase_controle.ts";

export interface UsuarioAuthFake {
  id: string;
  email?: string;
  user_metadata?: Record<string, unknown>;
  app_metadata?: Record<string, unknown>;
}

export interface PerfilPublicoFake {
  user_id: string;
  autor_id_publico: string;
  autor_nome_publico: string;
  avatar_url?: string | null;
  clube_associacao?: string | null;
}

/**
 * Fake determinístico em memória para a fronteira do cliente administrativo Supabase
 * consumida por `cliente_supabase_controle.ts` (`auth.getUser`, `perfis` e `sugestoes_branches`).
 */
export class ClienteSupabaseControleFake {
  private readonly usuariosPorToken = new Map<string, UsuarioAuthFake>();
  private readonly perfisPorUserId = new Map<string, PerfilPublicoFake>();
  private readonly branchesPorNome = new Map<string, RegistroBranchSugestao>();
  public forcarErroBanco = false;

  registrarTokenUsuario(token: string, usuario: UsuarioAuthFake): void {
    this.usuariosPorToken.set(token, usuario);
  }

  salvarPerfil(perfil: PerfilPublicoFake): void {
    this.perfisPorUserId.set(perfil.user_id, { ...perfil });
  }

  salvarBranch(registro: RegistroBranchSugestao): void {
    this.branchesPorNome.set(registro.branch_name, { ...registro });
  }

  comoSupabaseClient(): SupabaseClient {
    const fake = {
      auth: {
        getUser: async (token: string) => {
          const usuario = this.usuariosPorToken.get(token);
          if (!usuario) {
            return { data: { user: null }, error: { message: "Invalid token" } };
          }
          return { data: { user: usuario }, error: null };
        },
      },
      from: (tabela: string) => {
        if (tabela === "perfis") {
          return {
            select: (_campos: string) => ({
              eq: (_coluna: string, valor: string) => ({
                maybeSingle: async () => {
                  if (this.forcarErroBanco) {
                    return { data: null, error: { message: "Erro simulado em perfis" } };
                  }
                  return {
                    data: this.perfisPorUserId.get(valor) ?? null,
                    error: null,
                  };
                },
              }),
            }),
          };
        }

        if (tabela === "sugestoes_branches") {
          return {
            select: (_campos: string) => ({
              eq: (_coluna: string, valor: string) => ({
                maybeSingle: async () => {
                  if (this.forcarErroBanco) {
                    return { data: null, error: { message: "Erro simulado em sugestoes_branches" } };
                  }
                  return {
                    data: this.branchesPorNome.get(valor) ?? null,
                    error: null,
                  };
                },
              }),
            }),
            insert: (dados: Record<string, unknown>) => ({
              select: () => ({
                single: async () => {
                  if (this.forcarErroBanco) {
                    return { data: null, error: { message: "Erro simulado no insert" } };
                  }
                  const novo: RegistroBranchSugestao = {
                    id: `id-${this.branchesPorNome.size + 1}`,
                    branch_name: String(dados.branch_name),
                    author_id: dados.author_id as string | null,
                    author_email: String(dados.author_email),
                    author_name: String(dados.author_name),
                    pr_number: null,
                    pr_url: null,
                    status: String(dados.status),
                  };
                  this.branchesPorNome.set(novo.branch_name, novo);
                  return { data: { ...novo }, error: null };
                },
              }),
            }),
            update: (dados: Record<string, unknown>) => ({
              eq: async (_coluna: string, valor: string) => {
                if (this.forcarErroBanco) {
                  return { error: { message: "Erro simulado no update" } };
                }
                const existente = this.branchesPorNome.get(valor);
                if (existente) {
                  this.branchesPorNome.set(valor, {
                    ...existente,
                    pr_number: (dados.pr_number as number | null) ?? existente.pr_number,
                    pr_url: (dados.pr_url as string | null) ?? existente.pr_url,
                  });
                }
                return { error: null };
              },
            }),
          };
        }

        throw new Error(`Tabela não suportada pelo Fake: ${tabela}`);
      },
    };
    return fake as unknown as SupabaseClient;
  }
}
