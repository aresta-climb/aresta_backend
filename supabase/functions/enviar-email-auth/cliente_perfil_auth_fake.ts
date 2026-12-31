// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import type { InterfaceClientePerfilAuth } from "./cliente_perfil_auth.ts";

export interface OpcoesClientePerfilAuthFake {
  idiomasPorUsuario?: Record<string, string | null>;
}

/**
 * Fake determinístico em memória para `InterfaceClientePerfilAuth` usado em testes.
 */
export class ClientePerfilAuthFake implements InterfaceClientePerfilAuth {
  public readonly idiomasPorUsuario: Record<string, string | null>;
  public readonly consultasRegistradas: string[] = [];
  public verificacoesSaude = 0;
  public erroConsulta: Error | null = null;
  public erroSaude: Error | null = null;

  constructor(opcoes: OpcoesClientePerfilAuthFake = {}) {
    this.idiomasPorUsuario = { ...(opcoes.idiomasPorUsuario ?? {}) };
  }

  public async obterIdiomaPreferido(userId: string): Promise<string | null> {
    this.consultasRegistradas.push(userId);
    if (this.erroConsulta) {
      throw this.erroConsulta;
    }
    return this.idiomasPorUsuario[userId] ?? null;
  }

  public async verificarSaudeBanco(): Promise<void> {
    this.verificacoesSaude++;
    if (this.erroSaude) {
      throw this.erroSaude;
    }
  }
}
