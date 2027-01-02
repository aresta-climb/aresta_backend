// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import http from "node:http";
import {
  auditarSaudeInfraClimaSupabase,
  criarEstadoOrquestradorVazio,
  lerCacheCadastroCemadenSupabase,
  lerEstadoOrquestradorSupabase,
  lerPontosCalibracaoPrivadosSupabase,
  salvarCacheCadastroCemadenSupabase,
  salvarEstadoOrquestradorSupabase,
  TAMANHO_PAGINA_ESTADO_CELULAS,
  TIMEOUT_ORQUESTRADOR_SUPABASE_MS,
} from "./cliente_estado_orquestrador.ts";

Deno.test("cliente_estado_orquestrador: lê/salva estado principal descartando campos legados e zerando colunas migradas", async () => {
  let estadoArmazenado: Record<string, unknown> | null = null;
  let falharProximo = false;

  const servidor = http.createServer(async (req, res) => {
    res.setHeader("connection", "close");
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    const pedacos: Uint8Array[] = [];
    for await (const c of req) pedacos.push(c as Uint8Array);
    const texto = Buffer.concat(pedacos).toString("utf-8");
    if (falharProximo) {
      falharProximo = false;
      res.writeHead(500).end("erro simulado");
      return;
    }

    if (
      u.pathname === "/rest/v1/estado_orquestrador_clima" &&
      req.method === "GET"
    ) {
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
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${
    (servidor.address() as { port: number }).port
  }`;

  try {
    assertEquals(TIMEOUT_ORQUESTRADOR_SUPABASE_MS, 10_000);
    const inicial = await lerEstadoOrquestradorSupabase(base, "sr");
    assertEquals(inicial, criarEstadoOrquestradorVazio());

    // Descarta series_por_fonte e checksum_sha256_previsao_publicado legados
    estadoArmazenado = {
      chave: "principal",
      estado_picos: {
        br_mg_cipo: {
          checksum_sha256_previsao_publicado: "a".repeat(64),
          checksum_sha256_comunidade_publicado: "b".repeat(64),
          checksum_sha256_comunidade_conteudo: "c".repeat(64),
          comunidade_atualizado_em: "2026-12-26T10:00:00.000Z",
          atualizado_em: "2026-12-26T12:00:00.000Z",
          alertas_atualizados_em: "2026-12-26T11:00:00.000Z",
          alertas_inmet: [],
          series_por_fonte: { open_meteo_gfs: { temp_c: [22] } },
        },
        br_rj_parcial: {
          atualizado_em: null,
          alertas_atualizados_em: null,
          alertas_inmet: "invalido",
        },
        pico_nulo: null,
      },
    };
    const lidoLegado = await lerEstadoOrquestradorSupabase(base, "sr");
    assertEquals("series_por_fonte" in lidoLegado.estado_picos.br_mg_cipo, false);
    assertEquals(
      "checksum_sha256_previsao_publicado" in lidoLegado.estado_picos.br_mg_cipo,
      false,
    );
    assertEquals(
      lidoLegado.estado_picos.br_mg_cipo.checksum_sha256_comunidade_publicado,
      "b".repeat(64),
    );
    assertEquals(
      lidoLegado.estado_picos.br_mg_cipo.checksum_sha256_comunidade_conteudo,
      "c".repeat(64),
    );
    assertEquals(
      lidoLegado.estado_picos.br_mg_cipo.comunidade_atualizado_em,
      "2026-12-26T10:00:00.000Z",
    );
    assertEquals(lidoLegado.estado_picos.br_rj_parcial, {
      atualizado_em: "",
      alertas_atualizados_em: "",
      alertas_inmet: [],
    });
    assertEquals("pico_nulo" in lidoLegado.estado_picos, false);

    estadoArmazenado = { chave: "principal", estado_picos: [] };
    assertEquals(
      await lerEstadoOrquestradorSupabase(base, "sr"),
      criarEstadoOrquestradorVazio(),
    );

    const novoEstado = {
      ...criarEstadoOrquestradorVazio(),
      ultima_data_arquivada_utc: "2026-12-17",
      ultimo_quadro_pardig_utc: "2026-12-26T12:00:00.000Z",
      cache_estado_tempo_real: {
        ultimo_hash_avisos_inmet_v2: "d".repeat(64),
        ultima_data_cadastro_cemaden_v2_utc: "2026-12-26",
        ultima_data_catalogo_publico_v2_utc: "2026-12-26",
        ultimo_hash_catalogo_publico_v2: "e".repeat(64),
        ultima_data_catalogo_calibracao_v2_utc: "2026-12-26",
        ultimo_hash_catalogo_calibracao_v2: "f".repeat(64),
        ultimo_consenso_gerado_em: "2026-12-31T14:08:12Z",
        ultimo_consenso_sem_wn3_gerado_em: "2026-12-31T14:08:12Z",
      },
    };
    await salvarEstadoOrquestradorSupabase(base, "sr", novoEstado);
    assertEquals(estadoArmazenado?.ultimo_quadro_pardig_utc, null);
    assertEquals(estadoArmazenado?.cache_met_norway_por_pico, {});

    const relido = await lerEstadoOrquestradorSupabase(base, "sr");
    assertEquals(relido.ultima_data_arquivada_utc, "2026-12-17");
    assertEquals(relido.ultimo_quadro_pardig_utc, null);
    assertEquals(
      relido.cache_estado_tempo_real.ultimo_consenso_gerado_em,
      "2026-12-31T14:08:12Z",
    );
    assertEquals(
      relido.cache_estado_tempo_real.ultimo_consenso_sem_wn3_gerado_em,
      "2026-12-31T14:08:12Z",
    );

    falharProximo = true;
    await assertRejects(
      () => lerEstadoOrquestradorSupabase(base, "sr"),
      Error,
      "HTTP 500",
    );
    falharProximo = true;
    await assertRejects(
      () => salvarEstadoOrquestradorSupabase(base, "sr", novoEstado),
      Error,
      "500",
    );
  } finally {
    servidor.closeAllConnections?.();
    servidor.close();
  }
});

Deno.test("cliente_estado_orquestrador: pagina pontos_calibracao_privados ativos, normaliza metadados e falha explicitamente em erro HTTP ou formato inválido", async () => {
  const totalPontos = TAMANHO_PAGINA_ESTADO_CELULAS + 2;
  const pontosBanco = Array.from({ length: totalPontos }, (_, i) => ({
    ponto_id: `pt_${String(i).padStart(4, "0")}`,
    rotulo: `Estação ${i}`,
    tipo: i === 0
      ? "estacao_inmet"
      : i === 1
      ? "residencia_camera"
      : "estacao_cemaden",
    uf: " mg ",
    latitude: -19.5,
    longitude: -43.5,
    altitude_m: i === 1 ? null : 950.5,
    estacao_cemaden_id: i >= 2 ? 3000 + i : null,
    estacao_inmet_codigo: i === 0 ? " A537 " : "   ",
    ativo: true,
  }));

  const ranges: string[] = [];
  let modo: "ok" | "nao_array" | "erro" = "ok";

  const servidor = http.createServer((req, res) => {
    res.setHeader("connection", "close");
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    if (modo === "erro") {
      res.writeHead(500).end("erro rls");
      return;
    }
    if (u.pathname === "/rest/v1/pontos_calibracao_privados") {
      const range = req.headers["range"] as string;
      ranges.push(range);
      if (modo === "nao_array") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ invalido: true }));
        return;
      }
      const [iniStr, fimStr] = range.split("-");
      const ini = Number(iniStr);
      const fim = Number(fimStr);
      const fatia: unknown[] = pontosBanco.slice(ini, fim + 1);
      if (ini > 0) {
        fatia.push({ ponto_id: "invalido", tipo: "desconhecido" });
      }
      const status = fatia.length === TAMANHO_PAGINA_ESTADO_CELULAS ? 206 : 200;
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(fatia));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${
    (servidor.address() as { port: number }).port
  }`;

  try {
    const pontos = await lerPontosCalibracaoPrivadosSupabase(base, "sr");
    assertEquals(ranges, ["0-999", "1000-1999"]);
    assertEquals(pontos.length, totalPontos);
    assertEquals(pontos[0], {
      ponto_id: "pt_0000",
      rotulo: "Estação 0",
      tipo: "estacao_inmet",
      uf: "MG",
      latitude: -19.5,
      longitude: -43.5,
      altitude_m: 950.5,
      estacao_cemaden_id: null,
      estacao_inmet_codigo: "A537",
      ativo: true,
    });
    assertEquals(pontos[1].altitude_m, null);
    assertEquals(pontos[1].estacao_inmet_codigo, null);
    assertEquals(pontos[2].estacao_cemaden_id, 3002);

    modo = "nao_array";
    await assertRejects(
      () => lerPontosCalibracaoPrivadosSupabase(base, "sr"),
      Error,
      "esperado array JSON",
    );
    modo = "erro";
    await assertRejects(
      () => lerPontosCalibracaoPrivadosSupabase(base, "sr"),
      Error,
      "HTTP 500",
    );
  } finally {
    servidor.closeAllConnections?.();
    servidor.close();
  }
});

Deno.test("cliente_estado_orquestrador: lê/salva cache_cadastro_cemaden e executa RPC auditar_saude_infra_clima sob Fail-Fast", async () => {
  let cacheArmazenado: Record<string, unknown> | null = null;
  let falhar = false;
  let cursorRecebido = -1;
  let cursorCronRecebido: number | null | undefined = -1;

  const servidor = http.createServer(async (req, res) => {
    res.setHeader("connection", "close");
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    const pedacos: Uint8Array[] = [];
    for await (const c of req) pedacos.push(c as Uint8Array);
    const texto = Buffer.concat(pedacos).toString("utf-8");
    if (falhar) {
      res.writeHead(500).end("erro banco");
      return;
    }

    if (
      u.pathname === "/rest/v1/cache_cadastro_cemaden" &&
      req.method === "GET"
    ) {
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
                return_message:
                  "ERROR: Segredo obrigatório supabase_url ausente no Supabase Vault.",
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
  const base = `http://127.0.0.1:${
    (servidor.address() as { port: number }).port
  }`;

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
    assertEquals(
      auditoria.falhas_cron[0].jobname,
      "atualizar-dados-dinamicos-10m",
    );

    const auditoriaBootstrap = await auditarSaudeInfraClimaSupabase(
      base,
      "sr",
      42,
      null,
    );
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
    servidor.closeAllConnections?.();
    servidor.close();
  }
});
