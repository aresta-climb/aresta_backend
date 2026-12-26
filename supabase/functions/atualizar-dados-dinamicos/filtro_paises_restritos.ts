// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Filtro proativo de dupla camada para Países Restritos (*Restricted Countries* da
 * Seção 1(c) dos termos experimentais do Google DeepMind WeatherNext) e deduplicação
 * de coordenadas na grade de `0.1°` para consultas `MULTIPOINT` no BigQuery.
 */

import type { PontoGeograficoGrade } from "./grade_celulas_clima.ts";

interface CaixaGeografica {
  latMin: number;
  latMax: number;
  lonMin: number;
  lonMax: number;
}

const PREFIXOS_ISO_RESTRITOS: ReadonlyArray<string> = [
  "jp_",
  "kr_",
  "id_",
  "cu_",
  "ir_",
  "kp_",
];

/** Caixas geográficas conservadoras definidas no Anexo Técnico da PEA-0035 (§4). */
const CAIXAS_PAISES_RESTRITOS: ReadonlyArray<CaixaGeografica> = [
  { latMin: 20.0, latMax: 46.0, lonMin: 122.0, lonMax: 154.5 }, // Japão (JP)
  { latMin: 33.0, latMax: 43.2, lonMin: 124.0, lonMax: 131.5 }, // Coreia do Sul e Norte (KR/KP)
  { latMin: -11.5, latMax: 6.5, lonMin: 94.5, lonMax: 141.5 }, // Indonésia (ID)
  { latMin: 19.5, latMax: 23.6, lonMin: -85.2, lonMax: -73.9 }, // Cuba (CU)
  { latMin: 24.8, latMax: 40.0, lonMin: 43.8, lonMax: 63.6 }, // Irã (IR)
  { latMin: 44.2, latMax: 50.1, lonMin: 32.3, lonMax: 40.3 }, // Crimeia, Donetsk e Luhansk
];

export interface CelulaGrade0p1 {
  chave: string;
  lat: number;
  lon: number;
}

export interface ResultadoDeduplicacaoCelulas {
  celulas: CelulaGrade0p1[];
  picosPorCelula: Map<string, string[]>;
}

/** Verifica se o ponto pertence a um país restrito por prefixo ISO ou caixa geográfica conservadora. */
export function ehPicoEmPaisRestrito(pico: PontoGeograficoGrade): boolean {
  const idNormalizado = pico.id.trim().toLowerCase();
  if (PREFIXOS_ISO_RESTRITOS.some((prefixo) => idNormalizado.startsWith(prefixo))) {
    return true;
  }
  return CAIXAS_PAISES_RESTRITOS.some(
    (caixa) =>
      pico.latitude >= caixa.latMin &&
      pico.latitude <= caixa.latMax &&
      pico.longitude >= caixa.lonMin &&
      pico.longitude <= caixa.lonMax,
  );
}

/** Retorna apenas os pontos elegíveis para consulta ao WeatherNext 3 (excluindo países restritos). */
export function filtrarPicosElegiveisWeatherNext<
  T extends PontoGeograficoGrade,
>(picos: ReadonlyArray<T>): T[] {
  return picos.filter((pico) => !ehPicoEmPaisRestrito(pico));
}

/** Arredonda uma coordenada para o centro da grade `0.1°` eliminando `-0`. */
export function arredondarGradeWeathernext(valor: number): number {
  const arredondado = Math.round(valor * 10) / 10;
  return Object.is(arredondado, -0) ? 0 : arredondado;
}

/** Gera a chave textual canônica `"lat,lon"` (1 casa decimal) de uma célula `0.1°`. */
export function chaveCelulaGrade0p1(lat: number, lon: number): string {
  return `${arredondarGradeWeathernext(lat).toFixed(1)},${
    arredondarGradeWeathernext(lon).toFixed(1)
  }`;
}

/**
 * Deduplica picos em células únicas `0.1°` ordenadas deterministicamente por chave,
 * mantendo o mapeamento ordenado `chaveCelula -> pico_id[]` para fan-out da série.
 */
export function deduplicarCelulasGrade0p1(
  picos: ReadonlyArray<PontoGeograficoGrade>,
): ResultadoDeduplicacaoCelulas {
  const picosPorCelula = new Map<string, string[]>();
  const celulasPorChave = new Map<string, CelulaGrade0p1>();

  for (const pico of [...picos].sort((a, b) => a.id.localeCompare(b.id))) {
    const lat = arredondarGradeWeathernext(pico.latitude);
    const lon = arredondarGradeWeathernext(pico.longitude);
    const chave = `${lat.toFixed(1)},${lon.toFixed(1)}`;
    if (!celulasPorChave.has(chave)) {
      celulasPorChave.set(chave, { chave, lat, lon });
      picosPorCelula.set(chave, []);
    }
    picosPorCelula.get(chave)!.push(pico.id);
  }

  const celulas = [...celulasPorChave.values()].sort(
    (a, b) => a.lat - b.lat || a.lon - b.lon,
  );
  return { celulas, picosPorCelula };
}

/**
 * Monta o literal WKT `MULTIPOINT(lon1 lat1, ...)` exclusivamente a partir de números
 * finitos dentro dos limites geográficos válidos, preservando o *clustering pruning* do BigQuery.
 */
export function montarLiteralMultipoint(
  celulas: ReadonlyArray<CelulaGrade0p1>,
): string {
  if (celulas.length === 0) {
    throw new Error("Lista de células vazia para construção de MULTIPOINT.");
  }
  const pontos = celulas.map((celula) => {
    if (
      !Number.isFinite(celula.lat) ||
      !Number.isFinite(celula.lon) ||
      celula.lat < -90 ||
      celula.lat > 90 ||
      celula.lon < -180 ||
      celula.lon > 180
    ) {
      throw new Error(
        `Coordenada inválida para MULTIPOINT: lat=${celula.lat}, lon=${celula.lon}`,
      );
    }
    return `${celula.lon.toFixed(1)} ${celula.lat.toFixed(1)}`;
  });
  return `MULTIPOINT(${pontos.join(", ")})`;
}
