// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  type CotaAltimetricaDem,
  type LinhaHistoricoChuvaPico,
  type LinhaSnapshotAltimetriaPicos,
  type LinhaSnapshotMalhaViariaPicos,
  ROTA_CONSULTAR_HISTORICO_CHUVA_PICOS,
  ROTA_CONSULTAR_SNAPSHOTS_ALTIMETRIA_PICOS,
  ROTA_CONSULTAR_SNAPSHOTS_MALHA_VIARIA_PICOS,
} from "../../../aresta_api/openapi/generated/ts/clima.ts";

export const TIMEOUT_SUPABASE_PADRAO_MS = 10_000;
export const MAX_TENTATIVAS_LEITURA_SUPABASE = 2;
export const ATRASO_RETRY_LEITURA_SUPABASE_MS = 500;
export const INTERVALO_VERIFICACAO_SNAPSHOTS_ESTATICOS_MS =
  24 * 60 * 60 * 1000;

export interface OpcoesLeituraSupabase {
  timeoutMs?: number;
  maxTentativas?: number;
  atrasoRetryMs?: number;
}

export interface ParametrosDecisaoSnapshotEstatico {
  agora: Date;
  verificadoEmIso?: string;
  hashCatalogoAnterior?: string;
  hashCatalogoAtual: string;
  saudeAnteriorStatus?: string;
  dadosEmCacheValidos?: boolean;
  intervaloMs?: number;
}

/**
 * Define se um snapshot quase estático do Supabase (altimetria SRTM ou malha viária OSM)
 * precisa ser reconsultado neste tick: reexecuta imediatamente quando o catálogo de picos mudar,
 * quando a execução anterior não estiver saudável (`ok`), quando faltarem dados em cache
 * ou após decorrer o intervalo periódico de 24 h.
 */
export function deveVerificarSnapshotEstatico(
  params: ParametrosDecisaoSnapshotEstatico,
): boolean {
  if (params.dadosEmCacheValidos === false) return true;
  if (params.saudeAnteriorStatus !== "ok") return true;
  if (params.hashCatalogoAnterior !== params.hashCatalogoAtual) return true;
  if (!params.verificadoEmIso) return true;
  const verificadoMs = Date.parse(params.verificadoEmIso);
  if (!Number.isFinite(verificadoMs)) return true;
  const intervaloMs =
    params.intervaloMs ?? INTERVALO_VERIFICACAO_SNAPSHOTS_ESTATICOS_MS;
  return params.agora.getTime() - verificadoMs >= intervaloMs;
}

function statusHttpTransitorio(status: number): boolean {
  return status === 429 || status >= 500;
}

/**
 * Executa leitura GET idempotente no PostgREST com retry curto (padrão: 2 tentativas) apenas
 * para falhas transitórias (timeout, rede, HTTP 429 ou 5xx), falhando imediatamente em 4xx definitivo.
 */
