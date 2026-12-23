// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals } from "@std/assert";
import type {
  ArquivoDiarioObservacoesR2,
  ArquivoDiarioPrevisoesR2,
  RodadaPrevisaoPicoR2,
  SeriePrevisaoHistoricoR2,
} from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import { RelatorSentryFake } from "../compartilhado/relator_sentry_fake.ts";
import {
  arquivarDiasPendentesDataLakeR2,
  chavesArquivosDiariosR2,
  comprimirArquivoDiarioGzipStreaming,
} from "./arquivador_datalake_r2.ts";
import type { LinhaBufferHistoricoDiario } from "./cliente_estado_orquestrador.ts";
import { PublicadorR2Fake } from "./publicador_r2_fake.ts";
import { GuardaOrcamentoExecucao } from "./registro_fontes_clima.ts";
import { RegistroSaudeFontes } from "./saude_fontes.ts";

async function descomprimirJsonGzip<T>(bytes: Uint8Array): Promise<T> {
  const buf = await new Response(
    new Blob([new Uint8Array(bytes)])
      .stream()
      .pipeThrough(new DecompressionStream("gzip")),
  ).arrayBuffer();
  return JSON.parse(new TextDecoder().decode(buf)) as T;
}

function criarRodadasWeatherNextDia(
  dataUtc: string,
  quantidadeHoras: number,
): RodadaPrevisaoPicoR2[] {
  const rodadas: RodadaPrevisaoPicoR2[] = [];
  for (let h = 0; h < quantidadeHoras; h++) {
    const hora = String(h).padStart(2, "0");
    const rodadaIso = `${dataUtc}T${hora}:00:00Z`;
    rodadas.push({
      coletado_em: `${dataUtc}T23:59:00.000Z`,
      fonte_id: "weathernext_3",
      previsoes_por_pico: {
        br_mg_cipo: {
          fonte_id: "weathernext_3",
          nome_fonte: "Google DeepMind WeatherNext 3 (0.1°)",
          coletado_em: `${dataUtc}T23:59:00.000Z`,
          rodada_modelo_utc: rodadaIso,
          inicio_utc: rodadaIso,
          passo_horas: 1,
          horizonte_horas: 2,
          resolucao_nativa_horas: 1,
          temp_c: [24.5, 25.0],
        },
      },
    });
  }
  return rodadas;
}

function criarDiaBuffer(
  dataUtc: string,
  comPardig2345: boolean,
  rodadasWeatherNext = 24,
): LinhaBufferHistoricoDiario {
  return {
    data_utc: dataUtc,
    picos_coordenadas: [
      { pico_id: "br_mg_cipo", latitude: -19.34, longitude: -43.62, altitude_m: 1120 },
    ],
    rodadas: criarRodadasWeatherNextDia(dataUtc, rodadasWeatherNext),
    ticks_tempo_real: [],
    quadros_pardig: comPardig2345
      ? [
        {
          quadro_utc: `${dataUtc}T23:45:00.000Z`,
          coletado_em: `${dataUtc}T23:59:00.000Z`,
          precipitacao_mm_por_pico: { br_mg_cipo: 0 },
        },
      ]
      : [],
    alertas_inmet: [],
  };
}

Deno.test("arquivador_datalake_r2: gera chaves particionadas imutáveis e omite campos undefined no gzip em streaming", async () => {
  assertEquals(chavesArquivosDiariosR2("2026-12-18"), {
    chavePrevisoes:
      "v1/previsoes/ano=2026/mes=12/dia=18/previsoes_2026-12-18.json.gz",
    chaveObservacoes:
      "v1/observacoes/ano=2026/mes=12/dia=18/observacoes_2026-12-18.json.gz",
  });

  const gzSemFlag = await comprimirArquivoDiarioGzipStreaming({
    versao_schema: 1,
    data_utc: "2026-12-18",
    gerado_em: "2026-12-19T08:00:00Z",
    weathernext_completo: undefined,
    picos_coordenadas: [],
    rodadas: [],
  });
  const decSemFlag = await descomprimirJsonGzip<ArquivoDiarioPrevisoesR2>(gzSemFlag);
  assertEquals(decSemFlag.versao_schema, 1);
  assertEquals(decSemFlag.weathernext_completo, undefined);
});

