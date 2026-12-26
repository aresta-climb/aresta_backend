// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals } from "@std/assert";
import http from "node:http";
import { RelatorSentryFake } from "../compartilhado/relator_sentry_fake.ts";
import {
  calcularAtrasoRetryAfterMs,
  coletarQuadrosPardig,
  extrairPrecipitacaoDeBufferPardig,
  formatarCarimboPardig,
  PARDIG_TOTAL_BYTES,
  PARDIG_TOTAL_LONS,
} from "./coletor_pardig_zarr.ts";
import { RegistroSaudeFontes } from "./saude_fontes.ts";
import type { PicoCoordenada } from "./tipos_clima.ts";

/**
 * Codifica um frame RFC 8878 Zstd válido de tamanho `PARDIG_TOTAL_BYTES` (~25,9 MB)
 * usando blocos RLE (zeros) para o fundo e blocos RAW apenas nas janelas que possuem
 * valores de precipitação não nulos, mantendo o payload de teste < 32 KB.
 */
function criarChunkZstdPardig(
  celulas: Array<{ idxLat: number; idxLon: number; valorMh: number }>,
): Uint8Array<ArrayBuffer> {
  const MAX_BLOCO = 128 * 1024; // 131072 bytes
  const blocosAlterados = new Map<number, Uint8Array>();

  for (const cel of celulas) {
    const byteOffset = (cel.idxLat * PARDIG_TOTAL_LONS + cel.idxLon) * 4;
    const idxBloco = Math.floor(byteOffset / MAX_BLOCO);
    const inicioBloco = idxBloco * MAX_BLOCO;
    const tamBloco = Math.min(MAX_BLOCO, PARDIG_TOTAL_BYTES - inicioBloco);
    let bufBloco = blocosAlterados.get(idxBloco);
    if (!bufBloco) {
      bufBloco = new Uint8Array(tamBloco);
      blocosAlterados.set(idxBloco, bufBloco);
    }
    const dv = new DataView(bufBloco.buffer);
    dv.setFloat32(byteOffset - inicioBloco, cel.valorMh, true);
  }

  const totalBlocos = Math.ceil(PARDIG_TOTAL_BYTES / MAX_BLOCO);
  const partes: Uint8Array[] = [];

  // Header Zstd: Magic (4B) + FHD (0xA0 = FCS_Field_Size=2 [4B] | Single_Segment=1) + FCS (uint32 LE)
  const header = new Uint8Array(9);
  header.set([0x28, 0xb5, 0x2f, 0xfd, 0xa0], 0);
  new DataView(header.buffer).setUint32(5, PARDIG_TOTAL_BYTES, true);
  partes.push(header);

  for (let b = 0; b < totalBlocos; b++) {
    const ultimo = b === totalBlocos - 1 ? 1 : 0;
    const inicio = b * MAX_BLOCO;
    const tam = Math.min(MAX_BLOCO, PARDIG_TOTAL_BYTES - inicio);
    const bruto = blocosAlterados.get(b);
    if (bruto) {
      // Raw block (Block_Type = 0)
      const cab = (tam << 3) | (0 << 1) | ultimo;
      partes.push(new Uint8Array([cab & 0xff, (cab >> 8) & 0xff, (cab >> 16) & 0xff]));
      partes.push(bruto);
    } else {
      // RLE block (Block_Type = 1) repetindo byte 0x00
      const cab = (tam << 3) | (1 << 1) | ultimo;
      partes.push(
        new Uint8Array([cab & 0xff, (cab >> 8) & 0xff, (cab >> 16) & 0xff, 0x00]),
      );
    }
  }

  const totalLen = partes.reduce((s, p) => s + p.length, 0);
  const saida = new Uint8Array(totalLen);
  let cursor = 0;
  for (const p of partes) {
    saida.set(p, cursor);
    cursor += p.length;
  }
  return saida;
}

const PICOS: PicoCoordenada[] = [
  { id: "br_mg_cipo", latitude: -19.3, longitude: -43.6 },
  { id: "br_rj_nan", latitude: -22.9, longitude: -43.2 },
];

