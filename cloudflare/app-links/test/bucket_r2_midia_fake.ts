// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  BucketR2MidiaPerfil,
  MetadadosHttpR2,
  ObjetoListadoR2,
  OpcoesEscritaR2,
  ResultadoListagemR2,
} from "../src/servico_midia_perfil_r2.ts";

export interface RegistroArmazenadoR2Fake {
  bytes: Uint8Array;
  httpMetadata?: MetadadosHttpR2;
}

/**
 * Fake determinístico em memória do binding Cloudflare R2 (`aresta-serving`)
 * para testes de upload, listagem por prefixo, exclusão em lote e falhas de I/O.
 */
export class BucketR2MidiaFake implements BucketR2MidiaPerfil {
  private readonly objetos = new Map<string, RegistroArmazenadoR2Fake>();
  public erroSimulado: Error | null = null;

  async put(
    chave: string,
    valor: Uint8Array,
    opcoes?: OpcoesEscritaR2,
  ): Promise<void> {
    if (this.erroSimulado) {
      throw this.erroSimulado;
    }
    this.objetos.set(chave, {
      bytes: new Uint8Array(valor),
      httpMetadata: opcoes?.httpMetadata ? { ...opcoes.httpMetadata } : undefined,
    });
  }

  async list(opcoes: { prefix: string }): Promise<ResultadoListagemR2> {
    if (this.erroSimulado) {
      throw this.erroSimulado;
    }
    const objects: ObjetoListadoR2[] = [];
    for (const [key, item] of this.objetos.entries()) {
      if (key.startsWith(opcoes.prefix)) {
        objects.push({ key, size: item.bytes.byteLength });
      }
    }
    objects.sort((a, b) => a.key.localeCompare(b.key));
    return { objects };
  }

  async delete(chaves: string | string[]): Promise<void> {
    if (this.erroSimulado) {
      throw this.erroSimulado;
    }
    const lista = Array.isArray(chaves) ? chaves : [chaves];
    for (const chave of lista) {
      this.objetos.delete(chave);
    }
  }

  obterRegistro(chave: string): RegistroArmazenadoR2Fake | undefined {
    return this.objetos.get(chave);
  }
}
