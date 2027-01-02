// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Domínio de saúde das 13 fontes climáticas e explorador de epochs em 3 camadas
 * (`atual` em R2 `aresta-dinamico`, `hot` em R2 `aresta-clima-historico/v2/` e
 * `cold` no Google Drive via `IndiceTarArquivoFrio` + `GET Range` `HTTP 206`).
 */

import {
  type CatalogoPontosDiaR2,
  type IndiceTarArquivoFrio,
  type MicroArquivoPrevisaoR2,
  type PontoCatalogoDiaR2,
  ROTA_OBTER_ESTADO_CONSENSO_META,
  ROTA_OBTER_INDICE_DINAMICO,
} from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import type {
  DiaEpochsClima,
  ItemArquivoEpochClima,
  LinhaLogSaudeClima,
  ParametrosConteudoEpochClima,
  RespostaEpochAtualClima,
  RespostaListarEpochsClima,
  RespostaSaudeClimaPainel,
  ResumoPontoClimaPainel,
  ResumoSaudeFonteClima,
} from "../../../aresta_api/openapi/generated/ts/painel.ts";
import {
  decodificarEstadoConsensoClima,
  decodificarIndiceDinamico,
  decodificarShardConsensoClima,
  type SaudeFonteDinamica,
  StatusSaudeFonteDinamica_Enum,
} from "../../../aresta_api/proto/generated/ts/dinamico.ts";
import { decodificarIndice } from "../../../aresta_api/proto/generated/ts/indice.ts";
import {
  type InterfaceRelatorSentry,
  relatarErroSentry,
} from "../../../supabase/functions/compartilhado/relator_sentry.ts";
import type { InterfaceClienteGoogleDrive } from "./cliente_google_drive.ts";
import {
  ErroDominioPainel,
  type InterfaceClienteSupabasePainel,
} from "./cliente_supabase_painel.ts";
import {
  type BucketR2Compativel,
  lerLinhasPeriodoR2,
  type MetadadosObjetoListadoR2,
} from "./repositorio_logs_r2.ts";
import {
  CABECALHOS_SEGURANCA_PAINEL,
  formatarDataUtc,
  parsearDataUtcEstrita,
  responderJsonPainel,
} from "./seguranca.ts";

const REGEX_CARIMBO_ALERTA_SENTRY =
  /\s*\[(?:alerta_sentry_em|falhas_consecutivas)=[^\]]+\]/g;
const REGEX_SHA256_HEX = /^[0-9a-f]{64}$/i;
const REGEX_PONTO_ID = /^[A-Za-z0-9_-]{1,128}$/;
const REGEX_CHAVE_SHARD_CONSENSO_SEGURA =
  /^v2\/consenso\/shards\/s[0-9]{2,}\.binarypb$/;
const CHAVE_INDICE_DINAMICO = ROTA_OBTER_INDICE_DINAMICO.replace(/^\/+/, "");
const CHAVE_ESTADO_CONSENSO_META = ROTA_OBTER_ESTADO_CONSENSO_META.replace(
  /^\/+/,
  "",
);

const MAPA_PILAR_CONSENSO_PAINEL: Readonly<Record<string, string>> = {
  ecmwf_ifs: "open_meteo_ecmwf_ifs",
  ecmwf_aifs025_single: "open_meteo_ecmwf_aifs",
  ncep_gfs013: "open_meteo_gfs",
  dwd_icon_unificado: "open_meteo_icon",
  ukmo_global_deterministic_10km: "open_meteo_ukmo",
  weathernext_3: "weathernext_3",
};

const MAPA_PAINEL_PARA_PONTEIRO_OM_S3: Readonly<Record<string, string>> = {
  open_meteo_ecmwf_ifs: "ecmwf_ifs",
  open_meteo_ecmwf_aifs: "ecmwf_aifs025_single",
  open_meteo_gfs: "ncep_gfs013",
  open_meteo_icon: "dwd_icon_global_native",
  open_meteo_ukmo: "ukmo_global_deterministic_10km",
  open_meteo_gem: "cmc_gem_gdps_15km",
};

/** Catálogo canônico das 13 fontes climáticas exibidas no Painel Aresta. */
export const FONTES_CLIMA_PAINEL: ReadonlyArray<{
  fonte_id: string;
  nome_exibicao: string;
}> = [
  { fonte_id: "cemaden", nome_exibicao: "CEMADEN Pluviômetros" },
  { fonte_id: "rainviewer", nome_exibicao: "RainViewer Radar Doppler" },
  { fonte_id: "nasa_firms_inpe", nome_exibicao: "NASA FIRMS / INPE Queimadas" },
  { fonte_id: "pardig", nome_exibicao: "Google DeepMind PARDIG-NRT" },
  { fonte_id: "inmet_avisos", nome_exibicao: "INMET Avisos Meteorológicos" },
  { fonte_id: "open_meteo_ecmwf_ifs", nome_exibicao: "ECMWF IFS 9 km" },
  { fonte_id: "open_meteo_ecmwf_aifs", nome_exibicao: "ECMWF AIFS 0.25°" },
  { fonte_id: "open_meteo_gfs", nome_exibicao: "NOAA GFS Seamless" },
  { fonte_id: "open_meteo_icon", nome_exibicao: "DWD ICON Global" },
  { fonte_id: "open_meteo_ukmo", nome_exibicao: "UK Met Office Global 10 km" },
  { fonte_id: "met_norway", nome_exibicao: "MET Norway Locationforecast" },
  { fonte_id: "open_meteo_gem", nome_exibicao: "CMC GEM Global" },
  { fonte_id: "weathernext_3", nome_exibicao: "Google DeepMind WeatherNext 3 (0.1° — GCS Zarr v3)" },
];

/** Remove marcadores internos `[alerta_sentry_em=...]` e `[falhas_consecutivas=...]` do detalhe. */
export function limparMarcadoresSentryDetalhe(
  detalhe: string | null | undefined,
): string | null {
  if (!detalhe) return null;
  const limpo = detalhe.replace(REGEX_CARIMBO_ALERTA_SENTRY, "").trim();
  return limpo.length > 0 ? limpo : null;
}

