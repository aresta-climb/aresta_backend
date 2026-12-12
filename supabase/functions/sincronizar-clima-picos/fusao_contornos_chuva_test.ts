// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import {
  associarPicosAsTempestadesAtivas,
  coletarContornosChuvaAoVivo,
  podarChuvaPorPicoJanelaDias,
} from "./fusao_contornos_chuva.ts";
import { pontoEmPoligono } from "./geometria_contornos.ts";
import type { EstacaoPluviometricaCemaden } from "./pluviometros_cemaden.ts";
import { RegistroSaudeFontes } from "./saude_fontes.ts";

test(
  "fusao_contornos_chuva: funde pluviômetros físicos em solo e associa o polígono resultante ao pico coberto",
  async () => {
    const servidor = http.createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (u.pathname === "/public/weather-maps.json") {
        res.writeHead(500).end();
        return;
      }
      if (u.pathname === "/v1/forecast") {
        const lats = (u.searchParams.get("latitude") ?? "").split(",");
        const payload = lats.map(() => ({
          current: {
            interval: 900,
            precipitation: 0,
            rain: 0,
            showers: 0,
            weather_code: 2,
            cloud_cover: 40,
            wind_speed_10m: 14,
            wind_direction_10m: 180,
          },
        }));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(lats.length === 1 ? payload[0] : payload));
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      const picos = [{ id: "bh_curral", latitude: -19.92, longitude: -43.94 }];
      const estacoes: EstacaoPluviometricaCemaden[] = [
        {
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
        },
      ];
      const bolhas = await coletarContornosChuvaAoVivo(picos, {
        urlRainViewerMapas: `${base}/public/weather-maps.json`,
        urlOpenMeteoForecast: `${base}/v1/forecast`,
        estacoesCemaden: estacoes,
      });

      assert.equal(bolhas.length, 1);
      assert.equal(
        pontoEmPoligono(-43.94, -19.92, bolhas[0].contorno_externo),
        true,
      );
      assert.ok(bolhas[0].vento_kmh > 10);

      const associado = associarPicosAsTempestadesAtivas(
        picos,
        {},
        bolhas,
        "2026-12-06",
      );
      assert.equal(associado["bh_curral"]?.[0]?.bolha_id, bolhas[0].id);
    } finally {
      servidor.close();
    }
  },
);

test(
  "fusao_contornos_chuva: suprime chamadas HTTP ao Open-Meteo durante backoff de 60m preservando pluviômetros físicos e verificado_em original",
  async () => {
    let chamadasOpenMeteo = 0;
    const servidor = http.createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (u.pathname === "/public/weather-maps.json") {
        res.writeHead(500).end();
        return;
      }
      if (u.pathname === "/v1/forecast") {
        chamadasOpenMeteo++;
        res.writeHead(429).end();
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      const picos = [{ id: "bh_curral", latitude: -19.92, longitude: -43.94 }];
      const estacoes: EstacaoPluviometricaCemaden[] = [
        {
          idEstacao: 3064,
          uf: "MG",
          cidade: "BELO HORIZONTE",
          nomeEstacao: "Curral",
          latitude: -19.92,
          longitude: -43.94,
          mmHoraAoVivo: 5.0,
          acumulado1hMm: 5.0,
          acumulado24hMm: 12.0,
          idadeMinutos: 3,
        },
      ];
      const saude = new RegistroSaudeFontes(
        () => new Date("2026-12-12T15:25:00.000Z"),
      );
      const bolhas = await coletarContornosChuvaAoVivo(picos, {
        urlRainViewerMapas: `${base}/public/weather-maps.json`,
        urlOpenMeteoForecast: `${base}/v1/forecast`,
        estacoesCemaden: estacoes,
        saude,
        agoraMs: Date.parse("2026-12-12T15:25:00.000Z"),
        saudeFontesAnterior: {
          open_meteo_malha: {
            status: "falha",
            verificado_em: "2026-12-12T15:00:00.000Z",
            detalhe: "Open-Meteo (malha ao vivo) retornou HTTP 429: Daily limit",
          },
        },
      });

      assert.equal(chamadasOpenMeteo, 0);
      assert.equal(bolhas.length, 1);
      assert.equal(bolhas[0].vento_kmh, 0);
      assert.equal(
        saude.paraJson()["open_meteo_malha"]?.verificado_em,
        "2026-12-12T15:00:00.000Z",
      );
    } finally {
      servidor.close();
    }
  },
);

test(
  "podarChuvaPorPicoJanelaDias: remove eventos anteriores à janela móvel de 5 dias e descarta picos sem eventos restantes",
  () => {
    const podado = podarChuvaPorPicoJanelaDias(
      {
        serra_cipo: [
          { data: "2026-12-05", mm: 18.0 },
          { data: "2026-12-06", mm: 9.4 },
          { data: "2026-12-07", mm: 4.1 },
          { data: "2026-12-12", mm: 2.5, bolha_id: "tempestade_1" },
        ],
        pedra_bau: [{ data: "2026-12-01", mm: 22.0 }],
      },
      "2026-12-12",
      5,
    );

    assert.deepEqual(podado, {
      serra_cipo: [
        { data: "2026-12-07", mm: 4.1 },
        { data: "2026-12-12", mm: 2.5, bolha_id: "tempestade_1" },
      ],
    });
  },
);
