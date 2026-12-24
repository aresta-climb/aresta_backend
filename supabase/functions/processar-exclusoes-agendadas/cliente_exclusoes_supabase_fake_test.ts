// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import { ClienteExclusoesSupabaseFake } from "./cliente_exclusoes_supabase_fake.ts";

Deno.test("ClienteExclusoesSupabaseFake: lista contas vencidas registradas e propaga erroListar", async () => {
  const fake = new ClienteExclusoesSupabaseFake();
  fake.contasVencidas.push({
    user_id: "11111111-1111-1111-1111-111111111111",
    autor_id_publico: "hv7YWgTBQGyWOX",
    autor_nome_publico: "Escalada Teste",
    exclusao_agendada_em: "2026-12-23T00:00:00.000Z",
    idioma_preferido: "pt-BR",
  });

  assertEquals((await fake.listarContasVencidas("2026-12-24T04:15:00Z")).length, 1);

  fake.erroListar = new Error("falha listar");
  await assertRejects(
    () => fake.listarContasVencidas("2026-12-24T00:00:00Z"),
    Error,
    "falha listar",
  );
});

Deno.test("ClienteExclusoesSupabaseFake: resolve e-mail no GoTrue, retorna null se ausente e propaga erro", async () => {
  const fake = new ClienteExclusoesSupabaseFake();
  fake.emailsPorUserId.set(
    "11111111-1111-1111-1111-111111111111",
    "teste@exemplo.org",
  );

  assertEquals(
    await fake.obterEmailUsuarioAuth("11111111-1111-1111-1111-111111111111"),
    "teste@exemplo.org",
  );
  assertEquals(
    await fake.obterEmailUsuarioAuth("99999999-9999-9999-9999-999999999999"),
    null,
  );

  fake.erroEmailPorUserId.set(
    "11111111-1111-1111-1111-111111111111",
    new Error("falha auth"),
  );
  await assertRejects(
    () => fake.obterEmailUsuarioAuth("11111111-1111-1111-1111-111111111111"),
    Error,
    "falha auth",
  );
});

Deno.test("ClienteExclusoesSupabaseFake: registra limpeza de avatar_url e propaga erroLimparAvatar", async () => {
  const fake = new ClienteExclusoesSupabaseFake();

  await fake.limparAvatarUrlPerfil("11111111-1111-1111-1111-111111111111");
  assertEquals(fake.avataresLimpos, ["11111111-1111-1111-1111-111111111111"]);

  fake.erroLimparAvatar = new Error("falha avatar");
  await assertRejects(
    () => fake.limparAvatarUrlPerfil("11111111-1111-1111-1111-111111111111"),
    Error,
    "falha avatar",
  );
});

Deno.test("ClienteExclusoesSupabaseFake: executa purga configurável (true/false) e propaga erroPurgaPorUserId", async () => {
  const fake = new ClienteExclusoesSupabaseFake();
  fake.resultadoPurgaPorUserId.set("22222222-2222-2222-2222-222222222222", false);

  assertEquals(
    await fake.purgarContaAgendada("11111111-1111-1111-1111-111111111111"),
    true,
  );
  assertEquals(
    await fake.purgarContaAgendada("22222222-2222-2222-2222-222222222222"),
    false,
  );

  fake.erroPurgaPorUserId.set(
    "11111111-1111-1111-1111-111111111111",
    new Error("falha purga"),
  );
  await assertRejects(
    () => fake.purgarContaAgendada("11111111-1111-1111-1111-111111111111"),
    Error,
    "falha purga",
  );
});

Deno.test("ClienteExclusoesSupabaseFake: valida saúde do banco, propaga erroSaudeBanco e restaura estado em limpar", async () => {
  const fake = new ClienteExclusoesSupabaseFake();

  await fake.verificarSaudeBanco();
  assertEquals(fake.saudeBancoVerificada, true);

  fake.erroSaudeBanco = new Error("falha saude");
  await assertRejects(() => fake.verificarSaudeBanco(), Error, "falha saude");

  fake.limpar();
  assertEquals(fake.contasVencidas.length, 0);
  assertEquals(fake.saudeBancoVerificada, false);
});
