// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { RelatorSentryFake } from "../compartilhado/relator_sentry_fake.ts";
import { pontoEmPoligono } from "./geometria_contornos.ts";
import {
  calcularHashPicosCemaden,
  coletarPluviometrosCemadenAoVivo,
  interpolarChuvaPluviometrosCemaden,
} from "./pluviometros_cemaden.ts";
import { RegistroSaudeFontes } from "./saude_fontes.ts";
import { coletarContornosChuvaAoVivo } from "./fusao_contornos_chuva.ts";
import type { PicoCoordenada } from "./tipos_clima.ts";

test(
  "Pluviômetros CEMADEN: casa coordenadas JSONP com leituras de 10 min, descarta estações defasadas/ruído e gera polígono real em BH mesmo quando o feixe de radar passa alto",
  async () => {
    const cadastroJsonp =
      "estacoes(" +
      JSON.stringify([
        {
          estacao: [
            // Pampulha (BH) - chovendo agora
            {
              idestacao: 3064,
              uf: "MG",
              cidade: "BELO HORIZONTE",
              nomeestacao: "Pampulha",
              latitude: -19.852,
              longitude: -43.97,
              status: 0,
            },
            // Contagem - chovendo forte agora
            {
              idestacao: 3101,
              uf: "MG",
              cidade: "CONTAGEM",
              nomeestacao: "Retiro",
              latitude: -19.894,
              longitude: -44.065,
              status: 0,
            },
            // Nova Lima (ao sul, seca agora — deve conter a expansão da mancha!)
            {
              idestacao: 3202,
              uf: "MG",
              cidade: "NOVA LIMA",
              nomeestacao: "Centro",
              latitude: -20.08,
              longitude: -43.84,
              status: 0,
            },
            // Betim Angola (travada há semanas — deve ser descartada por idade > 75 min!)
            {
              idestacao: 3303,
              uf: "MG",
              cidade: "BETIM",
              nomeestacao: "Angola",
              latitude: -19.95,
              longitude: -44.20,
              status: 0,
            },
            // Pico de ruído elétrico de reed-switch (> 50 mm em 10 min) — deve ser descartado!
            {
              idestacao: 3404,
              uf: "MG",
              cidade: "SABARA",
              nomeestacao: "Ruido",
              latitude: -19.88,
              longitude: -43.80,
              status: 0,
            },
          ],
        },
      ]) +
      ");";

    const leiturasMg = [
      {
        idestacao: 3064,
        uf: "MG",
        cidade: "BELO HORIZONTE",
        nomeestacao: "Pampulha",
        ultimovalor: 0.4, // 0,4 mm em 10 min = 2,4 mm/h reais!
        acc1hr: 2.8,
        acc24hr: 26.15,
        datahoraUltimovalor: "05/12/26 23:25",
      },
      {
        idestacao: 3101,
        uf: "MG",
        cidade: "CONTAGEM",
        nomeestacao: "Retiro",
        ultimovalor: 0.6, // 0,6 mm em 10 min = 3,6 mm/h reais!
        acc1hr: 3.53,
        acc24hr: 15.74,
        datahoraUltimovalor: "05/12/26 23:30",
      },
      {
        idestacao: 3202,
        uf: "MG",
        cidade: "NOVA LIMA",
        nomeestacao: "Centro",
        ultimovalor: 0,
        acc1hr: 0,
        acc24hr: 0,
        datahoraUltimovalor: "05/12/26 23:30",
      },
      {
        idestacao: 3303,
        uf: "MG",
        cidade: "BETIM",
        nomeestacao: "Angola",
        ultimovalor: 0.8,
        acc1hr: 4.0,
        acc24hr: 12.0,
        datahoraUltimovalor: "02/11/26 11:50", // 33 dias atrás!
      },
      {
        idestacao: 3404,
        uf: "MG",
        cidade: "SABARA",
        nomeestacao: "Ruido",
        ultimovalor: 95.0, // spike irreal!
        acc1hr: 250.0,
        acc24hr: 250.0,
        datahoraUltimovalor: "05/12/26 23:30",
      },
    ];

    const servidor = http.createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (u.pathname === "/dados/311_24.json") {
        res.writeHead(200, { "content-type": "application/javascript" });
        res.end(cadastroJsonp);
        return;
      }
      if (u.pathname === "/graficos/interativo/getJson2.php") {
        const uf = u.searchParams.get("uf");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(uf === "MG" ? leiturasMg : []));
        return;
      }
      if (u.pathname === "/public/weather-maps.json") {
        // Simula RainViewer sem eco em BH (feixe a 5,8 km acima da chuva quente!)
        res.writeHead(500).end();
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;
    const agoraUtc = new Date("2026-12-05T23:32:00Z");

    try {
      const picos: PicoCoordenada[] = [
        { id: "br_mg_bh_pampulha", latitude: -19.86, longitude: -43.97 },
        { id: "br_mg_cipo", latitude: -19.34, longitude: -43.62 },
      ];
      const saude = new RegistroSaudeFontes();
      const coleta = await coletarPluviometrosCemadenAoVivo(picos, {
        urlCadastroJsonp: `${base}/dados/311_24.json`,
        urlLeiturasUfBase: `${base}/graficos/interativo/getJson2.php`,
        agoraUtc,
        saude,
      });
      const estacoes = coleta.validas;

      // Apenas as 3 estações válidas e frescas permanecem (Angola defasada e Sabará com spike descartadas!)
      assert.equal(estacoes.length, 3);
      assert.equal(saude.paraJson()["cemaden"]?.status, "ok");
      assert.equal(saude.paraJson()["cemaden_pluviometros"], undefined);
      // O cadastro preserva todas as estações ativas (inclusive defasadas) para classificar a proximidade
      assert.equal(coleta.cadastradas?.length, 5);
      assert.deepEqual(
        coleta.cadastradas?.find((e) => e.idEstacao === 3303),
        { idEstacao: 3303, nomeEstacao: "Angola", uf: "MG", latitude: -19.95, longitude: -44.2 },
      );
      const pampulha = estacoes.find((e) => e.idEstacao === 3064);
      assert.equal(pampulha?.acumulado24hMm, 26.15);
      assert.equal(pampulha?.leituraEm, "2026-12-05T23:25:00.000Z");

      // Interpolação IDW sobre Pampulha acusa chuva real (> 1,5 mm/h), mas sobre Nova Lima (estação seca) cai perto de zero
      const mmPampulha = interpolarChuvaPluviometrosCemaden(
        estacoes,
        -19.855,
        -43.97,
      );
      const mmNovaLima = interpolarChuvaPluviometrosCemaden(
        estacoes,
        -20.08,
        -43.84,
      );
      const mmCipoLonge = interpolarChuvaPluviometrosCemaden(
        estacoes,
        -19.34,
        -43.62,
      );
      assert.ok(mmPampulha >= 2.0, `Esperava >= 2 mm/h em Pampulha, obteve ${mmPampulha}`);
      assert.ok(mmNovaLima < 0.25, `Estação seca em Nova Lima deve conter a chuva, obteve ${mmNovaLima}`);
      assert.equal(mmCipoLonge, 0);

      // Polígono ao vivo no mapa cobre BH/Pampulha e NÃO cobre Serra do Cipó
      const bolhas = await coletarContornosChuvaAoVivo(picos, {
        urlRainViewerMapas: `${base}/public/weather-maps.json`,
        estacoesCemaden: estacoes,
      });
      assert.ok(bolhas.length >= 1, "Deve gerar polígono real de chuva sobre BH/Contagem");
      const cobrePampulha = bolhas.some((b) =>
        pontoEmPoligono(-43.97, -19.86, b.contorno_externo),
      );
      const cobreCipo = bolhas.some((b) =>
        pontoEmPoligono(-43.62, -19.34, b.contorno_externo),
      );
      assert.equal(cobrePampulha, true);
      assert.equal(cobreCipo, false);
    } finally {
      servidor.close();
    }
  },
);

