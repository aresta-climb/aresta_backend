// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  ResultadoVerificacaoPerfilSupabase,
  VerificadorPerfilSupabase,
} from "../src/servico_midia_perfil_r2.ts";

interface RegistroSessaoPerfilFake {
  autorIdPublico: string;
  exclusaoAgendadaEm: string | null;
}

/**
 * Fake determinístico em memória do verificador RLS de `public.perfis` no Supabase,
 * suportando estado ativo, conta em carência de exclusão e falhas simuladas.
 */
export class VerificadorPerfilSupabaseFake implements VerificadorPerfilSupabase {
  private readonly sessoesPorToken = new Map<string, RegistroSessaoPerfilFake>();
  public erroSimulado: Error | null = null;

  registrarSessao(
    tokenBearer: string,
    autorIdPublico: string,
    exclusaoAgendadaEm: string | null = null,
  ): void {
    this.sessoesPorToken.set(tokenBearer, {
      autorIdPublico,
      exclusaoAgendadaEm,
    });
  }

  async verificarPerfilAutenticado(
    tokenBearer: string,
  ): Promise<ResultadoVerificacaoPerfilSupabase> {
    if (this.erroSimulado) {
      throw this.erroSimulado;
    }
    const registro = this.sessoesPorToken.get(tokenBearer);
    if (!registro) {
      return { status: "nao_autorizado" };
    }
    if (registro.exclusaoAgendadaEm) {
      return {
        status: "exclusao_agendada",
        autorIdPublico: registro.autorIdPublico,
        exclusaoAgendadaEm: registro.exclusaoAgendadaEm,
      };
    }
    return {
      status: "ativo",
      autorIdPublico: registro.autorIdPublico,
    };
  }
}
