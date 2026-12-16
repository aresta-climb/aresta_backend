// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Constantes físicas, endpoints externos de terceiros e tipos geométricos internos do coletor,
 * reexportando os contratos canônicos de transporte compilados por `aresta_api/openapi/clima.yaml`.
 */
export type {
  BolhaChuvaJson,
  BolhaIncendioJson,
  Chuva24hPicoJson,
  CotaAltimetricaDem,
  EstadoFonteJson,
  EventoChuvaJson,
  LinhaEstadoClimaPicos,
  LinhaHistoricoChuvaPico,
  LinhaSnapshotAltimetriaPicos,
  LinhaSnapshotMalhaViariaPicos,
  ParametrosRegistrarHistoricoChuva,
  ParametrosRotacionarAltimetria,
  ParametrosRotacionarEstadoClima,
  ParametrosRotacionarMalhaViaria,
  RastroPassadoJson,
  RespostaSincronizarClimaPicos,
  RodoviaMalhaViariaJson,
} from "../../../aresta_api/openapi/generated/ts/clima.ts";

export const URL_PADRAO_INDICE_BINARYPB =
  "https://serving.arestaclimb.com/v4/indice.binarypb";
export const URL_BASE_TERRARIUM =
  "https://s3.amazonaws.com/elevation-tiles-prod/terrarium";
export const URL_RAINVIEWER_MAPAS =
  "https://api.rainviewer.com/public/weather-maps.json";
export const URL_NASA_FIRMS_AREA_CSV =
  "https://firms.modaps.eosdis.nasa.gov/api/area/csv";
export const URL_INPE_FOCOS_DIARIO_BR =
  "https://dataserver-coids.inpe.br/queimadas/queimadas/focos/csv/diario/Brasil";

export const DIMENSAO_GRADE_DEM = 13;
export const RAIO_GRADE_DEM_GRAUS = 0.024;
export const ZOOM_TERRARIUM = 12;
export const ZOOM_RADAR_RAINVIEWER = 7;
export const ZOOM_MASCARA_COBERTURA_RADAR = 5;

export const LIMIAR_FRENTE_AO_VIVO_MM_H = 0.60;
export const LIMIAR_NUCLEO_FORTE_MM_H = 2.2;
export const LIMIAR_NUCLEO_EXTREMO_MM_H = 6.0;
export const LIMIAR_PERIMETRO_INCENDIO_FRP = 6.0;
export const LIMIAR_NUCLEO_INTENSO_INCENDIO_FRP = 20.0;
export const LIMIAR_NUCLEO_EXTREMO_INCENDIO_FRP = 48.0;

/** Coordenada geográfica oficial de um pico extraída de `indice.binarypb`. */
export interface PicoCoordenada {
  id: string;
  latitude: number;
  longitude: number;
}

/** Envelope retangular agrupando picos próximos para amostragem sinótica em lote. */
export interface RegiaoSinotica {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

/** Par `[longitude, latitude]` em graus decimais (`WGS84`), alinhado ao `number[]` gerado pelo OpenAPI. */
export type ParLonLat = number[];
