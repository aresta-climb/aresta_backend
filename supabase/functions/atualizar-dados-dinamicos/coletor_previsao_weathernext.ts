// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Coletor privado em 2 passos do Google DeepMind WeatherNext 3 (`0.1°`, BigQuery REST API v2)
 * destinado exclusivamente ao Data Lake histórico privado (`aresta-clima-historico`, PEA-0035 / PEA-0040).
 *
 * Regras operacionais:
 * - Cobre a união deduplicada em grade `0.10°` (`g0.1:lat,lon`) de picos públicos e pontos
 *   privados de calibração (filtrados por países restritos) em um único `MULTIPOINT` sem `JOIN`.
 * - Retorna séries indexadas por `celula_id` (`SerieCelulaPrevisaoR2`, `altitude_modelo_m: null`)
 *   agrupadas por `rodadaModeloUtc` (`initIso`) para gravação direta em `v2/` e avanço contíguo
 *   do ponteiro item a item pelo orquestrador.
 * - Falhas de credencial, OAuth2 ou HTTP ficam isoladas em `weathernext_3` com detalhe genérico
 *   (jamais interpolando `celula_id` em `saude_fontes`).
 */

import type { SerieCelulaPrevisaoR2 } from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import {
  type InterfaceRelatorSentry,
  relatarErroSentry,
} from "../compartilhado/relator_sentry.ts";
import {
  obterAccessTokenGoogleBigQuery,
  parsearCredenciaisServiceAccountGoogle,
  type TokenOAuthGoogleEmCache,
} from "./autenticacao_google_jwt.ts";
import {
  ErroConsultaBigQueryRest,
  executarConsultaBigQueryRest,
  parsearInteiroNaoNegativoBigQuery,
  parsearNumeroBigQuery,
} from "./cliente_bigquery_rest.ts";
import {
  filtrarPicosElegiveisWeatherNext,
  montarLiteralMultipoint,
} from "./filtro_paises_restritos.ts";
import { arredondar } from "./geometria_contornos.ts";
import {
  type CelulaGradeClima,
  deduplicarPontosPorGrade,
  gerarChaveCelula,
  type PontoGeograficoGrade,
} from "./grade_celulas_clima.ts";
import { deslocarDataIso } from "./historico_chuva_cemaden.ts";
import {
  type GuardaOrcamentoExecucao,
  obterDefinicaoFonte,
} from "./registro_fontes_clima.ts";
import {
  INTERVALO_BATIMENTO_PERSISTENCIA_SENTRY_MS,
  type RegistroSaudeFontes,
} from "./saude_fontes.ts";
import type { PicoCoordenada } from "./tipos_clima.ts";

export const PROJETO_GCP_WEATHERNEXT_PADRAO = "app-escalada-croquis";
export const DATASET_WEATHERNEXT_PADRAO = "weathernext_3";
export const TABELA_WEATHERNEXT_PADRAO = "weathernext_3_0_0_0p1deg";
export const MAX_RODADAS_WEATHERNEXT_POR_TICK = 1;
export const HORIZONTE_PRINCIPAL_WEATHERNEXT_H = 360;
export const HORIZONTE_INTERMEDIARIO_WEATHERNEXT_H = 48;
/** 80% de 1 TiB (`1.099.511.627.776` bytes) = `879.609.302.220` bytes. */
export const LIMIAR_ALERTA_COTA_BIGQUERY_BYTES = Math.floor(
  0.8 * 1024 * 1024 * 1024 * 1024,
);

const GRADE_WEATHERNEXT_GRAUS = 0.1;
const UMA_HORA_MS = 3_600_000;
const JANELA_PRINCIPAL_MS = (7 * 60 + 55) * 60_000;
const JANELA_INTERMEDIARIA_MS = (7 * 60 + 10) * 60_000;
const ATRASO_COLD_START_MS = 8 * UMA_HORA_MS;
const LIMITE_LACUNA_PERMANENTE_MS = 12 * UMA_HORA_MS;
const LIMITE_RODADA_POSTERIOR_MS = 2 * UMA_HORA_MS;
const LIMITE_RODADA_POSTERIOR_PRINCIPAL_MS = 4 * UMA_HORA_MS;
const LIMITE_SALTO_ATRASO_LONGO_MS = 24 * UMA_HORA_MS;
const LIMITE_ALERTA_HORIZONTE_CURTO_MS = UMA_HORA_MS;
const NOME_SERVICO_SENTRY = "supabase-atualizar-dados-dinamicos";

export interface EstadoCotaMensalBigQuery {
  mes?: string;
  bytesMes?: number;
  ultimoAlertaEm?: string;
}

export interface ResultadoCotaMensalBigQuery {
  mes: string;
  bytesMes: number;
  ultimoAlertaEm?: string;
  alertouNestaChamada: boolean;
}

export interface RodadaColetadaWeatherNextV2 {
  rodadaModeloUtc: string;
  coletadoEm: string;
  previsoesPorCelula: Record<string, SerieCelulaPrevisaoR2>;
}

export interface OpcoesColetaWeatherNext {
  picos: ReadonlyArray<PicoCoordenada>;
  pontosCalibracao?: ReadonlyArray<PontoGeograficoGrade>;
  credenciaisJson?: string;
  projectId?: string;
  dataset?: string;
  tabela?: string;
  ultimoInitWeatherNextUtc: string | null;
  ultimaDataArquivadaUtc: string | null;
  agora: Date;
  urlBaseBigQuery?: string;
  saude?: RegistroSaudeFontes;
  guardaOrcamento?: GuardaOrcamentoExecucao;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  cacheTokens?: Map<string, TokenOAuthGoogleEmCache>;
  relatorSentry?: InterfaceRelatorSentry;
  dsnSentry?: string;
  ambienteSentry?: string;
}

