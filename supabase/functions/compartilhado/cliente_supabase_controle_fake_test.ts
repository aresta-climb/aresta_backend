// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertThrows } from "@std/assert";
import { ClienteSupabaseControleFake } from "./cliente_supabase_controle_fake.ts";

Deno.test("ClienteSupabaseControleFake: simula auth, perfis, sugestoes_branches e falhas determinísticas", async () => {
  const fake = new ClienteSupabaseControleFake();
  fake.registrarTokenUsuario("jwt-1", {
    id: "usr-1",
    email: "tonico@arestaclimb.com",
    app_metadata: { editor_bloqueado: true },
  });
  fake.salvarPerfil({
    user_id: "usr-1",
    autor_id_publico: "hv7YWgTBQGyWOX",
    autor_nome_publico: "Tonico",
    clube_associacao: "FEMEMG",
  });

  const client = fake.comoSupabaseClient() as any;

  const authOk = await client.auth.getUser("jwt-1");
  assertEquals(authOk.data.user.id, "usr-1");
  assertEquals(authOk.data.user.app_metadata?.editor_bloqueado, true);
  const authInvalido = await client.auth.getUser("inexistente");
  assertEquals(authInvalido.data.user, null);

  const perfil = await client
    .from("perfis")
    .select("autor_nome_publico")
    .eq("user_id", "usr-1")
    .maybeSingle();
  assertEquals(perfil.data.autor_nome_publico, "Tonico");

  const inserido = await client
    .from("sugestoes_branches")
    .insert({
      branch_name: "sugestao-1",
      author_id: "usr-1",
      author_email: "tonico@arestaclimb.com",
      author_name: "Tonico",
      status: "aberta",
    })
    .select()
    .single();
  assertEquals(inserido.data.branch_name, "sugestao-1");

  await client
    .from("sugestoes_branches")
    .update({ pr_number: 42, pr_url: "https://github.com/aresta-climb/aresta_db/pull/42" })
    .eq("branch_name", "sugestao-1");
  const lido = await client
    .from("sugestoes_branches")
    .select("*")
    .eq("branch_name", "sugestao-1")
    .maybeSingle();
  assertEquals(lido.data.pr_number, 42);

  fake.forcarErroBanco = true;
  const perfilErro = await client.from("perfis").select("*").eq("user_id", "usr-1").maybeSingle();
  assertEquals(perfilErro.data, null);
  const insertErro = await client
    .from("sugestoes_branches")
    .insert({ branch_name: "b2", author_email: "a@b.c", author_name: "A" })
    .select()
    .single();
  assertEquals(insertErro.data, null);
  const updateErro = await client.from("sugestoes_branches").update({}).eq("branch_name", "sugestao-1");
  assertEquals(Boolean(updateErro.error), true);

  assertThrows(() => client.from("tabela_desconhecida"), Error, "Tabela não suportada");
});