/** Pagina integralmente um prefixo no R2 (`while (truncated && cursor)`) sem truncar em 1.000 objetos. */
export async function listarTodasChavesR2(
  bucket: BucketR2Compativel,
  prefixo: string,
): Promise<MetadadosObjetoListadoR2[]> {
  const todos: MetadadosObjetoListadoR2[] = [];
  let cursor: string | undefined;
  while (true) {
    const pagina = await bucket.list({ prefix: prefixo, cursor, limit: 1000 });
    todos.push(...pagina.objects);
    if (!pagina.truncated || !pagina.cursor) {
      break;
    }
    cursor = pagina.cursor;
  }
  return todos;
}

/** Carrega o mapa `id -> nome` dos picos públicos a partir de `v4/indice.binarypb` no `SERVING_BUCKET`. */
export async function carregarMapaNomesServing(
  bucketServing?: BucketR2Compativel,
): Promise<Map<string, string>> {
  const mapa = new Map<string, string>();
  if (!bucketServing) return mapa;
  const obj = await bucketServing.get("v4/indice.binarypb");
  if (!obj) return mapa;
  const indice = decodificarIndice(new Uint8Array(await obj.arrayBuffer()));
  for (const croqui of indice.croquis) {
    if (croqui.id && croqui.nome) {
      mapa.set(croqui.id, croqui.nome);
    }
  }
  return mapa;
}

async function carregarMapaUidPorSlugServing(
  bucketServing?: BucketR2Compativel,
): Promise<Map<string, string>> {
  const mapa = new Map<string, string>();
  if (!bucketServing) return mapa;
  const obj = await bucketServing.get("v4/indice.binarypb");
  if (!obj) return mapa;
  const indice = decodificarIndice(new Uint8Array(await obj.arrayBuffer()));
  for (const croqui of indice.croquis) {
    if (croqui.id && croqui.croqui_uid) {
      mapa.set(croqui.id, croqui.croqui_uid);
    }
  }
  return mapa;
}

async function descomprimirJsonGzip<T>(bytes: ArrayBuffer | Uint8Array): Promise<T> {
  const copia = bytes instanceof Uint8Array
    ? new Uint8Array(bytes)
    : new Uint8Array(bytes);
  const stream = new Blob([copia])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"));
  return JSON.parse(await new Response(stream).text()) as T;
}

interface EstadoColetaEstendidaR2 {
  ultimo_ts_weathernext3?: number;
  rodadas_coletadas_weathernext3?: unknown[];
  ultimo_ts_pardig_nrt?: number;
  quadros_coletados_pardig?: unknown[];
  ponteiros_om_s3?: Record<string, unknown>;
  atualizado_em?: string;
}

interface EntradaCacheMetNorwayR2 {
  ultima_rodada_modelo_utc?: string;
  expires_em?: string;
  last_modified?: string;
}

const CHAVE_ESTADO_COLETA_ESTENDIDA_R2 = "v2/meta/estado_coleta_estendida.json";
const CHAVE_CACHE_MET_NORWAY_R2 = "v2/meta/cache_met_norway.json";
const PREFIXO_WEATHERNEXT3_R2 = "v2/previsoes/weathernext_3/";
const MAX_IDADE_HORAS_WEATHERNEXT3_OK = 12;
const MAX_IDADE_HORAS_PARDIG_OK = 12;
const MAX_IDADE_HORAS_MET_NORWAY_OK = 12;
const MAX_IDADE_HORAS_OM_S3_OK = 24;

function mapearStatusConsensoParaPainel(
  status: number,
): "ok" | "parcial" | "falha" | "indisponivel" {
  if (status === StatusSaudeFonteDinamica_Enum.OK) return "ok";
  if (status === StatusSaudeFonteDinamica_Enum.PARCIAL) return "parcial";
  if (status === StatusSaudeFonteDinamica_Enum.DEGRADADA) return "falha";
  return "indisponivel";
}

function extrairMaiorRodadaMetNorwayMs(
  cache: Record<string, EntradaCacheMetNorwayR2> | null,
): number | null {
  if (!cache || typeof cache !== "object") return null;
  let maiorMs: number | null = null;
  for (const entrada of Object.values(cache)) {
    const iso = entrada?.ultima_rodada_modelo_utc;
    if (typeof iso !== "string" || iso.length === 0) continue;
    const ms = Date.parse(iso);
    if (Number.isFinite(ms) && (maiorMs === null || ms > maiorMs)) {
      maiorMs = ms;
    }
  }
  return maiorMs;
}

/**
 * Consolida a saúde das 13 fontes climáticas combinando `logs_saude/saude_clima` (R2),
 * a projeção enxuta de `public.estado_orquestrador_clima` (Supabase) para as 4 fontes
 * em tempo real/alerta e os metadados vivos do `aresta_pipelines`
 * (`v2/meta/estado_consenso.binarypb`, `v2/meta/estado_coleta_estendida.json` e
 * `v2/meta/cache_met_norway.json`) para as 9 fontes migradas.
 */