Deno.test("arquivador_datalake_r2: fecha dia às 08:00 UTC com PARDIG 23:45Z e 24 rodadas WeatherNext 3 completas", async () => {
  const r2 = new PublicadorR2Fake();
  const sentry = new RelatorSentryFake();
  const removidas: string[] = [];
  const agora08 = new Date("2026-12-19T08:03:00.000Z");
  const saude08 = new RegistroSaudeFontes(() => agora08);

  const res08 = await arquivarDiasPendentesDataLakeR2({
    agora: agora08,
    bucketHistorico: "aresta-clima-historico",
    ultimaDataArquivadaUtc: "2026-12-17",
    ultimoQuadroPardigUtc: "2026-12-18T23:45:00.000Z",
    ultimoInitWeatherNextUtc: "2026-12-18T23:00:00Z",
    datasIncompletasAteTeto: ["2026-12-15"],
    listarDatasPendentes: () => Promise.resolve(["2026-12-17", "2026-12-18", "2026-12-19"]),
    carregarDia: (d) => Promise.resolve(criarDiaBuffer(d, true, 24)),
    removerDatas: (ds) => {
      removidas.push(...ds);
      return Promise.resolve();
    },
    publicadorR2: r2,
    guardaOrcamento: new GuardaOrcamentoExecucao(),
    saude: saude08,
    relatorSentry: sentry,
    dsnSentry: "https://pub@o1.ingest.sentry.io/1",
  });

  assertEquals(res08.datasArquivadas, ["2026-12-18"]);
  assertEquals(res08.ultimaDataArquivadaUtc, "2026-12-18");
  assertEquals(res08.datasIncompletasAteTeto, []);
  assertEquals(removidas.sort(), ["2026-12-17", "2026-12-18"]);
  assertEquals(r2.publicacoes.length, 2);

  const prev = await descomprimirJsonGzip<ArquivoDiarioPrevisoesR2>(
    r2.obterObjeto(
      "aresta-clima-historico",
      "v1/previsoes/ano=2026/mes=12/dia=18/previsoes_2026-12-18.json.gz",
    )!.corpo,
  );
  assertEquals(prev.versao_schema, 1);
  assertEquals(prev.weathernext_completo, true);
  assertEquals(prev.rodadas.length, 24);

  const obs = await descomprimirJsonGzip<ArquivoDiarioObservacoesR2>(
    r2.obterObjeto(
      "aresta-clima-historico",
      "v1/observacoes/ano=2026/mes=12/dia=18/observacoes_2026-12-18.json.gz",
    )!.corpo,
  );
  assertEquals(obs.versao_schema, 1);
  assertEquals(obs.pardig_completo, true);
});

Deno.test("arquivador_datalake_r2: pré-checagem evita carregarDia entre 08:00 e 11:59 UTC quando ponteiro WeatherNext é nulo ou atrasado", async () => {
  let cargas = 0;
  const r2 = new PublicadorR2Fake();

  const resNull = await arquivarDiasPendentesDataLakeR2({
    agora: new Date("2026-12-19T10:00:00.000Z"),
    bucketHistorico: "aresta-clima-historico",
    ultimaDataArquivadaUtc: null,
    ultimoQuadroPardigUtc: "2026-12-18T23:45:00.000Z",
    ultimoInitWeatherNextUtc: null,
    listarDatasPendentes: () => Promise.resolve(["2026-12-18"]),
    carregarDia: () => {
      cargas++;
      return Promise.resolve(criarDiaBuffer("2026-12-18", true, 24));
    },
    removerDatas: () => Promise.resolve(),
    publicadorR2: r2,
    guardaOrcamento: new GuardaOrcamentoExecucao(),
  });
  assertEquals(resNull.datasArquivadas, []);
  assertEquals(cargas, 0);

  const resAtrasado = await arquivarDiasPendentesDataLakeR2({
    agora: new Date("2026-12-19T10:10:00.000Z"),
    bucketHistorico: "aresta-clima-historico",
    ultimaDataArquivadaUtc: null,
    ultimoQuadroPardigUtc: "2026-12-18T23:45:00.000Z",
    ultimoInitWeatherNextUtc: "2026-12-18T22:00:00Z",
    listarDatasPendentes: () => Promise.resolve(["2026-12-18"]),
    carregarDia: () => {
      cargas++;
      return Promise.resolve(criarDiaBuffer("2026-12-18", true, 23));
    },
    removerDatas: () => Promise.resolve(),
    publicadorR2: r2,
    guardaOrcamento: new GuardaOrcamentoExecucao(),
  });
  assertEquals(resAtrasado.datasArquivadas, []);
  assertEquals(cargas, 0);
});

