// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { calcularAreaAssinada, pontoEmPoligono } from "./geometria_contornos.ts";
import { extrairFocosDeCsv } from "./incendios_satelite.ts";
import { coletarContornosChuvaAoVivo } from "./fusao_contornos_chuva.ts";
import type { EstacaoPluviometricaCemaden } from "./pluviometros_cemaden.ts";
import { type PicoCoordenada, ZOOM_RADAR_RAINVIEWER } from "./tipos_clima.ts";
import { RegistroSaudeFontes } from "./saude_fontes.ts";

test(
  "Saúde das fontes: catálogo RainViewer fora do ar e tiles com falha ficam registrados em vez de engolidos",
  async () => {
    let modo: "catalogo_fora" | "tiles_falhando" = "catalogo_fora";
    const pngVazio = await gerarPngRgba256(() => [0, 0, 0, 0]);
    const servidor = http.createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;
      if (u.pathname === "/public/weather-maps.json") {
        if (modo === "catalogo_fora") {
          res.writeHead(500).end();
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            host: base,
            radar: { past: [{ time: 1795900000, path: "/v2/radar/agora" }] },
          }),
        );
        return;
      }
      if (u.pathname.startsWith("/v2/coverage/")) {
        res.writeHead(500).end();
        return;
      }
      if (u.pathname.startsWith("/v2/radar/agora/")) {
        const partes = u.pathname.split("/");
        // Falha determinística em metade dos tiles (tx par)
        if (Number(partes[6]) % 2 === 0) {
          res.writeHead(502).end();
          return;
        }
        res.writeHead(200, { "content-type": "image/png" });
        res.end(pngVazio);
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => servidor.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;
    const picos: PicoCoordenada[] = [
      { id: "cipo", latitude: -19.32, longitude: -43.61 },
    ];

    try {
      const saudeCatalogo = new RegistroSaudeFontes();
      await coletarContornosChuvaAoVivo(picos, {
        urlRainViewerMapas: `${base}/public/weather-maps.json`,
        saude: saudeCatalogo,
      });
      assert.equal(saudeCatalogo.possuiFalha("rainviewer"), true);
      assert.equal(saudeCatalogo.paraJson()["radar_rainviewer"], undefined);
      assert.equal(saudeCatalogo.paraJson()["open_meteo_malha"], undefined);

      modo = "tiles_falhando";
      const saudeTiles = new RegistroSaudeFontes();
      await coletarContornosChuvaAoVivo(picos, {
        urlRainViewerMapas: `${base}/public/weather-maps.json`,
        saude: saudeTiles,
      });
      const json = saudeTiles.paraJson();
      assert.equal(json["rainviewer"].status, "parcial");
      assert.match(json["rainviewer"].detalhe, /tiles de radar falharam/);
      assert.match(json["rainviewer"].detalhe, /tiles de cobertura falharam/);
      assert.match(json["rainviewer"].detalhe, /quadro anterior/);
      // Sem chaves duplicadas/legadas de radar
      assert.equal(json["radar_rainviewer"], undefined);
      assert.equal(json["cobertura_radar"], undefined);
      assert.equal(json["radar_quadro_anterior"], undefined);
    } finally {
      servidor.close();
    }
  },
);

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunkPng(tipo: string, dados: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + dados.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, dados.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = tipo.charCodeAt(i);
  out.set(dados, 8);
  dv.setUint32(8 + dados.length, crc32(out.subarray(4, 8 + dados.length)), false);
  return out;
}

async function gerarPngRgba256(
  pintarPixel: (x: number, y: number) => [number, number, number, number],
): Promise<Uint8Array> {
  const bruto = new Uint8Array(256 * (1 + 256 * 4));
  let ptr = 0;
  for (let y = 0; y < 256; y++) {
    bruto[ptr++] = 0; // filtro None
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
  const assinatura = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, 256, false);
  dv.setUint32(4, 256, false);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA
  const cIhdr = chunkPng("IHDR", ihdr);
  const cIdat = chunkPng("IDAT", comprimido);
  const cIend = chunkPng("IEND", new Uint8Array(0));

  const total = assinatura.length + cIhdr.length + cIdat.length + cIend.length;
  const png = new Uint8Array(total);
  let off = 0;
  for (const parte of [assinatura, cIhdr, cIdat, cIend]) {
    png.set(parte, off);
    off += parte.length;
  }
  return png;
}

