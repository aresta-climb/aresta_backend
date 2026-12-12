// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import {
  avaliarBackoffFalhaOpenMeteo,
  coletarGradeMesoescalaOpenMeteo,
  coletarHistoricoChuvaPicosOpenMeteo,
  criarGradeMesoescalaZerada,
  interpolarGradeMesoescalaOpenMeteo,
} from "./cliente_open_meteo.ts";
import { RegistroSaudeFontes } from "./saude_fontes.ts";

test(
  "cliente_open_meteo: converte current.interval=900s em mm/h, recupera após 1 erro HTTP 429 e zera vento ausente sem inventar valores",
  async () => {
    let tentativasForecast = 0;
    const servidor = http.createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (u.pathname === "/v1/forecast" && u.searchParams.has("hourly")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            current: { time: "2026-12-06T12:00", precipitation: 0 },
            hourly: {
              time: ["2026-12-06T10:00", "2026-12-06T11:00"],
              precipitation: [1.4, 1.2],
              weather_code: [61, 61],
            },
          }),
        );
        return;
      }
      if (u.pathname === "/v1/forecast") {
        tentativasForecast++;
        if (tentativasForecast === 1) {
          res.writeHead(429, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: true }));
          return;
        }
        const lats = (u.searchParams.get("latitude") ?? "").split(",");
        const payload = lats.map(() => ({
          current: {
            interval: 900,
            precipitation: 0.5, // 2,0 mm/h reais
            rain: 0.5,
            showers: 0,
            weather_code: 61,
            cloud_cover: 90,
            wind_speed_10m: null,
            wind_direction_10m: null,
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
      const hist = await coletarHistoricoChuvaPicosOpenMeteo(
        [{ id: "cipo", latitude: -19.34, longitude: -43.62 }],
        `${base}/v1/forecast`,
      );
      assert.deepEqual(hist["cipo"], [{ data: "2026-12-06", mm: 2.6 }]);

      const saude = new RegistroSaudeFontes();
      const malha = await coletarGradeMesoescalaOpenMeteo(
        { minLat: -20.5, maxLat: -19.0, minLon: -44.5, maxLon: -43.0 },
        {
          urlOpenMeteoForecast: `${base}/v1/forecast`,
          atrasoRetentativa429Ms: 5,
          saude,
        },
      );
      const amostra = interpolarGradeMesoescalaOpenMeteo(malha, -19.75, -43.75);
      assert.ok(amostra.mmHora >= 1.99 && amostra.mmHora <= 2.01);
      assert.equal(amostra.ventoWx, 0);
      assert.equal(amostra.ventoWy, 0);
      assert.equal(saude.paraJson()["open_meteo_malha"]?.status, "ok");

      const zerada = criarGradeMesoescalaZerada({
        minLat: -20.5,
        maxLat: -19.0,
        minLon: -44.5,
        maxLon: -43.0,
      });
      assert.deepEqual(
        interpolarGradeMesoescalaOpenMeteo(zerada, -19.8, -43.8),
        { mmHora: 0, tempestadeSeveraMmHora: 0, ventoWx: 0, ventoWy: 0 },
      );

      // Envelope sinótico amplo deve permanecer limitado a no máximo 6x6 = 36 coordenadas
      const malhaAmpla = criarGradeMesoescalaZerada({
        minLat: -25.0,
        maxLat: -14.0,
        minLon: -50.0,
        maxLon: -39.0,
      });
      assert.ok(malhaAmpla.grade.length <= 6);
      assert.ok(malhaAmpla.grade[0].length <= 6);
      assert.ok(malhaAmpla.grade.length * malhaAmpla.grade[0].length <= 36);
    } finally {
      servidor.close();
    }
  },
);

test(
  "cliente_open_meteo: extrai reason JSON em HTTP 429 persistente e calcula janela de backoff de 60 minutos sem aninhar prefixos",
  async () => {
    const servidor = http.createServer((_req, res) => {
      res.writeHead(429, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: true,
          reason: "Daily API request limit exceeded. Please try again tomorrow.",
        }),
      );
    });
    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      await assert.rejects(
        coletarHistoricoChuvaPicosOpenMeteo(
          [{ id: "cipo", latitude: -19.34, longitude: -43.62 }],
          `${base}/v1/forecast`,
        ),
        /HTTP 429: Daily API request limit exceeded/,
      );
      await assert.rejects(
        coletarGradeMesoescalaOpenMeteo(
          { minLat: -20.5, maxLat: -19.0, minLon: -44.5, maxLon: -43.0 },
          {
            urlOpenMeteoForecast: `${base}/v1/forecast`,
            atrasoRetentativa429Ms: 1,
          },
        ),
        /HTTP 429: Daily API request limit exceeded/,
      );

      const tFalha = "2026-12-12T15:00:00.000Z";
      const dentroJanela = avaliarBackoffFalhaOpenMeteo(
        {
          status: "falha",
          verificado_em: tFalha,
          detalhe:
            "backoff 60m ativo (10/60 min) — Open-Meteo (malha ao vivo) retornou HTTP 429: Daily API request limit exceeded [alerta_sentry_em=2026-12-12T15:00:00.000Z]",
        },
        Date.parse("2026-12-12T15:30:00.000Z"),
      );
      assert.equal(dentroJanela.emBackoff, true);
      assert.equal(dentroJanela.verificadoEmOriginal, tFalha);
      assert.equal(
        dentroJanela.detalhePreservado,
        "backoff 60m ativo (30/60 min) — Open-Meteo (malha ao vivo) retornou HTTP 429: Daily API request limit exceeded",
      );

      const aposExpirar = avaliarBackoffFalhaOpenMeteo(
        {
          status: "falha",
          verificado_em: tFalha,
          detalhe: "HTTP 429",
        },
        Date.parse("2026-12-12T16:00:00.000Z"),
      );
      assert.equal(aposExpirar.emBackoff, false);
    } finally {
      servidor.close();
    }
  },
);
