// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import type {
  CatalogoPontosDiaR2,
  IndiceTarArquivoFrio,
  MicroArquivoPrevisaoR2,
} from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import {
  codificarEstadoConsensoClima,
  codificarIndiceDinamico,
  codificarShardConsensoClima,
  StatusSaudeFonteDinamica_Enum,
} from "../../../aresta_api/proto/generated/ts/dinamico.ts";
import { codificarIndice } from "../../../aresta_api/proto/generated/ts/indice.ts";
import { empacotarTarUstar } from "../../../scripts/datalake/empacotador_tar_ustar.ts";
import {
  FONTES_CLIMA_REGISTRADAS,
  FONTES_MIGRADAS_PIPELINES,
} from "../../../supabase/functions/atualizar-dados-dinamicos/registro_fontes_clima.ts";
import { RelatorSentryFake } from "../../../supabase/functions/compartilhado/relator_sentry_fake.ts";
import {
  FONTES_CLIMA_PAINEL,
  limparMarcadoresSentryDetalhe,
  listarEpochsClima,
  listarTodasChavesR2,
  obterConteudoEpochClima,
  obterSaudeClimaPainel,
} from "../src/cliente_clima_epochs.ts";
import { ClienteGoogleDriveFake } from "./cliente_google_drive_fake.ts";
import {
  ClienteSupabasePainelFake,
  ErroDominioPainel,
} from "./cliente_supabase_painel_fake.ts";
import { anexarLinhaNdjsonR2 } from "../src/repositorio_logs_r2.ts";
import { BucketR2PainelFake } from "./repositorio_logs_r2_fake.ts";