function lonLatParaPixelTile(lon: number, lat: number, zoom: number) {
  const escala = 256 * (1 << zoom);
  const px = ((lon + 180) / 360) * escala;
  const rad = (lat * Math.PI) / 180;
  const py =
    ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) * 0.5) *
    escala;
  return {
    tx: Math.floor(px / 256),
    ty: Math.floor(py / 256),
    lx: Math.floor(px) % 256,
    ly: Math.floor(py) % 256,
  };
}

test(
  "Radar-first z=7 (~1,1 km/px): célula real em Juiz de Fora permanece nítida e compacta sem inventar chuva em SP/BH/RJ",
  async () => {
    assert.equal(ZOOM_RADAR_RAINVIEWER, 7);
    const jfZ7 = lonLatParaPixelTile(-43.35, -21.76, 7);
    // No RainViewer /v2/coverage, alpha == 0 (transparente) = COBERTO por radar Doppler!
    const pngCoberto = await gerarPngRgba256(() => [0, 0, 0, 0]);
    const pngRadarVazio = await gerarPngRgba256(() => [0, 0, 0, 0]);
    const pngRadarJuizDeFora = await gerarPngRgba256((x, y) => {
      const dist = Math.hypot(x - jfZ7.lx, y - jfZ7.ly);
      // Célula localizada real apenas em Juiz de Fora (~10 km em z=7)
      if (dist <= 5.0) return [30, 90, 235, 235];
      return [0, 0, 0, 0];
    });

    const servidor = http.createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (u.pathname === "/public/weather-maps.json") {
        const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            host: base,
            radar: { past: [{ time: 1795900000, path: "/v2/radar/agora" }] },
          }),
        );
        return;
      }
      if (u.pathname.startsWith("/v2/coverage/")) {
        res.writeHead(200, { "content-type": "image/png" });
        res.end(pngCoberto);
        return;
      }
      if (u.pathname.startsWith("/v2/radar/agora/")) {
        const partes = u.pathname.split("/");
        const z = Number(partes[5]);
        const tx = Number(partes[6]);
        const ty = Number(partes[7]);
        res.writeHead(200, { "content-type": "image/png" });
        res.end(
          z === 7 && tx === jfZ7.tx && ty === jfZ7.ty
            ? pngRadarJuizDeFora
            : pngRadarVazio,
        );
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((resolve) => servidor.listen(0, "127.0.0.1", resolve));
    const porta = (servidor.address() as { port: number }).port;
    const base = `http://127.0.0.1:${porta}`;

    try {
      const picos: PicoCoordenada[] = [
        { id: "bh_cipo", latitude: -19.92, longitude: -43.94 },
        { id: "jf_mantiqueira", latitude: -21.76, longitude: -43.35 },
      ];
      const bolhas = await coletarContornosChuvaAoVivo(picos, {
        urlRainViewerMapas: `${base}/public/weather-maps.json`,
      });

      assert.equal(bolhas[0].fonte_deslocamento, "indisponivel");
      assert.equal(bolhas[0].vento_kmh, 0);
      assert.equal(
        bolhas.length,
        1,
        `Esperava apenas a célula real de Juiz de Fora, mas recebeu ${bolhas.length} bolhas`,
      );
      assert.ok(Math.abs(bolhas[0].lat - -21.76) < 0.25);
      assert.ok(Math.abs(bolhas[0].lon - -43.35) < 0.25);
      const areaCelulaJf = Math.abs(
        calcularAreaAssinada(bolhas[0].contorno_externo),
      );
      assert.ok(
        areaCelulaJf < 0.055,
        `Célula de Juiz de Fora ficou inflada (${areaCelulaJf.toFixed(4)} deg²); malha precisa ser fina!`,
      );

      // São Paulo (-46.63, -23.55) e Belo Horizonte (-43.94, -19.92) NÃO podem estar cobertos pela bolha!
      assert.equal(
        pontoEmPoligono(-46.63, -23.55, bolhas[0].contorno_externo),
        false,
      );
      assert.equal(
        pontoEmPoligono(-43.94, -19.92, bolhas[0].contorno_externo),
        false,
      );
    } finally {
      servidor.close();
    }
  },
);

