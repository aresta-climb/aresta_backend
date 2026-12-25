// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Coletor de previsões horárias (120 h, UTC) dos 6 modelos determinísticos globais via Open-Meteo
 * em lotes multi-coordenadas sequenciais (até 50 picos por requisição, preservando `elevation`
 * individual por pico e ausências sem zeros sintéticos), com suporte a proxy dedicado + fallback
 * direto explícito reportado ao Sentry.
 */

import type { SeriePrevisaoHistoricoR2 } from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import {
  type InterfaceRelatorSentry,
  relatarErroSentry,
} from "../compartilhado/relator_sentry.ts";
import {
  type IdFonteOpenMeteo,
  obterDefinicaoFonte,
} from "./registro_fontes_clima.ts";
import type { RegistroSaudeFontes } from "./saude_fontes.ts";
import type { PicoCoordenada } from "./tipos_clima.ts";

export const URL_BASE_OPEN_METEO = "https://api.open-meteo.com/v1/forecast";
export const TAMANHO_LOTE_OPEN_METEO_PADRAO = 50;
const NOME_SERVICO_SENTRY = "supabase-atualizar-dados-dinamicos";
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
  "cloud_cover",
  "cloud_cover_low",
  "direct_radiation",
  "pressure_msl",
];

export interface OpcoesColetaOpenMeteo {
  fonteId: IdFonteOpenMeteo;
  picos: ReadonlyArray<PicoCoordenada>;
  altitudesPorPico?: Readonly<Record<string, number | null>>;
  agora: Date;
  urlBase?: string;
  /** URL opcional do proxy reverso dedicado na VM GCP (ex.: `https://open-meteo-proxy.arestaclimb.com/v1/forecast`). */
  urlProxy?: string;
  /** Token Bearer opcional autenticado pelo proxy reverso na VM GCP. */
  tokenProxy?: string;
  /** Client ID opcional de Cloudflare Access Service Token para Zero Trust no proxy. */
  cfAccessClientId?: string;
  /** Client Secret opcional de Cloudflare Access Service Token para Zero Trust no proxy. */
  cfAccessClientSecret?: string;
  /** Máximo de picos por requisição multi-coordenadas sequencial (padrão `50`). */
  tamanhoLote?: number;
  saude?: RegistroSaudeFontes;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  relatorSentry?: InterfaceRelatorSentry;
  dsnSentry?: string;
  ambienteSentry?: string;
}

export interface ResultadoColetaOpenMeteo {
  status: "ok" | "parcial" | "falha";
  abortadoPorCota: boolean;
  seriesPorPico: Record<string, SeriePrevisaoHistoricoR2>;
  erroResumo?: string;
  retryAfterSegundos?: number;
  usouFallbackDireto?: boolean;
}

