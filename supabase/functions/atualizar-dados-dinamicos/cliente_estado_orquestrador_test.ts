// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertRejects } from "@std/assert";
import http from "node:http";
import type { SeriePrevisaoHistoricoR2 } from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import {
  auditarSaudeInfraClimaSupabase,
  criarEstadoOrquestradorVazio,
  lerCacheCadastroCemadenSupabase,
  lerEstadoCelulasClimaSupabase,
  lerEstadoOrquestradorSupabase,
  lerPontosCalibracaoPrivadosSupabase,
  limparCelulasOrfasClimaSupabase,
  salvarCacheCadastroCemadenSupabase,
  salvarEstadoOrquestradorSupabase,
  TAMANHO_PAGINA_ESTADO_CELULAS,
  TIMEOUT_ORQUESTRADOR_SUPABASE_MS,
  upsertEstadoCelulasClimaSupabase,
} from "./cliente_estado_orquestrador.ts";

function criarSerieMinima(
  fonteId: SeriePrevisaoHistoricoR2["fonte_id"],
): SeriePrevisaoHistoricoR2 {
  return {
    fonte_id: fonteId,
    nome_fonte: "NOAA GFS Seamless",
    coletado_em: "2026-12-26T12:00:00.000Z",
    rodada_modelo_utc: "2026-12-26T06:00:00Z",
    inicio_utc: "2026-12-26T12:00:00Z",
    passo_horas: 1,
    horizonte_horas: 2,
    resolucao_nativa_horas: 1,
    temp_c: [22.0, 23.0],
    chuva_mm: [0.0, 0.2],
  };
}

