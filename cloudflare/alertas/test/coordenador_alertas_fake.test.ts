// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertThrows } from "@std/assert";
import {
  ArmazenamentoSqlFake,
  EstadoDurableObjectSqlFake,
  NamespaceCoordenadorAlertasFake,
} from "../src/coordenador_alertas_fake.ts";

Deno.test("ArmazenamentoSqlFake: exige criacao da tabela, persiste/substitui/remove registros e simula falhas", () => {
  const sql = new ArmazenamentoSqlFake();

  // Fail-Fast antes de CREATE TABLE
  assertThrows(
    () => sql.exec("SELECT chave FROM issues_canonicas WHERE chave = ?", "sentry:1"),
    Error,
    "ainda não inicializada",
  );

  // DDL idempotente
  sql.exec(
    "CREATE TABLE IF NOT EXISTS issues_canonicas (chave TEXT PRIMARY KEY, repositorio TEXT NOT NULL, numero_issue INTEGER NOT NULL, url_issue TEXT NOT NULL, atualizada_em_ms INTEGER NOT NULL)",
  );
  assertEquals(sql.tabelaCriada, true);
  assertEquals(sql.obterTotalRegistros(), 0);

  // SELECT vazio
  assertEquals(
    sql.exec("SELECT chave, repositorio, numero_issue, url_issue, atualizada_em_ms FROM issues_canonicas WHERE chave = ?", "sentry:1")
      .toArray(),
    [],
  );

  // INSERT OR REPLACE (insert + upsert)
  sql.exec(
    "INSERT OR REPLACE INTO issues_canonicas (chave, repositorio, numero_issue, url_issue, atualizada_em_ms) VALUES (?, ?, ?, ?, ?)",
    "sentry:1",
    "aresta-climb/aresta_db",
    172,
    "https://github.com/aresta-climb/aresta_db/issues/172",
    1000,
  );
  assertEquals(sql.obterTotalRegistros(), 1);

  sql.exec(
    "INSERT OR REPLACE INTO issues_canonicas (chave, repositorio, numero_issue, url_issue, atualizada_em_ms) VALUES (?, ?, ?, ?, ?)",
    "sentry:1",
    "aresta-climb/aresta_db",
    172,
    "https://github.com/aresta-climb/aresta_db/issues/172",
    2500,
  );
  const linhas = sql.exec<{ numero_issue: number; atualizada_em_ms: number }>(
    "SELECT chave, repositorio, numero_issue, url_issue, atualizada_em_ms FROM issues_canonicas WHERE chave = ?",
    "sentry:1",
  ).toArray();
  assertEquals(linhas.length, 1);
  assertEquals(linhas[0].numero_issue, 172);
  assertEquals(linhas[0].atualizada_em_ms, 2500);

  // DELETE
  sql.exec("DELETE FROM issues_canonicas WHERE chave = ?", "sentry:1");
  assertEquals(sql.obterTotalRegistros(), 0);

  // Erro injetado determinístico (consome apenas 1 chamada)
  sql.erroProximoExec = "disco SQLite bloqueado";
  assertThrows(
    () => sql.exec("DELETE FROM issues_canonicas WHERE chave = ?", "sentry:1"),
    Error,
    "disco SQLite bloqueado",
  );
  assertEquals(sql.erroProximoExec, null);

  // Consulta SQL desconhecida falha explicitamente
  assertThrows(
    () => sql.exec("DROP TABLE issues_canonicas"),
    Error,
    "não suportada",
  );

  // Limpeza zera estado completo
  sql.limpar();
  assertEquals(sql.tabelaCriada, false);
  assertEquals(sql.consultasExecutadas.length, 0);
});

Deno.test("EstadoDurableObjectSqlFake e NamespaceCoordenadorAlertasFake: reutilizam instancia unica por chave e contabilizam blockConcurrencyWhile", async () => {
  const estadoIsolado = new EstadoDurableObjectSqlFake();
  const retorno = await estadoIsolado.blockConcurrencyWhile(() => Promise.resolve("ok"));
  assertEquals(retorno, "ok");
  assertEquals(estadoIsolado.chamadasBlockConcurrencyWhile, 1);

  let criacoes = 0;
  const ns = new NamespaceCoordenadorAlertasFake((_estado, nome) => {
    criacoes++;
    return {
      fetch: () => Promise.resolve(new Response(JSON.stringify({ nome, criacoes }), { status: 200 })),
    };
  });

  const stubA1 = ns.get(ns.idFromName("sentry:7916645167"));
  const stubA2 = ns.get(ns.idFromName("sentry:7916645167"));
  const stubB = ns.get(ns.idFromName("sentry:7917202276"));

  assertEquals(stubA1, stubA2);
  assertEquals(criacoes, 2);
  assertEquals(ns.chavesConsultadas, ["sentry:7916645167", "sentry:7916645167", "sentry:7917202276"]);
  assertEquals(ns.listarChavesInstanciadas(), ["sentry:7916645167", "sentry:7917202276"]);
  assertEquals(ns.obterEstadoInstancia("sentry:7916645167") instanceof EstadoDurableObjectSqlFake, true);
  assertEquals(ns.obterEstadoInstancia("inexistente"), undefined);

  const res = await stubB.fetch(new Request("https://alertas.arestaclimb.com/webhook/sentry"));
  assertEquals((await res.json()).nome, "sentry:7917202276");
});
