// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import {
  amostrarRadarComCobertura,
  amostrarTaxaRadarMmHora,
  carregarMosaicoRadarParaPontos,
  type MetadadosRadarAoVivo,
} from "./radar_chuva_rainviewer.ts";

async function criarPngSolido256(
  r: number,
  g: number,
  b: number,
  a: number,
): Promise<Uint8Array> {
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
    await new Response(
      new Blob([bruto]).stream().pipeThrough(new CompressionStream("deflate")),
    ).arrayBuffer(),
  );
  const crc32 = (buf: Uint8Array): number => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i];
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (tipo: string, dados: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + dados.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, dados.length, false);
    for (let i = 0; i < 4; i++) out[4 + i] = tipo.charCodeAt(i);
    out.set(dados, 8);
    dv.setUint32(
      8 + dados.length,
      crc32(out.subarray(4, 8 + dados.length)),
      false,
    );
    return out;
  };
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = new Uint8Array(13);
  new DataView(ihdr.buffer).setUint32(0, 256, false);
  new DataView(ihdr.buffer).setUint32(4, 256, false);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const c1 = chunk("IHDR", ihdr);
  const c2 = chunk("IDAT", idat);
  const c3 = chunk("IEND", new Uint8Array(0));
  const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  out.set(sig, 0);
  out.set(c1, sig.length);
  out.set(c2, sig.length + c1.length);
  out.set(c3, sig.length + c1.length + c2.length);
  return out;
}

test(
  "radar_chuva_rainviewer: carregarMosaicoRadarParaPontos retorna null para lista vazia ou falha total de tiles com cache vazio",
  async () => {
    const servidor = http.createServer((_req, res) => {
      res.writeHead(503).end();
    });
    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;
    try {
      const meta: MetadadosRadarAoVivo = {
        host: base,
        caminhoQuadroAtual: "/v2/radar/atu",
        caminhoQuadroAnterior: null,
        intervaloMinutos: null,
      };
      // Lista vazia -> null sem nenhuma requisição HTTP
      const vazio = await carregarMosaicoRadarParaPontos(
        meta,
        [],
        new Map(),
        new Map(),
      );
      assert.equal(vazio, null);

      // Falha total de tiles e cache vazio -> null
      const falhaTotal = await carregarMosaicoRadarParaPontos(
        meta,
        [{ latitude: -3.1, longitude: -60.0 }],
        new Map(),
        new Map(),
        { timeoutMs: 2_000 },
      );
      assert.equal(falhaTotal, null);
    } finally {
      servidor.close();
    }
  },
);

test(
  "radar_chuva_rainviewer: carregarMosaicoRadarParaPontos baixa apenas tiles ausentes, reaproveita cache e amostra taxa/cobertura",
  async () => {
    const pngChuva = await criarPngSolido256(220, 40, 20, 220);
    const pngCoberto = await criarPngSolido256(0, 0, 0, 0);
    const urlsBaixadas: string[] = [];

    const servidor = http.createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      urlsBaixadas.push(u.pathname);
      if (u.pathname.startsWith("/v2/coverage/")) {
        res.writeHead(200, { "content-type": "image/png" }).end(pngCoberto);
        return;
      }
      if (u.pathname.startsWith("/v2/radar/atu/")) {
        res.writeHead(200, { "content-type": "image/png" }).end(pngChuva);
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      const meta: MetadadosRadarAoVivo = {
        host: base,
        caminhoQuadroAtual: "/v2/radar/atu",
        caminhoQuadroAnterior: null,
        intervaloMinutos: null,
      };
      const cacheRadar = new Map<string, Float32Array>();
      const cacheCov = new Map<string, Uint8Array>();

      // 1ª chamada baixa tiles de Manaus (-3.1, -60.0)
      const mosaico1 = await carregarMosaicoRadarParaPontos(
        meta,
        [{ latitude: -3.1, longitude: -60.0 }],
        cacheRadar,
        cacheCov,
      );
      assert.ok(mosaico1);
      const totalPrimeira = urlsBaixadas.length;
      assert.ok(totalPrimeira >= 2);

      const amostra = amostrarRadarComCobertura(mosaico1, -3.1, -60.0, 0.01, 0.01);
      assert.equal(amostra.cobertoPorRadar, true);
      assert.ok(amostra.mmHora >= 5.0);
      assert.ok(amostrarTaxaRadarMmHora(mosaico1, -3.1, -60.0, 0.01, 0.01) >= 5.0);

      // 2ª chamada para o mesmo ponto reaproveita 100% do cache (zero novas requisições HTTP)
      const mosaico2 = await carregarMosaicoRadarParaPontos(
        meta,
        [{ latitude: -3.1, longitude: -60.0 }],
        cacheRadar,
        cacheCov,
      );
      assert.ok(mosaico2);
      assert.equal(urlsBaixadas.length, totalPrimeira);
    } finally {
      servidor.close();
    }
  },
);
