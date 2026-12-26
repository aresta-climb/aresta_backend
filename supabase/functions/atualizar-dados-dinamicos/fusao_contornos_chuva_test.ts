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
      assert.equal(saude.possuiFalha("rainviewer"), true);
      assert.equal(saude.paraJson()["radar_rainviewer"], undefined);
      // Princípio XI: em falha total do RainViewer, não fabrica coberto: false
      assert.deepEqual(observacoesRadar, {});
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

test(
  "fusao_contornos_chuva: pré-filtra estações CEMADEN por região e amostra radar pontual de calibração fora da região pública sem criar bolha pública",
  async () => {
    const { CompressionStream: CS } = globalThis;
    async function pngSolido(r: number, g: number, b: number, a: number) {
      const bruto = new Uint8Array(256 * (1 + 256 * 4));
      let p = 0;
      for (let y = 0; y < 256; y++) {
        bruto[p++] = 0;
        for (let x = 0; x < 256; x++) {
          bruto[p++] = r;
          bruto[p++] = g;
          bruto[p++] = b;
          bruto[p++] = a;
        }
      }
      const idat = new Uint8Array(
        await new Response(new Blob([bruto]).stream().pipeThrough(new CS("deflate")))
          .arrayBuffer(),
      );
      const crc = (buf: Uint8Array) => {
        let c = 0xffffffff;
        for (let i = 0; i < buf.length; i++) {
          c ^= buf[i];
          for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
        }
        return (c ^ 0xffffffff) >>> 0;
      };
      const mk = (t: string, d: Uint8Array) => {
        const o = new Uint8Array(12 + d.length);
        const dv = new DataView(o.buffer);
        dv.setUint32(0, d.length, false);
        for (let i = 0; i < 4; i++) o[4 + i] = t.charCodeAt(i);
        o.set(d, 8);
        dv.setUint32(8 + d.length, crc(o.subarray(4, 8 + d.length)), false);
        return o;
      };
      const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
      const ihdr = new Uint8Array(13);
      new DataView(ihdr.buffer).setUint32(0, 256, false);
      new DataView(ihdr.buffer).setUint32(4, 256, false);
      ihdr[8] = 8;
      ihdr[9] = 6;
      const c1 = mk("IHDR", ihdr);
      const c2 = mk("IDAT", idat);
      const c3 = mk("IEND", new Uint8Array(0));
      const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
      out.set(sig, 0);
      out.set(c1, sig.length);
      out.set(c2, sig.length + c1.length);
      out.set(c3, sig.length + c1.length + c2.length);
      return out;
    }

    // Radar seco em MG, mas com chuva forte em Manaus (ponto privado fora das regiões públicas!)
    const pngSeco = await pngSolido(0, 0, 0, 0);
    const pngChuvaForte = await pngSolido(220, 40, 20, 220); // núcleo severo > 5.5 mm/h
    const pngCoberto = await pngSolido(0, 0, 0, 0); // alpha < 90 = coberto!

    const servidor = http.createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;
      if (u.pathname === "/public/weather-maps.json") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            host: base,
            radar: { past: [{ time: 1796513400, path: "/v2/radar/q" }] },
          }),
        );
        return;
      }
      if (u.pathname.startsWith("/v2/coverage/")) {
        res.writeHead(200, { "content-type": "image/png" });
        res.end(pngCoberto);
        return;
      }
      if (u.pathname.startsWith("/v2/radar/q/")) {
        // Manaus (-3.1, -60.0) cai em tile z=7 com tx=42, ty=65 (enquanto BH é tx=48, ty=71)
        const ehManaus = u.pathname.includes("/7/42/");
        res.writeHead(200, { "content-type": "image/png" });
        res.end(ehManaus ? pngChuvaForte : pngSeco);
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      const obsPublicas: Record<string, ObservacaoRadarPicoR2> = {};
      const obsPrivadas: Record<string, ObservacaoRadarPicoR2> = {};
      const estacaoManausDistante: EstacaoPluviometricaCemaden = {
        ...ESTACAO_CURRAL,
        idEstacao: 9999,
        uf: "AM",
        latitude: -3.1,
        longitude: -60.0,
        mmHoraAoVivo: 15.0,
      };
      const bolhas = await coletarContornosChuvaAoVivo(
        [{ id: "br_mg_curral", latitude: -19.92, longitude: -43.94 }],
        {
          urlRainViewerMapas: `${base}/public/weather-maps.json`,
          estacoesCemaden: [estacaoManausDistante], // fora do bbox de MG -> pré-filtrada!
          observacoesRadarPorPico: obsPublicas,
          pontosCalibracao: [
            { id: "cal_am_manaus", latitude: -3.1, longitude: -60.0 },
          ],
          observacoesRadarPorPontoCalibracao: obsPrivadas,
        },
      );

      // Nenhuma bolha pública criada em Manaus!
      assert.deepEqual(bolhas, []);
      assert.deepEqual(Object.keys(obsPublicas), ["br_mg_curral"]);
      assert.equal(obsPublicas.br_mg_curral.coberto, true);
      assert.equal(obsPublicas.br_mg_curral.taxa_mm_h, 0);
      // Ponto privado em Manaus foi amostrado pontualmente no radar!
      assert.deepEqual(Object.keys(obsPrivadas), ["cal_am_manaus"]);
      assert.equal(obsPrivadas.cal_am_manaus.coberto, true);
      assert.equal(obsPrivadas.cal_am_manaus.baixa_altitude, true);
      assert.ok((obsPrivadas.cal_am_manaus.taxa_mm_h ?? 0) >= 5.0);
    } finally {
      servidor.close();
    }
  },
);
