// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import { ClienteGithubFeedbacksFake } from "../src/cliente_github_feedbacks_fake.ts";

Deno.test("cliente_github_feedbacks_fake: retorna feedbacks por croqui e respeita erroForcado", async () => {
  const fake = new ClienteGithubFeedbacksFake();
  const res = await fake.listarFeedbacksAbertosCroqui("br_mg_cipo");
  assertEquals(res.croqui_id, "br_mg_cipo");
  assertEquals(res.total_abertos, 1);
  assertEquals(res.itens[0].numero, 42);

  const vazio = await fake.listarFeedbacksAbertosCroqui("br_rj_desconhecido");
  assertEquals(vazio.total_abertos, 0);
  assertEquals(vazio.itens, []);
  assertEquals(fake.chamadas, ["br_mg_cipo", "br_rj_desconhecido"]);

  fake.erroForcado = "GitHub indisponivel";
  await assertRejects(
    () => fake.listarFeedbacksAbertosCroqui("br_mg_cipo"),
    Error,
    "GitHub indisponivel",
  );
});
