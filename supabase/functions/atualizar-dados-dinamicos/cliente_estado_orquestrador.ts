// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Cliente PostgREST/RPC exclusivo de `service_role` para as tabelas privadas da PEA-0017:
 * `public.estado_orquestrador_clima` e `public.buffer_historico_clima_diario`.
 */

import type {
  AlertaInmetHistoricoR2,
  CoordenadaPicoSnapshotR2,
  QuadroPardigObservacaoR2,
  RodadaPrevisaoPicoR2,
  SeriePrevisaoHistoricoR2,
  TickTempoRealObservacaoR2,
} from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import type { AlertaOficialInmet } from "../../../aresta_api/proto/generated/ts/dinamico.ts";
import type { CacheMetNorwayPico } from "./coletor_previsao_met_norway.ts";
import type { BackoffFonte } from "./registro_fontes_clima.ts";
import type {
  BolhaChuvaJson,
  BolhaIncendioJson,
  Chuva24hPicoJson,
  EstadoFonteJson,
} from "./tipos_clima.ts";

export const TIMEOUT_ORQUESTRADOR_SUPABASE_MS = 10_000;
/** Timeout estendido para leitura e acumulação JSONB pesada de 1 dia no buffer histórico (rodadas 360 h / fechamento 08:00 UTC). */
export const TIMEOUT_BUFFER_HISTORICO_SUPABASE_MS = 30_000;

export const ROTA_ESTADO_ORQUESTRADOR_CLIMA =
  "/rest/v1/estado_orquestrador_clima";
export const ROTA_BUFFER_HISTORICO_CLIMA =
  "/rest/v1/buffer_historico_clima_diario";
export const ROTA_RPC_SALVAR_ESTADO_ORQUESTRADOR =
  "/rest/v1/rpc/salvar_estado_orquestrador_clima";
export const ROTA_RPC_ACUMULAR_BUFFER_HISTORICO =
  "/rest/v1/rpc/acumular_buffer_historico_clima_diario";
export const ROTA_RPC_REMOVER_BUFFER_HISTORICO =
  "/rest/v1/rpc/remover_buffer_historico_clima_diario";
export const ROTA_CACHE_CADASTRO_CEMADEN =
  "/rest/v1/cache_cadastro_cemaden";
export const ROTA_RPC_SALVAR_CACHE_CEMADEN =
  "/rest/v1/rpc/salvar_cache_cadastro_cemaden";
export const ROTA_RPC_AUDITAR_SAUDE_INFRA_CLIMA =
  "/rest/v1/rpc/auditar_saude_infra_clima";

/** Tupla compacta persistida em `cache_cadastro_cemaden.estacoes`: `[id, lat, lon, uf, nome]`. */
export type TuplaEstacaoCemaden = [number, number, number, string, string];

/** Cache derivado de 24 h do cadastro de estações CEMADEN para o conjunto atual de picos. */
export interface CacheCadastroCemaden {
  atualizado_em: string;
  hash_picos: string;
  ufs_alvo: string[];
  estacoes: TuplaEstacaoCemaden[];
}

/** Falha HTTP `>= 400`/timeout registrada em `net._http_response` (`pg_net`). */
export interface FalhaHttpPgNetAuditoria {
  id: number;
  status_code: number | null;
  timed_out: boolean;
  error_msg: string;
  content: string;
  created: string;
}

/** Falha SQL registrada em `cron.job_run_details` (`status = 'failed'`). */
export interface FalhaCronPgAuditoria {
  runid: number;
  jobid: number;
  jobname: string;
  status: string;
  return_message: string;
  start_time: string;
}

/** Retorno estruturado da RPC `auditar_saude_infra_clima`. */
export interface ResultadoAuditoriaInfraClima {
  tamanho_banco_bytes: number;
  maior_id_http_response: number;
  falhas_http: FalhaHttpPgNetAuditoria[];
  maior_runid_cron: number;
  falhas_cron: FalhaCronPgAuditoria[];
}