export interface ResultadoColetaWeatherNext {
  rodadasColetadas: RodadaColetadaWeatherNextV2[];
  /** Novo cursor candidato para lacunas puladas ou última rodada coletada (avançar contiguamente por item confirmado no R2). */
  ultimoInitCandidatoUtc: string | null;
  lacunasPuladas: string[];
  bytesCobrados: number;
  houveErroFatal: boolean;
  erroResumo?: string;
}

/** Indica se a rodada UTC pertence ao ciclo principal de 15 dias (`00, 06, 12, 18 UTC`). */
export function ehRodadaPrincipalWeatherNext(instante: Date): boolean {
  const h = instante.getUTCHours();
  return h === 0 || h === 6 || h === 12 || h === 18;
}

function janelaMinimaMsParaRodada(instante: Date): number {
  return ehRodadaPrincipalWeatherNext(instante)
    ? JANELA_PRINCIPAL_MS
    : JANELA_INTERMEDIARIA_MS;
}

function horizonteEsperadoParaRodada(instante: Date): number {
  return ehRodadaPrincipalWeatherNext(instante)
    ? HORIZONTE_PRINCIPAL_WEATHERNEXT_H
    : HORIZONTE_INTERMEDIARIO_WEATHERNEXT_H;
}

function truncarParaHoraUtcMs(ms: number): number {
  return Math.floor(ms / UMA_HORA_MS) * UMA_HORA_MS;
}

function formatarInitUtcCanonico(ms: number): string {
  return new Date(ms).toISOString().replace(".000Z", "Z");
}

function compactarVetorSeNaoVazio(
  vetor: (number | null)[],
): (number | null)[] | undefined {
  return vetor.some((v) => v !== null) ? vetor : undefined;
}

function lerNumeroCompacto(valor: unknown): number | null {
  if (typeof valor !== "number" || !Number.isFinite(valor)) return null;
  return valor === 0 ? 0 : valor;
}

function sqlNumeroCompacto(
  coluna: string,
  expressaoConvertida: string,
): string {
  return `IF(${coluna} IS NULL OR IS_NAN(${coluna}) OR IS_INF(${coluna}), 'null', CAST(${expressaoConvertida} AS STRING))`;
}

