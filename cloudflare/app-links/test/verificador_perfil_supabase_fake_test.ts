// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  assertEquals,
  assertRejects,
} from "https://deno.land/std@0.192.0/testing/asserts.ts";
import { VerificadorPerfilSupabaseFake } from "./verificador_perfil_supabase_fake.ts";

Deno.test("VerificadorPerfilSupabaseFake: resolve autor_id_publico por token e simula falha", async () => {
  const fake = new VerificadorPerfilSupabaseFake();
  fake.registrarSessao("jwt-valido", "hv7YWgTBQGyWOX");

  assertEquals(await fake.resolverAutorIdPublicoAutenticado("jwt-valido"), "hv7YWgTBQGyWOX");
  assertEquals(await fake.resolverAutorIdPublicoAutenticado("inexistente"), null);

  fake.erroSimulado = new Error("Supabase offline");
  await assertRejects(
    () => fake.resolverAutorIdPublicoAutenticado("jwt-valido"),
    Error,
    "Supabase offline",
  );
});
