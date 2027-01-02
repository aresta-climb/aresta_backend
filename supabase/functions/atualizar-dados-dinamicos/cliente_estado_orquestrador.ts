// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Cliente PostgREST/RPC exclusivo de `service_role` para as tabelas privadas do pipeline
 * climático (`PEA-0017` + `PEA-0040` + `PMA-0068`): `public.estado_orquestrador_clima`,
 * `public.pontos_calibracao_privados` e `public.cache_cadastro_cemaden`.
 */

import type { AlertaOficialInmet } from "../../../aresta_api/proto/generated/ts/dinamico.ts";
import type { BackoffFonte } from "./registro_fontes_clima.ts";
import type {
  BolhaChuvaJson,
  BolhaIncendioJson,
  Chuva24hPicoJson,
  EstadoFonteJson,
} from "./tipos_clima.ts";

export const TIMEOUT_ORQUESTRADOR_SUPABASE_MS = 10_000;
export const TAMANHO_PAGINA_ESTADO_CELULAS = 1_000;

export const ROTA_ESTADO_ORQUESTRADOR_CLIMA =
  "/rest/v1/estado_orquestrador_clima";
export const ROTA_PONTOS_CALIBRACAO_PRIVADOS =
  "/rest/v1/pontos_calibracao_privados";
export const ROTA_RPC_SALVAR_ESTADO_ORQUESTRADOR =
  "/rest/v1/rpc/salvar_estado_orquestrador_clima";
export const ROTA_CACHE_CADASTRO_CEMADEN =
  "/rest/v1/cache_cadastro_cemaden";
export const ROTA_RPC_SALVAR_CACHE_CEMADEN =
  "/rest/v1/rpc/salvar_cache_cadastro_cemaden";
export const ROTA_RPC_AUDITAR_SAUDE_INFRA_CLIMA =
  "/rest/v1/rpc/auditar_saude_infra_clima";

/** Tupla compacta persistida em `cache_cadastro_cemaden.estacoes`: `[id, lat, lon, uf, nome]`. */
export type TuplaEstacaoCemaden = [number, number, number, string, string];

/** Cache derivado de 24 h do cadastro nacional de estações CEMADEN. */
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

/** Registro ativo lido de `public.pontos_calibracao_privados` (`service_role` apenas). */
export interface PontoCalibracaoPrivado {
  ponto_id: string;
  rotulo: string;
  tipo: "estacao_cemaden" | "estacao_inmet" | "residencia_camera";
  uf: string;
  latitude: number;
  longitude: number;
  altitude_m: number | null;
  estacao_cemaden_id: number | null;
  estacao_inmet_codigo: string | null;
  ativo: boolean;
}

/** Cache persistido do estado de tempo real entre ticks e cursores operacionais `v2`. */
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
  /** Checksum SHA-256 publicado de `LICENCA.txt` na raiz de `dinamico.arestaclimb.com` (PEA-0037 / PMA-0068). */
  checksum_sha256_licenca_dinamico?: string;
  /** Último hash SHA-256 canônico (sem `coletado_em`) dos avisos INMET gravados em `v2/observacoes/inmet_avisos/`. */
  ultimo_hash_avisos_inmet_v2?: string;
  /** Última data UTC (`YYYY-MM-DD`) em que `SnapshotCadastroCemadenR2` foi gravado em `v2/observacoes/cemaden_cadastro/`. */
  ultima_data_cadastro_cemaden_v2_utc?: string;
  /** Última data UTC em que `catalogo_picos_*.json.gz` foi gravado. */
  ultima_data_catalogo_publico_v2_utc?: string;
  /** Último hash SHA-256 dos pontos públicos ordenados gravados em `v2/catalogo/`. */
  ultimo_hash_catalogo_publico_v2?: string;
  /** Última data UTC em que `catalogo_calibracao_*.json.gz` foi gravado. */
  ultima_data_catalogo_calibracao_v2_utc?: string;
  /** Último hash SHA-256 dos pontos privados ordenados gravados em `v2/calibracao/catalogo/`. */
  ultimo_hash_catalogo_calibracao_v2?: string;
  /** Último `gerado_em` observado em `v2/meta/estado_consenso.binarypb` (guarda pós-bootstrap e detecção de nova rodada). */
  ultimo_consenso_gerado_em?: string;
  /** Último `gerado_em` observado em `v2/meta/estado_consenso_sem_wn3.binarypb` (guarda pós-bootstrap). */
  ultimo_consenso_sem_wn3_gerado_em?: string;
}

