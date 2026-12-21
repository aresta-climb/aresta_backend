// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import type { ObservacaoRadarPicoR2 } from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import { coletarContornosChuvaAoVivo } from "./fusao_contornos_chuva.ts";
import { pontoEmPoligono } from "./geometria_contornos.ts";
import type { EstacaoPluviometricaCemaden } from "./pluviometros_cemaden.ts";
import { RegistroSaudeFontes } from "./saude_fontes.ts";

async function iniciarRadarIndisponivel(): Promise<{ base: string; fechar: () => void }> {
  const servidor = http.createServer((_req, res) => {
    res.writeHead(500).end();
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  return {
    base: `http://127.0.0.1:${(servidor.address() as { port: number }).port}`,
    fechar: () => servidor.close(),
  };
}

const ESTACAO_CURRAL: EstacaoPluviometricaCemaden = {
  idEstacao: 3064,
  uf: "MG",
  cidade: "BELO HORIZONTE",
  nomeEstacao: "Curral",
  latitude: -19.92,
  longitude: -43.94,
  mmHoraAoVivo: 4.2,
  acumulado1hMm: 4.2,
  acumulado24hMm: 18.0,
  idadeMinutos: 4,
  leituraEm: "2026-12-06T15:00:00.000Z",
};

test(
  "fusao_contornos_chuva: com radar indisponível, apenas pluviômetros físicos geram a célula, sem deslocamento inferido",
  async () => {
    const { base, fechar } = await iniciarRadarIndisponivel();
    try {
      const saude = new RegistroSaudeFontes();
      const observacoesRadar: Record<string, ObservacaoRadarPicoR2> = {};
      const bolhas = await coletarContornosChuvaAoVivo(
        [{ id: "bh_curral", latitude: -19.92, longitude: -43.94 }],
        {
          urlRainViewerMapas: `${base}/public/weather-maps.json`,
          estacoesCemaden: [ESTACAO_CURRAL],
          saude,
          observacoesRadarPorPico: observacoesRadar,
        },
      );

      assert.equal(bolhas.length, 1);
      assert.equal(pontoEmPoligono(-43.94, -19.92, bolhas[0].contorno_externo), true);
      assert.equal(bolhas[0].fonte_deslocamento, "indisponivel");
      assert.equal(bolhas[0].deslocamento_kmh, 0);
      assert.equal(bolhas[0].vento_kmh, 0);
      assert.equal(saude.possuiFalha("rainviewer"), true);
      assert.equal(saude.paraJson()["radar_rainviewer"], undefined);
      assert.deepEqual(observacoesRadar.bh_curral, {
        coberto: false,
        baixa_altitude: false,
        taxa_mm_h: null,
        deslocamento_rumo_graus: null,
        deslocamento_kmh: null,
      });
    } finally {
      fechar();
    }
  },
);

test(
  "fusao_contornos_chuva: sem radar e sem pluviômetros nenhuma chuva é publicada (sem estimativa de modelo)",
  async () => {
    const { base, fechar } = await iniciarRadarIndisponivel();
    try {
      const bolhas = await coletarContornosChuvaAoVivo(
        [{ id: "bh_curral", latitude: -19.92, longitude: -43.94 }],
        { urlRainViewerMapas: `${base}/public/weather-maps.json` },
      );
      assert.deepEqual(bolhas, []);
    } finally {
      fechar();
    }
  },
);

test(
  "fusao_contornos_chuva: interrompe requisição travada do RainViewer via AbortSignal.timeout e registra falha sob rainviewer",
  async () => {
    const servidorTravado = http.createServer((_req, _res) => {
      // Intencionalmente não responde para exercitar timeout
    });
    await new Promise<void>((r) => servidorTravado.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidorTravado.address() as { port: number }).port}`;
    try {
      const saude = new RegistroSaudeFontes();
      const bolhas = await coletarContornosChuvaAoVivo(
        [{ id: "bh_curral", latitude: -19.92, longitude: -43.94 }],
        {
          urlRainViewerMapas: `${base}/public/weather-maps.json`,
          saude,
          timeoutMs: 60,
        },
      );
      assert.deepEqual(bolhas, []);
      assert.equal(saude.possuiFalha("rainviewer"), true);
    } finally {
      servidorTravado.close();
      servidorTravado.closeAllConnections?.();
    }
  },
);
