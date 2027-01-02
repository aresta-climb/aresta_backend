// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Matemática determinística de deduplicação por grade espacial nativa de cada modelo
 * meteorológico para geração dos catálogos diários `v2` (`v2/catalogo/` e
 * `v2/calibracao/catalogo/`), mantendo íntegras as camadas históricas `hot` e `cold`
 * do Painel Aresta (`PEA-0040` / `PMA-0068`).
 */

import { arredondar } from "./geometria_contornos.ts";

/** Coordenada mínima necessária para deduplicação em grade (pico público ou ponto privado). */
export interface PontoGeograficoGrade {
  id: string;
  latitude: number;
  longitude: number;
}

/** Célula única na grade nativa de um modelo meteorológico. */
export interface CelulaGradeClima {
  celulaId: string;
  gradeGraus: number;
  latitude: number;
  longitude: number;
}

/** Resultado segregado da deduplicação espacial entre picos públicos e pontos privados de calibração. */
export interface ResultadoDeduplicacaoGrade {
  /** Células cobertas por pelo menos um pico público (`v2/previsoes/`). */
  celulasPublicas: CelulaGradeClima[];
  /** Células exclusivas de pontos privados sem nenhum pico público (`v2/calibracao/previsoes/`). */
  celulasExclusivasCalibracao: CelulaGradeClima[];
  /** União ordenada sem duplicidade (`celulasPublicas` ∪ `celulasExclusivasCalibracao`). */
  celulasTodas: CelulaGradeClima[];
  /** Mapeamento `pico_id -> celula_id` para todos os picos públicos. */
  mapaPicoParaCelula: Record<string, string>;
  /** Mapeamento `ponto_id -> celula_id` para todos os pontos privados de calibração. */
  mapaCalibracaoParaCelula: Record<string, string>;
  /** Escopo onde a célula de cada ponto privado é gravada no Data Lake (`"publico"` quando compartilhada). */
  mapaEscopoCalibracao: Record<string, "publico" | "calibracao">;
}

/**
 * Mapa estático das grades espaciais nativas (`graus`) usadas na geração dos catálogos
 * diários `v2` (`celulas_por_fonte` / `escopo_por_fonte`), preservando compatibilidade
 * integral com a resolução por `celula_id` nas camadas históricas `hot` e `cold`.
 */
export const GRADES_CATALOGO_DATALAKE_V2: Readonly<Record<string, number>> = {
  open_meteo_ecmwf_ifs: 0.09,
  open_meteo_ecmwf_aifs: 0.25,
  open_meteo_gfs: 0.125,
  open_meteo_icon: 0.125,
  open_meteo_ukmo: 0.09,
  open_meteo_gem: 0.15,
  met_norway: 0.09,
  weathernext_3: 0.10,
};

/**
 * Arredonda `valor` para o múltiplo mais próximo de `passoGraus` usando `Math.floor(v / p + 0.5) * p`
 * (idêntico a `Math.round` e ao backfill SQL do PostgreSQL), eliminando `-0` e artefatos binários IEEE 754.
 */
export function arredondarNaGrade(valor: number, passoGraus: number): number {
  if (!Number.isFinite(valor) || !Number.isFinite(passoGraus) || passoGraus <= 0) {
    throw new Error(
      `Parâmetros inválidos para arredondarNaGrade: valor=${valor}, passoGraus=${passoGraus}.`,
    );
  }
  const indice = Math.floor(valor / passoGraus + 0.5);
  const bruto = arredondar(indice * passoGraus, 6);
  return Object.is(bruto, -0) || bruto === 0 ? 0 : bruto;
}

/**
 * Formata a chave textual canônica `g{passo}:{lat},{lon}` (3 casas decimais fixas em lat/lon).
 */
export function gerarChaveCelula(
  passoGraus: number,
  latitude: number,
  longitude: number,
): string {
  const latNorm = arredondarNaGrade(latitude, passoGraus);
  const lonNorm = arredondarNaGrade(longitude, passoGraus);
  return `g${passoGraus}:${latNorm.toFixed(3)},${lonNorm.toFixed(3)}`;
}

/**
 * Deduplica picos públicos e pontos privados de calibração na grade nativa `passoGraus`,
 * garantindo segregação estrita de privacidade (sem duplicar células compartilhadas em
 * `celulasExclusivasCalibracao`) e ordenação determinística.
 */
export function deduplicarPontosPorGrade(entrada: {
  picosPublicos: ReadonlyArray<PontoGeograficoGrade>;
  pontosCalibracao?: ReadonlyArray<PontoGeograficoGrade>;
  passoGraus: number;
}): ResultadoDeduplicacaoGrade {
  const { picosPublicos, passoGraus } = entrada;
  const pontosCalibracao = entrada.pontosCalibracao ?? [];

  const mapaPublicas = new Map<string, CelulaGradeClima>();
  const mapaExclusivasCal = new Map<string, CelulaGradeClima>();
  const mapaPicoParaCelula: Record<string, string> = {};
  const mapaCalibracaoParaCelula: Record<string, string> = {};
  const mapaEscopoCalibracao: Record<string, "publico" | "calibracao"> = {};

  for (const pico of [...picosPublicos].sort((a, b) => a.id.localeCompare(b.id))) {
    const lat = arredondarNaGrade(pico.latitude, passoGraus);
    const lon = arredondarNaGrade(pico.longitude, passoGraus);
    const celulaId = `g${passoGraus}:${lat.toFixed(3)},${lon.toFixed(3)}`;
    mapaPicoParaCelula[pico.id] = celulaId;
    if (!mapaPublicas.has(celulaId)) {
      mapaPublicas.set(celulaId, {
        celulaId,
        gradeGraus: passoGraus,
        latitude: lat,
        longitude: lon,
      });
    }
  }

  for (
    const ponto of [...pontosCalibracao].sort((a, b) => a.id.localeCompare(b.id))
  ) {
    const lat = arredondarNaGrade(ponto.latitude, passoGraus);
    const lon = arredondarNaGrade(ponto.longitude, passoGraus);
    const celulaId = `g${passoGraus}:${lat.toFixed(3)},${lon.toFixed(3)}`;
    mapaCalibracaoParaCelula[ponto.id] = celulaId;
    if (mapaPublicas.has(celulaId)) {
      mapaEscopoCalibracao[ponto.id] = "publico";
    } else {
      mapaEscopoCalibracao[ponto.id] = "calibracao";
      if (!mapaExclusivasCal.has(celulaId)) {
        mapaExclusivasCal.set(celulaId, {
          celulaId,
          gradeGraus: passoGraus,
          latitude: lat,
          longitude: lon,
        });
      }
    }
  }

  const ordenarCelulas = (a: CelulaGradeClima, b: CelulaGradeClima): number =>
    a.celulaId.localeCompare(b.celulaId);
  const celulasPublicas = [...mapaPublicas.values()].sort(ordenarCelulas);
  const celulasExclusivasCalibracao = [...mapaExclusivasCal.values()].sort(
    ordenarCelulas,
  );
  const celulasTodas = [...celulasPublicas, ...celulasExclusivasCalibracao].sort(
    ordenarCelulas,
  );

  return {
    celulasPublicas,
    celulasExclusivasCalibracao,
    celulasTodas,
    mapaPicoParaCelula,
    mapaCalibracaoParaCelula,
    mapaEscopoCalibracao,
  };
}