function construirSerieWeatherNextDeJsonCompacto(opcoes: {
  celula: CelulaGradeClima;
  initIso: string;
  coletadoEm: string;
  horizonteAlvo: number;
  nomeFonte: string;
  serieJsonBruto: unknown;
}): SerieCelulaPrevisaoR2 {
  const n = opcoes.horizonteAlvo;
  const tempC: (number | null)[] = new Array(n).fill(null);
  const tempP10: (number | null)[] = new Array(n).fill(null);
  const tempP50: (number | null)[] = new Array(n).fill(null);
  const tempP90: (number | null)[] = new Array(n).fill(null);
  const pontoOrvalho: (number | null)[] = new Array(n).fill(null);
  const chuva: (number | null)[] = new Array(n).fill(null);
  const chuvaP10: (number | null)[] = new Array(n).fill(null);
  const chuvaP25: (number | null)[] = new Array(n).fill(null);
  const chuvaP50: (number | null)[] = new Array(n).fill(null);
  const chuvaP75: (number | null)[] = new Array(n).fill(null);
  const chuvaP90: (number | null)[] = new Array(n).fill(null);
  const chuvaImerg: (number | null)[] = new Array(n).fill(null);
  const chuvaImergP50: (number | null)[] = new Array(n).fill(null);
  const chuvaImergP90: (number | null)[] = new Array(n).fill(null);
  const vento: (number | null)[] = new Array(n).fill(null);
  const ventoP90: (number | null)[] = new Array(n).fill(null);
  const ventoDir: (number | null)[] = new Array(n).fill(null);
  const nuvens: (number | null)[] = new Array(n).fill(null);
  const nuvensBaixas: (number | null)[] = new Array(n).fill(null);
  const radGlobal: (number | null)[] = new Array(n).fill(null);
  const radDireta: (number | null)[] = new Array(n).fill(null);
  const pressao: (number | null)[] = new Array(n).fill(null);

  if (typeof opcoes.serieJsonBruto !== "string") {
    throw new Error(
      "Resposta WeatherNext 3 sem string JSON compacta de passos horários.",
    );
  }
  let listaBruta: unknown;
  try {
    listaBruta = JSON.parse(opcoes.serieJsonBruto);
  } catch {
    throw new Error("Resposta WeatherNext 3 com JSON compacto malformado.");
  }
  if (!Array.isArray(listaBruta)) {
    throw new Error(
      "Resposta WeatherNext 3 sem array JSON de passos horários.",
    );
  }

  for (const item of listaBruta) {
    if (!Array.isArray(item) || item.length < 23) {
      throw new Error(
        "Passo horário malformado na série JSON WeatherNext 3 (< 23 colunas).",
      );
    }
    const hora = parsearInteiroNaoNegativoBigQuery(item[0]);
    if (hora === null || hora < 1) {
      throw new Error(
        "Passo horário inválido (hours < 1 ou nulo) na série WeatherNext 3.",
      );
    }
    if (hora > n) continue;
    const idx = hora - 1;

    tempC[idx] = lerNumeroCompacto(item[1]);
    tempP10[idx] = lerNumeroCompacto(item[2]);
    tempP50[idx] = lerNumeroCompacto(item[3]);
    tempP90[idx] = lerNumeroCompacto(item[4]);
    pontoOrvalho[idx] = lerNumeroCompacto(item[5]);
    chuva[idx] = lerNumeroCompacto(item[6]);
    chuvaP10[idx] = lerNumeroCompacto(item[7]);
    chuvaP25[idx] = lerNumeroCompacto(item[8]);
    chuvaP50[idx] = lerNumeroCompacto(item[9]);
    chuvaP75[idx] = lerNumeroCompacto(item[10]);
    chuvaP90[idx] = lerNumeroCompacto(item[11]);
    chuvaImerg[idx] = lerNumeroCompacto(item[12]);
    chuvaImergP50[idx] = lerNumeroCompacto(item[13]);
    chuvaImergP90[idx] = lerNumeroCompacto(item[14]);
    vento[idx] = lerNumeroCompacto(item[15]);
    ventoP90[idx] = lerNumeroCompacto(item[16]);
    ventoDir[idx] = lerNumeroCompacto(item[17]);
    nuvens[idx] = lerNumeroCompacto(item[18]);
    nuvensBaixas[idx] = lerNumeroCompacto(item[19]);
    radGlobal[idx] = lerNumeroCompacto(item[20]);
    radDireta[idx] = lerNumeroCompacto(item[21]);
    pressao[idx] = lerNumeroCompacto(item[22]);
  }

  const inicioMs = Date.parse(opcoes.initIso) + UMA_HORA_MS;
  const serie: SerieCelulaPrevisaoR2 = {
    fonte_id: "weathernext_3",
    nome_fonte: opcoes.nomeFonte,
    coletado_em: opcoes.coletadoEm,
    rodada_modelo_utc: opcoes.initIso,
    inicio_utc: formatarInitUtcCanonico(inicioMs),
    passo_horas: 1,
    horizonte_horas: n,
    resolucao_nativa_horas: 1,
    latitude_celula: opcoes.celula.latitude,
    longitude_celula: opcoes.celula.longitude,
    altitude_modelo_m: null,
  };

  const atribuirSePresente = (
    chave: keyof SerieCelulaPrevisaoR2,
    vetor: (number | null)[],
  ): void => {
    const compactado = compactarVetorSeNaoVazio(vetor);
    if (compactado) {
      (serie as unknown as Record<string, unknown>)[chave] = compactado;
    }
  };

  atribuirSePresente("temp_c", tempC);
  atribuirSePresente("temp_p10_c", tempP10);
  atribuirSePresente("temp_p50_c", tempP50);
  atribuirSePresente("temp_p90_c", tempP90);
  atribuirSePresente("ponto_orvalho_c", pontoOrvalho);
  atribuirSePresente("chuva_mm", chuva);
  atribuirSePresente("chuva_p10_mm", chuvaP10);
  atribuirSePresente("chuva_p25_mm", chuvaP25);
  atribuirSePresente("chuva_p50_mm", chuvaP50);
  atribuirSePresente("chuva_p75_mm", chuvaP75);
  atribuirSePresente("chuva_p90_mm", chuvaP90);
  atribuirSePresente("chuva_imerg_mm", chuvaImerg);
  atribuirSePresente("chuva_imerg_p50_mm", chuvaImergP50);
  atribuirSePresente("chuva_imerg_p90_mm", chuvaImergP90);
  atribuirSePresente("vento_kmh", vento);
  atribuirSePresente("vento_p90_kmh", ventoP90);
  atribuirSePresente("vento_dir_graus", ventoDir);
  atribuirSePresente("cobertura_nuvens_pct", nuvens);
  atribuirSePresente("nuvens_baixas_pct", nuvensBaixas);
  atribuirSePresente("radiacao_solar_wm2", radGlobal);
  atribuirSePresente("radiacao_solar_direta_wm2", radDireta);
  atribuirSePresente("pressao_nivel_mar_hpa", pressao);

  return serie;
}

/**
 * Acumula os bytes faturados pelo BigQuery no mês UTC vigente (zerando na virada do mês)
 * e emite alerta `warning` deduplicado ao Sentry ao atingir `>= 80%` de `1 TiB` sem pausar a coleta.
 */