export async function obterSaudeClimaPainel(entrada: {
  bucketHistorico: BucketR2Compativel;
  bucketDinamico?: BucketR2Compativel;
  clienteSupabase: InterfaceClienteSupabasePainel;
  inicio: string;
  fim: string;
  datasUtc: readonly string[];
  agora: Date;
}): Promise<RespostaSaudeClimaPainel> {
  const [
    logs,
    estadoOrq,
    objEstendido,
    objCacheMet,
    objetosWn3,
    objEstadoConsenso,
  ] = await Promise.all([
    lerLinhasPeriodoR2<LinhaLogSaudeClima>(
      entrada.bucketHistorico,
      "saude_clima",
      entrada.datasUtc,
    ),
    entrada.clienteSupabase.obterEstadoOrquestradorClima(),
    entrada.bucketHistorico.get(CHAVE_ESTADO_COLETA_ESTENDIDA_R2),
    entrada.bucketHistorico.get(CHAVE_CACHE_MET_NORWAY_R2),
    listarTodasChavesR2(entrada.bucketHistorico, PREFIXO_WEATHERNEXT3_R2),
    entrada.bucketDinamico
      ? entrada.bucketDinamico.get(CHAVE_ESTADO_CONSENSO_META)
      : Promise.resolve(null),
  ]);

  const estadoConsenso = objEstadoConsenso
    ? decodificarEstadoConsensoClima(
      new Uint8Array(await objEstadoConsenso.arrayBuffer()),
    )
    : null;
  const saudeConsensoPorPainel = new Map<string, SaudeFonteDinamica>();
  for (const pilar of estadoConsenso?.saude_fontes ?? []) {
    const fontePainel = MAPA_PILAR_CONSENSO_PAINEL[pilar.fonte_id];
    if (fontePainel) {
      saudeConsensoPorPainel.set(fontePainel, pilar);
    }
  }

  const estadoEstendido = objEstendido
    ? (JSON.parse(await objEstendido.text()) as EstadoColetaEstendidaR2)
    : null;
  const cacheMetNorway = objCacheMet
    ? (JSON.parse(await objCacheMet.text()) as Record<
      string,
      EntradaCacheMetNorwayR2
    >)
    : null;
  const ultimaRodadaMetNorwayMs = extrairMaiorRodadaMetNorwayMs(cacheMetNorway);

  const ultimoTsWn3 =
    typeof estadoEstendido?.ultimo_ts_weathernext3 === "number" &&
      Number.isFinite(estadoEstendido.ultimo_ts_weathernext3) &&
      estadoEstendido.ultimo_ts_weathernext3 > 0
      ? estadoEstendido.ultimo_ts_weathernext3
      : null;
  const ultimoTsPardig =
    typeof estadoEstendido?.ultimo_ts_pardig_nrt === "number" &&
      Number.isFinite(estadoEstendido.ultimo_ts_pardig_nrt) &&
      estadoEstendido.ultimo_ts_pardig_nrt > 0
      ? estadoEstendido.ultimo_ts_pardig_nrt
      : null;
  const ponteirosOmS3 = estadoEstendido?.ponteiros_om_s3 &&
      typeof estadoEstendido.ponteiros_om_s3 === "object"
    ? estadoEstendido.ponteiros_om_s3
    : null;

  const inicioPeriodoSeg = Math.floor(
    Date.parse(`${entrada.inicio}T00:00:00Z`) / 1000,
  );
  const fimPeriodoSeg = Math.floor(
    Date.parse(`${entrada.fim}T23:59:59Z`) / 1000,
  );
  const rodadasWn3Set = new Set<number>();
  if (Array.isArray(estadoEstendido?.rodadas_coletadas_weathernext3)) {
    for (const ts of estadoEstendido.rodadas_coletadas_weathernext3) {
      if (
        typeof ts === "number" &&
        Number.isFinite(ts) &&
        ts >= inicioPeriodoSeg &&
        ts <= fimPeriodoSeg
      ) {
        rodadasWn3Set.add(ts);
      }
    }
  }
  for (const obj of objetosWn3) {
    const iso = extrairColetadoEmDeNome(
      obj.key.slice(obj.key.lastIndexOf("/") + 1),
    );
    if (!iso) continue;
    const tsSeg = Math.floor(Date.parse(iso) / 1000);
    if (tsSeg >= inicioPeriodoSeg && tsSeg <= fimPeriodoSeg) {
      rodadasWn3Set.add(tsSeg);
    }
  }
  const rodadasWn3NoPeriodo = rodadasWn3Set.size;

  const quadrosPardigSet = new Set<number>();
  if (Array.isArray(estadoEstendido?.quadros_coletados_pardig)) {
    for (const ts of estadoEstendido.quadros_coletados_pardig) {
      if (
        typeof ts === "number" &&
        Number.isFinite(ts) &&
        ts >= inicioPeriodoSeg &&
        ts <= fimPeriodoSeg
      ) {
        quadrosPardigSet.add(ts);
      }
    }
  }
  const quadrosPardigNoPeriodo = quadrosPardigSet.size;

  const ultimoLog = logs.length > 0 ? logs[logs.length - 1] : null;
  const ultimoLogColetaCemaden = [...logs]
    .reverse()
    .find((l) => l.fontes["cemaden"]?.coletou === true) ?? ultimoLog;
  const statusCemadenAtual = estadoOrq?.saude_fontes["cemaden"]?.status ??
    ultimoLog?.fontes["cemaden"]?.status ??
    "indisponivel";
  const ufsFalhasCemaden = statusCemadenAtual === "ok"
    ? []
    : Array.isArray(ultimoLogColetaCemaden?.ufs_falhas_cemaden)
    ? [...ultimoLogColetaCemaden.ufs_falhas_cemaden]
    : [];

  const fontes: ResumoSaudeFonteClima[] = FONTES_CLIMA_PAINEL.map((def) => {
    let totalTicks = 0;
    let ticksOk = 0;
    let ticksColeta = 0;
    let ultimoStatusLog: "ok" | "parcial" | "falha" | "indisponivel" | null =
      null;
    let ultimaRodadaLog: string | null = null;
    let ultimoDetalheLog: string | null = null;

    for (const linha of logs) {
      const reg = linha.fontes[def.fonte_id];
      if (!reg) continue;
      totalTicks += 1;
      if (reg.status === "ok") ticksOk += 1;
      if (reg.coletou) ticksColeta += 1;
      ultimoStatusLog = reg.status;
      if (reg.rodada_utc) ultimaRodadaLog = reg.rodada_utc;
      if (reg.detalhe !== undefined) ultimoDetalheLog = reg.detalhe ?? null;
    }

    const uptimeLogs = totalTicks > 0
      ? Math.round((ticksOk / totalTicks) * 10_000) / 100
      : null;

    // 1. Pilares NWP vivos em v2/meta/estado_consenso.binarypb (precedência sobre estado_orquestrador_clima)
    const pilarConsenso = saudeConsensoPorPainel.get(def.fonte_id);
    if (pilarConsenso) {
      const statusAtual = mapearStatusConsensoParaPainel(pilarConsenso.status);
      const usarRodadasWn3 = def.fonte_id === "weathernext_3" &&
        totalTicks === 0 &&
        rodadasWn3NoPeriodo > 0;
      return {
        fonte_id: def.fonte_id,
        nome_exibicao: def.nome_exibicao,
        status_atual: statusAtual,
        uptime_pct: uptimeLogs ??
          (usarRodadasWn3 ? (statusAtual === "ok" ? 100 : 0) : null),
        total_ticks: usarRodadasWn3 ? rodadasWn3NoPeriodo : totalTicks,
        ticks_coleta: usarRodadasWn3 ? rodadasWn3NoPeriodo : ticksColeta,
        ultima_rodada_utc: pilarConsenso.ultima_coleta_valida_em ||
          ultimaRodadaLog,
        detalhe_atual: limparMarcadoresSentryDetalhe(pilarConsenso.detalhe) ??
          limparMarcadoresSentryDetalhe(ultimoDetalheLog),
      };
    }

    // 2. Fallback WeatherNext 3 via v2/meta/estado_coleta_estendida.json
    if (def.fonte_id === "weathernext_3" && ultimoTsWn3 !== null) {
      const idadeHoras = (entrada.agora.getTime() - ultimoTsWn3 * 1000) /
        3_600_000;
      const fresco = idadeHoras <= MAX_IDADE_HORAS_WEATHERNEXT3_OK;
      const usarRodadasEstendidas = totalTicks === 0 && rodadasWn3NoPeriodo > 0;
      return {
        fonte_id: def.fonte_id,
        nome_exibicao: def.nome_exibicao,
        status_atual: fresco ? "ok" : "falha",
        uptime_pct: uptimeLogs ??
          (usarRodadasEstendidas ? (fresco ? 100 : 0) : null),
        total_ticks: usarRodadasEstendidas ? rodadasWn3NoPeriodo : totalTicks,
        ticks_coleta: usarRodadasEstendidas ? rodadasWn3NoPeriodo : ticksColeta,
        ultima_rodada_utc: new Date(ultimoTsWn3 * 1000).toISOString(),
        detalhe_atual: fresco
          ? "GCS Zarr v3 (aresta_pipelines, $0,00)"
          : "Sem rodada WeatherNext 3 nova há mais de 12 h no aresta_pipelines",
      };
    }

    // 3. PARDIG-NRT via v2/meta/estado_coleta_estendida.json (precedência sobre estado_orquestrador_clima)
    if (def.fonte_id === "pardig" && ultimoTsPardig !== null) {
      const idadeHoras = (entrada.agora.getTime() - ultimoTsPardig * 1000) /
        3_600_000;
      const fresco = idadeHoras <= MAX_IDADE_HORAS_PARDIG_OK;
      const usarQuadros = totalTicks === 0 && quadrosPardigNoPeriodo > 0;
      return {
        fonte_id: def.fonte_id,
        nome_exibicao: def.nome_exibicao,
        status_atual: fresco ? "ok" : "falha",
        uptime_pct: uptimeLogs ?? (usarQuadros ? (fresco ? 100 : 0) : null),
        total_ticks: usarQuadros ? quadrosPardigNoPeriodo : totalTicks,
        ticks_coleta: usarQuadros ? quadrosPardigNoPeriodo : ticksColeta,
        ultima_rodada_utc: new Date(ultimoTsPardig * 1000).toISOString(),
        detalhe_atual: fresco
          ? "Zarr v3 (aresta_pipelines)"
          : "Sem quadro PARDIG-NRT novo há mais de 12 h no aresta_pipelines",
      };
    }

    // 4. MET Norway via v2/meta/cache_met_norway.json (precedência sobre estado_orquestrador_clima)
    if (def.fonte_id === "met_norway" && ultimaRodadaMetNorwayMs !== null) {
      const idadeHoras = (entrada.agora.getTime() - ultimaRodadaMetNorwayMs) /
        3_600_000;
      const fresco = idadeHoras <= MAX_IDADE_HORAS_MET_NORWAY_OK;
      return {
        fonte_id: def.fonte_id,
        nome_exibicao: def.nome_exibicao,
        status_atual: fresco ? "ok" : "falha",
        uptime_pct: uptimeLogs,
        total_ticks: totalTicks,
        ticks_coleta: ticksColeta,
        ultima_rodada_utc: new Date(ultimaRodadaMetNorwayMs).toISOString(),
        detalhe_atual: fresco
          ? "Locationforecast (aresta_pipelines)"
          : "Sem rodada MET Norway nova há mais de 12 h no aresta_pipelines",
      };
    }

    // 5. Open-Meteo S3 (incluindo open_meteo_gem e fallback dos 5 pilares) via ponteiros_om_s3
    const chaveOmS3 = MAPA_PAINEL_PARA_PONTEIRO_OM_S3[def.fonte_id];
    const tsOmS3Bruto = chaveOmS3 && ponteirosOmS3
      ? ponteirosOmS3[chaveOmS3]
      : undefined;
    if (
      typeof tsOmS3Bruto === "number" &&
      Number.isFinite(tsOmS3Bruto) &&
      tsOmS3Bruto > 0
    ) {
      const idadeHoras = (entrada.agora.getTime() - tsOmS3Bruto * 1000) /
        3_600_000;
      const fresco = idadeHoras <= MAX_IDADE_HORAS_OM_S3_OK;
      return {
        fonte_id: def.fonte_id,
        nome_exibicao: def.nome_exibicao,
        status_atual: fresco ? "ok" : "falha",
        uptime_pct: uptimeLogs,
        total_ticks: totalTicks,
        ticks_coleta: ticksColeta,
        ultima_rodada_utc: new Date(tsOmS3Bruto * 1000).toISOString(),
        detalhe_atual: fresco
          ? "Open-Meteo S3 (aresta_pipelines)"
          : "Sem rodada Open-Meteo S3 nova há mais de 24 h no aresta_pipelines",
      };
    }

    // 6. Fontes em tempo real/alerta da Edge Function (e fallback legado)
    const saudeOrq = estadoOrq?.saude_fontes[def.fonte_id];
    const ultimaOrq = def.fonte_id === "pardig"
      ? (estadoOrq?.ultimo_quadro_pardig_utc ?? null)
      : (estadoOrq?.ultima_atualizacao_por_fonte[def.fonte_id] ?? null);
    const statusAtual = saudeOrq?.status ?? ultimoStatusLog ?? "indisponivel";
    const detalheAtual = limparMarcadoresSentryDetalhe(
      saudeOrq?.detalhe ?? ultimoDetalheLog,
    );

    return {
      fonte_id: def.fonte_id,
      nome_exibicao: def.nome_exibicao,
      status_atual: statusAtual,
      uptime_pct: uptimeLogs,
      total_ticks: totalTicks,
      ticks_coleta: ticksColeta,
      ultima_rodada_utc: ultimaOrq ?? ultimaRodadaLog,
      detalhe_atual: detalheAtual,
    };
  });

  return {
    inicio: entrada.inicio,
    fim: entrada.fim,
    fontes,
    logs_saude_clima: logs,
    ufs_falhas_cemaden: ufsFalhasCemaden,
    ultima_execucao_orquestrador: estadoOrq?.atualizado_em ??
      (logs.length > 0 ? logs[logs.length - 1].ts : null),
  };
}