/** Metadados leves persistidos por pico em `estado_orquestrador_clima.estado_picos` (alertas INMET + comunidade ODbL 1.0). */
export interface EstadoPicoPersistido {
  /** Checksum SHA-256 exato dos bytes `.binarypb` publicados em `v1/picos/{pico_id}/comunidade.binarypb`. */
  checksum_sha256_comunidade_publicado?: string;
  /** Checksum SHA-256 determinístico do conteúdo comunitário (com `gerado_em = ""`) para evitar escrita redundante. */
  checksum_sha256_comunidade_conteudo?: string;
  /** Timestamp ISO-8601 UTC da última publicação comunitária do pico (isolado de `atualizado_em` do clima). */
  comunidade_atualizado_em?: string;
  atualizado_em: string;
  alertas_atualizados_em: string;
  alertas_inmet: AlertaOficialInmet[];
}

/** Linha única (`chave = 'principal'`) de `public.estado_orquestrador_clima`. */
export interface EstadoOrquestradorClima {
  ultima_atualizacao_por_fonte: Record<string, string>;
  ultimo_quadro_pardig_utc: string | null;
  ultima_data_arquivada_utc: string | null;
  backoff_por_fonte: Record<string, BackoffFonte>;
  saude_fontes: Record<string, EstadoFonteJson>;
  cache_estado_tempo_real: CacheEstadoTempoReal;
  estado_picos: Record<string, EstadoPicoPersistido>;
}

