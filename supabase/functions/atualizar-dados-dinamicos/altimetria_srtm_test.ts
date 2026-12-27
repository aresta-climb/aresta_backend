// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertExists, assertRejects } from "@std/assert";
import {
  decodificarPngTerrarium256,
  extrairCotasSrtm30m,
} from "./altimetria_srtm.ts";
import { DIMENSAO_GRADE_DEM } from "./tipos_clima.ts";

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

function criarChunkPng(tipo: string, dados: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + dados.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, dados.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = tipo.charCodeAt(i);
  out.set(dados, 8);
  dv.setUint32(8 + dados.length, crc32(out.subarray(4, 8 + dados.length)), false);
  return out;
}

function altitudeParaRgbTerrarium(altitudeM: number): [number, number, number] {
  const escalado = Math.max(0, Math.round((altitudeM + 32768) * 256));
  const r = (escalado >>> 16) & 0xff;
  const g = (escalado >>> 8) & 0xff;
  const b = escalado & 0xff;
  return [r, g, b];
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

async function construirPngTerrariumTeste(opcoes: {
  largura?: number;
  altura?: number;
  bits?: number;
  tipoCor?: number;
  altitudeFn: (x: number, y: number) => number;
  filtroPorLinha?: (y: number) => 0 | 1 | 2 | 3 | 4;
}): Promise<Uint8Array> {
  const largura = opcoes.largura ?? 256;
  const altura = opcoes.altura ?? 256;
  const bits = opcoes.bits ?? 8;
  const tipoCor = opcoes.tipoCor ?? 2; // RGB
  const bpp = tipoCor === 6 ? 4 : 3;
  const stride = largura * bpp;

  const bruto = new Uint8Array(altura * (1 + stride));
  const linhaAnterior = new Uint8Array(stride);
  const linhaAtual = new Uint8Array(stride);
  let ptr = 0;

  for (let y = 0; y < altura; y++) {
    for (let x = 0; x < largura; x++) {
      const [r, g, b] = altitudeParaRgbTerrarium(opcoes.altitudeFn(x, y));
      const off = x * bpp;
      linhaAtual[off] = r;
      linhaAtual[off + 1] = g;
      linhaAtual[off + 2] = b;
      if (bpp === 4) linhaAtual[off + 3] = 255;
    }

    const filtro = opcoes.filtroPorLinha ? opcoes.filtroPorLinha(y) : 0;
    bruto[ptr++] = filtro;
    for (let i = 0; i < stride; i++) {
      const v = linhaAtual[i];
      const esq = i >= bpp ? linhaAtual[i - bpp] : 0;
      const cima = linhaAnterior[i];
      const diag = i >= bpp ? linhaAnterior[i - bpp] : 0;
      let codificado = v;
      if (filtro === 1) codificado = (v - esq) & 0xff;
      else if (filtro === 2) codificado = (v - cima) & 0xff;
      else if (filtro === 3) codificado = (v - ((esq + cima) >> 1)) & 0xff;
      else if (filtro === 4) codificado = (v - paethPredictor(esq, cima, diag)) & 0xff;
      bruto[ptr++] = codificado;
    }
    linhaAnterior.set(linhaAtual);
  }

  const comprimido = new Uint8Array(
    await new Response(
      new Blob([bruto]).stream().pipeThrough(new CompressionStream("deflate")),
    ).arrayBuffer(),
  );

  const assinatura = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, largura, false);
  dv.setUint32(4, altura, false);
  ihdr[8] = bits;
  ihdr[9] = tipoCor;

  const partes = [
    assinatura,
    criarChunkPng("IHDR", ihdr),
    criarChunkPng("IDAT", comprimido),
    criarChunkPng("IEND", new Uint8Array(0)),
  ];
  const total = partes.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const parte of partes) {
    out.set(parte, cursor);
    cursor += parte.length;
  }
  return out;
}

