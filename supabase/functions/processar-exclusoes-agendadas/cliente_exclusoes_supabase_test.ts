// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import { ROTA_CONSULTAR_PERFIS } from "../../../aresta_api/openapi/generated/ts/perfil.ts";
import {
  ROTA_OBTER_SCHEMA_OPENAPI_POSTGREST,
  ROTA_PURGAR_CONTA_AGENDADA,
} from "../../../aresta_api/openapi/generated/ts/perfil_admin.ts";
import {
  ClienteExclusoesSupabaseHttp,
  LIMITE_CONTAS_POR_EXECUCAO,
  UUID_SENTINELA_SAUDE_PURGA,
} from "./cliente_exclusoes_supabase.ts";

function criarClienteComFetch(
  fetchFn: typeof fetch,
): ClienteExclusoesSupabaseHttp {
  return new ClienteExclusoesSupabaseHttp({
    supabaseUrl: "https://teste.supabase.co",
    chaveServiceRole: "srk-teste",
    fetchFn,
  });
}

Deno.test("ClienteExclusoesSupabaseHttp: lista contas vencidas com LIMIT 100 em micro-servidor HTTP local", async () => {
  let limitRecebido: string | null = null;
  const ac = new AbortController();
  const servidor = Deno.serve(
    { port: 0, hostname: "127.0.0.1", signal: ac.signal, onListen: () => {} },
    (req) => {
      const url = new URL(req.url);
      if (
        req.method === "GET" &&
        url.pathname === ROTA_CONSULTAR_PERFIS &&
        req.headers.get("Authorization") === "Bearer srk-teste"
      ) {
        limitRecebido = url.searchParams.get("limit");
        return new Response(
          JSON.stringify([
            {
              user_id: "11111111-1111-1111-1111-111111111111",
              autor_id_publico: "hv7YWgTBQGyWOX",
              autor_nome_publico: "Alice",
              exclusao_agendada_em: "2026-12-23T00:00:00Z",
              idioma_preferido: "pt-BR",
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("nao encontrado", { status: 404 });
    },
  );

  try {
    const cliente = new ClienteExclusoesSupabaseHttp({
      supabaseUrl: `http://127.0.0.1:${servidor.addr.port}`,
      chaveServiceRole: "srk-teste",
    });
    const contas = await cliente.listarContasVencidas("2026-12-24T04:15:00.000Z");

    assertEquals(contas.length, 1);
    assertEquals(contas[0].autor_id_publico, "hv7YWgTBQGyWOX");
    assertEquals(limitRecebido, String(LIMITE_CONTAS_POR_EXECUCAO));
  } finally {
    ac.abort();
    await servidor.finished;
  }
});

Deno.test("ClienteExclusoesSupabaseHttp: propaga erro HTTP ao listar contas vencidas", async () => {
  const cliente = criarClienteComFetch(() =>
    Promise.resolve(new Response("erro", { status: 500 }))
  );

  await assertRejects(
    () => cliente.listarContasVencidas("2026-12-24T04:15:00.000Z"),
    Error,
    "500",
  );
});

Deno.test("ClienteExclusoesSupabaseHttp: obtém e-mail no GoTrue Admin e trata ausência, vazio e 404 como null", async () => {
  const respostas: Record<string, Response> = {
    "/auth/v1/admin/users/u1": new Response(
      JSON.stringify({ email: " alice@exemplo.org " }),
      { status: 200 },
    ),
    "/auth/v1/admin/users/u2": new Response(JSON.stringify({ email: null }), {
      status: 200,
    }),
    "/auth/v1/admin/users/u3": new Response(JSON.stringify({ email: "   " }), {
      status: 200,
    }),
    "/auth/v1/admin/users/u4": new Response("not found", { status: 404 }),
  };

  const cliente = criarClienteComFetch((input) => {
    const caminho = new URL(String(input)).pathname;
    return Promise.resolve(respostas[caminho]);
  });

  assertEquals(await cliente.obterEmailUsuarioAuth("u1"), "alice@exemplo.org");
  assertEquals(await cliente.obterEmailUsuarioAuth("u2"), null);
  assertEquals(await cliente.obterEmailUsuarioAuth("u3"), null);
  assertEquals(await cliente.obterEmailUsuarioAuth("u4"), null);
});

Deno.test("ClienteExclusoesSupabaseHttp: propaga erro HTTP 500 do GoTrue Admin", async () => {
  const cliente = criarClienteComFetch(() =>
    Promise.resolve(new Response("erro gotrue", { status: 500 }))
  );

  await assertRejects(
    () => cliente.obterEmailUsuarioAuth("u-erro"),
    Error,
    "500",
  );
});

Deno.test("ClienteExclusoesSupabaseHttp: envia PATCH com avatar_url null e propaga erro HTTP", async () => {
  let payloadPatch: Record<string, unknown> | null = null;
  const clienteOk = criarClienteComFetch(async (_input, init) => {
    payloadPatch = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(null, { status: 204 });
  });

  await clienteOk.limparAvatarUrlPerfil("11111111-1111-1111-1111-111111111111");
  assertEquals(payloadPatch, { avatar_url: null });

  const clienteErro = criarClienteComFetch(() =>
    Promise.resolve(new Response("erro patch", { status: 500 }))
  );
  await assertRejects(
    () => clienteErro.limparAvatarUrlPerfil("11111111-1111-1111-1111-111111111111"),
    Error,
    "500",
  );
});

Deno.test("ClienteExclusoesSupabaseHttp: executa purgar_conta_agendada retornando booleano e propagando erro HTTP", async () => {
  const cliente = criarClienteComFetch(async (_input, init) => {
    const corpo = JSON.parse(String(init?.body)) as { p_user_id: string };
    if (corpo.p_user_id === "u-ok") {
      return new Response(JSON.stringify(true), { status: 200 });
    }
    if (corpo.p_user_id === "u-cancelado") {
      return new Response(JSON.stringify(false), { status: 200 });
    }
    return new Response("erro rpc", { status: 500 });
  });

  assertEquals(await cliente.purgarContaAgendada("u-ok"), true);
  assertEquals(await cliente.purgarContaAgendada("u-cancelado"), false);
  await assertRejects(
    () => cliente.purgarContaAgendada("u-erro"),
    Error,
    "500",
  );
});

Deno.test("ClienteExclusoesSupabaseHttp: verificarSaudeBanco aprova quando perfis, OpenAPI e no-op UUID zero estão íntegros", async () => {
  const cliente = criarClienteComFetch((input) => {
    const url = new URL(String(input));
    if (url.pathname === ROTA_CONSULTAR_PERFIS) {
      return Promise.resolve(new Response(JSON.stringify([]), { status: 200 }));
    }
    if (url.pathname === ROTA_OBTER_SCHEMA_OPENAPI_POSTGREST) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            paths: {
              "/interacoes_comunidade": {},
              "/rpc/agendar_exclusao_minha_conta": {},
              "/rpc/cancelar_exclusao_minha_conta": {},
              "/rpc/purgar_conta_agendada": {},
            },
          }),
          { status: 200 },
        ),
      );
    }
    if (url.pathname === ROTA_PURGAR_CONTA_AGENDADA) {
      return Promise.resolve(new Response(JSON.stringify(false), { status: 200 }));
    }
    return Promise.resolve(new Response("404", { status: 404 }));
  });

  await cliente.verificarSaudeBanco();
});

