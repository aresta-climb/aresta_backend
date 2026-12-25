// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import {
  type LinhaHistoricoChuvaPico,
  type ParametrosRegistrarHistoricoChuva,
  ROTA_CONSULTAR_HISTORICO_CHUVA_PICOS,
  ROTA_CONSULTAR_SNAPSHOTS_ALTIMETRIA_PICOS,
  ROTA_CONSULTAR_SNAPSHOTS_MALHA_VIARIA_PICOS,
  ROTA_REGISTRAR_HISTORICO_CHUVA_PICOS,
} from "../../../aresta_api/openapi/generated/ts/clima.ts";
import {
  ROTA_OBTER_COMUNIDADE_PICO,
  ROTA_OBTER_COMUNIDADE_PICO_YAML,
  ROTA_OBTER_LICENCA_DINAMICO,
} from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import {
  ROTA_LISTAR_INTERACOES_COMUNIDADE,
} from "../../../aresta_api/openapi/generated/ts/interacoes_comunidade.ts";
import {
  ROTA_CONSULTAR_PERFIS,
} from "../../../aresta_api/openapi/generated/ts/perfil.ts";
import {
  decodificarComunidadePico,
  decodificarIndiceDinamico,
  decodificarPrevisaoPicoDetalhada,
  NivelAlertaInmet_Enum,
  TipoArtefatoDinamico_Enum,
} from "../../../aresta_api/proto/generated/ts/dinamico.ts";
import { RelatorSentryCronsFake } from "../compartilhado/sentry_crons_fake.ts";
import { RelatorSentryFake } from "../compartilhado/relator_sentry_fake.ts";
import {
  ROTA_BUFFER_HISTORICO_CLIMA,
  ROTA_CACHE_CADASTRO_CEMADEN,
  ROTA_ESTADO_ORQUESTRADOR_CLIMA,
  ROTA_RPC_ACUMULAR_BUFFER_HISTORICO,
  ROTA_RPC_AUDITAR_SAUDE_INFRA_CLIMA,
  ROTA_RPC_REMOVER_BUFFER_HISTORICO,
  ROTA_RPC_SALVAR_CACHE_CEMADEN,
  ROTA_RPC_SALVAR_ESTADO_ORQUESTRADOR,
} from "./cliente_estado_orquestrador.ts";
import {
  ClienteBigQueryFake,
  gerarCredenciaisServiceAccountFake,
} from "./cliente_bigquery_fake.ts";
import { PARDIG_TOTAL_BYTES } from "./coletor_pardig_zarr.ts";
import { LIMIAR_ALERTA_COTA_BIGQUERY_BYTES } from "./coletor_previsao_weathernext.ts";
import {
  criarManipuladorAtualizarDadosDinamicos,
  deveReportarMotivoBeforeUnload,
} from "./index.ts";
import { calcularHashCatalogoViario } from "./malha_viaria_osm.ts";
import {
  ROTA_PICOS_COMUNIDADE_PENDENTES,
} from "./publicador_comunidade_dinamico.ts";
import { PublicadorR2Fake } from "./publicador_r2_fake.ts";

/** Cria um chunk Zstd válido (todo zero em blocos RLE, < 1 KB) de tamanho `PARDIG_TOTAL_BYTES`. */
function criarChunkZstdPardigZerado(): Uint8Array {
  const MAX_BLOCO = 128 * 1024;
  const totalBlocos = Math.ceil(PARDIG_TOTAL_BYTES / MAX_BLOCO);
  const partes: Uint8Array[] = [];
  const header = new Uint8Array(9);
  header.set([0x28, 0xb5, 0x2f, 0xfd, 0xa0], 0);
  new DataView(header.buffer).setUint32(5, PARDIG_TOTAL_BYTES, true);
  partes.push(header);
  for (let b = 0; b < totalBlocos; b++) {
    const ultimo = b === totalBlocos - 1 ? 1 : 0;
    const tam = Math.min(MAX_BLOCO, PARDIG_TOTAL_BYTES - b * MAX_BLOCO);
    const cab = (tam << 3) | (1 << 1) | ultimo;
    partes.push(
      new Uint8Array([cab & 0xff, (cab >> 8) & 0xff, (cab >> 16) & 0xff, 0x00]),
    );
  }
  const saida = new Uint8Array(partes.reduce((s, p) => s + p.length, 0));
  let cur = 0;
  for (const p of partes) {
    saida.set(p, cur);
    cur += p.length;
  }
  return saida;
}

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

function construirIndiceBinaryPb(
  picos: ReadonlyArray<{ id: string; latE7: number; lonE7: number }>,
): Uint8Array {
  const blocos: number[] = [];
  for (const p of picos) {
    const idBytes = new TextEncoder().encode(p.id);
    const coord = [
      (1 << 3) | 0,
      ...codificarVarint(codificarZigZag32(p.latE7)),
      (2 << 3) | 0,
      ...codificarVarint(codificarZigZag32(p.lonE7)),
    ];
    const resumo = [
      (1 << 3) | 2,
      ...codificarVarint(BigInt(idBytes.length)),
      ...idBytes,
      (10 << 3) | 2,
      ...codificarVarint(BigInt(coord.length)),
      ...coord,
    ];
    blocos.push((2 << 3) | 2, ...codificarVarint(BigInt(resumo.length)), ...resumo);
  }
  return new Uint8Array(blocos);
}

