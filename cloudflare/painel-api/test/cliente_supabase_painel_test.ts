// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import { ClienteSupabasePainelHttp } from "../src/cliente_supabase_painel.ts";
import { ErroDominioPainel } from "../src/cliente_supabase_painel.ts";

Deno.test("cliente_supabase_painel: validarJwtUsuario extrai usuario confirmado, retorna null em 401 e lanca em 5xx", async () => {
  const requisicoes: Array<{ url: string; apikey: string | null; auth: string | null }> = [];
  const fetchFn: typeof fetch = (entrada, init) => {
    const url = String(entrada);
    const headers = new Headers(init?.headers);
    requisicoes.push({
      url,
      apikey: headers.get("apikey"),
      auth: headers.get("Authorization"),
    });
    if (headers.get("Authorization") === "Bearer jwt-ok") {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: "u-1",
            email: "Admin@ArestaClimb.com",
            email_confirmed_at: "2026-12-20T00:00:00Z",
          }),
          { status: 200 },
        ),
      );
    }
    if (headers.get("Authorization") === "Bearer jwt-500") {
      return Promise.resolve(new Response("erro", { status: 503 }));
    }
    return Promise.resolve(new Response("unauthorized", { status: 401 }));
  };

  const cliente = new ClienteSupabasePainelHttp({
    urlSupabase: "https://yzkhiaoqtxvvcyyuwmqg.supabase.co",
    chavePublicavel: "sb_publishable_teste",
    chaveSecreta: "sb_secret_teste",
    fetchFn,
  });

  const ok = await cliente.validarJwtUsuario("jwt-ok");
  assertEquals(ok, {
    userId: "u-1",
    email: "Admin@ArestaClimb.com",
    emailConfirmado: true,
  });
  assertEquals(requisicoes[0].apikey, "sb_publishable_teste");
  assertEquals(requisicoes[0].url.endsWith("/auth/v1/user"), true);

  assertEquals(await cliente.validarJwtUsuario("jwt-invalido"), null);
  await assertRejects(
    () => cliente.validarJwtUsuario("jwt-500"),
    Error,
    "HTTP 503",
  );
});

