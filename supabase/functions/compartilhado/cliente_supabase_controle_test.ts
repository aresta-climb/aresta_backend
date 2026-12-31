// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertThrows } from "@std/assert";
import {
  atualizarMetadadosPr,
  extrairChaveSecretaSupabase,
  MENSAGEM_CONTA_BLOQUEADA_EDITOR,
  obterClienteSupabaseAdmin,
  obterRegistroBranch,
  possuiBloqueioEditor,
  registrarNovaBranch,
  validarTokenJwt,
} from "./cliente_supabase_controle.ts";
import { ClienteSupabaseControleFake } from "./cliente_supabase_controle_fake.ts";

Deno.test("cliente_supabase_controle: sinaliza editorBloqueado apenas quando app_metadata.editor_bloqueado === true sem consultar public.perfis", async () => {
  const fake = new ClienteSupabaseControleFake();
  fake.forcarErroBanco = true;
  fake.registrarTokenUsuario("token-editor-bloqueado", {
    id: "user-bloq",
    email: "moderado@teste.com",
    app_metadata: { editor_bloqueado: true },
  });
  fake.registrarTokenUsuario("token-editor-falso", {
    id: "user-ok",
    email: "ativo@teste.com",
    app_metadata: { editor_bloqueado: false },
  });
  const cliente = fake.comoSupabaseClient();

  assertEquals(possuiBloqueioEditor({ editor_bloqueado: true }), true);
  assertEquals(possuiBloqueioEditor({ editor_bloqueado: false }), false);
  assertEquals(possuiBloqueioEditor({ editor_bloqueado: "true" }), false);
  assertEquals(possuiBloqueioEditor(null), false);
  assertEquals(possuiBloqueioEditor(undefined), false);
  assertEquals(
    MENSAGEM_CONTA_BLOQUEADA_EDITOR,
    "Acesso negado: esta conta não está habilitada para utilizar o Aresta Editor.",
  );

  const bloqueado = await validarTokenJwt("Bearer token-editor-bloqueado", cliente);
  assertEquals(bloqueado?.idUsuario, "user-bloq");
  assertEquals(bloqueado?.email, "moderado@teste.com");
  assertEquals(bloqueado?.editorBloqueado, true);

  fake.forcarErroBanco = false;
  const permitido = await validarTokenJwt("Bearer token-editor-falso", cliente);
  assertEquals(permitido?.idUsuario, "user-ok");
  assertEquals(permitido?.editorBloqueado, false);
});

Deno.test("cliente_supabase_controle: validarTokenJwt prioriza autor_nome_publico de public.perfis e aceita formatos Bearer/Basic", async () => {
  const fake = new ClienteSupabaseControleFake();
  fake.registrarTokenUsuario("token-valido", {
    id: "user-123",
    email: "escalador@teste.com",
    user_metadata: {
      full_name: "Antônio Carlos",
    },
  });
  fake.salvarPerfil({
    user_id: "user-123",
    autor_id_publico: "hv7YWgTBQGyWOX",
    autor_nome_publico: "Tonico",
  });
  const cliente = fake.comoSupabaseClient();

  const resultadoValido = await validarTokenJwt("token-valido", cliente);
  assertEquals(resultadoValido?.idUsuario, "user-123");
  assertEquals(resultadoValido?.email, "escalador@teste.com");
  assertEquals(resultadoValido?.nomeCompleto, "Tonico");

  assertEquals((await validarTokenJwt("Bearer token-valido", cliente))?.idUsuario, "user-123");
  assertEquals(
    (await validarTokenJwt(`Basic ${btoa("bearer:token-valido")}`, cliente))?.idUsuario,
    "user-123",
  );
  assertEquals(
    (await validarTokenJwt(`Basic ${btoa("x-access-token:token-valido")}`, cliente))?.idUsuario,
    "user-123",
  );
  assertEquals(
    (await validarTokenJwt(`Basic ${btoa("user:token-valido")}`, cliente))?.idUsuario,
    "user-123",
  );
  assertEquals(
    (await validarTokenJwt(`Basic ${btoa("token-valido")}`, cliente))?.idUsuario,
    "user-123",
  );
  assertEquals(await validarTokenJwt("Basic %%%invalido%%%", cliente), null);
  assertEquals(await validarTokenJwt("", cliente), null);
  assertEquals(await validarTokenJwt("token-invalido", cliente), null);
});

