// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import { BancoD1CatalogoFake } from "./banco_d1_fake.ts";

Deno.test("BancoD1CatalogoFake: filtra versao_hash IN e faixa id > ? AND id <= ? respeitando .bind() e falha rápido em SQL/aridade inválidos", async () => {
  const banco = new BancoD1CatalogoFake();
  banco.inserirDeltas([
    { id: 3, versao_hash: "v3", upserts_json: "{}", deletes_json: "{}" },
    { id: 1, versao_hash: "v1", upserts_json: "{}", deletes_json: "{}" },
    { id: 2, versao_hash: "v2", upserts_json: "{}", deletes_json: "{}" },
  ]);

  const resHashes = await banco
    .prepare("SELECT id, versao_hash FROM deltas_catalogo WHERE versao_hash IN (?, ?)")
    .bind("v1", "v3")
    .all<{ id: number; versao_hash: string }>();
  assertEquals(resHashes.results, [
    { id: 1, versao_hash: "v1" },
    { id: 3, versao_hash: "v3" },
  ]);

  const resFaixa = await banco
    .prepare(
      "SELECT id, versao_hash, upserts_json, deletes_json FROM deltas_catalogo WHERE id > ? AND id <= ? ORDER BY id ASC",
    )
    .bind(1, 3)
    .all<{ id: number; versao_hash: string }>();
  assertEquals(resFaixa.results.map((r) => r.id), [2, 3]);

  await assertRejects(
    () =>
      banco
        .prepare("SELECT id FROM deltas_catalogo WHERE versao_hash IN (?, ?)")
        .bind("so_um")
        .all(),
    Error,
    "Esperados 2 parâmetros",
  );

  await assertRejects(
    () =>
      banco
        .prepare("SELECT * FROM deltas_catalogo WHERE id > ? AND id <= ?")
        .bind(1)
        .all(),
    Error,
    "Esperados 2 parâmetros",
  );

  await assertRejects(
    () => banco.prepare("DELETE FROM deltas_catalogo").all(),
    Error,
    "consulta SQL não suportada",
  );

  banco.erroSimulado = new Error("D1 indisponivel");
  await assertRejects(
    () =>
      banco
        .prepare("SELECT id, versao_hash FROM deltas_catalogo WHERE versao_hash IN (?, ?)")
        .bind("v1", "v2")
        .all(),
    Error,
    "D1 indisponivel",
  );
});