function extrairDataDeChaveR2(chave: string): string | null {
  const particao = /ano=(\d{4})\/mes=(\d{2})\/dia=(\d{2})/.exec(chave);
  if (particao) {
    return `${particao[1]}-${particao[2]}-${particao[3]}`;
  }
  const iso = /(\d{4}-\d{2}-\d{2})/.exec(chave);
  return iso ? iso[1] : null;
}

function extrairColetadoEmDeNome(nomeArquivo: string): string | null {
  const comSegundos = /(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z/.exec(
    nomeArquivo,
  );
  if (comSegundos) {
    return `${comSegundos[1]}-${comSegundos[2]}-${comSegundos[3]}T${comSegundos[4]}:${comSegundos[5]}:${comSegundos[6]}Z`;
  }
  const semSegundos = /(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})Z/.exec(nomeArquivo);
  return semSegundos
    ? `${semSegundos[1]}-${semSegundos[2]}-${semSegundos[3]}T${semSegundos[4]}:${semSegundos[5]}:00Z`
    : null;
}

function extrairFonteDePrevisao(nomeArquivo: string): string | null {
  const m = /^([a-z0-9_]+)_\d{8}T\d{6}Z\.json\.gz$/i.exec(nomeArquivo);
  return m ? m[1] : null;
}