interface ItemLoteOpenMeteo {
  pico: PicoCoordenada;
  altitudeArredondada: number | null;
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

function analisarRetryAfterSegundos(
  cabecalho: string | null,
  agoraMs: number,
): number | undefined {
  const limpo = cabecalho?.trim() ?? "";
  if (!limpo) return undefined;
  const segundos = Number(limpo);
  if (Number.isFinite(segundos) && segundos > 0) {
    return Math.ceil(segundos);
  }
  const dataMs = Date.parse(limpo);
  if (Number.isFinite(dataMs) && dataMs > agoraMs) {
    return Math.max(1, Math.ceil((dataMs - agoraMs) / 1000));
  }
  return undefined;
}

async function extrairMotivoErroHttp(resp: Response): Promise<string> {
  try {
    const bruto = (await resp.text()).trim();
    if (!bruto) return "";
    try {
      const json = JSON.parse(bruto) as { reason?: unknown };
      if (typeof json?.reason === "string" && json.reason.trim().length > 0) {
        return json.reason.trim().replace(/\s+/g, " ").slice(0, 200);
      }
    } catch {
      // Corpo não-JSON: usa texto bruto sanitizado
    }
    return bruto.replace(/\s+/g, " ").slice(0, 200);
  } catch {
    return "";
  }
}

function fatiarLotesOpenMeteo(
  picos: ReadonlyArray<PicoCoordenada>,
  altitudesPorPico: Readonly<Record<string, number | null>> | undefined,
  tamanhoLote: number,
): ItemLoteOpenMeteo[][] {
  const comAltitude: ItemLoteOpenMeteo[] = [];
  const semAltitude: ItemLoteOpenMeteo[] = [];
  for (const pico of picos) {
    const alt = altitudesPorPico?.[pico.id];
    if (typeof alt === "number" && Number.isFinite(alt)) {
      comAltitude.push({ pico, altitudeArredondada: Math.round(alt) });
    } else {
      semAltitude.push({ pico, altitudeArredondada: null });
    }
  }
  const lotes: ItemLoteOpenMeteo[][] = [];
  for (const grupo of [comAltitude, semAltitude]) {
    for (let i = 0; i < grupo.length; i += tamanhoLote) {
      lotes.push(grupo.slice(i, i + tamanhoLote));
    }
  }
  return lotes;
}

/**
 * Coleta as séries horárias de 120 h de um modelo Open-Meteo em lotes multi-coordenadas sequenciais.
 * Em `HTTP 429` ou `HTTP 403` (direto), lê `reason` e `Retry-After` e interrompe imediatamente.
 * Quando `urlProxy` está configurada e o proxy falha (rede/timeout/HTTP != 200 exceto 429), reporta
 * imediatamente ao Sentry e executa fallback explícito direto contra `urlBase`.
 */
export async function coletarPrevisaoOpenMeteo(
  opcoes: OpcoesColetaOpenMeteo,
): Promise<ResultadoColetaOpenMeteo> {
  const def = obterDefinicaoFonte(opcoes.fonteId);
  if (!def || !def.modeloOpenMeteo || !def.horizonteHoras) {
    throw new Error(`Fonte Open-Meteo desconhecida ou sem horizonteHoras: ${opcoes.fonteId}`);
  }
  const urlBase = (opcoes.urlBase ?? URL_BASE_OPEN_METEO).replace(/\?+$/, "");
  const urlProxy = opcoes.urlProxy?.trim()
    ? opcoes.urlProxy.trim().replace(/\?+$/, "")
    : undefined;
  const tokenProxy = opcoes.tokenProxy?.trim() || undefined;
  const cfAccessClientId = opcoes.cfAccessClientId?.trim() || undefined;
  const cfAccessClientSecret = opcoes.cfAccessClientSecret?.trim() || undefined;
  const fetchFn = opcoes.fetchFn ?? fetch;
  const timeoutMs = opcoes.timeoutMs ?? 12_000;
  const tamanhoLote = Math.max(
    1,
    opcoes.tamanhoLote ?? TAMANHO_LOTE_OPEN_METEO_PADRAO,
  );
  const horizonteAlvo = def.horizonteHoras;
  const variaveis = def.incluiUvIndex
    ? [...VARIAVEIS_HORARIAS_BASE, "uv_index"]
    : VARIAVEIS_HORARIAS_BASE;
  const coletadoEm = opcoes.agora.toISOString();
  const agoraMs = opcoes.agora.getTime();

  const lotes = fatiarLotesOpenMeteo(
    opcoes.picos,
    opcoes.altitudesPorPico,
    tamanhoLote,
  );
  const seriesPorPico: Record<string, SeriePrevisaoHistoricoR2> = {};
  let falhas = 0;
  let abortadoPorCota = false;
  let ultimoErro = "";
  let retryAfterSegundos: number | undefined;
  let usouFallbackDireto = false;

  const requisitarComFallbackProxy = async (
    queryString: string,
  ): Promise<Response> => {
    const cabecalhosBase: Record<string, string> = {
      "User-Agent": "ArestaClimb/1.0 (+https://arestaclimb.com)",
    };

    if (!urlProxy) {
      return await fetchFn(`${urlBase}?${queryString}`, {
        headers: cabecalhosBase,
        signal: AbortSignal.timeout(timeoutMs),
      });
    }

    const cabecalhosProxy: Record<string, string> = {
      ...cabecalhosBase,
      ...(tokenProxy ? { Authorization: `Bearer ${tokenProxy}` } : {}),
      ...(cfAccessClientId && cfAccessClientSecret
        ? {
          "CF-Access-Client-Id": cfAccessClientId,
          "CF-Access-Client-Secret": cfAccessClientSecret,
        }
        : {}),
    };

    let motivoFalhaProxy = "";
    let statusProxy: number | undefined;
    try {
      const respProxy = await fetchFn(`${urlProxy}?${queryString}`, {
        headers: cabecalhosProxy,
        signal: AbortSignal.timeout(timeoutMs),
      });
      // HTTP 200 (sucesso) ou 429 (cota vinda do próprio Open-Meteo): devolve sem fallback
      if (respProxy.ok || respProxy.status === 429) {
        return respProxy;
      }
      statusProxy = respProxy.status;
      const detalheCorpo = await extrairMotivoErroHttp(respProxy);
      motivoFalhaProxy = `Proxy Open-Meteo retornou HTTP ${respProxy.status}${
        detalheCorpo ? `: ${detalheCorpo}` : ""
      }`;
    } catch (erroProxy) {
      motivoFalhaProxy = erroProxy instanceof Error
        ? erroProxy.message
        : String(erroProxy);
    }

    // Contingência explícita autorizada: reporta falha do proxy ao Sentry e segue direto ao Open-Meteo
    usouFallbackDireto = true;
    await relatarErroSentry(
      new Error(
        `Proxy Open-Meteo indisponível para '${def.fonteId}' (${motivoFalhaProxy}); fallback direto acionado.`,
      ),
      {
        dsn: opcoes.dsnSentry,
        servico: NOME_SERVICO_SENTRY,
        ambiente: opcoes.ambienteSentry,
        nivel: "error",
        fingerprint: ["open-meteo-proxy-fallback"],
        tags: {
          fonte: def.fonteId,
          origem_falha: "proxy_vm",
        },
        extras: {
          status_proxy: statusProxy ?? null,
          motivo_proxy: motivoFalhaProxy,
          url_proxy: urlProxy,
        },
      },
      opcoes.relatorSentry,
    );

    return await fetchFn(`${urlBase}?${queryString}`, {
      headers: cabecalhosBase,
      signal: AbortSignal.timeout(timeoutMs),
    });
  };

  for (const lote of lotes) {
    if (abortadoPorCota) break;
    const params = new URLSearchParams({
      latitude: lote.map((i) => String(i.pico.latitude)).join(","),
      longitude: lote.map((i) => String(i.pico.longitude)).join(","),
      hourly: variaveis.join(","),
      models: def.modeloOpenMeteo,
      forecast_hours: String(horizonteAlvo),
      timezone: "GMT",
    });
    if (lote[0].altitudeArredondada !== null) {
      params.set(
        "elevation",
        lote.map((i) => String(i.altitudeArredondada)).join(","),
      );
    }

    try {
      const resp = await requisitarComFallbackProxy(params.toString());
      if (resp.status === 429 || resp.status === 403) {
        const motivo = await extrairMotivoErroHttp(resp);
        retryAfterSegundos = analisarRetryAfterSegundos(
          resp.headers.get("retry-after"),
          agoraMs,
        );
        abortadoPorCota = true;
        ultimoErro = `HTTP ${resp.status} (cota/bloqueio)${
          motivo ? `: ${motivo}` : ""
        }`;
        falhas += lote.length;
        break;
      }
      if (!resp.ok) {
        const motivo = await extrairMotivoErroHttp(resp);
        throw new Error(`HTTP ${resp.status}${motivo ? `: ${motivo}` : ""}`);
      }

      const json = await resp.json();
      const listaRespostas = (
        Array.isArray(json) ? json : [json]
      ) as Array<{ hourly?: Record<string, unknown> }>;
      if (listaRespostas.length !== lote.length) {
        throw new Error(
          `Resposta Open-Meteo com ${listaRespostas.length} itens para lote de ${lote.length} picos`,
        );
      }

      for (let idxItem = 0; idxItem < lote.length; idxItem++) {
        const pico = lote[idxItem].pico;
        const hourly = listaRespostas[idxItem]?.hourly;
        const tempos = hourly?.time;
        if (!hourly || !Array.isArray(tempos) || tempos.length === 0) {
          throw new Error(
            `Resposta Open-Meteo sem série hourly.time para ${pico.id}`,
          );
        }

        const horizonte = Math.min(horizonteAlvo, tempos.length);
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

        const tempC = extrairVetorNumericoOpcional(
          hourly,
          "temperature_2m",
          horizonte,
        );
        const orvalho = extrairVetorNumericoOpcional(
          hourly,
          "dew_point_2m",
          horizonte,
        );
        const umidade = extrairVetorNumericoOpcional(
          hourly,
          "relative_humidity_2m",
          horizonte,
        );
        const chuva = extrairVetorNumericoOpcional(
          hourly,
          "precipitation",
          horizonte,
        );
        const probChuva = extrairVetorNumericoOpcional(
          hourly,
          "precipitation_probability",
          horizonte,
        );
        const vento = extrairVetorNumericoOpcional(
          hourly,
          "wind_speed_10m",
          horizonte,
        );
        const rajada = extrairVetorNumericoOpcional(
          hourly,
          "wind_gusts_10m",
          horizonte,
        );
        const ventoDir = extrairVetorNumericoOpcional(
          hourly,
          "wind_direction_10m",
          horizonte,
        );
        const radiacao = extrairVetorNumericoOpcional(
          hourly,
          "shortwave_radiation",
          horizonte,
        );
        const wmo = extrairVetorNumericoOpcional(
          hourly,
          "weather_code",
          horizonte,
          true,
        );
        const nuvens = extrairVetorNumericoOpcional(
          hourly,
          "cloud_cover",
          horizonte,
        );
        const nuvensBaixas = extrairVetorNumericoOpcional(
          hourly,
          "cloud_cover_low",
          horizonte,
        );
        const radDireta = extrairVetorNumericoOpcional(
          hourly,
          "direct_radiation",
          horizonte,
        );
        const pressao = extrairVetorNumericoOpcional(
          hourly,
          "pressure_msl",
          horizonte,
        );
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
        if (nuvens) serie.cobertura_nuvens_pct = nuvens;
        if (nuvensBaixas) serie.nuvens_baixas_pct = nuvensBaixas;
        if (radDireta) serie.radiacao_solar_direta_wm2 = radDireta;
        if (pressao) serie.pressao_nivel_mar_hpa = pressao;
        if (uv) serie.indice_uv = uv;

        seriesPorPico[pico.id] = serie;
      }
    } catch (erro) {
      falhas += lote.length;
      ultimoErro = erro instanceof Error ? erro.message : String(erro);
    }
  }

  const coletados = Object.keys(seriesPorPico).length;
  if (abortadoPorCota || coletados === 0) {
    const detalhe = ultimoErro || "Nenhum pico coletado";
    opcoes.saude?.registrarFalha(def.fonteId, detalhe);
    return {
      status: "falha",
      abortadoPorCota,
      seriesPorPico,
      erroResumo: detalhe,
      ...(retryAfterSegundos !== undefined ? { retryAfterSegundos } : {}),
      ...(usouFallbackDireto ? { usouFallbackDireto } : {}),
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
      ...(usouFallbackDireto ? { usouFallbackDireto } : {}),
    };
  }
  opcoes.saude?.registrarSucesso(
    def.fonteId,
    `${coletados} picos (${horizonteAlvo} h, ${lotes.length} lote${lotes.length > 1 ? "s" : ""})${
      usouFallbackDireto ? " [fallback direto]" : ""
    }`,
  );
  return {
    status: "ok",
    abortadoPorCota: false,
    seriesPorPico,
    ...(usouFallbackDireto ? { usouFallbackDireto } : {}),
  };
}
