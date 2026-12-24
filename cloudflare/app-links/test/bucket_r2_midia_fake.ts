// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  BucketR2MidiaPerfil,
  MetadadosHttpR2,
  ObjetoListadoR2,
  OpcoesEscritaR2,
  OpcoesListagemR2,
  ResultadoListagemR2,
} from "../src/servico_midia_perfil_r2.ts";

export interface RegistroArmazenadoR2Fake {
  bytes: Uint8Array;
  httpMetadata?: MetadadosHttpR2;
}

/**
 * Fake determinístico em memória do binding Cloudflare R2 (`aresta-serving`)
 * para testes de upload, listagem paginada por prefixo/cursor lexicográfico,
 * exclusão em lote e falhas de I/O.
 */
export class BucketR2MidiaFake implements BucketR2MidiaPerfil {
  private readonly objetos = new Map<string, RegistroArmazenadoR2Fake>();
  public erroSimulado: Error | null = null;
  public tamanhoPaginaListagem: number | null = null;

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

  async list(opcoes: OpcoesListagemR2): Promise<ResultadoListagemR2> {
    if (this.erroSimulado) {
      throw this.erroSimulado;
    }
    const todos: ObjetoListadoR2[] = [];
    for (const [key, item] of this.objetos.entries()) {
      if (
        key.startsWith(opcoes.prefix) &&
        (opcoes.cursor === undefined || key > opcoes.cursor)
      ) {
        todos.push({ key, size: item.bytes.byteLength });
      }
    }
    todos.sort((a, b) => (a.key < b.key ? -1 : 1));
    if (
      this.tamanhoPaginaListagem !== null &&
      todos.length > this.tamanhoPaginaListagem
    ) {
      const pagina = todos.slice(0, this.tamanhoPaginaListagem);
      return {
        objects: pagina,
        truncated: true,
        cursor: pagina[pagina.length - 1].key,
      };
    }
    return { objects: todos, truncated: false };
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