Deno.test("coletor_pardig_zarr: lê corretamente grade lat -90..90 / lon 0..359.9 respeitando byteOffset não alinhado (12 bytes)", () => {
  // Simula exatamente o retorno real do fzstd com byteOffset = 12
  const backing = new Uint8Array(12 + PARDIG_TOTAL_BYTES);
  backing.fill(0xff, 0, 12); // lixo de cabeçalho antes de byteOffset
  const slice = backing.subarray(12);
  const dv = new DataView(slice.buffer, slice.byteOffset, slice.byteLength);

  // br_mg_cipo: lat -19.3 -> idxLat = (-19.3 + 90)*10 = 707; lon -43.6 -> 316.4 -> idxLon = 3164
  dv.setFloat32((707 * PARDIG_TOTAL_LONS + 3164) * 4, 0.008, true); // 0.008 m/h * 250 = 2.0 mm/15m
  // br_rj_nan: lat -22.9 -> idxLat = 671; lon -43.2 -> 316.8 -> idxLon = 3168
  dv.setFloat32((671 * PARDIG_TOTAL_LONS + 3168) * 4, Number.NaN, true);

  const lido = extrairPrecipitacaoDeBufferPardig(slice, PICOS);
  assertEquals(lido.br_mg_cipo, 2);
  assertEquals(lido.br_rj_nan, null);

  // Tamanho incorreto falha explicitamente (Fail-Fast)
  let erroTam = false;
  try {
    extrairPrecipitacaoDeBufferPardig(new Uint8Array(16), PICOS);
  } catch {
    erroTam = true;
  }
  assert(erroTam);
});