export async function acumularCotaMensalBigQuery(opcoes: {
  estadoAtual: EstadoCotaMensalBigQuery;
  bytesNovos: number;
  agora: Date;
  relatorSentry?: InterfaceRelatorSentry;
  dsnSentry?: string;
  ambienteSentry?: string;
}): Promise<ResultadoCotaMensalBigQuery> {
  const mesAtual = opcoes.agora.toISOString().slice(0, 7);
  const mesmoMes = opcoes.estadoAtual.mes === mesAtual;
  const bytesBase = mesmoMes ? Math.max(0, opcoes.estadoAtual.bytesMes ?? 0) : 0;
  let ultimoAlertaEm = mesmoMes ? opcoes.estadoAtual.ultimoAlertaEm : undefined;
  const bytesMes = bytesBase + Math.max(0, Math.trunc(opcoes.bytesNovos));
  let alertouNestaChamada = false;

  if (bytesMes >= LIMIAR_ALERTA_COTA_BIGQUERY_BYTES) {
    const idadeAlertaMs = ultimoAlertaEm
      ? opcoes.agora.getTime() - Date.parse(ultimoAlertaEm)
      : Infinity;
    if (idadeAlertaMs >= INTERVALO_BATIMENTO_PERSISTENCIA_SENTRY_MS) {
      const gib = arredondar(bytesMes / (1024 * 1024 * 1024), 1);
      await relatarErroSentry(
        new Error(
          `Cota mensal do BigQuery (WeatherNext 3) atingiu ${gib} GiB (>= 80% de 1 TiB gratuito em ${mesAtual}).`,
        ),
        {
          dsn: opcoes.dsnSentry,
          servico: NOME_SERVICO_SENTRY,
          ambiente: opcoes.ambienteSentry,
          nivel: "warning",
          fingerprint: ["bigquery-cota-mensal-80-pct"],
          tags: { fonte: "weathernext_3", mes_utc: mesAtual },
          extras: {
            bytes_cobrados_mes: bytesMes,
            gib_cobrados_mes: gib,
            limiar_alerta_bytes: LIMIAR_ALERTA_COTA_BIGQUERY_BYTES,
          },
        },
        opcoes.relatorSentry,
      );
      ultimoAlertaEm = opcoes.agora.toISOString();
      alertouNestaChamada = true;
    }
  }

  return { mes: mesAtual, bytesMes, ultimoAlertaEm, alertouNestaChamada };
}

