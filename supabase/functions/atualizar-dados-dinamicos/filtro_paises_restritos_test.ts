// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertThrows } from "@std/assert";
import {
  arredondarGradeWeathernext,
  chaveCelulaGrade0p1,
  deduplicarCelulasGrade0p1,
  ehPicoEmPaisRestrito,
  filtrarPicosElegiveisWeatherNext,
  montarLiteralMultipoint,
} from "./filtro_paises_restritos.ts";

Deno.test("filtro_paises_restritos: bloqueia picos por prefixo ISO case-insensitive e por caixas geográficas conservadoras", () => {
  // Picos no Brasil e em regiões permitidas passam intactos
  assertEquals(
    ehPicoEmPaisRestrito({ id: "br_mg_serra_do_cipo", latitude: -19.34, longitude: -43.62 }),
    false,
  );
  assertEquals(
    ehPicoEmPaisRestrito({ id: "us_ca_yosemite", latitude: 37.74, longitude: -119.59 }),
    false,
  );

  // Camada 1: prefixos ISO restritos (inclusive maiúsculas e espaços) mesmo com coordenada no Brasil
  for (const prefixo of ["jp_", "KR_", " id_", "cu_", "ir_", "kp_"]) {
    assertEquals(
      ehPicoEmPaisRestrito({ id: `${prefixo}pico_teste`, latitude: -20.0, longitude: -44.0 }),
      true,
    );
  }

  // Camada 2: caixas geográficas conservadoras (JP, KR/KP, ID, CU, IR, Crimeia/Donetsk/Luhansk)
  const restritosPorCoordenada = [
    { id: "pico_toquio", latitude: 35.68, longitude: 139.76 }, // JP
    { id: "pico_seul", latitude: 37.56, longitude: 126.97 }, // KR/KP
    { id: "pico_bali", latitude: -8.4, longitude: 115.18 }, // ID
    { id: "pico_vinales", latitude: 22.61, longitude: -83.71 }, // CU
    { id: "pico_teera", latitude: 35.68, longitude: 51.39 }, // IR
    { id: "pico_crimeia", latitude: 45.0, longitude: 34.1 }, // Crimeia/Donetsk/Luhansk
  ];
  for (const pico of restritosPorCoordenada) {
    assertEquals(ehPicoEmPaisRestrito(pico), true, `Esperado restrito: ${pico.id}`);
  }

  const filtrados = filtrarPicosElegiveisWeatherNext([
    { id: "br_rj_urca", latitude: -22.95, longitude: -43.16 },
    { id: "jp_mizugaki", latitude: 35.89, longitude: 138.59 },
    { id: "pico_bali", latitude: -8.4, longitude: 115.18 },
    { id: "br_mg_cipo", latitude: -19.34, longitude: -43.62 },
  ]);
  assertEquals(filtrados.map((p) => p.id), ["br_rj_urca", "br_mg_cipo"]);
});

Deno.test("filtro_paises_restritos: deduplica picos na mesma célula 0.1° e constrói literal MULTIPOINT validado", () => {
  assertEquals(arredondarGradeWeathernext(-19.34), -19.3);
  assertEquals(arredondarGradeWeathernext(-0.04), 0); // evita -0
  assertEquals(chaveCelulaGrade0p1(-19.34, -43.62), "-19.3,-43.6");

  const mapa = deduplicarCelulasGrade0p1([
    { id: "br_mg_cipo_b", latitude: -19.34, longitude: -43.62 },
    { id: "br_mg_cipo_a", latitude: -19.31, longitude: -43.58 }, // mesma célula -19.3,-43.6
    { id: "br_rj_urca", latitude: -22.95, longitude: -43.16 },
  ]);

  assertEquals(mapa.celulas.length, 2);
  assertEquals(mapa.celulas[0], { chave: "-22.9,-43.2", lat: -22.9, lon: -43.2 });
  assertEquals(mapa.celulas[1], { chave: "-19.3,-43.6", lat: -19.3, lon: -43.6 });
  assertEquals(mapa.picosPorCelula.get("-19.3,-43.6"), ["br_mg_cipo_a", "br_mg_cipo_b"]);
  assertEquals(mapa.picosPorCelula.get("-22.9,-43.2"), ["br_rj_urca"]);

  assertEquals(
    montarLiteralMultipoint(mapa.celulas),
    "MULTIPOINT(-43.2 -22.9, -43.6 -19.3)",
  );

  // Fail-Fast para lista vazia ou coordenadas não finitas / fora dos limites
  assertThrows(() => montarLiteralMultipoint([]));
  assertThrows(() => montarLiteralMultipoint([{ chave: "x", lat: Number.NaN, lon: -43.0 }]));
  assertThrows(() => montarLiteralMultipoint([{ chave: "x", lat: 95, lon: -43.0 }]));
  assertThrows(() => montarLiteralMultipoint([{ chave: "x", lat: -20, lon: 200 }]));
});
