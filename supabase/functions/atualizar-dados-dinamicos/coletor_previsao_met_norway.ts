// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Coletor de previsões do MET Norway (`locationforecast/2.0/complete`, licença CC BY 4.0)
 * com `User-Agent` identificável obrigatório, truncamento de coordenadas a 4 casas decimais,
 * respeito estrito a `Expires` e revalidação condicional via `If-Modified-Since` -> `HTTP 304`.
 */

import type { SeriePrevisaoHistoricoR2 } from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import { arredondar } from "./geometria_contornos.ts";
import { obterDefinicaoFonte } from "./registro_fontes_clima.ts";
import type { RegistroSaudeFontes } from "./saude_fontes.ts";
import type { PicoCoordenada } from "./tipos_clima.ts";

export const URL_BASE_MET_NORWAY =
  "https://api.met.no/weatherapi/locationforecast/2.0/complete";
export const USER_AGENT_MET_NORWAY =
  "ArestaClimb/1.0 (+https://arestaclimb.com)";
const FATOR_MS_PARA_KMH = 3.6;

export interface CacheMetNorwayPico {
  expires_em?: string;
  last_modified?: string;
  /** Horizonte completo (h) da última rodada coletada, preservado entre 304/200 mesmo com `estado_picos` em 120 h. */
  ultimo_horizonte_horas?: number;
}