Deno.test("arquivador_datalake_r2: memoiza dia com lacuna em datasIncompletasAteTeto para evitar recargas antes das 12:00 UTC", async () => {
  let cargas = 0;
  const r2 = new PublicadorR2Fake();

  const res1 = await arquivarDiasPendentesDataLakeR2({
    agora: new Date("2026-12-19T09:00:00.000Z"),
    bucketHistorico: "aresta-clima-historico",
    ultimaDataArquivadaUtc: null,
    ultimoQuadroPardigUtc: "2026-12-18T23:45:00.000Z",
    ultimoInitWeatherNextUtc: "2026-12-19T01:00:00Z",
    datasIncompletasAteTeto: [],
    listarDatasPendentes: () => Promise.resolve(["2026-12-18"]),
    carregarDia: (d) => {
      cargas++;
      return Promise.resolve(criarDiaBuffer(d, true, 23));
    },
    removerDatas: () => Promise.resolve(),
    publicadorR2: r2,
    guardaOrcamento: new GuardaOrcamentoExecucao(),
  });
  assertEquals(res1.datasArquivadas, []);
  assertEquals(cargas, 1);
  assertEquals(res1.datasIncompletasAteTeto, ["2026-12-18"]);

  const res2 = await arquivarDiasPendentesDataLakeR2({
    agora: new Date("2026-12-19T10:30:00.000Z"),
    bucketHistorico: "aresta-clima-historico",
    ultimaDataArquivadaUtc: null,
    ultimoQuadroPardigUtc: "2026-12-18T23:45:00.000Z",
    ultimoInitWeatherNextUtc: "2026-12-19T02:00:00Z",
    datasIncompletasAteTeto: res1.datasIncompletasAteTeto,
    listarDatasPendentes: () => Promise.resolve(["2026-12-18"]),
    carregarDia: (d) => {
      cargas++;
      return Promise.resolve(criarDiaBuffer(d, true, 23));
    },
    removerDatas: () => Promise.resolve(),
    publicadorR2: r2,
    guardaOrcamento: new GuardaOrcamentoExecucao(),
  });
  assertEquals(res2.datasArquivadas, []);
  assertEquals(cargas, 1);
});

Deno.test("arquivador_datalake_r2: não arquiva antes das 08:00 UTC, quando dia retorna nulo ou sem orçamento", async () => {
  const r2 = new PublicadorR2Fake();

  const resCedo = await arquivarDiasPendentesDataLakeR2({
    agora: new Date("2026-12-19T07:53:00.000Z"),
    bucketHistorico: "aresta-clima-historico",
    ultimaDataArquivadaUtc: null,
    ultimoQuadroPardigUtc: null,
    ultimoInitWeatherNextUtc: null,
    listarDatasPendentes: () => Promise.resolve(["2026-12-18"]),
    carregarDia: () => Promise.resolve(null),
    removerDatas: () => Promise.resolve(),
    publicadorR2: r2,
    guardaOrcamento: new GuardaOrcamentoExecucao(),
  });
  assertEquals(resCedo.datasArquivadas, []);

  const resDiaNulo = await arquivarDiasPendentesDataLakeR2({
    agora: new Date("2026-12-19T12:05:00.000Z"),
    bucketHistorico: "aresta-clima-historico",
    ultimaDataArquivadaUtc: null,
    ultimoQuadroPardigUtc: null,
    ultimoInitWeatherNextUtc: null,
    listarDatasPendentes: () => Promise.resolve(["2026-12-18"]),
    carregarDia: () => Promise.resolve(null),
    removerDatas: () => Promise.resolve(),
    publicadorR2: r2,
    guardaOrcamento: new GuardaOrcamentoExecucao(),
  });
  assertEquals(resDiaNulo.datasArquivadas, []);

  const resSemOrcamento = await arquivarDiasPendentesDataLakeR2({
    agora: new Date("2026-12-19T12:05:00.000Z"),
    bucketHistorico: "aresta-clima-historico",
    ultimaDataArquivadaUtc: null,
    ultimoQuadroPardigUtc: null,
    ultimoInitWeatherNextUtc: null,
    listarDatasPendentes: () => Promise.resolve(["2026-12-18"]),
    carregarDia: (d) => Promise.resolve(criarDiaBuffer(d, true, 24)),
    removerDatas: () => Promise.resolve(),
    publicadorR2: r2,
    guardaOrcamento: new GuardaOrcamentoExecucao({ limiteWallClockMs: 0 }),
  });
  assertEquals(resSemOrcamento.datasArquivadas, []);
});

