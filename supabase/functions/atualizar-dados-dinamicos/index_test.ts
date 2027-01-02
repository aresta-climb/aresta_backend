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
  type CatalogoPontosDiaR2,
  type MicroArquivoAvisosInmetR2,
  type MicroArquivoRadarCalibracaoR2,
  type MicroArquivoTempoRealR2,
  ROTA_OBTER_COMUNIDADE_PICO,
  ROTA_OBTER_COMUNIDADE_PICO_YAML,
  ROTA_OBTER_ESTADO_CONSENSO_META,
  ROTA_OBTER_ESTADO_CONSENSO_SEM_WN3_META,
  ROTA_OBTER_INDICE_DINAMICO,
  ROTA_OBTER_INDICE_DINAMICO_SEM_WN3,
  ROTA_OBTER_LICENCA_DINAMICO,
  type SnapshotCadastroCemadenR2,
} from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import { ROTA_LISTAR_INTERACOES_COMUNIDADE } from "../../../aresta_api/openapi/generated/ts/interacoes_comunidade.ts";
import {
  type RequisicaoIngestaoSaudeClima,
  ROTA_INGERIR_SAUDE_CLIMA,
} from "../../../aresta_api/openapi/generated/ts/painel.ts";
import { ROTA_CONSULTAR_PERFIS } from "../../../aresta_api/openapi/generated/ts/perfil.ts";
import {
  codificarEstadoConsensoClima,
  decodificarComunidadePico,
  decodificarIndiceDinamico,
  type EstadoConsensoClima,
  NivelAlertaInmet_Enum,
  StatusSaudeFonteDinamica_Enum,
  TipoArtefatoDinamico_Enum,
} from "../../../aresta_api/proto/generated/ts/dinamico.ts";
import { RelatorSentryFake } from "../compartilhado/relator_sentry_fake.ts";
import { RelatorSentryCronsFake } from "../compartilhado/sentry_crons_fake.ts";
import {
  type PontoCalibracaoPrivado,
  ROTA_CACHE_CADASTRO_CEMADEN,
  ROTA_ESTADO_ORQUESTRADOR_CLIMA,
  ROTA_PONTOS_CALIBRACAO_PRIVADOS,
  ROTA_RPC_AUDITAR_SAUDE_INFRA_CLIMA,
  ROTA_RPC_SALVAR_ESTADO_ORQUESTRADOR,
} from "./cliente_estado_orquestrador.ts";
import {
  deduplicarPontosPorGrade,
  GRADES_CATALOGO_DATALAKE_V2,
} from "./grade_celulas_clima.ts";
import {
  criarManipuladorAtualizarDadosDinamicos,
  deveReportarMotivoBeforeUnload,
} from "./index.ts";
import { calcularHashCatalogoViario } from "./malha_viaria_osm.ts";
import { UFS_BRASIL_27 } from "./pluviometros_cemaden.ts";
import { ROTA_PICOS_COMUNIDADE_PENDENTES } from "./publicador_comunidade_dinamico.ts";
import { PublicadorR2Fake } from "./publicador_r2_fake.ts";

const CHAVE_INDICE = ROTA_OBTER_INDICE_DINAMICO.replace(/^\/+/, "");
const CHAVE_INDICE_SEM_WN3 = ROTA_OBTER_INDICE_DINAMICO_SEM_WN3.replace(/^\/+/, "");
const CHAVE_META_CONSENSO = ROTA_OBTER_ESTADO_CONSENSO_META.replace(/^\/+/, "");
const CHAVE_META_CONSENSO_SEM_WN3 = ROTA_OBTER_ESTADO_CONSENSO_SEM_WN3_META.replace(/^\/+/, "");
const CACHE_CONTROL_ESPERADO = "public, max-age=60, stale-while-revalidate=300";

function fecharServidor(servidor: http.Server): void {
  servidor.closeAllConnections?.();
  servidor.close();
}

async function descomprimirJsonGzip<T>(bytes: Uint8Array): Promise<T> {
  const buf = await new Response(
    new Blob([new Uint8Array(bytes)])
      .stream()
      .pipeThrough(new DecompressionStream("gzip")),
  ).arrayBuffer();
  return JSON.parse(new TextDecoder().decode(buf)) as T;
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
    blocos.push(
      (2 << 3) | 2,
      ...codificarVarint(BigInt(resumo.length)),
      ...resumo,
    );
  }
  return new Uint8Array(blocos);
}

function construirIndiceBinaryPbPicoUnico(): Uint8Array {
  return construirIndiceBinaryPb([
    { id: "br_mg_serra_do_cipo", latE7: -193400000, lonE7: -436200000 },
  ]);
}

function criarEstadoConsensoReal(opcoes: {
  incluiWn3: boolean;
  geradoEm: string;
}): EstadoConsensoClima {
  const prefixo = opcoes.incluiWn3
    ? "v2/consenso/shards"
    : "v2/consenso/sem_wn3/shards";
  // Somente pilares reais de PILARES_NWP_CONSENSO produzidos por aresta_pipelines
  const saudePilares = [
    {
      fonte_id: "ecmwf_ifs",
      status: StatusSaudeFonteDinamica_Enum.OK,
      verificado_em: opcoes.geradoEm,
      ultima_coleta_valida_em: "2026-12-26T12:00:00Z",
      detalhe: "rodada 06Z",
    },
    {
      fonte_id: "ncep_gfs013",
      status: StatusSaudeFonteDinamica_Enum.OK,
      verificado_em: opcoes.geradoEm,
      ultima_coleta_valida_em: "2026-12-26T12:00:00Z",
      detalhe: "rodada 06Z",
    },
    {
      fonte_id: "ncep_aigfs025",
      status: StatusSaudeFonteDinamica_Enum.OK,
      verificado_em: opcoes.geradoEm,
      ultima_coleta_valida_em: "2026-12-26T12:00:00Z",
      detalhe: "rodada 06Z",
    },
  ];
  if (opcoes.incluiWn3) {
    saudePilares.unshift({
      fonte_id: "weathernext_3",
      status: StatusSaudeFonteDinamica_Enum.OK,
      verificado_em: opcoes.geradoEm,
      ultima_coleta_valida_em: "2026-12-26T06:00:00Z",
      detalhe: "rodada 06Z",
    });
  }
  return {
    gerado_em: opcoes.geradoEm,
    data_inicial_local: "2026-12-26",
    inclui_weathernext_3: opcoes.incluiWn3,
    degradado: false,
    total_pilares_ativos: saudePilares.length,
    fontes_ausentes: [],
    saude_fontes: saudePilares,
    shards: [
      {
        shard_id: 0,
        caminho_relativo_versionado: `${prefixo}/s00.binarypb?v=${"a".repeat(64)}`,
      },
    ],
    resumos_picos: [
      {
        croqui_uid: "CROQUI_CUME_01",
        shard_id: 0,
        chuva_passada_24h_mm: 2.4,
        chuva_passada_72h_mm: Number.NaN,
        dias: [
          {
            prob_chuva_2mm: 0.35,
            chuva_mm: 1.5,
            prob_raio_25km_n2: Number.NaN,
            temp_min_c: Number.NaN,
            temp_max_c: Number.NaN,
          },
        ],
      },
    ],
  };
}

