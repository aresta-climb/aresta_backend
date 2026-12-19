// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Coletor de previsões horárias (120 h, UTC) dos 6 modelos determinísticos globais via Open-Meteo
 * (1 consulta individual por pico, sem agrupamento em polos, preservando ausências sem zeros sintéticos).
 */

import type { SeriePrevisaoHistoricoR2 } from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import {
  type IdFonteOpenMeteo,
  obterDefinicaoFonte,
} from "./registro_fontes_clima.ts";
import type { RegistroSaudeFontes } from "./saude_fontes.ts";
import type { PicoCoordenada } from "./tipos_clima.ts";

export const URL_BASE_OPEN_METEO = "https://api.open-meteo.com/v1/forecast";
const HORIZONTE_HORAS_PADRAO = 120;
const VARIAVEIS_HORARIAS_BASE = [
  "temperature_2m",
  "dew_point_2m",
  "relative_humidity_2m",
  "precipitation",
  "precipitation_probability",
  "wind_speed_10m",
  "wind_gusts_10m",
  "wind_direction_10m",
  "shortwave_radiation",
  "weather_code",
];

export interface OpcoesColetaOpenMeteo {
  fonteId: IdFonteOpenMeteo;
  picos: ReadonlyArray<PicoCoordenada>;
  altitudesPorPico?: Readonly<Record<string, number | null>>;
  agora: Date;
  urlBase?: string;
  saude?: RegistroSaudeFontes;
  concorrencia?: number;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

export interface ResultadoColetaOpenMeteo {
  status: "ok" | "parcial" | "falha";
  abortadoPorCota: boolean;
  seriesPorPico: Record<string, SeriePrevisaoHistoricoR2>;
  erroResumo?: string;
}

function normalizarTimestampIsoUtc(bruto: string): string {
  const limpo = bruto.trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(limpo)) {
    return `${limpo}:00Z`;
  }
  return limpo.endsWith("Z") ? limpo : `${limpo}Z`;
}

function extrairVetorNumericoOpcional(
  hourly: Record<string, unknown>,
  chave: string,
  tamanho: number,
  inteiro = false,
): (number | null)[] | undefined {
  const bruto = hourly[chave];
  if (!Array.isArray(bruto) || bruto.length === 0) return undefined;
  const saida: (number | null)[] = new Array(tamanho);
  let possuiAlgumValor = false;
  for (let i = 0; i < tamanho; i++) {
    const val = bruto[i];
    if (typeof val === "number" && Number.isFinite(val)) {
      saida[i] = inteiro ? Math.trunc(val) : val;
      possuiAlgumValor = true;
    } else {
      saida[i] = null;
    }
  }
  return possuiAlgumValor ? saida : undefined;
}

/**
 * Coleta as séries horárias de 120 h de um modelo Open-Meteo para todos os picos informados.
 * Em `HTTP 429` ou `HTTP 403`, interrompe imediatamente as demais requisições da fonte para ativar backoff.
 */