function normalizarCaminhoComPacoteCold(
  caminho: string,
  pacoteCold?: "previsoes" | "observacoes" | "calibracao",
): string {
  const limpo = caminho.startsWith("v2/") ? caminho.slice(3) : caminho;
  if (pacoteCold === "calibracao" && !limpo.startsWith("calibracao/")) {
    return `calibracao/${limpo}`;
  }
  if (
    pacoteCold === "observacoes" &&
    (limpo.startsWith("tempo_real/") ||
      limpo.startsWith("pardig/") ||
      limpo.startsWith("inmet_avisos/") ||
      limpo.startsWith("cemaden_cadastro/"))
  ) {
    return `observacoes/${limpo}`;
  }
  return limpo;
}

function classificarChaveV2(
  caminho: string,
  pacoteCold?: "previsoes" | "observacoes" | "calibracao",
): {
  escopo: "publico" | "calibracao";
  categoria: ItemArquivoEpochClima["categoria"];
  fonteId: string | null;
  coletadoEm: string | null;
} | null {
  const limpo = normalizarCaminhoComPacoteCold(caminho, pacoteCold);
  const nome = limpo.slice(limpo.lastIndexOf("/") + 1);
  const coletadoEm = extrairColetadoEmDeNome(nome);

  if (limpo.startsWith("calibracao/previsoes/")) {
    return {
      escopo: "calibracao",
      categoria: "previsao",
      fonteId: extrairFonteDePrevisao(nome),
      coletadoEm,
    };
  }
  if (limpo.startsWith("previsoes/")) {
    return {
      escopo: "publico",
      categoria: "previsao",
      fonteId: extrairFonteDePrevisao(nome),
      coletadoEm,
    };
  }
  if (limpo.startsWith("calibracao/observacoes/tempo_real/")) {
    return {
      escopo: "calibracao",
      categoria: "radar_calibracao",
      fonteId: "rainviewer",
      coletadoEm,
    };
  }
  if (limpo.startsWith("calibracao/observacoes/pardig/")) {
    return {
      escopo: "calibracao",
      categoria: "pardig",
      fonteId: "pardig",
      coletadoEm,
    };
  }
  if (limpo.startsWith("calibracao/catalogo/")) {
    return {
      escopo: "calibracao",
      categoria: "catalogo",
      fonteId: null,
      coletadoEm,
    };
  }
  if (limpo.startsWith("observacoes/tempo_real/")) {
    return {
      escopo: "publico",
      categoria: "tempo_real",
      fonteId: null,
      coletadoEm,
    };
  }
  if (limpo.startsWith("observacoes/cemaden_cadastro/")) {
    return {
      escopo: "publico",
      categoria: "cemaden_cadastro",
      fonteId: "cemaden",
      coletadoEm,
    };
  }
  if (limpo.startsWith("observacoes/inmet_avisos/")) {
    return {
      escopo: "publico",
      categoria: "avisos_inmet",
      fonteId: "inmet_avisos",
      coletadoEm,
    };
  }
  if (limpo.startsWith("observacoes/pardig/")) {
    return {
      escopo: "publico",
      categoria: "pardig",
      fonteId: "pardig",
      coletadoEm,
    };
  }
  if (limpo.startsWith("catalogo/")) {
    return {
      escopo: "publico",
      categoria: "catalogo",
      fonteId: null,
      coletadoEm,
    };
  }
  return null;
}

function mapearPontoCatalogo(
  p: PontoCatalogoDiaR2,
  escopo: "publico" | "calibracao",
  mapaNomesServing: Map<string, string>,
): ResumoPontoClimaPainel {
  return {
    id: p.id,
    rotulo: p.rotulo?.trim() || mapaNomesServing.get(p.id) || p.id,
    escopo,
    tipo: p.tipo,
    uf: p.uf ?? null,
    latitude: p.latitude,
    longitude: p.longitude,
    altitude_m: p.altitude_m,
    estacao_cemaden_id: p.estacao_cemaden_id ?? null,
    estacao_inmet_codigo: p.estacao_inmet_codigo ?? null,
    celulas_por_fonte: p.celulas_por_fonte,
    ...(p.escopo_por_fonte ? { escopo_por_fonte: p.escopo_por_fonte } : {}),
  };
}

/**
 * Lista os pontos dos catálogos `v2/catalogo/` e `v2/calibracao/catalogo/` e os epochs
 * disponíveis nas 3 camadas (`atual`, `hot`, `cold`) para o intervalo de datas UTC.
 */
