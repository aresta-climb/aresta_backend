// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertExists } from "@std/assert";
import {
  decodificarPayloadJwt,
  extrairJwtDeCabecalho,
  validarTokenJwt,
} from "../src/validador_jwt.ts";
import { criarJwtSintaticoTeste } from "./par_websocket_fake.ts";

Deno.test("validador_jwt: extrai JWT do cabeçalho, decodifica payload e rejeita tokens malformados ou expirados", async () => {
  const jwt = criarJwtSintaticoTeste("usr_abc_123");
  assertEquals(extrairJwtDeCabecalho(`Bearer ${jwt}`), jwt);
  assertEquals(extrairJwtDeCabecalho(jwt), jwt);
  assertEquals(extrairJwtDeCabecalho(null), "");
  assertEquals(extrairJwtDeCabecalho(""), "");

  assertEquals(decodificarPayloadJwt("invalido"), null);
  assertEquals(decodificarPayloadJwt("a.b"), null);
  assertEquals(decodificarPayloadJwt("a.!!!nao-json!!!.c"), null);
  assertEquals(decodificarPayloadJwt(jwt)?.sub, "usr_abc_123");

  const jwtExpirado = criarJwtSintaticoTeste(
    "usr_exp",
    Math.floor(Date.now() / 1000) - 100,
  );
  assertEquals(await validarTokenJwt(jwtExpirado), null);
  assertEquals(await validarTokenJwt("token_invalido_sem_pontos"), null);
  assertEquals(await validarTokenJwt(""), null);
  assertEquals(await validarTokenJwt(null), null);
});

Deno.test("validador_jwt: falha fechado se Supabase não estiver configurado no ambiente", async () => {
  const jwt = criarJwtSintaticoTeste("usr_sem_config");
  const resultado = await validarTokenJwt(`Bearer ${jwt}`, {});
  assertEquals(resultado, null);
});

Deno.test("validador_jwt: valida usuário contra /auth/v1/user real com Deno.serve, rejeita banido/401/rede/corpo incompleto e anexa AbortSignal", async () => {
  const jwtAtivo = criarJwtSintaticoTeste("usr_ativo");
  const jwtBloqueadoEditor = criarJwtSintaticoTeste("usr_bloq_editor");
  const jwtBanido = criarJwtSintaticoTeste("usr_banido");
  const jwtDesbanido = criarJwtSintaticoTeste("usr_desbanido");
  const jwtIncompleto = criarJwtSintaticoTeste("usr_incompleto");
  const jwtInvalido = criarJwtSintaticoTeste("usr_invalido");

  const ac = new AbortController();
  const servidor = Deno.serve(
    { port: 0, hostname: "127.0.0.1", signal: ac.signal, onListen: () => {} },
    (req) => {
      const auth = req.headers.get("Authorization");
      const apikey = req.headers.get("apikey");
      if (apikey !== "sb_publishable_teste") {
        return new Response("apikey invalida", { status: 401 });
      }
      if (auth === `Bearer ${jwtAtivo}`) {
        return new Response(
          JSON.stringify({
            id: "usr_ativo",
            email: "renato@arestaclimb.com",
            user_metadata: { nome_completo: "Renato Silva" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (auth === `Bearer ${jwtBloqueadoEditor}`) {
        return new Response(
          JSON.stringify({
            id: "usr_bloq_editor",
            email: "moderado@arestaclimb.com",
            app_metadata: { editor_bloqueado: true },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (auth === `Bearer ${jwtBanido}`) {
        return new Response(
          JSON.stringify({
            id: "usr_banido",
            email: "banido@arestaclimb.com",
            banned_until: new Date(Date.now() + 60_000).toISOString(),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (auth === `Bearer ${jwtDesbanido}`) {
        return new Response(
          JSON.stringify({
            id: "usr_desbanido",
            email: "ok@arestaclimb.com",
            banned_until: new Date(Date.now() - 60_000).toISOString(),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (auth === `Bearer ${jwtIncompleto}`) {
        return new Response(JSON.stringify({}), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ error: "invalid_jwt" }), { status: 401 });
    },
  );

  try {
    const baseUrl = `http://127.0.0.1:${servidor.addr.port}`;
    const sinais: unknown[] = [];
    const fetchObservador: typeof fetch = (input, init) => {
      sinais.push(init?.signal);
      return fetch(input, init);
    };
    const env = {
      SUPABASE_URL: baseUrl,
      SUPABASE_PUBLISHABLE_KEY: "sb_publishable_teste",
      executarFetch: fetchObservador,
    };

    const usuario = await validarTokenJwt(`Bearer ${jwtAtivo}`, env);
    assertExists(usuario);
    assertEquals(usuario.idUsuario, "usr_ativo");
    assertEquals(usuario.email, "renato@arestaclimb.com");
    assertEquals(usuario.nomeCompleto, "Renato Silva");
    assertEquals(usuario.editorBloqueado, false);

    const usuarioBloqueado = await validarTokenJwt(`Bearer ${jwtBloqueadoEditor}`, env);
    assertExists(usuarioBloqueado);
    assertEquals(usuarioBloqueado.idUsuario, "usr_bloq_editor");
    assertEquals(usuarioBloqueado.editorBloqueado, true);

    assertEquals(await validarTokenJwt(`Bearer ${jwtBanido}`, env), null);

    const desbanido = await validarTokenJwt(`Bearer ${jwtDesbanido}`, env);
    assertEquals(desbanido?.idUsuario, "usr_desbanido");
    assertEquals(desbanido?.nomeCompleto, "ok");

    assertEquals(await validarTokenJwt(`Bearer ${jwtIncompleto}`, env), null);
    assertEquals(await validarTokenJwt(`Bearer ${jwtInvalido}`, env), null);

    assertEquals(sinais.length, 6);
    assertEquals(sinais.every((s) => s instanceof AbortSignal), true);

    const erroRede = await validarTokenJwt(jwtAtivo, {
      SUPABASE_URL: baseUrl,
      SUPABASE_PUBLISHABLE_KEY: "sb_publishable_teste",
      executarFetch: () => Promise.reject(new Error("Falha de rede")),
    });
    assertEquals(erroRede, null);
  } finally {
    ac.abort();
    await servidor.finished;
  }
});
