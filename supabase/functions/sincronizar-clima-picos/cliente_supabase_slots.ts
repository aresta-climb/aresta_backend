// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  type CotaAltimetricaDem,
  type EstadoFonteJson,
  type EventoChuvaJson,
  type LinhaEstadoClimaPicos,
  type LinhaSnapshotAltimetriaPicos,
  type LinhaSnapshotMalhaViariaPicos,
  ROTA_CONSULTAR_ESTADO_CLIMA_PICOS,
  ROTA_CONSULTAR_SNAPSHOTS_ALTIMETRIA_PICOS,
  ROTA_CONSULTAR_SNAPSHOTS_MALHA_VIARIA_PICOS,
} from "../../../aresta_api/openapi/generated/ts/clima.ts";

export interface EstadoClimaPersistido {
  chuvaPorPico: Record<string, EventoChuvaJson[]>;
  ultimoHistoricoMeteoEm: string | null;
  saudeFontesAnterior: Record<string, EstadoFonteJson>;
}

/** Lê o snapshot de altimetria já consolidado no Supabase (`atual`, com fallback para `copia_seguranca`). */
export async function lerAltimetriaExistenteSupabase(
  supabaseUrl: string,
  chaveServiceRole: string,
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
 * Lê a curva hídrica de 5 dias e o carimbo da última coleta horária do Open-Meteo em `estado_clima_picos`,
 * permitindo que ciclos de 10 minutos atualizem radar + pluviômetros sem reconsultar 120h de histórico a cada 10 min.
 */
export async function lerEstadoClimaExistenteSupabase(
  supabaseUrl: string,
  chaveServiceRole: string,
): Promise<EstadoClimaPersistido> {
  for (const slot of ["atual", "copia_seguranca"]) {
    const resp = await fetch(
      `${supabaseUrl}${ROTA_CONSULTAR_ESTADO_CLIMA_PICOS}?slot=eq.${slot}&select=chuva_por_pico,saude_fontes&limit=1`,
      {
        headers: {
          apikey: chaveServiceRole,
          Authorization: `Bearer ${chaveServiceRole}`,
          Accept: "application/json",
        },
      },
    );
    if (!resp.ok) {
      throw new Error(
        `Leitura de ${ROTA_CONSULTAR_ESTADO_CLIMA_PICOS} (${slot}) falhou: HTTP ${resp.status} ${await resp.text()}`,
      );
    }
    const linhas = (await resp.json()) as LinhaEstadoClimaPicos[];
    if (Array.isArray(linhas) && linhas.length > 0 && linhas[0]) {
      const brutoChuva = linhas[0].chuva_por_pico;
      const chuvaPorPico =
        brutoChuva && typeof brutoChuva === "object" ? brutoChuva : {};
      const brutoSaude = linhas[0].saude_fontes;
      const saudeFontesAnterior: Record<string, EstadoFonteJson> =
        brutoSaude && typeof brutoSaude === "object" ? brutoSaude : {};
      const histFonte = saudeFontesAnterior.open_meteo_historico;
      const ultimoHistoricoMeteoEm =
        histFonte?.status === "ok" &&
          typeof histFonte?.verificado_em === "string"
          ? histFonte.verificado_em
          : null;
      if (
        Object.keys(chuvaPorPico).length > 0 ||
        Object.keys(saudeFontesAnterior).length > 0 ||
        ultimoHistoricoMeteoEm
      ) {
        return { chuvaPorPico, ultimoHistoricoMeteoEm, saudeFontesAnterior };
      }
    }
  }
  return {
    chuvaPorPico: {},
    ultimoHistoricoMeteoEm: null,
    saudeFontesAnterior: {},
  };
}

/** Invoca uma rota RPC PostgREST transacional no Supabase para rotacionar os slots `atual` -> `copia_seguranca`. */
export async function chamarRotaRpcSupabase(
  supabaseUrl: string,
  chaveServiceRole: string,
  rotaRpc: string,
  parametros: unknown,
): Promise<void> {
  const resp = await fetch(`${supabaseUrl}${rotaRpc}`, {
    method: "POST",
    headers: {
      apikey: chaveServiceRole,
      Authorization: `Bearer ${chaveServiceRole}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(parametros),
  });
  if (!resp.ok) {
    const erroTxt = await resp.text();
    throw new Error(`RPC ${rotaRpc} falhou (${resp.status}): ${erroTxt}`);
  }
}
