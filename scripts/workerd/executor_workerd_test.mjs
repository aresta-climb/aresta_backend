// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  aplicarEsquemaSqlD1,
  extrairInstrucoesSqlDdl,
  resolverWorkersAlvo,
  TODOS_WORKERS_CLOUDFLARE,
} from "./executor_workerd.mjs";

describe("executor_workerd — Biblioteca de Integração Real em Workerd", () => {
  it("extrai instruções DDL ignorando comentários de linha e blocos vazios", () => {
    const sql = `
      -- SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
      -- Comentário com ponto-e-vírgula; ignorado
      CREATE TABLE IF NOT EXISTS tabela_a (
        id INTEGER PRIMARY KEY,
        nome TEXT NOT NULL -- comentário inline
      );

      CREATE INDEX IF NOT EXISTS idx_a ON tabela_a(nome);
    `;

    const instrucoes = extrairInstrucoesSqlDdl(sql);
    assert.equal(instrucoes.length, 2);
    assert.match(instrucoes[0], /^CREATE TABLE IF NOT EXISTS tabela_a/);
    assert.match(instrucoes[1], /^CREATE INDEX IF NOT EXISTS idx_a/);
  });

  it("aplica todas as instruções DDL sequencialmente sobre um banco D1 compatível", async () => {
    const executadas = [];
    const d1Fake = {
      prepare(sql) {
        return {
          async run() {
            executadas.push(sql);
            return { success: true };
          },
        };
      },
    };

    const total = await aplicarEsquemaSqlD1(
      d1Fake,
      "CREATE TABLE t1 (id INT); CREATE TABLE t2 (id INT);",
    );

    assert.equal(total, 2);
    assert.deepEqual(executadas, [
      "CREATE TABLE t1 (id INT)",
      "CREATE TABLE t2 (id INT)",
    ]);
  });

  it("resolve todos os 8 Workers por padrão e falha explicitamente para Worker desconhecido", () => {
    assert.deepEqual(resolverWorkersAlvo(undefined), TODOS_WORKERS_CLOUDFLARE);
    assert.deepEqual(resolverWorkersAlvo("catalogo"), ["catalogo"]);
    assert.deepEqual(resolverWorkersAlvo(" alertas , painel-api "), [
      "alertas",
      "painel-api",
    ]);
    assert.throws(
      () => resolverWorkersAlvo("worker-inexistente"),
      /Worker Cloudflare desconhecido/i,
    );
  });
});