/** Cache persistido do estado de tempo real entre ticks (preserva incêndios de 58 min, backoff, cursores de auditoria e cadência de 24 h de snapshots estáticos). */
export interface CacheEstadoTempoReal {
  bolhas_chuva?: BolhaChuvaJson[];
  bolhas_incendio?: BolhaIncendioJson[];
  chuva_24h_por_pico?: Record<string, Chuva24hPicoJson>;
  picos_sob_radar?: string[];
  ultimo_http_response_auditado_id?: number;
  ultimo_cron_run_auditado_id?: number;
  ultimo_alerta_tamanho_banco_em?: string;
  altimetria_verificada_em?: string;
  altimetria_hash_picos?: string;
  altitudes_por_pico?: Record<string, number | null>;
  malha_viaria_verificada_em?: string;
  malha_viaria_hash_picos?: string;
  /** Último `init_time` ISO-8601 UTC confirmado do WeatherNext 3 (PEA-0035). */
  ultimo_init_weathernext_utc?: string;
  /** Mês UTC (`YYYY-MM`) do acumulador mensal de cota gratuita do BigQuery. */
  mes_cota_bigquery_utc?: string;
  /** Soma mensal de `totalBytesBilled` reportados pelo BigQuery em `mes_cota_bigquery_utc`. */
  bytes_cobrados_bigquery_mes?: number;
  /** Carimbo ISO-8601 do último alerta deduplicado de 80% de 1 TiB enviado ao Sentry. */
  ultimo_alerta_cota_bigquery_em?: string;
  /** Datas UTC já verificadas como incompletas entre 08:00 e 11:59 após os ponteiros passarem do fim do dia. */
  datas_buffer_incompletas_ate_teto?: string[];
  /** Checksum SHA-256 publicado de `LICENCA.txt` na raiz de `dinamico.arestaclimb.com` (PEA-0037). */
  checksum_sha256_licenca_dinamico?: string;
}

/** Estado persistido por pico das séries de previsão, alertas INMET e checksums confirmados no R2. */
export interface EstadoPicoPersistido {
  checksum_sha256_previsao_publicado: string;
  /** Checksum SHA-256 exato dos bytes `.binarypb` publicados em `v1/picos/{pico_id}/comunidade.binarypb`. */
  checksum_sha256_comunidade_publicado?: string;
  /** Checksum SHA-256 determinístico do conteúdo comunitário (com `gerado_em = ""`) para evitar escrita redundante. */
  checksum_sha256_comunidade_conteudo?: string;
  /** Timestamp ISO-8601 UTC da última publicação comunitária do pico (isolado de `atualizado_em` do clima). */
  comunidade_atualizado_em?: string;
  atualizado_em: string;
  alertas_atualizados_em: string;
  series_por_fonte: Record<string, SeriePrevisaoHistoricoR2>;
  alertas_inmet: AlertaOficialInmet[];
}

/** Linha única (`chave = 'principal'`) de `public.estado_orquestrador_clima`. */
export interface EstadoOrquestradorClima {
  ultima_atualizacao_por_fonte: Record<string, string>;
  ultimo_quadro_pardig_utc: string | null;
  ultima_data_arquivada_utc: string | null;
  backoff_por_fonte: Record<string, BackoffFonte>;
  saude_fontes: Record<string, EstadoFonteJson>;
  cache_met_norway_por_pico: Record<string, CacheMetNorwayPico>;
  cache_estado_tempo_real: CacheEstadoTempoReal;
  estado_picos: Record<string, EstadoPicoPersistido>;
}

/** Uma data UTC (`YYYY-MM-DD`) armazenada em `public.buffer_historico_clima_diario`. */
export interface LinhaBufferHistoricoDiario {
  data_utc: string;
  picos_coordenadas: CoordenadaPicoSnapshotR2[];
  rodadas: RodadaPrevisaoPicoR2[];
  ticks_tempo_real: TickTempoRealObservacaoR2[];
  quadros_pardig: QuadroPardigObservacaoR2[];
  alertas_inmet: AlertaInmetHistoricoR2[];
}

export function criarEstadoOrquestradorVazio(): EstadoOrquestradorClima {
  return {
    ultima_atualizacao_por_fonte: {},
    ultimo_quadro_pardig_utc: null,
    ultima_data_arquivada_utc: null,
    backoff_por_fonte: {},
    saude_fontes: {},
    cache_met_norway_por_pico: {},
    cache_estado_tempo_real: {},
    estado_picos: {},
  };
}

function cabecalhosServiceRole(chaveServiceRole: string): Record<string, string> {
  return {
    apikey: chaveServiceRole,
    Authorization: `Bearer ${chaveServiceRole}`,
    Accept: "application/json",
    "Content-Type": "application/json",
  };
}

