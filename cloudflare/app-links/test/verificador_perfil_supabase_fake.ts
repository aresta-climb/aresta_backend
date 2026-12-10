// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { VerificadorPerfilSupabase } from "../src/servico_midia_perfil_r2.ts";

/**
 * Fake determinístico em memória do verificador RLS de `public.perfis` no Supabase.
 */
export class VerificadorPerfilSupabaseFake implements VerificadorPerfilSupabase {
  private readonly autorIdPorToken = new Map<string, string>();
  public erroSimulado: Error | null = null;

  registrarSessao(tokenBearer: string, autorIdPublico: string): void {
    this.autorIdPorToken.set(tokenBearer, autorIdPublico);
  }

  async resolverAutorIdPublicoAutenticado(tokenBearer: string): Promise<string | null> {
    if (this.erroSimulado) {
      throw this.erroSimulado;
    }
    return this.autorIdPorToken.get(tokenBearer) ?? null;
  }
}