function sanitizarErroWeatherNext(erro: unknown): string {
  return (erro instanceof Error ? erro.message : String(erro))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

/**
 * Executa a coleta incremental em 2 passos do WeatherNext 3 no Google BigQuery
 * cobrindo picos públicos e pontos privados de calibração deduplicados em grade `0.10°`.
 * Nunca propaga exceção ao orquestrador (falha estritamente isolada por fonte).
 */
export async function coletarPrevisaoWeatherNext(
  opcoes: OpcoesColetaWeatherNext,
): Promise<ResultadoColetaWeatherNext> {
  const def = obterDefinicaoFonte("weathernext_3")!;
  const projectId = (opcoes.projectId ?? PROJETO_GCP_WEATHERNEXT_PADRAO).trim();
  const dataset = (opcoes.dataset ?? DATASET_WEATHERNEXT_PADRAO).trim();
  const tabela = (opcoes.tabela ?? TABELA_WEATHERNEXT_PADRAO).trim();
  const tabelaCompleta = `\`${projectId}.${dataset}.${tabela}\``;
  const agoraMs = opcoes.agora.getTime();
  const coletadoEm = opcoes.agora.toISOString();

  const lacunasPuladas: string[] = [];
  let bytesCobrados = 0;
  let ultimoInitCandidato = opcoes.ultimoInitWeatherNextUtc;

  try {
    const credenciais = parsearCredenciaisServiceAccountGoogle(
      opcoes.credenciaisJson ?? "",
    );

    const picosElegiveis = filtrarPicosElegiveisWeatherNext(opcoes.picos);
    const calibracaoElegivel = filtrarPicosElegiveisWeatherNext(
      opcoes.pontosCalibracao ?? [],
    );
    const { celulasTodas } = deduplicarPontosPorGrade({
      picosPublicos: picosElegiveis,
      pontosCalibracao: calibracaoElegivel,
      passoGraus: GRADE_WEATHERNEXT_GRAUS,
    });
    if (celulasTodas.length === 0) {
      opcoes.saude?.registrarSucesso("weathernext_3", "0 células elegíveis");
      return {
        rodadasColetadas: [],
        ultimoInitCandidatoUtc: ultimoInitCandidato,
        lacunasPuladas,
        bytesCobrados: 0,
        houveErroFatal: false,
      };
    }

    const alvoColdStartMs = truncarParaHoraUtcMs(agoraMs - ATRASO_COLD_START_MS);
    const possuiCursorAnterior = Boolean(
      ultimoInitCandidato && Number.isFinite(Date.parse(ultimoInitCandidato)),
    );
    let proximoMs = possuiCursorAnterior
      ? Date.parse(ultimoInitCandidato!) + UMA_HORA_MS
      : alvoColdStartMs;

    // Nunca consulta datas <= ultima_data_arquivada_utc (imutabilidade do Data Lake)
    if (opcoes.ultimaDataArquivadaUtc) {
      const pisoAbertoMs = Date.parse(
        `${deslocarDataIso(opcoes.ultimaDataArquivadaUtc, 1)}T00:00:00Z`,
      );
      if (Number.isFinite(pisoAbertoMs) && proximoMs < pisoAbertoMs) {
        if (possuiCursorAnterior) {
          lacunasPuladas.push(
            `${formatarInitUtcCanonico(proximoMs)}..${
              formatarInitUtcCanonico(pisoAbertoMs - UMA_HORA_MS)
            }`,
          );
          ultimoInitCandidato = formatarInitUtcCanonico(
            pisoAbertoMs - UMA_HORA_MS,
          );
        }
        proximoMs = pisoAbertoMs;
      }
    }

    // Atraso > 24 h: salta a lacuna longa de uma vez em vez de avançar 1 h por tick
    if (
      possuiCursorAnterior &&
      alvoColdStartMs - proximoMs > LIMITE_SALTO_ATRASO_LONGO_MS
    ) {
      const ultimoPuladoMs = alvoColdStartMs - UMA_HORA_MS;
      lacunasPuladas.push(
        `${formatarInitUtcCanonico(proximoMs)}..${
          formatarInitUtcCanonico(ultimoPuladoMs)
        }`,
      );
      ultimoInitCandidato = formatarInitUtcCanonico(ultimoPuladoMs);
      proximoMs = alvoColdStartMs;
    }

    const proximoDate = new Date(proximoMs);
    const proximoIso = formatarInitUtcCanonico(proximoMs);
    const janelaMinimaMs = janelaMinimaMsParaRodada(proximoDate);

    // Antes da janela mínima esperada: 0 chamadas HTTP e 0 bytes no BigQuery
    if (agoraMs < proximoMs + janelaMinimaMs) {
      if (lacunasPuladas.length > 0) {
        const msg = `Lacuna WeatherNext pulada: ${lacunasPuladas.join(", ")}`;
        opcoes.saude?.registrarParcial("weathernext_3", msg);
        await reportarLacunaSentry(msg, lacunasPuladas, opcoes);
      } else {
        opcoes.saude?.registrarSucesso(
          "weathernext_3",
          `aguardando janela de ${proximoIso}`,
        );
      }
      return {
        rodadasColetadas: [],
        ultimoInitCandidatoUtc: ultimoInitCandidato,
        lacunasPuladas,
        bytesCobrados: 0,
        houveErroFatal: false,
      };
    }

    const celulasPorId = new Map(celulasTodas.map((c) => [c.celulaId, c]));
    const celulaAncora = celulasTodas[0];
    const accessToken = await obterAccessTokenGoogleBigQuery({
      credenciais,
      agora: opcoes.agora,
      timeoutMs: opcoes.timeoutMs,
      fetchFn: opcoes.fetchFn,
      cacheTokens: opcoes.cacheTokens,
    });

    // Passo 1: Ping leve de 1 ponto (~10 MB) com useQueryCache: false
    const sqlPasso1 = [
      "SELECT",
      "  FORMAT_TIMESTAMP('%Y-%m-%dT%H:%M:%SZ', t.init_time) AS init_time_utc,",
      "  ARRAY_LENGTH(t.forecast) AS horizonte_h",
      `FROM ${tabelaCompleta} AS t`,
      "WHERE t.init_time >= TIMESTAMP(@proximo_init_utc)",
      "  AND t.init_time < TIMESTAMP_ADD(TIMESTAMP(@proximo_init_utc), INTERVAL 24 HOUR)",
      "  AND ST_DWITHIN(t.geography, ST_GEOGPOINT(@lon_ancora, @lat_ancora), 1000)",
      "ORDER BY t.init_time",
    ].join("\n");

    const resPasso1 = await executarConsultaBigQueryRest({
      projectId,
      accessToken,
      query: sqlPasso1,
      queryParameters: [
        {
          name: "proximo_init_utc",
          parameterType: { type: "STRING" },
          parameterValue: { value: proximoIso },
        },
        {
          name: "lon_ancora",
          parameterType: { type: "FLOAT64" },
          parameterValue: { value: String(celulaAncora.longitude) },
        },
        {
          name: "lat_ancora",
          parameterType: { type: "FLOAT64" },
          parameterValue: { value: String(celulaAncora.latitude) },
        },
      ],
      useQueryCache: false,
      urlBase: opcoes.urlBaseBigQuery,
      timeoutMs: opcoes.timeoutMs,
      guardaOrcamento: opcoes.guardaOrcamento,
      fetchFn: opcoes.fetchFn,
    });
    bytesCobrados += resPasso1.totalBytesBilled;

    const disponiveis: Array<{
      initIso: string;
      initMs: number;
      horizonteH: number;
    }> = [];
    for (const row of resPasso1.rows) {
      const initBruto = typeof row.f[0]?.v === "string"
        ? row.f[0].v.trim()
        : "";
      const initMs = Date.parse(initBruto);
      const horizonteH = parsearInteiroNaoNegativoBigQuery(row.f[1]?.v);
      if (!Number.isFinite(initMs) || horizonteH === null) {
        throw new Error(
          "Linha inválida no Passo 1 WeatherNext 3 (init_time ou horizonte_h).",
        );
      }
      disponiveis.push({
        initIso: formatarInitUtcCanonico(initMs),
        initMs,
        horizonteH,
      });
    }
    disponiveis.sort((a, b) => a.initMs - b.initMs);

    // Detecta horizonte menor que o esperado persistente (> 1 h após janela) para alertar drift de schema
    const rodadaAlvoBruta = disponiveis.find((r) => r.initMs === proximoMs);
    if (rodadaAlvoBruta) {
      const esperado = horizonteEsperadoParaRodada(proximoDate);
      if (
        rodadaAlvoBruta.horizonteH < esperado &&
        agoraMs > proximoMs + janelaMinimaMs + LIMITE_ALERTA_HORIZONTE_CURTO_MS
      ) {
        await relatarErroSentry(
          new Error(
            `WeatherNext 3 retornou horizonte ${rodadaAlvoBruta.horizonteH}h (< ${esperado}h esperado) para ${proximoIso} após janela oficial.`,
          ),
          {
            dsn: opcoes.dsnSentry,
            servico: NOME_SERVICO_SENTRY,
            ambiente: opcoes.ambienteSentry,
            nivel: "warning",
            fingerprint: ["weathernext-horizonte-menor-que-esperado"],
            tags: { fonte: "weathernext_3" },
            extras: {
              init_time: proximoIso,
              horizonte_recebido: rodadaAlvoBruta.horizonteH,
              horizonte_esperado: esperado,
            },
          },
          opcoes.relatorSentry,
        );
      }
    }

    const completas = disponiveis.filter(
      (r) => r.horizonteH >= horizonteEsperadoParaRodada(new Date(r.initMs)),
    );

    if (completas.length === 0) {
      if (agoraMs - (proximoMs + janelaMinimaMs) > LIMITE_LACUNA_PERMANENTE_MS) {
        lacunasPuladas.push(proximoIso);
        ultimoInitCandidato = proximoIso;
      }
      if (lacunasPuladas.length > 0) {
        const msg = `Lacuna permanente WeatherNext (>12h): ${
          lacunasPuladas.join(", ")
        }`;
        opcoes.saude?.registrarParcial("weathernext_3", msg);
        await reportarLacunaSentry(msg, lacunasPuladas, opcoes);
      } else {
        opcoes.saude?.registrarSucesso(
          "weathernext_3",
          `aguardando publicação completa de ${proximoIso}`,
        );
      }
      return {
        rodadasColetadas: [],
        ultimoInitCandidatoUtc: ultimoInitCandidato,
        lacunasPuladas,
        bytesCobrados,
        houveErroFatal: false,
      };
    }

    // Se a primeira rodada completa disponível é posterior a proximoMs, decide entre esperar ou pular lacuna
    if (completas[0].initMs > proximoMs) {
      const primeiraPosterior = completas[0];
      const janelaPosterior = janelaMinimaMsParaRodada(
        new Date(primeiraPosterior.initMs),
      );
      const estourou12h =
        agoraMs - (proximoMs + janelaMinimaMs) > LIMITE_LACUNA_PERMANENTE_MS;
      const posteriorMadura =
        agoraMs - (primeiraPosterior.initMs + janelaPosterior) >
          LIMITE_RODADA_POSTERIOR_MS &&
        (!ehRodadaPrincipalWeatherNext(proximoDate) ||
          agoraMs - (proximoMs + janelaMinimaMs) >
            LIMITE_RODADA_POSTERIOR_PRINCIPAL_MS);

      if (!estourou12h && !posteriorMadura) {
        opcoes.saude?.registrarSucesso(
          "weathernext_3",
          `aguardando ${proximoIso} antes de ${primeiraPosterior.initIso}`,
        );
        return {
          rodadasColetadas: [],
          ultimoInitCandidatoUtc: ultimoInitCandidato,
          lacunasPuladas,
          bytesCobrados,
          houveErroFatal: false,
        };
      }

      for (let t = proximoMs; t < primeiraPosterior.initMs; t += UMA_HORA_MS) {
        lacunasPuladas.push(formatarInitUtcCanonico(t));
      }
      proximoMs = primeiraPosterior.initMs;
    }

    // Seleciona até MAX_RODADAS_WEATHERNEXT_POR_TICK rodada(s) completa(s) por tick (1 rodada
    // evita picos de ~50 MB JSON e CPU > 2 s na Edge Function ao cobrir ~200 células).
    const selecionadas = completas
      .slice(0, MAX_RODADAS_WEATHERNEXT_POR_TICK)
      .map((r) => ({ initIso: r.initIso, initMs: r.initMs }));

    const horizonteMaxLote = selecionadas.some((r) =>
        ehRodadaPrincipalWeatherNext(new Date(r.initMs))
      )
      ? HORIZONTE_PRINCIPAL_WEATHERNEXT_H
      : HORIZONTE_INTERMEDIARIO_WEATHERNEXT_H;
    const wktMultipoint = montarLiteralMultipoint(
      celulasTodas.map((c) => ({
        chave: c.celulaId,
        lat: c.latitude,
        lon: c.longitude,
      })),
    );

    // Passo 2: Consulta completa de 21 métricas via MULTIPOINT (sem JOIN) em JSON compacto por célula
    // (elimina ~1,7 milhão de wrappers `{"v":...}` em 197 células × 360 h, reduzindo ~53 MB/6 páginas -> ~6 MB/1 página)
    const uCol = "f.u_component_of_wind_10m_mean";
    const vCol = "f.v_component_of_wind_10m_mean";
    const exprGrausVento =
      `ROUND(IF(ATAN2(-${uCol}, -${vCol}) < 0, ATAN2(-${uCol}, -${vCol}) * 180 / ACOS(-1) + 360, ATAN2(-${uCol}, -${vCol}) * 180 / ACOS(-1)), 1)`;
    const sqlDirecaoVento =
      `IF(${uCol} IS NULL OR IS_NAN(${uCol}) OR IS_INF(${uCol}) OR ${vCol} IS NULL OR IS_NAN(${vCol}) OR IS_INF(${vCol}), 'null', CAST(CASE WHEN ${exprGrausVento} = 360 THEN 0 ELSE ${exprGrausVento} END AS STRING))`;

    const sqlPasso2 = [
      "SELECT",
      "  FORMAT_TIMESTAMP('%Y-%m-%dT%H:%M:%SZ', t.init_time) AS init_time_utc,",
      "  ST_X(t.geography) AS lon,",
      "  ST_Y(t.geography) AS lat,",
      "  CONCAT(",
      "    '[',",
      "    IFNULL((",
      "      SELECT STRING_AGG(",
      "        CONCAT(",
      "          '[',",
      "          IF(f.hours IS NULL, 'null', CAST(f.hours AS STRING)), ',',",
      `          ${sqlNumeroCompacto("f.temperature_2m_mean", "ROUND(f.temperature_2m_mean - 273.15, 2)")}, ',',`,
      `          ${sqlNumeroCompacto("f.temperature_2m_p10", "ROUND(f.temperature_2m_p10 - 273.15, 2)")}, ',',`,
      `          ${sqlNumeroCompacto("f.temperature_2m_p50", "ROUND(f.temperature_2m_p50 - 273.15, 2)")}, ',',`,
      `          ${sqlNumeroCompacto("f.temperature_2m_p90", "ROUND(f.temperature_2m_p90 - 273.15, 2)")}, ',',`,
      `          ${sqlNumeroCompacto("f.dewpoint_temperature_2m_mean", "ROUND(f.dewpoint_temperature_2m_mean - 273.15, 2)")}, ',',`,
      `          ${sqlNumeroCompacto("f.total_precipitation_1hr_mean", "ROUND(f.total_precipitation_1hr_mean * 1000, 4)")}, ',',`,
      `          ${sqlNumeroCompacto("f.total_precipitation_1hr_p10", "ROUND(f.total_precipitation_1hr_p10 * 1000, 4)")}, ',',`,
      `          ${sqlNumeroCompacto("f.total_precipitation_1hr_p25", "ROUND(f.total_precipitation_1hr_p25 * 1000, 4)")}, ',',`,
      `          ${sqlNumeroCompacto("f.total_precipitation_1hr_p50", "ROUND(f.total_precipitation_1hr_p50 * 1000, 4)")}, ',',`,
      `          ${sqlNumeroCompacto("f.total_precipitation_1hr_p75", "ROUND(f.total_precipitation_1hr_p75 * 1000, 4)")}, ',',`,
      `          ${sqlNumeroCompacto("f.total_precipitation_1hr_p90", "ROUND(f.total_precipitation_1hr_p90 * 1000, 4)")}, ',',`,
      `          ${sqlNumeroCompacto("f.imerg_tp_1hr_mean", "ROUND(f.imerg_tp_1hr_mean * 1000, 4)")}, ',',`,
      `          ${sqlNumeroCompacto("f.imerg_tp_1hr_p50", "ROUND(f.imerg_tp_1hr_p50 * 1000, 4)")}, ',',`,
      `          ${sqlNumeroCompacto("f.imerg_tp_1hr_p90", "ROUND(f.imerg_tp_1hr_p90 * 1000, 4)")}, ',',`,
      `          ${sqlNumeroCompacto("f.wind_speed_10m_mean", "ROUND(f.wind_speed_10m_mean * 3.6, 2)")}, ',',`,
      `          ${sqlNumeroCompacto("f.wind_speed_10m_p90", "ROUND(f.wind_speed_10m_p90 * 3.6, 2)")}, ',',`,
      `          ${sqlDirecaoVento}, ',',`,
      `          ${sqlNumeroCompacto("f.total_cloud_cover_mean", "ROUND(f.total_cloud_cover_mean * 100, 1)")}, ',',`,
      `          ${sqlNumeroCompacto("f.low_cloud_cover_mean", "ROUND(f.low_cloud_cover_mean * 100, 1)")}, ',',`,
      `          ${sqlNumeroCompacto("f.surface_solar_radiation_downwards_1hr_mean", "ROUND(f.surface_solar_radiation_downwards_1hr_mean / 3600, 1)")}, ',',`,
      `          ${sqlNumeroCompacto("f.total_sky_direct_solar_radiation_at_surface_1hr_mean", "ROUND(f.total_sky_direct_solar_radiation_at_surface_1hr_mean / 3600, 1)")}, ',',`,
      `          ${sqlNumeroCompacto("f.mean_sea_level_pressure_mean", "ROUND(f.mean_sea_level_pressure_mean / 100, 1)")},`,
      "          ']'",
      "        ),",
      "        ',' ORDER BY f.hours",
      "      )",
      "      FROM UNNEST(t.forecast) AS f",
      "      WHERE f.hours <= @horizonte_max_h",
      "    ), ''),",
      "    ']'",
      "  ) AS serie_json",
      `FROM ${tabelaCompleta} AS t`,
      "WHERE t.init_time IN UNNEST(@inits_utc)",
      `  AND ST_DWITHIN(t.geography, ST_GEOGFROMTEXT('${wktMultipoint}'), 1000)`,
    ].join("\n");

    const resPasso2 = await executarConsultaBigQueryRest({
      projectId,
      accessToken,
      query: sqlPasso2,
      queryParameters: [
        {
          name: "inits_utc",
          parameterType: { type: "ARRAY", arrayType: { type: "TIMESTAMP" } },
          parameterValue: {
            arrayValues: selecionadas.map((r) => ({ value: r.initIso })),
          },
        },
        {
          name: "horizonte_max_h",
          parameterType: { type: "INT64" },
          parameterValue: { value: String(horizonteMaxLote) },
        },
      ],
      useQueryCache: true,
      urlBase: opcoes.urlBaseBigQuery,
      timeoutMs: opcoes.timeoutMs,
      guardaOrcamento: opcoes.guardaOrcamento,
      fetchFn: opcoes.fetchFn,
    });
    bytesCobrados += resPasso2.totalBytesBilled;

    const previsoesPorInit = new Map<
      string,
      Record<string, SerieCelulaPrevisaoR2>
    >();
    const celulasRecebidasPorInit = new Map<string, Set<string>>();
    for (const r of selecionadas) {
      previsoesPorInit.set(r.initIso, {});
      celulasRecebidasPorInit.set(r.initIso, new Set());
    }

    for (const row of resPasso2.rows) {
      const initBruto = typeof row.f[0]?.v === "string"
        ? row.f[0].v.trim()
        : "";
      const initMs = Date.parse(initBruto);
      const lon = parsearNumeroBigQuery(row.f[1]?.v);
      const lat = parsearNumeroBigQuery(row.f[2]?.v);
      if (!Number.isFinite(initMs) || lat === null || lon === null) {
        throw new Error(
          "Linha malformada no Passo 2 WeatherNext 3 (init_time, lat ou lon).",
        );
      }

      const initIso = formatarInitUtcCanonico(initMs);
      const mapaCelulasRodada = previsoesPorInit.get(initIso);
      if (!mapaCelulasRodada) {
        throw new Error(
          `Passo 2 WeatherNext 3 retornou rodada não solicitada: ${initIso}`,
        );
      }

      const celulaId = gerarChaveCelula(GRADE_WEATHERNEXT_GRAUS, lat, lon);
      const celula = celulasPorId.get(celulaId);
      if (!celula) {
        throw new Error("Passo 2 WeatherNext 3 retornou célula não solicitada.");
      }

      const serie = construirSerieWeatherNextDeJsonCompacto({
        celula,
        initIso,
        coletadoEm,
        horizonteAlvo: horizonteEsperadoParaRodada(new Date(initMs)),
        nomeFonte: def.nomeFonte,
        serieJsonBruto: row.f[3]?.v,
      });

      celulasRecebidasPorInit.get(initIso)!.add(celulaId);
      mapaCelulasRodada[celulaId] = serie;
    }

    let totalParesFaltantes = 0;
    const rodadasIncompletas = new Set<string>();
    const rodadasColetadas: RodadaColetadaWeatherNextV2[] = [];
    for (const r of selecionadas) {
      const recebidas = celulasRecebidasPorInit.get(r.initIso)!;
      for (const celula of celulasTodas) {
        if (!recebidas.has(celula.celulaId)) {
          totalParesFaltantes++;
          rodadasIncompletas.add(r.initIso);
        }
      }
      const mapaCelulas = previsoesPorInit.get(r.initIso)!;
      if (Object.keys(mapaCelulas).length > 0) {
        rodadasColetadas.push({
          rodadaModeloUtc: r.initIso,
          coletadoEm,
          previsoesPorCelula: mapaCelulas,
        });
      }
    }

    if (rodadasColetadas.length === 0) {
      throw new Error(
        "Consulta completa WeatherNext 3 retornou 0 células elegíveis.",
      );
    }

    ultimoInitCandidato = selecionadas[selecionadas.length - 1].initIso;

    if (totalParesFaltantes > 0) {
      const msgFaltantes =
        `WeatherNext 3 retornou incompleto (${totalParesFaltantes} par(es) célula×rodada ausentes).`;
      await relatarErroSentry(
        new Error(msgFaltantes),
        {
          dsn: opcoes.dsnSentry,
          servico: NOME_SERVICO_SENTRY,
          ambiente: opcoes.ambienteSentry,
          nivel: "warning",
          fingerprint: ["weathernext-celula-faltante"],
          tags: { fonte: "weathernext_3" },
          extras: {
            total_pares_faltantes: totalParesFaltantes,
            rodadas_incompletas: [...rodadasIncompletas],
          },
        },
        opcoes.relatorSentry,
      );
    }

    if (lacunasPuladas.length > 0) {
      await reportarLacunaSentry(
        `Lacuna permanente WeatherNext pulada: ${lacunasPuladas.join(", ")}`,
        lacunasPuladas,
        opcoes,
      );
    }

    if (lacunasPuladas.length > 0 || totalParesFaltantes > 0) {
      opcoes.saude?.registrarParcial(
        "weathernext_3",
        `${rodadasColetadas.length} rodadas até ${ultimoInitCandidato} (lacunas=${lacunasPuladas.length}, faltantes=${totalParesFaltantes})`,
      );
    } else {
      opcoes.saude?.registrarSucesso(
        "weathernext_3",
        `${rodadasColetadas.length} rodadas arquivadas até ${ultimoInitCandidato}`,
      );
    }

    return {
      rodadasColetadas,
      ultimoInitCandidatoUtc: ultimoInitCandidato,
      lacunasPuladas,
      bytesCobrados,
      houveErroFatal: false,
    };
  } catch (erro) {
    if (
      erro instanceof ErroConsultaBigQueryRest &&
      !erro.cacheHit &&
      erro.totalBytesBilled !== null &&
      erro.totalBytesBilled > 0
    ) {
      bytesCobrados += erro.totalBytesBilled;
    }
    const detalheGenerico = sanitizarErroWeatherNext(erro);
    opcoes.saude?.registrarFalha("weathernext_3", detalheGenerico);
    return {
      rodadasColetadas: [],
      ultimoInitCandidatoUtc: opcoes.ultimoInitWeatherNextUtc,
      lacunasPuladas,
      bytesCobrados,
      houveErroFatal: true,
      erroResumo: detalheGenerico,
    };
  }
}

async function reportarLacunaSentry(
  mensagem: string,
  lacunasPuladas: ReadonlyArray<string>,
  opcoes: OpcoesColetaWeatherNext,
): Promise<void> {
  await relatarErroSentry(
    new Error(mensagem),
    {
      dsn: opcoes.dsnSentry,
      servico: NOME_SERVICO_SENTRY,
      ambiente: opcoes.ambienteSentry,
      nivel: "warning",
      fingerprint: ["weathernext-lacuna-permanente"],
      tags: { fonte: "weathernext_3" },
      extras: { lacunas_puladas: lacunasPuladas },
    },
    opcoes.relatorSentry,
  );
}