test(
  "Franja externa do radar (~215–250 km, feixe alto acima de BH): sem eco de radar e sem pluviômetro nenhuma chuva é inventada",
  async () => {
    // Cria máscara z=5 onde BH (-19.92) tem alpha=0 (coberto), mas 0.34° ao sul (-20.26) já é zona cega (alpha=255)
    const escalaZ5 = 256 * (1 << 5);
    const pyLimite =
      ((1 -
        Math.log(
          Math.tan((-20.12 * Math.PI) / 180) +
            1 / Math.cos((-20.12 * Math.PI) / 180),
        ) /
          Math.PI) *
        0.5) *
      escalaZ5;
    const tyAlvo = Math.floor(pyLimite / 256);
    const lyLimite = Math.floor(pyLimite) % 256;

    const { CompressionStream: CS } = globalThis;
    async function pngMascara(alfaFn: (x: number, y: number, ty: number) => number, ty: number) {
      const bruto = new Uint8Array(256 * (1 + 256 * 4));
      let p = 0;
      for (let y = 0; y < 256; y++) {
        bruto[p++] = 0;
        for (let x = 0; x < 256; x++) {
          bruto[p++] = 0;
          bruto[p++] = 0;
          bruto[p++] = 0;
          bruto[p++] = alfaFn(x, y, ty);
        }
      }
      const idat = new Uint8Array(
        await new Response(new Blob([bruto]).stream().pipeThrough(new CS("deflate"))).arrayBuffer(),
      );
      const crc = (b: Uint8Array) => {
        let c = 0xffffffff;
        for (let i = 0; i < b.length; i++) {
          c ^= b[i];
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
      const c1 = mk("IHDR", ihdr), c2 = mk("IDAT", idat), c3 = mk("IEND", new Uint8Array(0));
      const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
      out.set(sig, 0);
      out.set(c1, sig.length);
      out.set(c2, sig.length + c1.length);
      out.set(c3, sig.length + c1.length + c2.length);
      return out;
    }

    const pngRadarZero = await pngMascara(() => 0, 0);
    const cacheCov = new Map<number, Uint8Array>();

    const servidor = http.createServer(async (req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;
      if (u.pathname === "/public/weather-maps.json") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ host: base, radar: { past: [{ time: 1796513400, path: "/v2/radar/q" }] } }));
        return;
      }
      if (u.pathname.startsWith("/v2/coverage/")) {
        const ty = Number(u.pathname.split("/")[7]);
        if (!cacheCov.has(ty)) {
          cacheCov.set(
            ty,
            await pngMascara(
              (_x, y, t) => (t < tyAlvo || (t === tyAlvo && y <= lyLimite) ? 0 : 255),
              ty,
            ),
          );
        }
        res.writeHead(200, { "content-type": "image/png" });
        res.end(cacheCov.get(ty));
        return;
      }
      if (u.pathname.startsWith("/v2/radar/q/")) {
        res.writeHead(200, { "content-type": "image/png" });
        res.end(pngRadarZero);
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      const bolhas = await coletarContornosChuvaAoVivo(
        [{ id: "bh_curral", latitude: -19.92, longitude: -43.94 }],
        {
          urlRainViewerMapas: `${base}/public/weather-maps.json`,
        },
      );
      assert.equal(bolhas.length, 0);
    } finally {
      servidor.close();
    }
  },
);

