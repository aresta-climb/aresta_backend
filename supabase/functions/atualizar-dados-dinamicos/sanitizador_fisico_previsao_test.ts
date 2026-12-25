// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals } from "@std/assert";
import type { SeriePrevisaoHistoricoR2 } from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import {
  AcumuladorAnomaliasFisicas,
  sanitizarSerieParaFronteiraPublica,
  sanitizarValorChuvaMm,
  sanitizarVetorFloatPublico,
  sanitizarVetorWmoPublico,
} from "./sanitizador_fisico_previsao.ts";

Deno.test("sanitizador_fisico_previsao: aplica clamp para +0 em ruído numérico pequeno sem registrar anomalia grosseira", () => {
  const acumulador = new AcumuladorAnomaliasFisicas();
  const ctx = {
    acumulador,
    fonteId: "open_meteo_ecmwf_aifs",
    picoId: "br_mg_araxa_bocaina_boulders",
  };

  // Chuva: [-0.5, 0) -> +0 (inclui caso real -0.02 do ECMWF AIFS e -0)
  const chuvas = sanitizarVetorFloatPublico(
    "chuva_mm",
    [-0.02, -0.5, -0, 0, 1.25, null, Number.NaN, Number.POSITIVE_INFINITY],
    8,
    ctx,
  );
  assertEquals(chuvas, [0, 0, 0, 0, 1.25, null, null, null]);
  assert(Object.is(chuvas![0], 0));
  assert(Object.is(chuvas![2], 0));
  assertEquals(sanitizarValorChuvaMm(-0.02, ctx), 0);
  assertEquals(sanitizarValorChuvaMm(0, ctx), 0);
  assertEquals(sanitizarValorChuvaMm(null, ctx), null);
  assertEquals(sanitizarValorChuvaMm(undefined, ctx), null);

  // Vento / rajada: [-1.0, 0) -> 0
  assertEquals(
    sanitizarVetorFloatPublico("vento_kmh", [-0.4, -1.0, 12.5], 3, ctx),
    [0, 0, 12.5],
  );
  assertEquals(
    sanitizarVetorFloatPublico("rajada_kmh", [-0.99, 25.0], 2, ctx),
    [0, 25.0],
  );

  // Radiação solar: [-5.0, 0) -> 0
  assertEquals(
    sanitizarVetorFloatPublico("radiacao_solar_wm2", [-1.5, -5.0, 820], 3, ctx),
    [0, 0, 820],
  );

  // Índice UV: [-0.5, 0) -> 0
  assertEquals(
    sanitizarVetorFloatPublico("indice_uv", [-0.1, -0.5, 7.2], 3, ctx),
    [0, 0, 7.2],
  );
  assertEquals(
    sanitizarVetorFloatPublico("indice_uv_ceu_limpo", [-0.25, 8.1], 2, ctx),
    [0, 8.1],
  );

  // Percentuais: [-2.0, 0) -> 0 e (100, 102] -> 100
  assertEquals(
    sanitizarVetorFloatPublico("umidade_pct", [-2.0, -0.1, 55, 100.8, 102.0], 5, ctx),
    [0, 0, 55, 100, 100],
  );
  assertEquals(
    sanitizarVetorFloatPublico("prob_chuva_pct", [-0.5, 101.2], 2, ctx),
    [0, 100],
  );
  assertEquals(
    sanitizarVetorFloatPublico("neblina_pct", [-1.5, 100.5], 2, ctx),
    [0, 100],
  );

  // Direção angular: preserva [0, 360] (incluindo 360) e normaliza [-360, 720]
  assertEquals(
    sanitizarVetorFloatPublico("vento_dir_graus", [-10, -360, 0, 360, 370, 720], 6, ctx),
    [350, 0, 0, 360, 10, 0],
  );

  // Temperaturas negativas permanecem intactas (inclusive -0 vira +0)
  assertEquals(
    sanitizarVetorFloatPublico("temp_c", [-12.5, -0, 28.4, null], 4, ctx),
    [-12.5, 0, 28.4, null],
  );
  assertEquals(
    sanitizarVetorFloatPublico("ponto_orvalho_c", [-15.2, 14.0], 2, ctx),
    [-15.2, 14.0],
  );

  // WMO válido (0..99) e ausência explícita (-1 / null)
  assertEquals(
    sanitizarVetorWmoPublico([0, 61.9, 99, -1, null, Number.NaN], 6, ctx),
    [0, 61, 99, null, null, null],
  );

  // Vetor vazio ou ausente permanece undefined
  assertEquals(sanitizarVetorFloatPublico("chuva_mm", undefined, 5, ctx), undefined);
  assertEquals(sanitizarVetorFloatPublico("chuva_mm", [], 5, ctx), undefined);
  assertEquals(sanitizarVetorWmoPublico(undefined, 5, ctx), undefined);
  assertEquals(sanitizarVetorWmoPublico([], 5, ctx), undefined);

  assertEquals(acumulador.listarResumos(), []);
});

