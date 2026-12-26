// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { coletarIncendiosFlorestaisContornos } from "./incendios_satelite.ts";
import {
  calcularHashCatalogoViario,
  coletarMalhaViariaHierarquicaOsm,
} from "./malha_viaria_osm.ts";
import { RegistroSaudeFontes } from "./saude_fontes.ts";
import type { PicoCoordenada } from "./tipos_clima.ts";

const PICOS_MG: PicoCoordenada[] = [
  { id: "serra_cipo", latitude: -19.34, longitude: -43.62 },
];

test(
  "Malha viária OSM: faz failover automático quando o primeiro espelho Overpass recusa conexão TCP ou retorna erro de timeout",
  async () => {
    let requisicoesEspelhoTimeout = 0;
    let requisicoesEspelhoValido = 0;

    const espelhoTimeout = http.createServer((_req, res) => {
      requisicoesEspelhoTimeout++;
      // Overpass costuma devolver HTTP 200 com remark de timeout e elements vazio
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          remark: "runtime error: Query timed out in \"query\" at line 4 after 60 seconds.",
          elements: [],
        }),
      );
    });

    let queryRecebida = "";
    const espelhoValido = http.createServer((req, res) => {
      requisicoesEspelhoValido++;
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        queryRecebida = new URLSearchParams(
          Buffer.concat(chunks).toString("utf-8"),
        ).get("data") ?? "";
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            elements: [
              {
                type: "relation",
                id: 9001,
                tags: { type: "route", route: "road", ref: "BR-040" },
                members: [
                  { type: "way", ref: 101, role: "" },
                  { type: "way", ref: 102, role: "" },
                ],
              },
              {
                type: "way",
                id: 101,
                tags: { highway: "trunk", ref: "BR-040" },
                geometry: [
                  { lon: -43.95, lat: -19.92 },
                  { lon: -43.80, lat: -20.15 },
                ],
              },
              {
                type: "way",
                id: 102,
                // Sem tags.ref próprio: herda BR-040 da relation pai mesmo em highway=primary!
                tags: { highway: "primary" },
                geometry: [
                  { lon: -43.80, lat: -20.15 },
                  { lon: -43.65, lat: -20.38 },
                ],
              },
            ],
          }),
        );
      });
    });

    // Porta fechada simula ECONNREFUSED (os error 111 do overpass-api.de em nuvem)
    const servidorFechado = http.createServer();
    await new Promise<void>((r) => servidorFechado.listen(0, "127.0.0.1", r));
    const portaRecusada = (servidorFechado.address() as { port: number }).port;
    await new Promise<void>((r) => servidorFechado.close(() => r()));

    await new Promise<void>((r) => espelhoTimeout.listen(0, "127.0.0.1", r));
    await new Promise<void>((r) => espelhoValido.listen(0, "127.0.0.1", r));

    const urlRecusada = `http://127.0.0.1:${portaRecusada}/api/interpreter`;
    const urlTimeout = `http://127.0.0.1:${(espelhoTimeout.address() as { port: number }).port}/api/interpreter`;
    const urlValida = `http://127.0.0.1:${(espelhoValido.address() as { port: number }).port}/api/interpreter`;

    try {
      const saude = new RegistroSaudeFontes();
      const rodovias = await coletarMalhaViariaHierarquicaOsm(PICOS_MG, {
        endpointsOverpass: [urlRecusada, urlTimeout, urlValida],
        saude,
      });

      assert.equal(requisicoesEspelhoTimeout, 1);
      assert.equal(requisicoesEspelhoValido, 1);
      assert.ok(
        calcularHashCatalogoViario(PICOS_MG).startsWith("osm-br-v6-"),
        "Hash deve avançar para v6 para substituir cache truncado v5 nos clientes",
      );
      assert.ok(
        queryRecebida.includes('relation["route"="road"]["ref"~"BR-"]'),
        "Deve consultar relações de rota BR-xxx em O(1) para cobrir motorway, trunk e primary sem varredura lenta",
      );
      // Dois fragmentos colineares contíguos da BR-040 devem ser costurados em 1 polilinha contínua
      assert.equal(rodovias.length, 1);
      assert.equal(rodovias[0].codigo, "BR-040");
      assert.ok(rodovias[0].poligono.length >= 2);
      assert.deepEqual(rodovias[0].poligono[0], [-43.95, -19.92]);
      assert.deepEqual(
        rodovias[0].poligono[rodovias[0].poligono.length - 1],
        [-43.65, -20.38],
      );
      assert.equal(saude.paraJson()["overpass_osm"]?.status, "ok");
    } finally {
      espelhoTimeout.close();
      espelhoValido.close();
    }
  },
);