test(
  "Relógio RTC +25 min da PCD com radar indisponível: preserva o polígono físico do CEMADEN sem deslocamento inventado",
  async () => {
    const cadastroJsonp =
      "estacoes(" +
      JSON.stringify([
        {
          estacao: [
            {
              idestacao: 3168,
              uf: "MG",
              cidade: "BELO HORIZONTE",
              nomeestacao: "AC Jaragua",
              latitude: -19.866,
              longitude: -43.938,
              status: 0,
            },
          ],
        },
      ]) +
      ");";

    const leiturasMg = [
      {
        idestacao: 3168,
        uf: "MG",
        cidade: "BELO HORIZONTE",
        nomeestacao: "AC Jaragua",
        ultimovalor: 0.6, // 3,6 mm/h reais
        acc1hr: 3.6,
        acc24hr: 18.0,
        // Relógio interno da PCD 25 min adiantado em relação ao UTC real (comum em campo!)
        datahoraUltimovalor: "06/12/26 20:55",
      },
    ];

    const servidor = http.createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (u.pathname === "/dados/311_24.json") {
        res.writeHead(200, { "content-type": "application/javascript" });
        res.end(cadastroJsonp);
        return;
      }
      if (u.pathname === "/graficos/interativo/getJson2.php") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(leiturasMg));
        return;
      }
      if (u.pathname === "/public/weather-maps.json") {
        res.writeHead(500).end();
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      const picos: PicoCoordenada[] = [
        { id: "bh_jaragua", latitude: -19.866, longitude: -43.938 },
      ];
      const saude = new RegistroSaudeFontes();
      const { validas: estacoes } = await coletarPluviometrosCemadenAoVivo(picos, {
        urlCadastroJsonp: `${base}/dados/311_24.json`,
        urlLeiturasUfBase: `${base}/graficos/interativo/getJson2.php`,
        agoraUtc: new Date("2026-12-06T20:30:00Z"),
        saude,
      });
      assert.equal(estacoes.length, 1);

      const bolhas = await coletarContornosChuvaAoVivo(picos, {
        urlRainViewerMapas: `${base}/public/weather-maps.json`,
        estacoesCemaden: estacoes,
        saude,
      });

      assert.equal(bolhas.length, 1);
      assert.equal(
        pontoEmPoligono(-43.938, -19.866, bolhas[0].contorno_externo),
        true,
      );
      // Princípio XI: deslocamento não medido DEVE ser 0 (jamais rumo ou velocidade inventados!)
      assert.equal(bolhas[0].fonte_deslocamento, "indisponivel");
      assert.equal(bolhas[0].deslocamento_kmh, 0);
      assert.equal(bolhas[0].deslocamento_rumo_graus, 0);
    } finally {
      servidor.close();
    }
  },
);

