// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import { ClienteMidiaAdminR2Fake } from "./cliente_midia_admin_r2_fake.ts";

Deno.test("ClienteMidiaAdminR2Fake: remove mídia registrada para um autor e contabiliza arquivos", async () => {
  const fake = new ClienteMidiaAdminR2Fake();
  fake.arquivosPorAutor.set("hv7YWgTBQGyWOX", 2);

  const res = await fake.removerMidiaPerfil("hv7YWgTBQGyWOX");

  assertEquals(res, { autor_id_publico: "hv7YWgTBQGyWOX", arquivos_removidos: 2 });
  assertEquals(fake.autoresRemovidos, ["hv7YWgTBQGyWOX"]);
});

Deno.test("ClienteMidiaAdminR2Fake: retorna zero arquivos removidos quando autor não possui mídia", async () => {
  const fake = new ClienteMidiaAdminR2Fake();

  const res = await fake.removerMidiaPerfil("SEMREG12345678");

  assertEquals(res, { autor_id_publico: "SEMREG12345678", arquivos_removidos: 0 });
});

Deno.test("ClienteMidiaAdminR2Fake: propaga falha configurada para autor específico", async () => {
  const fake = new ClienteMidiaAdminR2Fake();
  fake.falhasPorAutor.set("FALHA123456789", new Error("Worker R2 HTTP 500"));

  await assertRejects(
    () => fake.removerMidiaPerfil("FALHA123456789"),
    Error,
    "Worker R2 HTTP 500",
  );
});

Deno.test("ClienteMidiaAdminR2Fake: verifica saúde com sucesso e propaga erroSaudeSimulado", async () => {
  const fake = new ClienteMidiaAdminR2Fake();

  const saude = await fake.verificarSaude();
  assertEquals(saude.status, "ok");
  assertEquals(fake.saudeVerificada, true);

  fake.erroSaudeSimulado = new Error("Saúde R2 indisponível");
  await assertRejects(() => fake.verificarSaude(), Error, "Saúde R2 indisponível");
});

Deno.test("ClienteMidiaAdminR2Fake: limpar restaura estado inicial do fake", async () => {
  const fake = new ClienteMidiaAdminR2Fake();
  await fake.removerMidiaPerfil("hv7YWgTBQGyWOX");
  await fake.verificarSaude();

  fake.limpar();

  assertEquals(fake.autoresRemovidos.length, 0);
  assertEquals(fake.saudeVerificada, false);
});