export async function listarEpochsClima(entrada: {
  bucketHistorico: BucketR2Compativel;
  bucketServing?: BucketR2Compativel;
  datasUtc: readonly string[];
  agora: Date;
}): Promise<RespostaListarEpochsClima> {
  const setDatas = new Set(entrada.datasUtc);
  const dataHojeUtc = formatarDataUtc(entrada.agora);

  const [objetosV2, mapaNomesServing] = await Promise.all([
    listarTodasChavesR2(entrada.bucketHistorico, "v2/"),
    carregarMapaNomesServing(entrada.bucketServing),
  ]);

  // Identifica os catálogos particionados mais recentes sob v2/catalogo/ano=... e v2/calibracao/catalogo/ano=...
  const regexCatalogoPublico =
    /^v2\/catalogo\/ano=\d{4}\/mes=\d{2}\/dia=\d{2}\/catalogo_picos_\d{4}-\d{2}-\d{2}\.json\.gz$/;
  const regexCatalogoCalib =
    /^v2\/calibracao\/catalogo\/ano=\d{4}\/mes=\d{2}\/dia=\d{2}\/catalogo_calibracao_\d{4}-\d{2}-\d{2}\.json\.gz$/;

  const chaveCatalogoPublico = objetosV2
    .map((o) => o.key)
    .filter((k) => regexCatalogoPublico.test(k))
    .sort()
    .pop();
  const chaveCatalogoCalib = objetosV2
    .map((o) => o.key)
    .filter((k) => regexCatalogoCalib.test(k))
    .sort()
    .pop();

  const pontos: ResumoPontoClimaPainel[] = [];
  for (
    const [chave, escopo] of [
      [chaveCatalogoPublico, "publico"],
      [chaveCatalogoCalib, "calibracao"],
    ] as const
  ) {
    if (!chave) continue;
    const obj = await entrada.bucketHistorico.get(chave);
    if (!obj) continue;
    const cat = await descomprimirJsonGzip<CatalogoPontosDiaR2>(
      await obj.arrayBuffer(),
    );
    for (const p of cat.pontos) {
      pontos.push(mapearPontoCatalogo(p, escopo, mapaNomesServing));
    }
  }

  // Camada hot: ignora v2/meta/ e filtra pelas datas solicitadas
  const hotPorDia = new Map<string, ItemArquivoEpochClima[]>();
  const chavesIndicesFrioFiltradas: string[] = [];

  for (const obj of objetosV2) {
    if (obj.key.startsWith("v2/meta/indices_frio/")) {
      const mData = /indice_(\d{4}-\d{2}-\d{2})\.json$/.exec(obj.key);
      if (mData && setDatas.has(mData[1])) {
        chavesIndicesFrioFiltradas.push(obj.key);
      }
      continue;
    }
    if (obj.key.startsWith("v2/meta/")) {
      continue;
    }

    const dataUtc = extrairDataDeChaveR2(obj.key);
    if (!dataUtc || !setDatas.has(dataUtc)) continue;
    const info = classificarChaveV2(obj.key);
    if (!info) continue;

    const lista = hotPorDia.get(dataUtc) ?? [];
    lista.push({
      camada: "hot",
      escopo: info.escopo,
      categoria: info.categoria,
      fonte_id: info.fonteId,
      coletado_em: info.coletadoEm,
      chave_ou_caminho: obj.key,
      pacote_cold: null,
      tamanho_bytes: obj.size,
    });
    hotPorDia.set(dataUtc, lista);
  }

  // Camada cold: carrega apenas os índices frios cuja data pertence a [inicio, fim]
  const coldPorDia = new Map<string, ItemArquivoEpochClima[]>();
  const indicesCarregados = await Promise.all(
    chavesIndicesFrioFiltradas.map(async (chave) => {
      const obj = await entrada.bucketHistorico.get(chave);
      return obj ? (JSON.parse(await obj.text()) as IndiceTarArquivoFrio) : null;
    }),
  );

  for (const indice of indicesCarregados) {
    if (!indice) continue;
    const arquivosDia: ItemArquivoEpochClima[] = [];
    for (const [nomePacote, pacote] of Object.entries(indice.pacotes)) {
      if (
        nomePacote !== "previsoes" &&
        nomePacote !== "observacoes" &&
        nomePacote !== "calibracao"
      ) {
        continue;
      }
      for (const itemTar of pacote.entradas) {
        const info = classificarChaveV2(itemTar.caminho, nomePacote);
        if (!info) continue;
        arquivosDia.push({
          camada: "cold",
          escopo: info.escopo,
          categoria: info.categoria,
          fonte_id: info.fonteId,
          coletado_em: info.coletadoEm,
          chave_ou_caminho: itemTar.caminho,
          pacote_cold: nomePacote,
          tamanho_bytes: itemTar.tamanho_bytes,
        });
      }
    }
    if (arquivosDia.length > 0) {
      coldPorDia.set(indice.data_utc, arquivosDia);
    }
  }

  const dias: DiaEpochsClima[] = [];
  if (setDatas.has(dataHojeUtc)) {
    dias.push({
      data_utc: dataHojeUtc,
      camada: "atual",
      arquivos: [
        {
          camada: "atual",
          escopo: "publico",
          categoria: "indice_atual",
          fonte_id: null,
          coletado_em: entrada.agora.toISOString(),
          chave_ou_caminho: "v1/indice.binarypb",
          pacote_cold: null,
          tamanho_bytes: null,
        },
      ],
    });
  }

  for (const [dataUtc, arquivos] of hotPorDia.entries()) {
    dias.push({
      data_utc: dataUtc,
      camada: "hot",
      arquivos: arquivos.sort((a, b) =>
        a.chave_ou_caminho.localeCompare(b.chave_ou_caminho)
      ),
    });
  }
  for (const [dataUtc, arquivos] of coldPorDia.entries()) {
    dias.push({
      data_utc: dataUtc,
      camada: "cold",
      arquivos: arquivos.sort((a, b) =>
        a.chave_ou_caminho.localeCompare(b.chave_ou_caminho)
      ),
    });
  }

  const ordemCamada = { atual: 0, hot: 1, cold: 2 };
  dias.sort((a, b) =>
    b.data_utc !== a.data_utc
      ? b.data_utc.localeCompare(a.data_utc)
      : ordemCamada[a.camada] - ordemCamada[b.camada]
  );

  return {
    pontos: pontos.sort((a, b) => a.rotulo.localeCompare(b.rotulo)),
    dias,
    gerado_em: entrada.agora.toISOString(),
  };
}

function alternarChaveHotPrevisao(chave: string): string | null {
  if (chave.startsWith("v2/calibracao/previsoes/")) {
    return "v2/previsoes/" + chave.slice("v2/calibracao/previsoes/".length);
  }
  if (chave.startsWith("v2/previsoes/")) {
    return "v2/calibracao/previsoes/" + chave.slice("v2/previsoes/".length);
  }
  return null;
}