test(
  "Incêndios NASA FIRMS: consulta os 3 satélites polares VIIRS (SNPP, NOAA-20, NOAA-21), deduplica células e publica pluma vertical sem vento inventado",
  async () => {
    const sensoresConsultados: string[] = [];

    const servidor = http.createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (u.pathname.startsWith("/api/area/csv/")) {
        const partes = u.pathname.split("/");
        // /api/area/csv/<KEY>/<SENSOR>/<BBOX>/1
        const sensor = partes[5];
        sensoresConsultados.push(sensor);
        res.writeHead(200, { "content-type": "text/csv" });
        if (sensor === "VIIRS_SNPP_NRT") {
          res.end(
            [
              "latitude,longitude,frp,confidence,satellite",
              "-19.3400,-43.6200,18.0,nominal,N",
            ].join("\n"),
          );
          return;
        }
        if (sensor === "VIIRS_NOAA20_NRT") {
          // Mesma célula de 650m com potência maior + segundo foco vizinho para formar cluster
          res.end(
            [
              "latitude,longitude,frp,confidence,satellite",
              "-19.3404,-43.6203,24.5,nominal,N20",
              "-19.3520,-43.6310,16.5,high,N20",
            ].join("\n"),
          );
          return;
        }
        if (sensor === "VIIRS_NOAA21_NRT") {
          res.end("latitude,longitude,frp,confidence,satellite\n");
          return;
        }
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      const saude = new RegistroSaudeFontes();
      let resumoCapturado: import("../../../aresta_api/openapi/generated/ts/clima_dinamico.ts").ResumoBolhasIncendioR2 | null = null;
      const agoraFixo = new Date("2026-12-26T15:00:00.000Z");
      const bolhas = await coletarIncendiosFlorestaisContornos(
        PICOS_MG,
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
      assert.equal(saude.paraJson()["open_meteo_vento_incendio"], undefined);
      assert.equal(bolhas.length, 1);
      // Potência deduplicada: max(18.0, 24.5) + 16.5 = 41.0 MW (sem somar 18.0 + 24.5!)
      assert.equal(bolhas[0].potencia_frp_mw, 41.0);
      // Resumo v2 preserva confidence e coletado_em determinístico
      assert.ok(resumoCapturado !== null);
      const resumo = resumoCapturado as import("../../../aresta_api/openapi/generated/ts/clima_dinamico.ts").ResumoBolhasIncendioR2;
      assert.equal(resumo.total_focos, 2);
      assert.equal(resumo.fonte_satelite, "NASA_FIRMS_VIIRS_375M");
      assert.equal(resumo.coletado_em, "2026-12-26T15:00:00.000Z");
      assert.deepEqual(
        resumo.focos.map((f) => f.confianca).sort(),
        ["high", "nominal"],
      );
    } finally {
      servidor.close();
    }
  },
);

test(
  "Incêndios: sem NASA_FIRMS_MAP_KEY opera direto no INPE sem falha falsa; com chave configurada e erro HTTP na NASA registra falha e faz contingência para o INPE",
  async () => {
    let chamadasNasa = 0;
    const servidor = http.createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (u.pathname.startsWith("/api/area/csv/")) {
        chamadasNasa++;
        res.writeHead(403, { "content-type": "text/plain" });
        res.end("Invalid MAP_KEY");
        return;
      }
      if (u.pathname.startsWith("/inpe/focos_diario_br_")) {
        res.writeHead(200, { "content-type": "text/csv" });
        res.end(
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

    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      // 1. Sem chave configurada -> vai direto ao INPE sem registrar falha falsa em nasa_firms
      const saudeSemChave = new RegistroSaudeFontes();
      const bolhasSemChave = await coletarIncendiosFlorestaisContornos(
        PICOS_MG,
        "",
        [],
        saudeSemChave,
        {
          urlBaseNasaFirms: `${base}/api/area/csv`,
          urlBaseInpe: `${base}/inpe`,
        },
      );
      assert.equal(chamadasNasa, 0);
      assert.equal(bolhasSemChave.length, 1);
      assert.equal(saudeSemChave.paraJson()["nasa_firms"], undefined);
      assert.equal(saudeSemChave.paraJson()["inpe_bdqueimadas"]?.status, "ok");

      // 2. Com chave configurada e erro HTTP 403 -> registra falha real em nasa_firms e usa contingência INPE
      const saudeComChaveInvalida = new RegistroSaudeFontes();
      const bolhasFallback = await coletarIncendiosFlorestaisContornos(
        PICOS_MG,
        "CHAVE_INVALIDA",
        [],
        saudeComChaveInvalida,
        {
          urlBaseNasaFirms: `${base}/api/area/csv`,
          urlBaseInpe: `${base}/inpe`,
        },
      );
      assert.equal(chamadasNasa, 3);
      assert.equal(bolhasFallback.length, 1);
      assert.equal(
        saudeComChaveInvalida.paraJson()["nasa_firms"]?.status,
        "falha",
      );
      assert.equal(
        saudeComChaveInvalida.paraJson()["inpe_bdqueimadas"]?.status,
        "ok",
      );
    } finally {
      servidor.close();
    }
  },
);

test(
  "Incêndios: interrompe requisição travada do INPE via AbortSignal.timeout e registra falha explícita",
  async () => {
    const servidorTravado = http.createServer((_req, _res) => {
      // Intencionalmente não responde
    });
    await new Promise<void>((r) => servidorTravado.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidorTravado.address() as { port: number }).port}`;
    try {
      const saude = new RegistroSaudeFontes();
      let chamouResumo = false;
      await assert.rejects(
        coletarIncendiosFlorestaisContornos(PICOS_MG, "", [], saude, {
          urlBaseInpe: `${base}/inpe`,
          timeoutMs: 60,
          agora: new Date("2026-12-26T14:00:00.000Z"),
          onResumoColetado: () => {
            chamouResumo = true;
          },
        }),
        /INPE BDQueimadas indisponível/,
      );
      assert.equal(chamouResumo, false);
      assert.equal(saude.possuiFalha("inpe_bdqueimadas"), true);
    } finally {
      servidorTravado.close();
      servidorTravado.closeAllConnections?.();
    }
  },
);