async function gerarPngRgba256(
  r = 0,
  g = 0,
  b = 0,
  a = 0,
): Promise<Uint8Array> {
  const bruto = new Uint8Array(256 * (1 + 256 * 4));
  let pos = 0;
  for (let y = 0; y < 256; y++) {
    bruto[pos++] = 0;
    for (let x = 0; x < 256; x++) {
      bruto[pos++] = r;
      bruto[pos++] = g;
      bruto[pos++] = b;
      bruto[pos++] = a;
    }
  }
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

function lerCorpoHttp(req: http.IncomingMessage): Promise<string> {
  return new Promise<string>((resolve) => {
    const pedacos: Uint8Array[] = [];
    req.on("data", (c) => pedacos.push(c));
    req.on("end", () => resolve(Buffer.concat(pedacos).toString("utf-8")));
  });
}

function servirPaginadoRange<T>(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  itens: ReadonlyArray<T>,
): void {
  const range = String(req.headers["range"] ?? "0-999");
  const [iniStr, fimStr] = range.split("-");
  const ini = Number(iniStr) || 0;
  const fim = Number(fimStr) || 999;
  const fatia = itens.slice(ini, fim + 1);
  const status = fatia.length === fim - ini + 1 && ini + fatia.length < itens.length
    ? 206
    : 200;
  res.setHeader("connection", "close");
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(fatia));
}