export async function coletarPrevisaoOpenMeteo(
  opcoes: OpcoesColetaOpenMeteo,
): Promise<ResultadoColetaOpenMeteo> {
  const def = obterDefinicaoFonte(opcoes.fonteId);
  if (!def || !def.modeloOpenMeteo) {
    throw new Error(`Fonte Open-Meteo desconhecida: ${opcoes.fonteId}`);
  }
  const urlBase = opcoes.urlBase ?? URL_BASE_OPEN_METEO;
  const fetchFn = opcoes.fetchFn ?? fetch;
  const timeoutMs = opcoes.timeoutMs ?? 8000;
  const concorrencia = Math.max(1, opcoes.concorrencia ?? 6);
  const variaveis = def.incluiUvIndex
    ? [...VARIAVEIS_HORARIAS_BASE, "uv_index"]
    : VARIAVEIS_HORARIAS_BASE;
  const coletadoEm = opcoes.agora.toISOString();

  const seriesPorPico: Record<string, SeriePrevisaoHistoricoR2> = {};
  let falhas = 0;
  let abortadoPorCota = false;
  let ultimoErro = "";
  let idx = 0;

  const executarUmPico = async (pico: PicoCoordenada): Promise<void> => {
    const params = new URLSearchParams({
      latitude: String(pico.latitude),
      longitude: String(pico.longitude),
      hourly: variaveis.join(","),
      models: def.modeloOpenMeteo!,
      forecast_hours: String(HORIZONTE_HORAS_PADRAO),
      timezone: "GMT",
    });
    const altitude = opcoes.altitudesPorPico?.[pico.id];
    if (typeof altitude === "number" && Number.isFinite(altitude)) {
      params.set("elevation", String(Math.round(altitude)));
    }

    const resp = await fetchFn(`${urlBase}?${params.toString()}`, {
      headers: { "User-Agent": "ArestaClimb/1.0 (+https://arestaclimb.com)" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (resp.status === 429 || resp.status === 403) {
      await resp.body?.cancel();
      abortadoPorCota = true;
      ultimoErro = `HTTP ${resp.status} (cota/bloqueio)`;
      falhas++;
      return;
    }
    if (!resp.ok) {
      await resp.body?.cancel();
      throw new Error(`HTTP ${resp.status}`);
    }

    const json = (await resp.json()) as { hourly?: Record<string, unknown> };
    const hourly = json?.hourly;
    const tempos = hourly?.time;
    if (!hourly || !Array.isArray(tempos) || tempos.length === 0) {
      throw new Error("Resposta Open-Meteo sem série hourly.time");
    }

    const horizonte = Math.min(HORIZONTE_HORAS_PADRAO, tempos.length);
    const serie: SeriePrevisaoHistoricoR2 = {
      fonte_id: def.fonteId,
      nome_fonte: def.nomeFonte,
      coletado_em: coletadoEm,
      // Open-Meteo /v1/forecast não informa o instante de inicialização da rodada (Princípio XI).
      rodada_modelo_utc: "",
      inicio_utc: normalizarTimestampIsoUtc(String(tempos[0])),
      passo_horas: 1,
      horizonte_horas: horizonte,
      resolucao_nativa_horas: def.resolucaoNativaHoras,
    };

    const tempC = extrairVetorNumericoOpcional(hourly, "temperature_2m", horizonte);
    const orvalho = extrairVetorNumericoOpcional(hourly, "dew_point_2m", horizonte);
    const umidade = extrairVetorNumericoOpcional(hourly, "relative_humidity_2m", horizonte);
    const chuva = extrairVetorNumericoOpcional(hourly, "precipitation", horizonte);
    const probChuva = extrairVetorNumericoOpcional(hourly, "precipitation_probability", horizonte);
    const vento = extrairVetorNumericoOpcional(hourly, "wind_speed_10m", horizonte);
    const rajada = extrairVetorNumericoOpcional(hourly, "wind_gusts_10m", horizonte);
    const ventoDir = extrairVetorNumericoOpcional(hourly, "wind_direction_10m", horizonte);
    const radiacao = extrairVetorNumericoOpcional(hourly, "shortwave_radiation", horizonte);
    const wmo = extrairVetorNumericoOpcional(hourly, "weather_code", horizonte, true);
    const uv = def.incluiUvIndex
      ? extrairVetorNumericoOpcional(hourly, "uv_index", horizonte)
      : undefined;

    if (tempC) serie.temp_c = tempC;
    if (orvalho) serie.ponto_orvalho_c = orvalho;
    if (umidade) serie.umidade_pct = umidade;
    if (chuva) serie.chuva_mm = chuva;
    if (probChuva) serie.prob_chuva_pct = probChuva;
    if (vento) serie.vento_kmh = vento;
    if (rajada) serie.rajada_kmh = rajada;
    if (ventoDir) serie.vento_dir_graus = ventoDir;
    if (radiacao) serie.radiacao_solar_wm2 = radiacao;
    if (wmo) serie.codigo_wmo = wmo;
    if (uv) serie.indice_uv = uv;

    seriesPorPico[pico.id] = serie;
  };

  await Promise.all(
    Array.from({ length: Math.min(concorrencia, opcoes.picos.length) }, async () => {
      while (idx < opcoes.picos.length && !abortadoPorCota) {
        const pico = opcoes.picos[idx++];
        try {
          await executarUmPico(pico);
        } catch (erro) {
          falhas++;
          ultimoErro = erro instanceof Error ? erro.message : String(erro);
        }
      }
    }),
  );

  const coletados = Object.keys(seriesPorPico).length;
  if (abortadoPorCota || coletados === 0) {
    const detalhe = ultimoErro || "Nenhum pico coletado";
    opcoes.saude?.registrarFalha(def.fonteId, detalhe);
    return {
      status: "falha",
      abortadoPorCota,
      seriesPorPico,
      erroResumo: detalhe,
    };
  }
  if (falhas > 0) {
    const detalhe = `${coletados}/${opcoes.picos.length} picos coletados (${ultimoErro})`;
    opcoes.saude?.registrarParcial(def.fonteId, detalhe);
    return {
      status: "parcial",
      abortadoPorCota: false,
      seriesPorPico,
      erroResumo: detalhe,
    };
  }
  opcoes.saude?.registrarSucesso(def.fonteId, `${coletados} picos (120 h)`);
  return { status: "ok", abortadoPorCota: false, seriesPorPico };
}
