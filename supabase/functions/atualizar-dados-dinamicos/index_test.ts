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
  type MicroArquivoPardigR2,
  type MicroArquivoPrevisaoR2,
  type MicroArquivoRadarCalibracaoR2,
  type MicroArquivoTempoRealR2,
  ROTA_OBTER_COMUNIDADE_PICO,
  ROTA_OBTER_COMUNIDADE_PICO_YAML,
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
  decodificarComunidadePico,
  decodificarIndiceDinamico,
  decodificarPrevisaoPicoDetalhada,
  NivelAlertaInmet_Enum,
  TipoArtefatoDinamico_Enum,
} from "../../../aresta_api/proto/generated/ts/dinamico.ts";
import { RelatorSentryFake } from "../compartilhado/relator_sentry_fake.ts";
import { RelatorSentryCronsFake } from "../compartilhado/sentry_crons_fake.ts";
import {
  ClienteBigQueryFake,
  gerarCredenciaisServiceAccountFake,
} from "./cliente_bigquery_fake.ts";
import {
  type LinhaEstadoCelulaClima,
  type PontoCalibracaoPrivado,
  ROTA_CACHE_CADASTRO_CEMADEN,
  ROTA_ESTADO_CELULAS_CLIMA,
  ROTA_ESTADO_ORQUESTRADOR_CLIMA,
  ROTA_PONTOS_CALIBRACAO_PRIVADOS,
  ROTA_RPC_AUDITAR_SAUDE_INFRA_CLIMA,
  ROTA_RPC_LIMPAR_CELULAS_ORFAS,
  ROTA_RPC_SALVAR_ESTADO_ORQUESTRADOR,
  ROTA_RPC_UPSERT_ESTADO_CELULAS,
} from "./cliente_estado_orquestrador.ts";
import { PARDIG_TOTAL_BYTES, PARDIG_TOTAL_LONS } from "./coletor_pardig_zarr.ts";
import { LIMIAR_ALERTA_COTA_BIGQUERY_BYTES } from "./coletor_previsao_weathernext.ts";
import { deduplicarPontosPorGrade } from "./grade_celulas_clima.ts";
import {
  criarManipuladorAtualizarDadosDinamicos,
  deveReportarMotivoBeforeUnload,
} from "./index.ts";
import { calcularHashCatalogoViario } from "./malha_viaria_osm.ts";
import { UFS_BRASIL_27 } from "./pluviometros_cemaden.ts";
import { ROTA_PICOS_COMUNIDADE_PENDENTES } from "./publicador_comunidade_dinamico.ts";
import { PublicadorR2Fake } from "./publicador_r2_fake.ts";
import {
  FONTES_PREVISAO_TODAS,
  obterDefinicaoFonte,
} from "./registro_fontes_clima.ts";

async function descomprimirJsonGzip<T>(bytes: Uint8Array): Promise<T> {
  const buf = await new Response(
    new Blob([new Uint8Array(bytes)])
      .stream()
      .pipeThrough(new DecompressionStream("gzip")),
  ).arrayBuffer();
  return JSON.parse(new TextDecoder().decode(buf)) as T;
}

/** Cria um chunk Zstd válido de tamanho `PARDIG_TOTAL_BYTES` com células opcionais preenchidas. */
function criarChunkZstdPardig(
  celulas: ReadonlyArray<{ idxLat: number; idxLon: number; valorMh: number }> = [],
): Uint8Array {
  const MAX_BLOCO = 128 * 1024;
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
    new DataView(bufBloco.buffer).setFloat32(
      byteOffset - inicioBloco,
      cel.valorMh,
      true,
    );
  }
  const totalBlocos = Math.ceil(PARDIG_TOTAL_BYTES / MAX_BLOCO);
  const partes: Uint8Array[] = [];
  const header = new Uint8Array(9);
  header.set([0x28, 0xb5, 0x2f, 0xfd, 0xa0], 0);
  new DataView(header.buffer).setUint32(5, PARDIG_TOTAL_BYTES, true);
  partes.push(header);
  for (let b = 0; b < totalBlocos; b++) {
    const ultimo = b === totalBlocos - 1 ? 1 : 0;
    const tam = Math.min(MAX_BLOCO, PARDIG_TOTAL_BYTES - b * MAX_BLOCO);
    const bruto = blocosAlterados.get(b);
    if (bruto) {
      const cab = (tam << 3) | (0 << 1) | ultimo;
      partes.push(
        new Uint8Array([cab & 0xff, (cab >> 8) & 0xff, (cab >> 16) & 0xff]),
      );
      partes.push(bruto);
    } else {
      const cab = (tam << 3) | (1 << 1) | ultimo;
      partes.push(
        new Uint8Array([
          cab & 0xff,
          (cab >> 8) & 0xff,
          (cab >> 16) & 0xff,
          0x00,
        ]),
      );
    }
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
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(fatia));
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
      servidor.close();
    }
  },
);

