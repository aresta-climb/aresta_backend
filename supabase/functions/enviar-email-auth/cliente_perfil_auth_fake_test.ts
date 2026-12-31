// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import { ClientePerfilAuthFake } from "./cliente_perfil_auth_fake.ts";

Deno.test("ClientePerfilAuthFake: retorna idioma configurado por userId e simula falhas de consulta e saude", async () => {
  const fake = new ClientePerfilAuthFake({
    idiomasPorUsuario: { "user-1": "ar-SA", "user-2": null },
  });

  assertEquals(await fake.obterIdiomaPreferido("user-1"), "ar-SA");
  assertEquals(await fake.obterIdiomaPreferido("user-2"), null);
  assertEquals(await fake.obterIdiomaPreferido("user-inexistente"), null);
  assertEquals(fake.consultasRegistradas, ["user-1", "user-2", "user-inexistente"]);

  await fake.verificarSaudeBanco();
  assertEquals(fake.verificacoesSaude, 1);

  fake.erroConsulta = new Error("PostgREST HTTP 503");
  await assertRejects(() => fake.obterIdiomaPreferido("user-1"), Error, "PostgREST HTTP 503");

  fake.erroSaude = new Error("Banco fora do ar");
  await assertRejects(() => fake.verificarSaudeBanco(), Error, "Banco fora do ar");
});