/** Lê a linha `'principal'` de `estado_orquestrador_clima` (ou retorna estado vazio no boot inicial). */
export async function lerEstadoOrquestradorSupabase(
  supabaseUrl: string,
  chaveServiceRole: string,
  timeoutMs: number = TIMEOUT_ORQUESTRADOR_SUPABASE_MS,
): Promise<EstadoOrquestradorClima> {
  const resp = await fetch(
    `${supabaseUrl}${ROTA_ESTADO_ORQUESTRADOR_CLIMA}?chave=eq.principal&limit=1`,
    {
      headers: cabecalhosServiceRole(chaveServiceRole),
      signal: AbortSignal.timeout(timeoutMs),
    },
  );
  if (!resp.ok) {
    throw new Error(
      `Leitura de ${ROTA_ESTADO_ORQUESTRADOR_CLIMA} falhou: HTTP ${resp.status} ${await resp.text()}`,
    );
  }
  const linhas = (await resp.json()) as Array<Partial<EstadoOrquestradorClima>>;
  const linha = Array.isArray(linhas) ? linhas[0] : undefined;
  if (!linha || typeof linha !== "object") {
    return criarEstadoOrquestradorVazio();
  }
  const vazio = criarEstadoOrquestradorVazio();
  return {
    ultima_atualizacao_por_fonte: linha.ultima_atualizacao_por_fonte ??
      vazio.ultima_atualizacao_por_fonte,
    ultimo_quadro_pardig_utc: linha.ultimo_quadro_pardig_utc ?? null,
    ultima_data_arquivada_utc: linha.ultima_data_arquivada_utc ?? null,
    backoff_por_fonte: linha.backoff_por_fonte ?? vazio.backoff_por_fonte,
    saude_fontes: linha.saude_fontes ?? vazio.saude_fontes,
    cache_met_norway_por_pico: linha.cache_met_norway_por_pico ??
      vazio.cache_met_norway_por_pico,
    cache_estado_tempo_real: linha.cache_estado_tempo_real ??
      vazio.cache_estado_tempo_real,
    estado_picos: linha.estado_picos ?? vazio.estado_picos,
  };
}