Deno.test("cliente_supabase_painel: RPCs RBAC, traducao de erros 409/404/400, listagem e snapshot do banco", async () => {
  const fetchFn: typeof fetch = (entrada, init) => {
    const url = String(entrada);
    const corpo = init?.body ? JSON.parse(String(init.body)) : {};

    if (url.endsWith("/rest/v1/rpc/resolver_sessao_painel")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            encontrado: true,
            autorizado: true,
            conta_id: "c-1",
            email_normalizado: "admin@arestaclimb.com",
            papel: "admin",
            croquis_permitidos: [],
          }),
          { status: 200 },
        ),
      );
    }
    if (url.endsWith("/rest/v1/rpc/salvar_conta_painel")) {
      if (corpo.p_email === "lockout@arestaclimb.com") {
        return Promise.resolve(
          new Response(JSON.stringify({ message: "ULTIMO_ADMIN_ATIVO" }), { status: 400 }),
        );
      }
      if (corpo.p_email === "conflito@arestaclimb.com") {
        return Promise.resolve(
          new Response(JSON.stringify({ message: "USUARIO_JA_POSSUI_CONTA_ATIVA" }), { status: 400 }),
        );
      }
      if (corpo.p_email === "protegido@arestaclimb.com") {
        return Promise.resolve(
          new Response(JSON.stringify({ message: "ADMIN_PROTEGIDO" }), { status: 400 }),
        );
      }
      if (corpo.p_email === "invalido") {
        return Promise.resolve(
          new Response(JSON.stringify({ message: "EMAIL_INVALIDO" }), { status: 400 }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: "c-2",
            email_normalizado: corpo.p_email,
            user_id: null,
            papel: corpo.p_papel,
            ativo: true,
            protegido: false,
            croquis_permitidos: corpo.p_croquis_permitidos,
            criado_em: "2026-12-26T00:00:00Z",
            atualizado_em: "2026-12-26T00:00:00Z",
          }),
          { status: 200 },
        ),
      );
    }
    if (url.endsWith("/rest/v1/rpc/revogar_conta_painel")) {
      if (corpo.p_conta_id === "c-protegida") {
        return Promise.resolve(
          new Response(JSON.stringify({ message: "ADMIN_PROTEGIDO" }), { status: 400 }),
        );
      }
      if (corpo.p_conta_id === "c-inexistente") {
        return Promise.resolve(
          new Response(JSON.stringify({ message: "CONTA_NAO_ENCONTRADA" }), { status: 400 }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            conta_id: corpo.p_conta_id,
            revogada: true,
            atualizado_em: "2026-12-26T00:01:00Z",
          }),
          { status: 200 },
        ),
      );
    }
    if (url.includes("/rest/v1/papeis_painel?")) {
      assertEquals(url.includes("protegido"), true);
      return Promise.resolve(
        new Response(
          JSON.stringify([
            {
              id: "c-1",
              email_normalizado: "autor@arestaclimb.com",
              user_id: "u-1",
              papel: "autor_croqui",
              ativo: true,
              protegido: false,
              criado_em: "2026-12-25T00:00:00Z",
              atualizado_em: "2026-12-25T00:00:00Z",
            },
          ]),
          { status: 200 },
        ),
      );
    }
    if (url.includes("/rest/v1/autores_croquis_painel?")) {
      return Promise.resolve(
        new Response(
          JSON.stringify([{ conta_id: "c-1", croqui_id: "br_mg_cipo" }]),
          { status: 200 },
        ),
      );
    }
    if (url.includes("/rest/v1/auditoria_painel_acesso?")) {
      return Promise.resolve(
        new Response(
          JSON.stringify([
            {
              id: "aud-1",
              ocorrido_em: "2026-12-26T00:00:00Z",
              ator_user_id: "u-admin",
              alvo_conta_id: "c-1",
              alvo_email: "autor@arestaclimb.com",
              acao: "CONTA_CRIADA",
              detalhes: {},
            },
          ]),
          { status: 200 },
        ),
      );
    }
    if (url.endsWith("/rest/v1/rpc/obter_snapshot_saude_banco_painel")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            tamanho_banco_bytes: 52428800,
            maior_id_http_response: 120,
            maior_runid_cron: 45,
            falhas_http: [],
            falhas_cron: [],
            coletado_em: "2026-12-26T00:05:00Z",
          }),
          { status: 200 },
        ),
      );
    }
    return Promise.resolve(new Response("not found", { status: 404 }));
  };

  const cliente = new ClienteSupabasePainelHttp({
    urlSupabase: "https://yzkhiaoqtxvvcyyuwmqg.supabase.co",
    chavePublicavel: "sb_publishable_teste",
    chaveSecreta: "sb_secret_teste",
    fetchFn,
  });

  const sessao = await cliente.resolverSessaoPainel({
    userId: "u-1",
    email: "admin@arestaclimb.com",
    emailConfirmado: true,
  });
  assertEquals(sessao.papel, "admin");

  const salva = await cliente.salvarContaPainel("u-1", {
    email: "dev@arestaclimb.com",
    papel: "dev",
    croquis_permitidos: [],
  });
  assertEquals(salva.id, "c-2");

  const err409 = await assertRejects(
    () =>
      cliente.salvarContaPainel("u-1", {
        email: "lockout@arestaclimb.com",
        papel: "dev",
        croquis_permitidos: [],
      }),
    ErroDominioPainel,
  );
  assertEquals(err409.statusHttp, 409);

  const errConflito409 = await assertRejects(
    () =>
      cliente.salvarContaPainel("u-1", {
        email: "conflito@arestaclimb.com",
        papel: "dev",
        croquis_permitidos: [],
      }),
    ErroDominioPainel,
  );
  assertEquals(errConflito409.statusHttp, 409);
  assertEquals(errConflito409.codigo, "USUARIO_JA_POSSUI_CONTA_ATIVA");

  const errProtegidoSalvar = await assertRejects(
    () =>
      cliente.salvarContaPainel("u-1", {
        email: "protegido@arestaclimb.com",
        papel: "dev",
        croquis_permitidos: [],
      }),
    ErroDominioPainel,
  );
  assertEquals(errProtegidoSalvar.statusHttp, 409);
  assertEquals(errProtegidoSalvar.codigo, "ADMIN_PROTEGIDO");

  const errProtegidoRevogar = await assertRejects(
    () => cliente.revogarContaPainel("u-1", "c-protegida"),
    ErroDominioPainel,
  );
  assertEquals(errProtegidoRevogar.statusHttp, 409);
  assertEquals(errProtegidoRevogar.codigo, "ADMIN_PROTEGIDO");

  const err400 = await assertRejects(
    () =>
      cliente.salvarContaPainel("u-1", {
        email: "invalido",
        papel: "dev",
        croquis_permitidos: [],
      }),
    ErroDominioPainel,
  );
  assertEquals(err400.statusHttp, 400);

  const err404 = await assertRejects(
    () => cliente.revogarContaPainel("u-1", "c-inexistente"),
    ErroDominioPainel,
  );
  assertEquals(err404.statusHttp, 404);

  const rev = await cliente.revogarContaPainel("u-1", "c-2");
  assertEquals(rev.revogada, true);

  const listagem = await cliente.listarContasEAuditoria();
  assertEquals(listagem.contas[0].croquis_permitidos, ["br_mg_cipo"]);
  assertEquals(listagem.contas[0].protegido, false);
  assertEquals(listagem.auditoria_recente.length, 1);

  const snap = await cliente.obterSnapshotSaudeBanco();
  assertEquals(snap.tamanho_banco_bytes, 52428800);

  // /auth/v1/user sem id retorna null, erro 500 em RPC e erro 500 em tabela lancam Error
  const clienteErros = new ClienteSupabasePainelHttp({
    urlSupabase: "https://yzkhiaoqtxvvcyyuwmqg.supabase.co",
    chavePublicavel: "sb_publishable_teste",
    chaveSecreta: "sb_secret_teste",
    fetchFn: (entrada) => {
      const url = String(entrada);
      if (url.endsWith("/auth/v1/user")) {
        return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
      }
      if (url.includes("/rest/v1/papeis_painel?")) {
        return Promise.resolve(
          new Response(
            JSON.stringify([
              {
                id: "c-sem-vinculo",
                email_normalizado: "dev@arestaclimb.com",
                user_id: null,
                papel: "dev",
                ativo: true,
                protegido: false,
                criado_em: "2026-12-26T00:00:00Z",
                atualizado_em: "2026-12-26T00:00:00Z",
              },
            ]),
            { status: 200 },
          ),
        );
      }
      if (url.includes("/rest/v1/autores_croquis_painel?")) {
        return Promise.resolve(new Response("[]", { status: 200 }));
      }
      if (url.includes("/rest/v1/auditoria_painel_acesso?")) {
        return Promise.resolve(new Response("erro db", { status: 500 }));
      }
      return Promise.resolve(new Response("erro rpc", { status: 500 }));
    },
  });
  assertEquals(await clienteErros.validarJwtUsuario("jwt-vazio"), null);
  await assertRejects(() => clienteErros.obterSnapshotSaudeBanco(), Error, "HTTP 500");
  await assertRejects(() => clienteErros.listarContasEAuditoria(), Error, "HTTP 500");

  // Conta sem vinculos de croqui devolve lista vazia
  const clienteSemVinculo = new ClienteSupabasePainelHttp({
    urlSupabase: "https://yzkhiaoqtxvvcyyuwmqg.supabase.co",
    chavePublicavel: "sb_publishable_teste",
    chaveSecreta: "sb_secret_teste",
    fetchFn: (entrada) => {
      const url = String(entrada);
      if (url.includes("/rest/v1/papeis_painel?")) {
        return Promise.resolve(
          new Response(
            JSON.stringify([
              {
                id: "c-sem-vinculo",
                email_normalizado: "dev@arestaclimb.com",
                user_id: null,
                papel: "dev",
                ativo: true,
                protegido: false,
                criado_em: "2026-12-26T00:00:00Z",
                atualizado_em: "2026-12-26T00:00:00Z",
              },
            ]),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response("[]", { status: 200 }));
    },
  });
  const listaSemVinculo = await clienteSemVinculo.listarContasEAuditoria();
  assertEquals(listaSemVinculo.contas[0].croquis_permitidos, []);

  // obterEstadoOrquestradorClima projeta apenas colunas enxutas (jamais SELECT *)
  let urlEstadoClima = "";
  const clienteEstadoClima = new ClienteSupabasePainelHttp({
    urlSupabase: "https://yzkhiaoqtxvvcyyuwmqg.supabase.co",
    chavePublicavel: "sb_publishable_teste",
    chaveSecreta: "sb_secret_teste",
    fetchFn: (entrada) => {
      urlEstadoClima = String(entrada);
      return Promise.resolve(
        new Response(
          JSON.stringify([
            {
              ultima_atualizacao_por_fonte: { cemaden: "2026-12-26T00:00:00Z" },
              ultimo_quadro_pardig_utc: "2026-12-26T00:00:00Z",
              saude_fontes: {},
              cache_estado_tempo_real: {
                mes_cota_bigquery_utc: "2026-12",
                bytes_cobrados_bigquery_mes: 1024,
                ultimo_init_weathernext_utc: "2026-12-26T00:00:00Z",
              },
              atualizado_em: "2026-12-26T00:03:00Z",
            },
          ]),
          { status: 200 },
        ),
      );
    },
  });
  const estadoClima = await clienteEstadoClima.obterEstadoOrquestradorClima();
  assertEquals(
    urlEstadoClima.endsWith(
      "/rest/v1/estado_orquestrador_clima?chave=eq.principal&select=ultima_atualizacao_por_fonte,ultimo_quadro_pardig_utc,saude_fontes,cache_estado_tempo_real,atualizado_em&limit=1",
    ),
    true,
  );
  assertEquals(estadoClima?.atualizado_em, "2026-12-26T00:03:00Z");
  assertEquals(estadoClima?.ultimo_quadro_pardig_utc, "2026-12-26T00:00:00Z");
  assertEquals(
    estadoClima?.cache_estado_tempo_real.ultimo_init_weathernext_utc,
    "2026-12-26T00:00:00Z",
  );
});
