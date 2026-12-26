// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertNotStrictEquals, assertThrows } from "@std/assert";
import type { SerieCelulaPrevisaoR2 } from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import {
  aplicarAjusteAltitudeSrtmNaSerie,
  arredondarNaGrade,
  deduplicarPontosPorGrade,
  gerarChaveCelula,
  GRADIENTE_ATMOSFERICO_C_POR_M,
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

Deno.test("grade_celulas_clima: gerarChaveCelula produz formato canônico g{passo}:{lat},{lon} com 3 casas", () => {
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
    // Compartilha célula 0.25° com Ouro Preto, mas cai em célula exclusiva em 0.09°
    { id: "cal_mg_mariana_perto", latitude: -20.31, longitude: -43.43 },
    // Completamente distante: exclusiva em todas as grades
    { id: "cal_am_presidente_figueiredo", latitude: -2.048, longitude: -60.018 },
  ];

  // Grade fina 0.09° (sem pontosCalibracao opcional + dois pontos privados na mesma célula exclusiva)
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

  // Grade larga 0.25°: Mariana (-20.31 -> -20.25, -43.43 -> -43.50) coincide com Ouro Preto (-20.385 -> -20.50)?
  // Vamos usar um ponto exatamente dentro da mesma célula 0.25° de Ouro Preto (-20.385 -> -20.50, -43.503 -> -43.50)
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
  // Nenhuma célula pública aparece em celulasExclusivasCalibracao
  const chavesPub = new Set(largo.celulasPublicas.map((c) => c.celulaId));
  for (const cal of largo.celulasExclusivasCalibracao) {
    assertEquals(chavesPub.has(cal.celulaId), false);
  }
});

Deno.test("grade_celulas_clima: aplicarAjusteAltitudeSrtmNaSerie ajusta temperatura/orvalho mantendo ponto_orvalho <= temp sem mutar entrada", () => {
  assertEquals(GRADIENTE_ATMOSFERICO_C_POR_M, -0.0065);
  const serieBruta: SerieCelulaPrevisaoR2 = {
    fonte_id: "open_meteo_ecmwf_ifs",
    nome_fonte: "ECMWF IFS 9 km",
    coletado_em: "2026-12-26T00:00:00Z",
    rodada_modelo_utc: "",
    inicio_utc: "2026-12-26T00:00:00Z",
    passo_horas: 1,
    horizonte_horas: 3,
    resolucao_nativa_horas: 3,
    latitude_celula: -20.34,
    longitude_celula: -43.56,
    altitude_modelo_m: 1000,
    temp_c: [20.0, null, 18.0],
    ponto_orvalho_c: [19.5, 14.0, 18.4], // última hora simula orvalho levemente > temp para validar clamp <= temp
    chuva_mm: [0.0, 1.2, 0.0],
  };

  // Pico mais alto (+400m => -2.6 °C)
  const ajustadaAlta = aplicarAjusteAltitudeSrtmNaSerie(serieBruta, 1400);
  assertNotStrictEquals(ajustadaAlta, serieBruta);
  assertEquals(ajustadaAlta.temp_c, [17.4, null, 15.4]);
  assertEquals(ajustadaAlta.ponto_orvalho_c, [16.9, 11.4, 15.4]);
  // Entrada bruta permanece intacta
  assertEquals(serieBruta.temp_c, [20.0, null, 18.0]);
  assertEquals(serieBruta.ponto_orvalho_c, [19.5, 14.0, 18.4]);

  // Pico mais baixo (-200m => +1.3 °C)
  const ajustadaBaixa = aplicarAjusteAltitudeSrtmNaSerie(serieBruta, 800);
  assertEquals(ajustadaBaixa.temp_c, [21.3, null, 19.3]);
  assertEquals(ajustadaBaixa.ponto_orvalho_c, [20.8, 15.3, 19.3]);

  // Sem altitude SRTM do pico, sem altitude_modelo_m, delta zero ou vetores omitidos/nulos
  const semAltPico = aplicarAjusteAltitudeSrtmNaSerie(serieBruta, null);
  assertEquals(semAltPico.temp_c, [20.0, null, 18.0]);
  assertEquals(semAltPico.ponto_orvalho_c, [19.5, 14.0, 18.4]);

  const mesmaAltitude = aplicarAjusteAltitudeSrtmNaSerie(serieBruta, 1000);
  assertEquals(mesmaAltitude, serieBruta);

  const serieSemVetores: SerieCelulaPrevisaoR2 = {
    ...serieBruta,
    temp_c: undefined,
    ponto_orvalho_c: [null, 12.0],
  };
  const ajustadaSemTemp = aplicarAjusteAltitudeSrtmNaSerie(serieSemVetores, 1400);
  assertEquals(ajustadaSemTemp.temp_c, undefined);
  assertEquals(ajustadaSemTemp.ponto_orvalho_c, [null, 9.4]);

  const serieSoTemp: SerieCelulaPrevisaoR2 = {
    ...serieBruta,
    ponto_orvalho_c: undefined,
  };
  const ajustadaSoTemp = aplicarAjusteAltitudeSrtmNaSerie(serieSoTemp, 1400);
  assertEquals(ajustadaSoTemp.ponto_orvalho_c, undefined);
  assertEquals(ajustadaSoTemp.temp_c, [17.4, null, 15.4]);

  const serieSemAltModelo: SerieCelulaPrevisaoR2 = {
    ...serieBruta,
    altitude_modelo_m: null,
  };
  const semAltModelo = aplicarAjusteAltitudeSrtmNaSerie(serieSemAltModelo, 1400);
  assertEquals(semAltModelo.temp_c, [20.0, null, 18.0]);
});