test(
  "index (PEA-0040 E2E completo): pagina estado_celulas_clima >1000 linhas, aplica ajuste SRTM individual, grava todos os micro-arquivos v2 sem colisão, honra 304 em célula privada e garante zero vazamento residencial",
  async () => {
    const sentryFake = new RelatorSentryFake();
    const cronsFake = new RelatorSentryCronsFake();
    const r2Fake = new PublicadorR2Fake();
    const pngSeco = await gerarPngRgba256(0, 0, 0, 0);
    const pngChuvaForte = await gerarPngRgba256(220, 40, 20, 220);

    // Dois picos públicos na MESMA célula 0.25° (-19.25, -43.50) com altitudes SRTM distintas (1400 m vs 600 m)
    const picosPublicos = [
      { id: "br_mg_cume", latE7: -193000000, lonE7: -435500000, latitude: -19.3, longitude: -43.55 },
      { id: "br_mg_vale", latE7: -193100000, lonE7: -435400000, latitude: -19.31, longitude: -43.54 },
    ];
    const indiceBytes = construirIndiceBinaryPb(picosPublicos);
    const hashViario = calcularHashCatalogoViario(picosPublicos);

    // Dois pontos privados de calibração: 1 estação CEMADEN + 1 residência sentinela em Manaus (fora da região pública!)
    const SENTINELA_ID = "cal_residencia_sentinela_xyz";
    const SENTINELA_ROTULO = "Casa Secreta Sentinela 999";
    const pontosPrivados: PontoCalibracaoPrivado[] = [
      {
        ponto_id: "cal_cemaden_bh",
        rotulo: "CEMADEN Pampulha",
        tipo: "estacao_cemaden",
        uf: "MG",
        latitude: -19.305,
        longitude: -43.545, // compartilha célula pública!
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
        longitude: -60.0, // célula exclusiva de calibração em Manaus!
        altitude_m: 92,
        estacao_cemaden_id: null,
        estacao_inmet_codigo: null,
        ativo: true,
      },
    ];

    // Pré-popula > 1.000 linhas em estado_celulas_clima para testar paginação Range (0-999 + 1000-1999) + limpeza de órfãs
    // e 1 célula aquecida para as 5 demais fontes Open-Meteo que já rodaram recentemente
    const estadoCelulasBanco = new Map<string, LinhaEstadoCelulaClima>();
    for (
      const [fid, grade, cid] of [
        ["open_meteo_ecmwf_ifs", 0.09, "g0.09:-19.260,-43.560"],
        ["open_meteo_ecmwf_aifs", 0.25, "g0.25:-19.250,-43.500"],
        ["open_meteo_icon", 0.125, "g0.125:-19.250,-43.500"],
        ["open_meteo_ukmo", 0.1, "g0.1:-19.300,-43.500"],
        ["open_meteo_gem", 0.15, "g0.15:-19.350,-43.500"],
      ] as const
    ) {
      estadoCelulasBanco.set(`${fid}::${cid}`, {
        fonte_id: fid,
        celula_id: cid,
        grade_graus: grade,
        latitude_celula: -19.3,
        longitude_celula: -43.55,
        altitude_modelo_m: 1000,
        rodada_modelo_utc: null,
        serie_120h: {
          fonte_id: fid,
          nome_fonte: fid,
          coletado_em: "2026-12-26T14:00:00.000Z",
          rodada_modelo_utc: "",
          inicio_utc: "2026-12-26T14:00:00Z",
          passo_horas: 1,
          horizonte_horas: 1,
          resolucao_nativa_horas: 1,
          temp_c: [20],
        },
      });
    }
    for (let i = 0; i < 1002; i++) {
      const cid = `g0.25:${(-10 - i * 0.001).toFixed(3)},-40.000`;
      estadoCelulasBanco.set(`open_meteo_gfs::${cid}`, {
        fonte_id: "open_meteo_gfs",
        celula_id: cid,
        grade_graus: 0.25,
        latitude_celula: -10 - i * 0.001,
        longitude_celula: -40.0,
        altitude_modelo_m: 900,
        rodada_modelo_utc: null,
        serie_120h: {
          fonte_id: "open_meteo_gfs",
          nome_fonte: "NOAA GFS Seamless",
          coletado_em: "2026-12-26T00:00:00.000Z",
          rodada_modelo_utc: "",
          inicio_utc: "2026-12-26T00:00:00Z",
          passo_horas: 1,
          horizonte_horas: 1,
          resolucao_nativa_horas: 1,
          temp_c: [20],
        },
      });
    }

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

    // Duas rodadas WeatherNext 3 no MESMO tick (06Z principal 360h + 07Z intermediária 48h) cobrindo MG e Manaus!
    const criarHorasWn = (hMax: number, tempK: number) =>
      Array.from({ length: hMax }, (_, i) => ({
        hours: i + 1,
        temperature_2m_mean: tempK,
        total_precipitation_1hr_mean: 0.001,
      }));
    bqFake.definirRodadasDisponiveis([
      {
        initTimeUtc: "2026-12-26T06:00:00Z",
        horizonteHoras: 360,
        celulas: [
          { lat: -19.3, lon: -43.5, horas: criarHorasWn(360, 298.15) },
          { lat: -3.1, lon: -60.0, horas: criarHorasWn(360, 303.15) },
        ],
      },
      {
        initTimeUtc: "2026-12-26T07:00:00Z",
        horizonteHoras: 48,
        celulas: [
          { lat: -19.3, lon: -43.5, horas: criarHorasWn(48, 299.15) },
          { lat: -3.1, lon: -60.0, horas: criarHorasWn(48, 304.15) },
        ],
      },
    ]);

    // Chunk PARDIG com chuva distinta em MG (-19.3, -43.5 -> idxLat 707, idxLon 3165) e Manaus (-3.1, -60.0 -> idxLat 869, idxLon 3000)
    const chunkPardig = criarChunkZstdPardig([
      { idxLat: 707, idxLon: 3165, valorMh: 0.004 }, // 1.0 mm/15m
      { idxLat: 869, idxLon: 3000, valorMh: 0.020 }, // 5.0 mm/15m
    ]);

    let estadoOrq: Record<string, unknown> | null = {
      chave: "principal",
      ultima_atualizacao_por_fonte: {
        // Deixa apenas open_meteo_gfs e met_norway elegíveis no Tick 1 (slot 5)
        open_meteo_ecmwf_ifs: "2026-12-26T14:00:00.000Z",
        open_meteo_ecmwf_aifs: "2026-12-26T14:00:00.000Z",
        open_meteo_icon: "2026-12-26T14:00:00.000Z",
        open_meteo_ukmo: "2026-12-26T14:00:00.000Z",
        open_meteo_gem: "2026-12-26T14:00:00.000Z",
      },
      ultimo_quadro_pardig_utc: "2026-12-26T14:00:00.000Z",
      ultima_data_arquivada_utc: "2026-12-25",
      backoff_por_fonte: {},
      saude_fontes: {},
      cache_met_norway_por_pico: {
        "g0.09:-99.000,-99.000": { expires_em: "2026-12-26T15:00:00Z" },
      },
      cache_estado_tempo_real: {
        ultimo_init_weathernext_utc: "2026-12-26T05:00:00Z",
      },
      estado_picos: {},
    };

    const rangesCelulasRecebidos: string[] = [];
    const fontesLimpasOrfas: string[] = [];
    const ifModifiedSinceMetPrivada: string[] = [];
    const consultasOpenMeteo: Array<{ lats: string[]; forecastHours: string | null }> = [];
    const ingestaoPainelRecebidas: Array<{
      auth: string;
      payload: RequisicaoIngestaoSaudeClima;
    }> = [];
    let modoMetNorway: "200" | "304" = "200";
    let altitudeCumeAtual = 1400;
    const leiturasCemadenUfs = new Set<string>();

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
        const p = JSON.parse(await lerCorpoHttp(req));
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
      if (u.pathname === ROTA_ESTADO_CELULAS_CLIMA) {
        rangesCelulasRecebidos.push(String(req.headers["range"] ?? ""));
        const ordenadas = [...estadoCelulasBanco.values()].sort(
          (a, b) =>
            a.fonte_id.localeCompare(b.fonte_id) ||
            a.celula_id.localeCompare(b.celula_id),
        );
        servirPaginadoRange(req, res, ordenadas);
        return;
      }
      if (u.pathname === ROTA_RPC_UPSERT_ESTADO_CELULAS) {
        const p = JSON.parse(await lerCorpoHttp(req)) as {
          p_linhas: LinhaEstadoCelulaClima[];
        };
        for (const linha of p.p_linhas) {
          estadoCelulasBanco.set(`${linha.fonte_id}::${linha.celula_id}`, linha);
        }
        res.writeHead(200).end(String(p.p_linhas.length));
        return;
      }
      if (u.pathname === ROTA_RPC_LIMPAR_CELULAS_ORFAS) {
        const p = JSON.parse(await lerCorpoHttp(req)) as {
          p_fonte_id: string;
          p_celulas_validas: string[];
        };
        fontesLimpasOrfas.push(p.p_fonte_id);
        const validas = new Set(p.p_celulas_validas);
        let removidas = 0;
        for (const [chave, linha] of [...estadoCelulasBanco.entries()]) {
          if (linha.fonte_id === p.p_fonte_id && !validas.has(linha.celula_id)) {
            estadoCelulasBanco.delete(chave);
            removidas++;
          }
        }
        res.writeHead(200).end(String(removidas));
        return;
      }
      if (u.pathname === ROTA_PONTOS_CALIBRACAO_PRIVADOS) {
        servirPaginadoRange(req, res, pontosPrivados);
        return;
      }
      if (u.pathname === ROTA_CONSULTAR_SNAPSHOTS_ALTIMETRIA_PICOS) {
        json([{
          altimetria_por_pico: {
            br_mg_cume: { altitude_pico_m: altitudeCumeAtual, grade_dem_m: [altitudeCumeAtual] },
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
                {
                  idestacao: 9901,
                  codestacao: null,
                  uf: "AM",
                  cidade: "MANAUS",
                  nomeestacao: "Inativa AM",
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
        // Foco a ~25 km da estação CEMADEN chuvosa (dentro da mesma região sinótica, fora da bolha de chuva)
        res.writeHead(200, { "content-type": "text/csv" }).end(
          "latitude,longitude,frp,confidence,satellite\n-19.12,-43.35,14.2,high,N20\n",
        );
        return;
      }
      if (u.pathname === "/open-meteo/v1/forecast") {
        const lats = (u.searchParams.get("latitude") ?? "").split(",").filter(Boolean);
        consultasOpenMeteo.push({
          lats,
          forecastHours: u.searchParams.get("forecast_hours"),
        });
        const montar = () => ({
          elevation: 1000,
          hourly: {
            time: ["2026-12-26T15:00", "2026-12-26T16:00"],
            temperature_2m: [20.0, 22.0],
            dew_point_2m: [18.0, 18.0],
            precipitation: [0.0, 0.0],
            weather_code: [1, 1],
          },
        });
        json(lats.length > 1 ? lats.map(() => montar()) : montar());
        return;
      }
      if (u.pathname === "/met-norway/complete") {
        const lat = Number(u.searchParams.get("lat"));
        if (Math.abs(lat - (-3.06)) < 0.2) {
          if (req.headers["if-modified-since"]) {
            ifModifiedSinceMetPrivada.push(String(req.headers["if-modified-since"]));
          }
        }
        if (modoMetNorway === "304") {
          res.writeHead(304, { Expires: "Sat, 26 Dec 2026 17:00:00 GMT" }).end();
          return;
        }
        res.writeHead(200, {
          "content-type": "application/json",
          Expires: "Sat, 26 Dec 2026 15:00:00 GMT",
          "Last-Modified": "Sat, 26 Dec 2026 14:40:00 GMT",
        });
        res.end(
          JSON.stringify({
            geometry: { type: "Point", coordinates: [-43.56, lat, 1000] },
            properties: {
              meta: { updated_at: "2026-12-26T14:30:00Z" },
              timeseries: [
                {
                  time: "2026-12-26T15:00:00Z",
                  data: {
                    instant: { details: { air_temperature: 20.0 } },
                    next_1_hours: { details: { precipitation_amount: 0.0 } },
                  },
                },
              ],
            },
          }),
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
      if (u.pathname === "/pardig/20261226T141500/success") {
        res.writeHead(200).end();
        return;
      }
      if (u.pathname === "/pardig/20261226T141500/predictions.zarr/precipitation/c/0/0") {
        res.writeHead(200).end(chunkPardig);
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
      let relogioAtual = new Date("2026-12-26T14:53:00.000Z"); // slot 5
      const vars: Record<string, string> = {
        SUPABASE_URL: base,
        SUPABASE_SERVICE_ROLE_KEY: "sr",
        ARESTA_SERVING_INDICE_URL: `${base}/v4/indice.binarypb`,
        NASA_FIRMS_MAP_KEY: "chave-firms-ok",
        GCP_WEATHERNEXT_SA_JSON: credenciaisJsonLocal,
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
        );

      // Tick 1: jornada completa
      const r1 = await executar();
      assert.equal(r1.status, 200);
      const j1 = await r1.json();
      assert.equal(j1.sucesso, true);
      assert.equal(j1.saude_fontes.nasa_firms_inpe?.status, "ok");
      assert.equal(j1.saude_fontes.nasa_firms, undefined);
      assert.equal(j1.saude_fontes.inpe_bdqueimadas, undefined);

      // 1. Paginação > 1.000 linhas em estado_celulas_clima, limpeza de órfãs e poda em cache_met_norway_por_pico!
      assert.deepEqual(rangesCelulasRecebidos, ["0-999", "1000-1999"]);
      assert.ok(fontesLimpasOrfas.includes("open_meteo_gfs"));
      assert.equal(
        (estadoOrq!.cache_met_norway_por_pico as Record<string, unknown>)[
          "g0.09:-99.000,-99.000"
        ],
        undefined,
      );

      // 2. CEMADEN consultou as 27 UFs e gravou cadastro completo (ativas + inativas) e snapshot colunar 9 acumulados
      assert.deepEqual([...leiturasCemadenUfs].sort(), [...UFS_BRASIL_27]);
      const objCadCem = r2Fake.obterObjeto(
        "aresta-clima-historico",
        "v2/observacoes/cemaden_cadastro/ano=2026/mes=12/dia=26/cadastro_2026-12-26.json.gz",
      );
      assert.ok(objCadCem);
      const decCadCem = await descomprimirJsonGzip<SnapshotCadastroCemadenR2>(objCadCem.corpo);
      assert.equal(decCadCem.total_estacoes, 2);

      const objTr1 = r2Fake.obterObjeto(
        "aresta-clima-historico",
        "v2/observacoes/tempo_real/ano=2026/mes=12/dia=26/tempo_real_20261226T145300Z.json.gz",
      );
      assert.ok(objTr1);
      const decTr1 = await descomprimirJsonGzip<MicroArquivoTempoRealR2>(objTr1.corpo);
      assert.equal(decTr1.versao_schema, 2);
      assert.deepEqual(decTr1.cemaden_nacional.idestacao, [3064]);
      assert.deepEqual(decTr1.cemaden_nacional.acc_72h, [18.0]);
      assert.deepEqual(decTr1.cemaden_nacional.acc_96h, [null]);
      assert.deepEqual(decTr1.cemaden_nacional.ufs_falhas, []);
      assert.equal(decTr1.bolhas_incendio_resumo?.total_focos, 1);
      assert.equal(decTr1.bolhas_incendio_resumo?.focos[0].confianca, "high");

      // 3. Radar privado em Manaus gravado em v2/calibracao/observacoes/tempo_real/ sem gerar bolha pública em Manaus!
      const indiceDecT1 = decodificarIndiceDinamico(
        r2Fake.obterObjeto("aresta-dinamico", "v1/indice.binarypb")!.corpo,
      );
      assert.equal(
        indiceDecT1.bolhas_chuva.some((b) => Math.abs(b.lat - (-3.1)) < 2.0),
        false,
      );
      const objRadCal = r2Fake.obterObjeto(
        "aresta-clima-historico",
        "v2/calibracao/observacoes/tempo_real/ano=2026/mes=12/dia=26/radar_20261226T145300Z.json.gz",
      );
      assert.ok(objRadCal);
      const decRadCal = await descomprimirJsonGzip<MicroArquivoRadarCalibracaoR2>(objRadCal.corpo);
      assert.equal(decRadCal.radar_por_ponto[SENTINELA_ID].coberto, true);
      assert.ok((decRadCal.radar_por_ponto[SENTINELA_ID].taxa_mm_h ?? 0) >= 5.0);
      assert.equal(decTr1.radar_por_pico[SENTINELA_ID], undefined);

      // 4. PARDIG v2 sem segundos nos 2 escopos na mesma descompressão Zstd
      const objPardigPub = r2Fake.obterObjeto(
        "aresta-clima-historico",
        "v2/observacoes/pardig/ano=2026/mes=12/dia=26/pardig_20261226T1415Z.json.gz",
      );
      const objPardigCal = r2Fake.obterObjeto(
        "aresta-clima-historico",
        "v2/calibracao/observacoes/pardig/ano=2026/mes=12/dia=26/pardig_20261226T1415Z.json.gz",
      );
      assert.ok(objPardigPub && objPardigCal);
      const decPardigPub = await descomprimirJsonGzip<MicroArquivoPardigR2>(objPardigPub.corpo);
      const decPardigCal = await descomprimirJsonGzip<MicroArquivoPardigR2>(objPardigCal.corpo);
      assert.equal(decPardigPub.precipitacao_mm_por_ponto.br_mg_cume, 1);
      assert.equal(decPardigCal.precipitacao_mm_por_ponto[SENTINELA_ID], 5);

      // 5. WeatherNext 3 limitado a 1 rodada por tick (06Z no Tick 1; 07Z fica para o Tick 2 sem colisão!)
      const wn06Pub = r2Fake.obterObjeto(
        "aresta-clima-historico",
        "v2/previsoes/ano=2026/mes=12/dia=26/weathernext_3_20261226T060000Z.json.gz",
      );
      const wn07PubAntes = r2Fake.obterObjeto(
        "aresta-clima-historico",
        "v2/previsoes/ano=2026/mes=12/dia=26/weathernext_3_20261226T070000Z.json.gz",
      );
      const wn06Cal = r2Fake.obterObjeto(
        "aresta-clima-historico",
        "v2/calibracao/previsoes/ano=2026/mes=12/dia=26/weathernext_3_20261226T060000Z.json.gz",
      );
      assert.ok(wn06Pub && wn06Cal);
      assert.equal(wn07PubAntes, undefined);
      const decWn06Cal = await descomprimirJsonGzip<MicroArquivoPrevisaoR2>(wn06Cal.corpo);
      assert.deepEqual(Object.keys(decWn06Cal.previsoes_por_celula), ["g0.1:-3.100,-60.000"]);
      assert.equal(
        (estadoOrq!.cache_estado_tempo_real as Record<string, unknown>).ultimo_init_weathernext_utc,
        "2026-12-26T06:00:00Z",
      );

      // 6. Catálogos diários v2 (público e calibração com escopo_por_fonte) + Avisos INMET v2
      const objCatPub = r2Fake.obterObjeto(
        "aresta-clima-historico",
        "v2/catalogo/ano=2026/mes=12/dia=26/catalogo_picos_2026-12-26.json.gz",
      );
      const objCatCal = r2Fake.obterObjeto(
        "aresta-clima-historico",
        "v2/calibracao/catalogo/ano=2026/mes=12/dia=26/catalogo_calibracao_2026-12-26.json.gz",
      );
      assert.ok(objCatPub && objCatCal);
      const decCatCal = await descomprimirJsonGzip<CatalogoPontosDiaR2>(objCatCal.corpo);
      const ptBh = decCatCal.pontos.find((p) => p.id === "cal_cemaden_bh")!;
      const ptRes = decCatCal.pontos.find((p) => p.id === SENTINELA_ID)!;
      assert.equal(ptBh.escopo_por_fonte?.open_meteo_gfs, "publico");
      assert.equal(ptRes.escopo_por_fonte?.open_meteo_gfs, "calibracao");

      const objAvisos1 = r2Fake.obterObjeto(
        "aresta-clima-historico",
        "v2/observacoes/inmet_avisos/ano=2026/mes=12/dia=26/avisos_20261226T145300Z.json.gz",
      );
      assert.ok(objAvisos1);
      const decAvisos1 = await descomprimirJsonGzip<MicroArquivoAvisosInmetR2>(objAvisos1.corpo);
      assert.equal(decAvisos1.hash_avisos.length, 64);

      // 7. Ajuste SRTM individual na fronteira pública: cume (1400m -> 17.4°C) vs vale (600m -> 22.6°C)
      const prevCume = decodificarPrevisaoPicoDetalhada(
        r2Fake.obterObjeto("aresta-dinamico", "v1/picos/br_mg_cume/previsao.binarypb")!.corpo,
      );
      const prevVale = decodificarPrevisaoPicoDetalhada(
        r2Fake.obterObjeto("aresta-dinamico", "v1/picos/br_mg_vale/previsao.binarypb")!.corpo,
      );
      const serieMetCume = prevCume.series.find((s) => s.fonte_id === "met_norway")!;
      const serieMetVale = prevVale.series.find((s) => s.fonte_id === "met_norway")!;
      assert.equal(serieMetCume.temp_c[0], Math.fround(17.4));
      assert.equal(serieMetVale.temp_c[0], Math.fround(22.6));

      // 7b. Open-Meteo consulta exclusivamente células públicas em 120 h (células privadas cobertas via S3 no aresta_pipelines)
      assert.equal(consultasOpenMeteo.length, 1);
      assert.equal(consultasOpenMeteo[0].forecastHours, "120");
      assert.equal(consultasOpenMeteo[0].lats.length, 1);
      assert.equal(
        consultasOpenMeteo[0].lats.some((lat) => Math.abs(Number(lat) - (-3.1)) < 1.0),
        false,
      );
      assert.equal(
        r2Fake.publicacoes.some(
          (p) => p.chave.startsWith("v2/calibracao/previsoes/") && p.chave.includes("open_meteo_gfs"),
        ),
        false,
      );

      // 8. Prova absoluta de privacidade: zero vazamento da sentinela residencial em R2 público, estado_celulas_clima, saude_fontes, v2/previsoes, v2/catalogo, v2/observacoes
      const textosPublicos: string[] = [
        JSON.stringify([...estadoCelulasBanco.values()]),
        JSON.stringify(j1.saude_fontes),
        JSON.stringify(estadoOrq!.estado_picos),
      ];
      for (const pub of r2Fake.publicacoes) {
        if (pub.bucket === "aresta-dinamico") {
          textosPublicos.push(new TextDecoder().decode(pub.corpo));
        } else if (!pub.chave.startsWith("v2/calibracao/")) {
          const dec = await descomprimirJsonGzip<unknown>(pub.corpo);
          textosPublicos.push(JSON.stringify(dec));
        }
      }
      const tudoPublico = textosPublicos.join("\n");
      assert.ok(!tudoPublico.includes(SENTINELA_ID));
      assert.ok(!tudoPublico.includes(SENTINELA_ROTULO));
      assert.ok(!tudoPublico.includes("g0.1:-3.100,-60.000"));
      assert.ok(!tudoPublico.includes("g0.09:-3.060,-60.030"));

      // 8b. Ingestão de saúde climática enviada ao Painel Aresta (PEA-0044) com todas as 13 fontes e sem vazamento privado
      assert.equal(ingestaoPainelRecebidas.length, 1);
      assert.equal(ingestaoPainelRecebidas[0].auth, "Bearer tok-ingestao-clima-e2e");
      assert.equal(Object.keys(ingestaoPainelRecebidas[0].payload.fontes).length, 13);
      assert.equal(ingestaoPainelRecebidas[0].payload.fontes.cemaden.status, "ok");
      assert.equal(ingestaoPainelRecebidas[0].payload.fontes.cemaden.coletou, true);
      assert.deepEqual(ingestaoPainelRecebidas[0].payload.ufs_falhas_cemaden, []);
      assert.equal(ingestaoPainelRecebidas[0].payload.fontes.pardig.coletou, true);
      assert.equal(
        ingestaoPainelRecebidas[0].payload.fontes.pardig.rodada_utc,
        "2026-12-26T14:15:00.000Z",
      );
      assert.equal(ingestaoPainelRecebidas[0].payload.fontes.weathernext_3.coletou, true);
      assert.equal(
        ingestaoPainelRecebidas[0].payload.fontes.weathernext_3.rodada_utc,
        "2026-12-26T06:00:00Z",
      );
      assert.ok(!JSON.stringify(ingestaoPainelRecebidas[0].payload).includes(SENTINELA_ID));
      // estado_picos não possui series_por_fonte
      assert.equal(
        "series_por_fonte" in
          (estadoOrq!.estado_picos as Record<string, Record<string, unknown>>).br_mg_cume,
        false,
      );

      // Tick 2 (15:50Z — 57 min após 14:53Z, após Expires 15:00Z do MET Norway, fora do ciclo de 58 min de incêndios):
      // - MET Norway (forçada vencida > 358 min no slot 5) recebe If-Modified-Since para a célula privada e responde 304 -> ZERO novo arquivo v2/calibracao/previsoes/met_norway_*!
      // - NASA FIRMS não roda -> bolhas_incendio_resumo === null no MicroArquivoTempoRealR2!
      // - INMET (mesmos alertas) não grava novo arquivo avisos_*.json.gz!
      // - Catálogos (mesmo dia e hash) não regravam!
      modoMetNorway = "304";
      (estadoOrq!.ultima_atualizacao_por_fonte as Record<string, string>).met_norway =
        "2026-12-26T09:00:00.000Z";
      (estadoOrq!.ultima_atualizacao_por_fonte as Record<string, string>).inmet_avisos =
        "2026-12-26T14:00:00.000Z";
      const totalMetCalAntes = r2Fake.publicacoes.filter((p) =>
        p.chave.startsWith("v2/calibracao/previsoes/") && p.chave.includes("met_norway")
      ).length;
      const totalAvisosAntes = r2Fake.publicacoes.filter((p) =>
        p.chave.startsWith("v2/observacoes/inmet_avisos/")
      ).length;
      const totalCatAntes = r2Fake.publicacoes.filter((p) =>
        p.chave.includes("catalogo_")
      ).length;

      relogioAtual = new Date("2026-12-26T15:50:00.000Z"); // 57 min (< 58 min incêndios) e slot 5 (met_norway)!
      const r2 = await executar();
      assert.equal(r2.status, 200);
      assert.equal(ingestaoPainelRecebidas.length, 2);
      // Fontes ociosas / HTTP 304 no Tick 2 devem registrar coletou: false e preservar rodada_utc real
      assert.equal(ingestaoPainelRecebidas[1].payload.fontes.met_norway.coletou, false);
      assert.equal(ingestaoPainelRecebidas[1].payload.fontes.pardig.coletou, false);
      assert.equal(
        ingestaoPainelRecebidas[1].payload.fontes.pardig.rodada_utc,
        "2026-12-26T14:15:00.000Z",
      );
      assert.equal(ingestaoPainelRecebidas[1].payload.fontes.weathernext_3.coletou, true);
      assert.equal(
        ingestaoPainelRecebidas[1].payload.fontes.weathernext_3.rodada_utc,
        "2026-12-26T07:00:00Z",
      );
      assert.equal(ingestaoPainelRecebidas[1].payload.fontes.nasa_firms_inpe.coletou, false);
      assert.ok(ifModifiedSinceMetPrivada.length >= 1);
      assert.equal(
        r2Fake.publicacoes.filter((p) =>
          p.chave.startsWith("v2/calibracao/previsoes/") && p.chave.includes("met_norway")
        ).length,
        totalMetCalAntes,
      );
      assert.equal(
        r2Fake.publicacoes.filter((p) =>
          p.chave.startsWith("v2/observacoes/inmet_avisos/")
        ).length,
        totalAvisosAntes,
      );
      assert.equal(
        r2Fake.publicacoes.filter((p) => p.chave.includes("catalogo_")).length,
        totalCatAntes,
      );
      const decTr2 = await descomprimirJsonGzip<MicroArquivoTempoRealR2>(
        r2Fake.obterObjeto(
          "aresta-clima-historico",
          "v2/observacoes/tempo_real/ano=2026/mes=12/dia=26/tempo_real_20261226T155000Z.json.gz",
        )!.corpo,
      );
      assert.equal(decTr2.bolhas_incendio_resumo, null);
      // WeatherNext 3 (1 rodada/tick) conclui a rodada 07Z no Tick 2
      assert.ok(
        r2Fake.obterObjeto(
          "aresta-clima-historico",
          "v2/previsoes/ano=2026/mes=12/dia=26/weathernext_3_20261226T070000Z.json.gz",
        ),
      );
      assert.equal(
        (estadoOrq!.cache_estado_tempo_real as Record<string, unknown>).ultimo_init_weathernext_utc,
        "2026-12-26T07:00:00Z",
      );

      // Tick 3: mudança em altitudesPorPico (cume 1400 -> 1500 m) força republicação imediata com novo ajuste SRTM!
      altitudeCumeAtual = 1500;
      (estadoOrq!.cache_estado_tempo_real as Record<string, unknown>).altimetria_verificada_em =
        "2026-12-25T00:00:00.000Z";
      relogioAtual = new Date("2026-12-26T16:03:00.000Z");
      const r3 = await executar();
      assert.equal(r3.status, 200);
      const prevCumeNovo = decodificarPrevisaoPicoDetalhada(
        r2Fake.obterObjeto("aresta-dinamico", "v1/picos/br_mg_cume/previsao.binarypb")!.corpo,
      );
      const serieMetCumeNovo = prevCumeNovo.series.find((s) => s.fonte_id === "met_norway")!;
      // 20.0 - 0.0065 * (1500 - 1000) = 16.75 °C
      assert.equal(serieMetCumeNovo.temp_c[0], Math.fround(16.75));

      // Tick 4 (+2 min após Tick 3): CEMADEN fora do ciclo de 9 min e WeatherNext ocioso -> coletou: false e ZERO fabricação das 27 UFs em ufs_falhas_cemaden
      relogioAtual = new Date("2026-12-26T16:05:00.000Z");
      const r4 = await executar();
      assert.equal(r4.status, 200);
      assert.equal(ingestaoPainelRecebidas.length, 4);
      assert.equal(ingestaoPainelRecebidas[3].payload.fontes.cemaden.coletou, false);
      assert.equal(ingestaoPainelRecebidas[3].payload.fontes.weathernext_3.coletou, false);
      assert.equal(
        ingestaoPainelRecebidas[3].payload.fontes.weathernext_3.rodada_utc,
        "2026-12-26T07:00:00Z",
      );
      assert.deepEqual(ingestaoPainelRecebidas[3].payload.ufs_falhas_cemaden, []);
    } finally {
      await servidorBq.encerrar();
      servidor.close();
    }
  },
);

test(
  "index (PEA-0040 Caos): avanço contíguo item a item em falha no 2º item (PARDIG/WeatherNext), supressão de v2/calibracao/* em erro de leitura privada, e CEMADEN/RainViewer em falha sem fabricar zeros/coberto",
  async () => {
    const sentryFake = new RelatorSentryFake();
    const cronsFake = new RelatorSentryCronsFake();
    const r2Fake = new PublicadorR2Fake();
    const indiceBytes = construirIndiceBinaryPbPicoUnico();
    const chunkPardig = criarChunkZstdPardig();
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
    bqFake.definirRodadasDisponiveis([
      {
        initTimeUtc: "2026-12-26T06:00:00Z",
        horizonteHoras: 360,
        celulas: [{ lat: -19.3, lon: -43.6, horas: [{ hours: 1, temperature_2m_mean: 298.15 }] }],
      },
      {
        initTimeUtc: "2026-12-26T07:00:00Z",
        horizonteHoras: 48,
        celulas: [{ lat: -19.3, lon: -43.6, horas: [{ hours: 1, temperature_2m_mean: 299.15 }] }],
      },
    ]);

    let estadoOrq: Record<string, unknown> = {
      chave: "principal",
      ultima_atualizacao_por_fonte: {},
      ultimo_quadro_pardig_utc: "2026-12-26T14:00:00.000Z",
      ultima_data_arquivada_utc: "2026-12-25",
      backoff_por_fonte: {},
      saude_fontes: {},
      cache_met_norway_por_pico: {
        "g0.09:-99.000,-99.000": { expires_em: "2026-12-26T15:00:00Z" },
      },
      cache_estado_tempo_real: {
        ultimo_init_weathernext_utc: "2026-12-26T05:00:00Z",
        ultima_data_catalogo_calibracao_v2_utc: "2026-12-25",
        ultimo_hash_catalogo_calibracao_v2: "hash-calibracao-anterior-preservado",
      },
      estado_picos: {},
    };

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
        json([estadoOrq]);
        return;
      }
      if (u.pathname === ROTA_ESTADO_CELULAS_CLIMA) {
        json([]);
        return;
      }
      if (u.pathname === ROTA_PONTOS_CALIBRACAO_PRIVADOS) {
        // Erro transitório ao ler pontos_calibracao_privados!
        res.writeHead(500).end("erro rls temporario");
        return;
      }
      if (u.pathname === ROTA_RPC_SALVAR_ESTADO_ORQUESTRADOR) {
        const p = JSON.parse(await lerCorpoHttp(req));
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
      if (
        u.pathname === ROTA_CACHE_CADASTRO_CEMADEN ||
        u.pathname === ROTA_CONSULTAR_HISTORICO_CHUVA_PICOS ||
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
        await lerCorpoHttp(req);
        res.writeHead(200).end("0");
        return;
      }
      if (u.pathname === "/cemaden/cadastro.json" || u.pathname === "/public/weather-maps.json") {
        // CEMADEN e RainViewer em falha total!
        res.writeHead(503).end();
        return;
      }
      if (u.pathname === "/pardig/20261226T141500/success" || u.pathname === "/pardig/20261226T143000/success") {
        res.writeHead(200).end();
        return;
      }
      if (
        u.pathname === "/pardig/20261226T141500/predictions.zarr/precipitation/c/0/0" ||
        u.pathname === "/pardig/20261226T143000/predictions.zarr/precipitation/c/0/0"
      ) {
        res.writeHead(200).end(chunkPardig);
        return;
      }
      if (u.pathname === "/inmet/avisos") {
        json({ hoje: [] });
        return;
      }
      if (u.pathname.startsWith("/open-meteo/")) {
        json({
          elevation: 1000,
          hourly: { time: ["2026-12-26T15:00"], temperature_2m: [22.0], precipitation: [0.0] },
        });
        return;
      }
      if (u.pathname === "/met-norway/complete") {
        json({ properties: { meta: { updated_at: "2026-12-26T14:00:00Z" }, timeseries: [] } });
        return;
      }
      if (u.pathname.startsWith("/inpe")) {
        res.writeHead(503).end();
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      // Injeta falha R2 especificamente no 2º item do PARDIG (14:30Z) e no 2º item do WeatherNext (07:00Z)!
      r2Fake.falharNaChave(
        "v2/observacoes/pardig/ano=2026/mes=12/dia=26/pardig_20261226T1430Z.json.gz",
        "R2 503 quadro 2",
      );
      r2Fake.falharNaChave(
        "v2/previsoes/ano=2026/mes=12/dia=26/weathernext_3_20261226T070000Z.json.gz",
        "R2 503 rodada 2",
      );

      const vars: Record<string, string> = {
        SUPABASE_URL: base,
        SUPABASE_SERVICE_ROLE_KEY: "sr",
        ARESTA_SERVING_INDICE_URL: `${base}/v4/indice.binarypb`,
        NASA_FIRMS_MAP_KEY: "",
        GCP_WEATHERNEXT_SA_JSON: credenciaisJsonLocal,
        SENTRY_DSN: "https://pub@o1.ingest.sentry.io/777",
      };
      let relogioCaos = new Date("2026-12-26T14:53:00.000Z");
      const manipuladorCaos = criarManipuladorAtualizarDadosDinamicos({
        obterVariavelAmbiente: (k) => vars[k],
        relatorSentry: sentryFake,
        relatorSentryCrons: cronsFake,
        publicadorR2: r2Fake,
        relogio: () => relogioCaos,
        urlRainViewerMapas: `${base}/public/weather-maps.json`,
        urlBaseInpe: `${base}/inpe`,
        urlCemadenCadastroJsonp: `${base}/cemaden/cadastro.json`,
        urlCemadenLeiturasUfBase: `${base}/cemaden/leituras.php`,
        urlBaseOpenMeteo: `${base}/open-meteo/v1/forecast`,
        urlBaseMetNorway: `${base}/met-norway/complete`,
        urlAlertasInmet: `${base}/inmet/avisos`,
        urlBasePardig: `${base}/pardig`,
        urlBaseBigQuery: servidorBq.urlBaseBigQuery,
      });
      const resp = await manipuladorCaos(
        new Request(`${base}/sync`, {
          method: "POST",
          headers: { Authorization: "Bearer sr" },
        }),
      );
      assert.equal(resp.status, 200);
      const j = await resp.json();
      assert.equal(j.saude_fontes.arquivamento_r2_historico.status, "parcial");

      // 1. Ponteiros avançaram contiguamente SOMENTE até o 1º item confirmado (14:15Z e 06:00Z)!
      assert.equal(estadoOrq.ultimo_quadro_pardig_utc, "2026-12-26T14:15:00.000Z");
      assert.equal(
        (estadoOrq.cache_estado_tempo_real as Record<string, unknown>).ultimo_init_weathernext_utc,
        "2026-12-26T06:00:00Z",
      );

      // Tick 2 (15:03Z): WeatherNext (1 rodada/tick) tenta 07:00Z, falha no R2 503 e NÃO avança o cursor!
      relogioCaos = new Date("2026-12-26T15:03:00.000Z");
      const resp2 = await manipuladorCaos(
        new Request(`${base}/sync`, {
          method: "POST",
          headers: { Authorization: "Bearer sr" },
        }),
      );
      assert.equal(resp2.status, 200);
      const j2 = await resp2.json();
      assert.equal(j2.saude_fontes.arquivamento_r2_historico.status, "parcial");
      assert.equal(
        (estadoOrq.cache_estado_tempo_real as Record<string, unknown>).ultimo_init_weathernext_utc,
        "2026-12-26T06:00:00Z",
      );

      // 2. Erro em pontos_calibracao_privados suprimiu 100% de v2/calibracao/* e preservou hash anterior!
      assert.equal(
        r2Fake.publicacoes.filter((p) => p.chave.startsWith("v2/calibracao/")).length,
        0,
      );
      assert.equal(
        (estadoOrq.cache_estado_tempo_real as Record<string, unknown>).ultimo_hash_catalogo_calibracao_v2,
        "hash-calibracao-anterior-preservado",
      );
      assert.ok(
        sentryFake.eventos.some((e) =>
          e.fingerprint?.includes("pontos-calibracao-leitura-erro")
        ),
      );

      // 3. CEMADEN em falha total grava ufs_falhas = 27 UFs; RainViewer em falha grava radar_por_pico = {}; INPE em falha grava bolhas_incendio_resumo = null
      const decTr = await descomprimirJsonGzip<MicroArquivoTempoRealR2>(
        r2Fake.obterObjeto(
          "aresta-clima-historico",
          "v2/observacoes/tempo_real/ano=2026/mes=12/dia=26/tempo_real_20261226T145300Z.json.gz",
        )!.corpo,
      );
      assert.deepEqual(decTr.cemaden_nacional.ufs_falhas, [...UFS_BRASIL_27]);
      assert.deepEqual(decTr.radar_por_pico, {});
      assert.equal(decTr.bolhas_incendio_resumo, null);
    } finally {
      await servidorBq.encerrar();
      servidor.close();
    }
  },
);

test(
  "index (PEA-0040 Proteções críticas): não sobrescreve previsao.binarypb com 0 séries durante alerta INMET ativo, reporta erro de limpeza de órfãs sem avançar hash e registra falha total do Data Lake v2",
  async () => {
    const sentryFake = new RelatorSentryFake();
    const cronsFake = new RelatorSentryCronsFake();
    const r2Fake = new PublicadorR2Fake();
    const indiceBytes = construirIndiceBinaryPbPicoUnico();
    const hashViario = calcularHashCatalogoViario([
      { id: "br_mg_serra_do_cipo", latitude: -19.34, longitude: -43.62 },
    ]);

    let estadoOrq: Record<string, unknown> = {
      chave: "principal",
      ultima_atualizacao_por_fonte: {},
      ultimo_quadro_pardig_utc: "2026-12-26T14:50:00.000Z",
      ultima_data_arquivada_utc: "2026-12-25",
      backoff_por_fonte: {},
      saude_fontes: {},
      cache_met_norway_por_pico: {},
      cache_estado_tempo_real: {
        ultimo_hash_limpeza_celulas_orfas: "hash-catalogo-anterior",
        ultima_data_catalogo_publico_v2_utc: "2026-12-26",
        ultimo_hash_catalogo_publico_v2: "hash-cat-anterior",
      },
      estado_picos: {
        br_mg_serra_do_cipo: {
          atualizado_em: "2026-12-26T12:00:00.000Z",
          checksum_sha256_previsao_publicado: "checksum-previsao-valida-anterior",
          alertas_inmet: [],
          alertas_atualizados_em: "",
          comunidade_atualizado_em: "",
          checksum_sha256_comunidade_publicado: "",
        },
      },
    };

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
        json([estadoOrq]);
        return;
      }
      if (u.pathname === ROTA_ESTADO_CELULAS_CLIMA) {
        // Estado de células temporariamente vazio para o pico!
        json([]);
        return;
      }
      if (u.pathname === ROTA_PONTOS_CALIBRACAO_PRIVADOS) {
        json([]);
        return;
      }
      if (u.pathname === ROTA_RPC_LIMPAR_CELULAS_ORFAS) {
        await lerCorpoHttp(req);
        res.writeHead(500).end("erro transitorio limpar orfas");
        return;
      }
      if (u.pathname === ROTA_RPC_SALVAR_ESTADO_ORQUESTRADOR) {
        const p = JSON.parse(await lerCorpoHttp(req));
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
      if (
        u.pathname === ROTA_CACHE_CADASTRO_CEMADEN ||
        u.pathname === ROTA_CONSULTAR_HISTORICO_CHUVA_PICOS ||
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
        await lerCorpoHttp(req);
        res.writeHead(200).end("0");
        return;
      }
      if (u.pathname === "/inmet/avisos") {
        // Alerta severo ativo sobre Serra do Cipó enquanto todas as previsões falham (0 séries)!
        json({
          hoje: [{
            id: 99,
            id_aviso: 999,
            id_sequencia: 1,
            encerrado: false,
            inicio: "2026-12-26 12:00",
            fim: "2026-12-26 23:59",
            descricao: "Tempestade",
            severidade: "Grande Perigo",
            riscos: ["Risco alto"],
            instrucoes: ["Abrigue-se"],
            poligono: JSON.stringify({
              type: "Polygon",
              coordinates: [[[-44, -20], [-43, -20], [-43, -19], [-44, -19], [-44, -20]]],
            }),
          }],
        });
        return;
      }
      // Todas as fontes externas de previsão/tempo real indisponíveis para manter 0 séries
      res.writeHead(503).end();
    });

    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      // Falha em TODAS as gravações v2 no R2 privado (tempo_real, avisos e catalogo) -> gravacoesDataLakeV2 === 0!
      r2Fake.falharNaChave(
        "v2/catalogo/ano=2026/mes=12/dia=26/catalogo_picos_2026-12-26.json.gz",
        "R2 503 catalogo",
      );
      r2Fake.falharNaChave(
        "v2/observacoes/tempo_real/ano=2026/mes=12/dia=26/tempo_real_20261226T145300Z.json.gz",
        "R2 503 tempo_real",
      );
      r2Fake.falharNaChave(
        "v2/observacoes/inmet_avisos/ano=2026/mes=12/dia=26/avisos_20261226T145300Z.json.gz",
        "R2 503 avisos",
      );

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
        publicadorR2: r2Fake,
        relogio: () => new Date("2026-12-26T14:53:00.000Z"),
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
      assert.equal(resp.status, 200);
      const j = await resp.json();

      // 1. Guarda contra sobrescrita vazia: previsao.binarypb NÃO foi publicada com 0 séries apesar do alerta INMET ativo!
      assert.equal(
        r2Fake.obterObjeto("aresta-dinamico", "v1/picos/br_mg_serra_do_cipo/previsao.binarypb"),
        undefined,
      );
      // 2. Erro em limpar_celulas_orfas_clima reportado ao Sentry e hash anterior preservado para retentativa!
      assert.ok(
        sentryFake.eventos.some((e) =>
          e.fingerprint?.[0] === "limpar-celulas-orfas-clima-erro"
        ),
      );
      assert.equal(
        (estadoOrq.cache_estado_tempo_real as Record<string, unknown>)
          .ultimo_hash_limpeza_celulas_orfas,
        "hash-catalogo-anterior",
      );
      // 3. Falha total de gravação Data Lake v2 (0 sucessos, >0 falhas) registrada como status "falha"
      assert.equal(j.saude_fontes.arquivamento_r2_historico.status, "falha");
    } finally {
      servidor.close();
    }
  },
);

test(
  "index (PEA-0040 Escala anti-flaky): fixture sintética fixa de 500 picos públicos + 55 pontos privados valida deduplicação, segregação e estado_picos leve < 200 KB",
  () => {
    // 500 picos públicos agrupados em 20 maciços de escalada no Brasil (25 picos por maciço)
    const picos500 = Array.from({ length: 500 }, (_, i) => {
      const macico = Math.floor(i / 25);
      const local = i % 25;
      const latBase = -23.5 + (macico % 5) * 2.2;
      const lonBase = -48.0 + Math.floor(macico / 5) * 2.5;
      return {
        id: `br_mg_pico_${String(i).padStart(3, "0")}`,
        latitude: latBase + (local % 5) * 0.015,
        longitude: lonBase + Math.floor(local / 5) * 0.015,
      };
    });
    // 55 pontos privados (20 compartilhando maciços públicos + 35 distribuídos em todo o Brasil)
    const calibracao55 = Array.from({ length: 55 }, (_, i) => ({
      id: `cal_pt_${String(i).padStart(2, "0")}`,
      latitude: i < 20 ? picos500[i * 25].latitude : -1.5 - (i - 20) * 0.8,
      longitude: i < 20 ? picos500[i * 25].longitude : -60.0 + ((i - 20) % 7) * 3.5,
    }));

    for (const fonteId of FONTES_PREVISAO_TODAS) {
      const def = obterDefinicaoFonte(fonteId)!;
      const dedup = deduplicarPontosPorGrade({
        picosPublicos: picos500,
        pontosCalibracao: calibracao55,
        passoGraus: def.gradeDeduplicacaoGraus!,
      });
      // Deduplicação reduz drasticamente 500 picos para ~20-80 células públicas!
      assert.ok(
        dedup.celulasPublicas.length < 150,
        `${fonteId}: esperava < 150 células públicas para 500 picos agrupados, obteve ${dedup.celulasPublicas.length}`,
      );
      // Zero interseção entre células públicas e exclusivas de calibração
      const pubIds = new Set(dedup.celulasPublicas.map((c) => c.celulaId));
      for (const cal of dedup.celulasExclusivasCalibracao) {
        assert.equal(pubIds.has(cal.celulaId), false);
      }
      assert.equal(
        dedup.celulasTodas.length,
        dedup.celulasPublicas.length + dedup.celulasExclusivasCalibracao.length,
      );
      // Consistência 100% de escopo_por_fonte
      for (const pt of calibracao55) {
        const cid = dedup.mapaCalibracaoParaCelula[pt.id];
        assert.equal(
          dedup.mapaEscopoCalibracao[pt.id],
          pubIds.has(cid) ? "publico" : "calibracao",
        );
      }
    }

    // estado_picos leve para 500 picos (sem series_por_fonte) ocupa < 200 KB em JSON
    const estadoPicos500 = Object.fromEntries(
      picos500.map((p) => [
        p.id,
        {
          checksum_sha256_previsao_publicado: "a".repeat(64),
          atualizado_em: "2026-12-26T15:00:00.000Z",
          alertas_atualizados_em: "",
          alertas_inmet: [],
        },
      ]),
    );
    const tamanhoBytes = new TextEncoder().encode(JSON.stringify(estadoPicos500)).byteLength;
    assert.ok(
      tamanhoBytes < 200 * 1024,
      `estado_picos para 500 picos deve ficar < 200 KB, obteve ${tamanhoBytes} bytes`,
    );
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
  "index (PEA-0035 + sanitização + cota 80% + guarda pré-publicação): isola WeatherNext, sanitiza -0.02/-999 na fronteira pública preservando dado bruto v2, alerta cota 80% e bloqueia artefatos inválidos",
  async () => {
    const sentryFake = new RelatorSentryFake();
    const cronsFake = new RelatorSentryCronsFake();
    const r2Fake = new PublicadorR2Fake();
    const pngVazio = await gerarPngRgba256(0, 0, 0, 0);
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
    bqFake.definirRodadasDisponiveis([
      {
        initTimeUtc: "2026-12-22T00:00:00Z",
        horizonteHoras: 360,
        celulas: [
          {
            lat: -19.3,
            lon: -43.6,
            horas: Array.from({ length: 360 }, (_, i) => ({
              hours: i + 1,
              temperature_2m_mean: i === 0 ? 1234.5678 : 298.15,
            })),
          },
        ],
      },
    ]);

    const estadoCelulasBanco = new Map<string, LinhaEstadoCelulaClima>();
    let estadoOrq: Record<string, unknown> = {
      chave: "principal",
      ultima_atualizacao_por_fonte: {},
      ultimo_quadro_pardig_utc: "2026-12-22T00:00:00.000Z",
      ultima_data_arquivada_utc: "2026-12-21",
      backoff_por_fonte: {},
      saude_fontes: {},
      cache_met_norway_por_pico: {
        "g0.09:-99.000,-99.000": { expires_em: "2026-12-26T15:00:00Z" },
      },
      cache_estado_tempo_real: {
        ultimo_init_weathernext_utc: "2026-12-21T23:00:00Z",
        mes_cota_bigquery_utc: "2026-12",
        bytes_cobrados_bigquery_mes: LIMIAR_ALERTA_COTA_BIGQUERY_BYTES - 1,
      },
      estado_picos: {},
    };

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
        json([estadoOrq]);
        return;
      }
      if (u.pathname === ROTA_ESTADO_CELULAS_CLIMA) {
        servirPaginadoRange(req, res, [...estadoCelulasBanco.values()]);
        return;
      }
      if (u.pathname === ROTA_RPC_UPSERT_ESTADO_CELULAS) {
        const p = JSON.parse(await lerCorpoHttp(req)) as { p_linhas: LinhaEstadoCelulaClima[] };
        for (const l of p.p_linhas) estadoCelulasBanco.set(`${l.fonte_id}::${l.celula_id}`, l);
        res.writeHead(200).end(String(p.p_linhas.length));
        return;
      }
      if (u.pathname === ROTA_RPC_SALVAR_ESTADO_ORQUESTRADOR) {
        const p = JSON.parse(await lerCorpoHttp(req));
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
      if (
        u.pathname === ROTA_PONTOS_CALIBRACAO_PRIVADOS ||
        u.pathname === ROTA_CACHE_CADASTRO_CEMADEN ||
        u.pathname === ROTA_CONSULTAR_HISTORICO_CHUVA_PICOS ||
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
      if (u.pathname.startsWith("/open-meteo/")) {
        const tempos = Array.from({ length: 150 }, (_, i) => {
          const d = new Date(Date.parse("2026-12-22T08:00:00Z") + i * 3_600_000);
          return d.toISOString().slice(0, 16);
        });
        json({
          elevation: 1120,
          hourly: {
            time: tempos,
            temperature_2m: tempos.map(() => 22.0),
            precipitation: tempos.map((_, i) => (i < 6 ? -0.02 : i === 6 ? -999 : 0.0)),
            cloud_cover: tempos.map(() => 45.0),
          },
        });
        return;
      }
      if (u.pathname === "/met-norway/complete") {
        json({ properties: { meta: { updated_at: "2026-12-22T08:00:00Z" }, timeseries: [] } });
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
      let relogioAtual = new Date("2026-12-22T08:13:00.000Z");
      const vars: Record<string, string> = {
        SUPABASE_URL: base,
        SUPABASE_SERVICE_ROLE_KEY: "sr",
        ARESTA_SERVING_INDICE_URL: `${base}/v4/indice.binarypb`,
        NASA_FIRMS_MAP_KEY: "",
        GCP_WEATHERNEXT_SA_JSON: credenciaisJsonLocal,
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
          urlBaseBigQuery: servidorBq.urlBaseBigQuery,
        })(
          new Request(`${base}/sync`, {
            method: "POST",
            headers: { Authorization: "Bearer sr" },
          }),
        );

      const r1 = await executar();
      assert.equal(r1.status, 200);

      // Público: 120h saneado (0 nos -0.02, NaN no -999) e zero vazamento de 961.42 °C do WeatherNext
      const prevPub = decodificarPrevisaoPicoDetalhada(
        r2Fake.obterObjeto("aresta-dinamico", "v1/picos/br_mg_serra_do_cipo/previsao.binarypb")!.corpo,
      );
      assert.equal(prevPub.series[0].horizonte_horas, 120);
      assert.deepEqual(prevPub.series[0].chuva_mm.slice(0, 6), [0, 0, 0, 0, 0, 0]);
      assert.ok(Number.isNaN(prevPub.series[0].chuva_mm[6]));

      const prevYaml = new TextDecoder().decode(
        r2Fake.obterObjeto("aresta-dinamico", "v1/picos/br_mg_serra_do_cipo/previsao.yaml")!.corpo,
      );
      assert.ok(!prevYaml.includes("weathernext_3"));
      assert.ok(!prevYaml.includes("961.42"));

      // Privado v2: horizonte bruto 120h (corte público da API Open-Meteo) com -0.02 e -999 intactos!
      const pubOm = r2Fake.publicacoes.find((p) =>
        p.chave.startsWith("v2/previsoes/") && p.chave.includes("open_meteo_")
      )!;
      const decOm = await descomprimirJsonGzip<MicroArquivoPrevisaoR2>(pubOm.corpo);
      const serieBruta = Object.values(decOm.previsoes_por_celula)[0];
      assert.equal(serieBruta.horizonte_horas, 120);
      assert.deepEqual(serieBruta.chuva_mm?.slice(0, 8), [-0.02, -0.02, -0.02, -0.02, -0.02, -0.02, -999, 0]);

      // Sentry recebeu warning de anomalia física -999 e alerta cota BigQuery >= 80%
      assert.ok(sentryFake.eventos.some((e) => e.fingerprint?.[0] === "clima-anomalia-fisica-fonte"));
      assert.ok(sentryFake.eventos.some((e) => e.fingerprint?.includes("bigquery-cota-mensal-80-pct")));

      // Guarda pré-publicação bloqueia escrita R2 quando checksum comunitário está corrompido
      (estadoOrq.estado_picos as Record<string, Record<string, unknown>>).br_mg_serra_do_cipo
        .checksum_sha256_comunidade_publicado = "sha-corrompido";
      relogioAtual = new Date("2026-12-22T08:23:00.000Z");
      const r2 = await executar();
      assert.equal(r2.status, 200);
      const j2 = await r2.json();
      assert.equal(j2.saude_fontes.publicacao_r2_dinamico.status, "falha");
    } finally {
      await servidorBq.encerrar();
      servidor.close();
    }
  },
);

test(
  "index (PEA-0037 + auditoria infra + guarda CPU): publica LICENCA.txt e comunidade ODbL, limpa fila pós-commit e audita pg_net/pg_cron/banco 400MB",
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
        if (params.chave === "v1/indice.binarypb") ordemOperacoes.push("indice_r2");
        return res;
      },
      removerObjeto: (params: Parameters<PublicadorR2Fake["removerObjeto"]>[0]) =>
        r2Fake.removerObjeto(params),
    };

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
      if (u.pathname === ROTA_ESTADO_CELULAS_CLIMA || u.pathname === ROTA_PONTOS_CALIBRACAO_PRIVADOS) {
        json([]);
        return;
      }
      if (u.pathname === ROTA_RPC_SALVAR_ESTADO_ORQUESTRADOR) {
        const p = JSON.parse(await lerCorpoHttp(req));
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
        // Após a etapa comunitária concluir e o CEMADEN rodar, simula CPU estourada para a guarda climática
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
        relogio: () => new Date("2026-12-22T03:05:00.000Z"), // 00:05 BRT -> fecha histórico 21/12
        limiteCpuMs: 1_400,
        lerCpuMs: () => cpuSimuladaMs,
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
      assert.ok(r2Fake.obterObjeto("aresta-dinamico", chaveLic));
      assert.ok(r2Fake.obterObjeto("aresta-dinamico", chaveComYaml));
      const comDec = decodificarComunidadePico(
        r2Fake.obterObjeto("aresta-dinamico", chaveComBin)!.corpo,
      );
      assert.equal(comDec.escaladas[0].votos_grau[0].delta_grau, 0);

      const indiceDec = decodificarIndiceDinamico(
        r2Fake.obterObjeto("aresta-dinamico", "v1/indice.binarypb")!.corpo,
      );
      assert.ok(
        indiceDec.resumos_picos[0].arquivos.some(
          (a) => a.tipo === TipoArtefatoDinamico_Enum.COMUNIDADE,
        ),
      );
      assert.equal(indiceDec.resumos_picos[0].alerta_inmet_maximo, NivelAlertaInmet_Enum.NENHUM);

      // Ordem estrita pós-commit: indice_r2 -> salvar_estado -> delete_pendentes
      const idxIndice = ordemOperacoes.indexOf("indice_r2");
      const idxEstado = ordemOperacoes.indexOf("salvar_estado");
      const idxDelete = ordemOperacoes.indexOf("delete_pendentes");
      assert.ok(idxIndice >= 0 && idxEstado > idxIndice && idxDelete > idxEstado);

      // Guarda de CPU + auditoria de infra reportados ao Sentry
      assert.ok(sentryFake.eventos.some((e) => e.extras?.motivo === "cpu"));
      assert.ok(sentryFake.eventos.some((e) => e.tags?.origem === "pg_net_auditoria"));
      assert.ok(sentryFake.eventos.some((e) => e.tags?.origem === "pg_cron_auditoria"));
      assert.ok(sentryFake.eventos.some((e) => e.fingerprint?.[0] === "supabase-infra-banco-capacidade"));
    } finally {
      servidor.close();
    }
  },
);

test(
  "index (Issue #100): coleta parcial Open-Meteo persiste células obtidas, entra em backoff sem avançar ultima_atualizacao_por_fonte e recupera no retry seguinte",
  async () => {
    const sentryFake = new RelatorSentryFake();
    const cronsFake = new RelatorSentryCronsFake();
    const r2Fake = new PublicadorR2Fake();
    const pngVazio = await gerarPngRgba256(0, 0, 0, 0);
    // 26 picos em células distintas de 0.15° -> fatiados em 2 lotes (25 + 1) no open_meteo_gem
    const picos26 = Array.from({ length: 26 }, (_, i) => {
      const lat = Number((-15 - i * 0.25).toFixed(2));
      const lon = -44.0;
      return {
        id: `br_mg_pico_${String(i).padStart(2, "0")}`,
        latE7: Math.round(lat * 1e7),
        lonE7: Math.round(lon * 1e7),
        latitude: lat,
        longitude: lon,
      };
    });
    const indiceBytes = construirIndiceBinaryPb(picos26);
    const hashViario = calcularHashCatalogoViario(picos26);

    const estadoCelulasBanco = new Map<string, LinhaEstadoCelulaClima>();
    const ultimaRodadaGemAnterior = "2026-12-26T17:53:00.000Z";
    const atualizacaoRecenteOutras = "2026-12-27T05:43:00.000Z";
    // Pré-popula 1 célula por fonte pública (exceto o próprio gem já populado na rodada anterior)
    // para que apenas open_meteo_gem esteja vencido no slot 5 (:53)
    for (
      const [fid, grade] of [
        ["open_meteo_ecmwf_ifs", 0.09],
        ["open_meteo_ecmwf_aifs", 0.25],
        ["open_meteo_gfs", 0.125],
        ["open_meteo_icon", 0.125],
        ["open_meteo_ukmo", 0.09],
        ["met_norway", 0.09],
        ["open_meteo_gem", 0.15],
      ] as const
    ) {
      estadoCelulasBanco.set(`${fid}::g${grade}:-15.000,-44.000`, {
        fonte_id: fid,
        celula_id: `g${grade}:-15.000,-44.000`,
        grade_graus: grade,
        latitude_celula: -15.0,
        longitude_celula: -44.0,
        altitude_modelo_m: 900,
        rodada_modelo_utc: null,
        serie_120h: {
          fonte_id: fid,
          nome_fonte: fid,
          coletado_em: fid === "open_meteo_gem"
            ? ultimaRodadaGemAnterior
            : atualizacaoRecenteOutras,
          rodada_modelo_utc: "",
          inicio_utc: "2026-12-26T18:00:00Z",
          passo_horas: 1,
          horizonte_horas: 1,
          resolucao_nativa_horas: 3,
          temp_c: [20],
        },
      });
    }

    let estadoOrq: Record<string, unknown> = {
      chave: "principal",
      ultima_atualizacao_por_fonte: {
        open_meteo_ecmwf_ifs: atualizacaoRecenteOutras,
        open_meteo_ecmwf_aifs: atualizacaoRecenteOutras,
        open_meteo_gfs: atualizacaoRecenteOutras,
        open_meteo_icon: atualizacaoRecenteOutras,
        open_meteo_ukmo: atualizacaoRecenteOutras,
        met_norway: atualizacaoRecenteOutras,
        open_meteo_gem: ultimaRodadaGemAnterior,
        nasa_firms_inpe: atualizacaoRecenteOutras,
        inmet_avisos: atualizacaoRecenteOutras,
        leitura_altimetria_supabase: atualizacaoRecenteOutras,
        leitura_malha_viaria_supabase: atualizacaoRecenteOutras,
      },
      ultimo_quadro_pardig_utc: "2026-12-27T05:50:00.000Z",
      ultima_data_arquivada_utc: "2026-12-26",
      backoff_por_fonte: {},
      saude_fontes: {
        open_meteo_gem: {
          status: "ok",
          verificado_em: ultimaRodadaGemAnterior,
          detalhe: "26 células (240 h, 2 lotes)",
        },
        leitura_altimetria_supabase: {
          status: "ok",
          verificado_em: atualizacaoRecenteOutras,
          detalhe: "ok",
        },
        leitura_malha_viaria_supabase: {
          status: "ok",
          verificado_em: atualizacaoRecenteOutras,
          detalhe: "ok",
        },
        overpass_osm: {
          status: "ok",
          verificado_em: atualizacaoRecenteOutras,
          detalhe: "ok",
        },
      },
      cache_met_norway_por_pico: {},
      cache_estado_tempo_real: {
        ultimo_hash_limpeza_celulas_orfas: hashViario,
        altimetria_verificada_em: atualizacaoRecenteOutras,
        altimetria_hash_picos: hashViario,
        altitudes_por_pico: Object.fromEntries(picos26.map((p) => [p.id, 900])),
        malha_viaria_verificada_em: atualizacaoRecenteOutras,
        malha_viaria_hash_picos: hashViario,
      },
      estado_picos: {},
    };

    let modoGem: "lote1_falha" | "tudo_ok" = "lote1_falha";
    let lotesGemNoTick = 0;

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
        json([estadoOrq]);
        return;
      }
      if (u.pathname === ROTA_ESTADO_CELULAS_CLIMA) {
        servirPaginadoRange(req, res, [...estadoCelulasBanco.values()]);
        return;
      }
      if (u.pathname === ROTA_RPC_UPSERT_ESTADO_CELULAS) {
        const p = JSON.parse(await lerCorpoHttp(req)) as {
          p_linhas: LinhaEstadoCelulaClima[];
        };
        for (const l of p.p_linhas) {
          estadoCelulasBanco.set(`${l.fonte_id}::${l.celula_id}`, l);
        }
        res.writeHead(200).end(String(p.p_linhas.length));
        return;
      }
      if (u.pathname === ROTA_RPC_SALVAR_ESTADO_ORQUESTRADOR) {
        const p = JSON.parse(await lerCorpoHttp(req));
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
        u.pathname === ROTA_PONTOS_CALIBRACAO_PRIVADOS ||
        u.pathname === ROTA_CACHE_CADASTRO_CEMADEN ||
        u.pathname === ROTA_CONSULTAR_HISTORICO_CHUVA_PICOS ||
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
        await lerCorpoHttp(req);
        res.writeHead(200).end("0");
        return;
      }
      if (u.pathname === "/public/weather-maps.json") {
        json({ host: base, radar: { past: [{ time: 1798350000, path: "/v2/radar/1" }] } });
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
      if (u.pathname === "/open-meteo/v1/forecast") {
        lotesGemNoTick++;
        const lats = (u.searchParams.get("latitude") ?? "").split(",").filter(Boolean);
        if (modoGem === "lote1_falha" && lotesGemNoTick === 1) {
          res.writeHead(504).end("Upstream Timeout");
          return;
        }
        const montar = () => ({
          elevation: 900,
          hourly: {
            time: ["2026-12-27T06:00"],
            temperature_2m: [21.0],
            precipitation: [0.0],
          },
        });
        json(lats.length > 1 ? lats.map(() => montar()) : montar());
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      let relogioAtual = new Date("2026-12-27T05:53:00.000Z"); // slot 5, 720 min desde 17:53Z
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

      // Tick 1 (05:53Z): Lote 1 falha, Lote 2 (1 célula) passa -> status "parcial"
      // Deve persistir a célula recebida, entrar em backoff SEM avançar ultima_atualizacao_por_fonte e SEM alertar Sentry na 1ª falha
      lotesGemNoTick = 0;
      const r1 = await executar();
      assert.equal(r1.status, 200);
      const j1 = await r1.json();
      assert.equal(j1.saude_fontes.open_meteo_gem.status, "parcial");
      assert.equal(lotesGemNoTick, 2);
      assert.equal(
        (estadoOrq.ultima_atualizacao_por_fonte as Record<string, string>)
          .open_meteo_gem,
        ultimaRodadaGemAnterior,
      );
      const backoff1 = (
        estadoOrq.backoff_por_fonte as Record<
          string,
          { falhas_consecutivas: number; proximo_retry_em: string }
        >
      ).open_meteo_gem;
      assert.ok(backoff1, "open_meteo_gem parcial deve entrar em backoff");
      assert.equal(backoff1.falhas_consecutivas, 1);
      assert.equal(backoff1.proximo_retry_em, "2026-12-27T06:02:00.000Z");
      assert.equal(
        sentryFake.eventos.filter((e) => e.tags?.fonte === "open_meteo_gem").length,
        0,
      );

      // Tick 2 (06:53Z, 1 h depois — slot 5 / atraso severo): continua parcial -> 2º ciclo real dispara alerta no Sentry!
      lotesGemNoTick = 0;
      relogioAtual = new Date("2026-12-27T06:53:00.000Z");
      const r2 = await executar();
      assert.equal(r2.status, 200);
      assert.equal(lotesGemNoTick, 2);
      assert.equal(
        (estadoOrq.ultima_atualizacao_por_fonte as Record<string, string>)
          .open_meteo_gem,
        ultimaRodadaGemAnterior,
      );
      assert.equal(
        sentryFake.eventos.filter((e) => e.tags?.fonte === "open_meteo_gem").length,
        1,
      );

      // Tick 3 (07:13Z, após backoff de 19 min expirar e já em atraso severo): recupera 26/26 células -> ok, avança ultima_atualizacao e limpa backoff!
      modoGem = "tudo_ok";
      lotesGemNoTick = 0;
      relogioAtual = new Date("2026-12-27T07:13:00.000Z");
      const r3 = await executar();
      assert.equal(r3.status, 200);
      const j3 = await r3.json();
      assert.equal(j3.saude_fontes.open_meteo_gem.status, "ok");
      assert.equal(lotesGemNoTick, 2);
      assert.equal(
        (estadoOrq.ultima_atualizacao_por_fonte as Record<string, string>)
          .open_meteo_gem,
        "2026-12-27T07:13:00.000Z",
      );
      assert.equal(
        (estadoOrq.backoff_por_fonte as Record<string, unknown>).open_meteo_gem,
        undefined,
      );
    } finally {
      servidor.close();
    }
  },
);

test(
  "index (MET Norway multi-tick): descarta ciclo expirado (>=5h), fatia em lotes com continuação fora do slot 5, preserva ciclo em lote parcial e avança ultima_atualizacao apenas ao zerar pendentes",
  async () => {
    const sentryFake = new RelatorSentryFake();
    const cronsFake = new RelatorSentryCronsFake();
    const r2Fake = new PublicadorR2Fake();
    const pngVazio = await gerarPngRgba256(0, 0, 0, 0);
    const picos3 = [
      { id: "br_mg_lote_a", latE7: -190800000, lonE7: -434700000, latitude: -19.08, longitude: -43.47 },
      { id: "br_mg_lote_b", latE7: -198000000, lonE7: -439200000, latitude: -19.8, longitude: -43.92 },
      { id: "br_rj_lote_c", latE7: -224100000, lonE7: -429300000, latitude: -22.41, longitude: -42.93 },
    ];
    const indiceBytes = construirIndiceBinaryPb(picos3);
    const hashViario = calcularHashCatalogoViario(picos3);

    const estadoCelulasBanco = new Map<string, LinhaEstadoCelulaClima>();
    const ultimaMetAnterior = "2026-12-27T06:50:00.000Z";
    const atualizacaoRecenteOutras = "2026-12-27T12:43:00.000Z";
    for (
      const [fid, grade] of [
        ["open_meteo_ecmwf_ifs", 0.09],
        ["open_meteo_ecmwf_aifs", 0.25],
        ["open_meteo_gfs", 0.125],
        ["open_meteo_icon", 0.125],
        ["open_meteo_ukmo", 0.09],
        ["open_meteo_gem", 0.15],
        ["met_norway", 0.09],
      ] as const
    ) {
      estadoCelulasBanco.set(`${fid}::g${grade}:-19.080,-43.470`, {
        fonte_id: fid,
        celula_id: `g${grade}:-19.080,-43.470`,
        grade_graus: grade,
        latitude_celula: -19.08,
        longitude_celula: -43.47,
        altitude_modelo_m: 900,
        rodada_modelo_utc: "2026-12-27T06:00:00Z",
        serie_120h: {
          fonte_id: fid,
          nome_fonte: fid,
          coletado_em: fid === "met_norway"
            ? ultimaMetAnterior
            : atualizacaoRecenteOutras,
          rodada_modelo_utc: "2026-12-27T06:00:00Z",
          inicio_utc: "2026-12-27T06:00:00Z",
          passo_horas: 1,
          horizonte_horas: 1,
          resolucao_nativa_horas: 1,
          temp_c: [20],
        },
      });
    }

    let estadoOrq: Record<string, unknown> = {
      chave: "principal",
      ultima_atualizacao_por_fonte: {
        open_meteo_ecmwf_ifs: atualizacaoRecenteOutras,
        open_meteo_ecmwf_aifs: atualizacaoRecenteOutras,
        open_meteo_gfs: atualizacaoRecenteOutras,
        open_meteo_icon: atualizacaoRecenteOutras,
        open_meteo_ukmo: atualizacaoRecenteOutras,
        open_meteo_gem: atualizacaoRecenteOutras,
        met_norway: ultimaMetAnterior,
        nasa_firms_inpe: atualizacaoRecenteOutras,
        inmet_avisos: atualizacaoRecenteOutras,
        leitura_altimetria_supabase: atualizacaoRecenteOutras,
        leitura_malha_viaria_supabase: atualizacaoRecenteOutras,
      },
      ultimo_quadro_pardig_utc: "2026-12-27T12:50:00.000Z",
      ultima_data_arquivada_utc: "2026-12-26",
      backoff_por_fonte: {},
      saude_fontes: {
        leitura_altimetria_supabase: { status: "ok", verificado_em: atualizacaoRecenteOutras, detalhe: "ok" },
        leitura_malha_viaria_supabase: { status: "ok", verificado_em: atualizacaoRecenteOutras, detalhe: "ok" },
        overpass_osm: { status: "ok", verificado_em: atualizacaoRecenteOutras, detalhe: "ok" },
      },
      cache_met_norway_por_pico: {},
      cache_estado_tempo_real: {
        ultimo_hash_limpeza_celulas_orfas: hashViario,
        altimetria_verificada_em: atualizacaoRecenteOutras,
        altimetria_hash_picos: hashViario,
        altitudes_por_pico: Object.fromEntries(picos3.map((p) => [p.id, 900])),
        malha_viaria_verificada_em: atualizacaoRecenteOutras,
        malha_viaria_hash_picos: hashViario,
        // Ciclo antigo (> 5h) deve ser descartado antes de iniciar novo ciclo limpo
        met_norway_ciclo_iniciado_em: "2026-12-27T07:00:00.000Z",
      },
      estado_picos: {},
    };

    const chamadasMetCoords: string[] = [];
    let falharSegundaChamadaMet = true;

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
        json([estadoOrq]);
        return;
      }
      if (u.pathname === ROTA_ESTADO_CELULAS_CLIMA) {
        json([...estadoCelulasBanco.values()]);
        return;
      }
      if (u.pathname === ROTA_PONTOS_CALIBRACAO_PRIVADOS) {
        json([]);
        return;
      }
      if (u.pathname === ROTA_RPC_UPSERT_ESTADO_CELULAS) {
        const p = JSON.parse(await lerCorpoHttp(req)) as { p_linhas: LinhaEstadoCelulaClima[] };
        for (const l of p.p_linhas) {
          estadoCelulasBanco.set(`${l.fonte_id}::${l.celula_id}`, l);
        }
        res.writeHead(200).end(String(p.p_linhas.length));
        return;
      }
      if (u.pathname === ROTA_RPC_SALVAR_ESTADO_ORQUESTRADOR) {
        const p = JSON.parse(await lerCorpoHttp(req));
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
        await lerCorpoHttp(req);
        res.writeHead(200).end("0");
        return;
      }
      if (u.pathname === "/cemaden/cadastro.json") {
        res.writeHead(200).end("jsonCallback({\"estacoes\":[]})");
        return;
      }
      if (u.pathname === "/cemaden/leituras.php") {
        json({ cemaden: [] });
        return;
      }
      if (u.pathname === "/public/weather-maps.json") {
        json({ host: base, radar: { past: [{ time: 1798375800, path: "/r/1" }] } });
        return;
      }
      if (u.pathname.startsWith("/r/1/") || u.pathname.startsWith("/v2/coverage/")) {
        res.writeHead(200, { "content-type": "image/png" }).end(pngVazio);
        return;
      }
      if (u.pathname === "/met-norway/complete") {
        chamadasMetCoords.push(`${u.searchParams.get("lat")},${u.searchParams.get("lon")}`);
        if (falharSegundaChamadaMet && chamadasMetCoords.length === 2) {
          falharSegundaChamadaMet = false;
          res.writeHead(503).end("erro transitorio celula 2");
          return;
        }
        res.writeHead(200, {
          "content-type": "application/json",
          Expires: "Sun, 27 Dec 2026 12:55:00 GMT",
          "Last-Modified": "Sun, 27 Dec 2026 12:00:00 GMT",
        });
        res.end(
          JSON.stringify({
            geometry: { type: "Point", coordinates: [-43.5, -19.1, 900] },
            properties: {
              meta: { updated_at: "2026-12-27T12:00:00Z" },
              timeseries: [
                {
                  time: "2026-12-27T13:00:00Z",
                  data: {
                    instant: { details: { air_temperature: 23.0 } },
                    next_1_hours: { details: { precipitation_amount: 0.0 } },
                  },
                },
              ],
            },
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

    try {
      let relogioAtual = new Date("2026-12-27T12:53:00.000Z"); // slot 5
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
          urlCemadenCadastroJsonp: `${base}/cemaden/cadastro.json`,
          urlCemadenLeiturasUfBase: `${base}/cemaden/leituras.php`,
          urlBaseOpenMeteo: `${base}/open-meteo/v1/forecast`,
          urlBaseMetNorway: `${base}/met-norway/complete`,
          maxCelulasMetNorwayPorTick: 2,
          urlAlertasInmet: `${base}/inmet/avisos`,
          urlBasePardig: `${base}/pardig`,
        })(
          new Request(`${base}/sync`, {
            method: "POST",
            headers: { Authorization: "Bearer sr" },
          }),
        );

      // Tick 1 (12:53Z, slot 5): ciclo antigo 07:00Z é descartado; lote de 2 tem 1 sucesso + 1 erro 503 -> "parcial",
      // grava met_norway_ciclo_iniciado_em = 12:53Z, entra em backoff (9 min) e NÃO avança ultima_atualizacao_por_fonte
      const r1 = await executar();
      assert.equal(r1.status, 200);
      const j1 = await r1.json();
      assert.equal(j1.saude_fontes.met_norway.status, "parcial");
      assert.equal(chamadasMetCoords.length, 2);
      assert.equal(
        (estadoOrq.cache_estado_tempo_real as Record<string, unknown>).met_norway_ciclo_iniciado_em,
        "2026-12-27T12:53:00.000Z",
      );
      assert.equal(
        (estadoOrq.ultima_atualizacao_por_fonte as Record<string, string>).met_norway,
        ultimaMetAnterior,
      );

      // Tick 2 (13:03Z, slot 0 — fora do slot 5, após backoff 13:02Z): continuação via fontesEmContinuacao!
      // Pula a 1ª célula já verificada às 12:53Z (mesmo após Expires 12:55Z) e coleta exatamente as 2 restantes (célula 2 + célula 3),
      // zerando pendentes, limpando met_norway_ciclo_iniciado_em e avançando ultima_atualizacao_por_fonte!
      relogioAtual = new Date("2026-12-27T13:03:00.000Z");
      const r2 = await executar();
      assert.equal(r2.status, 200);
      const j2 = await r2.json();
      assert.equal(j2.saude_fontes.met_norway.status, "ok");
      assert.equal(chamadasMetCoords.length, 4); // 2 no tick 1 + 2 no tick 2 (zero reconsulta da célula 1!)
      assert.equal(
        (estadoOrq.cache_estado_tempo_real as Record<string, unknown>).met_norway_ciclo_iniciado_em,
        undefined,
      );
      assert.equal(
        (estadoOrq.ultima_atualizacao_por_fonte as Record<string, string>).met_norway,
        "2026-12-27T13:03:00.000Z",
      );

      // Tick 3 (19:53Z, novo ciclo com max 1 célula/tick): 1 sucesso + 2 pendentes -> status "ok",
      // persiste met_norway_ciclo_iniciado_em sem avançar ultima_atualizacao_por_fonte
      relogioAtual = new Date("2026-12-27T19:53:00.000Z");
      const r3 = await criarManipuladorAtualizarDadosDinamicos({
        obterVariavelAmbiente: (k) => vars[k],
        relatorSentry: sentryFake,
        relatorSentryCrons: cronsFake,
        publicadorR2: r2Fake,
        relogio: () => relogioAtual,
        urlRainViewerMapas: `${base}/public/weather-maps.json`,
        urlCemadenCadastroJsonp: `${base}/cemaden/cadastro.json`,
        urlCemadenLeiturasUfBase: `${base}/cemaden/leituras.php`,
        urlBaseOpenMeteo: `${base}/open-meteo/v1/forecast`,
        urlBaseMetNorway: `${base}/met-norway/complete`,
        maxCelulasMetNorwayPorTick: 1,
        urlAlertasInmet: `${base}/inmet/avisos`,
        urlBasePardig: `${base}/pardig`,
      })(
        new Request(`${base}/sync`, {
          method: "POST",
          headers: { Authorization: "Bearer sr" },
        }),
      );
      assert.equal(r3.status, 200);
      const j3 = await r3.json();
      assert.equal(j3.saude_fontes.met_norway.status, "ok");
      assert.equal(
        (estadoOrq.cache_estado_tempo_real as Record<string, unknown>).met_norway_ciclo_iniciado_em,
        "2026-12-27T19:53:00.000Z",
      );
      assert.equal(
        (estadoOrq.ultima_atualizacao_por_fonte as Record<string, string>).met_norway,
        "2026-12-27T13:03:00.000Z",
      );
    } finally {
      servidor.close();
    }
  },
);
