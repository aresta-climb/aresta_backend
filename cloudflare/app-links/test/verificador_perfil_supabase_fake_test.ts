// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  assertEquals,
  assertRejects,
} from "https://deno.land/std@0.192.0/testing/asserts.ts";
import { VerificadorPerfilSupabaseFake } from "./verificador_perfil_supabase_fake.ts";

Deno.test("VerificadorPerfilSupabaseFake: retorna ativo para sessão registrada sem carência", async () => {
  const fake = new VerificadorPerfilSupabaseFake();
  fake.registrarSessao("jwt-valido", "hv7YWgTBQGyWOX");

  assertEquals(await fake.verificarPerfilAutenticado("jwt-valido"), {
    status: "ativo",
    autorIdPublico: "hv7YWgTBQGyWOX",
  });
});

Deno.test("VerificadorPerfilSupabaseFake: retorna exclusao_agendada quando sessão possui prazo agendado", async () => {
  const fake = new VerificadorPerfilSupabaseFake();
  fake.registrarSessao(
    "jwt-carencia",
    "CARENCIA123456",
    "2026-12-31T00:00:00.000Z",
  );

  assertEquals(await fake.verificarPerfilAutenticado("jwt-carencia"), {
    status: "exclusao_agendada",
    autorIdPublico: "CARENCIA123456",
    exclusaoAgendadaEm: "2026-12-31T00:00:00.000Z",
  });
});

Deno.test("VerificadorPerfilSupabaseFake: retorna nao_autorizado para token não registrado", async () => {
  const fake = new VerificadorPerfilSupabaseFake();

  assertEquals(await fake.verificarPerfilAutenticado("inexistente"), {
    status: "nao_autorizado",
  });
});

Deno.test("VerificadorPerfilSupabaseFake: propaga erroSimulado quando configurado", async () => {
  const fake = new VerificadorPerfilSupabaseFake();
  fake.erroSimulado = new Error("Supabase offline");

  await assertRejects(
    () => fake.verificarPerfilAutenticado("jwt-valido"),
    Error,
    "Supabase offline",
  );
});