test(
  "Zona cega sem cobertura de radar (alpha == 255): nenhuma chuva estimada por modelo e apenas pluviômetros físicos geram células",
  async () => {
    // No RainViewer /v2/coverage, alpha == 255 (máscara escura) = ZONA CEGA / OCEANO sem radar!
    const pngSemCobertura = await gerarPngRgba256(() => [0, 0, 0, 255]);
    const pngRadarVazio = await gerarPngRgba256(() => [0, 0, 0, 0]);

    const servidor = http.createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;
      if (u.pathname === "/public/weather-maps.json") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            host: base,
            radar: { past: [{ time: 1795900000, path: "/v2/radar/agora" }] },
          }),
        );
        return;
      }
      if (u.pathname.startsWith("/v2/coverage/")) {
        res.writeHead(200, { "content-type": "image/png" });
        res.end(pngSemCobertura);
        return;
      }
      if (u.pathname.startsWith("/v2/radar/agora/")) {
        res.writeHead(200, { "content-type": "image/png" });
        res.end(pngRadarVazio);
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((resolve) => servidor.listen(0, "127.0.0.1", resolve));
    const porta = (servidor.address() as { port: number }).port;
    const base = `http://127.0.0.1:${porta}`;

    try {
      const picos: PicoCoordenada[] = [
        { id: "diamantina", latitude: -18.24, longitude: -43.6 },
      ];
      const semPluviometros = await coletarContornosChuvaAoVivo(picos, {
        urlRainViewerMapas: `${base}/public/weather-maps.json`,
      });
      assert.equal(semPluviometros.length, 0);

      const estacaoDiamantina: EstacaoPluviometricaCemaden = {
        idEstacao: 9001,
        uf: "MG",
        cidade: "DIAMANTINA",
        nomeEstacao: "Diamantina Centro",
        latitude: -18.24,
        longitude: -43.6,
        mmHoraAoVivo: 6.0,
        acumulado1hMm: 6.0,
        acumulado24hMm: 14.0,
        idadeMinutos: 5,
        leituraEm: "2026-12-12T15:00:00.000Z",
      };
      const comPluviometro = await coletarContornosChuvaAoVivo(picos, {
        urlRainViewerMapas: `${base}/public/weather-maps.json`,
        estacoesCemaden: [estacaoDiamantina],
      });
      assert.equal(comPluviometro.length, 1);
      assert.ok(comPluviometro[0].intensidade_mm_h >= 2.0);
      assert.equal(comPluviometro[0].fonte_deslocamento, "indisponivel");
    } finally {
      servidor.close();
    }
  },
);