async function comprimirJsonGzip(valor: unknown): Promise<Uint8Array> {
  const stream = new Blob([JSON.stringify(valor)])
    .stream()
    .pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function descomprimirJsonGzip<T>(bytes: ArrayBuffer): Promise<T> {
  const stream = new Blob([bytes])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"));
  return JSON.parse(await new Response(stream).text()) as T;
}

Deno.test("cliente_clima_epochs: paridade 1:1 das 13 fontes (4 Edge Function + 9 aresta_pipelines) e limpeza de carimbos Sentry", () => {
  const idsRegistrados = [
    ...FONTES_CLIMA_REGISTRADAS.map((f) => f.fonteId),
    ...FONTES_MIGRADAS_PIPELINES,
  ].sort();
  const idsPainel = FONTES_CLIMA_PAINEL.map((f) => f.fonte_id).sort();
  assertEquals(idsPainel.length, 13);
  assertEquals(idsPainel, idsRegistrados);
  assertEquals(
    FONTES_CLIMA_PAINEL.find((f) => f.fonte_id === "open_meteo_ecmwf_ifs")?.nome_exibicao,
    "ECMWF IFS 9 km",
  );

  assertEquals(
    limparMarcadoresSentryDetalhe(
      "HTTP 503 no gov.br [falhas_consecutivas=2] [alerta_sentry_em=2026-12-26T00:00:00Z]",
    ),
    "HTTP 503 no gov.br",
  );
  assertEquals(
    limparMarcadoresSentryDetalhe("[alerta_sentry_em=2026-12-26T00:00:00Z]"),
    null,
  );
  assertEquals(limparMarcadoresSentryDetalhe(null), null);
});

Deno.test("cliente_clima_epochs: obterSaudeClimaPainel agrega logs_saude_clima + estado_orquestrador_clima e rodadas GCS Zarr v3 do WeatherNext 3", async () => {
  const r2 = new BucketR2PainelFake();
  const supabase = new ClienteSupabasePainelFake();
  supabase.estadoOrquestradorClima = {
    ultima_atualizacao_por_fonte: {
      cemaden: "2026-12-26T01:00:00Z",
      pardig: "2026-12-26T01:23:00Z",
      weathernext_3: "2026-12-26T01:23:00Z",
    },
    ultimo_quadro_pardig_utc: "2026-12-26T00:45:00Z",
    saude_fontes: {
      cemaden: {
        status: "parcial",
        verificado_em: "2026-12-26T01:00:00Z",
        detalhe: "UF MG timeout [falhas_consecutivas=2]",
      },
      pardig: {
        status: "ok",
        verificado_em: "2026-12-26T01:23:00Z",
        detalhe: "nenhum quadro novo",
      },
      weathernext_3: {
        status: "ok",
        verificado_em: "2026-12-26T01:23:00Z",
        detalhe: "",
      },
    },
    atualizado_em: "2026-12-26T01:23:00Z",
  };

  await anexarLinhaNdjsonR2(r2, "saude_clima", {
    ts: "2026-12-26T00:03:00Z",
    duracao_ms: 3200,
    cpu_ms: 410,
    fontes: {
      cemaden: { status: "ok", coletou: true, rodada_utc: "2026-12-26T00:00:00Z" },
      weathernext_3: { status: "ok", coletou: false },
    },
    ufs_falhas_cemaden: [],
  });
  await anexarLinhaNdjsonR2(r2, "saude_clima", {
    ts: "2026-12-26T01:03:00Z",
    duracao_ms: 4100,
    cpu_ms: 500,
    fontes: {
      cemaden: {
        status: "parcial",
        coletou: true,
        rodada_utc: "2026-12-26T01:00:00Z",
        detalhe: "UF MG timeout",
      },
    },
    ufs_falhas_cemaden: ["MG"],
  });
  // Tick subsequente propagado (coletou: false, ufs_falhas_cemaden: []) não pode apagar ["MG"] enquanto cemaden continua parcial
  await anexarLinhaNdjsonR2(r2, "saude_clima", {
    ts: "2026-12-26T01:13:00Z",
    duracao_ms: 1500,
    cpu_ms: 120,
    fontes: {
      cemaden: {
        status: "parcial",
        coletou: false,
        rodada_utc: "2026-12-26T01:00:00Z",
        detalhe: "UF MG timeout",
      },
    },
    ufs_falhas_cemaden: [],
  });

  const res = await obterSaudeClimaPainel({
    bucketHistorico: r2,
    clienteSupabase: supabase,
    inicio: "2026-12-26",
    fim: "2026-12-26",
    datasUtc: ["2026-12-26"],
    agora: new Date("2026-12-26T01:25:00Z"),
  });

  assertEquals(res.fontes.length, 13);
  assertEquals("cota_mensal_bigquery_bytes" in res, false);
  assertEquals("limite_mensal_bigquery_bytes" in res, false);
  assertEquals(res.ufs_falhas_cemaden, ["MG"]);
  assertEquals(res.ultima_execucao_orquestrador, "2026-12-26T01:23:00Z");

  const cemaden = res.fontes.find((f) => f.fonte_id === "cemaden")!;
  assertEquals(cemaden.status_atual, "parcial");
  assertEquals(cemaden.uptime_pct, 33.33);
  assertEquals(cemaden.total_ticks, 3);
  assertEquals(cemaden.ticks_coleta, 2);
  assertEquals(cemaden.detalhe_atual, "UF MG timeout");
  const wn = res.fontes.find((f) => f.fonte_id === "weathernext_3")!;
  assertEquals(wn.ultima_rodada_utc, "2026-12-26T01:23:00Z");
  assertEquals("bytes_mes" in wn, false);
  const pardig = res.fontes.find((f) => f.fonte_id === "pardig")!;
  assertEquals(pardig.ultima_rodada_utc, "2026-12-26T00:45:00Z");

  // Status ok do CEMADEN limpa ufs_falhas_cemaden obsoletas de ticks antigos
  supabase.estadoOrquestradorClima.saude_fontes.cemaden.status = "ok";
  const resRecuperado = await obterSaudeClimaPainel({
    bucketHistorico: r2,
    clienteSupabase: supabase,
    inicio: "2026-12-26",
    fim: "2026-12-26",
    datasUtc: ["2026-12-26"],
    agora: new Date("2026-12-26T01:05:00Z"),
  });
  assertEquals(resRecuperado.ufs_falhas_cemaden, []);

  // WeatherNext 3 migrado para aresta_pipelines (GCS Zarr v3):
  // consolida ponteiro deslizante (36 h) + Parquets publicados em v2/previsoes/weathernext_3/ no período;
  // fresco (<= 12 h) reporta ok + uptime 100%; atrasado (> 12 h) reporta falha + 0% (ou null se sem rodadas).
  const tsWnDiaAnterior = Math.floor(Date.parse("2026-12-31T18:00:00Z") / 1000);
  const tsWnManha = Math.floor(Date.parse("2027-01-01T06:00:00Z") / 1000);
  const tsWnFresco = Math.floor(Date.parse("2027-01-01T12:00:00Z") / 1000);
  await r2.put(
    "v2/meta/estado_coleta_estendida.json",
    JSON.stringify({
      ultimo_ts_weathernext3: tsWnFresco,
      rodadas_coletadas_weathernext3: [
        tsWnDiaAnterior,
        tsWnManha,
        tsWnFresco,
        tsWnFresco, // duplicata deve ser deduplicada
      ],
      atualizado_em: "2027-01-01T14:07:00Z",
    }),
  );
  // Parquet de dia anterior fora da janela de 36 h + duplicata do mesmo ts + arquivo sem carimbo (ignorado)
  await r2.put(
    "v2/previsoes/weathernext_3/ano=2026/mes=12/dia=29/weathernext_3_20261229T180000Z.parquet",
    "pq",
  );
  await r2.put(
    "v2/previsoes/weathernext_3/ano=2027/mes=01/dia=01/weathernext_3_20270101T120000Z.parquet",
    "pq",
  );
  await r2.put(
    "v2/previsoes/weathernext_3/ano=2027/mes=01/dia=01/README.txt",
    "ignorar",
  );
  const resWnZarrOk = await obterSaudeClimaPainel({
    bucketHistorico: r2,
    clienteSupabase: supabase,
    inicio: "2026-12-29",
    fim: "2027-01-01",
    datasUtc: ["2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01"],
    agora: new Date("2027-01-01T14:15:00Z"),
  });
  const wnZarrOk = resWnZarrOk.fontes.find((f) => f.fonte_id === "weathernext_3")!;
  assertEquals(wnZarrOk.status_atual, "ok");
  assertEquals(wnZarrOk.uptime_pct, 100);
  // 4 rodadas únicas no período: 2026-12-29T18Z (Parquet R2) + 2026-12-31T18Z + 2027-01-01T06Z + 2027-01-01T12Z (deduplicada)
  assertEquals(wnZarrOk.total_ticks, 4);
  assertEquals(wnZarrOk.ticks_coleta, 4);
  assertEquals(wnZarrOk.ultima_rodada_utc, "2027-01-01T12:00:00.000Z");
  assertEquals(wnZarrOk.nome_exibicao.includes("GCS Zarr v3"), true);

  // Período com rodadas presentes porém atrasado (> 12 h) -> falha com uptime 0%
  const resWnZarrAtrasadoComRodadas = await obterSaudeClimaPainel({
    bucketHistorico: r2,
    clienteSupabase: supabase,
    inicio: "2027-01-01",
    fim: "2027-01-02",
    datasUtc: ["2027-01-01", "2027-01-02"],
    agora: new Date("2027-01-02T03:00:00Z"),
  });
  const wnZarrAtrasadoComRodadas = resWnZarrAtrasadoComRodadas.fontes.find(
    (f) => f.fonte_id === "weathernext_3",
  )!;
  assertEquals(wnZarrAtrasadoComRodadas.status_atual, "falha");
  assertEquals(wnZarrAtrasadoComRodadas.uptime_pct, 0);
  assertEquals(wnZarrAtrasadoComRodadas.total_ticks, 2);
  assertEquals(wnZarrAtrasadoComRodadas.ticks_coleta, 2);

  // Período sem nenhuma rodada WeatherNext 3 -> falha com uptime null e 0/0 (sem fabricar números)
  const resWnZarrAtrasado = await obterSaudeClimaPainel({
    bucketHistorico: r2,
    clienteSupabase: supabase,
    inicio: "2027-01-02",
    fim: "2027-01-02",
    datasUtc: ["2027-01-02"],
    agora: new Date("2027-01-02T03:00:00Z"),
  });
  const wnZarrAtrasado = resWnZarrAtrasado.fontes.find((f) => f.fonte_id === "weathernext_3")!;
  assertEquals(wnZarrAtrasado.status_atual, "falha");
  assertEquals(wnZarrAtrasado.uptime_pct, null);
  assertEquals(wnZarrAtrasado.total_ticks, 0);
  assertEquals(wnZarrAtrasado.ticks_coleta, 0);

  // Período legado com logs_saude_clima de weathernext_3 + estado_coleta_estendida preserva contagem dos logs
  const resWnLegadoComEstendido = await obterSaudeClimaPainel({
    bucketHistorico: r2,
    clienteSupabase: supabase,
    inicio: "2026-12-26",
    fim: "2026-12-26",
    datasUtc: ["2026-12-26"],
    agora: new Date("2027-01-01T14:15:00Z"),
  });
  const wnLegado = resWnLegadoComEstendido.fontes.find((f) => f.fonte_id === "weathernext_3")!;
  assertEquals(wnLegado.uptime_pct, 100);
  assertEquals(wnLegado.total_ticks, 1);
  assertEquals(wnLegado.ticks_coleta, 0);
});

Deno.test("cliente_clima_epochs: obterSaudeClimaPainel consolida 9 fontes migradas via estado_consenso.binarypb, estado_coleta_estendida.json e cache_met_norway.json com precedência sobre chaves antigas", async () => {
  const r2 = new BucketR2PainelFake();
  const dinamico = new BucketR2PainelFake();
  const supabase = new ClienteSupabasePainelFake();

  // Chaves antigas em estado_orquestrador_clima NÃO devem sobrescrever metadados vivos do aresta_pipelines
  supabase.estadoOrquestradorClima = {
    ultima_atualizacao_por_fonte: {
      cemaden: "2027-01-01T14:00:00Z",
      open_meteo_ecmwf_ifs: "2026-12-01T00:00:00Z",
      open_meteo_gem: "2026-12-01T00:00:00Z",
      met_norway: "2026-12-01T00:00:00Z",
      pardig: "2026-12-01T00:00:00Z",
    },
    ultimo_quadro_pardig_utc: "2026-12-01T00:00:00Z",
    saude_fontes: {
      cemaden: { status: "ok", verificado_em: "2027-01-01T14:00:00Z", detalhe: "27 UFs" },
      open_meteo_ecmwf_ifs: { status: "falha", verificado_em: "2026-12-01T00:00:00Z", detalhe: "antigo" },
      open_meteo_gem: { status: "falha", verificado_em: "2026-12-01T00:00:00Z", detalhe: "antigo" },
      met_norway: { status: "falha", verificado_em: "2026-12-01T00:00:00Z", detalhe: "antigo" },
      pardig: { status: "falha", verificado_em: "2026-12-01T00:00:00Z", detalhe: "antigo" },
    },
    atualizado_em: "2027-01-01T14:03:00Z",
  };

  // Manifesto vivo do consenso ONNX (6 pilares mapeáveis + pilares extras ignorados)
  await dinamico.put(
    "v2/meta/estado_consenso.binarypb",
    codificarEstadoConsensoClima({
      gerado_em: "2027-01-01T14:00:00Z",
      data_inicial_local: "2027-01-01",
      inclui_weathernext_3: true,
      degradado: false,
      total_pilares_ativos: 12,
      fontes_ausentes: [],
      saude_fontes: [
        {
          fonte_id: "ecmwf_ifs",
          status: StatusSaudeFonteDinamica_Enum.OK,
          verificado_em: "2027-01-01T14:00:00Z",
          ultima_coleta_valida_em: "2027-01-01T12:00:00Z",
          detalhe: "rodada 06Z",
        },
        {
          fonte_id: "ecmwf_aifs025_single",
          status: StatusSaudeFonteDinamica_Enum.PARCIAL,
          verificado_em: "2027-01-01T14:00:00Z",
          ultima_coleta_valida_em: "2027-01-01T06:00:00Z",
          detalhe: "parcial",
        },
        {
          fonte_id: "ncep_gfs013",
          status: StatusSaudeFonteDinamica_Enum.DEGRADADA,
          verificado_em: "2027-01-01T14:00:00Z",
          ultima_coleta_valida_em: "",
          detalhe: "timeout S3",
        },
        {
          fonte_id: "dwd_icon_unificado",
          status: StatusSaudeFonteDinamica_Enum.INDISPONIVEL,
          verificado_em: "2027-01-01T14:00:00Z",
          ultima_coleta_valida_em: "",
          detalhe: "",
        },
        {
          fonte_id: "weathernext_3",
          status: StatusSaudeFonteDinamica_Enum.OK,
          verificado_em: "2027-01-01T14:00:00Z",
          ultima_coleta_valida_em: "2027-01-01T12:00:00Z",
          detalhe: "GCS Zarr v3",
        },
      ],
      shards: [],
      resumos_picos: [],
    }),
  );

  // Metadados estendidos no CLIMA_HISTORICO_BUCKET: PARDIG, GEM e fallback ukmo via ponteiros_om_s3
  const tsPardig = Math.floor(Date.parse("2027-01-01T13:45:00Z") / 1000);
  const tsGem = Math.floor(Date.parse("2027-01-01T06:00:00Z") / 1000);
  const tsUkmoAtrasado = Math.floor(Date.parse("2026-12-30T00:00:00Z") / 1000);
  await r2.put(
    "v2/meta/estado_coleta_estendida.json",
    JSON.stringify({
      ultimo_ts_pardig_nrt: tsPardig,
      quadros_coletados_pardig: [tsPardig - 900, tsPardig],
      ponteiros_om_s3: {
        cmc_gem_gdps_15km: tsGem,
        ukmo_global_deterministic_10km: tsUkmoAtrasado,
      },
      atualizado_em: "2027-01-01T14:00:00Z",
    }),
  );

  // Cache MET Norway vivo
  await r2.put(
    "v2/meta/cache_met_norway.json",
    JSON.stringify({
      "g0.09:-19.350,-43.560": {
        ultima_rodada_modelo_utc: "2027-01-01T11:30:00Z",
        expires_em: "2027-01-01T15:00:00Z",
      },
      "g0.09:-22.950,-43.200": {
        ultima_rodada_modelo_utc: "2027-01-01T12:30:00Z",
      },
    }),
  );

  // Log anterior de open_meteo_gfs para validar fallback a ultimaRodadaLog quando pilar está sem coleta válida (nunca fabrica verificado_em!)
  await anexarLinhaNdjsonR2(r2, "saude_clima", {
    ts: "2027-01-01T09:03:00Z",
    duracao_ms: 1200,
    fontes: {
      open_meteo_gfs: {
        status: "ok",
        coletou: true,
        rodada_utc: "2027-01-01T06:00:00Z",
      },
    },
  });

  const res = await obterSaudeClimaPainel({
    bucketHistorico: r2,
    bucketDinamico: dinamico,
    clienteSupabase: supabase,
    inicio: "2027-01-01",
    fim: "2027-01-01",
    datasUtc: ["2027-01-01"],
    agora: new Date("2027-01-01T14:15:00Z"),
  });

  const porId = new Map(res.fontes.map((f) => [f.fonte_id, f]));
  assertEquals(porId.get("cemaden")?.status_atual, "ok");
  assertEquals(porId.get("open_meteo_ecmwf_ifs")?.status_atual, "ok");
  assertEquals(porId.get("open_meteo_ecmwf_ifs")?.ultima_rodada_utc, "2027-01-01T12:00:00Z");
  assertEquals(porId.get("open_meteo_ecmwf_aifs")?.status_atual, "parcial");
  assertEquals(porId.get("open_meteo_gfs")?.status_atual, "falha");
  // Fallback honesto para ultimaRodadaLog em vez de fabricar verificado_em
  assertEquals(porId.get("open_meteo_gfs")?.ultima_rodada_utc, "2027-01-01T06:00:00Z");
  assertEquals(porId.get("open_meteo_icon")?.status_atual, "indisponivel");
  // Sem coleta válida nem log anterior -> null (jamais verificado_em!)
  assertEquals(porId.get("open_meteo_icon")?.ultima_rodada_utc, null);
  assertEquals(porId.get("open_meteo_ukmo")?.status_atual, "falha"); // fallback ponteiros_om_s3 > 24h
  assertEquals(porId.get("open_meteo_gem")?.status_atual, "ok");
  assertEquals(porId.get("open_meteo_gem")?.ultima_rodada_utc, "2027-01-01T06:00:00.000Z");
  assertEquals(porId.get("pardig")?.status_atual, "ok");
  assertEquals(porId.get("pardig")?.total_ticks, 2);
  assertEquals(porId.get("pardig")?.ticks_coleta, 2);
  assertEquals(porId.get("pardig")?.ultima_rodada_utc, "2027-01-01T13:45:00.000Z");
  assertEquals(porId.get("met_norway")?.status_atual, "ok");
  assertEquals(porId.get("met_norway")?.ultima_rodada_utc, "2027-01-01T12:30:00.000Z");
  assertEquals(porId.get("weathernext_3")?.status_atual, "ok");

  // Testa atraso > 12h no PARDIG e MET Norway (status_atual = "falha")
  const resAtrasado = await obterSaudeClimaPainel({
    bucketHistorico: r2,
    bucketDinamico: dinamico,
    clienteSupabase: supabase,
    inicio: "2027-01-02",
    fim: "2027-01-02",
    datasUtc: ["2027-01-02"],
    agora: new Date("2027-01-02T14:00:00Z"),
  });
  const porIdAtr = new Map(resAtrasado.fontes.map((f) => [f.fonte_id, f]));
  assertEquals(porIdAtr.get("pardig")?.status_atual, "falha");
  assertEquals(porIdAtr.get("met_norway")?.status_atual, "falha");
  assertEquals(porIdAtr.get("open_meteo_gem")?.status_atual, "falha");
});

Deno.test("cliente_clima_epochs: listarTodasChavesR2 pagina fixture fixa de 1.250 objetos sem truncar em 1.000", async () => {
  const r2 = new BucketR2PainelFake();
  for (let i = 0; i < 1250; i++) {
    const nome = `v2/calibracao/previsoes/ano=2026/mes=12/dia=25/obj_${String(i).padStart(4, "0")}.json.gz`;
    await r2.put(nome, "x");
  }
  const todas = await listarTodasChavesR2(r2, "v2/");
  assertEquals(todas.length, 1250);
});

Deno.test("cliente_clima_epochs: listarEpochsClima le v2/catalogo, v2/calibracao/catalogo, v4/indice.binarypb, hot (sem v2/meta), cold pre-filtrado e atual", async () => {
  const r2 = new BucketR2PainelFake();
  const serving = new BucketR2PainelFake();

  // v4/indice.binarypb para enriquecer rotulo quando ausente no catálogo
  await serving.put(
    "v4/indice.binarypb",
    codificarIndice({
      versao_catalogo: "2026-12-26",
      croquis: [
        {
          id: "br_mg_cipo",
          croqui_uid: "uid-cipo",
          nome: "Serra do Cipó",
          cidade: "Santana do Riacho",
          estado: "MG",
          caminho_relativo: "v4/picos/br_mg_cipo/compilado.binarypb",
          checksum_sha256_croqui: "aaa",
          checksum_sha256_thumbnail: "bbb",
        },
      ],
    }),
  );

  const catPublico: CatalogoPontosDiaR2 = {
    versao_schema: 2,
    data_utc: "2026-12-25",
    gerado_em: "2026-12-25T00:05:00Z",
    escopo: "publico",
    pontos: [
      {
        id: "br_mg_cipo",
        tipo: "pico_publico",
        latitude: -19.3,
        longitude: -43.6,
        altitude_m: 1100,
        celulas_por_fonte: { open_meteo_ecmwf_ifs: "c_193_436" },
      },
    ],
  };
  const catCalib: CatalogoPontosDiaR2 = {
    versao_schema: 2,
    data_utc: "2026-12-25",
    gerado_em: "2026-12-25T00:05:00Z",
    escopo: "calibracao",
    pontos: [
      {
        id: "est_cemaden_1",
        tipo: "estacao_cemaden",
        rotulo: "Estação Cipó",
        uf: "MG",
        latitude: -19.31,
        longitude: -43.61,
        altitude_m: 1050,
        estacao_cemaden_id: 1001,
        celulas_por_fonte: { open_meteo_ecmwf_ifs: "c_193_436" },
        escopo_por_fonte: { open_meteo_ecmwf_ifs: "calibracao" },
      },
    ],
  };

  await r2.put(
    "v2/catalogo/ano=2026/mes=12/dia=25/catalogo_picos_2026-12-25.json.gz",
    await comprimirJsonGzip(catPublico),
  );
  await r2.put(
    "v2/calibracao/catalogo/ano=2026/mes=12/dia=25/catalogo_calibracao_2026-12-25.json.gz",
    await comprimirJsonGzip(catCalib),
  );
  await r2.put(
    "v2/previsoes/ano=2026/mes=12/dia=25/open_meteo_ecmwf_ifs_20261225T000000Z.json.gz",
    await comprimirJsonGzip({ ok: true }),
  );
  await r2.put(
    "v2/observacoes/tempo_real/ano=2026/mes=12/dia=25/tempo_real_20261225T001000Z.json.gz",
    await comprimirJsonGzip({ ok: true }),
  );
  await r2.put(
    "v2/calibracao/observacoes/tempo_real/ano=2026/mes=12/dia=25/radar_20261225T001000Z.json.gz",
    await comprimirJsonGzip({ ok: true }),
  );
  await r2.put(
    "v2/observacoes/cemaden_cadastro/ano=2026/mes=12/dia=25/cadastro_2026-12-25.json.gz",
    await comprimirJsonGzip({ ok: true }),
  );
  await r2.put(
    "v2/observacoes/inmet_avisos/ano=2026/mes=12/dia=25/avisos_20261225T003000Z.json.gz",
    await comprimirJsonGzip({ ok: true }),
  );
  await r2.put(
    "v2/observacoes/pardig/ano=2026/mes=12/dia=25/pardig_20261225T0015Z.json.gz",
    await comprimirJsonGzip({ ok: true }),
  );
  await r2.put(
    "v2/calibracao/observacoes/pardig/ano=2026/mes=12/dia=25/pardig_20261225T0015Z.json.gz",
    await comprimirJsonGzip({ ok: true }),
  );

  // Índice frio dentro do intervalo (incluindo entradas sem prefixo do pacote) e outro fora
  const indiceFrio: IndiceTarArquivoFrio = {
    versao_schema: 2,
    data_utc: "2026-12-01",
    gerado_em: "2026-12-16T03:00:00Z",
    pacotes: {
      desconhecido: {
        drive_file_id: "drv-ignorado",
        nome_arquivo: "ignorado.tar",
        tamanho_bytes: 100,
        sha256: "f".repeat(64),
        entradas: [],
      },
      previsoes: {
        drive_file_id: "drv-prev-01",
        nome_arquivo: "previsoes_2026-12-01.tar",
        tamanho_bytes: 1000,
        sha256: "a".repeat(64),
        entradas: [
          {
            caminho: "outro/ignorado.json.gz",
            offset_dados: 0,
            tamanho_bytes: 10,
          },
          {
            caminho: "previsoes/open_meteo_ecmwf_ifs_20261201T000000Z.json.gz",
            offset_dados: 512,
            tamanho_bytes: 200,
          },
        ],
      },
      observacoes: {
        drive_file_id: "drv-obs-01",
        nome_arquivo: "observacoes_2026-12-01.tar",
        tamanho_bytes: 1000,
        sha256: "b".repeat(64),
        entradas: [
          {
            caminho: "pardig/pardig_20261201T0015Z.json.gz",
            offset_dados: 512,
            tamanho_bytes: 100,
          },
        ],
      },
      calibracao: {
        drive_file_id: "drv-cal-01",
        nome_arquivo: "calibracao_2026-12-01.tar",
        tamanho_bytes: 1000,
        sha256: "c".repeat(64),
        entradas: [
          {
            caminho: "observacoes/tempo_real/radar_20261201T001000Z.json.gz",
            offset_dados: 512,
            tamanho_bytes: 100,
          },
        ],
      },
    },
  };
  await r2.put(
    "v2/meta/indices_frio/ano=2026/mes=12/indice_2026-12-01.json",
    JSON.stringify(indiceFrio),
  );
  // Índice fora da janela com JSON inválido para provar que é pré-filtrado antes de bucket.get()
  await r2.put(
    "v2/meta/indices_frio/ano=2026/mes=10/indice_2026-10-01.json",
    "{json-corrompido-fora-da-janela",
  );

  const res = await listarEpochsClima({
    bucketHistorico: r2,
    bucketServing: serving,
    datasUtc: ["2026-12-01", "2026-12-25", "2026-12-26"],
    agora: new Date("2026-12-26T02:00:00Z"),
  });

  assertEquals(res.pontos.length, 2);
  const cipo = res.pontos.find((p) => p.id === "br_mg_cipo")!;
  assertEquals(cipo.rotulo, "Serra do Cipó");
  assertEquals(cipo.uf, null);
  assertEquals(cipo.estacao_cemaden_id, null);

  assertEquals(res.dias.some((d) => d.camada === "atual" && d.data_utc === "2026-12-26"), true);
  const diaHot = res.dias.find((d) => d.camada === "hot" && d.data_utc === "2026-12-25")!;
  assertEquals(diaHot.arquivos.some((a) => a.categoria === "radar_calibracao"), true);
  assertEquals(diaHot.arquivos.some((a) => a.categoria === "cemaden_cadastro"), true);
  assertEquals(diaHot.arquivos.some((a) => a.categoria === "avisos_inmet"), true);
  const pardigHot = diaHot.arquivos.find((a) => a.categoria === "pardig" && a.escopo === "publico")!;
  assertEquals(pardigHot.coletado_em, "2026-12-25T00:15:00Z");
  assertEquals(
    diaHot.arquivos.some((a) => a.categoria === "pardig" && a.escopo === "calibracao"),
    true,
  );
  // Nenhum arquivo de v2/meta/ vaza para hot
  assertEquals(diaHot.arquivos.every((a) => !a.chave_ou_caminho.startsWith("v2/meta/")), true);

  const diaCold = res.dias.find((d) => d.camada === "cold" && d.data_utc === "2026-12-01")!;
  assertEquals(diaCold.arquivos.length, 3);
  assertEquals(diaCold.arquivos.some((a) => a.pacote_cold === "previsoes" && a.fonte_id === "open_meteo_ecmwf_ifs"), true);
  assertEquals(diaCold.arquivos.some((a) => a.pacote_cold === "observacoes" && a.categoria === "pardig" && a.coletado_em === "2026-12-01T00:15:00Z"), true);
  assertEquals(diaCold.arquivos.some((a) => a.pacote_cold === "calibracao" && a.categoria === "radar_calibracao"), true);

  // Resiliência a expurgo concorrente (get retorna null após list)
  const bucketExpurgoConcorrente = {
    get: () => Promise.resolve(null),
    put: r2.put.bind(r2),
    delete: r2.delete.bind(r2),
    list: r2.list.bind(r2),
  };
  const resExpurgo = await listarEpochsClima({
    bucketHistorico: bucketExpurgoConcorrente,
    datasUtc: ["2026-12-01", "2026-12-25"],
    agora: new Date("2026-12-26T02:00:00Z"),
  });
  assertEquals(resExpurgo.pontos, []);
});

Deno.test("cliente_clima_epochs: obterConteudoEpochClima decodifica camada=atual (IndiceDinamico + ShardConsensoClima por croqui_uid e slug) e faz fallback por celula_id em hot e cold", async () => {
  const r2 = new BucketR2PainelFake();
  const dinamico = new BucketR2PainelFake();
  const serving = new BucketR2PainelFake();
  const drive = new ClienteGoogleDriveFake();
  const relatorSentry = new RelatorSentryFake();

  // v4/indice.binarypb mapeando slug br_mg_cipo -> croqui_uid UID_CIPO_01
  await serving.put(
    "v4/indice.binarypb",
    codificarIndice({
      versao_catalogo: "2026-12-26",
      croquis: [
        {
          id: "br_mg_cipo",
          croqui_uid: "UID_CIPO_01",
          nome: "Serra do Cipó",
          cidade: "Santana do Riacho",
          estado: "MG",
          caminho_relativo: "v4/picos/br_mg_cipo/compilado.binarypb",
          checksum_sha256_croqui: "aaa",
          checksum_sha256_thumbnail: "bbb",
        },
      ],
    }),
  );

  // Camada atual: indice.binarypb + shard s00.binarypb reais
  await dinamico.put(
    "v1/indice.binarypb",
    codificarIndiceDinamico({
      gerado_em: "2026-12-26T01:00:00Z",
      bolhas_chuva: [],
      bolhas_incendio: [],
      chuva_24h_por_pico: [],
      picos_sob_radar: [],
      saude_fontes: [],
      resumos_picos: [],
      consenso_gerado_em: "2026-12-26T00:30:00Z",
      consenso_data_inicial_local: "2026-12-26",
      consenso_degradado: false,
      shards_consenso: [
        {
          shard_id: 0,
          caminho_relativo_versionado: `v2/consenso/shards/s00.binarypb?v=${"a".repeat(64)}`,
        },
        {
          shard_id: 9,
          caminho_relativo_versionado: "v2/consenso/shards/../inseguro.binarypb?v=" + "b".repeat(64),
        },
      ],
      consensos_picos: [
        {
          croqui_uid: "UID_CIPO_01",
          shard_id: 0,
          chuva_passada_24h_mm: 1.2,
          chuva_passada_72h_mm: 4.5,
          dias: [],
        },
        {
          croqui_uid: "UID_SHARD_INSEGURO",
          shard_id: 9,
          chuva_passada_24h_mm: 0,
          chuva_passada_72h_mm: 0,
          dias: [],
        },
        {
          croqui_uid: "UID_AUSENTE_NO_SHARD",
          shard_id: 0,
          chuva_passada_24h_mm: 0,
          chuva_passada_72h_mm: 0,
          dias: [],
        },
      ],
    }),
  );
  await dinamico.put(
    "v2/consenso/shards/s00.binarypb",
    codificarShardConsensoClima({
      shard_id: 0,
      gerado_em: "2026-12-26T00:30:00Z",
      inclui_weathernext_3: true,
      versao_modelos: "v2",
      picos: [
        {
          croqui_uid: "UID_CIPO_01",
          gerado_em: "2026-12-26T00:30:00Z",
          degradado: false,
          chuva_passada_24h_mm: 1.2,
          chuva_passada_48h_mm: 2.0,
          chuva_passada_72h_mm: 4.5,
          chuva_passada_120h_mm: 6.0,
          chuva_passada_6h: [],
          chuva_futura_6h: [],
          chuva_futura_24h: [],
          raios_futuros_6h: [],
          raios_diurnos: [],
        },
      ],
    }),
  );

  const resAtualIndice = await obterConteudoEpochClima({
    params: { camada: "atual" },
    bucketHistorico: r2,
    bucketDinamico: dinamico,
    bucketServing: serving,
    agora: new Date("2026-12-26T02:00:00Z"),
  });
  assertEquals(resAtualIndice.status, 200);
  const corpoIndice = await resAtualIndice.json();
  assertEquals(corpoIndice.origem, "r2_dinamico");
  assertEquals(corpoIndice.ponto_id, null);

  // Busca direta por croqui_uid
  const resAtualUid = await obterConteudoEpochClima({
    params: { camada: "atual", ponto_id: "UID_CIPO_01" },
    bucketHistorico: r2,
    bucketDinamico: dinamico,
    agora: new Date("2026-12-26T02:00:00Z"),
  });
  const corpoUid = await resAtualUid.json();
  assertEquals(corpoUid.ponto_id, "UID_CIPO_01");
  assertEquals(corpoUid.dados.croqui_uid, "UID_CIPO_01");

  // Busca por slug do catálogo via v4/indice.binarypb
  const resAtualSlug = await obterConteudoEpochClima({
    params: { camada: "atual", ponto_id: "br_mg_cipo" },
    bucketHistorico: r2,
    bucketDinamico: dinamico,
    bucketServing: serving,
    agora: new Date("2026-12-26T02:00:00Z"),
  });
  const corpoSlug = await resAtualSlug.json();
  assertEquals(corpoSlug.ponto_id, "br_mg_cipo");
  assertEquals(corpoSlug.dados.croqui_uid, "UID_CIPO_01");

  // Caminho de shard inseguro rejeitado Fail-Fast e pico ausente no shard retorna 404
  await assertRejects(
    () =>
      obterConteudoEpochClima({
        params: { camada: "atual", ponto_id: "UID_SHARD_INSEGURO" },
        bucketHistorico: r2,
        bucketDinamico: dinamico,
      }),
    Error,
    "inseguro",
  );
  await assertRejects(
    () =>
      obterConteudoEpochClima({
        params: { camada: "atual", ponto_id: "UID_AUSENTE_NO_SHARD" },
        bucketHistorico: r2,
        bucketDinamico: dinamico,
      }),
    ErroDominioPainel,
  );

  // Camada hot: ambos os arquivos existem, mas celula_compartilhada só existe em v2/previsoes/
  const microCalibSemCelula: MicroArquivoPrevisaoR2 = {
    versao_schema: 2,
    data_utc: "2026-12-25",
    coletado_em: "2026-12-25T00:00:00Z",
    fonte_id: "open_meteo_ecmwf_ifs",
    grade_graus: 0.25,
    escopo: "calibracao",
    previsoes_por_celula: {
      outra_celula: {
        fonte_id: "open_meteo_ecmwf_ifs",
        nome_fonte: "ECMWF IFS",
        coletado_em: "2026-12-25T00:00:00Z",
        rodada_modelo_utc: "2026-12-25T00:00:00Z",
        inicio_utc: "2026-12-25T00:00:00Z",
        passo_horas: 3,
        horizonte_horas: 24,
        resolucao_nativa_horas: 3,
        latitude_celula: -22.9,
        longitude_celula: -43.2,
        altitude_modelo_m: 100,
      },
    },
  };
  const microPublicoComCelula: MicroArquivoPrevisaoR2 = {
    ...microCalibSemCelula,
    escopo: "publico",
    previsoes_por_celula: {
      celula_compartilhada: {
        ...microCalibSemCelula.previsoes_por_celula.outra_celula,
        latitude_celula: -19.3,
        longitude_celula: -43.6,
      },
    },
  };
  const bytesCalibGz = await comprimirJsonGzip(microCalibSemCelula);
  const bytesPublicoGz = await comprimirJsonGzip(microPublicoComCelula);

  await r2.put(
    "v2/calibracao/previsoes/ano=2026/mes=12/dia=25/open_meteo_ecmwf_ifs_20261225T000000Z.json.gz",
    bytesCalibGz,
  );
  await r2.put(
    "v2/previsoes/ano=2026/mes=12/dia=25/open_meteo_ecmwf_ifs_20261225T000000Z.json.gz",
    bytesPublicoGz,
  );

  // Mesmo existindo arquivo em calibracao, deve detectar ausência da celula_compartilhada e fazer fallback para v2/previsoes/
  const resHotFallback = await obterConteudoEpochClima({
    params: {
      camada: "hot",
      chave: "v2/calibracao/previsoes/ano=2026/mes=12/dia=25/open_meteo_ecmwf_ifs_20261225T000000Z.json.gz",
      celula_id: "celula_compartilhada",
    },
    bucketHistorico: r2,
    relatorSentry,
  });
  assertEquals(resHotFallback.status, 200);
  assertEquals(resHotFallback.headers.get("Content-Type"), "application/gzip");
  assertEquals(resHotFallback.headers.get("Content-Encoding"), "identity");
  const jsonHot = await descomprimirJsonGzip<MicroArquivoPrevisaoR2>(
    await resHotFallback.arrayBuffer(),
  );
  assertEquals(jsonHot.escopo, "publico");
  assertEquals("celula_compartilhada" in jsonHot.previsoes_por_celula, true);

  // Célula ausente em ambos os escopos -> 404 + alerta Sentry
  await assertRejects(
    () =>
      obterConteudoEpochClima({
        params: {
          camada: "hot",
          chave: "v2/calibracao/previsoes/ano=2026/mes=12/dia=25/open_meteo_ecmwf_ifs_20261225T000000Z.json.gz",
          celula_id: "celula_inexistente",
        },
        bucketHistorico: r2,
        relatorSentry,
        sentryDsn: "https://k@o1.ingest.sentry.io/1",
      }),
    ErroDominioPainel,
  );
  assertEquals(relatorSentry.eventos.length, 1);

  // Camada cold: fallback calibracao -> previsoes quando arquivo existe no tar calibracao mas sem celula_compartilhada
  const tarCalib = new Uint8Array(512 + bytesCalibGz.byteLength);
  tarCalib.set(bytesCalibGz, 512);
  const tarPrev = new Uint8Array(512 + bytesPublicoGz.byteLength);
  tarPrev.set(bytesPublicoGz, 512);
  drive.registrarArquivo("drv-calib", tarCalib);
  drive.registrarArquivo("drv-prev", tarPrev);

  const indiceCold: IndiceTarArquivoFrio = {
    versao_schema: 2,
    data_utc: "2026-12-01",
    gerado_em: "2026-12-16T03:00:00Z",
    pacotes: {
      calibracao: {
        drive_file_id: "drv-calib",
        nome_arquivo: "calibracao_2026-12-01.tar",
        tamanho_bytes: tarCalib.byteLength,
        sha256: "b".repeat(64),
        entradas: [
          {
            caminho: "calibracao/previsoes/open_meteo_ecmwf_ifs_20261201T000000Z.json.gz",
            offset_dados: 512,
            tamanho_bytes: bytesCalibGz.byteLength,
          },
        ],
      },
      previsoes: {
        drive_file_id: "drv-prev",
        nome_arquivo: "previsoes_2026-12-01.tar",
        tamanho_bytes: tarPrev.byteLength,
        sha256: "c".repeat(64),
        entradas: [
          {
            caminho: "previsoes/open_meteo_ecmwf_ifs_20261201T000000Z.json.gz",
            offset_dados: 512,
            tamanho_bytes: bytesPublicoGz.byteLength,
          },
        ],
      },
    },
  };
  await r2.put(
    "v2/meta/indices_frio/ano=2026/mes=12/indice_2026-12-01.json",
    JSON.stringify(indiceCold),
  );

  const resColdFallback = await obterConteudoEpochClima({
    params: {
      camada: "cold",
      data: "2026-12-01",
      pacote: "calibracao",
      arquivo: "calibracao/previsoes/open_meteo_ecmwf_ifs_20261201T000000Z.json.gz",
      celula_id: "celula_compartilhada",
    },
    bucketHistorico: r2,
    clienteGoogleDrive: drive,
    relatorSentry,
  });
  assertEquals(resColdFallback.status, 200);
  const jsonCold = await descomprimirJsonGzip<MicroArquivoPrevisaoR2>(
    await resColdFallback.arrayBuffer(),
  );
  assertEquals(jsonCold.escopo, "publico");
  assertEquals(drive.chamadas.length, 2);

  // Casos de borda e validação Fail-Fast nas 3 camadas:
  // 1) atual sem DINAMICO_BUCKET, ponto_id inválido e artefato ausente
  await assertRejects(
    () => obterConteudoEpochClima({ params: { camada: "atual" }, bucketHistorico: r2 }),
    Error,
    "DINAMICO_BUCKET",
  );
  await assertRejects(
    () =>
      obterConteudoEpochClima({
        params: { camada: "atual", ponto_id: "../invalido" },
        bucketHistorico: r2,
        bucketDinamico: dinamico,
      }),
    ErroDominioPainel,
  );
  await assertRejects(
    () =>
      obterConteudoEpochClima({
        params: { camada: "atual", ponto_id: "pico_inexistente" },
        bucketHistorico: r2,
        bucketDinamico: dinamico,
      }),
    ErroDominioPainel,
  );

  // 2) hot sem celula_id (streaming direto), chave inválida, fallback reverso previsoes -> calibracao e chave nao previsao
  const resHotDireto = await obterConteudoEpochClima({
    params: {
      camada: "hot",
      chave: "v2/previsoes/ano=2026/mes=12/dia=25/open_meteo_ecmwf_ifs_20261225T000000Z.json.gz",
    },
    bucketHistorico: r2,
  });
  assertEquals(resHotDireto.status, 200);
  await resHotDireto.arrayBuffer();

  const resHotReverso = await obterConteudoEpochClima({
    params: {
      camada: "hot",
      chave: "v2/previsoes/ano=2026/mes=12/dia=25/open_meteo_ecmwf_ifs_20261225T000000Z.json.gz",
      celula_id: "outra_celula",
    },
    bucketHistorico: r2,
  });
  assertEquals(resHotReverso.status, 200);
  await resHotReverso.arrayBuffer();

  await assertRejects(
    () =>
      obterConteudoEpochClima({
        params: { camada: "hot", chave: "logs_saude/invalido" },
        bucketHistorico: r2,
      }),
    ErroDominioPainel,
  );
  await assertRejects(
    () =>
      obterConteudoEpochClima({
        params: { camada: "hot", chave: "v2/previsoes/invalido\x00.json.gz" },
        bucketHistorico: r2,
      }),
    ErroDominioPainel,
  );
  await assertRejects(
    () =>
      obterConteudoEpochClima({
        params: { camada: "hot", chave: "v2/../segredo.json.gz" },
        bucketHistorico: r2,
      }),
    ErroDominioPainel,
  );
  await assertRejects(
    () =>
      obterConteudoEpochClima({
        params: {
          camada: "hot",
          chave: "v2/observacoes/tempo_real/inexistente.json.gz",
          celula_id: "c1",
        },
        bucketHistorico: r2,
        relatorSentry,
      }),
    ErroDominioPainel,
  );

  // escopo_primario reordena tentativa em hot e cold; fallback também funciona sem celula_id quando micro-arquivo calibracao foi omitido
  const resHotEscopoPrimario = await obterConteudoEpochClima({
    params: {
      camada: "hot",
      chave: "v2/calibracao/previsoes/ano=2026/mes=12/dia=25/open_meteo_ecmwf_ifs_20261225T000000Z.json.gz",
      escopo_primario: "publico",
    },
    bucketHistorico: r2,
  });
  assertEquals(resHotEscopoPrimario.status, 200);
  assertEquals(
    (await descomprimirJsonGzip<MicroArquivoPrevisaoR2>(await resHotEscopoPrimario.arrayBuffer())).escopo,
    "publico",
  );

  // Download bruto sem celula_id quando v2/calibracao/previsoes/... não existe cai em v2/previsoes/...
  await r2.put(
    "v2/previsoes/ano=2026/mes=12/dia=25/open_meteo_icon_20261225T000000Z.json.gz",
    bytesPublicoGz,
  );
  const resHotSemCelulaFallback = await obterConteudoEpochClima({
    params: {
      camada: "hot",
      chave: "v2/calibracao/previsoes/ano=2026/mes=12/dia=25/open_meteo_icon_20261225T000000Z.json.gz",
    },
    bucketHistorico: r2,
  });
  assertEquals(resHotSemCelulaFallback.status, 200);
  await resHotSemCelulaFallback.arrayBuffer();

  // escopo_primario=publico no cold consulta pacote previsoes primeiro (1 chamada Drive)
  const chamadasAntesEscopoCold = drive.chamadas.length;
  const resColdEscopoPrimario = await obterConteudoEpochClima({
    params: {
      camada: "cold",
      data: "2026-12-01",
      pacote: "calibracao",
      arquivo: "calibracao/previsoes/open_meteo_ecmwf_ifs_20261201T000000Z.json.gz",
      escopo_primario: "publico",
      celula_id: "celula_compartilhada",
    },
    bucketHistorico: r2,
    clienteGoogleDrive: drive,
  });
  assertEquals(resColdEscopoPrimario.status, 200);
  await resColdEscopoPrimario.arrayBuffer();
  assertEquals(drive.chamadas.length - chamadasAntesEscopoCold, 1);

  // Data impossível no calendário UTC em cold -> 400 (não 404)
  const errDataImpossivel = await assertRejects(
    () =>
      obterConteudoEpochClima({
        params: {
          camada: "cold",
          data: "2026-02-31",
          pacote: "previsoes",
          arquivo: "previsoes/a.json.gz",
        },
        bucketHistorico: r2,
        clienteGoogleDrive: drive,
      }),
    ErroDominioPainel,
  );
  assertEquals(errDataImpossivel.statusHttp, 400);

  // 3) cold: parâmetros inválidos, sem Drive, índice ausente, índice com sha256 corrompido, célula ausente nos dois pacotes
  await assertRejects(
    () => obterConteudoEpochClima({ params: { camada: "cold", data: "invalida" }, bucketHistorico: r2 }),
    ErroDominioPainel,
  );
  await assertRejects(
    () =>
      obterConteudoEpochClima({
        params: { camada: "cold", data: "2026-12-01", pacote: "previsoes", arquivo: "previsoes/a.json.gz" },
        bucketHistorico: r2,
      }),
    Error,
    "Google Drive",
  );
  await assertRejects(
    () =>
      obterConteudoEpochClima({
        params: { camada: "cold", data: "2026-11-01", pacote: "previsoes", arquivo: "previsoes/a.json.gz" },
        bucketHistorico: r2,
        clienteGoogleDrive: drive,
      }),
    ErroDominioPainel,
  );

  // Célula ausente em ambos os pacotes no cold -> 404 + Sentry
  await assertRejects(
    () =>
      obterConteudoEpochClima({
        params: {
          camada: "cold",
          data: "2026-12-01",
          pacote: "previsoes",
          arquivo: "previsoes/open_meteo_ecmwf_ifs_20261201T000000Z.json.gz",
          celula_id: "celula_nao_existe",
        },
        bucketHistorico: r2,
        clienteGoogleDrive: drive,
        relatorSentry,
      }),
    ErroDominioPainel,
  );

  // Pacote ausente e entrada ausente no índice frio -> 404
  await assertRejects(
    () =>
      obterConteudoEpochClima({
        params: {
          camada: "cold",
          data: "2026-12-01",
          pacote: "observacoes",
          arquivo: "observacoes/inexistente.json.gz",
        },
        bucketHistorico: r2,
        clienteGoogleDrive: drive,
        relatorSentry,
      }),
    ErroDominioPainel,
  );
  await assertRejects(
    () =>
      obterConteudoEpochClima({
        params: {
          camada: "cold",
          data: "2026-12-01",
          pacote: "previsoes",
          arquivo: "previsoes/inexistente.json.gz",
        },
        bucketHistorico: r2,
        clienteGoogleDrive: drive,
        relatorSentry,
      }),
    ErroDominioPainel,
  );

  // Índice frio com sha256 inválido -> erro Fail-Fast
  const indiceCorrompido: IndiceTarArquivoFrio = {
    ...indiceCold,
    data_utc: "2026-12-02",
    pacotes: {
      previsoes: {
        ...indiceCold.pacotes.previsoes,
        sha256: "nao-e-sha256",
      },
    },
  };
  await r2.put(
    "v2/meta/indices_frio/ano=2026/mes=12/indice_2026-12-02.json",
    JSON.stringify(indiceCorrompido),
  );
  await assertRejects(
    () =>
      obterConteudoEpochClima({
        params: {
          camada: "cold",
          data: "2026-12-02",
          pacote: "previsoes",
          arquivo: "previsoes/open_meteo_ecmwf_ifs_20261201T000000Z.json.gz",
        },
        bucketHistorico: r2,
        clienteGoogleDrive: drive,
      }),
    Error,
    "corrompido",
  );

  // Listagem com chaves adicionais (calibracao/previsoes, calibracao/observacoes/pardig, v2/meta/outro, chave desconhecida, sem serving e sem estadoOrquestrador)
  await r2.put("v2/calibracao/previsoes/ano=2026/mes=12/dia=25/open_meteo_gfs_20261225T000000Z.json.gz", bytesCalibGz);
  await r2.put("v2/calibracao/observacoes/pardig/ano=2026/mes=12/dia=25/pardig_20261225T0015Z.json.gz", bytesCalibGz);
  await r2.put("v2/meta/estado_arquivamento.json", "{}");
  await r2.put("v2/desconhecido/ano=2026/mes=12/dia=25/x.json.gz", "x");
  await r2.put("v2/desconhecido_2026-12-25.json.gz", "x");
  await r2.put("v2/previsoes/ano=2026/mes=10/dia=01/open_meteo_gfs_20261001T000000Z.json.gz", "x");
  const listagemVaziaServing = await listarEpochsClima({
    bucketHistorico: r2,
    bucketServing: new BucketR2PainelFake(),
    datasUtc: ["2026-12-25"],
    agora: new Date("2026-12-26T00:00:00Z"),
  });
  assertEquals(listagemVaziaServing.dias.length, 1);

  const listagemSemServing = await listarEpochsClima({
    bucketHistorico: new BucketR2PainelFake(),
    datasUtc: ["2026-12-25"],
    agora: new Date("2026-12-26T00:00:00Z"),
  });
  assertEquals(listagemSemServing.pontos, []);

  const supaNulo = new ClienteSupabasePainelFake();
  supaNulo.estadoOrquestradorClima = null;
  const saudeNulo = await obterSaudeClimaPainel({
    bucketHistorico: new BucketR2PainelFake(),
    clienteSupabase: supaNulo,
    inicio: "2026-12-26",
    fim: "2026-12-26",
    datasUtc: ["2026-12-26"],
    agora: new Date("2026-12-26T00:00:00Z"),
  });
  assertEquals(saudeNulo.ultima_execucao_orquestrador, null);
  assertEquals(saudeNulo.fontes.length, 13);
});

Deno.test("cliente_clima_epochs: camada cold lê TAR POSIX ustar real da PEA-0040 com caminhos Hive v2/... e grade 0.09°", async () => {
  const r2 = new BucketR2PainelFake();
  const drive = new ClienteGoogleDriveFake();

  const chavePub =
    "v2/previsoes/ano=2026/mes=12/dia=01/open_meteo_ecmwf_ifs_20261201T000000Z.json.gz";
  const chaveCal =
    "v2/calibracao/previsoes/ano=2026/mes=12/dia=01/open_meteo_ecmwf_ifs_20261201T000000Z.json.gz";

  const microPub: MicroArquivoPrevisaoR2 = {
    versao_schema: 2,
    data_utc: "2026-12-01",
    coletado_em: "2026-12-01T00:00:00Z",
    fonte_id: "open_meteo_ecmwf_ifs",
    grade_graus: 0.09,
    escopo: "publico",
    previsoes_por_celula: {
      "g0.09:-19.350,-43.560": {
        fonte_id: "open_meteo_ecmwf_ifs",
        nome_fonte: "ECMWF IFS 9 km",
        coletado_em: "2026-12-01T00:00:00Z",
        rodada_modelo_utc: "2026-12-01T00:00:00Z",
        inicio_utc: "2026-12-01T00:00:00Z",
        passo_horas: 3,
        horizonte_horas: 24,
        resolucao_nativa_horas: 3,
        latitude_celula: -19.35,
        longitude_celula: -43.56,
        altitude_modelo_m: 1100,
      },
    },
  };
  const microCal: MicroArquivoPrevisaoR2 = {
    ...microPub,
    escopo: "calibracao",
    previsoes_por_celula: {
      "g0.09:-3.060,-60.030": {
        ...microPub.previsoes_por_celula["g0.09:-19.350,-43.560"],
        latitude_celula: -3.06,
        longitude_celula: -60.03,
      },
    },
  };

  const tarPub = await empacotarTarUstar(
    [{ caminho: chavePub, conteudo: await comprimirJsonGzip(microPub) }],
    { mtimeSegundos: 1_764_547_200 },
  );
  const tarCal = await empacotarTarUstar(
    [{ caminho: chaveCal, conteudo: await comprimirJsonGzip(microCal) }],
    { mtimeSegundos: 1_764_547_200 },
  );

  drive.registrarArquivo("drv-ustar-pub", tarPub.bytesTar);
  drive.registrarArquivo("drv-ustar-cal", tarCal.bytesTar);

  const indiceReal: IndiceTarArquivoFrio = {
    versao_schema: 2,
    data_utc: "2026-12-01",
    gerado_em: "2026-12-16T03:00:00Z",
    pacotes: {
      previsoes: {
        drive_file_id: "drv-ustar-pub",
        nome_arquivo: "previsoes_2026-12-01.tar",
        tamanho_bytes: tarPub.tamanhoBytes,
        sha256: tarPub.sha256,
        entradas: tarPub.entradas,
      },
      calibracao: {
        drive_file_id: "drv-ustar-cal",
        nome_arquivo: "calibracao_2026-12-01.tar",
        tamanho_bytes: tarCal.tamanhoBytes,
        sha256: tarCal.sha256,
        entradas: tarCal.entradas,
      },
    },
  };
  await r2.put(
    "v2/meta/indices_frio/ano=2026/mes=12/indice_2026-12-01.json",
    JSON.stringify(indiceReal),
  );

  const listagem = await listarEpochsClima({
    bucketHistorico: r2,
    datasUtc: ["2026-12-01"],
    agora: new Date("2026-12-26T00:00:00Z"),
  });
  const diaCold = listagem.dias.find((d) =>
    d.camada === "cold" && d.data_utc === "2026-12-01"
  )!;
  assertEquals(diaCold.arquivos.length, 2);
  assertEquals(
    diaCold.arquivos.some((a) =>
      a.chave_ou_caminho === chavePub &&
      a.pacote_cold === "previsoes" &&
      a.fonte_id === "open_meteo_ecmwf_ifs" &&
      a.coletado_em === "2026-12-01T00:00:00Z"
    ),
    true,
  );
  assertEquals(
    diaCold.arquivos.some((a) =>
      a.chave_ou_caminho === chaveCal &&
      a.pacote_cold === "calibracao" &&
      a.fonte_id === "open_meteo_ecmwf_ifs"
    ),
    true,
  );

  // Leitura Range direta com chave Hive completa e fallback calibracao -> previsoes na célula 0.09° compartilhada
  const respFallback = await obterConteudoEpochClima({
    params: {
      camada: "cold",
      data: "2026-12-01",
      pacote: "calibracao",
      arquivo: chaveCal,
      celula_id: "g0.09:-19.350,-43.560",
    },
    bucketHistorico: r2,
    clienteGoogleDrive: drive,
  });
  assertEquals(respFallback.status, 200);
  const dec = await descomprimirJsonGzip<MicroArquivoPrevisaoR2>(
    await respFallback.arrayBuffer(),
  );
  assertEquals(dec.escopo, "publico");
  assertEquals(dec.grade_graus, 0.09);
  assertEquals("g0.09:-19.350,-43.560" in dec.previsoes_por_celula, true);
});
