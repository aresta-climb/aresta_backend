// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import type { ResumoBolhasIncendioR2 } from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import { coletarIncendiosFlorestaisContornos } from "./incendios_satelite.ts";
import { RegistroSaudeFontes } from "./saude_fontes.ts";
import type { BolhaChuvaJson } from "./tipos_clima.ts";

test(
  "incendios_satelite: preserva confianca string/null, usa relógio agora determinístico, suprime focos sob chuva e aciona onResumoColetado",
  async () => {
    const servidor = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/csv" }).end(
        [
          "latitude,longitude,frp,confidence,satellite",
          // Foco 1 fora da chuva (confianca high)
          "-19.1200,-43.3500,18.5,high,N20",
          // Foco 2 sem coluna confianca preenchida (> 650 m de distância) -> null
          "-19.0500,-43.2500,12.0,,N21",
          // Foco 3 sob chuva ativa -> suprimido antes do resumo
          "-19.3400,-43.6200,25.0,nominal,N20",
        ].join("\n"),
      );
    });
    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      const agoraFixo = new Date("2026-12-26T09:53:00.000Z");
      let resumoCapturado: ResumoBolhasIncendioR2 | null = null;
      const chuvaAtiva: BolhaChuvaJson[] = [{
        id: "tempestade_1",
        lat: -19.34,
        lon: -43.62,
        intensidade_mm_h: 5.0,
        deslocamento_rumo_graus: 90,
        deslocamento_kmh: 15,
        fonte_deslocamento: "radar",
        contorno_externo: [
          [-43.65, -19.37],
          [-43.59, -19.37],
          [-43.59, -19.31],
          [-43.65, -19.31],
          [-43.65, -19.37],
        ],
        nucleos_intensos: [],
      }];

      const saude = new RegistroSaudeFontes(() => agoraFixo);
      await coletarIncendiosFlorestaisContornos(
        [{ id: "br_mg_cipo", latitude: -19.34, longitude: -43.62 }],
        "chave-firms",
        chuvaAtiva,
        saude,
        {
          urlBaseNasaFirms: `${base}/firms`,
          agora: agoraFixo,
          onResumoColetado: (r) => {
            resumoCapturado = r;
          },
        },
      );

      assert.ok(resumoCapturado !== null);
      const r = resumoCapturado as ResumoBolhasIncendioR2;
      assert.equal(r.fonte_satelite, "NASA_FIRMS_VIIRS_375M");
      assert.equal(r.coletado_em, "2026-12-26T09:53:00.000Z");
      assert.equal(r.total_focos, 2);
      assert.ok(r.focos.some((f) => f.confianca === "high"));
      assert.ok(r.focos.some((f) => f.confianca === null));
    } finally {
      servidor.close();
    }
  },
);

test(
  "incendios_satelite: fallback INPE BDQueimadas consulta datas derivadas do relógio injetável agora",
  async () => {
    const caminhosRequisitados: string[] = [];
    const servidor = http.createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      caminhosRequisitados.push(u.pathname);
      if (u.pathname.includes("20261226")) {
        res.writeHead(200, { "content-type": "text/csv" }).end(
          "lat,lon,frp,satelite,precipitacao,risco_fogo\n-19.340,-43.620,16.4,NOAA-20,0,0.9\n",
        );
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      const agoraFixo = new Date("2026-12-26T09:53:00.000Z");
      let resumoCapturado: ResumoBolhasIncendioR2 | null = null;
      await coletarIncendiosFlorestaisContornos(
        [{ id: "br_mg_cipo", latitude: -19.34, longitude: -43.62 }],
        "",
        [],
        new RegistroSaudeFontes(() => agoraFixo),
        {
          urlBaseInpe: `${base}/inpe`,
          agora: agoraFixo,
          onResumoColetado: (r) => {
            resumoCapturado = r;
          },
        },
      );

      assert.ok(caminhosRequisitados.some((p) => p.includes("20261226")));
      assert.ok(caminhosRequisitados.some((p) => p.includes("20261225")));
      assert.ok(resumoCapturado !== null);
      const r = resumoCapturado as ResumoBolhasIncendioR2;
      assert.equal(r.fonte_satelite, "INPE_BDQUEIMADAS_NASA_VIIRS_MODIS");
      assert.equal(r.total_focos, 1);
      assert.equal(r.focos[0].confianca, null);
    } finally {
      servidor.close();
    }
  },
);