export interface OpcoesColetaMetNorway {
  picos: ReadonlyArray<PicoCoordenada>;
  altitudesPorPico?: Readonly<Record<string, number | null>>;
  cacheAnterior: Readonly<Record<string, CacheMetNorwayPico>>;
  seriesAnterioresPorPico: Readonly<Record<string, SeriePrevisaoHistoricoR2>>;
  agora: Date;
  urlBase?: string;
  saude?: RegistroSaudeFontes;
  concorrencia?: number;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

export interface ResultadoColetaMetNorway {
  status: "ok" | "parcial" | "falha";
  abortadoPorCota: boolean;
  seriesPorPico: Record<string, SeriePrevisaoHistoricoR2>;
  /** Subconjunto de `seriesPorPico` contendo apenas os picos que receberam nova rodada nesta invocação. */
  seriesAtualizadasPorPico: Record<string, SeriePrevisaoHistoricoR2>;
  cacheAtualizado: Record<string, CacheMetNorwayPico>;
  /** Quantidade de picos que efetivamente receberam nova rodada meteorológica nesta invocação. */
  atualizadosNaRodada: number;
  erroResumo?: string;
}

function compactarSePossuiValores(
  vetor: (number | null)[],
): (number | null)[] | undefined {
  return vetor.some((v) => v !== null) ? vetor : undefined;
}

function lerNumeroValido(valor: unknown): number | null {
  return typeof valor === "number" && Number.isFinite(valor) ? valor : null;
}

function parsearCabecalhoDataIso(bruto: string | null): string | undefined {
  if (!bruto) return undefined;
  const ms = Date.parse(bruto);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

function extrairSerieMetNorway(
  json: Record<string, unknown>,
  coletadoEm: string,
): SeriePrevisaoHistoricoR2 {
  const def = obterDefinicaoFonte("met_norway")!;
  const props = json.properties as Record<string, unknown> | undefined;
  const meta = props?.meta as Record<string, unknown> | undefined;
  const timeseries = props?.timeseries;
  if (!Array.isArray(timeseries) || timeseries.length === 0) {
    throw new Error("Resposta MET Norway sem properties.timeseries");
  }

  const inicioMs = Date.parse(String(timeseries[0]?.time ?? ""));
  if (!Number.isFinite(inicioMs)) {
    throw new Error("Timestamp inicial inválido na série MET Norway");
  }

  let maxIndice = 0;
  const entradasIndexadas: Array<{
    idx: number;
    data: Record<string, unknown>;
  }> = [];
  for (const item of timeseries) {
    const tMs = Date.parse(String(item?.time ?? ""));
    if (!Number.isFinite(tMs)) continue;
    const diffHoras = Math.round((tMs - inicioMs) / 3_600_000);
    if (diffHoras < 0) continue;
    if (diffHoras > maxIndice) maxIndice = diffHoras;
    if (item?.data && typeof item.data === "object") {
      entradasIndexadas.push({
        idx: diffHoras,
        data: item.data as Record<string, unknown>,
      });
    }
  }

  const horizonte = maxIndice + 1;
  const tempC: (number | null)[] = new Array(horizonte).fill(null);
  const orvalhoC: (number | null)[] = new Array(horizonte).fill(null);
  const umidade: (number | null)[] = new Array(horizonte).fill(null);
  const chuva: (number | null)[] = new Array(horizonte).fill(null);
  const ventoKmh: (number | null)[] = new Array(horizonte).fill(null);
  const rajadaKmh: (number | null)[] = new Array(horizonte).fill(null);
  const ventoDir: (number | null)[] = new Array(horizonte).fill(null);
  const uvCeuLimpo: (number | null)[] = new Array(horizonte).fill(null);
  const neblina: (number | null)[] = new Array(horizonte).fill(null);
  const nuvens: (number | null)[] = new Array(horizonte).fill(null);
  const nuvensBaixas: (number | null)[] = new Array(horizonte).fill(null);
  const pressao: (number | null)[] = new Array(horizonte).fill(null);

  for (const { idx, data } of entradasIndexadas) {
    const instant = (data.instant as Record<string, unknown> | undefined)
      ?.details as Record<string, unknown> | undefined;
    if (instant) {
      tempC[idx] = lerNumeroValido(instant.air_temperature);
      orvalhoC[idx] = lerNumeroValido(instant.dew_point_temperature);
      umidade[idx] = lerNumeroValido(instant.relative_humidity);
      const ventoMs = lerNumeroValido(instant.wind_speed);
      ventoKmh[idx] =
        ventoMs !== null ? arredondar(ventoMs * FATOR_MS_PARA_KMH, 2) : null;
      const rajadaMs = lerNumeroValido(instant.wind_speed_of_gust);
      rajadaKmh[idx] =
        rajadaMs !== null ? arredondar(rajadaMs * FATOR_MS_PARA_KMH, 2) : null;
      ventoDir[idx] = lerNumeroValido(instant.wind_from_direction);
      uvCeuLimpo[idx] = lerNumeroValido(instant.ultraviolet_index_clear_sky);
      neblina[idx] = lerNumeroValido(instant.fog_area_fraction);
      nuvens[idx] = lerNumeroValido(instant.cloud_area_fraction);
      nuvensBaixas[idx] = lerNumeroValido(instant.cloud_area_fraction_low);
      pressao[idx] = lerNumeroValido(instant.air_pressure_at_sea_level);
    }

    const prox1h = (data.next_1_hours as Record<string, unknown> | undefined)
      ?.details as Record<string, unknown> | undefined;
    const prox6h = (data.next_6_hours as Record<string, unknown> | undefined)
      ?.details as Record<string, unknown> | undefined;
    const mm1h = lerNumeroValido(prox1h?.precipitation_amount);
    const mm6h = lerNumeroValido(prox6h?.precipitation_amount);
    chuva[idx] = mm1h !== null ? mm1h : mm6h;
  }

  const rodadaRaw = typeof meta?.updated_at === "string" ? meta.updated_at : "";
  const serie: SeriePrevisaoHistoricoR2 = {
    fonte_id: def.fonteId,
    nome_fonte: def.nomeFonte,
    coletado_em: coletadoEm,
    rodada_modelo_utc: rodadaRaw,
    inicio_utc: new Date(inicioMs).toISOString().replace(".000Z", "Z"),
    passo_horas: 1,
    horizonte_horas: horizonte,
    resolucao_nativa_horas: def.resolucaoNativaHoras,
  };

  const cTemp = compactarSePossuiValores(tempC);
  const cOrvalho = compactarSePossuiValores(orvalhoC);
  const cUmidade = compactarSePossuiValores(umidade);
  const cChuva = compactarSePossuiValores(chuva);
  const cVento = compactarSePossuiValores(ventoKmh);
  const cRajada = compactarSePossuiValores(rajadaKmh);
  const cDir = compactarSePossuiValores(ventoDir);
  const cUv = compactarSePossuiValores(uvCeuLimpo);
  const cNeblina = compactarSePossuiValores(neblina);
  const cNuvens = compactarSePossuiValores(nuvens);
  const cNuvensBaixas = compactarSePossuiValores(nuvensBaixas);
  const cPressao = compactarSePossuiValores(pressao);

  if (cTemp) serie.temp_c = cTemp;
  if (cOrvalho) serie.ponto_orvalho_c = cOrvalho;
  if (cUmidade) serie.umidade_pct = cUmidade;
  if (cChuva) serie.chuva_mm = cChuva;
  if (cVento) serie.vento_kmh = cVento;
  if (cRajada) serie.rajada_kmh = cRajada;
  if (cDir) serie.vento_dir_graus = cDir;
  if (cUv) serie.indice_uv_ceu_limpo = cUv;
  if (cNeblina) serie.neblina_pct = cNeblina;
  if (cNuvens) serie.cobertura_nuvens_pct = cNuvens;
  if (cNuvensBaixas) serie.nuvens_baixas_pct = cNuvensBaixas;
  if (cPressao) serie.pressao_nivel_mar_hpa = cPressao;

  return serie;
}

/**
 * Coleta as séries do MET Norway para todos os picos, respeitando `Expires` e `If-Modified-Since` (`304`).
 */
export async function coletarPrevisaoMetNorway(
  opcoes: OpcoesColetaMetNorway,
): Promise<ResultadoColetaMetNorway> {
  const urlBase = opcoes.urlBase ?? URL_BASE_MET_NORWAY;
  const fetchFn = opcoes.fetchFn ?? fetch;
  const timeoutMs = opcoes.timeoutMs ?? 8000;
  const concorrencia = Math.max(1, opcoes.concorrencia ?? 4);
  const agoraMs = opcoes.agora.getTime();
  const coletadoEm = opcoes.agora.toISOString();

  const seriesPorPico: Record<string, SeriePrevisaoHistoricoR2> = {};
  const seriesAtualizadasPorPico: Record<string, SeriePrevisaoHistoricoR2> = {};
  const cacheAtualizado: Record<string, CacheMetNorwayPico> = {
    ...opcoes.cacheAnterior,
  };
  let atualizadosNaRodada = 0;
  let falhas = 0;
  let abortadoPorCota = false;
  let ultimoErro = "";
  let idx = 0;

  const processarPico = async (pico: PicoCoordenada): Promise<void> => {
    const cachePico = opcoes.cacheAnterior[pico.id];
    const serieAnterior = opcoes.seriesAnterioresPorPico[pico.id];

    // Respeita janela Expires sem gerar tráfego redundante
    if (
      serieAnterior &&
      cachePico?.expires_em &&
      Date.parse(cachePico.expires_em) > agoraMs
    ) {
      seriesPorPico[pico.id] = serieAnterior;
      return;
    }

    const params = new URLSearchParams({
      lat: pico.latitude.toFixed(4),
      lon: pico.longitude.toFixed(4),
    });
    const altitude = opcoes.altitudesPorPico?.[pico.id];
    if (typeof altitude === "number" && Number.isFinite(altitude)) {
      params.set("altitude", String(Math.round(altitude)));
    }

    const headers: Record<string, string> = {
      "User-Agent": USER_AGENT_MET_NORWAY,
      Accept: "application/json",
    };
    if (serieAnterior && cachePico?.last_modified) {
      headers["If-Modified-Since"] = cachePico.last_modified;
    }

    const resp = await fetchFn(`${urlBase}?${params.toString()}`, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (resp.status === 429 || resp.status === 403) {
      await resp.body?.cancel();
      abortadoPorCota = true;
      ultimoErro = `HTTP ${resp.status} (cota/bloqueio)`;
      falhas++;
      return;
    }

    const novoExpires = parsearCabecalhoDataIso(resp.headers.get("expires"));
    const novoLastModified = resp.headers.get("last-modified") ?? undefined;

    if (resp.status === 304 && serieAnterior) {
      await resp.body?.cancel();
      seriesPorPico[pico.id] = serieAnterior;
      cacheAtualizado[pico.id] = {
        expires_em: novoExpires ?? cachePico?.expires_em,
        last_modified: novoLastModified ?? cachePico?.last_modified,
        ultimo_horizonte_horas: cachePico?.ultimo_horizonte_horas,
      };
      return;
    }

    if (!resp.ok) {
      await resp.body?.cancel();
      throw new Error(`HTTP ${resp.status}`);
    }

    const json = (await resp.json()) as Record<string, unknown>;
    const novaSerie = extrairSerieMetNorway(json, coletadoEm);
    const mesmaRodada =
      Boolean(
        serieAnterior &&
          novaSerie.rodada_modelo_utc.length > 0 &&
          serieAnterior.rodada_modelo_utc === novaSerie.rodada_modelo_utc &&
          serieAnterior.inicio_utc === novaSerie.inicio_utc &&
          cachePico?.ultimo_horizonte_horas === novaSerie.horizonte_horas,
      );
    if (mesmaRodada && serieAnterior) {
      // Servidor devolveu HTTP 200 sem nova rodada meteorológica: preserva série anterior e SHA-256
      seriesPorPico[pico.id] = serieAnterior;
    } else {
      seriesPorPico[pico.id] = novaSerie;
      seriesAtualizadasPorPico[pico.id] = novaSerie;
      atualizadosNaRodada++;
    }
    cacheAtualizado[pico.id] = {
      ...(novoExpires ? { expires_em: novoExpires } : {}),
      ...(novoLastModified ? { last_modified: novoLastModified } : {}),
      ultimo_horizonte_horas: novaSerie.horizonte_horas,
    };
  };

  await Promise.all(
    Array.from({ length: Math.min(concorrencia, opcoes.picos.length) }, async () => {
      while (idx < opcoes.picos.length && !abortadoPorCota) {
        const pico = opcoes.picos[idx++];
        try {
          await processarPico(pico);
        } catch (erro) {
          falhas++;
          ultimoErro = erro instanceof Error ? erro.message : String(erro);
        }
      }
    }),
  );

  const totalDisponivel = Object.keys(seriesPorPico).length;
  if (abortadoPorCota || totalDisponivel === 0) {
    const detalhe = ultimoErro || "Nenhum pico coletado";
    opcoes.saude?.registrarFalha("met_norway", detalhe);
    return {
      status: "falha",
      abortadoPorCota,
      seriesPorPico,
      seriesAtualizadasPorPico,
      cacheAtualizado,
      atualizadosNaRodada,
      erroResumo: detalhe,
    };
  }
  if (falhas > 0) {
    const detalhe = `${totalDisponivel}/${opcoes.picos.length} picos (${ultimoErro})`;
    opcoes.saude?.registrarParcial("met_norway", detalhe);
    return {
      status: "parcial",
      abortadoPorCota: false,
      seriesPorPico,
      seriesAtualizadasPorPico,
      cacheAtualizado,
      atualizadosNaRodada,
      erroResumo: detalhe,
    };
  }
  let maiorHorizonte = 0;
  for (const [picoId, serie] of Object.entries(seriesPorPico)) {
    const h = cacheAtualizado[picoId]?.ultimo_horizonte_horas ??
      serie.horizonte_horas;
    if (h > maiorHorizonte) maiorHorizonte = h;
  }
  opcoes.saude?.registrarSucesso(
    "met_norway",
    `${totalDisponivel} picos (${atualizadosNaRodada} atualizados, até ${maiorHorizonte} h)`,
  );
  return {
    status: "ok",
    abortadoPorCota: false,
    seriesPorPico,
    seriesAtualizadasPorPico,
    cacheAtualizado,
    atualizadosNaRodada,
  };
}