test(
  "Pluviômetros CEMADEN: acc24hr ausente vira null (nunca 0 mm), falha total retorna cadastro desconhecido e picos fora das UFs não consultam a rede",
  async () => {
    let falhar = false;
    const servidor = http.createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (falhar) {
        res.writeHead(503).end();
        return;
      }
      if (u.pathname === "/dados/311_24.json") {
        res.writeHead(200, { "content-type": "application/javascript" });
        res.end(
          "estacoes(" +
            JSON.stringify([{
              estacao: [{
                idestacao: 3064,
                uf: "MG",
                nomeestacao: "Cipó",
                latitude: -19.37,
                longitude: -43.62,
                status: 0,
              }],
            }]) +
            ");",
        );
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify([{
          idestacao: 3064,
          uf: "MG",
          nomeestacao: "Cipó",
          ultimovalor: 0,
          acc1hr: 0,
          acc24hr: "-",
          datahoraUltimovalor: "12/12/26 15:00",
        }]),
      );
    });
    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;
    const opcoes = {
      urlCadastroJsonp: `${base}/dados/311_24.json`,
      urlLeiturasUfBase: `${base}/graficos/interativo/getJson2.php`,
      agoraUtc: new Date("2026-12-12T15:10:00Z"),
    };

    try {
      const picosMg: PicoCoordenada[] = [{ id: "cipo", latitude: -19.34, longitude: -43.62 }];
      const coleta = await coletarPluviometrosCemadenAoVivo(picosMg, opcoes);
      assert.equal(coleta.validas[0].acumulado24hMm, null);

      falhar = true;
      const saude = new RegistroSaudeFontes();
      const emFalha = await coletarPluviometrosCemadenAoVivo(picosMg, { ...opcoes, saude });
      assert.deepEqual(emFalha, { validas: [], cadastradas: null });
      assert.equal(saude.possuiFalha("cemaden"), true);
      assert.equal(saude.paraJson()["cemaden_pluviometros"], undefined);

      falhar = false;
      const foraDoBrasil = await coletarPluviometrosCemadenAoVivo(
        [{ id: "chamonix", latitude: 45.92, longitude: 6.87 }],
        opcoes,
      );
      assert.deepEqual(foraDoBrasil.validas, []);
      assert.deepEqual(foraDoBrasil.cadastradas, []);
    } finally {
      servidor.close();
    }
  },
);

