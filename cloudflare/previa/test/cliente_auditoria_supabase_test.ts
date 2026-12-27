// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals } from "@std/assert";
import {
  obterQuantidadeSessoesAtivasBanco,
  registrarFimSessao,
  registrarInicioSessao,
} from "../src/cliente_auditoria_supabase.ts";

Deno.test("cliente_auditoria_supabase: registra início e fim de sessão com SUPABASE_SECRET_KEY e AbortSignal", async () => {
  let requisicaoInicio: Record<string, unknown> | null = null;
  let requisicaoFim: Record<string, unknown> | null = null;
  const sinais: unknown[] = [];

  const fetchFronteira: typeof fetch = (input, init) => {
    sinais.push(init?.signal);
    const urlStr = String(input);
    const headers = new Headers(init?.headers);
    assertEquals(headers.get("apikey"), "sb_secret_chave_teste");
    assertEquals(headers.get("Authorization"), "Bearer sb_secret_chave_teste");

    if (init?.method === "POST" && urlStr.includes("/auditoria_sessoes_previa")) {
      requisicaoInicio = JSON.parse(String(init.body));
      return Promise.resolve(
        new Response(JSON.stringify([{ id: "uuid-audit-1234" }]), { status: 201 }),
      );
    }
    if (init?.method === "PATCH" && urlStr.includes("/auditoria_sessoes_previa")) {
      requisicaoFim = JSON.parse(String(init.body));
      return Promise.resolve(new Response(JSON.stringify([]), { status: 200 }));
    }
    return Promise.resolve(new Response("Not Found", { status: 404 }));
  };

  const idCriado = await registrarInicioSessao(
    {
      usuarioId: "usr_123",
      usuarioEmail: "teste@aresta.com",
      codigo: "k9x2-p83a",
      urlPrevia: "https://previa.arestaclimb.com/k9x2-p83a",
      ipOrigem: "177.18.20.30",
      ipLocal: "192.168.1.15",
      portaLocal: 8421,
      userAgent: "ArestaEditor/1.0",
    },
    {
      SUPABASE_URL: "https://fake.supabase.co",
      SUPABASE_SECRET_KEY: "sb_secret_chave_teste",
      executarFetch: fetchFronteira,
    },
  );

  assertEquals(idCriado, "uuid-audit-1234");
  assertEquals(requisicaoInicio?.["usuario_id"], "usr_123");
  assertEquals(requisicaoInicio?.["ip_origem"], "177.18.20.30");
  assertEquals(requisicaoInicio?.["ip_local"], "192.168.1.15");

  const sucessoFim = await registrarFimSessao(
    "uuid-audit-1234",
    {
      encerradoEm: new Date().toISOString(),
      duracaoSegundos: 120,
      motivoEncerramento: "desconexao_editor",
    },
    {
      SUPABASE_URL: "https://fake.supabase.co",
      SUPABASE_SECRET_KEY: "sb_secret_chave_teste",
      executarFetch: fetchFronteira,
    },
  );

  assertEquals(sucessoFim, true);
  assertEquals(requisicaoFim?.["duracao_segundos"], 120);
  assertEquals(requisicaoFim?.["motivo_encerramento"], "desconexao_editor");
  assertEquals(sinais.length, 2);
  assertEquals(sinais.every((s) => s instanceof AbortSignal), true);
});

Deno.test("cliente_auditoria_supabase: trata credenciais ausentes, erros de rede/HTTP e consulta sessões ativas via HEAD e GET", async () => {
  assertEquals(
    await registrarInicioSessao(
      {
        usuarioId: "u1",
        usuarioEmail: "u1@aresta.com",
        codigo: "cod1",
        urlPrevia: "https://previa.arestaclimb.com/cod1",
      },
      {},
    ),
    null,
  );
  assertEquals(
    await registrarFimSessao(
      "id_123",
      {
        encerradoEm: new Date().toISOString(),
        duracaoSegundos: 0,
        motivoEncerramento: "normal",
      },
      {},
    ),
    false,
  );
  assertEquals(await obterQuantidadeSessoesAtivasBanco({}), null);

  assertEquals(
    await registrarInicioSessao(
      {
        usuarioId: "u1",
        usuarioEmail: "u1@aresta.com",
        codigo: "cod1",
        urlPrevia: "https://previa.arestaclimb.com/cod1",
      },
      {
        SUPABASE_URL: "https://fake.supabase.co",
        SUPABASE_SECRET_KEY: "sb_secret_teste",
        executarFetch: () => Promise.reject(new Error("Erro de rede")),
      },
    ),
    null,
  );

  assertEquals(
    await registrarFimSessao(
      "cod1",
      {
        encerradoEm: new Date().toISOString(),
        duracaoSegundos: 10,
        motivoEncerramento: "normal",
      },
      {
        SUPABASE_URL: "https://fake.supabase.co",
        SUPABASE_SECRET_KEY: "sb_secret_teste",
        executarFetch: () => Promise.resolve(new Response("Erro interno", { status: 500 })),
      },
    ),
    false,
  );

  assertEquals(
    await obterQuantidadeSessoesAtivasBanco({
      SUPABASE_URL: "https://fake.supabase.co",
      SUPABASE_SECRET_KEY: "sb_secret_teste",
      executarFetch: () =>
        Promise.resolve(
          new Response(null, { status: 200, headers: { "content-range": "0-2/3" } }),
        ),
    }),
    3,
  );

  assertEquals(
    await obterQuantidadeSessoesAtivasBanco({
      SUPABASE_URL: "https://fake.supabase.co",
      SUPABASE_SECRET_KEY: "sb_secret_teste",
      executarFetch: () =>
        Promise.resolve(new Response(JSON.stringify([{ id: 1 }, { id: 2 }]), { status: 200 })),
    }),
    2,
  );
});
