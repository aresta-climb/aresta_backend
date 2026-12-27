// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Coletor de previsões do MET Norway (`locationforecast/2.0/complete`, licença CC BY 4.0)
 * deduplicado em células da grade `0.09°`, sem envio de `altitude` individual, capturando
 * `geometry.coordinates[2]` em `altitude_modelo_m`, com respeito estrito a `Expires`,
 * `If-Modified-Since` -> `HTTP 304` e detecção de `mesmaRodada` inclusive para células
 * exclusivas de calibração sem `serieAnterior` em `estado_celulas_clima`.
 */

import type { SerieCelulaPrevisaoR2 } from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import { arredondar } from "./geometria_contornos.ts";
import type { CelulaGradeClima } from "./grade_celulas_clima.ts";
import { obterDefinicaoFonte } from "./registro_fontes_clima.ts";
import type { RegistroSaudeFontes } from "./saude_fontes.ts";

export const URL_BASE_MET_NORWAY =
  "https://api.met.no/weatherapi/locationforecast/2.0/complete";
export const USER_AGENT_MET_NORWAY =
  "ArestaClimb/1.0 (+https://arestaclimb.com)";
/** Teto de requisições HTTP ao MET Norway por tick (cobre ~195 células em 3 ticks de 10 min sob CPU/RAM seguros). */
export const MAX_CELULAS_REQUISICAO_POR_TICK_MET_NORWAY = 65;
const FATOR_MS_PARA_KMH = 3.6;

export interface CacheMetNorwayCelula {
  expires_em?: string;
  last_modified?: string;
  /** Carimbo ISO-8601 da última verificação HTTP (`200`/`304`) desta célula (coordena ciclos multi-tick). */
  ultima_verificacao_em?: string;
  /** Horizonte completo (h) da última rodada coletada, preservado entre 304/200 mesmo sem `serieAnterior`. */
  ultimo_horizonte_horas?: number;
  /** Último `rodada_modelo_utc` (`meta.updated_at`) observado na célula (evita duplicação em células privadas). */
  ultima_rodada_modelo_utc?: string;
  /** Último `inicio_utc` observado na célula (complementa detecção de `mesmaRodada` em células privadas). */
  ultimo_inicio_utc?: string;
}

/** Alias preservado para compatibilidade tipada com a coluna SQL `cache_met_norway_por_pico`. */
export type CacheMetNorwayPico = CacheMetNorwayCelula;

export interface OpcoesColetaMetNorway {
  celulas: ReadonlyArray<CelulaGradeClima>;
  cacheAnterior: Readonly<Record<string, CacheMetNorwayCelula>>;
  seriesAnterioresPorCelula: Readonly<Record<string, SerieCelulaPrevisaoR2>>;
  agora: Date;
  urlBase?: string;
  saude?: RegistroSaudeFontes;
  concorrencia?: number;
  timeoutMs?: number;
  /** Teto de requisições HTTP por tick (padrão `MAX_CELULAS_REQUISICAO_POR_TICK_MET_NORWAY = 65`). */
  maxCelulasRequisicaoPorTick?: number;
  /** Início ISO-8601 do ciclo multi-tick em andamento; células já verificadas desde este instante são puladas sem HTTP. */
  cicloIniciadoEm?: string;
  fetchFn?: typeof fetch;
}