test(
  "Pluviômetros CEMADEN: retenta falha HTTP transitória no cadastro 311_24.json e em UF individual mantendo status ok",
  async () => {
    let tentativasCadastro = 0;
    let tentativasUfMg = 0;
    const servidor = http.createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (u.pathname === "/dados/311_24.json") {
        tentativasCadastro++;
        if (tentativasCadastro === 1) {
          res.writeHead(503).end();
          return;
        }
        res.writeHead(200, { "content-type": "application/javascript" });
        res.end(
          "estacoes(" +
            JSON.stringify([{
              estacao: [{
                idestacao: 3064,
                uf: "MG",
                nomeestacao: "Cipó",
                latitude: -19.37,
                longitude: -43.62,
                status: 0,
              }],
            }]) +
            ");",
        );
        return;
      }
      if (u.pathname === "/graficos/interativo/getJson2.php" && u.searchParams.get("uf") === "MG") {
        tentativasUfMg++;
        if (tentativasUfMg === 1) {
          res.writeHead(502).end();
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify([{
            idestacao: 3064,
            uf: "MG",
            nomeestacao: "Cipó",
            ultimovalor: 0.2,
            acc1hr: 0.4,
            acc24hr: 2.0,
            datahoraUltimovalor: "12/12/26 15:05",
          }]),
        );
        return;
      }
      if (u.pathname === "/inexistente") {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end("[]");
    });

    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      const saude = new RegistroSaudeFontes();
      const coleta = await coletarPluviometrosCemadenAoVivo(
        [{ id: "cipo", latitude: -19.34, longitude: -43.62 }],
        {
          urlCadastroJsonp: `${base}/dados/311_24.json`,
          urlLeiturasUfBase: `${base}/graficos/interativo/getJson2.php`,
          agoraUtc: new Date("2026-12-12T15:10:00Z"),
          saude,
          atrasoRetentativaMs: 0,
        },
      );
      assert.equal(tentativasCadastro, 2);
      assert.equal(tentativasUfMg, 2);
      assert.equal(coleta.validas.length, 1);
      assert.equal(saude.paraJson()["cemaden"]?.status, "ok");

      // HTTP 404 não deve retentar (falha definitiva 4xx)
      const saude404 = new RegistroSaudeFontes();
      const falha404 = await coletarPluviometrosCemadenAoVivo(
        [{ id: "cipo", latitude: -19.34, longitude: -43.62 }],
        {
          urlCadastroJsonp: `${base}/inexistente`,
          urlLeiturasUfBase: `${base}/graficos/interativo/getJson2.php`,
          agoraUtc: new Date("2026-12-12T15:10:00Z"),
          saude: saude404,
          atrasoRetentativaMs: 0,
        },
      );
      assert.deepEqual(falha404, { validas: [], cadastradas: null });
      assert.equal(saude404.possuiFalha("cemaden"), true);
    } finally {
      servidor.close();
    }
  },
);

