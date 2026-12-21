// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  type CotaAltimetricaDem,
  type EstadoFonteJson,
  type LinhaEstadoClimaPicos,
  type LinhaHistoricoChuvaPico,
  type LinhaSnapshotAltimetriaPicos,
  type LinhaSnapshotMalhaViariaPicos,
  ROTA_CONSULTAR_ESTADO_CLIMA_PICOS,
  ROTA_CONSULTAR_HISTORICO_CHUVA_PICOS,
  ROTA_CONSULTAR_SNAPSHOTS_ALTIMETRIA_PICOS,
  ROTA_CONSULTAR_SNAPSHOTS_MALHA_VIARIA_PICOS,
} from "../../../aresta_api/openapi/generated/ts/clima.ts";

export const TIMEOUT_SUPABASE_PADRAO_MS = 10_000;

/** Lê o snapshot de altimetria já consolidado no Supabase (`atual`, com fallback para `copia_seguranca`). */
export async function lerAltimetriaExistenteSupabase(
  supabaseUrl: string,
  chaveServiceRole: string,
  timeoutMs: number = TIMEOUT_SUPABASE_PADRAO_MS,
): Promise<Record<string, CotaAltimetricaDem>> {
  for (const slot of ["atual", "copia_seguranca"]) {
    const resp = await fetch(
      `${supabaseUrl}${ROTA_CONSULTAR_SNAPSHOTS_ALTIMETRIA_PICOS}?slot=eq.${slot}&select=altimetria_por_pico&limit=1`,
      {
        headers: {
          apikey: chaveServiceRole,
          Authorization: `Bearer ${chaveServiceRole}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(timeoutMs),
      },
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
  timeoutMs: number = TIMEOUT_SUPABASE_PADRAO_MS,
): Promise<string | null> {
  for (const slot of ["atual", "copia_seguranca"]) {
    const resp = await fetch(
      `${supabaseUrl}${ROTA_CONSULTAR_SNAPSHOTS_MALHA_VIARIA_PICOS}?slot=eq.${slot}&select=versao_hash&limit=1`,
      {
        headers: {
          apikey: chaveServiceRole,
          Authorization: `Bearer ${chaveServiceRole}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(timeoutMs),
      },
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
 * Lê a saúde das fontes gravada no snapshot anterior (`atual`, com fallback para `copia_seguranca`),
 * usada para alertar o Sentry apenas em transições de estado.
 */
export async function lerSaudeFontesAnteriorSupabase(
  supabaseUrl: string,
  chaveServiceRole: string,
  timeoutMs: number = TIMEOUT_SUPABASE_PADRAO_MS,
): Promise<Record<string, EstadoFonteJson>> {
  for (const slot of ["atual", "copia_seguranca"]) {
    const resp = await fetch(
      `${supabaseUrl}${ROTA_CONSULTAR_ESTADO_CLIMA_PICOS}?slot=eq.${slot}&select=saude_fontes&limit=1`,
      {
        headers: {
          apikey: chaveServiceRole,
          Authorization: `Bearer ${chaveServiceRole}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
    if (!resp.ok) {
      throw new Error(
        `Leitura de ${ROTA_CONSULTAR_ESTADO_CLIMA_PICOS} (${slot}) falhou: HTTP ${resp.status} ${await resp.text()}`,
      );
    }
    const linhas = (await resp.json()) as LinhaEstadoClimaPicos[];
    const saude = linhas[0]?.saude_fontes;
    if (saude && typeof saude === "object" && Object.keys(saude).length > 0) {
      return saude;
    }
  }
  return {};
}

/**
 * Lê os registros de `historico_chuva_picos` com `data >= dataMinima`, normalizando colunas nulas
 * do PostgREST para campos ausentes conforme o contrato `LinhaHistoricoChuvaPico`.
 */
export async function lerHistoricoChuvaRecenteSupabase(
  supabaseUrl: string,
  chaveServiceRole: string,
  dataMinima: string,
  timeoutMs: number = TIMEOUT_SUPABASE_PADRAO_MS,
): Promise<LinhaHistoricoChuvaPico[]> {
  const resp = await fetch(
    `${supabaseUrl}${ROTA_CONSULTAR_HISTORICO_CHUVA_PICOS}?data=gte.${dataMinima}&order=data.asc`,
    {
      headers: {
        apikey: chaveServiceRole,
        Authorization: `Bearer ${chaveServiceRole}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(timeoutMs),
    },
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