export interface ResultadoColetaMetNorway {
  status: "ok" | "parcial" | "falha";
  abortadoPorCota: boolean;
  seriesPorCelula: Record<string, SerieCelulaPrevisaoR2>;
  /** Subconjunto contendo apenas as células que receberam nova rodada meteorológica nesta invocação. */
  seriesAtualizadasPorCelula: Record<string, SerieCelulaPrevisaoR2>;
  cacheAtualizado: Record<string, CacheMetNorwayCelula>;
  /** Quantidade de células que efetivamente receberam nova rodada meteorológica nesta invocação. */
  atualizadosNaRodada: number;
  /** Quantidade de células pendentes adiadas para os próximos ticks pelo teto `maxCelulasRequisicaoPorTick`. */
  celulasPendentesRestantes: number;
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

function extrairAltitudeGeometry(json: Record<string, unknown>): number | null {
  const geom = json.geometry as Record<string, unknown> | undefined;
  const coords = geom?.coordinates;
  if (Array.isArray(coords) && coords.length >= 3) {
    return lerNumeroValido(coords[2]);
  }
  return null;
}

function extrairSerieMetNorway(
  json: Record<string, unknown>,
  celula: CelulaGradeClima,
  coletadoEm: string,
): SerieCelulaPrevisaoR2 {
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
      ventoKmh[idx] = ventoMs !== null
        ? arredondar(ventoMs * FATOR_MS_PARA_KMH, 2)
        : null;
      const rajadaMs = lerNumeroValido(instant.wind_speed_of_gust);
      rajadaKmh[idx] = rajadaMs !== null
        ? arredondar(rajadaMs * FATOR_MS_PARA_KMH, 2)
        : null;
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
  const serie: SerieCelulaPrevisaoR2 = {
    fonte_id: "met_norway",
    nome_fonte: def.nomeFonte,
    coletado_em: coletadoEm,
    rodada_modelo_utc: rodadaRaw,
    inicio_utc: new Date(inicioMs).toISOString().replace(".000Z", "Z"),
    passo_horas: 1,
    horizonte_horas: horizonte,
    resolucao_nativa_horas: def.resolucaoNativaHoras,
    latitude_celula: celula.latitude,
    longitude_celula: celula.longitude,
    altitude_modelo_m: extrairAltitudeGeometry(json),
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
 * Coleta as séries do MET Norway para todas as células (`0.09°`), respeitando `Expires`,
 * `If-Modified-Since` (`304`) e detecção de `mesmaRodada` inclusive em células privadas
 * sem `serieAnterior` em `estado_celulas_clima`.
 */
export async function coletarPrevisaoMetNorway(
  opcoes: OpcoesColetaMetNorway,
): Promise<ResultadoColetaMetNorway> {
  const urlBase = opcoes.urlBase ?? URL_BASE_MET_NORWAY;
  const fetchFn = opcoes.fetchFn ?? fetch;
  const timeoutMs = opcoes.timeoutMs ?? 8000;
  const concorrencia = Math.max(1, opcoes.concorrencia ?? 4);
  const maxRequisicoesPorTick = Math.max(
    1,
    opcoes.maxCelulasRequisicaoPorTick ??
      MAX_CELULAS_REQUISICAO_POR_TICK_MET_NORWAY,
  );
  const cicloIniciadoMs = opcoes.cicloIniciadoEm
    ? Date.parse(opcoes.cicloIniciadoEm)
    : Number.NaN;
  const agoraMs = opcoes.agora.getTime();
  const coletadoEm = opcoes.agora.toISOString();

  const seriesPorCelula: Record<string, SerieCelulaPrevisaoR2> = {};
  const seriesAtualizadasPorCelula: Record<string, SerieCelulaPrevisaoR2> = {};
  const cacheAtualizado: Record<string, CacheMetNorwayCelula> = {
    ...opcoes.cacheAnterior,
  };
  let celulasAtendidas = 0;
  let atualizadosNaRodada = 0;
  let falhas = 0;
  let abortadoPorCota = false;
  let ultimoErro = "";
  let idx = 0;

  const celulasElegiveisHttp: CelulaGradeClima[] = [];
  for (const celula of opcoes.celulas) {
    const cacheCelula = opcoes.cacheAnterior[celula.celulaId];
    const serieAnterior = opcoes.seriesAnterioresPorCelula[celula.celulaId];
    const possuiReferenciaAnterior = Boolean(
      serieAnterior ||
        (cacheCelula?.ultima_rodada_modelo_utc &&
          cacheCelula.ultima_rodada_modelo_utc.length > 0),
    );
    const dentroJanelaExpires = Boolean(
      possuiReferenciaAnterior &&
        cacheCelula?.expires_em &&
        Date.parse(cacheCelula.expires_em) > agoraMs,
    );
    const jaVerificadaNoCiclo = Boolean(
      Number.isFinite(cicloIniciadoMs) &&
        cacheCelula?.ultima_verificacao_em &&
        Date.parse(cacheCelula.ultima_verificacao_em) >= cicloIniciadoMs,
    );

    // Respeita janela Expires e células já concluídas no ciclo multi-tick sem gerar tráfego redundante
    if (dentroJanelaExpires || jaVerificadaNoCiclo) {
      if (serieAnterior) {
        seriesPorCelula[celula.celulaId] = serieAnterior;
      }
      celulasAtendidas++;
      continue;
    }

    celulasElegiveisHttp.push(celula);
  }

  // Prioriza células menos recentemente verificadas (evita starvation entre lotes)
  celulasElegiveisHttp.sort((a, b) => {
    const tA = opcoes.cacheAnterior[a.celulaId]?.ultima_verificacao_em;
    const tB = opcoes.cacheAnterior[b.celulaId]?.ultima_verificacao_em;
    const msA = tA && Number.isFinite(Date.parse(tA)) ? Date.parse(tA) : -Infinity;
    const msB = tB && Number.isFinite(Date.parse(tB)) ? Date.parse(tB) : -Infinity;
    return msA - msB;
  });

  const celulasDoLote = celulasElegiveisHttp.slice(0, maxRequisicoesPorTick);
  const celulasAdiadas = celulasElegiveisHttp.slice(maxRequisicoesPorTick);
  const celulasPendentesRestantes = celulasAdiadas.length;

  // Preserva séries públicas anteriores das células adiadas para não apagar estado em memória
  for (const celulaAdiada of celulasAdiadas) {
    const serieAnterior = opcoes.seriesAnterioresPorCelula[celulaAdiada.celulaId];
    if (serieAnterior) {
      seriesPorCelula[celulaAdiada.celulaId] = serieAnterior;
    }
  }

  const processarCelula = async (celula: CelulaGradeClima): Promise<void> => {
    const cacheCelula = opcoes.cacheAnterior[celula.celulaId];
    const serieAnterior = opcoes.seriesAnterioresPorCelula[celula.celulaId];
    const possuiReferenciaAnterior = Boolean(
      serieAnterior ||
        (cacheCelula?.ultima_rodada_modelo_utc &&
          cacheCelula.ultima_rodada_modelo_utc.length > 0),
    );

    const params = new URLSearchParams({
      lat: celula.latitude.toFixed(4),
      lon: celula.longitude.toFixed(4),
    });

    const headers: Record<string, string> = {
      "User-Agent": USER_AGENT_MET_NORWAY,
      Accept: "application/json",
    };
    if (possuiReferenciaAnterior && cacheCelula?.last_modified) {
      headers["If-Modified-Since"] = cacheCelula.last_modified;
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

    if (resp.status === 304 && possuiReferenciaAnterior) {
      await resp.body?.cancel();
      if (serieAnterior) {
        seriesPorCelula[celula.celulaId] = serieAnterior;
      }
      celulasAtendidas++;
      cacheAtualizado[celula.celulaId] = {
        expires_em: novoExpires ?? cacheCelula?.expires_em,
        last_modified: novoLastModified ?? cacheCelula?.last_modified,
        ultima_verificacao_em: coletadoEm,
        ultimo_horizonte_horas: cacheCelula?.ultimo_horizonte_horas,
        ultima_rodada_modelo_utc: cacheCelula?.ultima_rodada_modelo_utc ??
          serieAnterior?.rodada_modelo_utc,
        ultimo_inicio_utc: cacheCelula?.ultimo_inicio_utc ??
          serieAnterior?.inicio_utc,
      };
      return;
    }

    if (!resp.ok) {
      await resp.body?.cancel();
      throw new Error(`HTTP ${resp.status}`);
    }

    const json = (await resp.json()) as Record<string, unknown>;
    const novaSerie = extrairSerieMetNorway(json, celula, coletadoEm);
    const rodadaAnterior = serieAnterior?.rodada_modelo_utc ||
      cacheCelula?.ultima_rodada_modelo_utc || "";
    const inicioAnterior = serieAnterior?.inicio_utc ||
      cacheCelula?.ultimo_inicio_utc || "";
    const mesmaRodada = Boolean(
      novaSerie.rodada_modelo_utc.length > 0 &&
        rodadaAnterior === novaSerie.rodada_modelo_utc &&
        inicioAnterior === novaSerie.inicio_utc &&
        cacheCelula?.ultimo_horizonte_horas === novaSerie.horizonte_horas,
    );

    if (mesmaRodada) {
      // Servidor devolveu HTTP 200 sem nova rodada meteorológica: preserva estado e evita duplicação no R2
      if (serieAnterior) {
        seriesPorCelula[celula.celulaId] = serieAnterior;
      }
    } else {
      seriesPorCelula[celula.celulaId] = novaSerie;
      seriesAtualizadasPorCelula[celula.celulaId] = novaSerie;
      atualizadosNaRodada++;
    }
    celulasAtendidas++;

    cacheAtualizado[celula.celulaId] = {
      ...(novoExpires ? { expires_em: novoExpires } : {}),
      ...(novoLastModified ? { last_modified: novoLastModified } : {}),
      ultima_verificacao_em: coletadoEm,
      ultimo_horizonte_horas: novaSerie.horizonte_horas,
      ...(novaSerie.rodada_modelo_utc.length > 0
        ? { ultima_rodada_modelo_utc: novaSerie.rodada_modelo_utc }
        : {}),
      ultimo_inicio_utc: novaSerie.inicio_utc,
    };
  };

  await Promise.all(
    Array.from(
      { length: Math.min(concorrencia, celulasDoLote.length) },
      async () => {
        while (idx < celulasDoLote.length && !abortadoPorCota) {
          const celula = celulasDoLote[idx++];
          try {
            await processarCelula(celula);
          } catch (erro) {
            falhas++;
            ultimoErro = erro instanceof Error ? erro.message : String(erro);
          }
        }
      },
    ),
  );

  const todasRequisicoesFalharam =
    celulasDoLote.length > 0 && falhas === celulasDoLote.length;
  if (abortadoPorCota || celulasAtendidas === 0 || todasRequisicoesFalharam) {
    const detalhe = ultimoErro || "Nenhuma célula coletada";
    opcoes.saude?.registrarFalha("met_norway", detalhe);
    return {
      status: "falha",
      abortadoPorCota,
      seriesPorCelula,
      seriesAtualizadasPorCelula,
      cacheAtualizado,
      atualizadosNaRodada,
      celulasPendentesRestantes,
      erroResumo: detalhe,
    };
  }
  if (falhas > 0) {
    const detalhe = `${celulasAtendidas}/${opcoes.celulas.length} células (${ultimoErro})`;
    opcoes.saude?.registrarParcial("met_norway", detalhe);
    return {
      status: "parcial",
      abortadoPorCota: false,
      seriesPorCelula,
      seriesAtualizadasPorCelula,
      cacheAtualizado,
      atualizadosNaRodada,
      celulasPendentesRestantes,
      erroResumo: detalhe,
    };
  }
  let maiorHorizonte = 0;
  for (const celula of opcoes.celulas) {
    const h = cacheAtualizado[celula.celulaId]?.ultimo_horizonte_horas ??
      seriesPorCelula[celula.celulaId]?.horizonte_horas ?? 0;
    if (h > maiorHorizonte) maiorHorizonte = h;
  }
  const detalheOk = celulasPendentesRestantes > 0
    ? `${celulasDoLote.length} células no lote (${atualizadosNaRodada} atualizadas, ${celulasPendentesRestantes} pendentes, até ${maiorHorizonte} h)`
    : `${celulasAtendidas} células (${atualizadosNaRodada} atualizadas, até ${maiorHorizonte} h)`;
  opcoes.saude?.registrarSucesso("met_norway", detalheOk);
  return {
    status: "ok",
    abortadoPorCota: false,
    seriesPorCelula,
    seriesAtualizadasPorCelula,
    cacheAtualizado,
    atualizadosNaRodada,
    celulasPendentesRestantes,
  };
}
