// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import type { ResumoBolhasIncendioR2 } from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import {
  coletarIncendiosFlorestaisContornos,
  extrairFocosDeCsv,
} from "./incendios_satelite.ts";
import { RegistroSaudeFontes } from "./saude_fontes.ts";
import type { BolhaChuvaJson, PicoCoordenada } from "./tipos_clima.ts";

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

const PICOS_MG_INCENDIO: PicoCoordenada[] = [
  { id: "serra_cipo", latitude: -19.34, longitude: -43.62 },
];

test(
  "incendios_satelite: consulta os 3 satélites VIIRS (SNPP, NOAA-20, NOAA-21), deduplica células e publica pluma vertical",
  async () => {
    const sensoresConsultados: string[] = [];
    const servidor = http.createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (u.pathname.startsWith("/api/area/csv/")) {
        const sensor = u.pathname.split("/")[5];
        sensoresConsultados.push(sensor);
        res.writeHead(200, { "content-type": "text/csv" });
        if (sensor === "VIIRS_SNPP_NRT") {
          res.end("latitude,longitude,frp,confidence,satellite\n-19.3400,-43.6200,18.0,nominal,N");
          return;
        }
        if (sensor === "VIIRS_NOAA20_NRT") {
          res.end(
            [
              "latitude,longitude,frp,confidence,satellite",
              "-19.3404,-43.6203,24.5,nominal,N20",
              "-19.3520,-43.6310,16.5,high,N20",
            ].join("\n"),
          );
          return;
        }
        res.end("latitude,longitude,frp,confidence,satellite\n");
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      const saude = new RegistroSaudeFontes();
      let resumoCapturado: ResumoBolhasIncendioR2 | null = null;
      const agoraFixo = new Date("2026-12-26T15:00:00.000Z");
      const bolhas = await coletarIncendiosFlorestaisContornos(
        PICOS_MG_INCENDIO,
        "CHAVE_TESTE_FIRMS",
        [],
        saude,
        {
          urlBaseNasaFirms: `${base}/api/area/csv`,
          agora: agoraFixo,
          onResumoColetado: (r) => {
            resumoCapturado = r;
          },
        },
      );
      assert.deepEqual(sensoresConsultados.sort(), [
        "VIIRS_NOAA20_NRT",
        "VIIRS_NOAA21_NRT",
        "VIIRS_SNPP_NRT",
      ]);
      assert.equal(saude.paraJson()["nasa_firms"]?.status, "ok");
      assert.equal(bolhas.length, 1);
      assert.equal(bolhas[0].potencia_frp_mw, 41.0);
      assert.ok(resumoCapturado !== null);
      assert.equal((resumoCapturado as ResumoBolhasIncendioR2).total_focos, 2);
    } finally {
      servidor.close();
    }
  },
);

test(
  "incendios_satelite: sem NASA_FIRMS_MAP_KEY opera direto no INPE; com chave inválida registra falha e faz contingência; interrompe travamento por timeout",
  async () => {
    let chamadasNasa = 0;
    const servidor = http.createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (u.pathname.startsWith("/api/area/csv/")) {
        chamadasNasa++;
        res.writeHead(403, { "content-type": "text/plain" }).end("Invalid MAP_KEY");
        return;
      }
      if (u.pathname.startsWith("/inpe/focos_diario_br_")) {
        res.writeHead(200, { "content-type": "text/csv" }).end(
          [
            "lat,lon,frp,satelite,confidence",
            "-19.3400,-43.6200,19.0,NPP-375,nominal",
            "-19.3490,-43.6280,15.5,NOAA-20,high",
          ].join("\n"),
        );
        return;
      }
      res.writeHead(404).end();
    });
    const servidorTravado = http.createServer((_req, _res) => {});
    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    await new Promise<void>((r) => servidorTravado.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;
    const baseTravado = `http://127.0.0.1:${(servidorTravado.address() as { port: number }).port}`;

    try {
      const saudeSemChave = new RegistroSaudeFontes();
      const bolhasSemChave = await coletarIncendiosFlorestaisContornos(
        PICOS_MG_INCENDIO,
        "",
        [],
        saudeSemChave,
        { urlBaseNasaFirms: `${base}/api/area/csv`, urlBaseInpe: `${base}/inpe` },
      );
      assert.equal(chamadasNasa, 0);
      assert.equal(bolhasSemChave.length, 1);
      assert.equal(saudeSemChave.paraJson()["nasa_firms"], undefined);

      const saudeFalhaNasa = new RegistroSaudeFontes();
      const bolhasFallback = await coletarIncendiosFlorestaisContornos(
        PICOS_MG_INCENDIO,
        "CHAVE_INVALIDA",
        [],
        saudeFalhaNasa,
        { urlBaseNasaFirms: `${base}/api/area/csv`, urlBaseInpe: `${base}/inpe` },
      );
      assert.equal(chamadasNasa, 3);
      assert.equal(bolhasFallback.length, 1);
      assert.equal(saudeFalhaNasa.paraJson()["nasa_firms"]?.status, "falha");
      assert.equal(saudeFalhaNasa.paraJson()["inpe_bdqueimadas"]?.status, "ok");

      const saudeTimeout = new RegistroSaudeFontes();
      await assert.rejects(
        coletarIncendiosFlorestaisContornos(PICOS_MG_INCENDIO, "", [], saudeTimeout, {
          urlBaseInpe: `${baseTravado}/inpe`,
          timeoutMs: 60,
          agora: new Date("2026-12-26T14:00:00.000Z"),
        }),
        /INPE BDQueimadas indisponível/,
      );
      assert.equal(saudeTimeout.possuiFalha("inpe_bdqueimadas"), true);
    } finally {
      servidor.close();
      servidorTravado.close();
      servidorTravado.closeAllConnections?.();
    }
  },
);

test(
  "incendios_satelite: deduplicação de focos GOES/VIIRS em extrairFocosDeCsv elimina inflação de FRP",
  () => {
    const csvInpe = [
      "lat,lon,frp,satelite,confidence,id_area_industrial,precipitacao,risco_fogo",
      "-19.5000,-43.8000,4.2,GOES-19,80,0,0.0,0.8",
      "-19.3100,-43.6000,78.0,GOES-19,90,0,0.0,0.9",
      "-19.3108,-43.6005,84.0,GOES-19,90,0,0.0,0.9",
      "-19.3102,-43.5998,81.0,GOES-19,90,0,0.0,0.9",
      "-19.4200,-43.7100,5.5,NPP-375,nominal,0,0.0,0.9",
    ].join("\n");

    const focos = extrairFocosDeCsv(csvInpe, "lat", "lon", "frp", "INPE_NASA_VIIRS");
    assert.equal(focos.length, 2);
    assert.equal(focos.reduce((acc, f) => acc + f.frpMw, 0), 89.5);
  },
);
