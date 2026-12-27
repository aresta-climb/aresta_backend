// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import type { ObservacaoRadarPicoR2 } from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import { coletarContornosChuvaAoVivo } from "./fusao_contornos_chuva.ts";
import { calcularAreaAssinada, pontoEmPoligono } from "./geometria_contornos.ts";
import type { EstacaoPluviometricaCemaden } from "./pluviometros_cemaden.ts";
import { RegistroSaudeFontes } from "./saude_fontes.ts";
import { type PicoCoordenada, ZOOM_RADAR_RAINVIEWER } from "./tipos_clima.ts";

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

async function gerarPngRgba256Radar(
  pintarPixel: (x: number, y: number) => [number, number, number, number],
): Promise<Uint8Array> {
  const bruto = new Uint8Array(256 * (1 + 256 * 4));
  let ptr = 0;
  for (let y = 0; y < 256; y++) {
    bruto[ptr++] = 0;
    for (let x = 0; x < 256; x++) {
      const [r, g, b, a] = pintarPixel(x, y);
      bruto[ptr++] = r;
      bruto[ptr++] = g;
      bruto[ptr++] = b;
      bruto[ptr++] = a;
    }
  }
  const comprimido = new Uint8Array(
    await new Response(
      new Blob([bruto]).stream().pipeThrough(new CompressionStream("deflate")),
    ).arrayBuffer(),
  );
  const crc32 = (buf: Uint8Array) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i];
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (tipo: string, dados: Uint8Array) => {
    const out = new Uint8Array(12 + dados.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, dados.length, false);
    for (let i = 0; i < 4; i++) out[4 + i] = tipo.charCodeAt(i);
    out.set(dados, 8);
    dv.setUint32(8 + dados.length, crc32(out.subarray(4, 8 + dados.length)), false);
    return out;
  };
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = new Uint8Array(13);
  new DataView(ihdr.buffer).setUint32(0, 256, false);
  new DataView(ihdr.buffer).setUint32(4, 256, false);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const partes = [sig, chunk("IHDR", ihdr), chunk("IDAT", comprimido), chunk("IEND", new Uint8Array(0))];
  const out = new Uint8Array(partes.reduce((a, p) => a + p.length, 0));
  let off = 0;
  for (const p of partes) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function lonLatParaPixelTileRadar(lon: number, lat: number, zoom: number) {
  const escala = 256 * (1 << zoom);
  const px = ((lon + 180) / 360) * escala;
  const rad = (lat * Math.PI) / 180;
  const py = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) * 0.5) * escala;
  return {
    tx: Math.floor(px / 256),
    ty: Math.floor(py / 256),
    lx: Math.floor(px) % 256,
    ly: Math.floor(py) % 256,
  };
}