Deno.test("ClienteExclusoesSupabaseHttp: verificarSaudeBanco falha quando colunas em perfis retornam erro HTTP", async () => {
  const cliente = criarClienteComFetch(() =>
    Promise.resolve(new Response("erro colunas", { status: 400 }))
  );

  await assertRejects(() => cliente.verificarSaudeBanco(), Error, "400");
});

Deno.test("ClienteExclusoesSupabaseHttp: verificarSaudeBanco falha quando OpenAPI retorna erro HTTP ou sem paths", async () => {
  const clienteHttp502 = criarClienteComFetch((input) => {
    const url = new URL(String(input));
    if (url.pathname === ROTA_CONSULTAR_PERFIS) {
      return Promise.resolve(new Response("[]", { status: 200 }));
    }
    return Promise.resolve(new Response("erro openapi", { status: 502 }));
  });
  await assertRejects(() => clienteHttp502.verificarSaudeBanco(), Error, "502");

  const clienteSemPaths = criarClienteComFetch((input) => {
    const url = new URL(String(input));
    if (url.pathname === ROTA_CONSULTAR_PERFIS) {
      return Promise.resolve(new Response("[]", { status: 200 }));
    }
    return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
  });
  await assertRejects(
    () => clienteSemPaths.verificarSaudeBanco(),
    Error,
    "paths",
  );
});

