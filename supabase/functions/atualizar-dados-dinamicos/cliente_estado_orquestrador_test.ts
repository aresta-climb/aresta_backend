// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertRejects } from "@std/assert";
import http from "node:http";
import {
  acumularBufferHistoricoClimaSupabase,
  auditarSaudeInfraClimaSupabase,
  criarEstadoOrquestradorVazio,
  lerBufferHistoricoDiaSupabase,
  lerCacheCadastroCemadenSupabase,
  lerEstadoOrquestradorSupabase,
  listarDatasBufferHistoricoSupabase,
  removerDatasBufferHistoricoSupabase,
  salvarCacheCadastroCemadenSupabase,
  salvarEstadoOrquestradorSupabase,
  TIMEOUT_BUFFER_HISTORICO_SUPABASE_MS,
  TIMEOUT_ORQUESTRADOR_SUPABASE_MS,
} from "./cliente_estado_orquestrador.ts";

Deno.test("cliente_estado_orquestrador: lê/salva estado privado, lista datas leves, lê 1 dia por vez e aciona RPCs do buffer", async () => {
  let estadoArmazenado: Record<string, unknown> | null = null;
  const buffers = new Map<string, Record<string, unknown>>();
  const caminhos: string[] = [];
  let falharProximo = false;

  const servidor = http.createServer(async (req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    caminhos.push(`${req.method} ${u.pathname}${u.search}`);
    if (falharProximo) {
      falharProximo = false;
      res.writeHead(500).end("erro simulado");
      return;
    }
    const pedacos: Uint8Array[] = [];
    for await (const c of req) pedacos.push(c as Uint8Array);
    const texto = Buffer.concat(pedacos).toString("utf-8");

    if (u.pathname === "/rest/v1/estado_orquestrador_clima" && req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(estadoArmazenado ? [estadoArmazenado] : []));
      return;
    }
    if (u.pathname === "/rest/v1/rpc/salvar_estado_orquestrador_clima") {
      const p = JSON.parse(texto);
      estadoArmazenado = {
        chave: "principal",
        ultima_atualizacao_por_fonte: p.p_ultima_atualizacao_por_fonte,
        ultimo_quadro_pardig_utc: p.p_ultimo_quadro_pardig_utc,
        ultima_data_arquivada_utc: p.p_ultima_data_arquivada_utc,
        backoff_por_fonte: p.p_backoff_por_fonte,
        saude_fontes: p.p_saude_fontes,
        cache_met_norway_por_pico: p.p_cache_met_norway_por_pico,
        cache_estado_tempo_real: p.p_cache_estado_tempo_real,
        estado_picos: p.p_estado_picos,
      };
      res.writeHead(204).end();
      return;
    }
    if (u.pathname === "/rest/v1/rpc/acumular_buffer_historico_clima_diario") {
      const p = JSON.parse(texto);
      buffers.set(p.p_data_utc, {
        data_utc: p.p_data_utc,
        picos_coordenadas: p.p_picos_coordenadas,
        rodadas: p.p_rodadas,
        ticks_tempo_real: p.p_ticks_tempo_real,
        quadros_pardig: p.p_quadros_pardig,
        alertas_inmet: p.p_alertas_inmet,
      });
      res.writeHead(204).end();
      return;
    }
    if (u.pathname === "/rest/v1/buffer_historico_clima_diario" && req.method === "GET") {
      const select = u.searchParams.get("select");
      const filtroData = u.searchParams.get("data_utc");
      res.writeHead(200, { "content-type": "application/json" });
      if (select === "data_utc") {
        const datas = [...buffers.keys()].sort().map((d) => ({ data_utc: d }));
        res.end(JSON.stringify(datas));
        return;
      }
      if (filtroData?.startsWith("eq.")) {
        const d = filtroData.slice(3);
        const item = buffers.get(d);
        res.end(JSON.stringify(item ? [item] : []));
        return;
      }
    }
    if (u.pathname === "/rest/v1/rpc/remover_buffer_historico_clima_diario") {
      const p = JSON.parse(texto);
      for (const d of p.p_datas_utc as string[]) buffers.delete(d);
      res.writeHead(204).end();
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

  try {
    const inicial = await lerEstadoOrquestradorSupabase(base, "sr");
    assertEquals(inicial, criarEstadoOrquestradorVazio());

    estadoArmazenado = { chave: "principal" };
    const parcial = await lerEstadoOrquestradorSupabase(base, "sr");
    assertEquals(parcial, criarEstadoOrquestradorVazio());

    const novoEstado = {
      ...criarEstadoOrquestradorVazio(),
      ultima_data_arquivada_utc: "2026-12-17",
      ultimo_quadro_pardig_utc: "2026-12-18T12:00:00.000Z",
      cache_estado_tempo_real: {
        ultimo_init_weathernext_utc: "2026-12-18T11:00:00Z",
        mes_cota_bigquery_utc: "2026-12",
        bytes_cobrados_bigquery_mes: 850_000_000,
        ultimo_alerta_cota_bigquery_em: "2026-12-18T10:00:00.000Z",
        datas_buffer_incompletas_ate_teto: ["2026-12-18"],
      },
    };
    await salvarEstadoOrquestradorSupabase(base, "sr", novoEstado);
    const relido = await lerEstadoOrquestradorSupabase(base, "sr");
    assertEquals(relido.ultima_data_arquivada_utc, "2026-12-17");
    assertEquals(relido.ultimo_quadro_pardig_utc, "2026-12-18T12:00:00.000Z");
    assertEquals(relido.cache_estado_tempo_real.ultimo_init_weathernext_utc, "2026-12-18T11:00:00Z");
    assertEquals(relido.cache_estado_tempo_real.mes_cota_bigquery_utc, "2026-12");
    assertEquals(relido.cache_estado_tempo_real.bytes_cobrados_bigquery_mes, 850_000_000);
    assertEquals(
      relido.cache_estado_tempo_real.ultimo_alerta_cota_bigquery_em,
      "2026-12-18T10:00:00.000Z",
    );
    assertEquals(relido.cache_estado_tempo_real.datas_buffer_incompletas_ate_teto, ["2026-12-18"]);

    await acumularBufferHistoricoClimaSupabase(base, "sr", {
      data_utc: "2026-12-18",
      picos_coordenadas: [
        { pico_id: "p1", latitude: -19.3, longitude: -43.6, altitude_m: 1100 },
      ],
      rodadas: [],
      ticks_tempo_real: [],
      quadros_pardig: [],
      alertas_inmet: [],
    });
    assertEquals(await listarDatasBufferHistoricoSupabase(base, "sr"), ["2026-12-18"]);
    const dia = await lerBufferHistoricoDiaSupabase(base, "sr", "2026-12-18");
    assertEquals(dia?.picos_coordenadas.length, 1);
    assertEquals(await lerBufferHistoricoDiaSupabase(base, "sr", "2026-12-10"), null);

    await removerDatasBufferHistoricoSupabase(base, "sr", []);
    await removerDatasBufferHistoricoSupabase(base, "sr", ["2026-12-18"]);
    assertEquals(await listarDatasBufferHistoricoSupabase(base, "sr"), []);

    // Falhas HTTP explícitas em todas as operações (Fail-Fast)
    falharProximo = true;
    await assertRejects(() => lerEstadoOrquestradorSupabase(base, "sr"), Error, "HTTP 500");
    falharProximo = true;
    await assertRejects(() => salvarEstadoOrquestradorSupabase(base, "sr", novoEstado), Error, "500");
    falharProximo = true;
    await assertRejects(
      () =>
        acumularBufferHistoricoClimaSupabase(base, "sr", {
          data_utc: "2026-12-18",
          picos_coordenadas: [],
          rodadas: [],
          ticks_tempo_real: [],
          quadros_pardig: [],
          alertas_inmet: [],
        }),
      Error,
      "500",
    );
    falharProximo = true;
    await assertRejects(() => listarDatasBufferHistoricoSupabase(base, "sr"), Error, "HTTP 500");
    falharProximo = true;
    await assertRejects(() => lerBufferHistoricoDiaSupabase(base, "sr", "2026-12-18"), Error, "HTTP 500");
    falharProximo = true;
    await assertRejects(() => removerDatasBufferHistoricoSupabase(base, "sr", ["2026-12-18"]), Error, "500");
  } finally {
    servidor.close();
  }
});

Deno.test("cliente_estado_orquestrador: lê/salva cache_cadastro_cemaden e executa RPC auditar_saude_infra_clima sob Fail-Fast", async () => {
  let cacheArmazenado: Record<string, unknown> | null = null;
  let falhar = false;
  let cursorRecebido = -1;
  let cursorCronRecebido: number | null | undefined = -1;

  const servidor = http.createServer(async (req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    if (falhar) {
      res.writeHead(500).end("erro banco");
      return;
    }
    const pedacos: Uint8Array[] = [];
    for await (const c of req) pedacos.push(c as Uint8Array);
    const texto = Buffer.concat(pedacos).toString("utf-8");

    if (u.pathname === "/rest/v1/cache_cadastro_cemaden" && req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(cacheArmazenado ? [cacheArmazenado] : []));
      return;
    }
    if (u.pathname === "/rest/v1/rpc/salvar_cache_cadastro_cemaden") {
      const p = JSON.parse(texto);
      cacheArmazenado = {
        chave: "principal",
        atualizado_em: p.p_atualizado_em,
        hash_picos: p.p_hash_picos,
        ufs_alvo: p.p_ufs_alvo,
        estacoes: p.p_estacoes,
      };
      res.writeHead(204).end();
      return;
    }
    if (u.pathname === "/rest/v1/rpc/auditar_saude_infra_clima") {
      const p = JSON.parse(texto);
      cursorRecebido = p.p_ultimo_id_auditado;
      cursorCronRecebido = p.p_ultimo_runid_cron;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          tamanho_banco_bytes: 123_456_789,
          maior_id_http_response: 42,
          falhas_http: [
            {
              id: 42,
              status_code: 401,
              timed_out: false,
              error_msg: "",
              content: '{"erro":"Não autorizado."}',
              created: "2026-12-25T03:53:00.000Z",
            },
          ],
          maior_runid_cron: 3143,
          falhas_cron: cursorCronRecebido === null
            ? []
            : [
              {
                runid: 3143,
                jobid: 8,
                jobname: "atualizar-dados-dinamicos-10m",
                status: "failed",
                return_message: "ERROR: Segredo obrigatório supabase_url ausente no Supabase Vault.",
                start_time: "2026-12-25T03:53:00.000Z",
              },
            ],
        }),
      );
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

  try {
    assertEquals(await lerCacheCadastroCemadenSupabase(base, "sr"), null);

    await salvarCacheCadastroCemadenSupabase(base, "sr", {
      atualizado_em: "2026-12-21T00:00:00.000Z",
      hash_picos: "abc123",
      ufs_alvo: ["MG", "PA"],
      estacoes: [[3064, -19.85, -43.97, "MG", "Pampulha"]],
    });

    const relido = await lerCacheCadastroCemadenSupabase(base, "sr");
    assertEquals(relido, {
      atualizado_em: "2026-12-21T00:00:00.000Z",
      hash_picos: "abc123",
      ufs_alvo: ["MG", "PA"],
      estacoes: [[3064, -19.85, -43.97, "MG", "Pampulha"]],
    });

    const auditoria = await auditarSaudeInfraClimaSupabase(base, "sr", 40, 3100);
    assertEquals(cursorRecebido, 40);
    assertEquals(cursorCronRecebido, 3100);
    assertEquals(auditoria.tamanho_banco_bytes, 123_456_789);
    assertEquals(auditoria.maior_id_http_response, 42);
    assertEquals(auditoria.falhas_http.length, 1);
    assertEquals(auditoria.falhas_http[0].status_code, 401);
    assertEquals(auditoria.maior_runid_cron, 3143);
    assertEquals(auditoria.falhas_cron.length, 1);
    assertEquals(auditoria.falhas_cron[0].jobname, "atualizar-dados-dinamicos-10m");

    const auditoriaBootstrap = await auditarSaudeInfraClimaSupabase(base, "sr", 42, null);
    assertEquals(cursorCronRecebido, null);
    assertEquals(auditoriaBootstrap.maior_runid_cron, 3143);
    assertEquals(auditoriaBootstrap.falhas_cron, []);

    falhar = true;
    await assertRejects(
      () => lerCacheCadastroCemadenSupabase(base, "sr"),
      Error,
      "HTTP 500",
    );
    await assertRejects(
      () =>
        salvarCacheCadastroCemadenSupabase(base, "sr", {
          atualizado_em: "2026-12-21T00:00:00.000Z",
          hash_picos: "abc123",
          ufs_alvo: [],
          estacoes: [],
        }),
      Error,
      "500",
    );
    await assertRejects(
      () => auditarSaudeInfraClimaSupabase(base, "sr", 0),
      Error,
      "500",
    );
  } finally {
    servidor.close();
  }
});

Deno.test("cliente_estado_orquestrador: aplica timeout dedicado de 30 s nas rotas pesadas do buffer diário e respeita timeout explícito", async () => {
  assertEquals(TIMEOUT_ORQUESTRADOR_SUPABASE_MS, 10_000);
  assertEquals(TIMEOUT_BUFFER_HISTORICO_SUPABASE_MS, 30_000);
  assert(TIMEOUT_BUFFER_HISTORICO_SUPABASE_MS > TIMEOUT_ORQUESTRADOR_SUPABASE_MS);

  const servidorLento = http.createServer((_req, res) => {
    setTimeout(() => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("[]");
    }, 120);
  });
  await new Promise<void>((r) => servidorLento.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(servidorLento.address() as { port: number }).port}`;

  try {
    await assertRejects(() =>
      acumularBufferHistoricoClimaSupabase(
        base,
        "sr",
        {
          data_utc: "2026-12-23",
          picos_coordenadas: [],
          rodadas: [],
          ticks_tempo_real: [],
          quadros_pardig: [],
          alertas_inmet: [],
        },
        30,
      )
    );
    await assertRejects(() =>
      lerBufferHistoricoDiaSupabase(base, "sr", "2026-12-23", 30)
    );
    // Com timeout padrão de 30 s (muito acima dos 120 ms), conclui normalmente
    assertEquals(await lerBufferHistoricoDiaSupabase(base, "sr", "2026-12-23"), null);
  } finally {
    await new Promise<void>((r) => servidorLento.close(() => r()));
  }
});

Deno.test("cliente_estado_orquestrador: migração mais recente do buffer diário amplia statement_timeout do Postgres e evita re-varredura JSONB em novas rodadas", async () => {
  const dirMigracoes = new URL("../../migrations", import.meta.url).pathname
    .replace(/^\/([A-Za-z]:)/, "$1");
  const arquivosSql: string[] = [];
  for await (const entrada of Deno.readDir(dirMigracoes)) {
    if (entrada.isFile && entrada.name.endsWith(".sql")) {
      arquivosSql.push(entrada.name);
    }
  }
  arquivosSql.sort();

  let ultimaDefinicaoRpc = "";
  for (const nome of arquivosSql) {
    const conteudo = await Deno.readTextFile(`${dirMigracoes}/${nome}`);
    if (conteudo.includes("CREATE OR REPLACE FUNCTION public.acumular_buffer_historico_clima_diario")) {
      ultimaDefinicaoRpc = conteudo;
    }
  }

  assert(
    ultimaDefinicaoRpc.length > 0,
    "Deve existir migração SQL definindo acumular_buffer_historico_clima_diario.",
  );
  assert(
    /SET\s+statement_timeout\s*=\s*'28s'/i.test(ultimaDefinicaoRpc),
    "A RPC acumular_buffer_historico_clima_diario deve ampliar statement_timeout para evitar SQLSTATE 57014.",
  );
  assert(
    ultimaDefinicaoRpc.includes("chaves_rodadas"),
    "A tabela/RPC deve manter índice leve chaves_rodadas para append direto sem re-varredura JSONB.",
  );
  assert(
    ultimaDefinicaoRpc.includes("GRANT EXECUTE ON FUNCTION public.acumular_buffer_historico_clima_diario") &&
      ultimaDefinicaoRpc.includes("TO service_role"),
    "A permissão exclusiva de service_role deve permanecer explícita na migração.",
  );
});
