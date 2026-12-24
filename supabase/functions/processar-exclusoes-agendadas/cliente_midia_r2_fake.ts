// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import type { RespostaRemocaoMidiaPerfil } from "../../../aresta_api/openapi/generated/ts/midia_perfil.ts";
import type { InterfaceClienteMidiaR2 } from "./cliente_midia_r2_sigv4.ts";

/**
 * Biblioteca Fake determinística em memória para testar operações de mídia de perfil
 * no Cloudflare R2 via S3 SigV4 (`removerMidiaPerfil` e `verificarSaude`).
 */
export class ClienteMidiaR2Fake implements InterfaceClienteMidiaR2 {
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

  public verificarSaude(): Promise<void> {
    if (this.erroSaudeSimulado) {
      return Promise.reject(this.erroSaudeSimulado);
    }
    this.saudeVerificada = true;
    return Promise.resolve();
  }

  public limpar(): void {
    this.autoresRemovidos.length = 0;
    this.arquivosPorAutor.clear();
    this.falhasPorAutor.clear();
    this.erroSaudeSimulado = null;
    this.saudeVerificada = false;
  }
}