Deno.test("ClienteExclusoesSupabaseHttp: verificarSaudeBanco falha quando falta RPC/tabela obrigatória ou existe RPC/tabela legada", async () => {
  const criarComPaths = (paths: Record<string, unknown>) =>
    criarClienteComFetch((input) => {
      const url = new URL(String(input));
      if (url.pathname === ROTA_CONSULTAR_PERFIS) {
        return Promise.resolve(new Response("[]", { status: 200 }));
      }
      return Promise.resolve(
        new Response(JSON.stringify({ paths }), { status: 200 }),
      );
    });

  await assertRejects(
    () =>
      criarComPaths({
        "/interacoes_comunidade": {},
        "/rpc/agendar_exclusao_minha_conta": {},
        "/rpc/cancelar_exclusao_minha_conta": {},
      }).verificarSaudeBanco(),
    Error,
    "purgar_conta_agendada",
  );

  await assertRejects(
    () =>
      criarComPaths({
        "/rpc/agendar_exclusao_minha_conta": {},
        "/rpc/cancelar_exclusao_minha_conta": {},
        "/rpc/purgar_conta_agendada": {},
      }).verificarSaudeBanco(),
    Error,
    "interacoes_comunidade",
  );

  await assertRejects(
    () =>
      criarComPaths({
        "/interacoes_comunidade": {},
        "/rpc/agendar_exclusao_minha_conta": {},
        "/rpc/cancelar_exclusao_minha_conta": {},
        "/rpc/purgar_conta_agendada": {},
        "/rpc/excluir_minha_conta": {},
      }).verificarSaudeBanco(),
    Error,
    "excluir_minha_conta",
  );

  await assertRejects(
    () =>
      criarComPaths({
        "/interacoes_comunidade": {},
        "/fila_interacoes": {},
        "/rpc/agendar_exclusao_minha_conta": {},
        "/rpc/cancelar_exclusao_minha_conta": {},
        "/rpc/purgar_conta_agendada": {},
      }).verificarSaudeBanco(),
    Error,
    "fila_interacoes",
  );
});

Deno.test("ClienteExclusoesSupabaseHttp: verificarSaudeBanco falha quando no-op com UUID zero retorna true", async () => {
  const cliente = criarClienteComFetch(async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === ROTA_CONSULTAR_PERFIS) {
      return new Response("[]", { status: 200 });
    }
    if (url.pathname === ROTA_OBTER_SCHEMA_OPENAPI_POSTGREST) {
      return new Response(
        JSON.stringify({
          paths: {
            "/interacoes_comunidade": {},
            "/rpc/agendar_exclusao_minha_conta": {},
            "/rpc/cancelar_exclusao_minha_conta": {},
            "/rpc/purgar_conta_agendada": {},
          },
        }),
        { status: 200 },
      );
    }
    const corpo = JSON.parse(String(init?.body)) as { p_user_id: string };
    assertEquals(corpo.p_user_id, UUID_SENTINELA_SAUDE_PURGA);
    return new Response(JSON.stringify(true), { status: 200 });
  });

  await assertRejects(
    () => cliente.verificarSaudeBanco(),
    Error,
    "purgar_conta_agendada",
  );
});
