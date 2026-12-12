// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import {
  type ParametrosRotacionarEstadoClima,
  ROTA_CONSULTAR_ESTADO_CLIMA_PICOS,
  ROTA_CONSULTAR_SNAPSHOTS_ALTIMETRIA_PICOS,
  ROTA_CONSULTAR_SNAPSHOTS_MALHA_VIARIA_PICOS,
  ROTA_ROTACIONAR_ESTADO_CLIMA_PICOS,
} from "../../../aresta_api/openapi/generated/ts/clima.ts";
import { RelatorSentryFake } from "../compartilhado/relator_sentry_fake.ts";
import { criarManipuladorSincronizarClimaPicos } from "./index.ts";
import { calcularHashCatalogoViario } from "./malha_viaria_osm.ts";

function codificarVarint(valor: bigint): number[] {
  const bytes: number[] = [];
  let v = valor;
  while (v >= 0x80n) {
    bytes.push(Number(v & 0x7fn) | 0x80);
    v >>= 7n;
  }
  bytes.push(Number(v));
  return bytes;
}

function codificarZigZag32(n: number): bigint {
  return BigInt(((n << 1) ^ (n >> 31)) >>> 0);
}

function construirIndiceBinaryPbPicoUnico(): Uint8Array {
  const idBytes = new TextEncoder().encode("br_mg_serra_do_cipo");
  const coord = [
    (1 << 3) | 0,
    ...codificarVarint(codificarZigZag32(-193400000)),
    (2 << 3) | 0,
    ...codificarVarint(codificarZigZag32(-436200000)),
  ];
  const resumo = [
    (1 << 3) | 2,
    ...codificarVarint(BigInt(idBytes.length)),
    ...idBytes,
    (10 << 3) | 2,
    ...codificarVarint(BigInt(coord.length)),
    ...coord,
  ];
  return new Uint8Array([
    (2 << 3) | 2,
    ...codificarVarint(BigInt(resumo.length)),
    ...resumo,
  ]);
}

async function gerarPngTransparente256(): Promise<Uint8Array> {
  const bruto = new Uint8Array(256 * (1 + 256 * 4));
  const comprimido = new Uint8Array(
    await new Response(
      new Blob([bruto]).stream().pipeThrough(new CompressionStream("deflate")),
    ).arrayBuffer(),
  );
  const crc32 = (buf: Uint8Array): number => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i];
      for (let k = 0; k < 8; k++) {
        c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
      }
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
  const c2 = chunk("IDAT", comprimido);
  const c3 = chunk("IEND", new Uint8Array(0));
  const png = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  png.set(sig, 0);
  png.set(c1, sig.length);
  png.set(c2, sig.length + c1.length);
  png.set(c3, sig.length + c1.length + c2.length);
  return png;
}

test(
  "index (sincronizar-clima-picos): valida método/credenciais e reporta aborto fatal HTTP 502 ao Sentry com Authorization sanitizado",
  async () => {
    const sentryFake = new RelatorSentryFake();
    const servidor = http.createServer((_req, res) => {
      res.writeHead(503, { "content-type": "text/plain" });
      res.end("CDN indisponivel");
    });
    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      const vars: Record<string, string> = {
        SUPABASE_URL: base,
        SUPABASE_SERVICE_ROLE_KEY: "segredo-service-role",
        CRON_SECRET: "segredo-cron",
        ARESTA_SERVING_INDICE_URL: `${base}/v4/indice.binarypb`,
        SENTRY_DSN: "https://pub@o1.ingest.sentry.io/777",
      };
      const handler = criarManipuladorSincronizarClimaPicos({
        obterVariavelAmbiente: (k) => vars[k],
        relatorSentry: sentryFake,
      });

      const r405 = await handler(new Request(`${base}/sync`, { method: "GET" }));
      assert.equal(r405.status, 405);

      const r401 = await handler(
        new Request(`${base}/sync`, {
          method: "POST",
          headers: { Authorization: "Bearer invalido" },
        }),
      );
      assert.equal(r401.status, 401);

      const r502 = await handler(
        new Request(`${base}/sync`, {
          method: "POST",
          headers: { Authorization: "Bearer segredo-cron" },
        }),
      );
      assert.equal(r502.status, 502);
      assert.equal(sentryFake.eventos.length, 1);
      assert.equal(sentryFake.eventos[0].nivel, "error");
      assert.equal(
        sentryFake.eventos[0].servico,
        "supabase-sincronizar-clima-picos",
      );
      assert.equal(
        sentryFake.eventos[0].cabecalhosSanitizados?.["authorization"],
        "[REDACTED]",
      );
    } finally {
      servidor.close();
    }
  },
);

