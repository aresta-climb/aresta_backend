// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { RelatorSentryFake } from "../compartilhado/relator_sentry_fake.ts";
import { processarRequisicao as processarRequisicaoProxyCemaden } from "../../../cloudflare/cemaden-proxy/src/index.ts";
import { pontoEmPoligono } from "./geometria_contornos.ts";
import {
  calcularHashPicosCemaden,
  coletarPluviometrosCemadenAoVivo,
  interpolarChuvaPluviometrosCemaden,
  TIMEOUT_CADASTRO_PROXY_CEMADEN_MS,
  TIMEOUT_LOTE_PROXY_CEMADEN_MS,
  UFS_BRASIL_27,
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
  "Pluviômetros CEMADEN: coleta sempre todas as 27 UFs, extrai os 9 acumulados preservando null, inclui inativas em cadastroCompletoNacional e retorna UFS_BRASIL_27 em falha total",
  async () => {
    let falhar = false;
    const ufsConsultadas = new Set<string>();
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
              estacao: [
                {
                  idestacao: 3064,
                  codestacao: "310620001A",
                  uf: "MG",
                  cidade: "SANTANA DO RIACHO",
                  nomeestacao: "Cipó",
                  latitude: -19.37,
                  longitude: -43.62,
                  idtipoestacao: 1,
                  tipoestacao: "Pluviométrica",
                  status: 0,
                },
                {
                  idestacao: 3099,
                  codestacao: "",
                  uf: "AM",
                  cidade: "MANAUS",
                  nomeestacao: "Desativada",
                  latitude: -3.1,
                  longitude: -60.0,
                  idtipoestacao: 1,
                  tipoestacao: "Pluviométrica",
                  status: 1,
                },
              ],
            }]) +
            ");",
        );
        return;
      }
      const uf = u.searchParams.get("uf") ?? "";
      ufsConsultadas.add(uf);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify(
          uf === "MG"
            ? [{
              idestacao: 3064,
              uf: "MG",
              nomeestacao: "Cipó",
              ultimovalor: 0.4,
              acc1hr: 1.2,
              acc3hr: 3.4,
              acc6hr: 5.6,
              acc12hr: 7.8,
              acc24hr: "-",
              acc48hr: 12.0,
              acc72hr: "18,5",
              acc96hr: null,
              datahoraUltimovalor: "12/12/26 15:00",
            }]
            : [],
        ),
      );
    });
    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;
    const opcoes = {
      urlCadastroJsonp: `${base}/dados/311_24.json`,
      urlLeiturasUfBase: `${base}/graficos/interativo/getJson2.php`,
      agoraUtc: new Date("2026-12-12T15:10:00Z"),
      atrasoRetentativaMs: 0,
    };

    try {
      const picosMg: PicoCoordenada[] = [{ id: "cipo", latitude: -19.34, longitude: -43.62 }];
      assert.ok(calcularHashPicosCemaden(picosMg).startsWith("nacional-v2-"));
      assert.equal(UFS_BRASIL_27.length, 27);

      const coleta = await coletarPluviometrosCemadenAoVivo(picosMg, opcoes);
      assert.deepEqual([...ufsConsultadas].sort(), [...UFS_BRASIL_27]);
      assert.deepEqual(coleta.ufsFalhas, []);
      assert.equal(coleta.validas.length, 1);
      const est = coleta.validas[0];
      assert.equal(est.ultimos10mMm, 0.4);
      assert.equal(est.acumulado1hBrutoMm, 1.2);
      assert.equal(est.acumulado3hMm, 3.4);
      assert.equal(est.acumulado6hMm, 5.6);
      assert.equal(est.acumulado12hMm, 7.8);
      assert.equal(est.acumulado24hMm, null);
      assert.equal(est.acumulado48hMm, 12.0);
      assert.equal(est.acumulado72hMm, 18.5);
      assert.equal(est.acumulado96hMm, null);
      // cadastroCompletoNacional inclui ativas (status=0) e inativas (status=1)
      assert.equal(coleta.cadastroCompletoNacional?.length, 2);
      assert.equal(coleta.cadastroCompletoNacional?.[0].codestacao, "310620001A");
      assert.equal(coleta.cadastroCompletoNacional?.[1].codestacao, null);
      assert.equal(coleta.cadastroCompletoNacional?.[1].status, 1);
      // cadastradas (ativas) mantém apenas status=0
      assert.equal(coleta.cadastradas?.length, 1);

      // forcarRenovacaoCadastro baixa 311_24.json mesmo com cache fresco
      const coletaForcada = await coletarPluviometrosCemadenAoVivo(picosMg, {
        ...opcoes,
        cacheCadastroAnterior: coleta.cacheCadastroAtualizado,
        forcarRenovacaoCadastro: true,
      });
      assert.equal(coletaForcada.cadastroCompletoNacional?.length, 2);

      falhar = true;
      const saude = new RegistroSaudeFontes();
      const emFalha = await coletarPluviometrosCemadenAoVivo(picosMg, { ...opcoes, saude });
      assert.deepEqual(emFalha, {
        validas: [],
        cadastradas: null,
        ufsFalhas: [...UFS_BRASIL_27],
      });
      assert.equal(saude.possuiFalha("cemaden"), true);
      assert.equal(saude.paraJson()["cemaden_pluviometros"], undefined);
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
      assert.deepEqual(falha404, {
        validas: [],
        cadastradas: null,
        ufsFalhas: [...UFS_BRASIL_27],
      });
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
      assert.deepEqual(res1.cacheCadastroAtualizado?.ufs_alvo, [...UFS_BRASIL_27]);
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
      assert.deepEqual(res3.ufsFalhas, ["PA"]);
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

test(
  "Pluviômetros CEMADEN: limita concorrência em lotes de 3 UFs por padrão e aplica jitter na retentativa transitória",
  async () => {
    const ufs = ["BA", "DF", "ES", "GO", "MG", "PR", "RJ", "SP"];
    const picos: PicoCoordenada[] = ufs.map((uf, idx) => ({
      id: `pico_${uf.toLowerCase()}`,
      latitude: -20 + idx * 0.5,
      longitude: -44,
    }));
    const cacheFresco = {
      atualizado_em: "2026-12-24T04:00:00.000Z",
      hash_picos: calcularHashPicosCemaden(picos),
      ufs_alvo: ufs,
      estacoes: ufs.map((uf, idx) =>
        [
          1000 + idx,
          -20 + idx * 0.5,
          -44,
          uf,
          `PCD ${uf}`,
        ] as [number, number, number, string, string]
      ),
    };

    let emVooAtual = 0;
    let picoConcorrencia = 0;
    let tentativasEs = 0;
    const temposEs: number[] = [];
    const timersAtivos = new Set<ReturnType<typeof setTimeout>>();

    const servidor = http.createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      const uf = u.searchParams.get("uf") ?? "";
      const idx = ufs.indexOf(uf);
      emVooAtual++;
      if (emVooAtual > picoConcorrencia) picoConcorrencia = emVooAtual;

      const timer = setTimeout(() => {
        timersAtivos.delete(timer);
        emVooAtual--;
        if (uf === "ES") {
          tentativasEs++;
          temposEs.push(Date.now());
          if (tentativasEs === 1) {
            res.writeHead(503).end();
            return;
          }
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify([{
            idestacao: 1000 + idx,
            uf,
            nomeestacao: `PCD ${uf}`,
            ultimovalor: 0.2,
            acc1hr: 0.4,
            acc24hr: 2.0,
            datahoraUltimovalor: "24/12/26 04:50",
          }]),
        );
      }, 25);
      timersAtivos.add(timer);
    });

    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;
    let chamadasAleatorio = 0;

    try {
      const saude = new RegistroSaudeFontes();
      const coleta = await coletarPluviometrosCemadenAoVivo(picos, {
        urlCadastroJsonp: `${base}/dados/311_24.json`,
        urlLeiturasUfBase: `${base}/graficos/interativo/getJson2.php`,
        agoraUtc: new Date("2026-12-24T04:53:00.000Z"),
        saude,
        cacheCadastroAnterior: cacheFresco,
        ufsAlvoOverride: ufs,
        atrasoRetentativaMs: 25,
        jitterMaximoMs: 30,
        aleatorio: () => {
          chamadasAleatorio++;
          return 0.5;
        },
      });

      assert.equal(coleta.validas.length, 8);
      assert.equal(saude.paraJson()["cemaden"]?.status, "ok");
      assert.ok(
        picoConcorrencia <= 3,
        `Concorrência máxima deveria ser <= 3, obteve ${picoConcorrencia}`,
      );
      assert.ok(
        picoConcorrencia >= 2,
        `Deveria paralelizar dentro do lote de 3 UFs, obteve ${picoConcorrencia}`,
      );
      assert.equal(tentativasEs, 2);
      assert.equal(chamadasAleatorio, 1);
      // 25 ms (atraso) + 15 ms (jitter 0.5 * 30) + 25 ms (latência servidor) >= 55 ms
      assert.ok(
        temposEs[1] - temposEs[0] >= 35,
        `Esperava espera com jitter entre tentativas de ES, obteve ${temposEs[1] - temposEs[0]} ms`,
      );
    } finally {
      for (const t of timersAtivos) clearTimeout(t);
      servidor.close();
    }
  },
);

