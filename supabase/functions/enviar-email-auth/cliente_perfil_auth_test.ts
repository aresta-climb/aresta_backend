// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import { ROTA_CONSULTAR_PERFIS } from "../../../aresta_api/openapi/generated/ts/perfil.ts";
import {
  ClientePerfilAuthHttp,
  TIMEOUT_PERFIL_AUTH_MS,
} from "./cliente_perfil_auth.ts";

Deno.test("ClientePerfilAuthHttp: consulta idioma_preferido via ROTA_CONSULTAR_PERFIS com AbortSignal.timeout <= 1200ms", async () => {
  assertEquals(TIMEOUT_PERFIL_AUTH_MS <= 1_200, true);

  let urlChamada = "";
  let apiKey = "";
  let authHeader = "";
  const cliente = new ClientePerfilAuthHttp({
    supabaseUrl: "https://projeto.supabase.co/",
    chaveServiceRole: "sb_secret_teste",
    fetchFn: (input, init) => {
      urlChamada = String(input);
      const h = new Headers(init?.headers);
      apiKey = h.get("apikey") ?? "";
      authHeader = h.get("Authorization") ?? "";
      assertEquals(init?.signal instanceof AbortSignal, true);
      return Promise.resolve(
        new Response(JSON.stringify([{ idioma_preferido: "ja" }]), { status: 200 }),
      );
    },
  });

  const idioma = await cliente.obterIdiomaPreferido("11111111-1111-4111-8111-111111111111");
  assertEquals(idioma, "ja");
  assertEquals(
    urlChamada,
    `https://projeto.supabase.co${ROTA_CONSULTAR_PERFIS}?select=idioma_preferido&user_id=eq.11111111-1111-4111-8111-111111111111&limit=1`,
  );
  assertEquals(apiKey, "sb_secret_teste");
  assertEquals(authHeader, "Bearer sb_secret_teste");
});

Deno.test("ClientePerfilAuthHttp: retorna null apenas em HTTP 200 vazio ou campo nulo e falha ruidosamente em 4xx/5xx/JSON invalido", async () => {
  const criarCliente = (resposta: Response | Error) =>
    new ClientePerfilAuthHttp({
      supabaseUrl: "https://projeto.supabase.co",
      chaveServiceRole: "sb_secret_teste",
      fetchFn: () =>
        resposta instanceof Error
          ? Promise.reject(resposta)
          : Promise.resolve(resposta),
    });

  // 200 [] -> usuário ainda sem perfil
  assertEquals(
    await criarCliente(new Response("[]", { status: 200 })).obterIdiomaPreferido("u-1"),
    null,
  );
  // 200 [{ idioma_preferido: null }] -> null
  assertEquals(
    await criarCliente(
      new Response(JSON.stringify([{ idioma_preferido: null }]), { status: 200 }),
    ).obterIdiomaPreferido("u-1"),
    null,
  );
  // 200 [{ idioma_preferido: "   " }] -> null
  assertEquals(
    await criarCliente(
      new Response(JSON.stringify([{ idioma_preferido: "   " }]), { status: 200 }),
    ).obterIdiomaPreferido("u-1"),
    null,
  );

  // Fail-Fast em 401, 403, 404, 500, 503 e corpo não-array
  for (const status of [400, 401, 403, 404, 500, 503]) {
    await assertRejects(
      () =>
        criarCliente(new Response("erro", { status })).obterIdiomaPreferido("u-1"),
      Error,
      `HTTP ${status}`,
    );
  }
  await assertRejects(
    () =>
      criarCliente(new Response('{"nao":"array"}', { status: 200 })).obterIdiomaPreferido("u-1"),
    Error,
  );
  await assertRejects(
    () => criarCliente(new Error("timeout")).obterIdiomaPreferido("u-1"),
    Error,
  );
});

Deno.test("ClientePerfilAuthHttp: verificarSaudeBanco valida leitura de idioma_preferido e falha em erro HTTP", async () => {
  let urlSaude = "";
  const okCliente = new ClientePerfilAuthHttp({
    supabaseUrl: "https://projeto.supabase.co",
    chaveServiceRole: "sb_secret_teste",
    fetchFn: (input) => {
      urlSaude = String(input);
      return Promise.resolve(new Response("[]", { status: 200 }));
    },
  });
  await okCliente.verificarSaudeBanco();
  assertEquals(
    urlSaude,
    `https://projeto.supabase.co${ROTA_CONSULTAR_PERFIS}?select=idioma_preferido&limit=1`,
  );

  const erroCliente = new ClientePerfilAuthHttp({
    supabaseUrl: "https://projeto.supabase.co",
    chaveServiceRole: "sb_secret_teste",
    fetchFn: () => Promise.resolve(new Response("indisponivel", { status: 503 })),
  });
  await assertRejects(() => erroCliente.verificarSaudeBanco(), Error, "HTTP 503");
});