function construirIndiceBinaryPbPicoUnico(): Uint8Array {
  return construirIndiceBinaryPb([
    { id: "br_mg_serra_do_cipo", latE7: -193400000, lonE7: -436200000 },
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
  "index (atualizar-dados-dinamicos): valida método/credenciais (Fail-Fast R2 com Sentry+Crons) e reporta aborto fatal HTTP 502 com Authorization sanitizado",
  async () => {
    const sentryFake = new RelatorSentryFake();
    const cronsFake = new RelatorSentryCronsFake();
    const servidor = http.createServer((_req, res) => {
      res.writeHead(503, { "content-type": "text/plain" });
      res.end("CDN indisponivel");
    });
    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      const varsSemR2: Record<string, string> = {
        SUPABASE_URL: base,
        SUPABASE_SERVICE_ROLE_KEY: "segredo-service-role",
        CRON_SECRET: "segredo-cron",
        ARESTA_SERVING_INDICE_URL: `${base}/v4/indice.binarypb`,
        SENTRY_DSN: "https://pub@o1.ingest.sentry.io/777",
      };
      const handlerSemR2 = criarManipuladorAtualizarDadosDinamicos({
        obterVariavelAmbiente: (k) => varsSemR2[k],
        relatorSentry: sentryFake,
        relatorSentryCrons: cronsFake,
      });

      assert.equal(
        (await handlerSemR2(new Request(`${base}/sync`, { method: "GET" }))).status,
        405,
      );
      assert.equal(
        (await handlerSemR2(
          new Request(`${base}/sync`, {
            method: "POST",
            headers: { Authorization: "Bearer invalido" },
          }),
        )).status,
        401,
      );

      // Credenciais R2 ausentes após autenticação -> HTTP 500 + evento Sentry + check-in error
      const r500R2 = await handlerSemR2(
        new Request(`${base}/sync`, {
          method: "POST",
          headers: { Authorization: "Bearer segredo-cron" },
        }),
      );
      assert.equal(r500R2.status, 500);
      assert.equal(sentryFake.eventos.length, 1);
      assert.equal(cronsFake.checkIns.at(-1)?.status, "error");

      // Com credenciais R2 presentes, falha fatal no índice -> HTTP 502 + Sentry + check-in error
      sentryFake.limpar();
      cronsFake.limpar();
      const varsComR2: Record<string, string> = {
        ...varsSemR2,
        R2_DINAMICO_ACCOUNT_ID: "conta-teste",
        R2_DINAMICO_ACCESS_KEY_ID: "chave-teste",
        R2_DINAMICO_SECRET_ACCESS_KEY: "segredo-teste",
      };
      const handlerComR2 = criarManipuladorAtualizarDadosDinamicos({
        obterVariavelAmbiente: (k) => varsComR2[k],
        relatorSentry: sentryFake,
        relatorSentryCrons: cronsFake,
        urlBaseR2: base,
      });

      const r502 = await handlerComR2(
        new Request(`${base}/sync`, {
          method: "POST",
          headers: { Authorization: "Bearer segredo-cron" },
        }),
      );
      assert.equal(r502.status, 502);
      assert.equal(sentryFake.eventos.length, 1);
      assert.equal(sentryFake.eventos[0].nivel, "error");
      assert.equal(
        sentryFake.eventos[0].cabecalhosSanitizados?.["authorization"],
        "[REDACTED]",
      );
      assert.deepEqual(
        cronsFake.checkIns.map((c) => c.status),
        ["in_progress", "error"],
      );
    } finally {
      servidor.close();
    }
  },
);

test(
  "index (atualizar-dados-dinamicos): orquestra PEA-0017 ponta a ponta (observado CEMADEN, previsões, INMET, R2 Protobuf SHA-256, buffer/flush Data Lake e guarda de orçamento)",
  async () => {
    const sentryFake = new RelatorSentryFake();
    const cronsFake = new RelatorSentryCronsFake();
    const r2Fake = new PublicadorR2Fake();
    const indiceBytes = construirIndiceBinaryPbPicoUnico();
    const pngVazio = await gerarPngTransparente256();
    const hashViario = calcularHashCatalogoViario([
      { id: "br_mg_serra_do_cipo", latitude: -19.34, longitude: -43.62 },
    ]);

    const historico: LinhaHistoricoChuvaPico[] = [];
    const chamadasRegistrar: ParametrosRegistrarHistoricoChuva[] = [];
    let chamadasTabelaLegada = 0;
    let leiturasAltimetria = 0;
    let leiturasMalhaViaria = 0;
    let estadoOrquestrador: Record<string, unknown> | null = null;
    let cacheCemaden: Record<string, unknown> | null = null;
    let downloadsCadastroCemaden = 0;
    let auditoriaInfraResposta: Record<string, unknown> = {
      tamanho_banco_bytes: 50 * 1024 * 1024,
      maior_id_http_response: 10,
      falhas_http: [],
      maior_runid_cron: 20,
      falhas_cron: [],
    };
    const cursoresAuditoriaRecebidos: Array<{
      p_ultimo_id_auditado: number;
      p_ultimo_runid_cron: number | null;
    }> = [];
    const bufferDiario = new Map<string, Record<string, unknown>>();
    let leituraCemaden = "16/12/26 02:55";
    let alertaInmetAtivo = true;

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
        leiturasAltimetria++;
        json([{ altimetria_por_pico: { br_mg_serra_do_cipo: { altitude_pico_m: 1120, grade_dem_m: [1100, 1120] } } }]);
        return;
      }
      if (u.pathname === ROTA_CONSULTAR_SNAPSHOTS_MALHA_VIARIA_PICOS) {
        leiturasMalhaViaria++;
        json([{ versao_hash: hashViario }]);
        return;
      }
      if (u.pathname.includes("estado_clima_picos")) {
        chamadasTabelaLegada++;
        res.writeHead(410).end("Tabela legada removida (PEA-0017 Fase 2)");
        return;
      }
      if (u.pathname === ROTA_ESTADO_ORQUESTRADOR_CLIMA) {
        json(estadoOrquestrador ? [estadoOrquestrador] : []);
        return;
      }
      if (u.pathname === ROTA_PICOS_COMUNIDADE_PENDENTES) {
        json([]);
        return;
      }
      if (u.pathname === ROTA_CACHE_CADASTRO_CEMADEN) {
        json(cacheCemaden ? [cacheCemaden] : []);
        return;
      }
      if (u.pathname === ROTA_RPC_SALVAR_CACHE_CEMADEN) {
        const p = JSON.parse(await lerCorpo(req));
        cacheCemaden = {
          chave: "principal",
          atualizado_em: p.p_atualizado_em,
          hash_picos: p.p_hash_picos,
          ufs_alvo: p.p_ufs_alvo,
          estacoes: p.p_estacoes,
        };
        res.writeHead(204).end();
        return;
      }
      if (u.pathname === ROTA_RPC_AUDITAR_SAUDE_INFRA_CLIMA) {
        const p = JSON.parse(await lerCorpo(req)) as {
          p_ultimo_id_auditado: number;
          p_ultimo_runid_cron: number | null;
        };
        cursoresAuditoriaRecebidos.push(p);
        json(auditoriaInfraResposta);
        return;
      }
      if (u.pathname === ROTA_RPC_SALVAR_ESTADO_ORQUESTRADOR) {
        const p = JSON.parse(await lerCorpo(req));
        estadoOrquestrador = {
          chave: "principal",
          ultima_atualizacao_por_fonte: p.p_ultima_atualizacao_por_fonte,
          ultimo_quadro_pardig_utc: p.p_ultimo_quadro_pardig_utc,
          ultima_data_arquivada_utc: p.p_ultima_data_arquivada_utc,
          backoff_por_fonte: p.p_backoff_por_fonte,
          saude_fontes: p.p_saude_fontes,
          cache_met_norway_por_pico: p.p_cache_met_norway_por_pico,
          cache_estado_tempo_real: p.p_cache_estado_tempo_real,
          estado_picos: p.p_estado_picos,
        };
        res.writeHead(204).end();
        return;
      }
      if (u.pathname === ROTA_RPC_ACUMULAR_BUFFER_HISTORICO) {
        const p = JSON.parse(await lerCorpo(req));
        const atual = (bufferDiario.get(p.p_data_utc) as Record<string, unknown[]> | undefined) ?? {
          data_utc: p.p_data_utc,
          picos_coordenadas: [],
          rodadas: [],
          ticks_tempo_real: [],
          quadros_pardig: [],
          alertas_inmet: [],
        };
        bufferDiario.set(p.p_data_utc, {
          data_utc: p.p_data_utc,
          picos_coordenadas: p.p_picos_coordenadas,
          rodadas: [...(atual.rodadas ?? []), ...p.p_rodadas],
          ticks_tempo_real: [...(atual.ticks_tempo_real ?? []), ...p.p_ticks_tempo_real],
          quadros_pardig: [...(atual.quadros_pardig ?? []), ...p.p_quadros_pardig],
          alertas_inmet: [...(atual.alertas_inmet ?? []), ...p.p_alertas_inmet],
        });
        res.writeHead(204).end();
        return;
      }
      if (u.pathname === ROTA_BUFFER_HISTORICO_CLIMA) {
        if (u.searchParams.get("select") === "data_utc") {
          json([...bufferDiario.keys()].sort().map((d) => ({ data_utc: d })));
          return;
        }
        const eq = (u.searchParams.get("data_utc") ?? "").replace("eq.", "");
        const item = bufferDiario.get(eq);
        json(item ? [item] : []);
        return;
      }
      if (u.pathname === ROTA_RPC_REMOVER_BUFFER_HISTORICO) {
        const p = JSON.parse(await lerCorpo(req));
        for (const d of p.p_datas_utc as string[]) bufferDiario.delete(d);
        res.writeHead(204).end();
        return;
      }
      if (u.pathname === ROTA_CONSULTAR_HISTORICO_CHUVA_PICOS) {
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
      if (u.pathname === "/cemaden/cadastro.json") {
        downloadsCadastroCemaden++;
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
            ultimovalor: 0.4,
            acc1hr: 1.2,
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
      if (u.pathname === "/open-meteo/v1/forecast") {
        json({
          hourly: {
            time: ["2026-12-16T03:00", "2026-12-16T04:00"],
            temperature_2m: [21.0, 20.5],
            precipitation: [1.5, 0.5],
            weather_code: [61, 61],
          },
        });
        return;
      }
      if (u.pathname === "/met-norway/complete") {
        json({
          properties: {
            meta: { updated_at: "2026-12-16T02:00:00Z" },
            timeseries: [
              {
                time: "2026-12-16T03:00:00Z",
                data: {
                  instant: { details: { air_temperature: 22.0, wind_speed: 3.0 } },
                  next_1_hours: { details: { precipitation_amount: 0.2 } },
                },
              },
            ],
          },
        });
        return;
      }
      if (u.pathname === "/inmet/avisos") {
        json({
          hoje: alertaInmetAtivo
            ? [
              {
                id: 1,
                id_aviso: 500,
                id_sequencia: 1,
                encerrado: false,
                inicio: "2026-12-16 00:00",
                fim: "2026-12-16 23:59",
                descricao: "Chuvas Intensas",
                severidade: "Perigo",
                riscos: ["Chuva entre 30 e 60 mm/h"],
                instrucoes: ["Evite áreas de risco."],
                poligono: JSON.stringify({
                  type: "Polygon",
                  coordinates: [[[-44, -20], [-43, -20], [-43, -19], [-44, -19], [-44, -20]]],
                }),
              },
            ]
            : [],
        });
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      let relogioAtual = new Date("2026-12-16T03:05:00.000Z"); // 00:05 BRT (slot 0)
      let limiteOrcamento = 90_000;
      let limiteCpu = 1_400;
      let cpuSimuladaMs = 0;
      const vars: Record<string, string> = {
        SUPABASE_URL: base,
        SUPABASE_SERVICE_ROLE_KEY: "segredo-sr",
        ARESTA_SERVING_INDICE_URL: `${base}/v4/indice.binarypb`,
        NASA_FIRMS_MAP_KEY: "",
        SENTRY_DSN: "https://pub@o1.ingest.sentry.io/777",
      };
      const criarHandler = () =>
        criarManipuladorAtualizarDadosDinamicos({
          obterVariavelAmbiente: (k) => vars[k],
          relatorSentry: sentryFake,
          relatorSentryCrons: cronsFake,
          publicadorR2: r2Fake,
          relogio: () => relogioAtual,
          limiteWallClockMs: limiteOrcamento,
          limiteCpuMs: limiteCpu,
          lerCpuMs: () => cpuSimuladaMs,
          urlRainViewerMapas: `${base}/public/weather-maps.json`,
          urlBaseInpe: `${base}/inpe`,
          urlCemadenCadastroJsonp: `${base}/cemaden/cadastro.json`,
          urlCemadenLeiturasUfBase: `${base}/cemaden/leituras.php`,
          urlBaseOpenMeteo: `${base}/open-meteo/v1/forecast`,
          urlBaseMetNorway: `${base}/met-norway/complete`,
          urlAlertasInmet: `${base}/inmet/avisos`,
          urlBasePardig: `${base}/pardig`,
        });

      const sincronizar = () =>
        criarHandler()(
          new Request(`${base}/sync`, {
            method: "POST",
            headers: { Authorization: "Bearer segredo-sr" },
          }),
        );

      // Ciclo 1 (03:05Z): fecha histórico CEMADEN de 15/12, coleta previsões + INMET e publica R2 Protobuf
      const resp1 = await sincronizar();
      assert.equal(resp1.status, 200);
      const json1 = await resp1.json();
      assert.equal(json1.dias_historico_registrados, 1);
      // Histórico observado continua 100% CEMADEN (12.4 mm), nunca Open-Meteo
      assert.equal(chamadasRegistrar[0].p_registros[0].mm, 12.4);

      const objIndice = r2Fake.obterObjeto("aresta-dinamico", "v1/indice.binarypb");
      assert.ok(objIndice);
      const objIndiceYaml = r2Fake.obterObjeto("aresta-dinamico", "v1/indice.yaml");
      assert.ok(objIndiceYaml);
      assert.equal(objIndiceYaml.contentType, "text/yaml; charset=utf-8");
      assert.equal(objIndiceYaml.cacheControl, "public, max-age=300");
      const textoIndiceYaml = new TextDecoder().decode(objIndiceYaml.corpo);
      assert.ok(textoIndiceYaml.includes("pico_id: br_mg_serra_do_cipo"));
      assert.ok(textoIndiceYaml.includes("alerta_inmet_maximo: PERIGO"));
      assert.ok(textoIndiceYaml.includes("tipo: PREVISAO"));
      assert.ok(
        textoIndiceYaml.includes(
          "caminho_relativo: v1/picos/br_mg_serra_do_cipo/previsao.binarypb",
        ),
      );
      const indiceDec = decodificarIndiceDinamico(objIndice.corpo);
      assert.equal(indiceDec.resumos_picos.length, 1);
      assert.equal(
        indiceDec.resumos_picos[0].alerta_inmet_maximo,
        NivelAlertaInmet_Enum.PERIGO,
      );
      assert.equal(indiceDec.resumos_picos[0].arquivos.length, 1);
      assert.equal(
        indiceDec.resumos_picos[0].arquivos[0].tipo,
        TipoArtefatoDinamico_Enum.PREVISAO,
      );
      assert.equal(
        indiceDec.resumos_picos[0].arquivos[0].caminho_relativo,
        "v1/picos/br_mg_serra_do_cipo/previsao.binarypb",
      );
      assert.equal(indiceDec.resumos_picos[0].arquivos[0].checksum_sha256.length, 64);

      const objPrev = r2Fake.obterObjeto(
        "aresta-dinamico",
        "v1/picos/br_mg_serra_do_cipo/previsao.binarypb",
      );
      assert.ok(objPrev);
      const objPrevYaml = r2Fake.obterObjeto(
        "aresta-dinamico",
        "v1/picos/br_mg_serra_do_cipo/previsao.yaml",
      );
      assert.ok(objPrevYaml);
      assert.equal(objPrevYaml.contentType, "text/yaml; charset=utf-8");
      assert.equal(objPrevYaml.cacheControl, "public, max-age=300");
      const textoPrevYaml = new TextDecoder().decode(objPrevYaml.corpo);
      assert.ok(textoPrevYaml.includes("pico_id: br_mg_serra_do_cipo"));
      assert.ok(textoPrevYaml.includes("alertas_inmet:"));
      const prevDec = decodificarPrevisaoPicoDetalhada(objPrev.corpo);
      assert.equal(prevDec.series.length, 2); // cold-start limitado a 2 fontes de previsão
      assert.equal(prevDec.alertas_inmet.length, 1);
      assert.deepEqual(
        cronsFake.checkIns.map((c) => c.status),
        ["in_progress", "ok"],
      );

      // Ciclo 2 (03:15Z): todas as previsões já frescas -> ZERO reescrita redundante de previsao.binarypb/.yaml!
      const pubPrevisaoAntes = r2Fake.publicacoes.filter((p) =>
        p.chave.endsWith("previsao.binarypb") || p.chave.endsWith("previsao.yaml")
      ).length;
      const estadoAntes = estadoOrquestrador as unknown as {
        ultima_atualizacao_por_fonte: Record<string, string>;
      };
      for (const f of [
        "open_meteo_ecmwf_ifs",
        "open_meteo_ecmwf_aifs",
        "open_meteo_gfs",
        "open_meteo_icon",
        "open_meteo_ukmo",
        "open_meteo_gem",
        "met_norway",
      ]) {
        estadoAntes.ultima_atualizacao_por_fonte[f] = "2026-12-16T03:05:00.000Z";
      }
      relogioAtual = new Date("2026-12-16T03:15:00.000Z");
      leituraCemaden = "16/12/26 03:10";
      const resp2 = await sincronizar();
      assert.equal(resp2.status, 200);
      const json2 = await resp2.json();
      const pubPrevisaoDepois = r2Fake.publicacoes.filter((p) =>
        p.chave.endsWith("previsao.binarypb") || p.chave.endsWith("previsao.yaml")
      ).length;
      assert.equal(pubPrevisaoDepois, pubPrevisaoAntes);
      // Cache de 24 h do CEMADEN evitou segundo download de 311_24.json, tabela legada nunca é chamada e saúde usa apenas chaves canônicas
      assert.equal(downloadsCadastroCemaden, 1);
      assert.equal(chamadasTabelaLegada, 0);
      // Cadência de 24 h evitou reconsultar snapshots estáticos de altimetria e malha viária no tick de 10 min seguinte
      assert.equal(leiturasAltimetria, 1);
      assert.equal(leiturasMalhaViaria, 1);
      assert.equal(json2.saude_fontes.leitura_altimetria_supabase.status, "ok");
      assert.equal(json2.saude_fontes.leitura_malha_viaria_supabase.status, "ok");
      assert.equal(json2.saude_fontes.overpass_osm.status, "ok");
      assert.equal(json2.saude_fontes.cemaden_pluviometros, undefined);
      assert.equal(json2.saude_fontes.radar_rainviewer, undefined);
      assert.equal(json2.saude_fontes.cemaden.status, "ok");
      assert.equal(json2.saude_fontes.rainviewer.status, "parcial"); // catálogo de teste tem 1 quadro (sem quadro anterior)

      // Ciclo 3 (dia seguinte 12:05Z, > 24 h depois): dispara flush diário de 2026-12-16 E reconsulta periódica de 24 h de altimetria/malha
      alertaInmetAtivo = false;
      relogioAtual = new Date("2026-12-17T12:05:00.000Z");
      leituraCemaden = "17/12/26 11:55";
      const resp3 = await sincronizar();
      assert.equal(resp3.status, 200);
      assert.equal(leiturasAltimetria, 2);
      assert.equal(leiturasMalhaViaria, 2);
      assert.ok(
        r2Fake.obterObjeto(
          "aresta-clima-historico",
          "v1/previsoes/ano=2026/mes=12/dia=16/previsoes_2026-12-16.json.gz",
        ),
      );
      assert.ok(
        r2Fake.obterObjeto(
          "aresta-clima-historico",
          "v1/observacoes/ano=2026/mes=12/dia=16/observacoes_2026-12-16.json.gz",
        ),
      );
      assert.equal(bufferDiario.has("2026-12-16"), false);

      // Ciclo 4: slot 5 com Met Norway + falha no upload de previsao.binarypb preserva checksum anterior e retenta
      const checksumAntesFalha = (
        estadoOrquestrador as unknown as {
          estado_picos: Record<string, { checksum_sha256_previsao_publicado: string }>;
        }
      ).estado_picos.br_mg_serra_do_cipo.checksum_sha256_previsao_publicado;
      r2Fake.falharNaChave(
        "v1/picos/br_mg_serra_do_cipo/previsao.binarypb",
        "R2 503 temporario",
      );
      relogioAtual = new Date("2026-12-17T18:55:00.000Z"); // slot 5 -> met_norway
      leituraCemaden = "17/12/26 18:50";
      const resp4FalhaPrev = await sincronizar();
      assert.equal(resp4FalhaPrev.status, 200);
      const json4Falha = await resp4FalhaPrev.json();
      const checksumAposFalha = (
        estadoOrquestrador as unknown as {
          estado_picos: Record<string, { checksum_sha256_previsao_publicado: string }>;
        }
      ).estado_picos.br_mg_serra_do_cipo.checksum_sha256_previsao_publicado;
      assert.equal(checksumAposFalha, checksumAntesFalha);
      assert.equal(
        json4Falha.saude_fontes.publicacao_r2_dinamico.status,
        "parcial",
      );

      // Próximo tick com R2 recuperado conclui retry e atualiza checksum
      r2Fake.limparFalhas();
      relogioAtual = new Date("2026-12-17T19:05:00.000Z");
      leituraCemaden = "17/12/26 19:00";
      const resp4Retry = await sincronizar();
      assert.equal(resp4Retry.status, 200);
      const checksumAposRetry = (
        estadoOrquestrador as unknown as {
          estado_picos: Record<string, { checksum_sha256_previsao_publicado: string }>;
        }
      ).estado_picos.br_mg_serra_do_cipo.checksum_sha256_previsao_publicado;
      assert.notEqual(checksumAposRetry, checksumAntesFalha);

      // Ciclo 5: guarda de orçamento estourada por CPU + auditoria de infra (HTTP 546, HTTP 401, falha pg_cron e banco > 400 MB) alertam Sentry
      const eventosAntesGuarda = sentryFake.eventos.length;
      limiteOrcamento = 90_000;
      limiteCpu = 0;
      auditoriaInfraResposta = {
        tamanho_banco_bytes: 430 * 1024 * 1024,
        maior_id_http_response: 56,
        falhas_http: [
          {
            id: 55,
            status_code: 546,
            timed_out: false,
            error_msg: "",
            content: '{"code":"WORKER_LIMIT","message":"CPUTime"}',
            created: "2026-12-17T19:33:00.000Z",
          },
          {
            id: 56,
            status_code: 401,
            timed_out: false,
            error_msg: "",
            content: '{"erro":"Não autorizado."}',
            created: "2026-12-17T19:43:00.000Z",
          },
        ],
        maior_runid_cron: 77,
        falhas_cron: [
          {
            runid: 77,
            jobid: 7,
            jobname: "processar-exclusoes-agendadas-diario",
            status: "failed",
            return_message: "ERROR: Segredo obrigatório supabase_url ausente no Supabase Vault.",
            start_time: "2026-12-17T04:15:00.000Z",
          },
        ],
      };
      relogioAtual = new Date("2026-12-17T19:45:00.000Z");
      leituraCemaden = "17/12/26 19:40";
      const resp5 = await sincronizar();
      assert.equal(resp5.status, 200);
      assert.ok(sentryFake.eventos.length > eventosAntesGuarda);
      assert.ok(
        sentryFake.eventos.some((e) => e.mensagem.includes("Guarda de orçamento") && e.extras.motivo === "cpu"),
      );
      assert.ok(
        sentryFake.eventos.some((e) => e.tags.origem === "pg_net_auditoria" && e.tags.status_code === "546"),
      );
      assert.ok(
        sentryFake.eventos.some((e) => e.tags.origem === "pg_net_auditoria" && e.tags.status_code === "401"),
      );
      assert.ok(
        sentryFake.eventos.some((e) =>
          e.tags.origem === "pg_cron_auditoria" &&
          e.tags.jobname === "processar-exclusoes-agendadas-diario" &&
          e.fingerprint?.[0] === "supabase-infra-pg-cron-falha" &&
          e.mensagem.includes("supabase_url ausente")
        ),
      );
      assert.ok(
        sentryFake.eventos.some((e) => e.fingerprint?.[0] === "supabase-infra-banco-capacidade"),
      );
      // Simula upgrade de banco já operacional (ultimo_http_response_auditado_id > 0 sem ultimo_cron_run_auditado_id): envia null para bootstrap
      const cacheUpgrade = (
        estadoOrquestrador as unknown as {
          cache_estado_tempo_real: Record<string, unknown>;
        }
      ).cache_estado_tempo_real;
      assert.equal(cacheUpgrade.ultimo_cron_run_auditado_id, 77);
      delete cacheUpgrade.ultimo_cron_run_auditado_id;
      auditoriaInfraResposta = {
        tamanho_banco_bytes: 50 * 1024 * 1024,
        maior_id_http_response: 56,
        falhas_http: [],
        maior_runid_cron: 88,
        falhas_cron: [],
      };
      relogioAtual = new Date("2026-12-17T19:55:00.000Z");
      leituraCemaden = "17/12/26 19:50";
      const resp6Bootstrap = await sincronizar();
      assert.equal(resp6Bootstrap.status, 200);
      assert.equal(cursoresAuditoriaRecebidos.at(-1)?.p_ultimo_runid_cron, null);
      assert.equal(
        (
          estadoOrquestrador as unknown as {
            cache_estado_tempo_real: Record<string, unknown>;
          }
        ).cache_estado_tempo_real.ultimo_cron_run_auditado_id,
        88,
      );
    } finally {
      servidor.close();
    }
  },
);

test(
  "index (atualizar-dados-dinamicos): falha ao ler estado_orquestrador aborta Fail-Fast (502), preserva cache em backoff/falha, trata acc24hr nulo e roteia PARDIG atrasado para data UTC anterior",
  async () => {
    const sentryFake = new RelatorSentryFake();
    const cronsFake = new RelatorSentryCronsFake();
    const r2Fake = new PublicadorR2Fake();
    const indiceBytes = construirIndiceBinaryPbPicoUnico();
    const chunkPardig = criarChunkZstdPardigZerado();
    const hashViario = calcularHashCatalogoViario([
      { id: "br_mg_serra_do_cipo", latitude: -19.34, longitude: -43.62 },
    ]);

    let falharEstadoOrq = true;
    let falharFontesExternas = false;
    let falharDataLake = false;
    let acc24hrCemaden: number | null = null;
    let salvarEstadoChamadas = 0;
    let estadoOrq: Record<string, unknown> = {
      chave: "principal",
      ultima_atualizacao_por_fonte: {
        open_meteo_ecmwf_ifs: "2026-12-16T03:05:00.000Z",
        open_meteo_ecmwf_aifs: "2026-12-16T03:05:00.000Z",
        open_meteo_gfs: "2026-12-16T03:05:00.000Z",
        open_meteo_icon: "2026-12-16T03:05:00.000Z",
        open_meteo_ukmo: "2026-12-16T03:05:00.000Z",
        open_meteo_gem: "2026-12-16T03:05:00.000Z",
        met_norway: "2026-12-16T03:05:00.000Z",
      },
      ultimo_quadro_pardig_utc: "2026-12-15T23:30:00.000Z",
      ultima_data_arquivada_utc: null,
      backoff_por_fonte: {},
      saude_fontes: {},
      cache_met_norway_por_pico: {},
      cache_estado_tempo_real: {
        bolhas_chuva: [
          {
            id: "cache_1",
            lat: -19.34,
            lon: -43.62,
            intensidade_mm_h: 2.0,
            deslocamento_rumo_graus: 90,
            deslocamento_kmh: 15,
            fonte_deslocamento: "radar",
            contorno_externo: [[-44, -20], [-43, -20], [-43.5, -19]],
          },
        ],
        chuva_24h_por_pico: {
          br_mg_serra_do_cipo: {
            status: "medido",
            mm: 9.5,
            estacao_nome: "Cipo",
            distancia_km: 3.3,
            leitura_em: "2026-12-16T02:00:00.000Z",
          },
        },
        picos_sob_radar: ["br_mg_serra_do_cipo"],
      },
      estado_picos: {},
    };
    const bufferPorData = new Map<string, Record<string, unknown>>();

    const lerCorpo = (req: http.IncomingMessage) =>
      new Promise<string>((resolve) => {
        const pedacos: Uint8Array[] = [];
        req.on("data", (c) => pedacos.push(c));
        req.on("end", () => resolve(Buffer.concat(pedacos).toString("utf-8")));
      });

    const servidor = http.createServer(async (req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      const json = (corpo: unknown, status = 200) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(corpo));
      };
      if (u.pathname === "/v4/indice.binarypb") {
        res.writeHead(200).end(indiceBytes);
        return;
      }
      if (u.pathname === ROTA_ESTADO_ORQUESTRADOR_CLIMA) {
        if (falharEstadoOrq) {
          res.writeHead(503).end("PostgREST indisponivel");
          return;
        }
        json([estadoOrq]);
        return;
      }
      if (u.pathname === ROTA_CACHE_CADASTRO_CEMADEN) {
        json([]);
        return;
      }
      if (u.pathname === ROTA_PICOS_COMUNIDADE_PENDENTES) {
        json([]);
        return;
      }
      if (u.pathname === ROTA_RPC_SALVAR_CACHE_CEMADEN) {
        res.writeHead(204).end();
        return;
      }
      if (u.pathname === ROTA_RPC_AUDITAR_SAUDE_INFRA_CLIMA) {
        json({
          tamanho_banco_bytes: 40 * 1024 * 1024,
          maior_id_http_response: 0,
          falhas_http: [],
        });
        return;
      }
      if (u.pathname === ROTA_RPC_SALVAR_ESTADO_ORQUESTRADOR) {
        salvarEstadoChamadas++;
        const p = JSON.parse(await lerCorpo(req));
        estadoOrq = {
          chave: "principal",
          ultima_atualizacao_por_fonte: p.p_ultima_atualizacao_por_fonte,
          ultimo_quadro_pardig_utc: p.p_ultimo_quadro_pardig_utc,
          ultima_data_arquivada_utc: p.p_ultima_data_arquivada_utc,
          backoff_por_fonte: p.p_backoff_por_fonte,
          saude_fontes: p.p_saude_fontes,
          cache_met_norway_por_pico: p.p_cache_met_norway_por_pico,
          cache_estado_tempo_real: p.p_cache_estado_tempo_real,
          estado_picos: p.p_estado_picos,
        };
        res.writeHead(204).end();
        return;
      }
      if (u.pathname === ROTA_CONSULTAR_SNAPSHOTS_ALTIMETRIA_PICOS) {
        json([{ altimetria_por_pico: { br_mg_serra_do_cipo: { altitude_pico_m: 1120, grade_dem_m: [1120] } } }]);
        return;
      }
      if (u.pathname === ROTA_CONSULTAR_SNAPSHOTS_MALHA_VIARIA_PICOS) {
        json([{ versao_hash: hashViario }]);
        return;
      }
      if (u.pathname === ROTA_CONSULTAR_HISTORICO_CHUVA_PICOS) {
        json([]);
        return;
      }
      if (u.pathname === ROTA_REGISTRAR_HISTORICO_CHUVA_PICOS) {
        res.writeHead(204).end();
        return;
      }
      if (u.pathname === ROTA_RPC_ACUMULAR_BUFFER_HISTORICO) {
        if (falharDataLake) {
          res.writeHead(500).end("erro buffer");
          return;
        }
        const p = JSON.parse(await lerCorpo(req));
        bufferPorData.set(p.p_data_utc, p);
        res.writeHead(204).end();
        return;
      }
      if (u.pathname === ROTA_BUFFER_HISTORICO_CLIMA) {
        json([]);
        return;
      }
      if (u.pathname === "/cemaden/cadastro.json") {
        if (falharFontesExternas) {
          res.writeHead(503).end();
          return;
        }
        res.writeHead(200).end(
          `estacoes([{"estacao":[{"idestacao":3064,"uf":"MG","cidade":"S","nomeestacao":"Cipo","latitude":-19.37,"longitude":-43.62,"status":0}]}]);`,
        );
        return;
      }
      if (u.pathname === "/cemaden/leituras.php") {
        if (falharFontesExternas) {
          res.writeHead(503).end();
          return;
        }
        json([
          {
            idestacao: 3064,
            uf: "MG",
            cidade: "S",
            nomeestacao: "Cipo",
            ultimovalor: 0.6,
            acc1hr: 1.8,
            acc24hr: acc24hrCemaden,
            datahoraUltimovalor: "16/12/26 03:55",
          },
        ]);
        return;
      }
      if (u.pathname === "/public/weather-maps.json") {
        res.writeHead(500).end();
        return;
      }
      if (u.pathname.startsWith("/inpe/focos_diario_br_")) {
        if (falharFontesExternas) {
          res.writeHead(503).end();
          return;
        }
        res.writeHead(200).end("lat,lon,frp,satelite,confidence\n");
        return;
      }
      if (u.pathname.startsWith("/firms/")) {
        // NASA FIRMS falha -> contingência INPE -> nasa_firms_inpe deve ficar "parcial"
        res.writeHead(500).end();
        return;
      }
      if (u.pathname === "/pardig/20261215T234500/success") {
        res.writeHead(falharFontesExternas ? 500 : 200).end();
        return;
      }
      if (u.pathname === "/pardig/20261215T234500/predictions.zarr/precipitation/c/0/0") {
        res.writeHead(200).end(chunkPardig);
        return;
      }
      if (u.pathname === "/inmet/avisos" || u.pathname === "/open-meteo/v1/forecast" || u.pathname === "/met-norway/complete") {
        res.writeHead(503).end();
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      let relogioAtual = new Date("2026-12-16T04:05:00.000Z");
      const vars: Record<string, string> = {
        SUPABASE_URL: base,
        SUPABASE_SERVICE_ROLE_KEY: "sr",
        ARESTA_SERVING_INDICE_URL: `${base}/v4/indice.binarypb`,
        NASA_FIRMS_MAP_KEY: "chave-firms-falha",
        SENTRY_DSN: "https://pub@o1.ingest.sentry.io/777",
      };
      const executar = () =>
        criarManipuladorAtualizarDadosDinamicos({
          obterVariavelAmbiente: (k) => vars[k],
          relatorSentry: sentryFake,
          relatorSentryCrons: cronsFake,
          publicadorR2: r2Fake,
          relogio: () => relogioAtual,
          urlRainViewerMapas: `${base}/public/weather-maps.json`,
          urlBaseNasaFirms: `${base}/firms`,
          urlBaseInpe: `${base}/inpe`,
          urlCemadenCadastroJsonp: `${base}/cemaden/cadastro.json`,
          urlCemadenLeiturasUfBase: `${base}/cemaden/leituras.php`,
          urlBaseOpenMeteo: `${base}/open-meteo/v1/forecast`,
          urlBaseMetNorway: `${base}/met-norway/complete`,
          urlAlertasInmet: `${base}/inmet/avisos`,
          urlBasePardig: `${base}/pardig`,
        })(
          new Request(`${base}/sync`, {
            method: "POST",
            headers: { Authorization: "Bearer sr" },
          }),
        );

      // 1. Falha ao ler estado_orquestrador -> Fail-Fast 502, sem gravar no R2 nem sobrescrever estado no banco!
      const rFalhaEstado = await executar();
      assert.equal(rFalhaEstado.status, 502);
      assert.equal(r2Fake.publicacoes.length, 0);
      assert.equal(salvarEstadoChamadas, 0);

      // 2. Estado legível: CEMADEN com acc24hr=null mas ultimovalor=0.6 -> Data Lake status="medido";
      // RainViewer falha -> preserva cache_estado_tempo_real.bolhas_chuva + backoff;
      // NASA FIRMS falha com fallback INPE -> nasa_firms_inpe = "parcial";
      // PARDIG 2026-12-15T23:45Z atrasado vai para o buffer de 2026-12-15!
      falharEstadoOrq = false;
      const r2Ok = await executar();
      assert.equal(r2Ok.status, 200);
      const jsonR2Ok = await r2Ok.json();
      assert.equal(jsonR2Ok.bolhas_ativas, 1); // cache preservado!
      assert.equal(jsonR2Ok.saude_fontes.rainviewer.status, "falha");
      assert.equal(jsonR2Ok.saude_fontes.nasa_firms_inpe.status, "parcial");

      const tickHoje = (
        bufferPorData.get("2026-12-16") as {
          p_ticks_tempo_real: Array<{
            cemaden_por_pico: Record<string, { status: string; mm_10m: number; acc_24h: number | null; leitura_em: string | null }>;
          }>;
        }
      ).p_ticks_tempo_real[0];
      assert.equal(tickHoje.cemaden_por_pico.br_mg_serra_do_cipo.status, "medido");
      assert.equal(tickHoje.cemaden_por_pico.br_mg_serra_do_cipo.mm_10m, 0.6);
      assert.equal(tickHoje.cemaden_por_pico.br_mg_serra_do_cipo.acc_24h, null);
      assert.ok(tickHoje.cemaden_por_pico.br_mg_serra_do_cipo.leitura_em);

      // Quadro PARDIG de 15/12 23:45Z foi roteado para o buffer de 2026-12-15!
      const bufOntem = bufferPorData.get("2026-12-15") as {
        p_quadros_pardig: Array<{ quadro_utc: string }>;
      };
      assert.equal(bufOntem.p_quadros_pardig[0].quadro_utc, "2026-12-15T23:45:00.000Z");

      // 3. Próximo tick (5 min depois): rainviewer em backoff não é chamado; CEMADEN/INPE/Open-Meteo/MetNorway/PARDIG falham + R2 indice falha + Data Lake falha
      falharFontesExternas = true;
      falharDataLake = true;
      r2Fake.falharNaChave("v1/indice.binarypb", "R2 503");
      (estadoOrq.cache_estado_tempo_real as Record<string, unknown>).chuva_24h_por_pico = {
        br_mg_serra_do_cipo: {
          status: "medido",
          mm: 9.5,
          estacao_nome: "Cipo",
          distancia_km: 3.3,
          leitura_em: "2026-12-16T03:55:00.000Z",
        },
      };
      estadoOrq.ultima_atualizacao_por_fonte = {
        open_meteo_ecmwf_ifs: "2026-12-15T00:00:00.000Z",
        met_norway: "2026-12-15T00:00:00.000Z",
        open_meteo_ecmwf_aifs: "2026-12-16T04:05:00.000Z",
        open_meteo_gfs: "2026-12-16T04:05:00.000Z",
        open_meteo_icon: "2026-12-16T04:05:00.000Z",
        open_meteo_ukmo: "2026-12-16T04:05:00.000Z",
        open_meteo_gem: "2026-12-16T04:05:00.000Z",
      };
      estadoOrq.ultimo_quadro_pardig_utc = "2026-12-15T23:30:00.000Z";
      relogioAtual = new Date("2026-12-16T04:10:00.000Z"); // rainviewer ainda em backoff (até 04:14)
      const r3Falhas = await executar();
      assert.equal(r3Falhas.status, 200);
      const jsonR3Falhas = await r3Falhas.json();
      assert.equal(
        jsonR3Falhas.saude_fontes.publicacao_r2_dinamico.status,
        "falha",
      );
      assert.equal(
        jsonR3Falhas.saude_fontes.arquivamento_r2_historico.status,
        "falha",
      );
      // Cache de chuva_24h_por_pico preservado na falha do CEMADEN no estado do orquestrador
      assert.equal(
        (
          (estadoOrq.cache_estado_tempo_real as Record<string, unknown>)
            .chuva_24h_por_pico as Record<string, { status: string; mm?: number }>
        ).br_mg_serra_do_cipo.mm,
        9.5,
      );
      const backoffs = estadoOrq.backoff_por_fonte as Record<string, unknown>;
      assert.ok(backoffs.cemaden);
      assert.ok(backoffs.nasa_firms_inpe);
      assert.ok(backoffs.pardig);
      assert.ok(backoffs.open_meteo_ecmwf_ifs);
      assert.ok(backoffs.met_norway);
    } finally {
      servidor.close();
    }
  },
);

test(
  "beforeunload: ignora encerramento normal early_drop/EarlyDrop/idle e reporta cpu_time/wall_clock/memory",
  () => {
    assert.equal(deveReportarMotivoBeforeUnload(undefined), false);
    assert.equal(deveReportarMotivoBeforeUnload(""), false);
    assert.equal(deveReportarMotivoBeforeUnload("early_drop"), false);
    assert.equal(deveReportarMotivoBeforeUnload("EarlyDrop"), false);
    assert.equal(deveReportarMotivoBeforeUnload("idle"), false);
    assert.equal(deveReportarMotivoBeforeUnload("Idle"), false);
    assert.equal(deveReportarMotivoBeforeUnload("cpu_time"), true);
    assert.equal(deveReportarMotivoBeforeUnload("CPUTime"), true);
    assert.equal(deveReportarMotivoBeforeUnload("wall_clock"), true);
    assert.equal(deveReportarMotivoBeforeUnload("memory_limit"), true);
  },
);

test(
  "Orquestrador reconsulta altimetria e malha imediatamente ao mudar o catálogo de picos e alerta falha de malha somente na 2ª falha seguida",
  async () => {
    const sentryFake = new RelatorSentryFake();
    const cronsFake = new RelatorSentryCronsFake();
    const r2Fake = new PublicadorR2Fake();
    const pngVazio = await gerarPngTransparente256();

    let picosAtuais = [
      { id: "br_mg_serra_do_cipo", latE7: -193400000, lonE7: -436200000, latitude: -19.34, longitude: -43.62 },
    ];
    let leiturasAlt = 0;
    let leiturasMalha = 0;
    let falharAlt = false;
    let falharMalha = false;
    let estadoOrq: Record<string, unknown> | null = null;

    const lerCorpo = (req: http.IncomingMessage) =>
      new Promise<string>((resolve) => {
        const pedacos: Uint8Array[] = [];
        req.on("data", (c) => pedacos.push(c));
        req.on("end", () => resolve(Buffer.concat(pedacos).toString("utf-8")));
      });

    const servidor = http.createServer(async (req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      const json = (corpo: unknown, status = 200) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(corpo));
      };
      if (u.pathname === "/v4/indice.binarypb") {
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.end(construirIndiceBinaryPb(picosAtuais));
        return;
      }
      if (u.pathname === ROTA_CONSULTAR_SNAPSHOTS_ALTIMETRIA_PICOS) {
        leiturasAlt++;
        if (falharAlt) {
          res.writeHead(403, { "content-type": "text/plain" });
          res.end("erro altimetria simulado");
          return;
        }
        const mapa = Object.fromEntries(
          picosAtuais.map((p) => [
            p.id,
            { altitude_pico_m: 1120, grade_dem_m: [1100, 1120] },
          ]),
        );
        json([{ altimetria_por_pico: mapa }]);
        return;
      }
      if (u.pathname === ROTA_CONSULTAR_SNAPSHOTS_MALHA_VIARIA_PICOS) {
        leiturasMalha++;
        if (falharMalha) {
          res.writeHead(403, { "content-type": "text/plain" });
          res.end("erro simulado");
          return;
        }
        json([{ versao_hash: calcularHashCatalogoViario(picosAtuais) }]);
        return;
      }
      if (u.pathname === ROTA_ESTADO_ORQUESTRADOR_CLIMA) {
        json(estadoOrq ? [estadoOrq] : []);
        return;
      }
      if (u.pathname === ROTA_RPC_SALVAR_ESTADO_ORQUESTRADOR) {
        const p = JSON.parse(await lerCorpo(req));
        estadoOrq = {
          chave: "principal",
          ultima_atualizacao_por_fonte: p.p_ultima_atualizacao_por_fonte,
          ultimo_quadro_pardig_utc: p.p_ultimo_quadro_pardig_utc,
          ultima_data_arquivada_utc: p.p_ultima_data_arquivada_utc,
          backoff_por_fonte: p.p_backoff_por_fonte,
          saude_fontes: p.p_saude_fontes,
          cache_met_norway_por_pico: p.p_cache_met_norway_por_pico,
          cache_estado_tempo_real: p.p_cache_estado_tempo_real,
          estado_picos: p.p_estado_picos,
        };
        res.writeHead(204).end();
        return;
      }
      if (
        u.pathname === ROTA_CACHE_CADASTRO_CEMADEN ||
        u.pathname === ROTA_CONSULTAR_HISTORICO_CHUVA_PICOS ||
        u.pathname === ROTA_BUFFER_HISTORICO_CLIMA ||
        u.pathname === ROTA_PICOS_COMUNIDADE_PENDENTES
      ) {
        json([]);
        return;
      }
      if (u.pathname === ROTA_RPC_AUDITAR_SAUDE_INFRA_CLIMA) {
        json({ tamanho_banco_bytes: 1024, maior_id_http_response: 1, falhas_http: [] });
        return;
      }
      if (u.pathname.startsWith("/rest/v1/rpc/")) {
        await lerCorpo(req);
        res.writeHead(204).end();
        return;
      }
      if (u.pathname === "/public/weather-maps.json") {
        json({ host: base, radar: { past: [{ time: 1765854000, path: "/v2/radar/1" }] } });
        return;
      }
      if (u.pathname.startsWith("/v2/radar/")) {
        res.writeHead(200, { "content-type": "image/png" });
        res.end(pngVazio);
        return;
      }
      if (u.pathname === "/cemaden/cadastro.json") {
        res.writeHead(200, { "content-type": "application/javascript" });
        res.end('estacoes([{"estacao":[]}]);');
        return;
      }
      if (u.pathname === "/cemaden/leituras.php") {
        json({ cemaden: [] });
        return;
      }
      if (u.pathname === "/inmet/avisos") {
        json({ hoje: [] });
        return;
      }
      if (u.pathname.startsWith("/pardig")) {
        json([]);
        return;
      }
      if (u.pathname.startsWith("/open-meteo/")) {
        json({
          hourly: {
            time: ["2026-12-22T00:00"],
            temperature_2m: [20],
            precipitation: [0],
            weather_code: [0],
          },
        });
        return;
      }
      if (u.pathname === "/met-norway/complete") {
        json({ properties: { meta: { updated_at: "2026-12-22T00:00:00Z" }, timeseries: [] } });
        return;
      }
      if (u.pathname.startsWith("/inpe")) {
        res.writeHead(200, { "content-type": "text/csv" });
        res.end("lat,lon,frp,satelite,data_hora_gmt\n");
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      let relogioAtual = new Date("2026-12-22T00:03:00.000Z");
      const vars: Record<string, string> = {
        SUPABASE_URL: base,
        SUPABASE_SERVICE_ROLE_KEY: "sr",
        ARESTA_SERVING_INDICE_URL: `${base}/v4/indice.binarypb`,
        NASA_FIRMS_MAP_KEY: "",
        SENTRY_DSN: "https://pub@o1.ingest.sentry.io/777",
      };
      const executar = () =>
        criarManipuladorAtualizarDadosDinamicos({
          obterVariavelAmbiente: (k) => vars[k],
          relatorSentry: sentryFake,
          relatorSentryCrons: cronsFake,
          publicadorR2: r2Fake,
          relogio: () => relogioAtual,
          urlRainViewerMapas: `${base}/public/weather-maps.json`,
          urlBaseInpe: `${base}/inpe`,
          urlCemadenCadastroJsonp: `${base}/cemaden/cadastro.json`,
          urlCemadenLeiturasUfBase: `${base}/cemaden/leituras.php`,
          urlBaseOpenMeteo: `${base}/open-meteo/v1/forecast`,
          urlBaseMetNorway: `${base}/met-norway/complete`,
          urlAlertasInmet: `${base}/inmet/avisos`,
          urlBasePardig: `${base}/pardig`,
        })(
          new Request(`${base}/sync`, {
            method: "POST",
            headers: { Authorization: "Bearer sr" },
          }),
        );

      // Tick 1: boot lê altimetria e malha viária (1x cada)
      assert.equal((await executar()).status, 200);
      assert.equal(leiturasAlt, 1);
      assert.equal(leiturasMalha, 1);

      // Tick 2 (10 min depois, catálogo igual): pula ambas
      relogioAtual = new Date("2026-12-22T00:13:00.000Z");
      assert.equal((await executar()).status, 200);
      assert.equal(leiturasAlt, 1);
      assert.equal(leiturasMalha, 1);

      // Tick 3 (10 min depois, novo pico no catálogo + falha em altimetria e malha): reconsulta ambas imediatamente;
      // 1ª falha isolada NÃO dispara alerta ao Sentry para nenhuma das duas!
      picosAtuais = [
        ...picosAtuais,
        {
          id: "br_mg_lapinha",
          latE7: -191200000,
          lonE7: -436800000,
          latitude: -19.12,
          longitude: -43.68,
        },
      ];
      falharAlt = true;
      falharMalha = true;
      relogioAtual = new Date("2026-12-22T00:23:00.000Z");
      assert.equal((await executar()).status, 200);
      assert.equal(leiturasAlt, 2);
      assert.equal(leiturasMalha, 2);
      assert.equal(
        sentryFake.eventos.filter(
          (e) =>
            e.tags?.fonte === "leitura_malha_viaria_supabase" ||
            e.tags?.fonte === "leitura_altimetria_supabase",
        ).length,
        0,
      );

      // Tick 4 (10 min depois): altimetria se recupera sem gerar alerta no Sentry;
      // malha falha pela 2ª vez seguida e dispara alerta de queda no Sentry!
      falharAlt = false;
      relogioAtual = new Date("2026-12-22T00:33:00.000Z");
      assert.equal((await executar()).status, 200);
      assert.equal(leiturasAlt, 3);
      assert.equal(leiturasMalha, 3);
      assert.equal(
        sentryFake.eventos.filter(
          (e) => e.tags?.fonte === "leitura_altimetria_supabase",
        ).length,
        0,
      );
      assert.equal(
        sentryFake.eventos.filter(
          (e) => e.tags?.fonte === "leitura_malha_viaria_supabase",
        ).length,
        1,
      );

      // Tick 5 (10 min depois): altimetria já voltou a ok e fica em cache (não relê)
      relogioAtual = new Date("2026-12-22T00:43:00.000Z");
      assert.equal((await executar()).status, 200);
      assert.equal(leiturasAlt, 3);
      assert.equal(leiturasMalha, 4);
    } finally {
      servidor.close();
    }
  },
);

async function criarAmbienteIntegracaoPea0035(
  opcoes: { chuvaOpenMeteoPorHora?: (indice: number) => number } = {},
) {
  const sentryFake = new RelatorSentryFake();
  const cronsFake = new RelatorSentryCronsFake();
  const r2Fake = new PublicadorR2Fake();
  const pngVazio = await gerarPngTransparente256();
  const chunkPardig = criarChunkZstdPardigZerado();
  const indiceBytes = construirIndiceBinaryPbPicoUnico();
  const hashViario = calcularHashCatalogoViario([
    { id: "br_mg_serra_do_cipo", latitude: -19.34, longitude: -43.62 },
  ]);

  const saFake = await gerarCredenciaisServiceAccountFake();
  const bqFake = new ClienteBigQueryFake({
    publicKey: saFake.publicKey,
    clientEmail: saFake.credenciais.client_email,
  });
  const servidorBq = await bqFake.iniciarServidorLocal();
  const credenciaisJsonLocal = JSON.stringify({
    ...saFake.credenciais,
    token_uri: servidorBq.tokenUri,
  });

  // Rodada 2026-12-21T23:00:00Z com temperatura sentinela 1234.5678 K (= 961.42 °C)
  bqFake.definirRodadasDisponiveis([
    {
      initTimeUtc: "2026-12-21T23:00:00Z",
      horizonteHoras: 48,
      celulas: [
        {
          lat: -19.3,
          lon: -43.6,
          horas: Array.from({ length: 48 }, (_, i) => ({
            hours: i + 1,
            temperature_2m_mean: i === 0 ? 1234.5678 : 298.15,
            total_precipitation_1hr_mean: 0.001,
          })),
        },
      ],
    },
  ]);

  let estadoOrq: Record<string, unknown> | null = null;
  const bufferPorData = new Map<string, Array<Record<string, unknown>>>();
  let falharAcumularData: string | null = null;
  const lerCorpo = (req: http.IncomingMessage) =>
    new Promise<string>((resolve) => {
      const pedacos: Uint8Array[] = [];
      req.on("data", (c) => pedacos.push(c));
      req.on("end", () => resolve(Buffer.concat(pedacos).toString("utf-8")));
    });

  const servidor = http.createServer(async (req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    const json = (corpo: unknown, status = 200) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(corpo));
    };
    if (u.pathname === "/v4/indice.binarypb") {
      res.writeHead(200).end(indiceBytes);
      return;
    }
    if (u.pathname === ROTA_ESTADO_ORQUESTRADOR_CLIMA) {
      json(estadoOrq ? [estadoOrq] : []);
      return;
    }
    if (u.pathname === ROTA_RPC_SALVAR_ESTADO_ORQUESTRADOR) {
      const p = JSON.parse(await lerCorpo(req));
      estadoOrq = {
        chave: "principal",
        ultima_atualizacao_por_fonte: p.p_ultima_atualizacao_por_fonte,
        ultimo_quadro_pardig_utc: p.p_ultimo_quadro_pardig_utc,
        ultima_data_arquivada_utc: p.p_ultima_data_arquivada_utc,
        backoff_por_fonte: p.p_backoff_por_fonte,
        saude_fontes: p.p_saude_fontes,
        cache_met_norway_por_pico: p.p_cache_met_norway_por_pico,
        cache_estado_tempo_real: p.p_cache_estado_tempo_real,
        estado_picos: p.p_estado_picos,
      };
      res.writeHead(204).end();
      return;
    }
    if (u.pathname === ROTA_RPC_ACUMULAR_BUFFER_HISTORICO) {
      const p = JSON.parse(await lerCorpo(req)) as Record<string, unknown>;
      const dataUtc = String(p.p_data_utc);
      if (falharAcumularData === dataUtc) {
        res.writeHead(500).end("erro simulado acumular");
        return;
      }
      const lista = bufferPorData.get(dataUtc) ?? [];
      lista.push(p);
      bufferPorData.set(dataUtc, lista);
      res.writeHead(204).end();
      return;
    }
    if (u.pathname === ROTA_CONSULTAR_SNAPSHOTS_ALTIMETRIA_PICOS) {
      json([{ altimetria_por_pico: { br_mg_serra_do_cipo: { altitude_pico_m: 1120, grade_dem_m: [1120] } } }]);
      return;
    }
    if (u.pathname === ROTA_CONSULTAR_SNAPSHOTS_MALHA_VIARIA_PICOS) {
      json([{ versao_hash: hashViario }]);
      return;
    }
    if (
      u.pathname === ROTA_CACHE_CADASTRO_CEMADEN ||
      u.pathname === ROTA_CONSULTAR_HISTORICO_CHUVA_PICOS ||
      u.pathname === ROTA_BUFFER_HISTORICO_CLIMA ||
      u.pathname === ROTA_PICOS_COMUNIDADE_PENDENTES
    ) {
      json([]);
      return;
    }
    if (u.pathname === ROTA_RPC_AUDITAR_SAUDE_INFRA_CLIMA) {
      json({ tamanho_banco_bytes: 1024, maior_id_http_response: 1, falhas_http: [] });
      return;
    }
    if (u.pathname.startsWith("/rest/v1/rpc/")) {
      await lerCorpo(req);
      res.writeHead(204).end();
      return;
    }
    if (u.pathname === "/public/weather-maps.json") {
      json({ host: base, radar: { past: [{ time: 1765854000, path: "/v2/radar/1" }] } });
      return;
    }
    if (u.pathname.startsWith("/v2/radar/")) {
      res.writeHead(200, { "content-type": "image/png" }).end(pngVazio);
      return;
    }
    if (u.pathname === "/cemaden/cadastro.json") {
      res.writeHead(200).end('estacoes([{"estacao":[]}]);');
      return;
    }
    if (u.pathname === "/cemaden/leituras.php") {
      json([]);
      return;
    }
    if (u.pathname === "/inmet/avisos") {
      json({ hoje: [] });
      return;
    }
    if (u.pathname === "/pardig/20261221T234500/success") {
      res.writeHead(200).end();
      return;
    }
    if (u.pathname === "/pardig/20261221T234500/predictions.zarr/precipitation/c/0/0") {
      res.writeHead(200).end(chunkPardig);
      return;
    }
    if (u.pathname.startsWith("/pardig/")) {
      res.writeHead(404).end();
      return;
    }
    if (u.pathname.startsWith("/open-meteo/")) {
      const tempos = Array.from({ length: 150 }, (_, i) => {
        const d = new Date(Date.parse("2026-12-22T06:00:00Z") + i * 3_600_000);
        return d.toISOString().slice(0, 16);
      });
      json({
        hourly: {
          time: tempos,
          temperature_2m: tempos.map(() => 22.0),
          precipitation: tempos.map((_, i) =>
            opcoes.chuvaOpenMeteoPorHora ? opcoes.chuvaOpenMeteoPorHora(i) : 0.1
          ),
          cloud_cover: tempos.map(() => 45.0),
          pressure_msl: tempos.map(() => 1013.5),
        },
      });
      return;
    }
    if (u.pathname === "/met-norway/complete") {
      json({ properties: { meta: { updated_at: "2026-12-22T06:00:00Z" }, timeseries: [] } });
      return;
    }
    if (u.pathname.startsWith("/inpe")) {
      res.writeHead(200).end("lat,lon,frp,satelite,data_hora_gmt\n");
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;
  let relogioAtual = new Date("2026-12-22T06:03:00.000Z");
  const vars: Record<string, string> = {
    SUPABASE_URL: base,
    SUPABASE_SERVICE_ROLE_KEY: "sr",
    ARESTA_SERVING_INDICE_URL: `${base}/v4/indice.binarypb`,
    NASA_FIRMS_MAP_KEY: "",
    SENTRY_DSN: "https://pub@o1.ingest.sentry.io/777",
  };

  return {
    r2Fake,
    bqFake,
    sentryFake,
    bufferPorData,
    credenciaisJsonLocal,
    vars,
    definirRelogio: (iso: string) => {
      relogioAtual = new Date(iso);
    },
    definirFalhaAcumularData: (dataUtc: string | null) => {
      falharAcumularData = dataUtc;
    },
    definirEstadoOrq: (novo: Record<string, unknown>) => {
      estadoOrq = novo;
    },
    lerEstado: (): Record<string, unknown> => {
      if (!estadoOrq) throw new Error("Estado ainda não persistido");
      return estadoOrq;
    },
    executar: () =>
      criarManipuladorAtualizarDadosDinamicos({
        obterVariavelAmbiente: (k) => vars[k],
        relatorSentry: sentryFake,
        relatorSentryCrons: cronsFake,
        publicadorR2: r2Fake,
        relogio: () => relogioAtual,
        urlRainViewerMapas: `${base}/public/weather-maps.json`,
        urlBaseInpe: `${base}/inpe`,
        urlCemadenCadastroJsonp: `${base}/cemaden/cadastro.json`,
        urlCemadenLeiturasUfBase: `${base}/cemaden/leituras.php`,
        urlBaseOpenMeteo: `${base}/open-meteo/v1/forecast`,
        urlBaseMetNorway: `${base}/met-norway/complete`,
        urlAlertasInmet: `${base}/inmet/avisos`,
        urlBasePardig: `${base}/pardig`,
        urlBaseBigQuery: servidorBq.urlBaseBigQuery,
      })(
        new Request(`${base}/sync`, {
          method: "POST",
          headers: { Authorization: "Bearer sr" },
        }),
      ),
    encerrar: async () => {
      await servidorBq.encerrar();
      servidor.close();
    },
  };
}

test(
  "index (PEA-0035): isola falha de credencial WeatherNext 3 e preserva horizonte completo no Data Lake recortando público em 120 h",
  async () => {
    const amb = await criarAmbienteIntegracaoPea0035();
    try {
      const r1 = await amb.executar();
      assert.equal(r1.status, 200);
      const j1 = await r1.json();
      assert.equal(j1.saude_fontes.weathernext_3.status, "falha");
      assert.equal(j1.saude_fontes.open_meteo_ecmwf_ifs.status, "ok");

      const prevPubBytes = amb.r2Fake.obterObjeto(
        "aresta-dinamico",
        "v1/picos/br_mg_serra_do_cipo/previsao.binarypb",
      )!.corpo;
      const prevPubDec = decodificarPrevisaoPicoDetalhada(prevPubBytes);
      assert.equal(prevPubDec.series.length, 1);
      assert.equal(prevPubDec.series[0].horizonte_horas, 120);
      assert.equal(prevPubDec.series[0].temp_c.length, 120);

      const chamadasBufHoje = amb.bufferPorData.get("2026-12-22") ?? [];
      const rodadasHoje = chamadasBufHoje.flatMap((c) =>
        (c.p_rodadas as Array<{
          fonte_id: string;
          previsoes_por_pico: Record<string, { horizonte_horas: number; cobertura_nuvens_pct?: number[] }>;
        }>)
      );
      const rodadaIfsPriv = rodadasHoje.find((r) => r.fonte_id === "open_meteo_ecmwf_ifs")!;
      assert.equal(rodadaIfsPriv.previsoes_por_pico.br_mg_serra_do_cipo.horizonte_horas, 150);
      assert.equal(
        rodadaIfsPriv.previsoes_por_pico.br_mg_serra_do_cipo.cobertura_nuvens_pct?.length,
        150,
      );
    } finally {
      await amb.encerrar();
    }
  },
);

test(
  "index (PEA-0035): recupera saúde WeatherNext 3 de falha para ok e bloqueia vazamento de valor sentinela nos artefatos públicos",
  async () => {
    const amb = await criarAmbienteIntegracaoPea0035();
    try {
      // Tick 1 sem credencial grava weathernext_3 em status "falha"
      assert.equal((await amb.executar()).status, 200);
      assert.equal(
        (amb.lerEstado().saude_fontes as Record<string, { status: string }>).weathernext_3.status,
        "falha",
      );

      // Tick 2 com credencial válida recupera saúde de falha -> ok e coleta rodada sentinela (961.42 °C)
      amb.vars.GCP_WEATHERNEXT_SA_JSON = amb.credenciaisJsonLocal;
      (amb.lerEstado().cache_estado_tempo_real as Record<string, unknown>)
        .ultimo_init_weathernext_utc = "2026-12-21T22:00:00Z";
      amb.definirRelogio("2026-12-22T06:23:00.000Z");

      const r2 = await amb.executar();
      assert.equal(r2.status, 200);
      const j2 = await r2.json();
      assert.equal(j2.saude_fontes.weathernext_3.status, "ok");

      // Tick 3 publica índice público carregando saúde OK do Tick 2, sem jamais vazar dados meteorológicos WeatherNext
      amb.definirRelogio("2026-12-22T06:33:00.000Z");
      assert.equal((await amb.executar()).status, 200);

      const prevYaml = new TextDecoder().decode(
        amb.r2Fake.obterObjeto("aresta-dinamico", "v1/picos/br_mg_serra_do_cipo/previsao.yaml")!
          .corpo,
      );
      const indiceYaml = new TextDecoder().decode(
        amb.r2Fake.obterObjeto("aresta-dinamico", "v1/indice.yaml")!.corpo,
      );
      const indiceDec = decodificarIndiceDinamico(
        amb.r2Fake.obterObjeto("aresta-dinamico", "v1/indice.binarypb")!.corpo,
      );
      assert.ok(!prevYaml.includes("weathernext_3"));
      assert.ok(!prevYaml.includes("961.42"));
      assert.ok(!prevYaml.includes("1234.56"));
      assert.ok(!indiceYaml.includes("961.42"));
      assert.ok(!indiceYaml.includes("1234.56"));
      assert.equal(
        (amb.lerEstado().estado_picos as Record<
          string,
          { series_por_fonte: Record<string, unknown> }
        >).br_mg_serra_do_cipo.series_por_fonte.weathernext_3,
        undefined,
      );
      const saudeWnIndice = indiceDec.saude_fontes.find((s) => s.fonte_id === "weathernext_3");
      assert.ok(saudeWnIndice);
      assert.equal(saudeWnIndice!.status, 1);
    } finally {
      await amb.encerrar();
    }
  },
);

test(
  "index (PEA-0035): confirma ponteiros WeatherNext 3 e PARDIG somente após acumular no buffer diário suceder",
  async () => {
    const amb = await criarAmbienteIntegracaoPea0035();
    try {
      amb.vars.GCP_WEATHERNEXT_SA_JSON = amb.credenciaisJsonLocal;
      amb.definirEstadoOrq({
        chave: "principal",
        ultima_atualizacao_por_fonte: {},
        ultimo_quadro_pardig_utc: "2026-12-21T23:30:00.000Z",
        ultima_data_arquivada_utc: null,
        backoff_por_fonte: {},
        saude_fontes: {},
        cache_met_norway_por_pico: {},
        cache_estado_tempo_real: {
          ultimo_init_weathernext_utc: "2026-12-21T22:00:00Z",
        },
        estado_picos: {},
      });

      // Tick 1: acumular de 2026-12-21 falha -> ponteiros permanecem preservados, bytes cobrados contabilizados
      amb.definirFalhaAcumularData("2026-12-21");
      amb.definirRelogio("2026-12-22T06:23:00.000Z");
      assert.equal((await amb.executar()).status, 200);
      assert.equal(
        (amb.lerEstado().cache_estado_tempo_real as Record<string, unknown>)
          .ultimo_init_weathernext_utc,
        "2026-12-21T22:00:00Z",
      );
      assert.equal(amb.lerEstado().ultimo_quadro_pardig_utc, "2026-12-21T23:30:00.000Z");
      assert.ok(
        Number(
          (amb.lerEstado().cache_estado_tempo_real as Record<string, unknown>)
            .bytes_cobrados_bigquery_mes,
        ) > 0,
      );

      // Tick 2: acumular de 2026-12-21 agora sucede -> re-coleta rodada, roteia para 2026-12-21 e confirma ponteiros
      amb.definirFalhaAcumularData(null);
      amb.definirRelogio("2026-12-22T06:33:00.000Z");
      assert.equal((await amb.executar()).status, 200);
      assert.equal(
        (amb.lerEstado().cache_estado_tempo_real as Record<string, unknown>)
          .ultimo_init_weathernext_utc,
        "2026-12-21T23:00:00Z",
      );
      assert.equal(amb.lerEstado().ultimo_quadro_pardig_utc, "2026-12-21T23:45:00.000Z");

      const chamadasBufOntem = amb.bufferPorData.get("2026-12-21") ?? [];
      const rodadasOntem = chamadasBufOntem.flatMap((c) =>
        (c.p_rodadas as Array<{
          fonte_id: string;
          coletado_em: string;
          previsoes_por_pico: Record<string, { temp_c?: (number | null)[] }>;
        }>)
      );
      const rodadaWn = rodadasOntem.find((r) => r.fonte_id === "weathernext_3")!;
      assert.equal(rodadaWn.coletado_em, "2026-12-22T06:33:00.000Z");
      assert.equal(rodadaWn.previsoes_por_pico.br_mg_serra_do_cipo.temp_c?.[0], 961.42);
    } finally {
      await amb.encerrar();
    }
  },
);

test(
  "index (PEA-0035): persiste ultimo_alerta_cota_bigquery_em ao cruzar 80% de 1 TiB e roteia rodada do dia atual para o buffer de hoje",
  async () => {
    const amb = await criarAmbienteIntegracaoPea0035();
    try {
      amb.vars.GCP_WEATHERNEXT_SA_JSON = amb.credenciaisJsonLocal;
      amb.bqFake.definirRodadasDisponiveis([
        {
          initTimeUtc: "2026-12-22T00:00:00Z",
          horizonteHoras: 360,
          celulas: [
            {
              lat: -19.3,
              lon: -43.6,
              horas: Array.from({ length: 360 }, (_, i) => ({
                hours: i + 1,
                temperature_2m_mean: 298.15,
              })),
            },
          ],
        },
      ]);
      amb.definirEstadoOrq({
        chave: "principal",
        ultima_atualizacao_por_fonte: {},
        ultimo_quadro_pardig_utc: "2026-12-22T00:00:00.000Z",
        ultima_data_arquivada_utc: "2026-12-21",
        backoff_por_fonte: {},
        saude_fontes: {},
        cache_met_norway_por_pico: {},
        cache_estado_tempo_real: {
          ultimo_init_weathernext_utc: "2026-12-21T23:00:00Z",
          mes_cota_bigquery_utc: "2026-12",
          bytes_cobrados_bigquery_mes: LIMIAR_ALERTA_COTA_BIGQUERY_BYTES - 1,
        },
        estado_picos: {},
      });
      amb.definirRelogio("2026-12-22T08:13:00.000Z");

      assert.equal((await amb.executar()).status, 200);
      const cacheTempoReal = amb.lerEstado().cache_estado_tempo_real as Record<string, unknown>;
      assert.equal(cacheTempoReal.ultimo_alerta_cota_bigquery_em, "2026-12-22T08:13:00.000Z");
      assert.ok(
        amb.sentryFake.eventos.some((e) =>
          e.fingerprint?.includes("bigquery-cota-mensal-80-pct")
        ),
      );
      const rodadasHoje = (amb.bufferPorData.get("2026-12-22") ?? []).flatMap((c) =>
        c.p_rodadas as Array<{ fonte_id: string }>
      );
      assert.ok(rodadasHoje.some((r) => r.fonte_id === "weathernext_3"));
    } finally {
      await amb.encerrar();
    }
  },
);

async function criarAmbienteIntegracaoPea0037() {
  const sentryFake = new RelatorSentryFake();
  const cronsFake = new RelatorSentryCronsFake();
  const r2Fake = new PublicadorR2Fake();
  const pngVazio = await gerarPngTransparente256();
  const indiceBytes = construirIndiceBinaryPbPicoUnico();
  const hashViario = calcularHashCatalogoViario([
    { id: "br_mg_serra_do_cipo", latitude: -19.34, longitude: -43.62 },
  ]);

  let estadoOrq: Record<string, unknown> | null = null;
  let pendentes: Array<{ pico_id: string; marcado_em: string }> = [
    { pico_id: "br_mg_serra_do_cipo", marcado_em: "2026-12-22T06:01:00.000Z" },
  ];
  const deletesPendentes: string[] = [];
  const ordemOperacoes: string[] = [];
  let falharListarPendentes = false;
  let falharDeletarPendentes = false;

  const r2Interceptado = {
    publicarObjeto: async (
      params: Parameters<PublicadorR2Fake["publicarObjeto"]>[0],
    ) => {
      const res = await r2Fake.publicarObjeto(params);
      if (params.chave === "v1/indice.binarypb") {
        ordemOperacoes.push("indice_r2");
      }
      return res;
    },
    removerObjeto: (params: Parameters<PublicadorR2Fake["removerObjeto"]>[0]) =>
      r2Fake.removerObjeto(params),
  };

  const lerCorpo = (req: http.IncomingMessage) =>
    new Promise<string>((resolve) => {
      const pedacos: Uint8Array[] = [];
      req.on("data", (c) => pedacos.push(c));
      req.on("end", () => resolve(Buffer.concat(pedacos).toString("utf-8")));
    });

  const servidor = http.createServer(async (req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    const json = (corpo: unknown, status = 200) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(corpo));
    };
    if (u.pathname === "/v4/indice.binarypb") {
      res.writeHead(200).end(indiceBytes);
      return;
    }
    if (u.pathname === ROTA_ESTADO_ORQUESTRADOR_CLIMA) {
      json(estadoOrq ? [estadoOrq] : []);
      return;
    }
    if (u.pathname === ROTA_RPC_SALVAR_ESTADO_ORQUESTRADOR) {
      const p = JSON.parse(await lerCorpo(req));
      estadoOrq = {
        chave: "principal",
        ultima_atualizacao_por_fonte: p.p_ultima_atualizacao_por_fonte,
        ultimo_quadro_pardig_utc: p.p_ultimo_quadro_pardig_utc,
        ultima_data_arquivada_utc: p.p_ultima_data_arquivada_utc,
        backoff_por_fonte: p.p_backoff_por_fonte,
        saude_fontes: p.p_saude_fontes,
        cache_met_norway_por_pico: p.p_cache_met_norway_por_pico,
        cache_estado_tempo_real: p.p_cache_estado_tempo_real,
        estado_picos: p.p_estado_picos,
      };
      ordemOperacoes.push("salvar_estado");
      res.writeHead(204).end();
      return;
    }
    if (u.pathname === ROTA_PICOS_COMUNIDADE_PENDENTES) {
      if (req.method === "GET") {
        if (falharListarPendentes) {
          res.writeHead(500).end("erro pendentes");
          return;
        }
        json(pendentes);
        return;
      }
      if (req.method === "DELETE") {
        if (falharDeletarPendentes) {
          res.writeHead(500).end("erro delete pendentes");
          return;
        }
        deletesPendentes.push(u.search);
        ordemOperacoes.push("delete_pendentes");
        pendentes = [];
        res.writeHead(204).end();
        return;
      }
    }
    if (u.pathname === ROTA_LISTAR_INTERACOES_COMUNIDADE) {
      json([
        {
          id: "00000000-0000-0000-0000-000000000001",
          pico_id: "br_mg_serra_do_cipo",
          escalada_uid: "ESCALA00000001",
          autor_id_publico: "AUTORA00000001",
          autor_nome_publico: "Nome Antigo",
          autor_avatar_url: null,
          tipo: "VOTO_GRAU",
          delta_grau: 0,
          grau_sugerido: null,
          tipo_ascensao: 1,
          texto_comentario: null,
          categoria_alerta: null,
          alerta_alvo_uid: null,
          alerta_ativo: null,
          criado_em: "2026-12-22T06:00:00.000Z",
        },
        {
          id: "00000000-0000-0000-0000-000000000002",
          pico_id: "br_mg_serra_do_cipo",
          escalada_uid: "ESCALA00000001",
          autor_id_publico: "AUTORA00000001",
          autor_nome_publico: "Nome Antigo",
          autor_avatar_url: null,
          tipo: "COMENTARIO",
          delta_grau: null,
          grau_sugerido: null,
          tipo_ascensao: null,
          texto_comentario: "Beta de abertura no crux.",
          categoria_alerta: null,
          alerta_alvo_uid: null,
          alerta_ativo: null,
          criado_em: "2026-12-22T06:00:30.000Z",
        },
      ]);
      return;
    }
    if (u.pathname === ROTA_CONSULTAR_PERFIS) {
      json([
        {
          autor_id_publico: "AUTORA00000001",
          autor_nome_publico: "Alice Atual",
          avatar_url: "https://serving.arestaclimb.com/perfil/AUTORA00000001/avatar.webp",
          exclusao_agendada_em: null,
        },
      ]);
      return;
    }
    if (u.pathname === ROTA_CONSULTAR_SNAPSHOTS_ALTIMETRIA_PICOS) {
      json([{ altimetria_por_pico: { br_mg_serra_do_cipo: { altitude_pico_m: 1120, grade_dem_m: [1120] } } }]);
      return;
    }
    if (u.pathname === ROTA_CONSULTAR_SNAPSHOTS_MALHA_VIARIA_PICOS) {
      json([{ versao_hash: hashViario }]);
      return;
    }
    if (
      u.pathname === ROTA_CACHE_CADASTRO_CEMADEN ||
      u.pathname === ROTA_CONSULTAR_HISTORICO_CHUVA_PICOS ||
      u.pathname === ROTA_BUFFER_HISTORICO_CLIMA
    ) {
      json([]);
      return;
    }
    if (u.pathname === ROTA_RPC_AUDITAR_SAUDE_INFRA_CLIMA) {
      json({ tamanho_banco_bytes: 1024, maior_id_http_response: 1, falhas_http: [] });
      return;
    }
    if (u.pathname.startsWith("/rest/v1/rpc/")) {
      await lerCorpo(req);
      res.writeHead(204).end();
      return;
    }
    if (u.pathname === "/public/weather-maps.json") {
      json({ host: base, radar: { past: [{ time: 1765854000, path: "/v2/radar/1" }] } });
      return;
    }
    if (u.pathname.startsWith("/v2/radar/")) {
      res.writeHead(200, { "content-type": "image/png" }).end(pngVazio);
      return;
    }
    if (u.pathname === "/cemaden/cadastro.json") {
      res.writeHead(200).end('estacoes([{"estacao":[]}]);');
      return;
    }
    if (u.pathname === "/cemaden/leituras.php") {
      json([]);
      return;
    }
    if (u.pathname === "/inmet/avisos") {
      json({ hoje: [] });
      return;
    }
    if (u.pathname.startsWith("/pardig/")) {
      res.writeHead(404).end();
      return;
    }
    if (u.pathname.startsWith("/open-meteo/")) {
      json({
        hourly: {
          time: ["2026-12-22T06:00"],
          temperature_2m: [22.0],
          precipitation: [0.0],
        },
      });
      return;
    }
    if (u.pathname === "/met-norway/complete") {
      json({ properties: { meta: { updated_at: "2026-12-22T06:00:00Z" }, timeseries: [] } });
      return;
    }
    if (u.pathname.startsWith("/inpe")) {
      res.writeHead(200).end("lat,lon,frp,satelite,data_hora_gmt\n");
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;
  let relogioAtual = new Date("2026-12-22T06:03:00.000Z");
  const vars: Record<string, string> = {
    SUPABASE_URL: base,
    SUPABASE_SERVICE_ROLE_KEY: "sr",
    ARESTA_SERVING_INDICE_URL: `${base}/v4/indice.binarypb`,
    NASA_FIRMS_MAP_KEY: "",
    SENTRY_DSN: "https://pub@o1.ingest.sentry.io/777",
  };

  return {
    r2Fake,
    sentryFake,
    deletesPendentes,
    ordemOperacoes,
    definirRelogio: (iso: string) => {
      relogioAtual = new Date(iso);
    },
    definirPendentes: (novos: Array<{ pico_id: string; marcado_em: string }>) => {
      pendentes = novos;
    },
    definirFalhaListarPendentes: (v: boolean) => {
      falharListarPendentes = v;
    },
    definirFalhaDeletarPendentes: (v: boolean) => {
      falharDeletarPendentes = v;
    },
    executar: () =>
      criarManipuladorAtualizarDadosDinamicos({
        obterVariavelAmbiente: (k) => vars[k],
        relatorSentry: sentryFake,
        relatorSentryCrons: cronsFake,
        publicadorR2: r2Interceptado,
        relogio: () => relogioAtual,
        urlRainViewerMapas: `${base}/public/weather-maps.json`,
        urlBaseInpe: `${base}/inpe`,
        urlCemadenCadastroJsonp: `${base}/cemaden/cadastro.json`,
        urlCemadenLeiturasUfBase: `${base}/cemaden/leituras.php`,
        urlBaseOpenMeteo: `${base}/open-meteo/v1/forecast`,
        urlBaseMetNorway: `${base}/met-norway/complete`,
        urlAlertasInmet: `${base}/inmet/avisos`,
        urlBasePardig: `${base}/pardig`,
      })(
        new Request(`${base}/sync`, {
          method: "POST",
          headers: { Authorization: "Bearer sr" },
        }),
      ),
    encerrar: () => {
      servidor.close();
    },
  };
}

test(
  "index (PEA-0037): publica LICENCA.txt e comunidade.{binarypb,yaml}, anuncia COMUNIDADE no índice e limpa picos_comunidade_pendentes somente pós-commit",
  async () => {
    const amb = await criarAmbienteIntegracaoPea0037();
    try {
      const r1 = await amb.executar();
      assert.equal(r1.status, 200);
      const j1 = await r1.json();
      assert.equal(j1.licenca_dinamico_publicada, true);
      assert.equal(j1.comunidade_picos_processados, 1);
      assert.equal(j1.comunidade_picos_publicados, 1);
      assert.equal(j1.comunidade_picos_removidos, 0);
      assert.equal(j1.comunidade_picos_sem_mudanca, 0);
      assert.equal(j1.comunidade_falhas, 0);

      const chaveLicenca = ROTA_OBTER_LICENCA_DINAMICO.replace(/^\//, "");
      const chaveComBin = ROTA_OBTER_COMUNIDADE_PICO
        .replace("{pico_id}", "br_mg_serra_do_cipo")
        .replace(/^\//, "");
      const chaveComYaml = ROTA_OBTER_COMUNIDADE_PICO_YAML
        .replace("{pico_id}", "br_mg_serra_do_cipo")
        .replace(/^\//, "");

      const objLic = amb.r2Fake.obterObjeto("aresta-dinamico", chaveLicenca);
      assert.ok(objLic);
      assert.equal(objLic.contentType, "text/plain; charset=utf-8");

      const objComBin = amb.r2Fake.obterObjeto("aresta-dinamico", chaveComBin);
      assert.ok(objComBin);
      const comDec = decodificarComunidadePico(objComBin.corpo);
      assert.equal(comDec.pico_id, "br_mg_serra_do_cipo");
      assert.equal(comDec.escaladas.length, 1);
      assert.equal(comDec.escaladas[0].votos_grau[0].delta_grau, 0);
      assert.equal(comDec.escaladas[0].comentarios[0].autor_nome_publico, "Alice Atual");

      const objComYaml = amb.r2Fake.obterObjeto("aresta-dinamico", chaveComYaml);
      assert.ok(objComYaml);
      assert.equal(objComYaml.contentType, "application/yaml; charset=utf-8");

      const indiceDec = decodificarIndiceDinamico(
        amb.r2Fake.obterObjeto("aresta-dinamico", "v1/indice.binarypb")!.corpo,
      );
      const arqComunidade = indiceDec.resumos_picos[0].arquivos.find(
        (a) => a.tipo === TipoArtefatoDinamico_Enum.COMUNIDADE,
      );
      assert.ok(arqComunidade);
      assert.equal(arqComunidade!.caminho_relativo, chaveComBin);
      assert.equal(arqComunidade!.checksum_sha256.length, 64);

      const idxIndice = amb.ordemOperacoes.indexOf("indice_r2");
      const idxEstado = amb.ordemOperacoes.indexOf("salvar_estado");
      const idxDelete = amb.ordemOperacoes.indexOf("delete_pendentes");
      assert.ok(idxIndice >= 0 && idxEstado > idxIndice && idxDelete > idxEstado);
      assert.equal(amb.deletesPendentes.length, 1);
      assert.ok(amb.deletesPendentes[0].includes("pico_id=eq.br_mg_serra_do_cipo"));
      assert.ok(
        amb.deletesPendentes[0].includes("marcado_em=lte.2026-12-22T06%3A01%3A00.000Z"),
      );

      // Tick 2: sem pendências nem mudança na licença -> LICENCA.txt não republicada e COMUNIDADE preservada no índice
      amb.definirRelogio("2026-12-22T06:13:00.000Z");
      const r2 = await amb.executar();
      assert.equal(r2.status, 200);
      const j2 = await r2.json();
      assert.equal(j2.licenca_dinamico_publicada, false);
      assert.equal(j2.comunidade_picos_processados, 0);
      const indiceDec2 = decodificarIndiceDinamico(
        amb.r2Fake.obterObjeto("aresta-dinamico", "v1/indice.binarypb")!.corpo,
      );
      assert.ok(
        indiceDec2.resumos_picos[0].arquivos.some(
          (a) => a.tipo === TipoArtefatoDinamico_Enum.COMUNIDADE,
        ),
      );
    } finally {
      amb.encerrar();
    }
  },
);

test(
  "index (PEA-0037): preserva picos_comunidade_pendentes quando a publicação de v1/indice.binarypb falha",
  async () => {
    const amb = await criarAmbienteIntegracaoPea0037();
    try {
      amb.r2Fake.falharNaChave("v1/indice.binarypb", "R2 503");
      const r1 = await amb.executar();
      assert.equal(r1.status, 200);
      const j1 = await r1.json();
      assert.equal(j1.comunidade_picos_publicados, 1);
      assert.equal(j1.saude_fontes.publicacao_r2_dinamico.status, "falha");
      assert.equal(amb.deletesPendentes.length, 0);
    } finally {
      amb.encerrar();
    }
  },
);

test(
  "index (PEA-0037): isola falhas em LICENCA.txt, listagem de pendentes e limpeza pós-commit reportando ao Sentry",
  async () => {
    const amb = await criarAmbienteIntegracaoPea0037();
    try {
      amb.r2Fake.falharNaChave(
        ROTA_OBTER_LICENCA_DINAMICO.replace(/^\//, ""),
        "R2 503 licenca",
      );
      amb.definirFalhaListarPendentes(true);
      const r1 = await amb.executar();
      assert.equal(r1.status, 200);
      const j1 = await r1.json();
      assert.equal(j1.licenca_dinamico_publicada, false);
      assert.equal(j1.comunidade_falhas, 1);
      assert.ok(
        amb.sentryFake.eventos.some((e) =>
          e.fingerprint?.includes("publicador-comunidade-licenca-erro")
        ),
      );
      assert.ok(
        amb.sentryFake.eventos.some((e) =>
          e.fingerprint?.includes("publicador-comunidade-lista-pendentes-erro")
        ),
      );

      amb.r2Fake.limparFalhas();
      amb.definirFalhaListarPendentes(false);
      amb.definirFalhaDeletarPendentes(true);
      amb.definirRelogio("2026-12-22T06:13:00.000Z");
      const r2 = await amb.executar();
      assert.equal(r2.status, 200);
      assert.ok(
        amb.sentryFake.eventos.some((e) =>
          e.fingerprint?.includes("publicador-comunidade-limpar-fila-erro")
        ),
      );
    } finally {
      amb.encerrar();
    }
  },
);

test(
  "index: sanitiza ruído -0.02 e anomalia grosseira -999 na fronteira pública preservando dado bruto no Data Lake e reportando warning deduplicado ao Sentry",
  async () => {
    const amb = await criarAmbienteIntegracaoPea0035({
      chuvaOpenMeteoPorHora: (i) => {
        if (i < 6) return -0.02;
        if (i === 6) return -999;
        return 0.0;
      },
    });
    try {
      const r1 = await amb.executar();
      assert.equal(r1.status, 200);

      // R2 público: previsão saneada (0 nos 6 primeiros, NaN no -999) e índice sem chuva negativa
      const prevDec = decodificarPrevisaoPicoDetalhada(
        amb.r2Fake.obterObjeto(
          "aresta-dinamico",
          "v1/picos/br_mg_serra_do_cipo/previsao.binarypb",
        )!.corpo,
      );
      assert.deepEqual(prevDec.series[0].chuva_mm.slice(0, 6), [0, 0, 0, 0, 0, 0]);
      assert.ok(Number.isNaN(prevDec.series[0].chuva_mm[6]));
      assert.equal(prevDec.series[0].chuva_mm[7], 0);

      const idxDec = decodificarIndiceDinamico(
        amb.r2Fake.obterObjeto("aresta-dinamico", "v1/indice.binarypb")!.corpo,
      );
      const d0 = idxDec.resumos_picos[0].dias_previsao[0];
      assert.equal(d0.chuva_min_mm, 0);
      assert.equal(d0.chuva_mediana_mm, 0);
      assert.equal(d0.chuva_max_mm, 0);

      // Data Lake privado: preserva os valores brutos originais intactos
      const chamadasBufHoje = amb.bufferPorData.get("2026-12-22") ?? [];
      const rodadasHoje = chamadasBufHoje.flatMap((c) =>
        c.p_rodadas as Array<{
          fonte_id: string;
          previsoes_por_pico: Record<string, { chuva_mm?: (number | null)[] }>;
        }>
      );
      const rodadaIfs = rodadasHoje.find((r) => r.fonte_id === "open_meteo_ecmwf_ifs")!;
      assert.deepEqual(
        rodadaIfs.previsoes_por_pico.br_mg_serra_do_cipo.chuva_mm?.slice(0, 8),
        [-0.02, -0.02, -0.02, -0.02, -0.02, -0.02, -999, 0],
      );

      // Sentry: exatamente 1 warning deduplicado para a anomalia grosseira -999
      const alertasAnomalia = amb.sentryFake.eventos.filter((e) =>
        e.fingerprint?.[0] === "clima-anomalia-fisica-fonte"
      );
      assert.equal(alertasAnomalia.length, 1);
      assert.equal(alertasAnomalia[0].nivel, "warning");
      assert.deepEqual(alertasAnomalia[0].fingerprint, [
        "clima-anomalia-fisica-fonte",
        "open_meteo_ecmwf_ifs",
        "chuva_mm",
      ]);
    } finally {
      await amb.encerrar();
    }
  },
);

test(
  "index: guarda pré-publicação bloqueia escrita R2 e reporta ao Sentry em violação de contrato de PrevisaoPicoDetalhada ou IndiceDinamico",
  async () => {
    const amb = await criarAmbienteIntegracaoPea0035();
    try {
      // Estado com alerta INMET corrompido (evento vazio) -> bloqueia publicação de previsao.binarypb e reporta ao Sentry
      amb.definirEstadoOrq({
        chave: "principal",
        ultima_atualizacao_por_fonte: {},
        ultimo_quadro_pardig_utc: null,
        ultima_data_arquivada_utc: null,
        backoff_por_fonte: {},
        saude_fontes: {},
        cache_met_norway_por_pico: {},
        cache_estado_tempo_real: {},
        estado_picos: {
          br_mg_serra_do_cipo: {
            checksum_sha256_previsao_publicado: "",
            atualizado_em: "",
            alertas_atualizados_em: "2026-12-22T06:00:00Z",
            series_por_fonte: {},
            alertas_inmet: [
              {
                id_aviso: "aviso-1",
                nivel: 2,
                evento: "",
                inicio_utc: "2026-12-22T00:00:00Z",
                fim_utc: "2026-12-23T00:00:00Z",
                descricao: "",
                riscos: [],
              },
            ],
          },
        },
      });
      // Pula inmet_avisos para manter o alerta corrompido no estado
      (amb.lerEstado().ultima_atualizacao_por_fonte as Record<string, string>).inmet_avisos =
        "2026-12-22T06:00:00.000Z";

      const r1 = await amb.executar();
      assert.equal(r1.status, 200);
      const j1 = await r1.json();
      assert.equal(j1.saude_fontes.publicacao_r2_dinamico.status, "parcial");
      assert.equal(
        amb.r2Fake.obterObjeto(
          "aresta-dinamico",
          "v1/picos/br_mg_serra_do_cipo/previsao.binarypb",
        ),
        undefined,
      );
      assert.ok(
        amb.sentryFake.eventos.some((e) =>
          e.fingerprint?.[0] === "publicacao-r2-previsao-pico-erro"
        ),
      );

      // Estado com checksum comunitário inválido -> guarda bloqueia escrita de v1/indice.binarypb preservando o anterior no R2
      const indiceValidoAnterior = amb.r2Fake.obterObjeto(
        "aresta-dinamico",
        "v1/indice.binarypb",
      )!.corpo;
      const estadoCorrompido = amb.lerEstado();
      (
        estadoCorrompido.estado_picos as Record<
          string,
          { checksum_sha256_comunidade_publicado?: string; alertas_inmet: unknown[] }
        >
      ).br_mg_serra_do_cipo.checksum_sha256_comunidade_publicado = "sha-corrompido";
      (
        estadoCorrompido.estado_picos as Record<
          string,
          { alertas_inmet: unknown[] }
        >
      ).br_mg_serra_do_cipo.alertas_inmet = [];
      amb.definirRelogio("2026-12-22T06:13:00.000Z");

      const r2 = await amb.executar();
      assert.equal(r2.status, 200);
      const j2 = await r2.json();
      assert.equal(j2.saude_fontes.publicacao_r2_dinamico.status, "falha");
      assert.deepEqual(
        amb.r2Fake.obterObjeto("aresta-dinamico", "v1/indice.binarypb")!.corpo,
        indiceValidoAnterior,
      );
    } finally {
      await amb.encerrar();
    }
  },
);
