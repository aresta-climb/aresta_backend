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

/** Cache persistido do estado de tempo real entre ticks (preserva incêndios de 58 min e backoff). */
export interface CacheEstadoTempoReal {
  bolhas_chuva?: BolhaChuvaJson[];
  bolhas_incendio?: BolhaIncendioJson[];
  chuva_24h_por_pico?: Record<string, Chuva24hPicoJson>;
  picos_sob_radar?: string[];
}

/** Estado persistido por pico das séries de previsão, alertas INMET e checksum confirmado no R2. */
export interface EstadoPicoPersistido {
  checksum_sha256_previsao_publicado: string;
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
): Promise<EstadoOrquestradorClima> {
  const resp = await fetch(
    `${supabaseUrl}${ROTA_ESTADO_ORQUESTRADOR_CLIMA}?chave=eq.principal&limit=1`,
    { headers: cabecalhosServiceRole(chaveServiceRole) },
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
): Promise<string[]> {
  const resp = await fetch(
    `${supabaseUrl}${ROTA_BUFFER_HISTORICO_CLIMA}?select=data_utc&order=data_utc.asc`,
    { headers: cabecalhosServiceRole(chaveServiceRole) },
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
): Promise<LinhaBufferHistoricoDiario | null> {
  const resp = await fetch(
    `${supabaseUrl}${ROTA_BUFFER_HISTORICO_CLIMA}?data_utc=eq.${dataUtc}&limit=1`,
    { headers: cabecalhosServiceRole(chaveServiceRole) },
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
): Promise<void> {
  if (datasUtc.length === 0) return;
  const resp = await fetch(
    `${supabaseUrl}${ROTA_RPC_REMOVER_BUFFER_HISTORICO}`,
    {
      method: "POST",
      headers: cabecalhosServiceRole(chaveServiceRole),
      body: JSON.stringify({ p_datas_utc: [...datasUtc] }),
    },
  );
  if (!resp.ok) {
    throw new Error(
      `RPC ${ROTA_RPC_REMOVER_BUFFER_HISTORICO} falhou (${resp.status}): ${await resp.text()}`,
    );
  }
  await resp.body?.cancel();
}
