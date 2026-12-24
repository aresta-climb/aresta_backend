// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import type {
  RespostaRemocaoMidiaPerfil,
  RespostaSaudeAdminMidiaPerfil,
} from "../../../aresta_api/openapi/generated/ts/midia_perfil.ts";
import type { InterfaceClienteMidiaAdminR2 } from "./cliente_midia_admin_r2.ts";

/**
 * Biblioteca Fake determinística em memória para testar operações administrativas
 * no Worker Cloudflare R2 (`removerMidiaPerfil` e `verificarSaude`).
 */
export class ClienteMidiaAdminR2Fake implements InterfaceClienteMidiaAdminR2 {
  public readonly autoresRemovidos: string[] = [];
  public readonly arquivosPorAutor = new Map<string, number>();
  public readonly falhasPorAutor = new Map<string, Error>();
  public erroSaudeSimulado: Error | null = null;
  public saudeVerificada = false;

  public removerMidiaPerfil(
    autorIdPublico: string,
  ): Promise<RespostaRemocaoMidiaPerfil> {
    const erro = this.falhasPorAutor.get(autorIdPublico);
    if (erro) {
      return Promise.reject(erro);
    }
    this.autoresRemovidos.push(autorIdPublico);
    const removidos = this.arquivosPorAutor.get(autorIdPublico) ?? 0;
    this.arquivosPorAutor.delete(autorIdPublico);
    return Promise.resolve({
      autor_id_publico: autorIdPublico,
      arquivos_removidos: removidos,
    });
  }

  public verificarSaude(): Promise<RespostaSaudeAdminMidiaPerfil> {
    if (this.erroSaudeSimulado) {
      return Promise.reject(this.erroSaudeSimulado);
    }
    this.saudeVerificada = true;
    return Promise.resolve({
      status: "ok",
      servico: "cloudflare-app-links-midia-perfil",
      verificado_em: "2026-12-24T04:15:00.000Z",
    });
  }

  public limpar(): void {
    this.autoresRemovidos.length = 0;
    this.arquivosPorAutor.clear();
    this.falhasPorAutor.clear();
    this.erroSaudeSimulado = null;
    this.saudeVerificada = false;
  }
}
