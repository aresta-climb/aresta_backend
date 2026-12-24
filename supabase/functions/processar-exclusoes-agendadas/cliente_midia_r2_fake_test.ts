// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import { ClienteMidiaR2Fake } from "./cliente_midia_r2_fake.ts";

Deno.test("ClienteMidiaR2Fake: remove mídias, simula falhas por autor e verifica saúde determinística", async () => {
  const fake = new ClienteMidiaR2Fake();
  fake.arquivosPorAutor.set("hv7YWgTBQGyWOX", 2);

  const res = await fake.removerMidiaPerfil("hv7YWgTBQGyWOX");
  assertEquals(res, { autor_id_publico: "hv7YWgTBQGyWOX", arquivos_removidos: 2 });
  assertEquals(fake.autoresRemovidos, ["hv7YWgTBQGyWOX"]);

  const resVazio = await fake.removerMidiaPerfil("hv7YWgTBQGyWOX");
  assertEquals(resVazio.arquivos_removidos, 0);

  fake.falhasPorAutor.set("FALHA_R2_12345", new Error("R2 S3 503"));
  await assertRejects(
    () => fake.removerMidiaPerfil("FALHA_R2_12345"),
    Error,
    "503",
  );

  await fake.verificarSaude();
  assertEquals(fake.saudeVerificada, true);

  fake.erroSaudeSimulado = new Error("credencial S3 inválida");
  await assertRejects(() => fake.verificarSaude(), Error, "credencial S3");

  fake.limpar();
  assertEquals(fake.autoresRemovidos.length, 0);
  assertEquals(fake.saudeVerificada, false);
  await fake.verificarSaude();
  assertEquals(fake.saudeVerificada, true);
});