test(
  "index (sincronizar-clima-picos): poda janela de 5 dias, alerta queda 429 uma única vez no Sentry e aplica backoff persistido de 60m no ciclo seguinte",
  async () => {
    const sentryFake = new RelatorSentryFake();
    const indiceBytes = construirIndiceBinaryPbPicoUnico();
    const pngVazio = await gerarPngTransparente256();
    const hashViario = calcularHashCatalogoViario([
      { id: "br_mg_serra_do_cipo", latitude: -19.34, longitude: -43.62 },
    ]);

    let chamadasOpenMeteo = 0;
    let estadoPersistido: {
      chuva_por_pico: unknown;
      saude_fontes: unknown;
    } = {
      chuva_por_pico: {
        br_mg_serra_do_cipo: [
          { data: "2026-12-04", mm: 15.0 },
          { data: "2026-12-10", mm: 8.2 },
        ],
      },
      saude_fontes: {
        open_meteo_historico: {
          status: "ok",
          verificado_em: "2026-12-12T13:00:00.000Z",
          detalhe: "1 picos",
        },
        open_meteo_malha: {
          status: "ok",
          verificado_em: "2026-12-12T14:50:00.000Z",
          detalhe: "25 pontos",
        },
      },
    };

    const cadastroCemaden =
      "estacoes(" +
      JSON.stringify([
        {
          estacao: [
            {
              idestacao: 3064,
              uf: "MG",
              cidade: "SANTANA DO RIACHO",
              nomeestacao: "Cipo",
              latitude: -19.34,
              longitude: -43.62,
              status: 0,
            },
          ],
        },
      ]) +
      ");";

    const servidor = http.createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (u.pathname === "/v4/indice.binarypb") {
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.end(indiceBytes);
        return;
      }
      if (u.pathname === ROTA_CONSULTAR_SNAPSHOTS_ALTIMETRIA_PICOS) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify([
            {
              altimetria_por_pico: {
                br_mg_serra_do_cipo: { cota_m: 1120, grade_dem_m: [1100, 1120] },
              },
            },
          ]),
        );
        return;
      }
      if (u.pathname === ROTA_CONSULTAR_SNAPSHOTS_MALHA_VIARIA_PICOS) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify([{ versao_hash: hashViario }]));
        return;
      }
      if (u.pathname === ROTA_CONSULTAR_ESTADO_CLIMA_PICOS) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify([estadoPersistido]));
        return;
      }
      if (u.pathname === ROTA_ROTACIONAR_ESTADO_CLIMA_PICOS) {
        const pedacos: Buffer[] = [];
        req.on("data", (c) => pedacos.push(c));
        req.on("end", () => {
          const corpo = JSON.parse(
            Buffer.concat(pedacos).toString("utf-8"),
          ) as ParametrosRotacionarEstadoClima;
          estadoPersistido = {
            chuva_por_pico: corpo.p_chuva_por_pico,
            saude_fontes: corpo.p_saude_fontes,
          };
          res.writeHead(200, { "content-type": "application/json" });
          res.end("{}");
        });
        return;
      }
      if (u.pathname === "/cemaden/cadastro.json") {
        res.writeHead(200, { "content-type": "application/javascript" });
        res.end(cadastroCemaden);
        return;
      }
      if (u.pathname === "/cemaden/leituras.php") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify([
            {
              idestacao: 3064,
              uf: "MG",
              cidade: "SANTANA DO RIACHO",
              nomeestacao: "Cipo",
              ultimovalor: 0,
              acc1hr: 0,
              acc24hr: 0,
              datahoraUltimovalor: "12/12/26 15:00",
            },
          ]),
        );
        return;
      }
      if (u.pathname === "/public/weather-maps.json") {
        const baseLocal = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            host: baseLocal,
            radar: { past: [{ time: 1797000000, path: "/v2/radar/t" }] },
          }),
        );
        return;
      }
      if (
        u.pathname.startsWith("/v2/radar/") ||
        u.pathname.startsWith("/v2/coverage/")
      ) {
        res.writeHead(200, { "content-type": "image/png" });
        res.end(pngVazio);
        return;
      }
      if (u.pathname.startsWith("/inpe/focos_diario_br_")) {
        res.writeHead(200, { "content-type": "text/csv" });
        res.end("lat,lon,frp,satelite,confidence\n");
        return;
      }
      if (u.pathname === "/v1/forecast") {
        chamadasOpenMeteo++;
        res.writeHead(429, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            error: true,
            reason: "Daily API request limit exceeded.",
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      let relogioAtual = new Date("2026-12-12T15:00:00.000Z");
      const vars: Record<string, string> = {
        SUPABASE_URL: base,
        SUPABASE_SERVICE_ROLE_KEY: "segredo-sr",
        ARESTA_SERVING_INDICE_URL: `${base}/v4/indice.binarypb`,
        NASA_FIRMS_MAP_KEY: "",
        SENTRY_DSN: "https://pub@o1.ingest.sentry.io/777",
      };
      const handler = criarManipuladorSincronizarClimaPicos({
        obterVariavelAmbiente: (k) => vars[k],
        relatorSentry: sentryFake,
        relogio: () => relogioAtual,
        urlOpenMeteoForecast: `${base}/v1/forecast`,
        urlRainViewerMapas: `${base}/public/weather-maps.json`,
        urlBaseInpe: `${base}/inpe`,
        urlCemadenCadastroJsonp: `${base}/cemaden/cadastro.json`,
        urlCemadenLeiturasUfBase: `${base}/cemaden/leituras.php`,
        atrasoRetentativa429Ms: 1,
      });

      // Ciclo 1 (15:00Z): Open-Meteo retorna 429 -> poda 2026-12-04, preserva 2026-12-10 e alerta Sentry 1x por subfonte caída
      const resp1 = await handler(
        new Request(`${base}/sync`, {
          method: "POST",
          headers: { Authorization: "Bearer segredo-sr" },
        }),
      );
      assert.equal(resp1.status, 200);
      const json1 = await resp1.json();
      assert.deepEqual(json1.fontes_degradadas.sort(), [
        "open_meteo_historico",
        "open_meteo_malha",
      ]);
      assert.equal(json1.saude_fontes.nasa_firms, undefined);
      assert.deepEqual(estadoPersistido.chuva_por_pico, {
        br_mg_serra_do_cipo: [{ data: "2026-12-10", mm: 8.2 }],
      });
      const chamadasCiclo1 = chamadasOpenMeteo;
      assert.ok(chamadasCiclo1 >= 2);
      assert.equal(sentryFake.eventos.length, 2);

      // Ciclo 2 (15:10Z, 10 min depois): backoff persistido de 60m -> 0 chamadas HTTP ao Open-Meteo e 0 novos alertas no Sentry!
      relogioAtual = new Date("2026-12-12T15:10:00.000Z");
      const resp2 = await handler(
        new Request(`${base}/sync`, {
          method: "POST",
          headers: { Authorization: "Bearer segredo-sr" },
        }),
      );
      assert.equal(resp2.status, 200);
      assert.equal(chamadasOpenMeteo, chamadasCiclo1);
      assert.equal(sentryFake.eventos.length, 2);
    } finally {
      servidor.close();
    }
  },
);