test(
  "Pluviômetros CEMADEN: circuit-breaker intra-lote aborta imediatamente em falha total de timeout na 1ª tentativa sem gastar 2ª tentativa nem lotes restantes",
  async () => {
    const ufs = ["BA", "DF", "ES", "GO", "MG", "PR", "RJ", "SP"];
    const picos: PicoCoordenada[] = ufs.map((uf, idx) => ({
      id: `pico_${uf.toLowerCase()}`,
      latitude: -20 + idx * 0.5,
      longitude: -44,
    }));
    const cacheFresco = {
      atualizado_em: "2026-12-24T04:00:00.000Z",
      hash_picos: calcularHashPicosCemaden(picos),
      ufs_alvo: ufs,
      estacoes: ufs.map((uf, idx) =>
        [
          2000 + idx,
          -20 + idx * 0.5,
          -44,
          uf,
          `PCD ${uf}`,
        ] as [number, number, number, string, string]
      ),
    };

    const ufsRequisitadas: string[] = [];
    const timersAtivos = new Set<ReturnType<typeof setTimeout>>();

    const servidor = http.createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      ufsRequisitadas.push(u.searchParams.get("uf") ?? "");
      const timer = setTimeout(() => {
        timersAtivos.delete(timer);
        if (!res.writableEnded) {
          res.writeHead(200).end("[]");
        }
      }, 1000);
      timersAtivos.add(timer);
      req.on("close", () => {
        clearTimeout(timer);
        timersAtivos.delete(timer);
      });
    });

    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      const saude = new RegistroSaudeFontes();
      const coleta = await coletarPluviometrosCemadenAoVivo(picos, {
        urlCadastroJsonp: `${base}/dados/311_24.json`,
        urlLeiturasUfBase: `${base}/graficos/interativo/getJson2.php`,
        agoraUtc: new Date("2026-12-24T04:53:00.000Z"),
        saude,
        cacheCadastroAnterior: cacheFresco,
        ufsAlvoOverride: ufs,
        timeoutLeituraUfMs: 80,
        maxTentativas: 2,
        atrasoRetentativaMs: 0,
      });

      assert.deepEqual(coleta, {
        validas: [],
        cadastradas: null,
        ufsFalhas: [...ufs],
      });
      // Apenas o 1º lote (3 UFs) tentou 1 vez; 2ª tentativa e os outros 5 estados foram abortados
      assert.deepEqual(ufsRequisitadas.sort(), ["BA", "DF", "ES"]);
      assert.equal(saude.possuiFalha("cemaden"), true);
      const detalhe = saude.paraJson()["cemaden"].detalhe ?? "";
      assert.match(detalhe, /Todas as 8 UFs do CEMADEN falharam/);
      assert.match(detalhe, /circuit-breaker/);
      assert.match(detalhe, /5 abortadas: GO, MG, PR, RJ, SP/);
      assert.match(detalhe, /BA \(/);
      assert.match(detalhe, /DF \(/);
      assert.match(detalhe, /ES \(/);
    } finally {
      for (const t of timersAtivos) clearTimeout(t);
      servidor.closeAllConnections?.();
      servidor.close();
    }
  },
);

