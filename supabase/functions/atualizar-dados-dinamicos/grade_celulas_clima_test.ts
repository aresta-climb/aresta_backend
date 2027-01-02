// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertThrows } from "@std/assert";
import {
  arredondarNaGrade,
  deduplicarPontosPorGrade,
  gerarChaveCelula,
  GRADES_CATALOGO_DATALAKE_V2,
} from "./grade_celulas_clima.ts";

Deno.test("grade_celulas_clima: arredondarNaGrade arredonda no passo nativo, elimina -0 e coincide com floor(v/p + 0.5)*p", () => {
  assertEquals(arredondarNaGrade(-20.34, 0.09), -20.34);
  assertEquals(arredondarNaGrade(-20.31, 0.09), -20.34);
  assertEquals(arredondarNaGrade(-20.29, 0.09), -20.25);
  assertEquals(arredondarNaGrade(-20.34, 0.25), -20.25);
  assertEquals(arredondarNaGrade(-20.38, 0.25), -20.5);
  assertEquals(arredondarNaGrade(-20.31, 0.125), -20.25);
  assertEquals(arredondarNaGrade(-20.37, 0.125), -20.375);

  const zeroNegativo = arredondarNaGrade(-0.01, 0.09);
  assertEquals(Object.is(zeroNegativo, -0), false);
  assertEquals(zeroNegativo, 0);

  assertThrows(() => arredondarNaGrade(-20, 0));
  assertThrows(() => arredondarNaGrade(Number.NaN, 0.1));
});

Deno.test("grade_celulas_clima: gerarChaveCelula e GRADES_CATALOGO_DATALAKE_V2 preservam chaves canônicas dos 8 modelos históricos v2", () => {
  assertEquals(GRADES_CATALOGO_DATALAKE_V2, {
    open_meteo_ecmwf_ifs: 0.09,
    open_meteo_ecmwf_aifs: 0.25,
    open_meteo_gfs: 0.125,
    open_meteo_icon: 0.125,
    open_meteo_ukmo: 0.09,
    open_meteo_gem: 0.15,
    met_norway: 0.09,
    weathernext_3: 0.10,
  });
  assertEquals(
    gerarChaveCelula(0.09, -20.31, -43.55),
    "g0.09:-20.340,-43.560",
  );
  assertEquals(
    gerarChaveCelula(0.1, -19.34, -43.62),
    "g0.1:-19.300,-43.600",
  );
  assertEquals(
    gerarChaveCelula(0.125, -20.37, -43.49),
    "g0.125:-20.375,-43.500",
  );
  assertEquals(
    gerarChaveCelula(0.25, -0.01, -0.02),
    "g0.25:0.000,0.000",
  );
});

Deno.test("grade_celulas_clima: deduplicarPontosPorGrade agrupa vizinhos e segrega células públicas de células exclusivas de calibração", () => {
  const picosPublicos = [
    { id: "br_mg_ouro_preto_a", latitude: -20.385, longitude: -43.503 },
    { id: "br_mg_ouro_preto_b", latitude: -20.391, longitude: -43.508 },
  ];
  const pontosCalibracao = [
    { id: "cal_mg_mariana_perto", latitude: -20.31, longitude: -43.43 },
    { id: "cal_am_presidente_figueiredo", latitude: -2.048, longitude: -60.018 },
  ];

  const apenasPublicos = deduplicarPontosPorGrade({
    picosPublicos,
    passoGraus: 0.09,
  });
  assertEquals(apenasPublicos.celulasPublicas.length, 1);
  assertEquals(apenasPublicos.celulasExclusivasCalibracao.length, 0);

  const fino = deduplicarPontosPorGrade({
    picosPublicos,
    pontosCalibracao: [
      ...pontosCalibracao,
      { id: "cal_am_vizinho_mesma_celula", latitude: -2.05, longitude: -60.02 },
    ],
    passoGraus: 0.09,
  });
  assertEquals(fino.celulasPublicas.length, 1);
  assertEquals(fino.celulasExclusivasCalibracao.length, 2);
  assertEquals(
    fino.mapaPicoParaCelula["br_mg_ouro_preto_a"],
    fino.mapaPicoParaCelula["br_mg_ouro_preto_b"],
  );
  assertEquals(fino.mapaEscopoCalibracao["cal_mg_mariana_perto"], "calibracao");
  assertEquals(
    fino.mapaEscopoCalibracao["cal_am_presidente_figueiredo"],
    "calibracao",
  );

  const largo = deduplicarPontosPorGrade({
    picosPublicos,
    pontosCalibracao: [
      { id: "cal_mg_ouro_preto_melo", latitude: -20.407, longitude: -43.49 },
      { id: "cal_am_presidente_figueiredo", latitude: -2.048, longitude: -60.018 },
    ],
    passoGraus: 0.25,
  });
  assertEquals(largo.celulasPublicas.length, 1);
  assertEquals(largo.celulasExclusivasCalibracao.length, 1);
  assertEquals(largo.celulasTodas.length, 2);
  assertEquals(largo.mapaEscopoCalibracao["cal_mg_ouro_preto_melo"], "publico");
  assertEquals(
    largo.mapaEscopoCalibracao["cal_am_presidente_figueiredo"],
    "calibracao",
  );
  assertEquals(
    largo.mapaCalibracaoParaCelula["cal_mg_ouro_preto_melo"],
    largo.mapaPicoParaCelula["br_mg_ouro_preto_a"],
  );
  const chavesPub = new Set(largo.celulasPublicas.map((c) => c.celulaId));
  for (const cal of largo.celulasExclusivasCalibracao) {
    assertEquals(chavesPub.has(cal.celulaId), false);
  }
});