function gerarCaminhosComplementaresCold(
  arquivo: string,
  pacoteDestino: "previsoes" | "calibracao",
): string[] {
  const semV2 = arquivo.startsWith("v2/") ? arquivo.slice(3) : arquivo;
  const sufixo = semV2.startsWith("calibracao/previsoes/")
    ? semV2.slice("calibracao/previsoes/".length)
    : semV2.startsWith("previsoes/")
    ? semV2.slice("previsoes/".length)
    : semV2;
  const prefixo = pacoteDestino === "calibracao"
    ? "calibracao/previsoes/"
    : "previsoes/";
  return [
    `${prefixo}${sufixo}`,
    `v2/${prefixo}${sufixo}`,
  ];
}

async function microArquivoContemCelula(
  bytesGz: Uint8Array,
  celulaId: string,
): Promise<boolean> {
  const parsed = await descomprimirJsonGzip<Partial<MicroArquivoPrevisaoR2>>(bytesGz);
  return Boolean(
    parsed.previsoes_por_celula &&
      Object.prototype.hasOwnProperty.call(parsed.previsoes_por_celula, celulaId),
  );
}

function responderGzipEpoch(bytes: Uint8Array | ReadableStream<Uint8Array> | null): Response {
  return new Response(bytes as BodyInit | null, {
    status: 200,
    headers: {
      ...CABECALHOS_SEGURANCA_PAINEL,
      "Content-Type": "application/gzip",
      "Content-Encoding": "identity",
    },
  });
}

function validarCaminhoSeguroEpoch(valor: string): boolean {
  if (
    valor.length === 0 ||
    valor.startsWith("/") ||
    valor.includes("\\") ||
    valor.includes("..")
  ) {
    return false;
  }
  for (let i = 0; i < valor.length; i++) {
    const codigo = valor.charCodeAt(i);
    if (codigo < 32 || codigo === 127) {
      return false;
    }
  }
  return true;
}

/**
 * Recupera o conteúdo de um epoch climático em qualquer uma das 3 camadas (`atual`, `hot`, `cold`),
 * aplicando verificação real de `celula_id` em `previsoes_por_celula` e fallback determinístico
 * entre `previsoes ↔ calibracao` tanto em `hot` quanto em `cold`.
 */