/** Persiste atomicamente o estado consolidado do orquestrador via RPC transacional. */
export async function salvarEstadoOrquestradorSupabase(
  supabaseUrl: string,
  chaveServiceRole: string,
  estado: EstadoOrquestradorClima,
  timeoutMs: number = TIMEOUT_ORQUESTRADOR_SUPABASE_MS,
): Promise<void> {
  const resp = await fetch(
    `${supabaseUrl}${ROTA_RPC_SALVAR_ESTADO_ORQUESTRADOR}`,
    {
      method: "POST",
      headers: cabecalhosServiceRole(chaveServiceRole),
      body: JSON.stringify({
        p_ultima_atualizacao_por_fonte: estado.ultima_atualizacao_por_fonte,
        p_ultimo_quadro_pardig_utc: estado.ultimo_quadro_pardig_utc,
        p_ultima_data_arquivada_utc: estado.ultima_data_arquivada_utc,
        p_backoff_por_fonte: estado.backoff_por_fonte,
        p_saude_fontes: estado.saude_fontes,
        p_cache_met_norway_por_pico: estado.cache_met_norway_por_pico,
        p_cache_estado_tempo_real: estado.cache_estado_tempo_real,
        p_estado_picos: estado.estado_picos,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    },
  );
  if (!resp.ok) {
    throw new Error(
      `RPC ${ROTA_RPC_SALVAR_ESTADO_ORQUESTRADOR} falhou (${resp.status}): ${await resp.text()}`,
    );
  }
  await resp.body?.cancel();
}

/** Acumula incrementalmente dados de um dia UTC no `buffer_historico_clima_diario` via RPC. */
export async function acumularBufferHistoricoClimaSupabase(
  supabaseUrl: string,
  chaveServiceRole: string,
  lote: LinhaBufferHistoricoDiario,
  timeoutMs: number = TIMEOUT_BUFFER_HISTORICO_SUPABASE_MS,
): Promise<void> {
  const resp = await fetch(
    `${supabaseUrl}${ROTA_RPC_ACUMULAR_BUFFER_HISTORICO}`,
    {
      method: "POST",
      headers: cabecalhosServiceRole(chaveServiceRole),
      body: JSON.stringify({
        p_data_utc: lote.data_utc,
        p_picos_coordenadas: lote.picos_coordenadas,
        p_rodadas: lote.rodadas,
        p_ticks_tempo_real: lote.ticks_tempo_real,
        p_quadros_pardig: lote.quadros_pardig,
        p_alertas_inmet: lote.alertas_inmet,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    },
  );
  if (!resp.ok) {
    throw new Error(
      `RPC ${ROTA_RPC_ACUMULAR_BUFFER_HISTORICO} falhou (${resp.status}): ${await resp.text()}`,
    );
  }
  await resp.body?.cancel();
}

/** Lista apenas as chaves `data_utc` pendentes (payload mínimo para evitar OOM em 7 dias acumulados). */
export async function listarDatasBufferHistoricoSupabase(
  supabaseUrl: string,
  chaveServiceRole: string,
  timeoutMs: number = TIMEOUT_ORQUESTRADOR_SUPABASE_MS,
): Promise<string[]> {
  const resp = await fetch(
    `${supabaseUrl}${ROTA_BUFFER_HISTORICO_CLIMA}?select=data_utc&order=data_utc.asc`,
    {
      headers: cabecalhosServiceRole(chaveServiceRole),
      signal: AbortSignal.timeout(timeoutMs),
    },
  );
  if (!resp.ok) {
    throw new Error(
      `Listagem de ${ROTA_BUFFER_HISTORICO_CLIMA} falhou: HTTP ${resp.status} ${await resp.text()}`,
    );
  }
  const linhas = (await resp.json()) as Array<{ data_utc?: string }>;
  return linhas
    .map((l) => l.data_utc)
    .filter((d): d is string => typeof d === "string" && d.length === 10);
}

/** Lê o payload completo de um único dia `data_utc` do buffer para compressão e upload em streaming. */
export async function lerBufferHistoricoDiaSupabase(
  supabaseUrl: string,
  chaveServiceRole: string,
  dataUtc: string,
  timeoutMs: number = TIMEOUT_BUFFER_HISTORICO_SUPABASE_MS,
): Promise<LinhaBufferHistoricoDiario | null> {
  const resp = await fetch(
    `${supabaseUrl}${ROTA_BUFFER_HISTORICO_CLIMA}?data_utc=eq.${dataUtc}&limit=1`,
    {
      headers: cabecalhosServiceRole(chaveServiceRole),
      signal: AbortSignal.timeout(timeoutMs),
    },
  );
  if (!resp.ok) {
    throw new Error(
      `Leitura de ${ROTA_BUFFER_HISTORICO_CLIMA} (${dataUtc}) falhou: HTTP ${resp.status} ${await resp.text()}`,
    );
  }
  const linhas = (await resp.json()) as LinhaBufferHistoricoDiario[];
  return Array.isArray(linhas) && linhas.length > 0 ? linhas[0] : null;
}

/** Remove atomicamente do buffer as datas UTC já confirmadas no R2 (ou excedentes > 7 dias). */
export async function removerDatasBufferHistoricoSupabase(
  supabaseUrl: string,
  chaveServiceRole: string,
  datasUtc: ReadonlyArray<string>,
  timeoutMs: number = TIMEOUT_ORQUESTRADOR_SUPABASE_MS,
): Promise<void> {
  if (datasUtc.length === 0) return;
  const resp = await fetch(
    `${supabaseUrl}${ROTA_RPC_REMOVER_BUFFER_HISTORICO}`,
    {
      method: "POST",
      headers: cabecalhosServiceRole(chaveServiceRole),
      body: JSON.stringify({ p_datas_utc: [...datasUtc] }),
      signal: AbortSignal.timeout(timeoutMs),
    },
  );
  if (!resp.ok) {
    throw new Error(
      `RPC ${ROTA_RPC_REMOVER_BUFFER_HISTORICO} falhou (${resp.status}): ${await resp.text()}`,
    );
  }
  await resp.body?.cancel();
}

/** Lê a linha única `'principal'` de `cache_cadastro_cemaden` (ou `null` quando vazia no boot inicial). */
export async function lerCacheCadastroCemadenSupabase(
  supabaseUrl: string,
  chaveServiceRole: string,
  timeoutMs: number = TIMEOUT_ORQUESTRADOR_SUPABASE_MS,
): Promise<CacheCadastroCemaden | null> {
  const resp = await fetch(
    `${supabaseUrl}${ROTA_CACHE_CADASTRO_CEMADEN}?chave=eq.principal&limit=1`,
    {
      headers: cabecalhosServiceRole(chaveServiceRole),
      signal: AbortSignal.timeout(timeoutMs),
    },
  );
  if (!resp.ok) {
    throw new Error(
      `Leitura de ${ROTA_CACHE_CADASTRO_CEMADEN} falhou: HTTP ${resp.status} ${await resp.text()}`,
    );
  }
  const linhas = (await resp.json()) as Array<Partial<CacheCadastroCemaden>>;
  const linha = Array.isArray(linhas) ? linhas[0] : undefined;
  if (
    !linha ||
    typeof linha.atualizado_em !== "string" ||
    typeof linha.hash_picos !== "string" ||
    !Array.isArray(linha.ufs_alvo) ||
    !Array.isArray(linha.estacoes)
  ) {
    return null;
  }
  return {
    atualizado_em: linha.atualizado_em,
    hash_picos: linha.hash_picos,
    ufs_alvo: linha.ufs_alvo,
    estacoes: linha.estacoes,
  };
}

/** Persiste o cache derivado de 24 h do cadastro CEMADEN via RPC (somente após renovação bem-sucedida). */
export async function salvarCacheCadastroCemadenSupabase(
  supabaseUrl: string,
  chaveServiceRole: string,
  cache: CacheCadastroCemaden,
  timeoutMs: number = TIMEOUT_ORQUESTRADOR_SUPABASE_MS,
): Promise<void> {
  const resp = await fetch(
    `${supabaseUrl}${ROTA_RPC_SALVAR_CACHE_CEMADEN}`,
    {
      method: "POST",
      headers: cabecalhosServiceRole(chaveServiceRole),
      body: JSON.stringify({
        p_atualizado_em: cache.atualizado_em,
        p_hash_picos: cache.hash_picos,
        p_ufs_alvo: cache.ufs_alvo,
        p_estacoes: cache.estacoes,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    },
  );
  if (!resp.ok) {
    throw new Error(
      `RPC ${ROTA_RPC_SALVAR_CACHE_CEMADEN} falhou (${resp.status}): ${await resp.text()}`,
    );
  }
  await resp.body?.cancel();
}

/** Audita falhas `>= 400`/timeout em `net._http_response`, falhas SQL em `cron.job_run_details` e tamanho atual do banco PostgreSQL. */
export async function auditarSaudeInfraClimaSupabase(
  supabaseUrl: string,
  chaveServiceRole: string,
  ultimoIdAuditado: number,
  ultimoRunIdCron: number | null = 0,
  timeoutMs: number = TIMEOUT_ORQUESTRADOR_SUPABASE_MS,
): Promise<ResultadoAuditoriaInfraClima> {
  const resp = await fetch(
    `${supabaseUrl}${ROTA_RPC_AUDITAR_SAUDE_INFRA_CLIMA}`,
    {
      method: "POST",
      headers: cabecalhosServiceRole(chaveServiceRole),
      body: JSON.stringify({
        p_ultimo_id_auditado: Math.max(0, Math.trunc(ultimoIdAuditado)),
        p_ultimo_runid_cron: ultimoRunIdCron === null
          ? null
          : Math.max(0, Math.trunc(ultimoRunIdCron)),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    },
  );
  if (!resp.ok) {
    throw new Error(
      `RPC ${ROTA_RPC_AUDITAR_SAUDE_INFRA_CLIMA} falhou (${resp.status}): ${await resp.text()}`,
    );
  }
  const dados = (await resp.json()) as Partial<ResultadoAuditoriaInfraClima>;
  return {
    tamanho_banco_bytes: Number(dados?.tamanho_banco_bytes ?? 0),
    maior_id_http_response: Number(
      dados?.maior_id_http_response ?? ultimoIdAuditado,
    ),
    falhas_http: Array.isArray(dados?.falhas_http) ? dados.falhas_http : [],
    maior_runid_cron: Number(dados?.maior_runid_cron ?? (ultimoRunIdCron ?? 0)),
    falhas_cron: Array.isArray(dados?.falhas_cron) ? dados.falhas_cron : [],
  };
}
