// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals } from "@std/assert";
import {
  agruparRegioesSinoticas,
  arredondar,
  calcularAreaAssinada,
  calcularCentroideAnel,
  extrairContornosMarchingSquares,
  pontoEmPoligono,
  simplificarAnelUniforme,
  suavizarChaikin,
} from "./geometria_contornos.ts";
import type { ParLonLat } from "./tipos_clima.ts";

Deno.test("geometria_contornos: agruparRegioesSinoticas une picos próximos e separa regiões distantes respeitando limites geográficos", () => {
  const regioes = agruparRegioesSinoticas([
    { id: "cipo", latitude: -19.34, longitude: -43.62 },
    { id: "ouro_preto", latitude: -20.38, longitude: -43.5 },
    { id: "manaus", latitude: -3.1, longitude: -60.0 },
  ]);

  assertEquals(regioes.length, 2);
  assertEquals(regioes[0].minLat < -20.38 && regioes[0].maxLat > -19.34, true);
  assertEquals(regioes[1].minLon < -60.0 && regioes[1].maxLon > -60.0, true);
});

Deno.test("geometria_contornos: extrairContornosMarchingSquares gera anéis fechados incluindo células de sela ambíguas (5 e 10)", () => {
  const lats = [0, 1, 2, 3, 4];
  const lons = [0, 1, 2, 3, 4];
  const campoIsolado = [
    [0, 0, 0, 0, 0],
    [0, 5, 5, 0, 0],
    [0, 5, 5, 0, 0],
    [0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0],
  ];
  const aneis = extrairContornosMarchingSquares(campoIsolado, lats, lons, 2.5);
  assertEquals(aneis.length, 1);
  assertEquals(aneis[0].length >= 4, true);
  assertEquals(pontoEmPoligono(1.5, 1.5, aneis[0]), true);
  assertEquals(pontoEmPoligono(3.8, 3.8, aneis[0]), false);

  // Casos ambíguos de sela (mask 5 e mask 10) com média >= limiar e < limiar
  const campoSelaAlta = [
    [0, 0, 0, 0, 0],
    [0, 10, 0, 10, 0],
    [0, 0, 10, 0, 0],
    [0, 10, 0, 10, 0],
    [0, 0, 0, 0, 0],
  ];
  const aneisSelaAlta = extrairContornosMarchingSquares(campoSelaAlta, lats, lons, 3.0);
  assertEquals(aneisSelaAlta.length >= 1, true);

  const aneisSelaBaixa = extrairContornosMarchingSquares(campoSelaAlta, lats, lons, 6.0);
  assertEquals(aneisSelaBaixa.length >= 1, true);
});

Deno.test("geometria_contornos: suavizarChaikin, simplificarAnelUniforme, area, centroide, pontoEmPoligono e arredondar", () => {
  const quadrado: ParLonLat[] = [
    [0, 0],
    [2, 0],
    [2, 2],
    [0, 2],
  ];

  assertEquals(Math.abs(calcularAreaAssinada(quadrado)), 4);
  assertEquals(calcularCentroideAnel(quadrado), [1, 1]);
  assertEquals(pontoEmPoligono(1, 1, quadrado), true);
  assertEquals(pontoEmPoligono(3, 1, quadrado), false);

  const suavizado = suavizarChaikin(quadrado, 2);
  assertEquals(suavizado.length, quadrado.length * 4);

  const preservado = simplificarAnelUniforme(quadrado, 10);
  assertEquals(preservado.length, 4);
  const simplificado = simplificarAnelUniforme(suavizado, 6);
  assertEquals(simplificado.length, 6);

  assertEquals(arredondar(1.23456, 3), 1.235);
  assertEquals(arredondar(-19.9191, 2), -19.92);
});