Deno.test("arquivador_datalake_r2: fecha forçado às 12:00 UTC com flags falsas, avança ponteiros e não rebaixa status falha", async () => {
  const r2Forcado = new PublicadorR2Fake();
  const agora12 = new Date("2026-12-19T12:03:00.000Z");
  const saude12 = new RegistroSaudeFontes(() => agora12);
  saude12.registrarFalha("weathernext_3", "BigQuery HTTP 503");

  const resForcado = await arquivarDiasPendentesDataLakeR2({
    agora: agora12,
    bucketHistorico: "aresta-clima-historico",
    ultimaDataArquivadaUtc: null,
    ultimoQuadroPardigUtc: "2026-12-18T21:00:00.000Z",
    ultimoInitWeatherNextUtc: "2026-12-18T10:00:00Z",
    datasIncompletasAteTeto: ["2026-12-18"],
    listarDatasPendentes: () => Promise.resolve(["2026-12-18"]),
    carregarDia: (d) => Promise.resolve(criarDiaBuffer(d, false, 10)),
    removerDatas: () => Promise.resolve(),
    publicadorR2: r2Forcado,
    guardaOrcamento: new GuardaOrcamentoExecucao(),
    saude: saude12,
  });

  assertEquals(resForcado.datasArquivadas, ["2026-12-18"]);
  assertEquals(resForcado.ultimoQuadroPardigUtc, "2026-12-18T23:45:00.000Z");
  assertEquals(resForcado.ultimoInitWeatherNextUtc, "2026-12-18T23:00:00Z");
  assertEquals(resForcado.datasIncompletasAteTeto, []);
  assertEquals(saude12.paraJson().pardig.status, "parcial");
  assertEquals(saude12.paraJson().weathernext_3.status, "falha");

  const prevForcado = await descomprimirJsonGzip<ArquivoDiarioPrevisoesR2>(
    r2Forcado.obterObjeto(
      "aresta-clima-historico",
      "v1/previsoes/ano=2026/mes=12/dia=18/previsoes_2026-12-18.json.gz",
    )!.corpo,
  );
  assertEquals(prevForcado.weathernext_completo, false);
  const obsForcado = await descomprimirJsonGzip<ArquivoDiarioObservacoesR2>(
    r2Forcado.obterObjeto(
      "aresta-clima-historico",
      "v1/observacoes/ano=2026/mes=12/dia=18/observacoes_2026-12-18.json.gz",
    )!.corpo,
  );
  assertEquals(obsForcado.pardig_completo, false);
});