test(
  "Pluviômetros CEMADEN: circuit-breaker entre lotes aborta em HTTP 503 persistente e preserva leituras parciais se atuar a partir do 2º lote",
  async () => {
    const ufs = ["BA", "DF", "ES", "GO", "MG", "PR", "RJ", "SP"];
    const picos: PicoCoordenada[] = ufs.map((uf, idx) => ({
      id: `pico_${uf.toLowerCase()}`,
      latitude: -20 + idx * 0.5,
      longitude: -44,
    }));
    const cacheFresco = {
      atualizado_em: "2026-12-24T04:00:00.000Z",
      hash_picos: calcularHashPicosCemaden(picos),
      ufs_alvo: ufs,
      estacoes: ufs.map((uf, idx) =>
        [
          3000 + idx,
          -20 + idx * 0.5,
          -44,
          uf,
          `PCD ${uf}`,
        ] as [number, number, number, string, string]
      ),
    };

    let modo: "503_tudo" | "lote2_timeout" = "503_tudo";
    const ufsRequisitadas: string[] = [];
    const timersAtivos = new Set<ReturnType<typeof setTimeout>>();

    const servidor = http.createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      const uf = u.searchParams.get("uf") ?? "";
      const idx = ufs.indexOf(uf);
      ufsRequisitadas.push(uf);

      if (modo === "503_tudo") {
        res.writeHead(503).end();
        return;
      }

      if (["BA", "DF", "ES"].includes(uf)) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify([{
            idestacao: 3000 + idx,
            uf,
            nomeestacao: `PCD ${uf}`,
            ultimovalor: 0.4,
            acc1hr: 1.2,
            acc24hr: 5.0,
            datahoraUltimovalor: "24/12/26 04:50",
          }]),
        );
        return;
      }

      const timer = setTimeout(() => {
        timersAtivos.delete(timer);
        if (!res.writableEnded) {
          res.writeHead(200).end("[]");
        }
      }, 1000);
      timersAtivos.add(timer);
      req.on("close", () => {
        clearTimeout(timer);
        timersAtivos.delete(timer);
      });
    });

    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      // 1. HTTP 503 em todo o 1º lote: retenta 1x (6 reqs) e aborta os 5 estados restantes
      const saude503 = new RegistroSaudeFontes();
      const res503 = await coletarPluviometrosCemadenAoVivo(picos, {
        urlCadastroJsonp: `${base}/dados/311_24.json`,
        urlLeiturasUfBase: `${base}/graficos/interativo/getJson2.php`,
        agoraUtc: new Date("2026-12-24T04:53:00.000Z"),
        saude: saude503,
        cacheCadastroAnterior: cacheFresco,
        ufsAlvoOverride: ufs,
        maxTentativas: 2,
        atrasoRetentativaMs: 0,
      });
      assert.deepEqual(res503, {
        validas: [],
        cadastradas: null,
        ufsFalhas: [...ufs],
      });
      assert.equal(ufsRequisitadas.length, 6);
      assert.equal(
        ufsRequisitadas.every((uf) => ["BA", "DF", "ES"].includes(uf)),
        true,
      );
      assert.equal(saude503.possuiFalha("cemaden"), true);
      assert.match(
        saude503.paraJson()["cemaden"].detalhe ?? "",
        /5 abortadas: GO, MG, PR, RJ, SP/,
      );

      // 2. Lote 1 sucede, Lote 2 sofre timeout total -> Lote 3 abortado e status parcial preserva 3 leituras
      modo = "lote2_timeout";
      ufsRequisitadas.length = 0;
      const saudeParcial = new RegistroSaudeFontes();
      const resParcial = await coletarPluviometrosCemadenAoVivo(picos, {
        urlCadastroJsonp: `${base}/dados/311_24.json`,
        urlLeiturasUfBase: `${base}/graficos/interativo/getJson2.php`,
        agoraUtc: new Date("2026-12-24T04:53:00.000Z"),
        saude: saudeParcial,
        cacheCadastroAnterior: cacheFresco,
        ufsAlvoOverride: ufs,
        timeoutLeituraUfMs: 80,
        maxTentativas: 2,
        atrasoRetentativaMs: 0,
      });
      assert.equal(resParcial.validas.length, 3);
      assert.notEqual(resParcial.cadastradas, null);
      // ufsFalhas inclui tanto o lote que falhou (GO, MG, PR) quanto as abortadas pelo circuit-breaker (RJ, SP)!
      assert.deepEqual(resParcial.ufsFalhas, ["GO", "MG", "PR", "RJ", "SP"]);
      assert.deepEqual(ufsRequisitadas.sort(), [
        "BA",
        "DF",
        "ES",
        "GO",
        "MG",
        "PR",
      ]);
      assert.equal(saudeParcial.paraJson()["cemaden"].status, "parcial");
      const detalheParcial = saudeParcial.paraJson()["cemaden"].detalhe ?? "";
      assert.match(detalheParcial, /5\/8 UFs falharam/);
      assert.match(detalheParcial, /circuit-breaker/);
      assert.match(detalheParcial, /2 abortadas: RJ, SP/);
    } finally {
      for (const t of timersAtivos) clearTimeout(t);
      servidor.closeAllConnections?.();
      servidor.close();
    }
  },
);