test(
  "Pluviômetros CEMADEN: usa cache de 24 h sem baixar 311_24.json, descobre qualquer das 27 UFs automaticamente (ex.: PA), reutiliza cache em falha de renovação, detalha UFs falhas e alerta Sentry sobre pico sem cobertura",
  async () => {
    let downloadsCadastro = 0;
    let falharCadastro = false;
    let falharUfPa = false;
    let datahoraLeitura = "21/12/26 12:00";
    const ufsRequisitadas: string[] = [];

    const servidor = http.createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (u.pathname === "/dados/311_24.json") {
        downloadsCadastro++;
        if (falharCadastro) {
          res.writeHead(503).end();
          return;
        }
        res.writeHead(200, { "content-type": "application/javascript" });
        res.end(
          "estacoes(" +
            JSON.stringify([{
              estacao: [
                {
                  idestacao: 3064,
                  uf: "MG",
                  nomeestacao: "Cipó",
                  latitude: -19.37,
                  longitude: -43.62,
                  status: 0,
                },
                {
                  idestacao: 9100,
                  uf: "PA",
                  nomeestacao: "Belém",
                  latitude: -1.45,
                  longitude: -48.50,
                  status: 0,
                },
              ],
            }]) +
            ");",
        );
        return;
      }
      if (u.pathname === "/graficos/interativo/getJson2.php") {
        const uf = u.searchParams.get("uf") ?? "";
        ufsRequisitadas.push(uf);
        if (uf === "PA" && falharUfPa) {
          res.writeHead(502).end();
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify(
            uf === "MG"
              ? [{
                idestacao: 3064,
                uf: "MG",
                nomeestacao: "Cipó",
                ultimovalor: 0.4,
                acc1hr: 1.0,
                acc24hr: 4.5,
                datahoraUltimovalor: datahoraLeitura,
              }]
              : uf === "PA"
              ? [{
                idestacao: 9100,
                uf: "PA",
                nomeestacao: "Belém",
                ultimovalor: 0.8,
                acc1hr: 2.0,
                acc24hr: 12.0,
                datahoraUltimovalor: datahoraLeitura,
              }]
              : [],
          ),
        );
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      const picosMgPa: PicoCoordenada[] = [
        { id: "br_mg_cipo", latitude: -19.34, longitude: -43.62 },
        { id: "br_pa_belem", latitude: -1.46, longitude: -48.49 },
      ];
      const t0 = new Date("2026-12-21T12:05:00.000Z");

      // 1. Cold-start: baixa 311_24.json, descobre MG e PA automaticamente (PA não existia em ENVELOPES_UF!)
      const saude1 = new RegistroSaudeFontes(() => t0);
      const res1 = await coletarPluviometrosCemadenAoVivo(picosMgPa, {
        urlCadastroJsonp: `${base}/dados/311_24.json`,
        urlLeiturasUfBase: `${base}/graficos/interativo/getJson2.php`,
        agoraUtc: t0,
        saude: saude1,
        atrasoRetentativaMs: 0,
      });
      assert.equal(downloadsCadastro, 1);
      assert.deepEqual(res1.cacheCadastroAtualizado?.ufs_alvo, ["MG", "PA"]);
      assert.equal(res1.cacheCadastroAtualizado?.hash_picos, calcularHashPicosCemaden(picosMgPa));
      assert.equal(res1.validas.length, 2);
      assert.equal(saude1.paraJson()["cemaden"].status, "ok");

      // 2. Cache hit (< 24h e mesmo hash_picos): 0 downloads de 311_24.json e não retorna cacheCadastroAtualizado
      const t1 = new Date("2026-12-21T12:15:00.000Z");
      const saude2 = new RegistroSaudeFontes(() => t1);
      const res2 = await coletarPluviometrosCemadenAoVivo(picosMgPa, {
        urlCadastroJsonp: `${base}/dados/311_24.json`,
        urlLeiturasUfBase: `${base}/graficos/interativo/getJson2.php`,
        agoraUtc: t1,
        saude: saude2,
        cacheCadastroAnterior: res1.cacheCadastroAtualizado,
        atrasoRetentativaMs: 0,
      });
      assert.equal(downloadsCadastro, 1);
      assert.equal(res2.cacheCadastroAtualizado, undefined);
      assert.equal(res2.validas.length, 2);
      assert.equal(saude2.paraJson()["cemaden"].status, "ok");

      // 3. Cache expirado (> 24h) + falha ao baixar 311_24.json + falha na UF PA:
      //    reutiliza cache anterior (escape hatch), NÃO sobrescreve cache, registra 'parcial' detalhando renovação e UF PA
      falharCadastro = true;
      falharUfPa = true;
      datahoraLeitura = "22/12/26 12:05";
      const tExpirado = new Date("2026-12-22T12:10:00.000Z");
      const saude3 = new RegistroSaudeFontes(() => tExpirado);
      const res3 = await coletarPluviometrosCemadenAoVivo(picosMgPa, {
        urlCadastroJsonp: `${base}/dados/311_24.json`,
        urlLeiturasUfBase: `${base}/graficos/interativo/getJson2.php`,
        agoraUtc: tExpirado,
        saude: saude3,
        cacheCadastroAnterior: res1.cacheCadastroAtualizado,
        atrasoRetentativaMs: 0,
        maxTentativas: 1,
      });
      assert.equal(downloadsCadastro, 2);
      assert.equal(res3.cacheCadastroAtualizado, undefined);
      assert.equal(res3.validas.length, 1); // MG continuou funcionando via cache!
      assert.equal(saude3.paraJson()["cemaden"].status, "parcial");
      assert.match(saude3.paraJson()["cemaden"].detalhe, /cache anterior reutilizado/);
      assert.match(saude3.paraJson()["cemaden"].detalhe, /PA \(.*502/);

      // 4. Novo pico em região sem nenhuma estação cadastrada (ex.: RR) alerta Sentry ao atualizar cache
      falharCadastro = false;
      falharUfPa = false;
      const sentryFake = new RelatorSentryFake();
      const picosComRr = [
        ...picosMgPa,
        { id: "br_rr_monte_roraima", latitude: 5.14, longitude: -60.76 },
      ];
      await coletarPluviometrosCemadenAoVivo(picosComRr, {
        urlCadastroJsonp: `${base}/dados/311_24.json`,
        urlLeiturasUfBase: `${base}/graficos/interativo/getJson2.php`,
        agoraUtc: tExpirado,
        cacheCadastroAnterior: res1.cacheCadastroAtualizado, // hash mudou -> força renovação
        relatorSentry: sentryFake,
        dsnSentry: "https://pub@o1.ingest.sentry.io/999",
        atrasoRetentativaMs: 0,
      });
      assert.equal(sentryFake.eventos.length, 1);
      assert.deepEqual(sentryFake.eventos[0].fingerprint, [
        "cemaden-picos-sem-cobertura-regional",
      ]);
      assert.match(sentryFake.eventos[0].mensagem, /br_rr_monte_roraima/);
    } finally {
      servidor.close();
    }
  },
);