Deno.test("cliente_supabase_controle: validarTokenJwt usa metadados OAuth ou prefixo de e-mail quando public.perfis ainda não possui linha", async () => {
  const fake = new ClienteSupabaseControleFake();
  fake.registrarTokenUsuario("token-sem-perfil", {
    id: "user-456",
    email: "escalador_sem_nome@teste.com",
    user_metadata: {},
  });
  fake.registrarTokenUsuario("token-meta-publico", {
    id: "user-789",
    email: "outro@teste.com",
    user_metadata: { autor_nome_publico: "Renato Utsch" },
  });
  const cliente = fake.comoSupabaseClient();

  const semNome = await validarTokenJwt("token-sem-perfil", cliente);
  assertEquals(semNome?.nomeCompleto, "escalador_sem_nome");

  const comMeta = await validarTokenJwt("token-meta-publico", cliente);
  assertEquals(comMeta?.nomeCompleto, "Renato Utsch");
});

Deno.test("cliente_supabase_controle: obterRegistroBranch, registrarNovaBranch e atualizarMetadadosPr operam com Fake determinístico", async () => {
  const fake = new ClienteSupabaseControleFake();
  const cliente = fake.comoSupabaseClient();

  assertEquals(await obterRegistroBranch("sugestao-inexistente", cliente), null);

  const criada = await registrarNovaBranch(
    {
      branchName: "sugestao-nova",
      authorId: "user-123",
      authorEmail: "autor@teste.com",
      authorName: "Tonico",
    },
    cliente,
  );
  assertEquals(criada?.branch_name, "sugestao-nova");
  assertEquals(criada?.author_name, "Tonico");

  const atualizada = await atualizarMetadadosPr(
    "sugestao-nova",
    {
      prNumber: 99,
      prUrl: "https://github.com/aresta-climb/aresta_db/pull/99",
    },
    cliente,
  );
  assertEquals(atualizada, true);

  const lida = await obterRegistroBranch("sugestao-nova", cliente);
  assertEquals(lida?.pr_number, 99);
  assertEquals(lida?.pr_url, "https://github.com/aresta-climb/aresta_db/pull/99");

  fake.forcarErroBanco = true;
  assertEquals(await obterRegistroBranch("sugestao-nova", cliente), null);
  assertEquals(
    await registrarNovaBranch(
      {
        branchName: "sugestao-falha",
        authorId: "user-123",
        authorEmail: "autor@teste.com",
        authorName: "Tonico",
      },
      cliente,
    ),
    null,
  );
  assertEquals(
    await atualizarMetadadosPr("sugestao-nova", { prNumber: 100, prUrl: "https://x" }, cliente),
    false,
  );
});

Deno.test("cliente_supabase_controle: obterClienteSupabaseAdmin e extrairChaveSecretaSupabase tratam JSON, string e ausência", () => {
  const urlAnterior = Deno.env.get("SUPABASE_URL");
  const chavesAnterior = Deno.env.get("SUPABASE_SECRET_KEYS");
  try {
    Deno.env.set("SUPABASE_URL", "http://localhost:54321");
    Deno.env.set("SUPABASE_SECRET_KEYS", JSON.stringify({ default: "sb_secret_chave_json" }));
    assertEquals(typeof obterClienteSupabaseAdmin().from, "function");

    Deno.env.set("SUPABASE_SECRET_KEYS", JSON.stringify({ service_role: "eyJ_legado" }));
    assertEquals(extrairChaveSecretaSupabase(), "");

    Deno.env.set("SUPABASE_SECRET_KEYS", JSON.stringify({ custom: "sb_secret_custom" }));
    assertEquals(extrairChaveSecretaSupabase(), "sb_secret_custom");

    Deno.env.set("SUPABASE_SECRET_KEYS", JSON.stringify("sb_secret_json_string"));
    assertEquals(extrairChaveSecretaSupabase(), "sb_secret_json_string");

    Deno.env.set("SUPABASE_SECRET_KEYS", "12345");
    assertEquals(extrairChaveSecretaSupabase(), "");

    Deno.env.set("SUPABASE_SECRET_KEYS", "sb_secret_chave_direta");
    assertEquals(typeof obterClienteSupabaseAdmin().from, "function");

    Deno.env.delete("SUPABASE_SECRET_KEYS");
    assertEquals(extrairChaveSecretaSupabase(), "");
    assertThrows(() => obterClienteSupabaseAdmin(), Error, "supabaseKey is required");
  } finally {
    if (urlAnterior === undefined) Deno.env.delete("SUPABASE_URL");
    else Deno.env.set("SUPABASE_URL", urlAnterior);
    if (chavesAnterior === undefined) Deno.env.delete("SUPABASE_SECRET_KEYS");
    else Deno.env.set("SUPABASE_SECRET_KEYS", chavesAnterior);
  }
});
