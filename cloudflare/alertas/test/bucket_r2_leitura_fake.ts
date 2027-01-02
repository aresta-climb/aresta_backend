// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import type {
  BucketR2SomenteLeituraCompativel,
  ObjetoR2LeituraCompativel,
} from "../src/tipos.ts";

interface RegistroObjetoR2Fake {
  bytes: Uint8Array;
  uploaded: Date;
}

/**
 * Implementação Fake determinística em memória de um bucket R2 somente leitura para testes comportamentais.
 */
export class BucketR2LeituraFake implements BucketR2SomenteLeituraCompativel {
  private readonly objetos = new Map<string, RegistroObjetoR2Fake>();
  public readonly chavesConsultadas: string[] = [];
  public erroLeitura: Error | null = null;

  definirObjeto(chave: string, bytes: Uint8Array, uploaded: Date = new Date(0)): void {
    this.objetos.set(chave, {
      bytes: new Uint8Array(bytes),
      uploaded: new Date(uploaded.getTime()),
    });
  }

  removerObjeto(chave: string): void {
    this.objetos.delete(chave);
  }

  get(chave: string): Promise<ObjetoR2LeituraCompativel | null> {
    this.chavesConsultadas.push(chave);
    if (this.erroLeitura) {
      return Promise.reject(this.erroLeitura);
    }
    const registro = this.objetos.get(chave);
    if (!registro) {
      return Promise.resolve(null);
    }
    const copia = new Uint8Array(registro.bytes);
    return Promise.resolve({
      uploaded: new Date(registro.uploaded.getTime()),
      arrayBuffer: () =>
        Promise.resolve(
          copia.buffer.slice(copia.byteOffset, copia.byteOffset + copia.byteLength),
        ),
    });
  }

  limpar(): void {
    this.objetos.clear();
    this.chavesConsultadas.length = 0;
    this.erroLeitura = null;
  }
}