Deno.test("cliente_estado_orquestrador: lê/salva estado principal com projeção estrita de estado_picos (descartando series_por_fonte legado) e campos v2", async () => {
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

    // Simula linha legada contendo series_por_fonte e item inválido dentro de estado_picos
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
          series_por_fonte: { open_meteo_gfs: criarSerieMinima("open_meteo_gfs") },
        },
        br_rj_parcial: {
          checksum_sha256_previsao_publicado: 123,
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
      checksum_sha256_previsao_publicado: "",
      atualizado_em: "",
      alertas_atualizados_em: "",
      alertas_inmet: [],
    });
    assertEquals("pico_nulo" in lidoLegado.estado_picos, false);

    // Linha sem campos retorna defaults limpos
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
        ultimo_init_weathernext_utc: "2026-12-26T06:00:00Z",
        mes_cota_bigquery_utc: "2026-12",
        bytes_cobrados_bigquery_mes: 850_000_000,
        ultimo_alerta_cota_bigquery_em: "2026-12-26T10:00:00.000Z",
        ultimo_hash_avisos_inmet_v2: "d".repeat(64),
        ultima_data_cadastro_cemaden_v2_utc: "2026-12-26",
        ultima_data_catalogo_publico_v2_utc: "2026-12-26",
        ultimo_hash_catalogo_publico_v2: "e".repeat(64),
        ultima_data_catalogo_calibracao_v2_utc: "2026-12-26",
        ultimo_hash_catalogo_calibracao_v2: "f".repeat(64),
        ultimo_hash_limpeza_celulas_orfas: "0".repeat(64),
      },
    };
    await salvarEstadoOrquestradorSupabase(base, "sr", novoEstado);
    const relido = await lerEstadoOrquestradorSupabase(base, "sr");
    assertEquals(relido.ultima_data_arquivada_utc, "2026-12-17");
    assertEquals(
      relido.cache_estado_tempo_real.ultimo_hash_avisos_inmet_v2,
      "d".repeat(64),
    );
    assertEquals(
      relido.cache_estado_tempo_real.ultimo_hash_limpeza_celulas_orfas,
      "0".repeat(64),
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

Deno.test("cliente_estado_orquestrador: pagina estado_celulas_clima acima de 1.000 linhas com reidratação de altitude_modelo_m e opera RPCs de upsert e limpeza", async () => {
  const totalLinhas = TAMANHO_PAGINA_ESTADO_CELULAS + 5;
  const rangesRecebidos: string[] = [];
  let payloadUpsert: unknown = null;
  let payloadLimpeza: unknown = null;
  let modoResposta:
    | "normal"
    | "nao_array"
    | "erro_http"
    | "texto_vazio"
    | "texto_nan" = "normal";

  const linhasBanco = Array.from({ length: totalLinhas }, (_, i) => ({
    fonte_id: i < 500 ? "open_meteo_gfs" : "open_meteo_ecmwf_ifs",
    celula_id: `g0.25:${(-19 - i * 0.001).toFixed(3)},-43.5`,
    grade_graus: i < 500 ? 0.25 : 0.09,
    latitude_celula: -19 - i * 0.001,
    longitude_celula: -43.5,
    altitude_modelo_m: i === 0 ? null : 1000 + i,
    rodada_modelo_utc: "2026-12-26T06:00:00Z",
    // serie_120h deliberadamente sem altitude_modelo_m para comprovar reidratação da coluna SQL
    serie_120h: criarSerieMinima(
      i < 500 ? "open_meteo_gfs" : "open_meteo_ecmwf_ifs",
    ),
  }));

  const servidor = http.createServer(async (req, res) => {
    res.setHeader("connection", "close");
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    const pedacos: Uint8Array[] = [];
    for await (const c of req) pedacos.push(c as Uint8Array);
    const texto = Buffer.concat(pedacos).toString("utf-8");

    if (modoResposta === "erro_http") {
      res.writeHead(500).end("falha simulada");
      return;
    }

    if (
      u.pathname === "/rest/v1/estado_celulas_clima" &&
      req.method === "GET"
    ) {
      const range = req.headers["range"] as string;
      rangesRecebidos.push(range);
      if (modoResposta === "nao_array") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ erro: "nao_array" }));
        return;
      }
      const [iniStr, fimStr] = range.split("-");
      const ini = Number(iniStr);
      const fim = Number(fimStr);
      const fatia: unknown[] = linhasBanco.slice(ini, fim + 1);
      if (ini > 0) {
        // Linha malformada ignorada defensivamente
        fatia.push({ fonte_id: 123, celula_id: null });
      }
      const status = fatia.length === TAMANHO_PAGINA_ESTADO_CELULAS ? 206 : 200;
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(fatia));
      return;
    }

    if (u.pathname === "/rest/v1/rpc/upsert_estado_celulas_clima") {
      payloadUpsert = JSON.parse(texto);
      res.writeHead(200, { "content-type": "application/json" });
      if (modoResposta === "texto_vazio") res.end("");
      else if (modoResposta === "texto_nan") res.end("invalido");
      else res.end("2");
      return;
    }

    if (u.pathname === "/rest/v1/rpc/limpar_celulas_orfas_clima") {
      payloadLimpeza = JSON.parse(texto);
      res.writeHead(200, { "content-type": "application/json" });
      if (modoResposta === "texto_vazio") res.end("");
      else if (modoResposta === "texto_nan") res.end("invalido");
      else res.end("3");
      return;
    }

    res.writeHead(404).end();
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${
    (servidor.address() as { port: number }).port
  }`;

  try {
    const carregado = await lerEstadoCelulasClimaSupabase(base, "sr");
    assertEquals(rangesRecebidos, ["0-999", "1000-1999"]);
    const totalCarregado = Object.values(carregado).reduce(
      (acc, mapa) => acc + Object.keys(mapa).length,
      0,
    );
    assertEquals(totalCarregado, totalLinhas);

    const primeira = carregado.open_meteo_gfs["g0.25:-19.000,-43.5"];
    assertEquals(primeira.altitude_modelo_m, null);
    assertEquals(primeira.latitude_celula, -19);
    assertEquals(primeira.longitude_celula, -43.5);

    const segunda = carregado.open_meteo_gfs["g0.25:-19.001,-43.5"];
    assertEquals(segunda.altitude_modelo_m, 1001);

    // Upsert vazio não dispara chamada HTTP
    assertEquals(await upsertEstadoCelulasClimaSupabase(base, "sr", []), 0);
    assertEquals(payloadUpsert, null);

    const linhasUpsert = [
      {
        fonte_id: "open_meteo_gfs" as const,
        celula_id: "g0.25:-19.25,-43.5",
        grade_graus: 0.25,
        latitude_celula: -19.25,
        longitude_celula: -43.5,
        altitude_modelo_m: 1120,
        rodada_modelo_utc: "2026-12-26T06:00:00Z",
        serie_120h: criarSerieMinima("open_meteo_gfs"),
      },
      {
        fonte_id: "open_meteo_gfs" as const,
        celula_id: "g0.25:-19.5,-43.5",
        grade_graus: 0.25,
        latitude_celula: -19.5,
        longitude_celula: -43.5,
        altitude_modelo_m: null,
        rodada_modelo_utc: null,
        serie_120h: criarSerieMinima("open_meteo_gfs"),
      },
    ];
    assertEquals(
      await upsertEstadoCelulasClimaSupabase(base, "sr", linhasUpsert),
      2,
    );
    assertEquals(
      (payloadUpsert as { p_linhas: unknown[] }).p_linhas.length,
      2,
    );

    modoResposta = "texto_vazio";
    assertEquals(
      await upsertEstadoCelulasClimaSupabase(base, "sr", linhasUpsert),
      2,
    );
    assertEquals(
      await limparCelulasOrfasClimaSupabase(base, "sr", "open_meteo_gfs", [
        "g0.25:-19.25,-43.5",
      ]),
      0,
    );

    modoResposta = "texto_nan";
    assertEquals(
      await upsertEstadoCelulasClimaSupabase(base, "sr", linhasUpsert),
      2,
    );
    assertEquals(
      await limparCelulasOrfasClimaSupabase(base, "sr", "open_meteo_gfs", [
        "g0.25:-19.25,-43.5",
      ]),
      0,
    );

    modoResposta = "normal";
    assertEquals(
      await limparCelulasOrfasClimaSupabase(base, "sr", "open_meteo_gfs", [
        "g0.25:-19.25,-43.5",
      ]),
      3,
    );
    assertEquals(payloadLimpeza, {
      p_fonte_id: "open_meteo_gfs",
      p_celulas_validas: ["g0.25:-19.25,-43.5"],
    });

    // Rejeição Fail-Fast de celulasValidas vazio antes de tocar no Postgres
    await assertRejects(
      () => limparCelulasOrfasClimaSupabase(base, "sr", "open_meteo_gfs", []),
      Error,
      "não pode ser vazio",
    );

    modoResposta = "nao_array";
    await assertRejects(
      () => lerEstadoCelulasClimaSupabase(base, "sr"),
      Error,
      "esperado array JSON",
    );

    modoResposta = "erro_http";
    await assertRejects(
      () => lerEstadoCelulasClimaSupabase(base, "sr"),
      Error,
      "HTTP 500",
    );
    await assertRejects(
      () => upsertEstadoCelulasClimaSupabase(base, "sr", linhasUpsert),
      Error,
      "500",
    );
    await assertRejects(
      () =>
        limparCelulasOrfasClimaSupabase(base, "sr", "open_meteo_gfs", [
          "g0.25:-19.25,-43.5",
        ]),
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