Deno.test("arquivador_datalake_r2: não purga quando R2 falha e purga excedente > 7 dias sem carregar payloads em RAM com erro crítico no Sentry", async () => {
  const r2 = new PublicadorR2Fake();
  r2.falharNaChave(
    "v1/observacoes/ano=2026/mes=12/dia=12/observacoes_2026-12-12.json.gz",
    "R2 HTTP 503",
  );
  const sentry = new RelatorSentryFake();
  const datasCarregadas: string[] = [];
  const datasRemovidas: string[] = [];
  const agora = new Date("2026-12-19T13:00:00.000Z");
  const saude = new RegistroSaudeFontes(() => agora);

  const pendentes = [
    "2026-12-10",
    "2026-12-11",
    "2026-12-12",
    "2026-12-13",
    "2026-12-14",
    "2026-12-15",
    "2026-12-16",
    "2026-12-17",
    "2026-12-18",
  ];

  const res = await arquivarDiasPendentesDataLakeR2({
    agora,
    bucketHistorico: "aresta-clima-historico",
    ultimaDataArquivadaUtc: null,
    ultimoQuadroPardigUtc: "2026-12-18T23:45:00.000Z",
    ultimoInitWeatherNextUtc: "2026-12-18T23:00:00Z",
    datasIncompletasAteTeto: ["2026-12-10"],
    listarDatasPendentes: () => Promise.resolve(pendentes),
    carregarDia: (d) => {
      datasCarregadas.push(d);
      return Promise.resolve(criarDiaBuffer(d, true, 24));
    },
    removerDatas: (ds) => {
      datasRemovidas.push(...ds);
      return Promise.resolve();
    },
    publicadorR2: r2,
    guardaOrcamento: new GuardaOrcamentoExecucao(),
    saude,
    relatorSentry: sentry,
    dsnSentry: "https://pub@o1.ingest.sentry.io/1",
  });

  assert(!datasCarregadas.includes("2026-12-10"));
  assert(!datasCarregadas.includes("2026-12-11"));
  assertEquals(res.datasDescartadasPorTeto7Dias, ["2026-12-10", "2026-12-11"]);
  assert(!res.datasIncompletasAteTeto.includes("2026-12-10"));
  assert(datasRemovidas.includes("2026-12-10"));
  assert(datasRemovidas.includes("2026-12-11"));
  assert(!datasRemovidas.includes("2026-12-12"));
  assertEquals(saude.paraJson().arquivamento_r2_historico.status, "falha");
  assert(sentry.eventos.some((e) => e.nivel === "error" && e.mensagem.includes("7 dias")));
});