Deno.test("sanitizador_fisico_previsao: converte valores grosseiramente inválidos em ausência explícita e agrega anomalias por fonte e variável", () => {
  const acumulador = new AcumuladorAnomaliasFisicas();
  const ctxA = {
    acumulador,
    fonteId: "open_meteo_ecmwf_aifs",
    picoId: "br_mg_araxa",
  };
  const ctxB = {
    acumulador,
    fonteId: "open_meteo_ecmwf_aifs",
    picoId: "br_mg_cipo",
  };

  assertEquals(sanitizarValorChuvaMm(-999, ctxA), null);
  assertEquals(sanitizarValorChuvaMm(-0.51, ctxB), null);
  assertEquals(
    sanitizarVetorFloatPublico("vento_kmh", [-1.5, 10], 2, ctxA),
    [null, 10],
  );
  assertEquals(
    sanitizarVetorFloatPublico("radiacao_solar_wm2", [-5.1, 300], 2, ctxA),
    [null, 300],
  );
  assertEquals(
    sanitizarVetorFloatPublico("umidade_pct", [-2.1, 102.1, 50], 3, ctxA),
    [null, null, 50],
  );
  assertEquals(
    sanitizarVetorFloatPublico("vento_dir_graus", [-361, 721, 90], 3, ctxA),
    [null, null, 90],
  );
  assertEquals(
    sanitizarVetorWmoPublico([-2, 100, 250, 3], 4, ctxA),
    [null, null, null, 3],
  );

  // Anomalia sem contexto/acumulador ainda retorna ausência sem falhar
  assertEquals(sanitizarValorChuvaMm(-999), null);
  assertEquals(sanitizarVetorWmoPublico([150], 1), [null]);

  const resumos = acumulador.listarResumos();
  assertEquals(resumos.map((r) => `${r.fonteId}:${r.variavel}`), [
    "open_meteo_ecmwf_aifs:chuva_mm",
    "open_meteo_ecmwf_aifs:codigo_wmo",
    "open_meteo_ecmwf_aifs:radiacao_solar_wm2",
    "open_meteo_ecmwf_aifs:umidade_pct",
    "open_meteo_ecmwf_aifs:vento_dir_graus",
    "open_meteo_ecmwf_aifs:vento_kmh",
  ]);

  const anomaliaChuva = resumos[0];
  assertEquals(anomaliaChuva.ocorrencias, 2);
  assertEquals(anomaliaChuva.menorValor, -999);
  assertEquals(anomaliaChuva.maiorValor, -0.51);
  assertEquals(anomaliaChuva.picosAmostra, ["br_mg_araxa", "br_mg_cipo"]);

  const anomaliaWmo = resumos[1];
  assertEquals(anomaliaWmo.ocorrencias, 3);
  assertEquals(anomaliaWmo.menorValor, -2);
  assertEquals(anomaliaWmo.maiorValor, 250);
});

Deno.test("sanitizador_fisico_previsao: limita picosAmostra a 10 picos únicos ordenados e ordena múltiplas fontes deterministicamente", () => {
  const acumulador = new AcumuladorAnomaliasFisicas();
  for (let i = 12; i >= 1; i--) {
    acumulador.registrar(
      "open_meteo_gfs",
      "chuva_mm",
      -10 - i,
      `pico_${String(i).padStart(2, "0")}`,
    );
  }
  acumulador.registrar("met_norway", "umidade_pct", 150);
  acumulador.registrar("met_norway", "umidade_pct", -50);

  const resumos = acumulador.listarResumos();
  assertEquals(resumos.length, 2);
  assertEquals(resumos[0].fonteId, "met_norway");
  assertEquals(resumos[0].ocorrencias, 2);
  assertEquals(resumos[0].menorValor, -50);
  assertEquals(resumos[0].maiorValor, 150);
  assertEquals(resumos[0].picosAmostra, []);

  assertEquals(resumos[1].fonteId, "open_meteo_gfs");
  assertEquals(resumos[1].ocorrencias, 12);
  assertEquals(resumos[1].picosAmostra.length, 10);
  assertEquals(resumos[1].picosAmostra[0], "pico_01");
  assertEquals(resumos[1].picosAmostra[9], "pico_10");
});

Deno.test("sanitizador_fisico_previsao: sanitizarSerieParaFronteiraPublica não muta série original do Data Lake e recorta no limite", () => {
  const acumulador = new AcumuladorAnomaliasFisicas();
  const serieOriginal: SeriePrevisaoHistoricoR2 = {
    fonte_id: "open_meteo_ecmwf_aifs",
    nome_fonte: "ECMWF AIFS 0.25°",
    coletado_em: "2026-12-25T10:13:01.484Z",
    rodada_modelo_utc: "",
    inicio_utc: "2026-12-25T10:00:00Z",
    passo_horas: 1,
    horizonte_horas: 4,
    resolucao_nativa_horas: 6,
    temp_c: [-2.0, 15.0, 20.0, 25.0],
    chuva_mm: [-0.02, -999, 1.5, 2.0],
    umidade_pct: [101.0, 50.0, 60.0, 70.0],
    codigo_wmo: [1, 150, 61, 0],
    cobertura_nuvens_pct: [10, 20, 30, 40],
  };

  const publica = sanitizarSerieParaFronteiraPublica(serieOriginal, 3, {
    acumulador,
    picoId: "br_mg_araxa_bocaina_boulders",
  });

  // Série original (Data Lake) intacta
  assertEquals(serieOriginal.horizonte_horas, 4);
  assertEquals(serieOriginal.chuva_mm, [-0.02, -999, 1.5, 2.0]);
  assertEquals(serieOriginal.umidade_pct, [101.0, 50.0, 60.0, 70.0]);
  assertEquals(serieOriginal.codigo_wmo, [1, 150, 61, 0]);
  assertEquals(serieOriginal.cobertura_nuvens_pct, [10, 20, 30, 40]);

  // Cópia pública recortada, sanitizada e sem campos privados do Data Lake
  assertEquals(publica.horizonte_horas, 3);
  assertEquals(publica.temp_c, [-2.0, 15.0, 20.0]);
  assertEquals(publica.chuva_mm, [0, null, 1.5]);
  assertEquals(publica.umidade_pct, [100, 50.0, 60.0]);
  assertEquals(publica.codigo_wmo, [1, null, 61]);
  assertEquals(publica.cobertura_nuvens_pct, undefined);

  assertEquals(acumulador.listarResumos().map((r) => r.variavel), [
    "chuva_mm",
    "codigo_wmo",
  ]);
});