test(
  "index (atualizar-dados-dinamicos): valida método/credenciais (Fail-Fast R2 com Sentry+Crons) e reporta aborto fatal HTTP 502 com Authorization sanitizado",
  async () => {
    const sentryFake = new RelatorSentryFake();
    const cronsFake = new RelatorSentryCronsFake();
    const servidor = http.createServer((_req, res) => {
      res.setHeader("connection", "close");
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

      const r500R2 = await handlerSemR2(
        new Request(`${base}/sync`, {
          method: "POST",
          headers: { Authorization: "Bearer segredo-cron" },
        }),
      );
      assert.equal(r500R2.status, 500);
      assert.equal(sentryFake.eventos.length, 1);
      assert.equal(cronsFake.checkIns.at(-1)?.status, "error");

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
      fecharServidor(servidor);
    }
  },
);

test(
  "index (PMA-0068 E2E completo): publica v1/indice.{binarypb,yaml} e v1/sem_wn3/indice.binarypb com consenso ONNX, poda chaves migradas, preserva catálogos v2, embute alertas INMET e garante zero vazamento privado",
  async () => {
    const sentryFake = new RelatorSentryFake();
    const cronsFake = new RelatorSentryCronsFake();
    const r2Fake = new PublicadorR2Fake();
    const pngSeco = await gerarPngRgba256(0, 0, 0, 0);
    const pngChuvaForte = await gerarPngRgba256(220, 40, 20, 220);

    const picosPublicos = [
      { id: "br_mg_cume", latE7: -193000000, lonE7: -435500000, latitude: -19.3, longitude: -43.55 },
      { id: "br_mg_vale", latE7: -193100000, lonE7: -435400000, latitude: -19.31, longitude: -43.54 },
    ];
    const indiceBytes = construirIndiceBinaryPb(picosPublicos);
    const hashViario = calcularHashCatalogoViario(picosPublicos);

    // Pré-popula manifestos de consenso ONNX produzidos por aresta_pipelines
    await r2Fake.publicarObjeto({
      bucket: "aresta-dinamico",
      chave: CHAVE_META_CONSENSO,
      corpo: codificarEstadoConsensoClima(
        criarEstadoConsensoReal({ incluiWn3: true, geradoEm: "2026-12-26T14:30:00Z" }),
      ),
      contentType: "application/x-protobuf",
    });
    await r2Fake.publicarObjeto({
      bucket: "aresta-dinamico",
      chave: CHAVE_META_CONSENSO_SEM_WN3,
      corpo: codificarEstadoConsensoClima(
        criarEstadoConsensoReal({ incluiWn3: false, geradoEm: "2026-12-26T14:30:00Z" }),
      ),
      contentType: "application/x-protobuf",
    });

    const SENTINELA_ID = "cal_residencia_sentinela_xyz";
    const SENTINELA_ROTULO = "Casa Secreta Sentinela 999";
    const pontosPrivados: PontoCalibracaoPrivado[] = [
      {
        ponto_id: "cal_cemaden_bh",
        rotulo: "CEMADEN Pampulha",
        tipo: "estacao_cemaden",
        uf: "MG",
        latitude: -19.305,
        longitude: -43.545,
        altitude_m: 850,
        estacao_cemaden_id: 3064,
        estacao_inmet_codigo: null,
        ativo: true,
      },
      {
        ponto_id: SENTINELA_ID,
        rotulo: SENTINELA_ROTULO,
        tipo: "residencia_camera",
        uf: "AM",
        latitude: -3.1,
        longitude: -60.0,
        altitude_m: 92,
        estacao_cemaden_id: null,
        estacao_inmet_codigo: null,
        ativo: true,
      },
    ];

    // Estado inicial contendo chaves legadas de fontes migradas para provar a poda automática
    let estadoOrq: Record<string, unknown> = {
      chave: "principal",
      ultima_atualizacao_por_fonte: {
        open_meteo_gfs: "2026-12-26T10:00:00Z",
        pardig: "2026-12-26T12:00:00Z",
        met_norway: "2026-12-26T12:00:00Z",
      },
      ultimo_quadro_pardig_utc: "2026-12-26T14:00:00Z",
      ultima_data_arquivada_utc: "2026-12-25",
      backoff_por_fonte: {
        open_meteo_gem: { falhas_consecutivas: 2, proximo_retry_em: "2026-12-26T16:00:00Z", ultimo_erro: "429" },
      },
      saude_fontes: {
        pardig: { status: "falha", verificado_em: "2026-12-26T12:00:00Z", detalhe: "legado" },
        open_meteo_gfs: { status: "ok", verificado_em: "2026-12-26T10:00:00Z", detalhe: "legado" },
      },
      cache_met_norway_por_pico: { "g0.09:-19.350,-43.560": { expires_em: "2026-12-26T15:00:00Z" } },
      cache_estado_tempo_real: {},
      estado_picos: {},
    };

    const leiturasCemadenUfs = new Set<string>();
    const ingestaoPainelRecebidas: Array<{ auth: string; payload: RequisicaoIngestaoSaudeClima }> = [];
    const payloadsRpcSalvar: Array<Record<string, unknown>> = [];

    const servidor = http.createServer(async (req, res) => {
      res.setHeader("connection", "close");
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
        json([estadoOrq]);
        return;
      }
      if (u.pathname === ROTA_RPC_SALVAR_ESTADO_ORQUESTRADOR) {
        const p = JSON.parse(await lerCorpoHttp(req)) as Record<string, unknown>;
        payloadsRpcSalvar.push(p);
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
      if (u.pathname === ROTA_PONTOS_CALIBRACAO_PRIVADOS) {
        servirPaginadoRange(req, res, pontosPrivados);
        return;
      }
      if (u.pathname === ROTA_CONSULTAR_SNAPSHOTS_ALTIMETRIA_PICOS) {
        json([{
          altimetria_por_pico: {
            br_mg_cume: { altitude_pico_m: 1400, grade_dem_m: [1400] },
            br_mg_vale: { altitude_pico_m: 600, grade_dem_m: [600] },
          },
        }]);
        return;
      }
      if (u.pathname === ROTA_CONSULTAR_SNAPSHOTS_MALHA_VIARIA_PICOS) {
        json([{ versao_hash: hashViario }]);
        return;
      }
      if (
        u.pathname === ROTA_CACHE_CADASTRO_CEMADEN ||
        u.pathname === ROTA_CONSULTAR_HISTORICO_CHUVA_PICOS ||
        u.pathname === ROTA_PICOS_COMUNIDADE_PENDENTES
      ) {
        json([]);
        return;
      }
      if (u.pathname === ROTA_RPC_AUDITAR_SAUDE_INFRA_CLIMA) {
        json({
          tamanho_banco_bytes: 5_000_000,
          maior_id_http_response: 1,
          falhas_http: [],
          maior_runid_cron: 1,
          falhas_cron: [],
        });
        return;
      }
      if (u.pathname.startsWith("/rest/v1/rpc/")) {
        await lerCorpoHttp(req);
        res.writeHead(204).end();
        return;
      }
      if (u.pathname === "/cemaden/cadastro.json") {
        res.writeHead(200).end(
          "estacoes(" +
            JSON.stringify([{
              estacao: [
                {
                  idestacao: 3064,
                  codestacao: "310620001A",
                  uf: "MG",
                  cidade: "BELO HORIZONTE",
                  nomeestacao: "Pampulha",
                  latitude: -19.305,
                  longitude: -43.545,
                  idtipoestacao: 1,
                  tipoestacao: "Pluviométrica",
                  status: 0,
                },
              ],
            }]) +
            ");",
        );
        return;
      }
      if (u.pathname === "/cemaden/leituras.php") {
        const uf = u.searchParams.get("uf") ?? "";
        leiturasCemadenUfs.add(uf);
        json(
          uf === "MG"
            ? [{
              idestacao: 3064,
              uf: "MG",
              cidade: "BELO HORIZONTE",
              nomeestacao: "Pampulha",
              ultimovalor: 0.4,
              acc1hr: 1.2,
              acc3hr: 2.4,
              acc6hr: 3.6,
              acc12hr: 4.8,
              acc24hr: 10.0,
              acc48hr: 14.0,
              acc72hr: 18.0,
              acc96hr: null,
              datahoraUltimovalor: "26/12/26 14:50",
            }]
            : [],
        );
        return;
      }
      if (u.pathname === "/public/weather-maps.json") {
        json({
          host: base,
          radar: {
            past: [
              { time: 1798290000, path: "/v2/radar/ant" },
              { time: 1798291200, path: "/v2/radar/atu" },
            ],
          },
        });
        return;
      }
      if (u.pathname.startsWith("/v2/coverage/")) {
        res.writeHead(200, { "content-type": "image/png" }).end(pngSeco);
        return;
      }
      if (u.pathname.startsWith("/v2/radar/")) {
        const ehManaus = u.pathname.includes("/7/42/");
        res.writeHead(200, { "content-type": "image/png" }).end(
          ehManaus ? pngChuvaForte : pngSeco,
        );
        return;
      }
      if (u.pathname.startsWith("/firms/")) {
        res.writeHead(200, { "content-type": "text/csv" }).end(
          "latitude,longitude,frp,confidence,satellite\n-19.12,-43.35,14.2,high,N20\n",
        );
        return;
      }
      if (u.pathname === "/inmet/avisos") {
        json({
          hoje: [
            {
              id: 1,
              id_aviso: 777,
              id_sequencia: 1,
              encerrado: false,
              inicio: "2026-12-26 12:00",
              fim: "2026-12-26 23:59",
              descricao: "Chuvas Intensas",
              severidade: "Perigo",
              riscos: ["Risco de alagamento"],
              instrucoes: ["Evite áreas abertas"],
              poligono: JSON.stringify({
                type: "Polygon",
                coordinates: [[[-44, -20], [-43, -20], [-43, -19], [-44, -19], [-44, -20]]],
              }),
            },
          ],
        });
        return;
      }
      if (u.pathname === ROTA_INGERIR_SAUDE_CLIMA && req.method === "POST") {
        ingestaoPainelRecebidas.push({
          auth: String(req.headers["authorization"] ?? ""),
          payload: JSON.parse(await lerCorpoHttp(req)) as RequisicaoIngestaoSaudeClima,
        });
        json({ aceito: true }, 201);
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      let relogioAtual = new Date("2026-12-26T14:53:00.000Z");
      const vars: Record<string, string> = {
        SUPABASE_URL: base,
        SUPABASE_SERVICE_ROLE_KEY: "sr",
        ARESTA_SERVING_INDICE_URL: `${base}/v4/indice.binarypb`,
        NASA_FIRMS_MAP_KEY: "chave-firms-ok",
        SENTRY_DSN: "https://pub@o1.ingest.sentry.io/777",
        PAINEL_INGESTAO_URL: base,
        PAINEL_INGESTAO_CLIMA_TOKEN: "tok-ingestao-clima-e2e",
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
          urlCemadenCadastroJsonp: `${base}/cemaden/cadastro.json`,
          urlCemadenLeiturasUfBase: `${base}/cemaden/leituras.php`,
          urlAlertasInmet: `${base}/inmet/avisos`,
        })(
          new Request(`${base}/sync`, {
            method: "POST",
            headers: { Authorization: "Bearer sr" },
          }),
        );

      const r1 = await executar();
      assert.equal(r1.status, 200);
      const j1 = await r1.json();
      assert.equal(j1.sucesso, true);

      // 1. Ambos os índices publicados com Cache-Control unificado (max-age=60, stale-while-revalidate=300) e ZERO previsao.binarypb
      const objIdx = r2Fake.obterObjeto("aresta-dinamico", CHAVE_INDICE)!;
      const objIdxYaml = r2Fake.obterObjeto("aresta-dinamico", "v1/indice.yaml")!;
      const objIdxSemWn3 = r2Fake.obterObjeto("aresta-dinamico", CHAVE_INDICE_SEM_WN3)!;
      assert.ok(objIdx && objIdxYaml && objIdxSemWn3);
      assert.equal(objIdx.cacheControl, CACHE_CONTROL_ESPERADO);
      assert.equal(objIdxYaml.cacheControl, CACHE_CONTROL_ESPERADO);
      assert.equal(objIdxSemWn3.cacheControl, CACHE_CONTROL_ESPERADO);
      assert.equal(
        r2Fake.publicacoes.some((p) => p.chave.includes("/previsao.")),
        false,
      );

      // 2. Conteúdo de v1/indice.binarypb (com_wn3) e v1/sem_wn3/indice.binarypb (sem_wn3)
      const decComWn3 = decodificarIndiceDinamico(objIdx.corpo);
      const decSemWn3 = decodificarIndiceDinamico(objIdxSemWn3.corpo);
      assert.equal(decComWn3.consenso_gerado_em, "2026-12-26T14:30:00Z");
      assert.equal(decComWn3.consenso_data_inicial_local, "2026-12-26");
      assert.equal(decComWn3.shards_consenso[0].caminho_relativo_versionado.startsWith("v2/consenso/shards/"), true);
      assert.equal(decComWn3.consensos_picos[0].croqui_uid, "CROQUI_CUME_01");
      assert.ok(Number.isNaN(decComWn3.consensos_picos[0].dias[0].prob_raio_25km_n2));
      assert.equal(decComWn3.saude_fontes.some((s) => s.fonte_id === "weathernext_3"), true);

      assert.equal(decSemWn3.shards_consenso[0].caminho_relativo_versionado.startsWith("v2/consenso/sem_wn3/shards/"), true);
      assert.equal(decSemWn3.saude_fontes.some((s) => s.fonte_id === "weathernext_3"), false);
      assert.equal(decSemWn3.saude_fontes.some((s) => s.fonte_id === "ecmwf_ifs"), true);

      // Alertas INMET embutidos diretamente em ResumoDinamicoPico
      const resumoCume = decComWn3.resumos_picos.find((r) => r.pico_id === "br_mg_cume")!;
      assert.equal(resumoCume.alerta_inmet_maximo, NivelAlertaInmet_Enum.PERIGO);
      assert.equal(resumoCume.alertas_inmet.length, 1);
      assert.equal(resumoCume.alertas_inmet[0].id_aviso, "777");

      // 3. Poda de chaves migradas em estado_orquestrador_clima + ponteiros zerados + cursor consenso persistido
      const ultimoPayloadRpcSalvar = payloadsRpcSalvar[payloadsRpcSalvar.length - 1];
      assert.ok(ultimoPayloadRpcSalvar);
      assert.equal(ultimoPayloadRpcSalvar.p_ultimo_quadro_pardig_utc, null);
      assert.deepEqual(ultimoPayloadRpcSalvar.p_cache_met_norway_por_pico, {});
      const ultimas = ultimoPayloadRpcSalvar.p_ultima_atualizacao_por_fonte as Record<string, string>;
      assert.equal("open_meteo_gfs" in ultimas, false);
      assert.equal("pardig" in ultimas, false);
      assert.equal("met_norway" in ultimas, false);
      const backoffs = ultimoPayloadRpcSalvar.p_backoff_por_fonte as Record<string, unknown>;
      assert.equal("open_meteo_gem" in backoffs, false);
      const saudeSalva = ultimoPayloadRpcSalvar.p_saude_fontes as Record<string, unknown>;
      assert.equal("pardig" in saudeSalva, false);
      assert.equal("open_meteo_gfs" in saudeSalva, false);
      const cacheTr = ultimoPayloadRpcSalvar.p_cache_estado_tempo_real as Record<string, unknown>;
      assert.equal(cacheTr.ultimo_consenso_gerado_em, "2026-12-26T14:30:00Z");
      assert.equal(cacheTr.ultimo_consenso_sem_wn3_gerado_em, "2026-12-26T14:30:00Z");

      // 4. Data Lake v2: CEMADEN 27 UFs, cadastro, tempo_real, radar_calibracao, avisos INMET e catálogos com celulas_por_fonte intactos!
      assert.deepEqual([...leiturasCemadenUfs].sort(), [...UFS_BRASIL_27]);
      const decCad = await descomprimirJsonGzip<SnapshotCadastroCemadenR2>(
        r2Fake.obterObjeto("aresta-clima-historico", "v2/observacoes/cemaden_cadastro/ano=2026/mes=12/dia=26/cadastro_2026-12-26.json.gz")!.corpo,
      );
      assert.equal(decCad.total_estacoes, 1);

      const decTr = await descomprimirJsonGzip<MicroArquivoTempoRealR2>(
        r2Fake.obterObjeto("aresta-clima-historico", "v2/observacoes/tempo_real/ano=2026/mes=12/dia=26/tempo_real_20261226T145300Z.json.gz")!.corpo,
      );
      assert.deepEqual(decTr.cemaden_nacional.idestacao, [3064]);
      assert.equal(decTr.bolhas_incendio_resumo?.total_focos, 1);
      assert.equal(decTr.radar_por_pico[SENTINELA_ID], undefined);

      const decRadCal = await descomprimirJsonGzip<MicroArquivoRadarCalibracaoR2>(
        r2Fake.obterObjeto("aresta-clima-historico", "v2/calibracao/observacoes/tempo_real/ano=2026/mes=12/dia=26/radar_20261226T145300Z.json.gz")!.corpo,
      );
      assert.equal(decRadCal.radar_por_ponto[SENTINELA_ID].coberto, true);

      const decCatCal = await descomprimirJsonGzip<CatalogoPontosDiaR2>(
        r2Fake.obterObjeto("aresta-clima-historico", "v2/calibracao/catalogo/ano=2026/mes=12/dia=26/catalogo_calibracao_2026-12-26.json.gz")!.corpo,
      );
      const ptBh = decCatCal.pontos.find((p) => p.id === "cal_cemaden_bh")!;
      const ptRes = decCatCal.pontos.find((p) => p.id === SENTINELA_ID)!;
      assert.equal(ptBh.escopo_por_fonte?.open_meteo_gfs, "publico");
      assert.equal(ptRes.escopo_por_fonte?.open_meteo_gfs, "calibracao");
      assert.ok(ptBh.celulas_por_fonte.weathernext_3);

      const decAvisos = await descomprimirJsonGzip<MicroArquivoAvisosInmetR2>(
        r2Fake.obterObjeto("aresta-clima-historico", "v2/observacoes/inmet_avisos/ano=2026/mes=12/dia=26/avisos_20261226T145300Z.json.gz")!.corpo,
      );
      assert.equal(decAvisos.hash_avisos.length, 64);

      // 5. Prova absoluta de privacidade: zero vazamento da residência sentinela em R2 público ou ingestão Painel
      const textosPublicos: string[] = [
        JSON.stringify(j1.saude_fontes),
        JSON.stringify(estadoOrq.estado_picos),
        JSON.stringify(ingestaoPainelRecebidas[0].payload),
      ];
      for (const pub of r2Fake.publicacoes) {
        if (pub.bucket === "aresta-dinamico") {
          textosPublicos.push(new TextDecoder().decode(pub.corpo));
        } else if (!pub.chave.startsWith("v2/calibracao/")) {
          textosPublicos.push(JSON.stringify(await descomprimirJsonGzip<unknown>(pub.corpo)));
        }
      }
      const tudoPublico = textosPublicos.join("\n");
      assert.ok(!tudoPublico.includes(SENTINELA_ID));
      assert.ok(!tudoPublico.includes(SENTINELA_ROTULO));

      // 6. Telemetria Painel: 4 fontes Edge Function + 3 pilares mapeados presentes (ecmwf_ifs, gfs, weathernext_3), sem fabricar pardig/met_norway/gem
      assert.equal(ingestaoPainelRecebidas.length, 1);
      assert.equal(ingestaoPainelRecebidas[0].auth, "Bearer tok-ingestao-clima-e2e");
      const fontesPainelT1 = ingestaoPainelRecebidas[0].payload.fontes;
      assert.equal(Object.keys(fontesPainelT1).length, 7);
      assert.equal(fontesPainelT1.open_meteo_ecmwf_ifs.coletou, true);
      assert.equal(fontesPainelT1.weathernext_3.coletou, true);
      assert.equal("pardig" in fontesPainelT1, false);
      assert.equal("met_norway" in fontesPainelT1, false);
      assert.equal("open_meteo_gem" in fontesPainelT1, false);

      // Tick 2 (mesmo consenso gerado_em, fora da janela de 58 min de incêndios): coletou: false nos pilares e zero escrita duplicada
      const totalAvisosAntes = r2Fake.publicacoes.filter((p) => p.chave.startsWith("v2/observacoes/inmet_avisos/")).length;
      const totalCatAntes = r2Fake.publicacoes.filter((p) => p.chave.includes("catalogo_")).length;
      relogioAtual = new Date("2026-12-26T15:33:00.000Z"); // 40 min depois
      const r2 = await executar();
      assert.equal(r2.status, 200);
      assert.equal(ingestaoPainelRecebidas.length, 2);
      assert.equal(ingestaoPainelRecebidas[1].payload.fontes.open_meteo_ecmwf_ifs.coletou, false);
      assert.equal(ingestaoPainelRecebidas[1].payload.fontes.nasa_firms_inpe.coletou, false);
      assert.equal(r2Fake.publicacoes.filter((p) => p.chave.startsWith("v2/observacoes/inmet_avisos/")).length, totalAvisosAntes);
      assert.equal(r2Fake.publicacoes.filter((p) => p.chave.includes("catalogo_")).length, totalCatAntes);
      const decTr2 = await descomprimirJsonGzip<MicroArquivoTempoRealR2>(
        r2Fake.obterObjeto("aresta-clima-historico", "v2/observacoes/tempo_real/ano=2026/mes=12/dia=26/tempo_real_20261226T153300Z.json.gz")!.corpo,
      );
      assert.equal(decTr2.bolhas_incendio_resumo, null);
    } finally {
      fecharServidor(servidor);
    }
  },
);

test(
  "index (PMA-0068 Bootstrap, 404 pós-bootstrap, corrupção e bloqueio de limpeza comunitária): protege borda e jamais copia com_wn3 em sem_wn3",
  async () => {
    const sentryFake = new RelatorSentryFake();
    const cronsFake = new RelatorSentryCronsFake();
    const r2Fake = new PublicadorR2Fake();
    const indiceBytes = construirIndiceBinaryPbPicoUnico();
    const hashViario = calcularHashCatalogoViario([
      { id: "br_mg_serra_do_cipo", latitude: -19.34, longitude: -43.62 },
    ]);

    // Somente com_wn3 existe inicialmente (sem_wn3 em 404 no bootstrap real)
    await r2Fake.publicarObjeto({
      bucket: "aresta-dinamico",
      chave: CHAVE_META_CONSENSO,
      corpo: codificarEstadoConsensoClima(
        criarEstadoConsensoReal({ incluiWn3: true, geradoEm: "2026-12-26T14:30:00Z" }),
      ),
      contentType: "application/x-protobuf",
    });

    let estadoOrq: Record<string, unknown> = {
      chave: "principal",
      ultima_atualizacao_por_fonte: {},
      ultimo_quadro_pardig_utc: null,
      ultima_data_arquivada_utc: "2026-12-25",
      backoff_por_fonte: {},
      saude_fontes: {},
      cache_met_norway_por_pico: {},
      cache_estado_tempo_real: {
        ultima_data_catalogo_calibracao_v2_utc: "2026-12-25",
        ultimo_hash_catalogo_calibracao_v2: "hash-calibracao-preservado",
      },
      estado_picos: {},
    };
    let pendentes = [{ pico_id: "br_mg_serra_do_cipo", marcado_em: "2026-12-26T14:00:00Z" }];
    let deletePendentesChamado = 0;
    const payloadsPainelCaos: RequisicaoIngestaoSaudeClima[] = [];

    const servidor = http.createServer(async (req, res) => {
      res.setHeader("connection", "close");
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
        json([estadoOrq]);
        return;
      }
      if (u.pathname === ROTA_PONTOS_CALIBRACAO_PRIVADOS) {
        res.writeHead(500).end("erro rls temporario");
        return;
      }
      if (u.pathname === ROTA_RPC_SALVAR_ESTADO_ORQUESTRADOR) {
        const p = JSON.parse(await lerCorpoHttp(req)) as Record<string, unknown>;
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
      if (u.pathname === ROTA_PICOS_COMUNIDADE_PENDENTES) {
        if (req.method === "GET") {
          json(pendentes);
          return;
        }
        if (req.method === "DELETE") {
          deletePendentesChamado++;
          pendentes = [];
          res.writeHead(204).end();
          return;
        }
      }
      if (u.pathname === ROTA_LISTAR_INTERACOES_COMUNIDADE || u.pathname === ROTA_CONSULTAR_PERFIS) {
        json([]);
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
      if (u.pathname === ROTA_CACHE_CADASTRO_CEMADEN || u.pathname === ROTA_CONSULTAR_HISTORICO_CHUVA_PICOS) {
        json([]);
        return;
      }
      if (u.pathname === ROTA_RPC_AUDITAR_SAUDE_INFRA_CLIMA) {
        json({ tamanho_banco_bytes: 1024, maior_id_http_response: 1, falhas_http: [] });
        return;
      }
      if (u.pathname.startsWith("/rest/v1/rpc/")) {
        await lerCorpoHttp(req);
        res.writeHead(200).end("0");
        return;
      }
      if (u.pathname === ROTA_INGERIR_SAUDE_CLIMA && req.method === "POST") {
        payloadsPainelCaos.push(
          JSON.parse(await lerCorpoHttp(req)) as RequisicaoIngestaoSaudeClima,
        );
        json({ aceito: true }, 201);
        return;
      }
      // Fontes externas em 503 para validar degradação limpa sem fabricar dados
      res.writeHead(503).end();
    });

    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      const vars: Record<string, string> = {
        SUPABASE_URL: base,
        SUPABASE_SERVICE_ROLE_KEY: "sr",
        ARESTA_SERVING_INDICE_URL: `${base}/v4/indice.binarypb`,
        NASA_FIRMS_MAP_KEY: "",
        SENTRY_DSN: "https://pub@o1.ingest.sentry.io/777",
        PAINEL_INGESTAO_URL: base,
        PAINEL_INGESTAO_CLIMA_TOKEN: "tok-caos-painel",
      };
      const rodar = (iso: string) =>
        criarManipuladorAtualizarDadosDinamicos({
          obterVariavelAmbiente: (k) => vars[k],
          relatorSentry: sentryFake,
          relatorSentryCrons: cronsFake,
          publicadorR2: r2Fake,
          relogio: () => new Date(iso),
          urlRainViewerMapas: `${base}/public/weather-maps.json`,
          urlBaseInpe: `${base}/inpe`,
          urlCemadenCadastroJsonp: `${base}/cemaden/cadastro.json`,
          urlCemadenLeiturasUfBase: `${base}/cemaden/leituras.php`,
          urlAlertasInmet: `${base}/inmet/avisos`,
        })(
          new Request(`${base}/sync`, {
            method: "POST",
            headers: { Authorization: "Bearer sr" },
          }),
        );

      // Tick 1 (bootstrap real para sem_wn3):
      // - Warning consenso-sem-wn3-ausente no Sentry
      // - v1/sem_wn3/indice.binarypb publicado com consenso VAZIO (jamais copia com_wn3!)
      // - Erro de leitura privada suprime v2/calibracao/* e preserva hash anterior
      const r1 = await rodar("2026-12-26T14:53:00.000Z");
      assert.equal(r1.status, 200);
      assert.ok(
        sentryFake.eventos.some((e) => e.fingerprint?.includes("consenso-sem-wn3-ausente")),
      );
      const decSemBoot = decodificarIndiceDinamico(
        r2Fake.obterObjeto("aresta-dinamico", CHAVE_INDICE_SEM_WN3)!.corpo,
      );
      assert.equal(decSemBoot.consenso_gerado_em, "");
      assert.deepEqual(decSemBoot.shards_consenso, []);
      assert.equal(
        r2Fake.publicacoes.filter((p) => p.chave.startsWith("v2/calibracao/")).length,
        0,
      );
      assert.equal(
        (estadoOrq.cache_estado_tempo_real as Record<string, unknown>).ultimo_hash_catalogo_calibracao_v2,
        "hash-calibracao-preservado",
      );
      const decTr = await descomprimirJsonGzip<MicroArquivoTempoRealR2>(
        r2Fake.obterObjeto("aresta-clima-historico", "v2/observacoes/tempo_real/ano=2026/mes=12/dia=26/tempo_real_20261226T145300Z.json.gz")!.corpo,
      );
      assert.deepEqual(decTr.cemaden_nacional.ufs_falhas, [...UFS_BRASIL_27]);
      assert.deepEqual(decTr.radar_por_pico, {});
      assert.equal(decTr.bolhas_incendio_resumo, null);

      const bytesIndiceValidoAnterior = new Uint8Array(
        r2Fake.obterObjeto("aresta-dinamico", CHAVE_INDICE)!.corpo,
      );

      // Tick 2 (404 pós-bootstrap em com_wn3 + corrupção em sem_wn3 + falha total Data Lake v2):
      // - NÃO sobrescreve v1/indice.binarypb nem v1/sem_wn3/indice.binarypb
      // - NÃO limpa picos_comunidade_pendentes
      // - Reporta ambos erros ao Sentry e registra falha total em publicacao_r2_dinamico e arquivamento_r2_historico
      sentryFake.limpar();
      await r2Fake.removerObjeto({ bucket: "aresta-dinamico", chave: CHAVE_META_CONSENSO });
      await r2Fake.publicarObjeto({
        bucket: "aresta-dinamico",
        chave: CHAVE_META_CONSENSO_SEM_WN3,
        corpo: new Uint8Array([0xff, 0xff, 0x01]), // protobuf inválido/corrompido
        contentType: "application/x-protobuf",
      });
      r2Fake.falharNaChave(
        "v2/observacoes/tempo_real/ano=2026/mes=12/dia=26/tempo_real_20261226T150300Z.json.gz",
        "R2 503 tempo_real",
      );
      pendentes = [{ pico_id: "br_mg_serra_do_cipo", marcado_em: "2026-12-26T15:00:00Z" }];
      deletePendentesChamado = 0;

      const r2 = await rodar("2026-12-26T15:03:00.000Z");
      assert.equal(r2.status, 200);
      const j2 = await r2.json();
      assert.equal(j2.saude_fontes.publicacao_r2_dinamico.status, "falha");
      assert.equal(j2.saude_fontes.arquivamento_r2_historico.status, "falha");
      assert.equal(deletePendentesChamado, 0);
      // Borda preservada bit a bit!
      assert.deepEqual(
        r2Fake.obterObjeto("aresta-dinamico", CHAVE_INDICE)!.corpo,
        bytesIndiceValidoAnterior,
      );
      assert.ok(
        sentryFake.eventos.some((e) =>
          e.tags?.origem === "leitor_estado_consenso_r2" && e.tags?.variante === "com_wn3"
        ),
      );
      assert.ok(
        sentryFake.eventos.some((e) =>
          e.tags?.origem === "leitor_estado_consenso_r2" && e.tags?.variante === "sem_wn3"
        ),
      );

      // Tick 3 (parcial: com_wn3 publica, mas sem_wn3 falha no upload R2 -> reporta Sentry imediatamente e NÃO limpa fila comunitária!)
      sentryFake.limpar();
      await r2Fake.publicarObjeto({
        bucket: "aresta-dinamico",
        chave: CHAVE_META_CONSENSO,
        corpo: codificarEstadoConsensoClima(
          criarEstadoConsensoReal({ incluiWn3: true, geradoEm: "2026-12-26T15:00:00Z" }),
        ),
        contentType: "application/x-protobuf",
      });
      await r2Fake.publicarObjeto({
        bucket: "aresta-dinamico",
        chave: CHAVE_META_CONSENSO_SEM_WN3,
        corpo: codificarEstadoConsensoClima(
          criarEstadoConsensoReal({ incluiWn3: false, geradoEm: "2026-12-26T15:00:00Z" }),
        ),
        contentType: "application/x-protobuf",
      });
      r2Fake.falharNaChave(CHAVE_INDICE_SEM_WN3, "R2 503 sem_wn3 indice");

      const r3 = await rodar("2026-12-26T15:13:00.000Z");
      assert.equal(r3.status, 200);
      const j3 = await r3.json();
      assert.equal(j3.saude_fontes.publicacao_r2_dinamico.status, "parcial");
      assert.equal(deletePendentesChamado, 0);
      assert.ok(
        sentryFake.eventos.some((e) =>
          e.tags?.origem === "publicacao_r2_dinamico" && e.tags?.variante === "sem_wn3"
        ),
      );

      // Tick 4 (violação de contrato em com_wn3 rejeitada por validarIndiceDinamicoParaPublicacao -> reporta Sentry imediatamente e NÃO propaga consenso rejeitado ao Painel!)
      sentryFake.limpar();
      const consensoInvalido = criarEstadoConsensoReal({
        incluiWn3: true,
        geradoEm: "2026-12-26T15:20:00Z",
      });
      consensoInvalido.resumos_picos[0].chuva_passada_24h_mm = -5;
      await r2Fake.publicarObjeto({
        bucket: "aresta-dinamico",
        chave: CHAVE_META_CONSENSO,
        corpo: codificarEstadoConsensoClima(consensoInvalido),
        contentType: "application/x-protobuf",
      });
      const totalPainelAntesT4 = payloadsPainelCaos.length;
      const r4 = await rodar("2026-12-26T15:23:00.000Z");
      assert.equal(r4.status, 200);
      assert.ok(
        sentryFake.eventos.some((e) =>
          e.tags?.origem === "publicacao_r2_dinamico" && e.tags?.variante === "com_wn3"
        ),
      );
      const payloadT4 = payloadsPainelCaos[totalPainelAntesT4];
      assert.ok(payloadT4);
      assert.equal("open_meteo_ecmwf_ifs" in payloadT4.fontes, false);
      assert.equal("weathernext_3" in payloadT4.fontes, false);
    } finally {
      fecharServidor(servidor);
    }
  },
);

test(
  "index (PEA-0037 + auditoria infra + guarda CPU): publica LICENCA.txt, comunidade ODbL e ambos os índices antes de limpar fila, e audita pg_net/pg_cron/banco 400MB",
  async () => {
    const sentryFake = new RelatorSentryFake();
    const cronsFake = new RelatorSentryCronsFake();
    const r2Fake = new PublicadorR2Fake();
    const pngVazio = await gerarPngRgba256(0, 0, 0, 0);
    const indiceBytes = construirIndiceBinaryPbPicoUnico();
    const hashViario = calcularHashCatalogoViario([
      { id: "br_mg_serra_do_cipo", latitude: -19.34, longitude: -43.62 },
    ]);

    let estadoOrq: Record<string, unknown> | null = null;
    let pendentes = [{ pico_id: "br_mg_serra_do_cipo", marcado_em: "2026-12-22T06:01:00.000Z" }];
    let cpuSimuladaMs = 0;
    const ordemOperacoes: string[] = [];
    const historico: LinhaHistoricoChuvaPico[] = [];
    const chamadasRegistrar: ParametrosRegistrarHistoricoChuva[] = [];

    const r2Interceptado = {
      publicarObjeto: async (params: Parameters<PublicadorR2Fake["publicarObjeto"]>[0]) => {
        const res = await r2Fake.publicarObjeto(params);
        if (params.chave === CHAVE_INDICE) ordemOperacoes.push("indice_com_wn3");
        if (params.chave === CHAVE_INDICE_SEM_WN3) ordemOperacoes.push("indice_sem_wn3");
        return res;
      },
      baixarObjeto: (params: Parameters<PublicadorR2Fake["baixarObjeto"]>[0]) =>
        r2Fake.baixarObjeto(params),
      removerObjeto: (params: Parameters<PublicadorR2Fake["removerObjeto"]>[0]) =>
        r2Fake.removerObjeto(params),
    };

    const servidor = http.createServer(async (req, res) => {
      res.setHeader("connection", "close");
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
      if (u.pathname === ROTA_PONTOS_CALIBRACAO_PRIVADOS) {
        json([]);
        return;
      }
      if (u.pathname === ROTA_RPC_SALVAR_ESTADO_ORQUESTRADOR) {
        const p = JSON.parse(await lerCorpoHttp(req)) as Record<string, unknown>;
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
          json(pendentes);
          return;
        }
        if (req.method === "DELETE") {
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
        ]);
        return;
      }
      if (u.pathname === ROTA_CONSULTAR_PERFIS) {
        json([
          {
            autor_id_publico: "AUTORA00000001",
            autor_nome_publico: "Alice Atual",
            avatar_url: null,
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
      if (u.pathname === ROTA_CONSULTAR_HISTORICO_CHUVA_PICOS) {
        json(historico);
        return;
      }
      if (u.pathname === ROTA_REGISTRAR_HISTORICO_CHUVA_PICOS) {
        const corpo = JSON.parse(await lerCorpoHttp(req)) as ParametrosRegistrarHistoricoChuva;
        chamadasRegistrar.push(corpo);
        historico.push(...corpo.p_registros);
        res.writeHead(204).end();
        return;
      }
      if (u.pathname === ROTA_CACHE_CADASTRO_CEMADEN) {
        json([]);
        return;
      }
      if (u.pathname === ROTA_RPC_AUDITAR_SAUDE_INFRA_CLIMA) {
        json({
          tamanho_banco_bytes: 430 * 1024 * 1024,
          maior_id_http_response: 55,
          falhas_http: [
            {
              id: 55,
              status_code: 546,
              timed_out: false,
              error_msg: "",
              content: "CPUTime",
              created: "2026-12-22T03:00:00.000Z",
            },
          ],
          maior_runid_cron: 77,
          falhas_cron: [
            {
              runid: 77,
              jobid: 7,
              jobname: "atualizar-dados-dinamicos-10m",
              status: "failed",
              return_message: "Vault ausente",
              start_time: "2026-12-22T03:00:00.000Z",
            },
          ],
        });
        return;
      }
      if (u.pathname.startsWith("/rest/v1/rpc/")) {
        await lerCorpoHttp(req);
        res.writeHead(200).end("0");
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
        res.writeHead(200).end(
          'estacoes([{"estacao":[{"idestacao":3064,"uf":"MG","nomeestacao":"Cipo","latitude":-19.37,"longitude":-43.62,"status":0}]}]);',
        );
        return;
      }
      if (u.pathname === "/cemaden/leituras.php") {
        cpuSimuladaMs = 2_000;
        json(
          u.searchParams.get("uf") === "MG"
            ? [{
              idestacao: 3064,
              uf: "MG",
              nomeestacao: "Cipo",
              ultimovalor: 0.4,
              acc1hr: 1.2,
              acc24hr: 12.4,
              datahoraUltimovalor: "22/12/26 03:00",
            }]
            : [],
        );
        return;
      }
      if (u.pathname === "/inmet/avisos") {
        json({ hoje: [] });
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

    try {
      const vars: Record<string, string> = {
        SUPABASE_URL: base,
        SUPABASE_SERVICE_ROLE_KEY: "sr",
        ARESTA_SERVING_INDICE_URL: `${base}/v4/indice.binarypb`,
        NASA_FIRMS_MAP_KEY: "",
        SENTRY_DSN: "https://pub@o1.ingest.sentry.io/777",
      };
      const resp = await criarManipuladorAtualizarDadosDinamicos({
        obterVariavelAmbiente: (k) => vars[k],
        relatorSentry: sentryFake,
        relatorSentryCrons: cronsFake,
        publicadorR2: r2Interceptado,
        relogio: () => new Date("2026-12-22T03:05:00.000Z"),
        limiteCpuMs: 1_400,
        lerCpuMs: () => cpuSimuladaMs,
        urlRainViewerMapas: `${base}/public/weather-maps.json`,
        urlBaseInpe: `${base}/inpe`,
        urlCemadenCadastroJsonp: `${base}/cemaden/cadastro.json`,
        urlCemadenLeiturasUfBase: `${base}/cemaden/leituras.php`,
        urlAlertasInmet: `${base}/inmet/avisos`,
      })(
        new Request(`${base}/sync`, {
          method: "POST",
          headers: { Authorization: "Bearer sr" },
        }),
      );
      assert.equal(resp.status, 200);
      const j = await resp.json();
      assert.equal(j.licenca_dinamico_publicada, true);
      assert.equal(j.comunidade_picos_publicados, 1);
      assert.equal(j.dias_historico_registrados, 1);
      assert.equal(chamadasRegistrar[0].p_registros[0].mm, 12.4);

      const chaveLic = ROTA_OBTER_LICENCA_DINAMICO.replace(/^\//, "");
      const chaveComBin = ROTA_OBTER_COMUNIDADE_PICO
        .replace("{pico_id}", "br_mg_serra_do_cipo")
        .replace(/^\//, "");
      const chaveComYaml = ROTA_OBTER_COMUNIDADE_PICO_YAML
        .replace("{pico_id}", "br_mg_serra_do_cipo")
        .replace(/^\//, "");
      const licObj = r2Fake.obterObjeto("aresta-dinamico", chaveLic);
      assert.ok(licObj);
      assert.ok(new TextDecoder().decode(licObj.corpo).includes("WeatherNext 3"));
      assert.ok(r2Fake.obterObjeto("aresta-dinamico", chaveComYaml));
      const comDec = decodificarComunidadePico(
        r2Fake.obterObjeto("aresta-dinamico", chaveComBin)!.corpo,
      );
      assert.equal(comDec.escaladas[0].votos_grau[0].delta_grau, 0);

      const indiceDec = decodificarIndiceDinamico(
        r2Fake.obterObjeto("aresta-dinamico", CHAVE_INDICE)!.corpo,
      );
      assert.ok(
        indiceDec.resumos_picos[0].arquivos.some(
          (a) => a.tipo === TipoArtefatoDinamico_Enum.COMUNIDADE,
        ),
      );
      assert.equal(indiceDec.resumos_picos[0].alerta_inmet_maximo, NivelAlertaInmet_Enum.NENHUM);

      // Ordem estrita pós-commit: ambos índices -> salvar_estado -> delete_pendentes
      const idxCom = ordemOperacoes.indexOf("indice_com_wn3");
      const idxSem = ordemOperacoes.indexOf("indice_sem_wn3");
      const idxEstado = ordemOperacoes.indexOf("salvar_estado");
      const idxDelete = ordemOperacoes.indexOf("delete_pendentes");
      assert.ok(idxCom >= 0 && idxSem >= 0 && idxEstado > Math.max(idxCom, idxSem) && idxDelete > idxEstado);

      // Guarda de CPU + auditoria de infra reportados ao Sentry
      assert.ok(sentryFake.eventos.some((e) => e.extras?.motivo === "cpu"));
      assert.ok(sentryFake.eventos.some((e) => e.tags?.origem === "pg_net_auditoria"));
      assert.ok(sentryFake.eventos.some((e) => e.tags?.origem === "pg_cron_auditoria"));
      assert.ok(sentryFake.eventos.some((e) => e.fingerprint?.[0] === "supabase-infra-banco-capacidade"));
    } finally {
      fecharServidor(servidor);
    }
  },
);

test(
  "index (escala catálogos v2 + beforeunload): valida deduplicação em GRADES_CATALOGO_DATALAKE_V2 para 500 picos + 55 calibração e filtros de beforeunload",
  () => {
    const picos500 = Array.from({ length: 500 }, (_, i) => {
      const macico = Math.floor(i / 25);
      const local = i % 25;
      return {
        id: `br_mg_pico_${String(i).padStart(3, "0")}`,
        latitude: -23.5 + (macico % 5) * 2.2 + (local % 5) * 0.015,
        longitude: -48.0 + Math.floor(macico / 5) * 2.5 + Math.floor(local / 5) * 0.015,
      };
    });
    const calibracao55 = Array.from({ length: 55 }, (_, i) => ({
      id: `cal_pt_${String(i).padStart(2, "0")}`,
      latitude: i < 20 ? picos500[i * 25].latitude : -1.5 - (i - 20) * 0.8,
      longitude: i < 20 ? picos500[i * 25].longitude : -60.0 + ((i - 20) % 7) * 3.5,
    }));

    for (const [fonteId, passoGraus] of Object.entries(GRADES_CATALOGO_DATALAKE_V2)) {
      const dedup = deduplicarPontosPorGrade({
        picosPublicos: picos500,
        pontosCalibracao: calibracao55,
        passoGraus,
      });
      assert.ok(dedup.celulasPublicas.length < 150, `${fonteId}: excesso de células`);
      const pubIds = new Set(dedup.celulasPublicas.map((c) => c.celulaId));
      for (const cal of dedup.celulasExclusivasCalibracao) {
        assert.equal(pubIds.has(cal.celulaId), false);
      }
      for (const pt of calibracao55) {
        const cid = dedup.mapaCalibracaoParaCelula[pt.id];
        assert.equal(dedup.mapaEscopoCalibracao[pt.id], pubIds.has(cid) ? "publico" : "calibracao");
      }
    }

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