test(
  "Deslocamento por radar: célula que avançou para leste entre quadros de 20 min recebe rumo e velocidade medidos",
  async () => {
    const jfZ7 = lonLatParaPixelTile(-43.35, -21.76, 7);
    const deslocamentoPx = 12;
    const pngCoberto = await gerarPngRgba256(() => [0, 0, 0, 0]);
    const pngRadarVazio = await gerarPngRgba256(() => [0, 0, 0, 0]);
    const celula = (centroX: number) =>
      gerarPngRgba256((x, y) =>
        Math.hypot(x - centroX, y - jfZ7.ly) <= 20 ? [30, 90, 235, 235] : [0, 0, 0, 0]
      );
    const pngAgora = await celula(jfZ7.lx);
    const pngAntes = await celula(jfZ7.lx - deslocamentoPx);
    const instante = 1795900000;

    const servidor = http.createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;
      if (u.pathname === "/public/weather-maps.json") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            host: base,
            radar: {
              past: [
                { time: instante - 1200, path: "/v2/radar/antes" },
                { time: instante - 600, path: "/v2/radar/meio" },
                { time: instante, path: "/v2/radar/agora" },
              ],
            },
          }),
        );
        return;
      }
      if (u.pathname.startsWith("/v2/coverage/")) {
        res.writeHead(200, { "content-type": "image/png" });
        res.end(pngCoberto);
        return;
      }
      const partes = u.pathname.split("/");
      const ehTileCelula =
        Number(partes[5]) === 7 && Number(partes[6]) === jfZ7.tx && Number(partes[7]) === jfZ7.ty;
      if (u.pathname.startsWith("/v2/radar/agora/") || u.pathname.startsWith("/v2/radar/antes/")) {
        res.writeHead(200, { "content-type": "image/png" });
        res.end(
          ehTileCelula
            ? (u.pathname.startsWith("/v2/radar/agora/") ? pngAgora : pngAntes)
            : pngRadarVazio,
        );
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((resolve) => servidor.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      const saude = new RegistroSaudeFontes();
      const bolhas = await coletarContornosChuvaAoVivo(
        [{ id: "jf_mantiqueira", latitude: -21.76, longitude: -43.35 }],
        { urlRainViewerMapas: `${base}/public/weather-maps.json`, saude },
      );

      assert.equal(bolhas.length, 1);
      const bolha = bolhas[0];
      assert.equal(bolha.fonte_deslocamento, "radar");
      assert.ok(
        Math.abs(bolha.deslocamento_rumo_graus - 90) <= 25,
        `rumo ${bolha.deslocamento_rumo_graus} deveria apontar para leste`,
      );
      // 12 px em z=7 (~1,15 km/px) em 20 min ≈ 41 km/h, medido na grade fina de ~8 km
      assert.ok(
        bolha.deslocamento_kmh >= 20 && bolha.deslocamento_kmh <= 70,
        `velocidade ${bolha.deslocamento_kmh} fora da faixa plausível`,
      );
      // Campos depreciados espelham o deslocamento medido
      assert.equal(bolha.vento_rumo_graus, bolha.deslocamento_rumo_graus);
      assert.equal(bolha.vento_kmh, bolha.deslocamento_kmh);
      assert.equal(saude.paraJson()["rainviewer"].status, "ok");
      assert.equal(saude.paraJson()["radar_quadro_anterior"], undefined);
    } finally {
      servidor.close();
    }
  },
);

test(
  "Deduplicação de incêndios GOES/VIIRS: elimina inflação de FRP por varreduras repetidas",
  () => {
    const csvInpe = [
      "lat,lon,frp,satelite,confidence,id_area_industrial,precipitacao,risco_fogo",
      // Reflexo solar fraco isolado do GOES-19 (4km, < 8 MW) -> deve ser descartado
      "-19.5000,-43.8000,4.2,GOES-19,80,0,0.0,0.8",
      // 3 varreduras repetidas de 10 min do GOES-19 sobre o MESMO incêndio intenso -> não pode somar 3x 80 = 240 MW!
      "-19.3100,-43.6000,78.0,GOES-19,90,0,0.0,0.9",
      "-19.3108,-43.6005,84.0,GOES-19,90,0,0.0,0.9",
      "-19.3102,-43.5998,81.0,GOES-19,90,0,0.0,0.9",
      // Foco polar de alta resolução NASA VIIRS 375m (NPP-375) de 5.5 MW -> preservado!
      "-19.4200,-43.7100,5.5,NPP-375,nominal,0,0.0,0.9",
    ].join("\n");

    const focos = extrairFocosDeCsv(
      csvInpe,
      "lat",
      "lon",
      "frp",
      "INPE_NASA_VIIRS",
    );
    assert.equal(focos.length, 2, "Deve restar apenas 1 célula deduplicada GOES + 1 foco polar VIIRS");
    const somaFrp = focos.reduce((acc, f) => acc + f.frpMw, 0);
    assert.equal(somaFrp, 89.5);
  },
);