test(
  "fusao_contornos_chuva: precisão radar z=7 (célula compacta em JF sem inflar SP/BH, tiles falhos parciais, zona cega e deslocamento entre quadros)",
  async () => {
    assert.equal(ZOOM_RADAR_RAINVIEWER, 7);
    const jfZ7 = lonLatParaPixelTileRadar(-43.35, -21.76, 7);
    const pngCoberto = await gerarPngRgba256Radar(() => [0, 0, 0, 0]);
    const pngSemCobertura = await gerarPngRgba256Radar(() => [0, 0, 0, 255]);
    const pngVazio = await gerarPngRgba256Radar(() => [0, 0, 0, 0]);
    const pngJf = await gerarPngRgba256Radar((x, y) =>
      Math.hypot(x - jfZ7.lx, y - jfZ7.ly) <= 5.0 ? [30, 90, 235, 235] : [0, 0, 0, 0]
    );
    const celulaGrande = (cx: number) =>
      gerarPngRgba256Radar((x, y) =>
        Math.hypot(x - cx, y - jfZ7.ly) <= 20 ? [30, 90, 235, 235] : [0, 0, 0, 0]
      );
    const pngAgoraMov = await celulaGrande(jfZ7.lx);
    const pngAntesMov = await celulaGrande(jfZ7.lx - 12);

    let modo: "jf_nitida" | "tiles_parciais" | "zona_cega" | "deslocamento" = "jf_nitida";
    const instante = 1795900000;

    const servidor = http.createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;
      if (u.pathname === "/public/weather-maps.json") {
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            host: base,
            radar: {
              past: modo === "deslocamento"
                ? [
                  { time: instante - 1200, path: "/v2/radar/antes" },
                  { time: instante - 600, path: "/v2/radar/meio" },
                  { time: instante, path: "/v2/radar/agora" },
                ]
                : [{ time: instante, path: "/v2/radar/agora" }],
            },
          }),
        );
        return;
      }
      if (u.pathname.startsWith("/v2/coverage/")) {
        if (modo === "tiles_parciais") {
          res.writeHead(500).end();
          return;
        }
        res.writeHead(200, { "content-type": "image/png" }).end(
          modo === "zona_cega" ? pngSemCobertura : pngCoberto,
        );
        return;
      }
      const partes = u.pathname.split("/");
      const ehTileJf =
        Number(partes[5]) === 7 && Number(partes[6]) === jfZ7.tx && Number(partes[7]) === jfZ7.ty;
      if (modo === "tiles_parciais" && Number(partes[6]) % 2 === 0) {
        res.writeHead(502).end();
        return;
      }
      res.writeHead(200, { "content-type": "image/png" });
      if (modo === "jf_nitida") {
        res.end(ehTileJf ? pngJf : pngVazio);
      } else if (modo === "deslocamento") {
        res.end(
          ehTileJf ? (u.pathname.startsWith("/v2/radar/agora/") ? pngAgoraMov : pngAntesMov) : pngVazio,
        );
      } else {
        res.end(pngVazio);
      }
    });
    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      // 1. Célula compacta em Juiz de Fora sem invadir SP/BH
      const picosJf: PicoCoordenada[] = [
        { id: "bh_cipo", latitude: -19.92, longitude: -43.94 },
        { id: "jf_mantiqueira", latitude: -21.76, longitude: -43.35 },
      ];
      const bolhasJf = await coletarContornosChuvaAoVivo(picosJf, {
        urlRainViewerMapas: `${base}/public/weather-maps.json`,
      });
      assert.equal(bolhasJf.length, 1);
      assert.equal(bolhasJf[0].fonte_deslocamento, "indisponivel");
      assert.ok(Math.abs(calcularAreaAssinada(bolhasJf[0].contorno_externo)) < 0.055);
      assert.equal(pontoEmPoligono(-46.63, -23.55, bolhasJf[0].contorno_externo), false);
      assert.equal(pontoEmPoligono(-43.94, -19.92, bolhasJf[0].contorno_externo), false);

      // 2. Falha parcial em tiles registra status parcial sob rainviewer
      modo = "tiles_parciais";
      const saudeParcial = new RegistroSaudeFontes();
      await coletarContornosChuvaAoVivo(
        [{ id: "cipo", latitude: -19.32, longitude: -43.61 }],
        { urlRainViewerMapas: `${base}/public/weather-maps.json`, saude: saudeParcial },
      );
      assert.equal(saudeParcial.paraJson()["rainviewer"].status, "parcial");

      // 3. Zona cega (alpha == 255): zero chuva sem pluviômetro, 1 célula com pluviômetro físico
      modo = "zona_cega";
      const picosDiamantina: PicoCoordenada[] = [
        { id: "diamantina", latitude: -18.24, longitude: -43.6 },
      ];
      assert.equal(
        (
          await coletarContornosChuvaAoVivo(picosDiamantina, {
            urlRainViewerMapas: `${base}/public/weather-maps.json`,
          })
        ).length,
        0,
      );
      const comPluv = await coletarContornosChuvaAoVivo(picosDiamantina, {
        urlRainViewerMapas: `${base}/public/weather-maps.json`,
        estacoesCemaden: [{ ...ESTACAO_CURRAL, latitude: -18.24, longitude: -43.6, mmHoraAoVivo: 6.0 }],
      });
      assert.equal(comPluv.length, 1);

      // 4. Deslocamento real para leste (~90 graus, 20-70 km/h)
      modo = "deslocamento";
      const saudeMov = new RegistroSaudeFontes();
      const bolhasMov = await coletarContornosChuvaAoVivo(
        [{ id: "jf_mantiqueira", latitude: -21.76, longitude: -43.35 }],
        { urlRainViewerMapas: `${base}/public/weather-maps.json`, saude: saudeMov },
      );
      assert.equal(bolhasMov.length, 1);
      assert.equal(bolhasMov[0].fonte_deslocamento, "radar");
      assert.ok(Math.abs(bolhasMov[0].deslocamento_rumo_graus - 90) <= 25);
      assert.ok(bolhasMov[0].deslocamento_kmh >= 20 && bolhasMov[0].deslocamento_kmh <= 70);
      assert.equal(saudeMov.paraJson()["rainviewer"].status, "ok");
    } finally {
      servidor.close();
    }
  },
);