Deno.test("arquivador_datalake_r2: compressao gzip em streaming de dia sintetico real (32 picos x 8 modelos, ~4.8M valores arredondados) mantem heap <= 128 MB e integridade JSON", async () => {
  const criarVetor = (tam: number, base: number): (number | null)[] => {
    const out: (number | null)[] = new Array(tam);
    for (let i = 0; i < tam; i++) {
      out[i] = i % 19 === 0 ? null : Math.round((base + (i % 10) * 0.1) * 100) / 100;
    }
    return out;
  };

  const criarSerieSintetica = (
    fonteId: string,
    horizonte: number,
    comEnsemble: boolean,
  ): SeriePrevisaoHistoricoR2 => ({
    fonte_id: fonteId,
    nome_fonte: fonteId,
    coletado_em: "2026-12-18T12:00:00.000Z",
    rodada_modelo_utc: comEnsemble ? "2026-12-18T00:00:00Z" : "",
    inicio_utc: "2026-12-18T01:00:00Z",
    passo_horas: 1,
    horizonte_horas: horizonte,
    resolucao_nativa_horas: 1,
    temp_c: criarVetor(horizonte, 22.5),
    ponto_orvalho_c: criarVetor(horizonte, 16.2),
    chuva_mm: criarVetor(horizonte, 0.2),
    vento_kmh: criarVetor(horizonte, 11.4),
    vento_dir_graus: criarVetor(horizonte, 110.5),
    cobertura_nuvens_pct: criarVetor(horizonte, 50.0),
    nuvens_baixas_pct: criarVetor(horizonte, 20.0),
    radiacao_solar_wm2: criarVetor(horizonte, 350.0),
    radiacao_solar_direta_wm2: criarVetor(horizonte, 250.0),
    pressao_nivel_mar_hpa: criarVetor(horizonte, 1013.2),
    ...(comEnsemble
      ? {
        temp_p10_c: criarVetor(horizonte, 20.1),
        temp_p50_c: criarVetor(horizonte, 22.4),
        temp_p90_c: criarVetor(horizonte, 24.8),
        chuva_p10_mm: criarVetor(horizonte, 0),
        chuva_p25_mm: criarVetor(horizonte, 0.1),
        chuva_p50_mm: criarVetor(horizonte, 0.2),
        chuva_p75_mm: criarVetor(horizonte, 0.5),
        chuva_p90_mm: criarVetor(horizonte, 1.2),
        chuva_imerg_mm: criarVetor(horizonte, 0.15),
        chuva_imerg_p50_mm: criarVetor(horizonte, 0.1),
        chuva_imerg_p90_mm: criarVetor(horizonte, 0.9),
        vento_p90_kmh: criarVetor(horizonte, 18.2),
      }
      : {
        umidade_pct: criarVetor(horizonte, 70),
        prob_chuva_pct: criarVetor(horizonte, 30),
        rajada_kmh: criarVetor(horizonte, 16.5),
        codigo_wmo: criarVetor(horizonte, 3),
      }),
  });

  const picos = Array.from({ length: 32 }, (_, i) => ({
    pico_id: `br_mg_pico_${String(i).padStart(2, "0")}`,
    latitude: -19.3 - i * 0.1,
    longitude: -43.6 - i * 0.1,
    altitude_m: 1000 + i * 10,
  }));
  const montarMapa = (serie: SeriePrevisaoHistoricoR2) =>
    Object.fromEntries(picos.map((p) => [p.pico_id, serie]));

  const serieWn360 = criarSerieSintetica("weathernext_3", 360, true);
  const serieWn48 = criarSerieSintetica("weathernext_3", 48, true);
  const serieOm360 = criarSerieSintetica("open_meteo_ecmwf_ifs", 360, false);
  const serieOm384 = criarSerieSintetica("open_meteo_gfs", 384, false);
  const serieOm240 = criarSerieSintetica("open_meteo_gem", 240, false);
  const serieOm180 = criarSerieSintetica("open_meteo_icon", 180, false);
  const serieOm168 = criarSerieSintetica("open_meteo_ukmo", 168, false);
  const serieMet220 = criarSerieSintetica("met_norway", 220, false);

  const rodadas: RodadaPrevisaoPicoR2[] = [];
  for (let h = 0; h < 24; h++) {
    rodadas.push({
      coletado_em: `2026-12-18T${String(h).padStart(2, "0")}:13:00Z`,
      fonte_id: "weathernext_3",
      previsoes_por_pico: montarMapa(h % 6 === 0 ? serieWn360 : serieWn48),
    });
  }
  for (let ciclo = 0; ciclo < 4; ciclo++) {
    for (const s of [serieOm360, serieOm360, serieOm384, serieOm180, serieOm168, serieMet220]) {
      rodadas.push({
        coletado_em: `2026-12-18T${String(ciclo * 6).padStart(2, "0")}:03:00Z`,
        fonte_id: s.fonte_id,
        previsoes_por_pico: montarMapa(s),
      });
    }
  }
  for (let ciclo = 0; ciclo < 2; ciclo++) {
    rodadas.push({
      coletado_em: `2026-12-18T${String(ciclo * 12).padStart(2, "0")}:53:00Z`,
      fonte_id: "open_meteo_gem",
      previsoes_por_pico: montarMapa(serieOm240),
    });
  }

  const arquivo: ArquivoDiarioPrevisoesR2 = {
    versao_schema: 1,
    data_utc: "2026-12-18",
    gerado_em: "2026-12-19T08:03:00.000Z",
    weathernext_completo: true,
    picos_coordenadas: picos,
    rodadas,
  };

  const heapAntes = Deno.memoryUsage().heapUsed;
  const comprimido = await comprimirArquivoDiarioGzipStreaming(arquivo);
  const heapDepois = Deno.memoryUsage().heapUsed;
  const deltaHeapMb = Math.max(0, (heapDepois - heapAntes) / (1024 * 1024));

  assert(comprimido.byteLength > 1000);
  assert(
    deltaHeapMb <= 128,
    `Delta de heap excedeu teto de 128 MB: ${deltaHeapMb.toFixed(1)} MB`,
  );

  const decodificado = await descomprimirJsonGzip<ArquivoDiarioPrevisoesR2>(comprimido);
  assertEquals(decodificado.versao_schema, 1);
  assertEquals(decodificado.data_utc, "2026-12-18");
  assertEquals(decodificado.weathernext_completo, true);
  assertEquals(decodificado.picos_coordenadas.length, 32);
  assertEquals(decodificado.rodadas.length, rodadas.length);
});
