// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Coletor de previsões horárias (horizonte nativo, UTC) dos 6 modelos determinísticos globais
 * via Open-Meteo deduplicados por célula da grade espacial nativa (até 25 células por requisição,
 * sem `elevation` individual, capturando `elevation` retornado pela API em `altitude_modelo_m`),
 * com suporte a proxy dedicado + fallback direto explícito reportado ao Sentry.
 */

import type { SerieCelulaPrevisaoR2 } from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import {
  type InterfaceRelatorSentry,
  relatarErroSentry,
} from "../compartilhado/relator_sentry.ts";
import type { CelulaGradeClima } from "./grade_celulas_clima.ts";
import {
  type GuardaOrcamentoExecucao,
  type IdFonteOpenMeteo,
  obterDefinicaoFonte,
} from "./registro_fontes_clima.ts";
import type { RegistroSaudeFontes } from "./saude_fontes.ts";

export const URL_BASE_OPEN_METEO = "https://api.open-meteo.com/v1/forecast";
export const TAMANHO_LOTE_OPEN_METEO_PADRAO = 25;
export const TIMEOUT_OPEN_METEO_PADRAO_MS = 20_000;
/** Timeout menor para a tentativa via proxy GCP (falha cedo deixando folga para o fallback direto). */
export const TIMEOUT_PROXY_OPEN_METEO_PADRAO_MS = 12_000;
/** Interrompe lotes restantes do mesmo tick após falhas consecutivas para evitar estouro de wall-clock. */
export const MAX_FALHAS_CONSECUTIVAS_LOTES_OPEN_METEO = 2;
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
  celulas: ReadonlyArray<CelulaGradeClima>;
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
  /** Máximo de células por requisição multi-coordenadas sequencial (padrão `25`). */
  tamanhoLote?: number;
  /** Guarda preventiva de orçamento (wall-clock / CPU) para interromper novos lotes antes do hard-kill. */
  guardaOrcamento?: GuardaOrcamentoExecucao;
  saude?: RegistroSaudeFontes;
  timeoutMs?: number;
  /** Timeout dedicado da tentativa via proxy reverso (padrão `min(timeoutMs, 12_000)`). */
  timeoutProxyMs?: number;
  fetchFn?: typeof fetch;
  relatorSentry?: InterfaceRelatorSentry;
  dsnSentry?: string;
  ambienteSentry?: string;
}