async function buscarGetComRetryCurto(
  url: string,
  chaveServiceRole: string,
  opcoes: OpcoesLeituraSupabase = {},
): Promise<Response> {
  const timeoutMs = opcoes.timeoutMs ?? TIMEOUT_SUPABASE_PADRAO_MS;
  const maxTentativas = Math.max(
    1,
    opcoes.maxTentativas ?? MAX_TENTATIVAS_LEITURA_SUPABASE,
  );
  const atrasoRetryMs = Math.max(
    0,
    opcoes.atrasoRetryMs ?? ATRASO_RETRY_LEITURA_SUPABASE_MS,
  );

  for (let tentativa = 1;; tentativa++) {
    try {
      const resp = await fetch(url, {
        headers: {
          apikey: chaveServiceRole,
          Authorization: `Bearer ${chaveServiceRole}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (
        !resp.ok &&
        statusHttpTransitorio(resp.status) &&
        tentativa < maxTentativas
      ) {
        await resp.body?.cancel();
        await new Promise((resolve) => setTimeout(resolve, atrasoRetryMs));
        continue;
      }
      return resp;
    } catch (erro) {
      if (tentativa >= maxTentativas) throw erro;
      await new Promise((resolve) => setTimeout(resolve, atrasoRetryMs));
    }
  }
}

/** Lê o snapshot de altimetria já consolidado no Supabase (`atual`, com fallback para `copia_seguranca`). */
export async function lerAltimetriaExistenteSupabase(
  supabaseUrl: string,
  chaveServiceRole: string,
  opcoes: OpcoesLeituraSupabase = {},
): Promise<Record<string, CotaAltimetricaDem>> {
  for (const slot of ["atual", "copia_seguranca"]) {
    const resp = await buscarGetComRetryCurto(
      `${supabaseUrl}${ROTA_CONSULTAR_SNAPSHOTS_ALTIMETRIA_PICOS}?slot=eq.${slot}&select=altimetria_por_pico&limit=1`,
      chaveServiceRole,
      opcoes,
    );
    if (!resp.ok) {
      throw new Error(
        `Leitura de ${ROTA_CONSULTAR_SNAPSHOTS_ALTIMETRIA_PICOS} (${slot}) falhou: HTTP ${resp.status} ${await resp.text()}`,
      );
    }
    const linhas = (await resp.json()) as LinhaSnapshotAltimetriaPicos[];
    if (
      Array.isArray(linhas) &&
      linhas.length > 0 &&
      linhas[0]?.altimetria_por_pico &&
      typeof linhas[0].altimetria_por_pico === "object"
    ) {
      return linhas[0].altimetria_por_pico;
    }
  }
  return {};
}

/** Lê o `versao_hash` atual da malha viária já salva no Supabase (`atual` ou `copia_seguranca`). */
export async function lerVersaoMalhaViariaSupabase(
  supabaseUrl: string,
  chaveServiceRole: string,
  opcoes: OpcoesLeituraSupabase = {},
): Promise<string | null> {
  for (const slot of ["atual", "copia_seguranca"]) {
    const resp = await buscarGetComRetryCurto(
      `${supabaseUrl}${ROTA_CONSULTAR_SNAPSHOTS_MALHA_VIARIA_PICOS}?slot=eq.${slot}&select=versao_hash&limit=1`,
      chaveServiceRole,
      opcoes,
    );
    if (!resp.ok) {
      throw new Error(
        `Leitura de ${ROTA_CONSULTAR_SNAPSHOTS_MALHA_VIARIA_PICOS} (${slot}) falhou: HTTP ${resp.status} ${await resp.text()}`,
      );
    }
    const linhas = (await resp.json()) as LinhaSnapshotMalhaViariaPicos[];
    if (
      Array.isArray(linhas) &&
      linhas.length > 0 &&
      typeof linhas[0]?.versao_hash === "string"
    ) {
      return linhas[0].versao_hash;
    }
  }
  return null;
}

/**
 * Lê os registros de `historico_chuva_picos` com `data >= dataMinima`, normalizando colunas nulas
 * do PostgREST para campos ausentes conforme o contrato `LinhaHistoricoChuvaPico`.
 */
export async function lerHistoricoChuvaRecenteSupabase(
  supabaseUrl: string,
  chaveServiceRole: string,
  dataMinima: string,
  opcoes: OpcoesLeituraSupabase = {},
): Promise<LinhaHistoricoChuvaPico[]> {
  const resp = await buscarGetComRetryCurto(
    `${supabaseUrl}${ROTA_CONSULTAR_HISTORICO_CHUVA_PICOS}?data=gte.${dataMinima}&order=data.asc`,
    chaveServiceRole,
    opcoes,
  );
  if (!resp.ok) {
    throw new Error(
      `Leitura de ${ROTA_CONSULTAR_HISTORICO_CHUVA_PICOS} falhou: HTTP ${resp.status} ${await resp.text()}`,
    );
  }
  const linhas = (await resp.json()) as Array<Record<string, unknown>>;
  return linhas.map(
    (linha) =>
      Object.fromEntries(
        Object.entries(linha).filter(([, valor]) => valor !== null),
      ) as unknown as LinhaHistoricoChuvaPico,
  );
}

/** Invoca uma rota RPC PostgREST transacional no Supabase para rotacionar os slots `atual` -> `copia_seguranca`. */
export async function chamarRotaRpcSupabase(
  supabaseUrl: string,
  chaveServiceRole: string,
  rotaRpc: string,
  parametros: unknown,
  timeoutMs: number = TIMEOUT_SUPABASE_PADRAO_MS,
): Promise<void> {
  const resp = await fetch(`${supabaseUrl}${rotaRpc}`, {
    method: "POST",
    headers: {
      apikey: chaveServiceRole,
      Authorization: `Bearer ${chaveServiceRole}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(parametros),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!resp.ok) {
    const erroTxt = await resp.text();
    throw new Error(`RPC ${rotaRpc} falhou (${resp.status}): ${erroTxt}`);
  }
}