Deno.test("altimetria_srtm: decodificarPngTerrarium256 suporta RGB, RGBA e todos os 5 filtros PNG (0..4)", async () => {
  const pngRgb = await construirPngTerrariumTeste({
    tipoCor: 2,
    altitudeFn: (x, y) => 800 + x * 2 + y * 0.5,
    filtroPorLinha: (y) => (y % 5) as 0 | 1 | 2 | 3 | 4,
  });
  const elevacoesRgb = await decodificarPngTerrarium256(pngRgb);
  assertEquals(elevacoesRgb.length, 256 * 256);
  assertEquals(Math.round(elevacoesRgb[0]), 800);
  assertEquals(Math.round(elevacoesRgb[10 * 256 + 20]), 800 + 40 + 5);
  assertEquals(Math.round(elevacoesRgb[100 * 256 + 150]), 800 + 300 + 50);

  const pngRgba = await construirPngTerrariumTeste({
    tipoCor: 6,
    altitudeFn: () => 1234.5,
    filtroPorLinha: () => 4,
  });
  const elevacoesRgba = await decodificarPngTerrarium256(pngRgba);
  assertEquals(Math.abs(elevacoesRgba[5 * 256 + 5] - 1234.5) < 0.02, true);
});

Deno.test("altimetria_srtm: decodificarPngTerrarium256 rejeita assinatura, bits/cor e dimensões inválidas", async () => {
  await assertRejects(
    () => decodificarPngTerrarium256(new Uint8Array([0, 1, 2, 3])),
    Error,
    "Assinatura PNG inválida",
  );

  const pngDimensaoErrada = await construirPngTerrariumTeste({
    largura: 64,
    altura: 64,
    altitudeFn: () => 100,
  });
  await assertRejects(
    () => decodificarPngTerrarium256(pngDimensaoErrada),
    Error,
    "Dimensão inesperada",
  );

  const pngBitsInvalidos = await construirPngTerrariumTeste({
    bits: 16,
    tipoCor: 2,
    altitudeFn: () => 100,
  });
  await assertRejects(
    () => decodificarPngTerrarium256(pngBitsInvalidos),
    Error,
    "não suportado",
  );
});

Deno.test("altimetria_srtm: extrairCotasSrtm30m amostra DEM 13x13 via servidor HTTP real, reutiliza cache de tiles e propaga erro HTTP", async () => {
  const pngTile = await construirPngTerrariumTeste({
    tipoCor: 2,
    altitudeFn: (x, y) => 900 + Math.round(Math.sin(x / 30) * 120 + Math.cos(y / 30) * 80),
  });

  const tilesRequisitados: string[] = [];
  let simularErro = false;
  const ac = new AbortController();
  const servidor = Deno.serve(
    { port: 0, hostname: "127.0.0.1", signal: ac.signal, onListen: () => {} },
    (req) => {
      const path = new URL(req.url).pathname;
      tilesRequisitados.push(path);
      if (simularErro) {
        return new Response("erro upstream", { status: 503 });
      }
      return new Response(new Uint8Array(pngTile), {
        status: 200,
        headers: { "Content-Type": "image/png" },
      });
    },
  );

  try {
    const baseUrl = `http://127.0.0.1:${servidor.addr.port}`;
    const cotas = await extrairCotasSrtm30m(
      [{ id: "br_mg_serra_cipo", latitude: -19.34, longitude: -43.62 }],
      { urlBaseTerrarium: baseUrl },
    );

    const cota = cotas["br_mg_serra_cipo"];
    assertExists(cota.grade_dem_m);
    assertExists(cota.altitude_ponto_m);
    assertEquals(cota.dimensao_grade, DIMENSAO_GRADE_DEM);
    assertEquals(cota.grade_dem_m.length, DIMENSAO_GRADE_DEM * DIMENSAO_GRADE_DEM);
    assertEquals(cota.altitude_base_m <= cota.altitude_ponto_m, true);
    assertEquals(cota.altitude_ponto_m <= cota.altitude_pico_m, true);
    // Todos os ~400 pontos ao redor de 1 pico caem em poucos tiles graças ao cacheTiles!
    assertEquals(tilesRequisitados.length <= 4, true);

    simularErro = true;
    await assertRejects(
      () =>
        extrairCotasSrtm30m(
          [{ id: "br_mg_erro", latitude: -19.34, longitude: -43.62 }],
          { urlBaseTerrarium: baseUrl },
        ),
      Error,
      "HTTP 503",
    );
  } finally {
    ac.abort();
    await servidor.finished;
  }
});