test(
  "Pluviômetros CEMADEN: isola JSON malformado sem retentar, interrompe retentativa se 503 virar 404, aciona circuit-breaker em lote único e sanitiza registros corrompidos",
  async () => {
    const picos: PicoCoordenada[] = [
      { id: "pico_mg", latitude: -19.86, longitude: -43.97 },
      { id: "pico_rj", latitude: -22.90, longitude: -43.17 },
      { id: "pico_sp", latitude: -23.55, longitude: -46.63 },
    ];
    const cacheTresUfs = {
      atualizado_em: "2026-12-24T04:00:00.000Z",
      hash_picos: calcularHashPicosCemaden(picos),
      ufs_alvo: ["MG", "RJ", "SP"],
      estacoes: [
        [4001, -19.86, -43.97, "MG", "PCD MG"],
        [4002, -22.90, -43.17, "RJ", "PCD RJ"],
        [4003, -23.55, -46.63, "SP", "PCD SP"],
      ] as Array<[number, number, number, string, string]>,
    };

    let modo: "sanitizacao" | "lote_unico_timeout" | "jsonp_invalido" = "sanitizacao";
    const contagemPorUf: Record<string, number> = {};
    const timersAtivos = new Set<ReturnType<typeof setTimeout>>();

    const servidor = http.createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (u.pathname === "/dados/311_24.json") {
        res.writeHead(200, { "content-type": "application/javascript" });
        if (modo === "jsonp_invalido") {
          res.end("estacoes({\"inesperado\":true});");
          return;
        }
        res.end(
          "estacoes(" +
            JSON.stringify([{
              estacao: [
                {
                  idestacao: 4001,
                  uf: "MG",
                  nomeestacao: "PCD MG",
                  latitude: -19.86,
                  longitude: -43.97,
                  status: 0,
                },
                {
                  idestacao: 4099,
                  uf: "MG",
                  nomeestacao: "Inativa",
                  latitude: -19.86,
                  longitude: -43.97,
                  status: 1,
                },
              ],
            }]) +
            ");",
        );
        return;
      }

      const uf = u.searchParams.get("uf") ?? "";
      contagemPorUf[uf] = (contagemPorUf[uf] ?? 0) + 1;

      if (modo === "lote_unico_timeout") {
        const timer = setTimeout(() => {
          timersAtivos.delete(timer);
          if (!res.writableEnded) res.writeHead(200).end("[]");
        }, 1000);
        timersAtivos.add(timer);
        req.on("close", () => {
          clearTimeout(timer);
          timersAtivos.delete(timer);
        });
        return;
      }

      if (uf === "RJ") {
        // HTML inesperado com HTTP 200 -> SyntaxError não deve retentar nem derrubar MG
        res.writeHead(200, { "content-type": "text/html" });
        res.end("<html>Erro PHP</html>");
        return;
      }
      if (uf === "SP") {
        // 1ª tentativa 503 (retentável), 2ª tentativa 404 (definitiva -> para antes da 3ª!)
        res.writeHead(contagemPorUf[uf] === 1 ? 503 : 404).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify([
          {
            idestacao: 4001,
            uf: "MG",
            nomeestacao: "PCD MG",
            ultimovalor: 0.2,
            acc1hr: "",
            acc24hr: "",
            datahoraUltimovalor: "24/12/26 04:50",
          },
          // Duplicada -> ignorada
          {
            idestacao: 4001,
            uf: "MG",
            ultimovalor: 1.0,
            datahoraUltimovalor: "24/12/26 04:50",
          },
          // Fora do cadastro regional -> ignorada
          {
            idestacao: 999999,
            uf: "MG",
            ultimovalor: 1.0,
            datahoraUltimovalor: "24/12/26 04:50",
          },
          // Timestamp malformado -> ignorada
          {
            idestacao: 4002,
            uf: "MG",
            ultimovalor: 1.0,
            datahoraUltimovalor: "invalida",
          },
        ]),
      );
    });

    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      // 1. RJ retorna HTML (1 req), SP retorna 503->404 (2 reqs mesmo com maxTentativas=3), MG sanitiza duplicatas/lixo
      const saude1 = new RegistroSaudeFontes();
      const res1 = await coletarPluviometrosCemadenAoVivo(picos, {
        urlCadastroJsonp: `${base}/dados/311_24.json`,
        urlLeiturasUfBase: `${base}/graficos/interativo/getJson2.php`,
        agoraUtc: new Date("2026-12-24T04:53:00.000Z"),
        saude: saude1,
        cacheCadastroAnterior: cacheTresUfs,
        ufsAlvoOverride: ["MG", "RJ", "SP"],
        maxTentativas: 3,
        atrasoRetentativaMs: 0,
      });
      assert.equal(res1.validas.length, 1);
      assert.equal(res1.validas[0].acumulado24hMm, null);
      assert.deepEqual(res1.ufsFalhas, ["RJ", "SP"]);
      assert.equal(contagemPorUf["RJ"], 1);
      assert.equal(contagemPorUf["SP"], 2);
      assert.equal(saude1.paraJson()["cemaden"].status, "parcial");

      // 2. Cadastro com estação inativa (status=1) descartada das ativas e preservada em cadastroCompletoNacional
      const resCad = await coletarPluviometrosCemadenAoVivo([picos[0]], {
        urlCadastroJsonp: `${base}/dados/311_24.json`,
        urlLeiturasUfBase: `${base}/graficos/interativo/getJson2.php`,
        agoraUtc: new Date("2026-12-24T04:53:00.000Z"),
        ufsAlvoOverride: ["MG"],
        atrasoRetentativaMs: 0,
      });
      assert.equal(resCad.cadastradas?.length, 1);
      assert.equal(resCad.cadastroCompletoNacional?.length, 2);

      // 3. Lote único de 3 UFs dando timeout total: circuit-breaker pula 2ª tentativa sem UFs abortadas extras
      modo = "lote_unico_timeout";
      const saude2 = new RegistroSaudeFontes();
      const res2 = await coletarPluviometrosCemadenAoVivo(picos, {
        urlCadastroJsonp: `${base}/dados/311_24.json`,
        urlLeiturasUfBase: `${base}/graficos/interativo/getJson2.php`,
        agoraUtc: new Date("2026-12-24T04:53:00.000Z"),
        saude: saude2,
        cacheCadastroAnterior: cacheTresUfs,
        ufsAlvoOverride: ["MG", "RJ", "SP"],
        timeoutLeituraUfMs: 60,
        maxTentativas: 2,
        atrasoRetentativaMs: 0,
      });
      assert.deepEqual(res2, {
        validas: [],
        cadastradas: null,
        ufsFalhas: ["MG", "RJ", "SP"],
      });
      assert.match(
        saude2.paraJson()["cemaden"].detalhe ?? "",
        /Todas as 3 UFs do CEMADEN falharam \(circuit-breaker acionado\):/,
      );

      // 4. Cadastro 311_24.json com formato inesperado falha explicitamente
      modo = "jsonp_invalido";
      const saude3 = new RegistroSaudeFontes();
      const res3 = await coletarPluviometrosCemadenAoVivo([picos[0]], {
        urlCadastroJsonp: `${base}/dados/311_24.json`,
        urlLeiturasUfBase: `${base}/graficos/interativo/getJson2.php`,
        agoraUtc: new Date("2026-12-24T04:53:00.000Z"),
        saude: saude3,
        atrasoRetentativaMs: 0,
      });
      assert.deepEqual(res3, {
        validas: [],
        cadastradas: null,
        ufsFalhas: [...UFS_BRASIL_27],
      });
      assert.match(
        saude3.paraJson()["cemaden"].detalhe ?? "",
        /Formato JSONP inesperado/,
      );
    } finally {
      for (const t of timersAtivos) clearTimeout(t);
      servidor.closeAllConnections?.();
      servidor.close();
    }
  },
);

