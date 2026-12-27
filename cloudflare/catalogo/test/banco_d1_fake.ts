// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import type {
  BancoD1,
  DeclaracaoPreparadaD1,
  RegistroDeltaD1,
} from "../src/index.ts";

/**
 * Biblioteca Fake determinística em memória para o banco Cloudflare D1 do Worker `catalogo`.
 * Valida e executa filtragem real sobre os parâmetros vinculados em `.bind()`.
 */
export class BancoD1CatalogoFake implements BancoD1 {
  private readonly deltas: RegistroDeltaD1[] = [];
  public erroSimulado: Error | null = null;
  public readonly consultasExecutadas: Array<{ sql: string; params: unknown[] }> = [];

  inserirDelta(delta: RegistroDeltaD1): void {
    this.deltas.push({ ...delta });
    this.deltas.sort((a, b) => a.id - b.id);
  }

  inserirDeltas(deltas: RegistroDeltaD1[]): void {
    for (const d of deltas) {
      this.inserirDelta(d);
    }
  }

  prepare(query: string): DeclaracaoPreparadaD1 {
    const sqlNormalizado = query.replace(/\s+/g, " ").trim();
    let parametros: unknown[] = [];

    const declaracao: DeclaracaoPreparadaD1 = {
      bind: (...valores: unknown[]) => {
        parametros = valores;
        return declaracao;
      },
      all: async <T = Record<string, unknown>>(): Promise<{ results: T[] }> => {
        this.consultasExecutadas.push({
          sql: sqlNormalizado,
          params: [...parametros],
        });
        if (this.erroSimulado) {
          throw this.erroSimulado;
        }

        if (sqlNormalizado.includes("WHERE versao_hash IN (?, ?)")) {
          if (parametros.length !== 2) {
            throw new Error(
              `Esperados 2 parâmetros em WHERE versao_hash IN (?, ?), recebidos ${parametros.length}`,
            );
          }
          const hashes = new Set(parametros.map(String));
          const encontrados = this.deltas
            .filter((d) => hashes.has(d.versao_hash))
            .map((d) => ({ id: d.id, versao_hash: d.versao_hash }));
          return { results: encontrados as unknown as T[] };
        }

        if (sqlNormalizado.includes("WHERE id > ? AND id <= ?")) {
          if (parametros.length !== 2) {
            throw new Error(
              `Esperados 2 parâmetros em WHERE id > ? AND id <= ?, recebidos ${parametros.length}`,
            );
          }
          const idInicial = Number(parametros[0]);
          const idFinal = Number(parametros[1]);
          const faixa = this.deltas.filter(
            (d) => d.id > idInicial && d.id <= idFinal,
          );
          return { results: faixa as unknown as T[] };
        }

        throw new Error(
          `BancoD1CatalogoFake: consulta SQL não suportada: ${sqlNormalizado}`,
        );
      },
    };

    return declaracao;
  }
}