export function criarEstadoOrquestradorVazio(): EstadoOrquestradorClima {
  return {
    ultima_atualizacao_por_fonte: {},
    ultimo_quadro_pardig_utc: null,
    ultima_data_arquivada_utc: null,
    backoff_por_fonte: {},
    saude_fontes: {},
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

/**
 * Projeta estritamente os campos leves permitidos de `EstadoPicoPersistido`,
 * descartando campos legados (`series_por_fonte` e `checksum_sha256_previsao_publicado`).
 */
function sanitizarEstadoPicosLido(
  bruto: unknown,
): Record<string, EstadoPicoPersistido> {
  if (!bruto || typeof bruto !== "object" || Array.isArray(bruto)) return {};
  const saida: Record<string, EstadoPicoPersistido> = {};
  for (const [picoId, item] of Object.entries(bruto as Record<string, unknown>)) {
    if (!item || typeof item !== "object") continue;
    const ep = item as Record<string, unknown>;
    const projetado: EstadoPicoPersistido = {
      atualizado_em: typeof ep.atualizado_em === "string" ? ep.atualizado_em : "",
      alertas_atualizados_em: typeof ep.alertas_atualizados_em === "string"
        ? ep.alertas_atualizados_em
        : "",
      alertas_inmet: Array.isArray(ep.alertas_inmet)
        ? (ep.alertas_inmet as AlertaOficialInmet[])
        : [],
    };
    if (typeof ep.checksum_sha256_comunidade_publicado === "string") {
      projetado.checksum_sha256_comunidade_publicado =
        ep.checksum_sha256_comunidade_publicado;
    }
    if (typeof ep.checksum_sha256_comunidade_conteudo === "string") {
      projetado.checksum_sha256_comunidade_conteudo =
        ep.checksum_sha256_comunidade_conteudo;
    }
    if (typeof ep.comunidade_atualizado_em === "string") {
      projetado.comunidade_atualizado_em = ep.comunidade_atualizado_em;
    }
    saida[picoId] = projetado;
  }
  return saida;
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
    cache_estado_tempo_real: linha.cache_estado_tempo_real ??
      vazio.cache_estado_tempo_real,
    estado_picos: sanitizarEstadoPicosLido(linha.estado_picos),
  };
}

/**
 * Persiste atomicamente o estado consolidado do orquestrador via RPC transacional,
 * zerando colunas legadas migradas para `aresta_pipelines` (`p_ultimo_quadro_pardig_utc: null`
 * e `p_cache_met_norway_por_pico: {}`).
 */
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
        p_ultimo_quadro_pardig_utc: null,
        p_ultima_data_arquivada_utc: estado.ultima_data_arquivada_utc,
        p_backoff_por_fonte: estado.backoff_por_fonte,
        p_saude_fontes: estado.saude_fontes,
        p_cache_met_norway_por_pico: {},
        p_cache_estado_tempo_real: estado.cache_estado_tempo_real,
        p_estado_picos: sanitizarEstadoPicosLido(estado.estado_picos),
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

/** Lê todos os pontos ativos de `public.pontos_calibracao_privados` (`service_role` apenas, com paginação `Range`). */
export async function lerPontosCalibracaoPrivadosSupabase(
  supabaseUrl: string,
  chaveServiceRole: string,
  timeoutMs: number = TIMEOUT_ORQUESTRADOR_SUPABASE_MS,
): Promise<PontoCalibracaoPrivado[]> {
  const saida: PontoCalibracaoPrivado[] = [];
  let inicio = 0;

  while (true) {
    const fim = inicio + TAMANHO_PAGINA_ESTADO_CELULAS - 1;
    const resp = await fetch(
      `${supabaseUrl}${ROTA_PONTOS_CALIBRACAO_PRIVADOS}?select=ponto_id,rotulo,tipo,uf,latitude,longitude,altitude_m,estacao_cemaden_id,estacao_inmet_codigo,ativo&ativo=eq.true&order=ponto_id.asc`,
      {
        headers: {
          ...cabecalhosServiceRole(chaveServiceRole),
          "Range-Unit": "items",
          Range: `${inicio}-${fim}`,
        },
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
    if (!resp.ok && resp.status !== 206) {
      throw new Error(
        `Leitura de ${ROTA_PONTOS_CALIBRACAO_PRIVADOS} falhou: HTTP ${resp.status} ${await resp.text()}`,
      );
    }
    const pagina = (await resp.json()) as Array<Partial<PontoCalibracaoPrivado>>;
    if (!Array.isArray(pagina)) {
      throw new Error(
        `Resposta inesperada de ${ROTA_PONTOS_CALIBRACAO_PRIVADOS}: esperado array JSON.`,
      );
    }

    for (const item of pagina) {
      if (
        typeof item.ponto_id !== "string" ||
        typeof item.rotulo !== "string" ||
        (item.tipo !== "estacao_cemaden" &&
          item.tipo !== "estacao_inmet" &&
          item.tipo !== "residencia_camera") ||
        typeof item.uf !== "string" ||
        typeof item.latitude !== "number" ||
        !Number.isFinite(item.latitude) ||
        typeof item.longitude !== "number" ||
        !Number.isFinite(item.longitude)
      ) {
        continue;
      }
      saida.push({
        ponto_id: item.ponto_id,
        rotulo: item.rotulo,
        tipo: item.tipo,
        uf: item.uf.trim().toUpperCase(),
        latitude: item.latitude,
        longitude: item.longitude,
        altitude_m:
          typeof item.altitude_m === "number" && Number.isFinite(item.altitude_m)
            ? item.altitude_m
            : null,
        estacao_cemaden_id:
          typeof item.estacao_cemaden_id === "number" &&
            Number.isFinite(item.estacao_cemaden_id)
            ? Math.trunc(item.estacao_cemaden_id)
            : null,
        estacao_inmet_codigo:
          typeof item.estacao_inmet_codigo === "string" &&
            item.estacao_inmet_codigo.trim().length > 0
            ? item.estacao_inmet_codigo.trim()
            : null,
        ativo: item.ativo !== false,
      });
    }

    if (pagina.length < TAMANHO_PAGINA_ESTADO_CELULAS) {
      break;
    }
    inicio += TAMANHO_PAGINA_ESTADO_CELULAS;
  }

  return saida;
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