test(
  "Pluviômetros CEMADEN (Proxy Cloudflare ponta a ponta): coleta cadastro e 27 UFs em 3 lotes de 9 via Worker real sem chamar upstream direto",
  async () => {
    const chamadasDiretas: string[] = [];
    const chamadasProxy: string[] = [];

    // 1. Micro-servidor simulando o upstream oficial do CEMADEN (chamado apenas pelo Worker)
    const servidorUpstream = Deno.serve(
      { port: 0, hostname: "127.0.0.1", onListen: () => {} },
      (req) => {
        const u = new URL(req.url);
        if (u.pathname === "/dados/311_24.json") {
          return new Response(
            "estacoes(" +
              JSON.stringify([
                {
                  estacao: [
                    {
                      idestacao: 9410,
                      uf: "MG",
                      cidade: "SANTA LUZIA",
                      nomeestacao: "Carreira Comprida",
                      latitude: -19.77,
                      longitude: -43.85,
                      status: 0,
                    },
                    {
                      idestacao: 13822,
                      uf: "RJ",
                      cidade: "TERESOPOLIS",
                      nomeestacao: "PARNASO",
                      latitude: -22.45,
                      longitude: -42.98,
                      status: 0,
                    },
                  ],
                },
              ]) +
              ");",
            { status: 200, headers: { "Content-Type": "application/javascript" } },
          );
        }
        if (u.pathname === "/graficos/interativo/getJson2.php") {
          const uf = u.searchParams.get("uf");
          if (uf === "MG") {
            return new Response(
              JSON.stringify([
                {
                  idestacao: 9410,
                  uf: "MG",
                  cidade: "SANTA LUZIA",
                  nomeestacao: "Carreira Comprida",
                  ultimovalor: 0.6,
                  acc1hr: 1.2,
                  acc3hr: 2.0,
                  acc24hr: 8.5,
                  acc96hr: 15.0,
                  datahoraUltimovalor: "26/12/26 11:55",
                },
              ]),
              { status: 200, headers: { "Content-Type": "application/json" } },
            );
          }
          if (uf === "RJ") {
            return new Response(
              JSON.stringify([
                {
                  idestacao: 13822,
                  uf: "RJ",
                  cidade: "TERESOPOLIS",
                  nomeestacao: "PARNASO",
                  ultimovalor: 0.0,
                  acc1hr: 0.0,
                  acc24hr: 0.0,
                  datahoraUltimovalor: "26/12/26 11:55",
                },
              ]),
              { status: 200, headers: { "Content-Type": "application/json" } },
            );
          }
          return new Response("[]", {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("not found", { status: 404 });
      },
    );

    const baseUpstream = `http://127.0.0.1:${servidorUpstream.addr.port}`;

    // 2. Micro-servidor rodando o handler REAL do Cloudflare Worker aresta-cemaden-proxy
    const servidorProxy = Deno.serve(
      { port: 0, hostname: "127.0.0.1", onListen: () => {} },
      (req) => {
        const u = new URL(req.url);
        chamadasProxy.push(`${u.pathname}${u.search}`);
        return processarRequisicaoProxyCemaden(req, {
          CEMADEN_PROXY_TOKEN: "token-secreto-cemaden",
          CEMADEN_URL_LEITURAS_UF_BASE:
            `${baseUpstream}/graficos/interativo/getJson2.php`,
          CEMADEN_URL_CADASTRO_JSONP: `${baseUpstream}/dados/311_24.json`,
          CEMADEN_ATRASO_RETENTATIVA_MS: "0",
        });
      },
    );

    // 3. Servidor direto dummy que não deve ser chamado quando o proxy está saudável
    const servidorDiretoSentinela = Deno.serve(
      { port: 0, hostname: "127.0.0.1", onListen: () => {} },
      (req) => {
        chamadasDiretas.push(req.url);
        return new Response("nao-deveria-chamar", { status: 500 });
      },
    );

    try {
      const baseProxy = `http://127.0.0.1:${servidorProxy.addr.port}`;
      const baseSentinela = `http://127.0.0.1:${servidorDiretoSentinela.addr.port}`;
      const saude = new RegistroSaudeFontes();
      const relator = new RelatorSentryFake();

      const coleta = await coletarPluviometrosCemadenAoVivo(
        [{ id: "santa_luzia", latitude: -19.77, longitude: -43.85 }],
        {
          urlCadastroJsonp: `${baseSentinela}/dados/311_24.json`,
          urlLeiturasUfBase: `${baseSentinela}/graficos/interativo/getJson2.php`,
          urlProxyBase: baseProxy,
          tokenProxy: "token-secreto-cemaden",
          agoraUtc: new Date("2026-12-26T12:00:00Z"),
          saude,
          relatorSentry: relator,
          dsnSentry: "https://fake@sentry.io/1",
          atrasoRetentativaMs: 0,
        },
      );

      assert.equal(chamadasDiretas.length, 0);
      assert.equal(chamadasProxy.length, 4); // 1 cadastro + 3 lotes de 9 UFs
      assert.equal(chamadasProxy[0], "/v1/cemaden/cadastro");
      assert.equal(
        chamadasProxy.slice(1).every((c) => c.startsWith("/v1/cemaden/lote?ufs=")),
        true,
      );
      assert.equal(coleta.validas.length, 2);
      assert.deepEqual(coleta.ufsFalhas, []);
      assert.equal(coleta.cadastroCompletoNacional?.length, 2);
      assert.equal(saude.paraJson()["cemaden"].status, "ok");
      assert.equal(relator.eventos.length, 0);
    } finally {
      await servidorProxy.shutdown();
      await servidorUpstream.shutdown();
      await servidorDiretoSentinela.shutdown();
    }
  },
);

test(
  "Pluviômetros CEMADEN (Proxy Cloudflare): preserva falha parcial por UF no lote e aciona circuit-breaker em HTTP 502 total sem fallback direto indevido",
  async () => {
    let modo: "parcial" | "total_502" = "parcial";
    let lotesChamados = 0;
    let chamadasDiretas = 0;

    const servidorProxy = Deno.serve(
      { port: 0, hostname: "127.0.0.1", onListen: () => {} },
      (req) => {
        const u = new URL(req.url);
        if (u.pathname === "/v1/cemaden/lote") {
          lotesChamados++;
          const ufs = (u.searchParams.get("ufs") ?? "").split(",").filter(Boolean);
          if (modo === "total_502") {
            const erros: Record<string, string> = {};
            for (const uf of ufs) erros[uf] = "Signal timed out.";
            return new Response(JSON.stringify({ ok: {}, erros }), {
              status: 502,
              headers: { "Content-Type": "application/json" },
            });
          }
          const ok: Record<string, unknown[]> = {};
          const erros: Record<string, string> = {};
          for (const uf of ufs) {
            if (uf === "AM") {
              erros[uf] = "HTTP 503";
            } else if (uf === "MG") {
              ok[uf] = [
                {
                  idestacao: 9410,
                  uf: "MG",
                  cidade: "SANTA LUZIA",
                  nomeestacao: "Carreira",
                  ultimovalor: 0.4,
                  acc1hr: 0.8,
                  acc24hr: 4.0,
                  datahoraUltimovalor: "26/12/26 11:55",
                },
              ];
            } else {
              ok[uf] = [];
            }
          }
          return new Response(JSON.stringify({ ok, erros }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("not found", { status: 404 });
      },
    );

    const servidorDireto = Deno.serve(
      { port: 0, hostname: "127.0.0.1", onListen: () => {} },
      () => {
        chamadasDiretas++;
        return new Response("[]", { status: 200 });
      },
    );

    try {
      const picos: PicoCoordenada[] = [
        { id: "santa_luzia", latitude: -19.77, longitude: -43.85 },
      ];
      const cacheFresco = {
        atualizado_em: "2026-12-26T10:00:00Z",
        hash_picos: calcularHashPicosCemaden(picos),
        ufs_alvo: [...UFS_BRASIL_27],
        estacoes: [[9410, -19.77, -43.85, "MG", "Carreira"]] as Array<
          [number, number, number, string, string]
        >,
      };

      const saudeParcial = new RegistroSaudeFontes();
      const resParcial = await coletarPluviometrosCemadenAoVivo(picos, {
        urlCadastroJsonp: `http://127.0.0.1:${servidorDireto.addr.port}/311_24.json`,
        urlLeiturasUfBase: `http://127.0.0.1:${servidorDireto.addr.port}/getJson2.php`,
        urlProxyBase: `http://127.0.0.1:${servidorProxy.addr.port}`,
        tokenProxy: "tok",
        agoraUtc: new Date("2026-12-26T12:00:00Z"),
        saude: saudeParcial,
        cacheCadastroAnterior: cacheFresco,
        atrasoRetentativaMs: 0,
      });
      assert.equal(lotesChamados, 3);
      assert.equal(chamadasDiretas, 0);
      assert.equal(resParcial.validas.length, 1);
      assert.deepEqual(resParcial.ufsFalhas, ["AM"]);
      assert.equal(saudeParcial.paraJson()["cemaden"].status, "parcial");

      // Agora simula queda total do CEMADEN upstream (HTTP 502 com {ok:{}, erros:{...}}):
      // circuit-breaker aborta lotes 2 e 3 sem acionar fallback direto indevido
      modo = "total_502";
      lotesChamados = 0;
      const saude502 = new RegistroSaudeFontes();
      const res502 = await coletarPluviometrosCemadenAoVivo(picos, {
        urlCadastroJsonp: `http://127.0.0.1:${servidorDireto.addr.port}/311_24.json`,
        urlLeiturasUfBase: `http://127.0.0.1:${servidorDireto.addr.port}/getJson2.php`,
        urlProxyBase: `http://127.0.0.1:${servidorProxy.addr.port}`,
        tokenProxy: "tok",
        agoraUtc: new Date("2026-12-26T12:00:00Z"),
        saude: saude502,
        cacheCadastroAnterior: cacheFresco,
        atrasoRetentativaMs: 0,
      });
      assert.equal(lotesChamados, 1); // Lotes 2 e 3 abortados pelo circuit-breaker
      assert.equal(chamadasDiretas, 0);
      assert.deepEqual(res502, {
        validas: [],
        cadastradas: null,
        ufsFalhas: [...UFS_BRASIL_27],
      });
      assert.equal(saude502.possuiFalha("cemaden"), true);
      assert.match(
        saude502.paraJson()["cemaden"].detalhe ?? "",
        /circuit-breaker acionado; 18 abortadas/,
      );
    } finally {
      await servidorProxy.shutdown();
      await servidorDireto.shutdown();
    }
  },
);

test(
  "Pluviômetros CEMADEN (Proxy Cloudflare): reporta ao Sentry e aciona contingência direta quando o próprio proxy falha (HTTP 500/401)",
  async () => {
    const servidorProxyQuebrado = Deno.serve(
      { port: 0, hostname: "127.0.0.1", onListen: () => {} },
      () => new Response(JSON.stringify({ erro: "Token inválido" }), { status: 401 }),
    );

    let diretosCadastro = 0;
    let diretosUfs = 0;
    const servidorDireto = Deno.serve(
      { port: 0, hostname: "127.0.0.1", onListen: () => {} },
      (req) => {
        const u = new URL(req.url);
        if (u.pathname === "/dados/311_24.json") {
          diretosCadastro++;
          return new Response(
            "estacoes(" +
              JSON.stringify([
                {
                  estacao: [
                    {
                      idestacao: 9410,
                      uf: "MG",
                      cidade: "SANTA LUZIA",
                      nomeestacao: "Carreira",
                      latitude: -19.77,
                      longitude: -43.85,
                      status: 0,
                    },
                  ],
                },
              ]) +
              ");",
            { status: 200 },
          );
        }
        if (u.pathname === "/graficos/interativo/getJson2.php") {
          diretosUfs++;
          if (u.searchParams.get("uf") === "MG") {
            return new Response(
              JSON.stringify([
                {
                  idestacao: 9410,
                  uf: "MG",
                  cidade: "SANTA LUZIA",
                  nomeestacao: "Carreira",
                  ultimovalor: 0.4,
                  acc1hr: 0.8,
                  acc24hr: 4.0,
                  datahoraUltimovalor: "26/12/26 11:55",
                },
              ]),
              { status: 200 },
            );
          }
          return new Response("[]", { status: 200 });
        }
        return new Response("not found", { status: 404 });
      },
    );

    try {
      const saude = new RegistroSaudeFontes();
      const relator = new RelatorSentryFake();

      const coleta = await coletarPluviometrosCemadenAoVivo(
        [{ id: "santa_luzia", latitude: -19.77, longitude: -43.85 }],
        {
          urlCadastroJsonp:
            `http://127.0.0.1:${servidorDireto.addr.port}/dados/311_24.json`,
          urlLeiturasUfBase:
            `http://127.0.0.1:${servidorDireto.addr.port}/graficos/interativo/getJson2.php`,
          urlProxyBase: `http://127.0.0.1:${servidorProxyQuebrado.addr.port}`,
          tokenProxy: "token-errado",
          ufsAlvoOverride: ["MG", "RJ"],
          agoraUtc: new Date("2026-12-26T12:00:00Z"),
          saude,
          relatorSentry: relator,
          dsnSentry: "https://fake@sentry.io/1",
          atrasoRetentativaMs: 0,
        },
      );

      assert.equal(diretosCadastro, 1);
      assert.equal(diretosUfs, 2);
      assert.equal(coleta.validas.length, 1);
      assert.deepEqual(coleta.ufsFalhas, []);
      assert.equal(saude.paraJson()["cemaden"].status, "ok");
      // Reportado ao Sentry uma única vez (deduplicado por tick) informando fallback direto
      assert.equal(relator.eventos.length, 1);
      assert.equal(relator.eventos[0].tags?.origem_falha, "proxy_cloudflare");
      assert.match(relator.eventos[0].mensagem, /HTTP 401/);
    } finally {
      await servidorProxyQuebrado.shutdown();
      await servidorDireto.shutdown();
    }
  },
);

test(
  "Pluviômetros CEMADEN (Proxy Cloudflare): HTTP 502 no /cadastro reaproveita cache anterior sem culpar proxy nem desligar proxy para os lotes",
  async () => {
    const chamadasProxy: string[] = [];
    let chamadasDiretas = 0;

    const servidorProxy = Deno.serve(
      { port: 0, hostname: "127.0.0.1", onListen: () => {} },
      (req) => {
        const u = new URL(req.url);
        chamadasProxy.push(u.pathname);
        if (u.pathname === "/v1/cemaden/cadastro") {
          return new Response(
            JSON.stringify({ erro: "Falha ao consultar cadastro CEMADEN: Signal timed out." }),
            { status: 502, headers: { "Content-Type": "application/json" } },
          );
        }
        if (u.pathname === "/v1/cemaden/lote") {
          const ufs = (u.searchParams.get("ufs") ?? "").split(",").filter(Boolean);
          const ok: Record<string, unknown[]> = {};
          for (const uf of ufs) {
            ok[uf] = uf === "MG"
              ? [{
                idestacao: 9410,
                uf: "MG",
                cidade: "SANTA LUZIA",
                nomeestacao: "Carreira",
                ultimovalor: 0.4,
                acc1hr: 0.8,
                acc24hr: 4.0,
                datahoraUltimovalor: "26/12/26 11:55",
              }]
              : [];
          }
          return new Response(JSON.stringify({ ok, erros: {} }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("not found", { status: 404 });
      },
    );

    const servidorDireto = Deno.serve(
      { port: 0, hostname: "127.0.0.1", onListen: () => {} },
      () => {
        chamadasDiretas++;
        return new Response("nao-deveria-chamar", { status: 500 });
      },
    );

    try {
      const picos: PicoCoordenada[] = [
        { id: "santa_luzia", latitude: -19.77, longitude: -43.85 },
      ];
      const cacheExpirado = {
        atualizado_em: "2026-12-20T10:00:00Z",
        hash_picos: calcularHashPicosCemaden(picos),
        ufs_alvo: ["MG", "RJ"],
        estacoes: [[9410, -19.77, -43.85, "MG", "Carreira"]] as Array<
          [number, number, number, string, string]
        >,
      };

      const saude = new RegistroSaudeFontes();
      const relator = new RelatorSentryFake();

      const coleta = await coletarPluviometrosCemadenAoVivo(picos, {
        urlCadastroJsonp: `http://127.0.0.1:${servidorDireto.addr.port}/311_24.json`,
        urlLeiturasUfBase: `http://127.0.0.1:${servidorDireto.addr.port}/getJson2.php`,
        urlProxyBase: `http://127.0.0.1:${servidorProxy.addr.port}`,
        tokenProxy: "tok",
        ufsAlvoOverride: ["MG", "RJ"],
        agoraUtc: new Date("2026-12-26T12:00:00Z"),
        saude,
        cacheCadastroAnterior: cacheExpirado,
        relatorSentry: relator,
        dsnSentry: "https://fake@sentry.io/1",
        atrasoRetentativaMs: 0,
      });

      assert.equal(chamadasDiretas, 0);
      assert.deepEqual(chamadasProxy, ["/v1/cemaden/cadastro", "/v1/cemaden/lote"]);
      assert.equal(coleta.validas.length, 1);
      assert.deepEqual(coleta.ufsFalhas, []);
      assert.equal(saude.paraJson()["cemaden"].status, "parcial");
      assert.match(
        saude.paraJson()["cemaden"].detalhe ?? "",
        /cache anterior reutilizado.*HTTP 502/,
      );
      // Zero alertas falsos de queda do proxy Cloudflare no Sentry!
      assert.equal(relator.eventos.length, 0);
    } finally {
      await servidorProxy.shutdown();
      await servidorDireto.shutdown();
    }
  },
);

test(
  "Pluviômetros CEMADEN (Zero Trust + Timeouts): envia cabeçalhos CF-Access ao proxy, bloqueia redirect 302 sem vazar segredos ao fallback direto e garante folga de timeout acima do Worker",
  async () => {
    assert.equal(TIMEOUT_CADASTRO_PROXY_CEMADEN_MS >= 25_000, true);
    assert.equal(TIMEOUT_LOTE_PROXY_CEMADEN_MS >= 26_000, true);

    let modo: "ok" | "redirect_access" = "ok";
    const headersRecebidosProxy: Array<{
      rota: string;
      auth: string | null;
      cfId: string | null;
      cfSecret: string | null;
    }> = [];
    const headersRecebidosDireto: Array<{
      auth: string | null;
      cfId: string | null;
      cfSecret: string | null;
    }> = [];

    const servidorProxy = Deno.serve(
      { port: 0, hostname: "127.0.0.1", onListen: () => {} },
      (req) => {
        const u = new URL(req.url);
        headersRecebidosProxy.push({
          rota: u.pathname,
          auth: req.headers.get("authorization"),
          cfId: req.headers.get("cf-access-client-id"),
          cfSecret: req.headers.get("cf-access-client-secret"),
        });
        if (modo === "redirect_access") {
          return new Response(null, {
            status: 302,
            headers: { Location: "https://aresta.cloudflareaccess.com/cdn-cgi/access/login" },
          });
        }
        if (u.pathname === "/v1/cemaden/cadastro") {
          return new Response(
            "estacoes(" +
              JSON.stringify([{
                estacao: [{
                  idestacao: 9410,
                  uf: "MG",
                  nomeestacao: "Carreira",
                  latitude: -19.77,
                  longitude: -43.85,
                  status: 0,
                }],
              }]) +
              ");",
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            ok: {
              MG: [{
                idestacao: 9410,
                uf: "MG",
                nomeestacao: "Carreira",
                ultimovalor: 0.2,
                acc1hr: 0.2,
                acc24hr: 0.2,
                datahoraUltimovalor: "26/12/26 11:55",
              }],
            },
            erros: {},
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    );

    const servidorDireto = Deno.serve(
      { port: 0, hostname: "127.0.0.1", onListen: () => {} },
      (req) => {
        headersRecebidosDireto.push({
          auth: req.headers.get("authorization"),
          cfId: req.headers.get("cf-access-client-id"),
          cfSecret: req.headers.get("cf-access-client-secret"),
        });
        const u = new URL(req.url);
        if (u.pathname === "/311_24.json") {
          return new Response(
            "estacoes(" +
              JSON.stringify([{
                estacao: [{
                  idestacao: 9410,
                  uf: "MG",
                  nomeestacao: "Carreira",
                  latitude: -19.77,
                  longitude: -43.85,
                  status: 0,
                }],
              }]) +
              ");",
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify([{
            idestacao: 9410,
            uf: "MG",
            nomeestacao: "Carreira",
            ultimovalor: 0.2,
            acc1hr: 0.2,
            acc24hr: 0.2,
            datahoraUltimovalor: "26/12/26 11:55",
          }]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    );

    try {
      const picos: PicoCoordenada[] = [
        { id: "santa_luzia", latitude: -19.77, longitude: -43.85 },
      ];

      // 1. Fluxo saudável: ambos cabeçalhos CF-Access e Bearer chegam no cadastro e no lote
      const resOk = await coletarPluviometrosCemadenAoVivo(picos, {
        urlCadastroJsonp: `http://127.0.0.1:${servidorDireto.addr.port}/311_24.json`,
        urlLeiturasUfBase: `http://127.0.0.1:${servidorDireto.addr.port}/getJson2.php`,
        urlProxyBase: `http://127.0.0.1:${servidorProxy.addr.port}`,
        tokenProxy: "segredo-bearer",
        cfAccessClientId: "cid.access",
        cfAccessClientSecret: "csec-123",
        ufsAlvoOverride: ["MG"],
        agoraUtc: new Date("2026-12-26T12:00:00Z"),
        atrasoRetentativaMs: 0,
      });
      assert.equal(resOk.validas.length, 1);
      assert.equal(headersRecebidosDireto.length, 0);
      assert.deepEqual(headersRecebidosProxy, [
        {
          rota: "/v1/cemaden/cadastro",
          auth: "Bearer segredo-bearer",
          cfId: "cid.access",
          cfSecret: "csec-123",
        },
        {
          rota: "/v1/cemaden/lote",
          auth: "Bearer segredo-bearer",
          cfId: "cid.access",
          cfSecret: "csec-123",
        },
      ]);

      // 2. Redirect 302 do Access (ex.: Service Token incorreto): não segue redirect, reporta Sentry e cai no direto sem cabeçalhos privados
      modo = "redirect_access";
      const relator = new RelatorSentryFake();
      const resFallback = await coletarPluviometrosCemadenAoVivo(picos, {
        urlCadastroJsonp: `http://127.0.0.1:${servidorDireto.addr.port}/311_24.json`,
        urlLeiturasUfBase: `http://127.0.0.1:${servidorDireto.addr.port}/getJson2.php`,
        urlProxyBase: `http://127.0.0.1:${servidorProxy.addr.port}`,
        tokenProxy: "segredo-bearer",
        cfAccessClientId: "cid.access",
        cfAccessClientSecret: "csec-123",
        ufsAlvoOverride: ["MG"],
        agoraUtc: new Date("2026-12-26T12:00:00Z"),
        relatorSentry: relator,
        dsnSentry: "https://fake@sentry.io/1",
        atrasoRetentativaMs: 0,
      });
      assert.equal(resFallback.validas.length, 1);
      assert.equal(relator.eventos.length, 1);
      assert.match(relator.eventos[0].mensagem, /HTTP 302/);
      assert.equal(headersRecebidosDireto.length, 2);
      assert.equal(
        headersRecebidosDireto.every((h) => h.auth === null && h.cfId === null && h.cfSecret === null),
        true,
      );
    } finally {
      await servidorProxy.shutdown();
      await servidorDireto.shutdown();
    }
  },
);