Deno.test("coletor_pardig_zarr: processa no máximo 2 quadros Zarr v3+zstd sequenciais, para em 404 recente e pula lacuna permanente > 12h com alerta Sentry", async () => {
  assertEquals(
    formatarCarimboPardig(new Date("2026-12-19T06:15:00.000Z")),
    "20261219T061500",
  );

  const chunkValido = criarChunkZstdPardig([
    { idxLat: 707, idxLon: 3164, valorMh: 0.012 }, // 3.0 mm em 15 min
    { idxLat: 671, idxLon: 3168, valorMh: Number.NaN },
  ]);

  const quadrosDisponiveis = new Set([
    "20261219T061500",
    "20261219T063000",
    "20261219T064500",
  ]);
  const caminhosBaixados: string[] = [];

  const servidor = http.createServer((req, res) => {
    const url = req.url ?? "/";
    caminhosBaixados.push(`${req.method} ${url}`);
    const matchSuccess = /^\/(\d{8}T\d{6})\/success$/.exec(url);
    if (matchSuccess) {
      res.writeHead(quadrosDisponiveis.has(matchSuccess[1]) ? 200 : 404).end();
      return;
    }
    const matchChunk = /^\/(\d{8}T\d{6})\/predictions\.zarr\/precipitation\/c\/0\/0$/.exec(url);
    if (matchChunk && quadrosDisponiveis.has(matchChunk[1])) {
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end(chunkValido);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

  try {
    const sentryFake = new RelatorSentryFake();
    const agora = new Date("2026-12-19T12:30:00.000Z");
    const saude = new RegistroSaudeFontes(() => agora);

    // 1. Limite estrito de 2 quadros por tick extraindo picos públicos e pontos de calibração na mesma descompressão
    const res1 = await coletarQuadrosPardig({
      picos: PICOS,
      pontosCalibracao: [
        { id: "cal_mg_cipo", latitude: -19.3, longitude: -43.6 },
        { id: "cal_rj_nan", latitude: -22.9, longitude: -43.2 },
      ],
      ultimoQuadroPardigUtc: "2026-12-19T06:00:00.000Z",
      agora,
      urlBase: base,
      saude,
      relatorSentry: sentryFake,
      dsnSentry: "https://pub@o1.ingest.sentry.io/1",
    });
    assertEquals(res1.quadrosColetados.length, 2);
    assertEquals(res1.quadrosColetados[0].quadro_utc, "2026-12-19T06:15:00.000Z");
    assertEquals(res1.quadrosColetados[0].precipitacao_mm_por_pico.br_mg_cipo, 3);
    assertEquals(res1.quadrosColetados[0].precipitacao_mm_por_pico.br_rj_nan, null);
    assertEquals(res1.quadrosColetados[0].precipitacao_mm_por_calibracao.cal_mg_cipo, 3);
    assertEquals(res1.quadrosColetados[0].precipitacao_mm_por_calibracao.cal_rj_nan, null);
    assertEquals(res1.quadrosColetados[1].quadro_utc, "2026-12-19T06:30:00.000Z");
    assertEquals(res1.ultimoQuadroPardigUtc, "2026-12-19T06:30:00.000Z");
    assertEquals(saude.paraJson().pardig.status, "ok");

    // 2. Próximo tick coleta 06:45 e para normalmente em 07:00 (404 recente < 12h)
    const saude2 = new RegistroSaudeFontes(() => agora);
    const res2 = await coletarQuadrosPardig({
      picos: PICOS,
      ultimoQuadroPardigUtc: res1.ultimoQuadroPardigUtc,
      agora,
      urlBase: base,
      saude: saude2,
      relatorSentry: sentryFake,
      dsnSentry: "https://pub@o1.ingest.sentry.io/1",
    });
    assertEquals(res2.quadrosColetados.length, 1);
    assertEquals(res2.ultimoQuadroPardigUtc, "2026-12-19T06:45:00.000Z");
    assertEquals(saude2.paraJson().pardig.status, "ok");

    // 3. Quadro antigo (> 12h) permanentemente 404 não gera deadlock: pula lacuna com status parcial + alerta Sentry
    const agoraDepois = new Date("2026-12-19T20:00:00.000Z"); // > 12h depois de 07:00
    const saude3 = new RegistroSaudeFontes(() => agoraDepois);
    const res3 = await coletarQuadrosPardig({
      picos: PICOS,
      ultimoQuadroPardigUtc: "2026-12-19T06:45:00.000Z",
      agora: agoraDepois,
      urlBase: base,
      saude: saude3,
      relatorSentry: sentryFake,
      dsnSentry: "https://pub@o1.ingest.sentry.io/1",
    });
    assertEquals(res3.quadrosColetados.length, 0);
    assertEquals(res3.ultimoQuadroPardigUtc, "2026-12-19T07:15:00.000Z"); // avançou 2 lacunas > 12h
    assertEquals(saude3.paraJson().pardig.status, "parcial");
    assert(sentryFake.eventos.length >= 1);

    // 4. Erro HTTP 500 em success e em chunk registra falha fatal em saude_fontes
    const resErroSuccess = await coletarQuadrosPardig({
      picos: PICOS,
      ultimoQuadroPardigUtc: null,
      agora,
      urlBase: base,
      saude: new RegistroSaudeFontes(() => agora),
      fetchFn: () => Promise.resolve(new Response("err", { status: 500 })),
    });
    assertEquals(resErroSuccess.houveErroFatal, true);

    let chamadaChunk = 0;
    const resErroChunk = await coletarQuadrosPardig({
      picos: PICOS,
      ultimoQuadroPardigUtc: "2026-12-19T06:00:00.000Z",
      agora,
      urlBase: base,
      saude: new RegistroSaudeFontes(() => agora),
      fetchFn: () =>
        Promise.resolve(
          new Response("", { status: chamadaChunk++ === 0 ? 200 : 503 }),
        ),
    });
    assertEquals(resErroChunk.houveErroFatal, true);
  } finally {
    servidor.close();
  }
});

Deno.test("coletor_pardig_zarr: interpreta Retry-After (segundos e data HTTP), faz retry curto em 429/5xx/timeout e aborta rápido em 429 com Retry-After longo ou 403", async () => {
  const baseMs = Date.parse("2026-12-23T06:23:00.000Z");
  assertEquals(calcularAtrasoRetryAfterMs(null, baseMs), null);
  assertEquals(calcularAtrasoRetryAfterMs("   ", baseMs), null);
  assertEquals(calcularAtrasoRetryAfterMs("invalido", baseMs), null);
  assertEquals(calcularAtrasoRetryAfterMs("2", baseMs), 2_000);
  assertEquals(
    calcularAtrasoRetryAfterMs("Wed, 23 Dec 2026 06:23:03 GMT", baseMs),
    3_000,
  );
  assertEquals(
    calcularAtrasoRetryAfterMs("Wed, 23 Dec 2026 06:22:00 GMT", baseMs),
    0,
  );

  const chunkValido = criarChunkZstdPardig([
    { idxLat: 707, idxLon: 3164, valorMh: 0.004 }, // 1.0 mm em 15 min
  ]);
  const agora = new Date("2026-12-23T06:23:00.000Z");

  // 1. HTTP 429 transitório no chunk (sem Retry-After longo) recupera automaticamente na 2ª tentativa
  let chamadasChunk429 = 0;
  const saude429 = new RegistroSaudeFontes(() => agora);
  const res429 = await coletarQuadrosPardig({
    picos: PICOS,
    ultimoQuadroPardigUtc: "2026-12-22T23:00:00.000Z",
    agora,
    maxQuadrosPorTick: 1,
    atrasoRetryMs: 1,
    saude: saude429,
    fetchFn: (input) => {
      const u = String(input);
      if (u.endsWith("/success")) return Promise.resolve(new Response(null, { status: 200 }));
      chamadasChunk429++;
      if (chamadasChunk429 === 1) {
        return Promise.resolve(
          new Response("rate limit", {
            status: 429,
            headers: { "Retry-After": "0" },
          }),
        );
      }
      return Promise.resolve(new Response(chunkValido, { status: 200 }));
    },
  });
  assertEquals(chamadasChunk429, 2);
  assertEquals(res429.houveErroFatal, false);
  assertEquals(res429.quadrosColetados.length, 1);
  assertEquals(res429.quadrosColetados[0].precipitacao_mm_por_pico.br_mg_cipo, 1);
  assertEquals(saude429.paraJson().pardig.status, "ok");

  // 2. Erro de rede/timeout na 1ª tentativa de HEAD success recupera automaticamente na 2ª tentativa
  let chamadasRede = 0;
  const resRede = await coletarQuadrosPardig({
    picos: PICOS,
    ultimoQuadroPardigUtc: "2026-12-22T23:00:00.000Z",
    agora,
    maxQuadrosPorTick: 1,
    atrasoRetryMs: 1,
    fetchFn: (input) => {
      const u = String(input);
      if (u.endsWith("/success")) {
        chamadasRede++;
        if (chamadasRede === 1) {
          return Promise.reject(new DOMException("Signal timed out.", "TimeoutError"));
        }
        return Promise.resolve(new Response(null, { status: 200 }));
      }
      return Promise.resolve(new Response(chunkValido, { status: 200 }));
    },
  });
  assertEquals(chamadasRede, 2);
  assertEquals(resRede.houveErroFatal, false);
  assertEquals(resRede.quadrosColetados.length, 1);

  // 3. Erro de rede persistente em todas as tentativas falha explicitamente após esgotar retry
  let chamadasRedePersistente = 0;
  const resRedeFalha = await coletarQuadrosPardig({
    picos: PICOS,
    ultimoQuadroPardigUtc: "2026-12-22T23:00:00.000Z",
    agora,
    maxQuadrosPorTick: 1,
    atrasoRetryMs: 1,
    fetchFn: () => {
      chamadasRedePersistente++;
      return Promise.reject(new Error("falha de rede persistente"));
    },
  });
  assertEquals(chamadasRedePersistente, 2);
  assertEquals(resRedeFalha.houveErroFatal, true);

  // 4. HTTP 429 com Retry-After acima do teto (60 s > 3 s) NÃO bloqueia nem retenta no mesmo tick
  let chamadas429Longo = 0;
  const res429Longo = await coletarQuadrosPardig({
    picos: PICOS,
    ultimoQuadroPardigUtc: "2026-12-22T23:00:00.000Z",
    agora,
    maxQuadrosPorTick: 1,
    atrasoRetryMs: 1,
    fetchFn: (input) => {
      const u = String(input);
      if (u.endsWith("/success")) return Promise.resolve(new Response(null, { status: 200 }));
      chamadas429Longo++;
      return Promise.resolve(
        new Response("slow down", {
          status: 429,
          headers: { "Retry-After": "60" },
        }),
      );
    },
  });
  assertEquals(chamadas429Longo, 1);
  assertEquals(res429Longo.houveErroFatal, true);

  // 5. Erro 4xx definitivo (403) NÃO faz retry (fail-fast imediato em 1 tentativa)
  let chamadas403 = 0;
  const res403 = await coletarQuadrosPardig({
    picos: PICOS,
    ultimoQuadroPardigUtc: "2026-12-22T23:00:00.000Z",
    agora,
    maxQuadrosPorTick: 1,
    atrasoRetryMs: 1,
    fetchFn: () => {
      chamadas403++;
      return Promise.resolve(new Response("proibido", { status: 403 }));
    },
  });
  assertEquals(chamadas403, 1);
  assertEquals(res403.houveErroFatal, true);
});