export interface ResultadoColetaOpenMeteo {
  status: "ok" | "parcial" | "falha";
  abortadoPorCota: boolean;
  seriesPorCelula: Record<string, SerieCelulaPrevisaoR2>;
  erroResumo?: string;
  retryAfterSegundos?: number;
  usouFallbackDireto?: boolean;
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

function fatiarLotesCelulas(
  celulas: ReadonlyArray<CelulaGradeClima>,
  tamanhoLote: number,
): CelulaGradeClima[][] {
  const lotes: CelulaGradeClima[][] = [];
  for (let i = 0; i < celulas.length; i += tamanhoLote) {
    lotes.push(celulas.slice(i, i + tamanhoLote));
  }
  return lotes;
}

/**
 * Coleta as séries horárias de um modelo Open-Meteo por células deduplicadas na grade nativa.
 * Não envia `elevation` individual; registra a altitude da grade devolvida em `altitude_modelo_m`.
 * Nunca interpola `celula_id` nem coordenadas em mensagens de erro de `saude_fontes`.
 */
export async function coletarPrevisaoOpenMeteo(
  opcoes: OpcoesColetaOpenMeteo,
): Promise<ResultadoColetaOpenMeteo> {
  const def = obterDefinicaoFonte(opcoes.fonteId);
  if (!def || !def.modeloOpenMeteo || !def.horizonteHoras) {
    throw new Error(
      `Fonte Open-Meteo desconhecida ou sem horizonteHoras: ${opcoes.fonteId}`,
    );
  }
  const urlBase = (opcoes.urlBase ?? URL_BASE_OPEN_METEO).replace(/\?+$/, "");
  const urlProxy = opcoes.urlProxy?.trim()
    ? opcoes.urlProxy.trim().replace(/\?+$/, "")
    : undefined;
  const tokenProxy = opcoes.tokenProxy?.trim() || undefined;
  const cfAccessClientId = opcoes.cfAccessClientId?.trim() || undefined;
  const cfAccessClientSecret = opcoes.cfAccessClientSecret?.trim() || undefined;
  const fetchFn = opcoes.fetchFn ?? fetch;
  const timeoutMs = opcoes.timeoutMs ?? TIMEOUT_OPEN_METEO_PADRAO_MS;
  const timeoutProxyMs = opcoes.timeoutProxyMs ??
    Math.min(timeoutMs, TIMEOUT_PROXY_OPEN_METEO_PADRAO_MS);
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

  const lotes = fatiarLotesCelulas(opcoes.celulas, tamanhoLote);
  const seriesPorCelula: Record<string, SerieCelulaPrevisaoR2> = {};
  let falhas = 0;
  let falhasConsecutivas = 0;
  let abortadoPorCota = false;
  let ultimoErro = "";
  let retryAfterSegundos: number | undefined;
  let usouFallbackDireto = false;
  let proxyDesativadoNoTick = false;

  type ResultadoRequisicaoLote =
    | { tipo: "ok"; json: unknown }
    | {
      tipo: "cota";
      status: number;
      motivo: string;
      retryAfterSegundos?: number;
    };

  const buscarDireto = async (
    queryString: string,
    cabecalhosBase: Record<string, string>,
  ): Promise<ResultadoRequisicaoLote> => {
    const resp = await fetchFn(`${urlBase}?${queryString}`, {
      headers: cabecalhosBase,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (resp.status === 429 || resp.status === 403) {
      return {
        tipo: "cota",
        status: resp.status,
        motivo: await extrairMotivoErroHttp(resp),
        retryAfterSegundos: analisarRetryAfterSegundos(
          resp.headers.get("retry-after"),
          agoraMs,
        ),
      };
    }
    if (!resp.ok) {
      const motivo = await extrairMotivoErroHttp(resp);
      throw new Error(`HTTP ${resp.status}${motivo ? `: ${motivo}` : ""}`);
    }
    return { tipo: "ok", json: await resp.json() };
  };

  const buscarJsonLoteComFallbackProxy = async (
    queryString: string,
    rotuloLote: string,
  ): Promise<ResultadoRequisicaoLote> => {
    const cabecalhosBase: Record<string, string> = {
      "User-Agent": "ArestaClimb/1.0 (+https://arestaclimb.com)",
    };

    if (!urlProxy || proxyDesativadoNoTick) {
      return await buscarDireto(queryString, cabecalhosBase);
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
    const inicioProxyMs = Date.now();
    try {
      const respProxy = await fetchFn(`${urlProxy}?${queryString}`, {
        headers: cabecalhosProxy,
        signal: AbortSignal.timeout(timeoutProxyMs),
      });
      // HTTP 429 vem do próprio Open-Meteo (cota esgotada): devolve sem acionar fallback direto
      if (respProxy.status === 429) {
        return {
          tipo: "cota",
          status: 429,
          motivo: await extrairMotivoErroHttp(respProxy),
          retryAfterSegundos: analisarRetryAfterSegundos(
            respProxy.headers.get("retry-after"),
            agoraMs,
          ),
        };
      }
      if (respProxy.ok) {
        // Consome o JSON ainda dentro do escopo do proxy para que timeout ou corte no streaming
        // do corpo também acione o fallback direto reportado ao Sentry.
        return { tipo: "ok", json: await respProxy.json() };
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
    const duracaoProxyMs = Math.max(0, Date.now() - inicioProxyMs);

    // Contingência explícita autorizada: desativa proxy nos lotes restantes do mesmo tick,
    // executa o fallback direto (se houver orçamento) e reporta ao Sentry com diagnóstico
    // preciso diferenciando queda da VM proxy vs. lentidão/falha do upstream Open-Meteo.
    proxyDesativadoNoTick = true;
    usouFallbackDireto = true;

    const reportarFallbackSentry = async (detalhes: {
      resultadoFallback: "sucesso" | "cota" | "erro" | "orcamento_esgotado";
      duracaoDiretoMs: number;
      motivoDireto?: string;
    }): Promise<void> => {
      const origemFalha = detalhes.resultadoFallback === "sucesso"
        ? "proxy_vm"
        : detalhes.resultadoFallback === "orcamento_esgotado"
        ? "orcamento_execucao"
        : "upstream_open_meteo";
      const nivel = detalhes.resultadoFallback === "sucesso"
        ? "warning"
        : "error";
      await relatarErroSentry(
        new Error(
          `Proxy Open-Meteo indisponível para '${def.fonteId}' (${rotuloLote}: ${motivoFalhaProxy}); fallback direto acionado.`,
        ),
        {
          dsn: opcoes.dsnSentry,
          servico: NOME_SERVICO_SENTRY,
          ambiente: opcoes.ambienteSentry,
          nivel,
          fingerprint: ["open-meteo-proxy-fallback"],
          tags: {
            fonte: def.fonteId,
            origem_falha: origemFalha,
          },
          extras: {
            lote: rotuloLote,
            status_proxy: statusProxy ?? null,
            motivo_proxy: motivoFalhaProxy,
            url_proxy: urlProxy,
            timeout_proxy_ms: timeoutProxyMs,
            resultado_fallback_direto: detalhes.resultadoFallback,
            duracao_proxy_ms: duracaoProxyMs,
            duracao_direto_ms: detalhes.duracaoDiretoMs,
            ...(detalhes.motivoDireto
              ? { motivo_direto: detalhes.motivoDireto }
              : {}),
          },
        },
        opcoes.relatorSentry,
      );
    };

    if (opcoes.guardaOrcamento && !opcoes.guardaOrcamento.possuiOrcamento()) {
      const motivo = opcoes.guardaOrcamento.motivoEstouro() ?? "wall_clock";
      await reportarFallbackSentry({
        resultadoFallback: "orcamento_esgotado",
        duracaoDiretoMs: 0,
        motivoDireto: motivo,
      });
      throw new Error(`interrompido por guarda de orçamento (${motivo})`);
    }

    const inicioDiretoMs = Date.now();
    try {
      const resultadoDireto = await buscarDireto(queryString, cabecalhosBase);
      const duracaoDiretoMs = Math.max(0, Date.now() - inicioDiretoMs);
      if (resultadoDireto.tipo === "cota") {
        await reportarFallbackSentry({
          resultadoFallback: "cota",
          duracaoDiretoMs,
          motivoDireto: `HTTP ${resultadoDireto.status}${
            resultadoDireto.motivo ? `: ${resultadoDireto.motivo}` : ""
          }`,
        });
      } else {
        await reportarFallbackSentry({
          resultadoFallback: "sucesso",
          duracaoDiretoMs,
        });
      }
      return resultadoDireto;
    } catch (erroDireto) {
      const duracaoDiretoMs = Math.max(0, Date.now() - inicioDiretoMs);
      const motivoDireto = erroDireto instanceof Error
        ? erroDireto.message
        : String(erroDireto);
      await reportarFallbackSentry({
        resultadoFallback: "erro",
        duracaoDiretoMs,
        motivoDireto,
      });
      throw erroDireto;
    }
  };

  for (let idxLote = 0; idxLote < lotes.length; idxLote++) {
    const lote = lotes[idxLote];
    const rotuloLote = `lote ${idxLote + 1}/${lotes.length}`;
    if (opcoes.guardaOrcamento && !opcoes.guardaOrcamento.possuiOrcamento()) {
      const motivo = opcoes.guardaOrcamento.motivoEstouro() ?? "wall_clock";
      for (let k = idxLote; k < lotes.length; k++) falhas += lotes[k].length;
      ultimoErro = `${rotuloLote}: interrompido por guarda de orçamento (${motivo})`;
      break;
    }
    const params = new URLSearchParams({
      latitude: lote.map((c) => String(c.latitude)).join(","),
      longitude: lote.map((c) => String(c.longitude)).join(","),
      hourly: variaveis.join(","),
      models: def.modeloOpenMeteo,
      forecast_hours: String(horizonteAlvo),
      timezone: "GMT",
    });

    try {
      const resultadoLote = await buscarJsonLoteComFallbackProxy(
        params.toString(),
        rotuloLote,
      );
      if (resultadoLote.tipo === "cota") {
        retryAfterSegundos = resultadoLote.retryAfterSegundos;
        abortadoPorCota = true;
        ultimoErro = `${rotuloLote}: HTTP ${resultadoLote.status} (cota/bloqueio)${
          resultadoLote.motivo ? `: ${resultadoLote.motivo}` : ""
        }`;
        falhas += lote.length;
        break;
      }

      const json = resultadoLote.json;
      const listaRespostas = (
        Array.isArray(json) ? json : [json]
      ) as Array<{ elevation?: unknown; hourly?: Record<string, unknown> }>;
      if (listaRespostas.length !== lote.length) {
        throw new Error(
          `Resposta Open-Meteo com ${listaRespostas.length} itens para lote de ${lote.length} células`,
        );
      }

      for (let idxItem = 0; idxItem < lote.length; idxItem++) {
        const celula = lote[idxItem];
        const itemResp = listaRespostas[idxItem];
        const hourly = itemResp?.hourly;
        const tempos = hourly?.time;
        if (!hourly || !Array.isArray(tempos) || tempos.length === 0) {
          throw new Error(
            `Resposta Open-Meteo sem série hourly.time no item ${idxItem} do lote`,
          );
        }

        const altitudeModeloM =
          typeof itemResp?.elevation === "number" &&
            Number.isFinite(itemResp.elevation)
            ? itemResp.elevation
            : null;
        const horizonte = Math.min(horizonteAlvo, tempos.length);
        const serie: SerieCelulaPrevisaoR2 = {
          fonte_id: opcoes.fonteId,
          nome_fonte: def.nomeFonte,
          coletado_em: coletadoEm,
          // Open-Meteo /v1/forecast não informa o instante de inicialização da rodada (Princípio XI).
          rodada_modelo_utc: "",
          inicio_utc: normalizarTimestampIsoUtc(String(tempos[0])),
          passo_horas: 1,
          horizonte_horas: horizonte,
          resolucao_nativa_horas: def.resolucaoNativaHoras,
          latitude_celula: celula.latitude,
          longitude_celula: celula.longitude,
          altitude_modelo_m: altitudeModeloM,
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

        seriesPorCelula[celula.celulaId] = serie;
      }
      falhasConsecutivas = 0;
    } catch (erro) {
      falhas += lote.length;
      falhasConsecutivas++;
      const msgErro = erro instanceof Error ? erro.message : String(erro);
      ultimoErro = `${rotuloLote}: ${msgErro}`;
      if (opcoes.guardaOrcamento && !opcoes.guardaOrcamento.possuiOrcamento()) {
        for (let k = idxLote + 1; k < lotes.length; k++) {
          falhas += lotes[k].length;
        }
        break;
      }
      if (
        falhasConsecutivas >= MAX_FALHAS_CONSECUTIVAS_LOTES_OPEN_METEO &&
        idxLote + 1 < lotes.length
      ) {
        for (let k = idxLote + 1; k < lotes.length; k++) {
          falhas += lotes[k].length;
        }
        ultimoErro =
          `${ultimoErro} (circuit-breaker após ${falhasConsecutivas} lotes falhos consecutivos)`;
        break;
      }
    }
  }

  const coletados = Object.keys(seriesPorCelula).length;
  if (abortadoPorCota || coletados === 0) {
    const detalhe = ultimoErro || "Nenhuma célula coletada";
    opcoes.saude?.registrarFalha(def.fonteId, detalhe);
    return {
      status: "falha",
      abortadoPorCota,
      seriesPorCelula,
      erroResumo: detalhe,
      ...(retryAfterSegundos !== undefined ? { retryAfterSegundos } : {}),
      ...(usouFallbackDireto ? { usouFallbackDireto } : {}),
    };
  }
  if (falhas > 0) {
    const detalhe = `${coletados}/${opcoes.celulas.length} células coletadas (${ultimoErro})`;
    opcoes.saude?.registrarParcial(def.fonteId, detalhe);
    return {
      status: "parcial",
      abortadoPorCota: false,
      seriesPorCelula,
      erroResumo: detalhe,
      ...(usouFallbackDireto ? { usouFallbackDireto } : {}),
    };
  }
  opcoes.saude?.registrarSucesso(
    def.fonteId,
    `${coletados} células (${horizonteAlvo} h, ${lotes.length} lote${lotes.length > 1 ? "s" : ""})${
      usouFallbackDireto ? " [fallback direto]" : ""
    }`,
  );
  return {
    status: "ok",
    abortadoPorCota: false,
    seriesPorCelula,
    ...(usouFallbackDireto ? { usouFallbackDireto } : {}),
  };
}
