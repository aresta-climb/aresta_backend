// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import {
  type LinhaHistoricoChuvaPico,
  type ParametrosRegistrarHistoricoChuva,
  type ParametrosRotacionarEstadoClima,
  ROTA_CONSULTAR_ESTADO_CLIMA_PICOS,
  ROTA_CONSULTAR_HISTORICO_CHUVA_PICOS,
  ROTA_CONSULTAR_SNAPSHOTS_ALTIMETRIA_PICOS,
  ROTA_CONSULTAR_SNAPSHOTS_MALHA_VIARIA_PICOS,
  ROTA_REGISTRAR_HISTORICO_CHUVA_PICOS,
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
  "index (sincronizar-clima-picos): fecha o dia anterior com chuva medida à meia-noite, publica campos observados e legados sem consultar o Open-Meteo",
  async () => {
    const sentryFake = new RelatorSentryFake();
    const indiceBytes = construirIndiceBinaryPbPicoUnico();
    const pngVazio = await gerarPngTransparente256();
    const hashViario = calcularHashCatalogoViario([
      { id: "br_mg_serra_do_cipo", latitude: -19.34, longitude: -43.62 },
    ]);

    const caminhosRequisitados: string[] = [];
    const historico: LinhaHistoricoChuvaPico[] = [];
    const chamadasRegistrar: ParametrosRegistrarHistoricoChuva[] = [];
    let historicoIndisponivel = false;
    let ultimoEstado: ParametrosRotacionarEstadoClima | null = null;
    let leituraCemaden = "16/12/26 02:55";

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
              latitude: -19.37,
              longitude: -43.62,
              status: 0,
            },
          ],
        },
      ]) +
      ");";

    const lerCorpo = (req: http.IncomingMessage) =>
      new Promise<string>((resolve) => {
        const pedacos: Uint8Array[] = [];
        req.on("data", (c) => pedacos.push(c));
        req.on("end", () => resolve(Buffer.concat(pedacos).toString("utf-8")));
      });

    const servidor = http.createServer(async (req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      caminhosRequisitados.push(u.pathname);
      const json = (corpo: unknown, status = 200) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(corpo));
      };
      if (u.pathname === "/v4/indice.binarypb") {
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.end(indiceBytes);
        return;
      }
      if (u.pathname === ROTA_CONSULTAR_SNAPSHOTS_ALTIMETRIA_PICOS) {
        json([{ altimetria_por_pico: { br_mg_serra_do_cipo: { cota_m: 1120, grade_dem_m: [1100, 1120] } } }]);
        return;
      }
      if (u.pathname === ROTA_CONSULTAR_SNAPSHOTS_MALHA_VIARIA_PICOS) {
        json([{ versao_hash: hashViario }]);
        return;
      }
      if (u.pathname === ROTA_CONSULTAR_ESTADO_CLIMA_PICOS) {
        json(ultimoEstado ? [{ saude_fontes: ultimoEstado.p_saude_fontes }] : []);
        return;
      }
      if (u.pathname === ROTA_CONSULTAR_HISTORICO_CHUVA_PICOS) {
        if (historicoIndisponivel) {
          res.writeHead(500).end("erro");
          return;
        }
        const dataMinima = (u.searchParams.get("data") ?? "").replace("gte.", "");
        json(historico.filter((l) => l.data >= dataMinima).map((l) => ({ mm: null, ...l })));
        return;
      }
      if (u.pathname === ROTA_REGISTRAR_HISTORICO_CHUVA_PICOS) {
        const corpo = JSON.parse(await lerCorpo(req)) as ParametrosRegistrarHistoricoChuva;
        chamadasRegistrar.push(corpo);
        for (const r of corpo.p_registros) {
          if (!historico.some((h) => h.pico_id === r.pico_id && h.data === r.data)) {
            historico.push(r);
          }
        }
        res.writeHead(204).end();
        return;
      }
      if (u.pathname === ROTA_ROTACIONAR_ESTADO_CLIMA_PICOS) {
        ultimoEstado = JSON.parse(await lerCorpo(req)) as ParametrosRotacionarEstadoClima;
        res.writeHead(204).end();
        return;
      }
      if (u.pathname === "/cemaden/cadastro.json") {
        res.writeHead(200, { "content-type": "application/javascript" });
        res.end(cadastroCemaden);
        return;
      }
      if (u.pathname === "/cemaden/leituras.php") {
        json([
          {
            idestacao: 3064,
            uf: "MG",
            cidade: "SANTANA DO RIACHO",
            nomeestacao: "Cipo",
            ultimovalor: 0,
            acc1hr: 0,
            acc24hr: 12.4,
            datahoraUltimovalor: leituraCemaden,
          },
        ]);
        return;
      }
      if (u.pathname === "/public/weather-maps.json") {
        const baseLocal = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;
        json({ host: baseLocal, radar: { past: [{ time: 1797000000, path: "/v2/radar/t" }] } });
        return;
      }
      if (u.pathname.startsWith("/v2/radar/") || u.pathname.startsWith("/v2/coverage/")) {
        res.writeHead(200, { "content-type": "image/png" });
        res.end(pngVazio);
        return;
      }
      if (u.pathname.startsWith("/inpe/focos_diario_br_")) {
        res.writeHead(200, { "content-type": "text/csv" });
        res.end("lat,lon,frp,satelite,confidence\n");
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      let relogioAtual = new Date("2026-12-16T03:05:00.000Z"); // 00:05 em São Paulo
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
        urlRainViewerMapas: `${base}/public/weather-maps.json`,
        urlBaseInpe: `${base}/inpe`,
        urlCemadenCadastroJsonp: `${base}/cemaden/cadastro.json`,
        urlCemadenLeiturasUfBase: `${base}/cemaden/leituras.php`,
      });
      const sincronizar = () =>
        handler(
          new Request(`${base}/sync`, {
            method: "POST",
            headers: { Authorization: "Bearer segredo-sr" },
          }),
        );

      // Ciclo 1 (00:05): fecha 2026-12-15 com o acc24hr medido da estação a ~3 km
      const resp1 = await sincronizar();
      assert.equal(resp1.status, 200);
      const json1 = await resp1.json();
      assert.equal(json1.dias_historico_registrados, 1);
      assert.equal(json1.picos_sem_pluviometro, 0);
      assert.deepEqual(chamadasRegistrar[0].p_registros, [
        {
          pico_id: "br_mg_serra_do_cipo",
          data: "2026-12-15",
          status: "medido",
          mm: 12.4,
          estacao_id: 3064,
          estacao_nome: "Cipo",
          distancia_km: 3.3,
          leitura_em: "2026-12-16T02:55:00.000Z",
          registrado_em: "2026-12-16T03:05:00.000Z",
        },
      ]);
      assert.deepEqual(ultimoEstado!.p_chuva_24h_por_pico, {
        br_mg_serra_do_cipo: {
          status: "medido",
          mm: 12.4,
          estacao_nome: "Cipo",
          distancia_km: 3.3,
          leitura_em: "2026-12-16T02:55:00.000Z",
        },
      });
      // Campo depreciado contém apenas o dia medido do histórico
      assert.deepEqual(ultimoEstado!.p_chuva_por_pico, {
        br_mg_serra_do_cipo: [{ data: "2026-12-15", mm: 12.4 }],
      });
      assert.deepEqual(ultimoEstado!.p_picos_sob_radar, []);
      assert.equal(ultimoEstado!.p_saude_fontes.historico_cemaden.status, "ok");
      assert.ok(
        Object.keys(ultimoEstado!.p_saude_fontes).every((k) => !k.startsWith("open_meteo")),
      );

      // Ciclo 2 (00:35): o dia já está registrado, nada é regravado
      relogioAtual = new Date("2026-12-16T03:35:00.000Z");
      leituraCemaden = "16/12/26 03:25";
      const json2 = await (await sincronizar()).json();
      assert.equal(json2.dias_historico_registrados, 0);
      assert.equal(chamadasRegistrar.length, 1);

      // Ciclo 3: histórico indisponível é registrado em saude_fontes e alertado no Sentry, sem abortar a rotação
      historicoIndisponivel = true;
      relogioAtual = new Date("2026-12-16T04:05:00.000Z");
      leituraCemaden = "16/12/26 03:55";
      const eventosAntes = sentryFake.eventos.length;
      const resp3 = await sincronizar();
      assert.equal(resp3.status, 200);
      assert.equal(ultimoEstado!.p_saude_fontes.historico_cemaden.status, "falha");
      assert.deepEqual(ultimoEstado!.p_chuva_por_pico, {});
      assert.ok(sentryFake.eventos.length > eventosAntes);

      // Nenhuma requisição ao Open-Meteo em nenhum ciclo
      assert.ok(caminhosRequisitados.every((c) => c !== "/v1/forecast"));
    } finally {
      servidor.close();
    }
  },
);