export async function obterConteudoEpochClima(entrada: {
  params: ParametrosConteudoEpochClima;
  bucketHistorico: BucketR2Compativel;
  bucketDinamico?: BucketR2Compativel;
  bucketServing?: BucketR2Compativel;
  clienteGoogleDrive?: InterfaceClienteGoogleDrive;
  relatorSentry?: InterfaceRelatorSentry;
  sentryDsn?: string;
  sentryAmbiente?: string;
  agora?: Date;
}): Promise<Response> {
  const { params } = entrada;
  const agoraIso = (entrada.agora ?? new Date()).toISOString();

  if (params.camada === "atual") {
    if (!entrada.bucketDinamico) {
      throw new Error("Binding R2 DINAMICO_BUCKET não configurado.");
    }
    const pontoId = params.ponto_id?.trim() || null;
    if (pontoId !== null && !REGEX_PONTO_ID.test(pontoId)) {
      throw new ErroDominioPainel(
        "PONTO_ID_INVALIDO",
        400,
        "Parâmetro ponto_id inválido para camada atual.",
      );
    }
    const objIndice = await entrada.bucketDinamico.get(CHAVE_INDICE_DINAMICO);
    if (!objIndice) {
      throw new ErroDominioPainel(
        "EPOCH_ATUAL_NAO_ENCONTRADO",
        404,
        `Artefato dinâmico '${CHAVE_INDICE_DINAMICO}' não encontrado.`,
      );
    }
    const indice = decodificarIndiceDinamico(
      new Uint8Array(await objIndice.arrayBuffer()),
    );
    if (!pontoId) {
      const resposta: RespostaEpochAtualClima = {
        ponto_id: null,
        coletado_em: indice.gerado_em || agoraIso,
        origem: "r2_dinamico",
        dados: indice as unknown as Record<string, unknown>,
      };
      return responderJsonPainel(resposta, 200);
    }

    let resumoPico = indice.consensos_picos.find((p) =>
      p.croqui_uid === pontoId
    );
    if (!resumoPico && entrada.bucketServing) {
      const mapaUids = await carregarMapaUidPorSlugServing(
        entrada.bucketServing,
      );
      const croquiUid = mapaUids.get(pontoId);
      if (croquiUid) {
        resumoPico = indice.consensos_picos.find((p) =>
          p.croqui_uid === croquiUid
        );
      }
    }
    if (!resumoPico) {
      throw new ErroDominioPainel(
        "EPOCH_ATUAL_NAO_ENCONTRADO",
        404,
        `Consenso climático para '${pontoId}' não encontrado em '${CHAVE_INDICE_DINAMICO}'.`,
      );
    }
    const shardMeta = indice.shards_consenso.find((s) =>
      s.shard_id === resumoPico.shard_id
    );
    if (!shardMeta) {
      throw new ErroDominioPainel(
        "EPOCH_ATUAL_NAO_ENCONTRADO",
        404,
        `Metadado de shard ${resumoPico.shard_id} ausente em '${CHAVE_INDICE_DINAMICO}'.`,
      );
    }
    const chaveShard = shardMeta.caminho_relativo_versionado.split("?")[0];
    if (!REGEX_CHAVE_SHARD_CONSENSO_SEGURA.test(chaveShard)) {
      throw new Error(
        `Caminho de shard inseguro em '${CHAVE_INDICE_DINAMICO}': "${shardMeta.caminho_relativo_versionado}".`,
      );
    }
    const objShard = await entrada.bucketDinamico.get(chaveShard);
    if (!objShard) {
      throw new ErroDominioPainel(
        "EPOCH_ATUAL_NAO_ENCONTRADO",
        404,
        `Shard de consenso '${chaveShard}' não encontrado.`,
      );
    }
    const shard = decodificarShardConsensoClima(
      new Uint8Array(await objShard.arrayBuffer()),
    );
    const consensoPico = shard.picos.find((p) =>
      p.croqui_uid === resumoPico.croqui_uid
    );
    if (!consensoPico) {
      throw new ErroDominioPainel(
        "EPOCH_ATUAL_NAO_ENCONTRADO",
        404,
        `Pico '${resumoPico.croqui_uid}' ausente no shard '${chaveShard}'.`,
      );
    }
    const resposta: RespostaEpochAtualClima = {
      ponto_id: pontoId,
      coletado_em: consensoPico.gerado_em || shard.gerado_em ||
        indice.consenso_gerado_em || indice.gerado_em || agoraIso,
      origem: "r2_dinamico",
      dados: consensoPico as unknown as Record<string, unknown>,
    };
    return responderJsonPainel(resposta, 200);
  }

  const celulaId = params.celula_id?.trim() || null;

  if (params.camada === "hot") {
    const chave = params.chave?.trim() ?? "";
    if (!chave.startsWith("v2/") || !validarCaminhoSeguroEpoch(chave)) {
      throw new ErroDominioPainel(
        "CHAVE_EPOCH_INVALIDA",
        400,
        "Parâmetro chave obrigatório sob prefixo 'v2/' para camada hot.",
      );
    }

    const alternativa = alternarChaveHotPrevisao(chave);
    const deveInverterOrdem = alternativa !== null &&
      ((params.escopo_primario === "publico" &&
        chave.startsWith("v2/calibracao/previsoes/")) ||
        (params.escopo_primario === "calibracao" &&
          chave.startsWith("v2/previsoes/")));
    const candidatas = alternativa === null
      ? [chave]
      : deveInverterOrdem
      ? [alternativa, chave]
      : [chave, alternativa];

    for (const chaveCand of candidatas) {
      const obj = await entrada.bucketHistorico.get(chaveCand);
      if (!obj) continue;
      if (!celulaId) {
        return responderGzipEpoch(obj.body);
      }
      const bytes = new Uint8Array(await obj.arrayBuffer());
      if (await microArquivoContemCelula(bytes, celulaId)) {
        return responderGzipEpoch(bytes);
      }
    }

    await relatarErroSentry(
      new Error(
        `Epoch hot não encontrado após resolução de escopos: chave='${chave}', celula_id='${celulaId ?? "-"}'.`,
      ),
      {
        dsn: entrada.sentryDsn,
        servico: "painel-api",
        ambiente: entrada.sentryAmbiente,
        tags: { operacao: "clima_epoch_hot_ausente" },
      },
      entrada.relatorSentry,
    );
    throw new ErroDominioPainel(
      "EPOCH_NAO_ENCONTRADO",
      404,
      "Epoch ou célula solicitada não encontrada na camada hot.",
    );
  }

  // camada === "cold"
  const data = params.data?.trim() ?? "";
  const pacotePrimario = params.pacote ?? null;
  const arquivo = params.arquivo?.trim() ?? "";
  let dataValida = false;
  try {
    parsearDataUtcEstrita(data);
    dataValida = true;
  } catch {
    dataValida = false;
  }
  if (!dataValida || !pacotePrimario || !validarCaminhoSeguroEpoch(arquivo)) {
    throw new ErroDominioPainel(
      "PARAMETROS_COLD_INVALIDOS",
      400,
      "Parâmetros data (AAAA-MM-DD válida UTC), pacote e arquivo são obrigatórios para camada cold.",
    );
  }
  if (!entrada.clienteGoogleDrive) {
    throw new Error("Cliente Google Drive não configurado para leitura da camada cold.");
  }

  const [ano, mes] = data.split("-");
  const chaveIndice = `v2/meta/indices_frio/ano=${ano}/mes=${mes}/indice_${data}.json`;
  const objIndice = await entrada.bucketHistorico.get(chaveIndice);
  if (!objIndice) {
    throw new ErroDominioPainel(
      "INDICE_FRIO_NAO_ENCONTRADO",
      404,
      `Índice frio para '${data}' não encontrado.`,
    );
  }

  const indice = JSON.parse(await objIndice.text()) as IndiceTarArquivoFrio;
  const ehPrevisaoOuCalib = pacotePrimario === "calibracao" ||
    pacotePrimario === "previsoes";
  const tentativaOriginal = {
    pacote: pacotePrimario,
    caminhos: [arquivo],
  };
  const tentativas: Array<{
    pacote: "previsoes" | "observacoes" | "calibracao";
    caminhos: string[];
  }> = [tentativaOriginal];

  if (ehPrevisaoOuCalib) {
    const pacoteComp: "previsoes" | "calibracao" = pacotePrimario === "calibracao"
      ? "previsoes"
      : "calibracao";
    const tentativaComp: {
      pacote: "previsoes" | "observacoes" | "calibracao";
      caminhos: string[];
    } = {
      pacote: pacoteComp,
      caminhos: gerarCaminhosComplementaresCold(arquivo, pacoteComp),
    };
    const inverterCold =
      (params.escopo_primario === "publico" && pacotePrimario === "calibracao") ||
      (params.escopo_primario === "calibracao" && pacotePrimario === "previsoes");
    if (inverterCold) {
      tentativas.unshift(tentativaComp);
    } else {
      tentativas.push(tentativaComp);
    }
  }

  for (const tentativa of tentativas) {
    const pacoteObj = indice.pacotes[tentativa.pacote];
    if (!pacoteObj) continue;
    const item = pacoteObj.entradas.find((e) => tentativa.caminhos.includes(e.caminho));
    if (!item) continue;

    if (
      !REGEX_SHA256_HEX.test(pacoteObj.sha256) ||
      !Number.isInteger(item.offset_dados) ||
      item.offset_dados < 0 ||
      !Number.isInteger(item.tamanho_bytes) ||
      item.tamanho_bytes <= 0
    ) {
      throw new Error(
        `Índice frio corrompido para '${data}' (${tentativa.pacote}/${item.caminho}).`,
      );
    }

    const bytes = await entrada.clienteGoogleDrive.baixarIntervaloTar(
      pacoteObj.drive_file_id,
      item.offset_dados,
      item.tamanho_bytes,
    );
    if (!celulaId || (await microArquivoContemCelula(bytes, celulaId))) {
      return responderGzipEpoch(bytes);
    }
  }

  await relatarErroSentry(
    new Error(
      `Epoch cold não encontrado após resolução de escopos: data='${data}', pacote='${pacotePrimario}', arquivo='${arquivo}', celula_id='${celulaId ?? "-"}'.`,
    ),
    {
      dsn: entrada.sentryDsn,
      servico: "painel-api",
      ambiente: entrada.sentryAmbiente,
      tags: { operacao: "clima_epoch_cold_ausente" },
    },
    entrada.relatorSentry,
  );
  throw new ErroDominioPainel(
    "EPOCH_FRIO_NAO_ENCONTRADO",
    404,
    "Epoch ou célula solicitada não encontrada na camada cold.",
  );
}
