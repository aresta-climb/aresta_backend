// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import type {
  ContaExclusaoVencida,
  InterfaceClienteExclusoesSupabase,
} from "./cliente_exclusoes_supabase.ts";

/**
 * Biblioteca Fake determinística em memória para o cliente Supabase `service_role`
 * de purga de contas vencidas e auditoria de saúde somente-leitura.
 */
export class ClienteExclusoesSupabaseFake
  implements InterfaceClienteExclusoesSupabase {
  public readonly contasVencidas: ContaExclusaoVencida[] = [];
  public readonly emailsPorUserId = new Map<string, string | null>();
  public readonly resultadoPurgaPorUserId = new Map<string, boolean>();
  public readonly avataresLimpos: string[] = [];
  public readonly purgasExecutadas: string[] = [];
  public saudeBancoVerificada = false;
  public erroListar: Error | null = null;
  public readonly erroEmailPorUserId = new Map<string, Error>();
  public erroLimparAvatar: Error | null = null;
  public readonly erroPurgaPorUserId = new Map<string, Error>();
  public erroSaudeBanco: Error | null = null;

  public listarContasVencidas(
    _agoraIso: string,
  ): Promise<ContaExclusaoVencida[]> {
    if (this.erroListar) {
      return Promise.reject(this.erroListar);
    }
    return Promise.resolve([...this.contasVencidas]);
  }

  public obterEmailUsuarioAuth(userId: string): Promise<string | null> {
    const erro = this.erroEmailPorUserId.get(userId);
    if (erro) {
      return Promise.reject(erro);
    }
    return Promise.resolve(this.emailsPorUserId.get(userId) ?? null);
  }

  public limparAvatarUrlPerfil(userId: string): Promise<void> {
    if (this.erroLimparAvatar) {
      return Promise.reject(this.erroLimparAvatar);
    }
    this.avataresLimpos.push(userId);
    return Promise.resolve();
  }

  public purgarContaAgendada(userId: string): Promise<boolean> {
    const erro = this.erroPurgaPorUserId.get(userId);
    if (erro) {
      return Promise.reject(erro);
    }
    this.purgasExecutadas.push(userId);
    return Promise.resolve(this.resultadoPurgaPorUserId.get(userId) ?? true);
  }

  public verificarSaudeBanco(): Promise<void> {
    if (this.erroSaudeBanco) {
      return Promise.reject(this.erroSaudeBanco);
    }
    this.saudeBancoVerificada = true;
    return Promise.resolve();
  }

  public limpar(): void {
    this.contasVencidas.length = 0;
    this.emailsPorUserId.clear();
    this.resultadoPurgaPorUserId.clear();
    this.avataresLimpos.length = 0;
    this.purgasExecutadas.length = 0;
    this.saudeBancoVerificada = false;
    this.erroListar = null;
    this.erroEmailPorUserId.clear();
    this.erroLimparAvatar = null;
    this.erroPurgaPorUserId.clear();
    this.erroSaudeBanco = null;
  }
}
