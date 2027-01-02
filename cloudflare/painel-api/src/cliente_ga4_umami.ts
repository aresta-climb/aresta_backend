// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Cliente live para a GA4 Data API (`/v1beta/properties/{id}:batchRunReports`) e Umami Web API v2.
 *
 * Implementa:
 * - Fatiamento de lotes `<= 5` relatórios no `batchRunReports`;
 * - Isolamento da consulta de latência (`customEvent:duracao_ms` × `customEvent:tier_dispositivo`)
 *   tratando `400 INVALID_ARGUMENT` como `latencia_pendente_cadastro_ga4: true`;
 * - Normalização histórica `2x → 1x` para versões `0.6.*` e `0.7.0–0.7.3` nos 5 eventos da PR #70;
 * - Escopo de sessão corrigido por croqui (`userEngagementDuration / activeUsers` e `eventos / sessions`);
 * - Contingência OAuth explícita reportada ao Sentry;
 * - Cache volátil de borda (`max-age=300`) exclusivamente quando não houver falhas parciais.
 */

import type {
  ItemPicoMaisAcessadoPainel,
  ItemRankingPainel,
  MetricaLatenciaTierPainel,
  PontoSerieTemporalNumero,
  RespostaAnalyticsCroqui,
  RespostaAnalyticsPanorama,
  ResumoUmamiWebPainel,
  ScorecardMetricaPainel,
  SerieVersaoDiaPainel,
} from "../../../aresta_api/openapi/generated/ts/painel.ts";
import {
  type InterfaceRelatorSentry,
  relatarErroSentry,
} from "../../../supabase/functions/compartilhado/relator_sentry.ts";
import {
  type CredencialOAuthGoogle,
  ESCOPO_GA4_READONLY,
  ProvedorTokenGoogle,
} from "./autenticacao_google.ts";
import type { CacheVolatilPainel } from "./cliente_sentry_api.ts";
import { formatarDataUtc, removerBarrasFinais } from "./seguranca.ts";

export interface ParametrosConsultaAnalyticsInterno {
  inicio: string;
  fim: string;
  normalizarHistorico: boolean;
  papel: "admin" | "dev" | "autor_croqui";
}

export interface InterfaceClienteAnalyticsPainel {
  consultarPanorama(
    params: ParametrosConsultaAnalyticsInterno,
  ): Promise<RespostaAnalyticsPanorama>;
  consultarCroqui(
    croquiId: string,
    params: ParametrosConsultaAnalyticsInterno,
  ): Promise<RespostaAnalyticsCroqui>;
}

export const TIMEOUT_ANALYTICS_MS = 10_000;
export const TTL_CACHE_ANALYTICS_SEGUNDOS = 300;
const MAX_RELATORIOS_POR_LOTE_GA4 = 5;
const URL_UMAMI_PADRAO = "https://analytics.arestaclimb.com";
const REGEX_VERSAO_DUPLICADA_GA4 = /^0\.(6\..*|7\.[0-3]([^0-9].*)?)$/;

export const EVENTOS_GA4_DUPLICADOS_HISTORICO: ReadonlySet<string> = new Set([
  "acao_croqui",
  "abrir_setor",
  "abrir_grupo",
  "acao_escalada",
  "abrir_mapa",
]);

export interface OpcoesClienteGa4UmamiHttp {
  propertyIdGa4: string;
  serviceAccountJson?: string;
  oauthFallback?: CredencialOAuthGoogle;
  umamiBaseUrl?: string;
  umamiWebsiteId?: string;
  umamiWebsiteIdArestaCc?: string;
  umamiApiToken?: string;
  obterMapaNomesCroquis?: () => Promise<Map<string, string>>;
  cache?: CacheVolatilPainel;
  provedorToken?: ProvedorTokenGoogle;
  relatorSentry?: InterfaceRelatorSentry;
  sentryDsn?: string;
  sentryAmbiente?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

interface LinhaGa4 {
  dimensionValues?: Array<{ value?: string }>;
  metricValues?: Array<{ value?: string }>;
}

interface RelatorioGa4 {
  rows?: LinhaGa4[];
}

/** Verifica se a versão do app sofreu duplicação `2x` de telemetria (`0.6.*` ou `0.7.0–0.7.3`). */
export function ehVersaoDuplicadaGa4(versao: string): boolean {
  return REGEX_VERSAO_DUPLICADA_GA4.test(versao.trim());
}

/** Calcula o fator multiplicador (`0.5` ou `1`) de normalização histórica de um evento GA4. */
export function calcularFatorNormalizacaoGa4(
  evento: string,
  versao: string,
  normalizar: boolean,
): number {
  return normalizar &&
      EVENTOS_GA4_DUPLICADOS_HISTORICO.has(evento) &&
      ehVersaoDuplicadaGa4(versao)
    ? 0.5
    : 1;
}

/** Calcula o intervalo anterior de mesma duração imediatamente anterior a `[inicio, fim]`. */
export function calcularPeriodoAnterior(
  inicio: string,
  fim: string,
): { inicioAnterior: string; fimAnterior: string } {
  const msInicio = Date.parse(`${inicio}T00:00:00Z`);
  const msFim = Date.parse(`${fim}T00:00:00Z`);
  const duracaoDias = Math.floor((msFim - msInicio) / 86_400_000) + 1;
  const fimAnteriorDate = new Date(msInicio - 86_400_000);
  const inicioAnteriorDate = new Date(
    fimAnteriorDate.getTime() - (duracaoDias - 1) * 86_400_000,
  );
  return {
    inicioAnterior: formatarDataUtc(inicioAnteriorDate),
    fimAnterior: formatarDataUtc(fimAnteriorDate),
  };
}

/** Monta um `ScorecardMetricaPainel` com variação percentual arredondada em 1 casa decimal. */
export function calcularScorecard(
  valorAtual: number | null,
  valorAnterior: number | null,
): ScorecardMetricaPainel {
  const variacaoPct =
    valorAtual !== null && valorAnterior !== null && valorAnterior !== 0
      ? Math.round(((valorAtual - valorAnterior) / valorAnterior) * 1000) / 10
      : null;
  return {
    valor_atual: valorAtual,
    valor_anterior: valorAnterior,
    variacao_pct: variacaoPct,
  };
}

/** Extrai métrica numérica do Umami v2 suportando `{ value: N }` (v2.x) e número plano (v2.15+). */
export function extrairNumeroUmami(valor: unknown): number {
  if (typeof valor === "number" && Number.isFinite(valor)) {
    return valor;
  }
  if (valor && typeof valor === "object" && "value" in valor) {
    const interno = (valor as { value?: unknown }).value;
    if (typeof interno === "number" && Number.isFinite(interno)) {
      return interno;
    }
  }
  return 0;
}

function formatarDataGa4(yyyymmdd: string): string {
  return yyyymmdd.length === 8
    ? `${yyyymmdd.slice(0, 4)}-${yyyymmdd.slice(4, 6)}-${yyyymmdd.slice(6, 8)}`
    : yyyymmdd;
}

function ehDimensaoValida(valor: string): boolean {
  return valor.length > 0 && valor !== "(not set)";
}

function numeroLinha(linha: LinhaGa4, idx: number): number {
  const bruto = Number(linha.metricValues?.[idx]?.value ?? 0);
  return Number.isFinite(bruto) ? bruto : 0;
}

function dimensaoLinha(linha: LinhaGa4, idx: number): string {
  return linha.dimensionValues?.[idx]?.value ?? "";
}

function construirRanking(mapa: Map<string, number>): ItemRankingPainel[] {
  const entradas = [...mapa.entries()]
    .map(([chave, bruto]) => [chave, Math.round(bruto)] as const)
    .filter(([, valor]) => valor > 0)
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])));
  const total = entradas.reduce((soma, [, v]) => soma + v, 0);
  return entradas.map(([chave, valor]) => ({
    chave,
    rotulo: chave,
    valor,
    percentual: Math.round((valor / total) * 1000) / 10,
  }));
}

function acumularRankingSimples(relatorio: RelatorioGa4 | undefined): ItemRankingPainel[] {
  const mapa = new Map<string, number>();
  for (const linha of relatorio?.rows ?? []) {
    const chave = dimensaoLinha(linha, 0);
    if (!ehDimensaoValida(chave)) continue;
    mapa.set(chave, (mapa.get(chave) ?? 0) + numeroLinha(linha, 0));
  }
  return construirRanking(mapa);
}

function acumularRankingNormalizado(
  relatorio: RelatorioGa4 | undefined,
  eventoFixo: string | null,
  norm: boolean,
  filtroChave?: (chave: string) => boolean,
): ItemRankingPainel[] {
  const mapa = new Map<string, number>();
  for (const linha of relatorio?.rows ?? []) {
    const chave = dimensaoLinha(linha, 0);
    if (!ehDimensaoValida(chave) || (filtroChave && !filtroChave(chave))) continue;
    const evento = eventoFixo ?? dimensaoLinha(linha, 1);
    const versao = eventoFixo ? dimensaoLinha(linha, 1) : dimensaoLinha(linha, 2);
    const valor = numeroLinha(linha, 0) *
      calcularFatorNormalizacaoGa4(evento, versao, norm);
    mapa.set(chave, (mapa.get(chave) ?? 0) + valor);
  }
  return construirRanking(mapa);
}

function acumularEventosProduto(
  relatorio: RelatorioGa4 | undefined,
  norm: boolean,
): {
  croquisAtual: number;
  croquisAnt: number;
  setoresAtual: number;
  setoresAnt: number;
  escaladasAtual: number;
  escaladasAnt: number;
  totalAtual: number;
  totalAnt: number;
} {
  const acc = {
    croquisAtual: 0,
    croquisAnt: 0,
    setoresAtual: 0,
    setoresAnt: 0,
    escaladasAtual: 0,
    escaladasAnt: 0,
    totalAtual: 0,
    totalAnt: 0,
  };
  for (const linha of relatorio?.rows ?? []) {
    const evento = dimensaoLinha(linha, 0);
    const acao = dimensaoLinha(linha, 1);
    const versao = dimensaoLinha(linha, 2);
    const ehAnt = dimensaoLinha(linha, 3) === "date_range_1";
    const valor = numeroLinha(linha, 0) *
      calcularFatorNormalizacaoGa4(evento, versao, norm);

    if (ehAnt) acc.totalAnt += valor;
    else acc.totalAtual += valor;

    if (evento === "acao_croqui" && acao === "abrir_croqui") {
      if (ehAnt) acc.croquisAnt += valor;
      else acc.croquisAtual += valor;
    } else if (evento === "abrir_setor" || evento === "abrir_grupo") {
      if (ehAnt) acc.setoresAnt += valor;
      else acc.setoresAtual += valor;
    } else if (evento === "acao_escalada") {
      if (ehAnt) acc.escaladasAnt += valor;
      else acc.escaladasAtual += valor;
    }
  }
  return acc;
}

function construirSerieTemporal(relatorio: RelatorioGa4): PontoSerieTemporalNumero[] {
  return (relatorio.rows ?? [])
    .map((linha) => ({
      data: formatarDataGa4(dimensaoLinha(linha, 0)),
      valor: Math.round(numeroLinha(linha, 0)),
    }))
    .sort((a, b) => a.data.localeCompare(b.data));
}

function filtroExato(campo: string, valor: string): Record<string, unknown> {
  return {
    filter: {
      fieldName: campo,
      stringFilter: { matchType: "EXACT", value: valor },
    },
  };
}

function filtroLista(campo: string, valores: string[]): Record<string, unknown> {
  return {
    filter: {
      fieldName: campo,
      inListFilter: { values: valores },
    },
  };
}

function filtroPrefixo(campo: string, prefixo: string): Record<string, unknown> {
  return {
    filter: {
      fieldName: campo,
      stringFilter: { matchType: "BEGINS_WITH", value: prefixo },
    },
  };
}

function filtroE(expressoes: Record<string, unknown>[]): Record<string, unknown> {
  return { andGroup: { expressions: expressoes } };
}

function scorecardNulo(): ScorecardMetricaPainel {
  return { valor_atual: null, valor_anterior: null, variacao_pct: null };
}

function erroStatusGa4(status: number, texto: string): Error & {
  statusHttp: number;
  corpoTexto: string;
} {
  const err = new Error(`GA4 Data API retornou HTTP ${status}: ${texto}`) as Error & {
    statusHttp: number;
    corpoTexto: string;
  };
  err.statusHttp = status;
  err.corpoTexto = texto;
  return err;
}

/**
 * Cliente HTTP de produção para GA4 Data API (`/v1beta/`) e Umami Web API v2.
 */
export class ClienteGa4UmamiHttp implements InterfaceClienteAnalyticsPainel {
  private readonly propertyIdGa4: string;
  private readonly serviceAccountJson?: string;
  private readonly oauthFallback?: CredencialOAuthGoogle;
  private readonly umamiBaseUrl: string;
  private readonly umamiWebsiteId?: string;
  private readonly umamiWebsiteIdArestaCc?: string;
  private readonly umamiApiToken?: string;
  private readonly obterMapaNomesCroquis?: () => Promise<Map<string, string>>;
  private readonly cache?: CacheVolatilPainel;
  private readonly provedorToken: ProvedorTokenGoogle;
  private readonly relatorSentry?: InterfaceRelatorSentry;
  private readonly sentryDsn?: string;
  private readonly sentryAmbiente?: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(opcoes: OpcoesClienteGa4UmamiHttp) {
    this.propertyIdGa4 = opcoes.propertyIdGa4.trim();
    this.serviceAccountJson = opcoes.serviceAccountJson?.trim() || undefined;
    this.oauthFallback = opcoes.oauthFallback;
    this.umamiBaseUrl = removerBarrasFinais(
      opcoes.umamiBaseUrl?.trim() || URL_UMAMI_PADRAO,
    );
    this.umamiWebsiteId = opcoes.umamiWebsiteId?.trim() || undefined;
    this.umamiWebsiteIdArestaCc = opcoes.umamiWebsiteIdArestaCc?.trim() || undefined;
    this.umamiApiToken = opcoes.umamiApiToken?.trim() || undefined;
    this.obterMapaNomesCroquis = opcoes.obterMapaNomesCroquis;
    this.cache = opcoes.cache;
    this.fetchFn = opcoes.fetchFn ?? fetch;
    this.timeoutMs = opcoes.timeoutMs ?? TIMEOUT_ANALYTICS_MS;
    this.provedorToken = opcoes.provedorToken ??
      new ProvedorTokenGoogle({ fetchFn: this.fetchFn, timeoutMs: this.timeoutMs });
    this.relatorSentry = opcoes.relatorSentry;
    this.sentryDsn = opcoes.sentryDsn;
    this.sentryAmbiente = opcoes.sentryAmbiente;
  }

  public async consultarPanorama(
    params: ParametrosConsultaAnalyticsInterno,
  ): Promise<RespostaAnalyticsPanorama> {
    const chaveCache =
      `https://cache.painel.internal/analytics/panorama?papel=${params.papel}&inicio=${params.inicio}&fim=${params.fim}&norm=${params.normalizarHistorico}`;
    const emCache = await this.lerCache<RespostaAnalyticsPanorama>(chaveCache);
    if (emCache) return emCache;

    const { inicioAnterior, fimAnterior } = calcularPeriodoAnterior(
      params.inicio,
      params.fim,
    );
    const intervalos = [
      { startDate: params.inicio, endDate: params.fim },
      { startDate: inicioAnterior, endDate: fimAnterior },
    ];
    const intervaloAtual = [{ startDate: params.inicio, endDate: params.fim }];

    const [resultadosUmami, mapaNomes] = await Promise.all([
      this.consultarUmamiSequencial(params.inicio, params.fim),
      this.obterMapaNomesCroquis
        ? this.obterMapaNomesCroquis()
        : Promise.resolve(new Map<string, string>()),
    ]);
    const { umamiWeb: resultadoUmami, umamiArestaCc: resultadoUmamiArestaCc } =
      resultadosUmami;

    try {
      const token = await this.obterTokenGa4();
      const requisicoesPrincipais: Record<string, unknown>[] = [
        {
          dateRanges: intervalos,
          metrics: [
            { name: "activeUsers" },
            { name: "averageSessionDuration" },
            { name: "eventsPerSession" },
          ],
        },
        {
          dateRanges: intervalos,
          dimensions: [
            { name: "eventName" },
            { name: "customEvent:acao" },
            { name: "appVersion" },
          ],
          metrics: [{ name: "eventCount" }],
          dimensionFilter: filtroLista("eventName", [
            "acao_croqui",
            "abrir_setor",
            "abrir_grupo",
            "acao_escalada",
          ]),
        },
        {
          dateRanges: intervaloAtual,
          dimensions: [{ name: "date" }],
          metrics: [{ name: "sessions" }],
        },
        {
          dateRanges: intervaloAtual,
          dimensions: [{ name: "customEvent:id_croqui" }, { name: "appVersion" }],
          metrics: [{ name: "sessions" }, { name: "eventCount" }],
          dimensionFilter: filtroE([
            filtroExato("eventName", "acao_croqui"),
            filtroExato("customEvent:acao", "abrir_croqui"),
          ]),
        },
        {
          dateRanges: intervaloAtual,
          dimensions: [{ name: "date" }],
          metrics: [{ name: "eventCount" }],
          dimensionFilter: filtroExato("eventName", "first_open"),
        },
        {
          dateRanges: intervaloAtual,
          dimensions: [{ name: "operatingSystem" }],
          metrics: [{ name: "activeUsers" }],
        },
        {
          dateRanges: intervaloAtual,
          dimensions: [{ name: "date" }, { name: "appVersion" }],
          metrics: [{ name: "activeUsers" }],
        },
        {
          dateRanges: intervaloAtual,
          dimensions: [{ name: "customEvent:acao" }],
          metrics: [{ name: "eventCount" }],
          dimensionFilter: filtroExato("eventName", "navegar_aba"),
        },
        {
          dateRanges: intervaloAtual,
          dimensions: [{ name: "customEvent:detalhe" }, { name: "appVersion" }],
          metrics: [{ name: "eventCount" }],
          dimensionFilter: filtroE([
            filtroExato("eventName", "acao_croqui"),
            filtroExato("customEvent:acao", "abrir_croqui"),
          ]),
        },
        {
          dateRanges: intervaloAtual,
          dimensions: [{ name: "customEvent:origem" }, { name: "appVersion" }],
          metrics: [{ name: "eventCount" }],
          dimensionFilter: filtroE([
            filtroExato("eventName", "acao_croqui"),
            filtroExato("customEvent:acao", "abrir_croqui"),
            filtroPrefixo("customEvent:origem", "home_"),
          ]),
        },
      ];

      const requisicaoLatencia: Record<string, unknown> = {
        dateRanges: intervaloAtual,
        dimensions: [{ name: "customEvent:tier_dispositivo" }],
        metrics: [{ name: "customEvent:duracao_ms" }, { name: "eventCount" }],
        dimensionFilter: filtroE([
          filtroExato("eventName", "acao_croqui"),
          filtroExato("customEvent:acao", "abrir_croqui"),
        ]),
      };

      const [relatorios, resultadoLatencia] = await Promise.all([
        this.executarLotesGa4(token, requisicoesPrincipais),
        this.consultarLatenciaIsoladaGa4(token, requisicaoLatencia),
      ]);

      const resposta = this.montarRespostaPanorama(
        params,
        relatorios,
        resultadoLatencia,
        resultadoUmami,
        resultadoUmamiArestaCc,
        mapaNomes,
      );

      if (
        resposta.umami_erro === null &&
        resposta.umami_aresta_cc_erro === null &&
        resposta.fonte_ga4_indisponivel === null
      ) {
        await this.gravarCache(chaveCache, resposta);
      }
      return resposta;
    } catch (erro: unknown) {
      await this.reportarSentry(erro, "ga4_panorama");
      return {
        inicio: params.inicio,
        fim: params.fim,
        historico_normalizado: params.normalizarHistorico,
        latencia_pendente_cadastro_ga4: false,
        fonte_ga4_indisponivel:
          "Falha ao consultar dados do Google Analytics 4. Detalhes registrados no Sentry.",
        umami_web: resultadoUmami.dados,
        umami_erro: resultadoUmami.erro,
        umami_aresta_cc: resultadoUmamiArestaCc.dados,
        umami_aresta_cc_erro: resultadoUmamiArestaCc.erro,
        escaladores_ativos: scorecardNulo(),
        tempo_sessao_segundos: scorecardNulo(),
        eventos_por_sessao: scorecardNulo(),
        croquis_abertos: scorecardNulo(),
        setores_visualizados: scorecardNulo(),
        escaladas_consultadas: scorecardNulo(),
        sessoes_por_dia: [],
        picos_mais_acessados: [],
        novos_escaladores_por_dia: [],
        distribuicao_plataforma: [],
        distribuicao_versao_por_dia: [],
        uso_por_aba: [],
        aberturas_online_vs_offline: [],
        origens_home: [],
        latencia_por_tier: [],
      };
    }
  }

  public async consultarCroqui(
    croquiId: string,
    params: ParametrosConsultaAnalyticsInterno,
  ): Promise<RespostaAnalyticsCroqui> {
    const chaveCache =
      `https://cache.painel.internal/analytics/croquis/${encodeURIComponent(croquiId)}?papel=${params.papel}&inicio=${params.inicio}&fim=${params.fim}&norm=${params.normalizarHistorico}`;
    const emCache = await this.lerCache<RespostaAnalyticsCroqui>(chaveCache);
    if (emCache) return emCache;

    const { inicioAnterior, fimAnterior } = calcularPeriodoAnterior(
      params.inicio,
      params.fim,
    );
    const intervalos = [
      { startDate: params.inicio, endDate: params.fim },
      { startDate: inicioAnterior, endDate: fimAnterior },
    ];
    const intervaloAtual = [{ startDate: params.inicio, endDate: params.fim }];
    const filtroCroqui = filtroExato("customEvent:id_croqui", croquiId);
    const mapaNomes = this.obterMapaNomesCroquis
      ? await this.obterMapaNomesCroquis()
      : new Map<string, string>();
    const nomeCroqui = mapaNomes.get(croquiId) ?? null;

    try {
      const token = await this.obterTokenGa4();
      const requisicoes: Record<string, unknown>[] = [
        {
          dateRanges: intervalos,
          metrics: [
            { name: "activeUsers" },
            { name: "userEngagementDuration" },
            { name: "sessions" },
          ],
          dimensionFilter: filtroCroqui,
        },
        {
          dateRanges: intervalos,
          dimensions: [
            { name: "eventName" },
            { name: "customEvent:acao" },
            { name: "appVersion" },
          ],
          metrics: [{ name: "eventCount" }],
          dimensionFilter: filtroCroqui,
        },
        {
          dateRanges: intervaloAtual,
          dimensions: [
            { name: "customEvent:nome_setor" },
            { name: "eventName" },
            { name: "appVersion" },
          ],
          metrics: [{ name: "eventCount" }],
          dimensionFilter: filtroE([
            filtroCroqui,
            filtroLista("eventName", ["abrir_setor", "abrir_grupo"]),
          ]),
        },
        {
          dateRanges: intervaloAtual,
          dimensions: [
            { name: "customEvent:nome_escalada" },
            { name: "appVersion" },
          ],
          metrics: [{ name: "eventCount" }],
          dimensionFilter: filtroE([
            filtroCroqui,
            filtroExato("eventName", "acao_escalada"),
          ]),
        },
        {
          dateRanges: intervaloAtual,
          dimensions: [{ name: "date" }],
          metrics: [{ name: "sessions" }],
          dimensionFilter: filtroCroqui,
        },
        {
          dateRanges: intervaloAtual,
          dimensions: [{ name: "date" }],
          metrics: [{ name: "eventCount" }],
          dimensionFilter: filtroE([
            filtroCroqui,
            filtroExato("eventName", "acao_explorar"),
            filtroExato("customEvent:acao", "baixar"),
          ]),
        },
        {
          dateRanges: intervaloAtual,
          dimensions: [{ name: "customEvent:detalhe" }, { name: "appVersion" }],
          metrics: [{ name: "eventCount" }],
          dimensionFilter: filtroE([
            filtroCroqui,
            filtroExato("eventName", "acao_croqui"),
            filtroExato("customEvent:acao", "abrir_croqui"),
          ]),
        },
        {
          dateRanges: intervaloAtual,
          dimensions: [{ name: "customEvent:origem" }, { name: "appVersion" }],
          metrics: [{ name: "eventCount" }],
          dimensionFilter: filtroE([
            filtroCroqui,
            filtroExato("eventName", "acao_croqui"),
            filtroExato("customEvent:acao", "abrir_croqui"),
          ]),
        },
      ];

      const relatorios = await this.executarLotesGa4(token, requisicoes);
      const resposta = this.montarRespostaCroqui(
        croquiId,
        nomeCroqui,
        params,
        relatorios,
      );
      await this.gravarCache(chaveCache, resposta);
      return resposta;
    } catch (erro: unknown) {
      await this.reportarSentry(erro, "ga4_croqui");
      return {
        croqui_id: croquiId,
        nome_croqui: nomeCroqui,
        inicio: params.inicio,
        fim: params.fim,
        historico_normalizado: params.normalizarHistorico,
        fonte_ga4_indisponivel:
          "Falha ao consultar dados do Google Analytics 4. Detalhes registrados no Sentry.",
        escaladores_no_pico: scorecardNulo(),
        tempo_engajamento_medio_segundos: scorecardNulo(),
        acoes_por_visita: scorecardNulo(),
        acessos_ao_croqui: scorecardNulo(),
        setores_explorados: scorecardNulo(),
        escaladas_consultadas: scorecardNulo(),
        top_setores: [],
        top_escaladas: [],
        sessoes_por_dia: [],
        downloads_offline_por_dia: [],
        online_vs_offline: [],
        origens_descoberta: [],
      };
    }
  }

  private async obterTokenGa4(): Promise<string> {
    if (this.serviceAccountJson) {
      try {
        return await this.provedorToken.obterTokenServiceAccount(
          this.serviceAccountJson,
          ESCOPO_GA4_READONLY,
        );
      } catch (erroSa) {
        if (!this.oauthFallback) {
          throw erroSa;
        }
        await this.reportarSentry(erroSa, "ga4_contingencia_oauth");
        return await this.provedorToken.obterTokenOAuthRefresh(this.oauthFallback);
      }
    }
    if (this.oauthFallback) {
      return await this.provedorToken.obterTokenOAuthRefresh(this.oauthFallback);
    }
    throw new Error(
      "Credenciais GA4 ausentes (configure GA4_SERVICE_ACCOUNT_JSON ou contingência OAuth).",
    );
  }

  private async chamarBatchRunReports(
    token: string,
    lote: Record<string, unknown>[],
  ): Promise<RelatorioGa4[]> {
    const url =
      `https://analyticsdata.googleapis.com/v1beta/properties/${encodeURIComponent(this.propertyIdGa4)}:batchRunReports`;
    const resp = await this.fetchFn(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ requests: lote }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!resp.ok) {
      const texto = await resp.text();
      throw erroStatusGa4(resp.status, texto);
    }

    const corpo = (await resp.json()) as { reports?: RelatorioGa4[] };
    return corpo.reports ?? [];
  }

  private async executarLotesGa4(
    token: string,
    requisicoes: Record<string, unknown>[],
  ): Promise<RelatorioGa4[]> {
    const lotes: Record<string, unknown>[][] = [];
    for (let i = 0; i < requisicoes.length; i += MAX_RELATORIOS_POR_LOTE_GA4) {
      lotes.push(requisicoes.slice(i, i + MAX_RELATORIOS_POR_LOTE_GA4));
    }
    const resultados = await Promise.all(
      lotes.map((lote) => this.chamarBatchRunReports(token, lote)),
    );
    return resultados.flat();
  }

  private async consultarLatenciaIsoladaGa4(
    token: string,
    requisicao: Record<string, unknown>,
  ): Promise<{ pendenteCadastro: boolean; itens: MetricaLatenciaTierPainel[] }> {
    try {
      const [relatorio] = await this.chamarBatchRunReports(token, [requisicao]);
      const itens: MetricaLatenciaTierPainel[] = [];
      for (const linha of relatorio?.rows ?? []) {
        const tier = dimensaoLinha(linha, 0);
        const amostras = Math.round(numeroLinha(linha, 1));
        if (!ehDimensaoValida(tier) || amostras <= 0) continue;
        itens.push({
          tier_dispositivo: tier,
          media_ms: Math.round((numeroLinha(linha, 0) / amostras) * 10) / 10,
          amostras,
        });
      }
      return {
        pendenteCadastro: false,
        itens: itens.sort((a, b) =>
          a.tier_dispositivo.localeCompare(b.tier_dispositivo)
        ),
      };
    } catch (erro: unknown) {
      const e = erro as { statusHttp?: number; corpoTexto?: string };
      if (e.statusHttp === 400 && (e.corpoTexto ?? "").includes("INVALID_ARGUMENT")) {
        return { pendenteCadastro: true, itens: [] };
      }
      throw erro;
    }
  }

  private montarRespostaPanorama(
    params: ParametrosConsultaAnalyticsInterno,
    relatorios: RelatorioGa4[],
    latencia: { pendenteCadastro: boolean; itens: MetricaLatenciaTierPainel[] },
    umami: { dados: ResumoUmamiWebPainel | null; erro: string | null },
    umamiArestaCc: { dados: ResumoUmamiWebPainel | null; erro: string | null },
    mapaNomes: Map<string, string>,
  ): RespostaAnalyticsPanorama {
    const norm = params.normalizarHistorico;

    let ativosAtual = 0;
    let ativosAnt = 0;
    let tempoAtual = 0;
    let tempoAnt = 0;
    let eventosSessaoAtual = 0;
    let eventosSessaoAnt = 0;
    for (const linha of relatorios[0]?.rows ?? []) {
      if (dimensaoLinha(linha, 0) === "date_range_1") {
        ativosAnt = Math.round(numeroLinha(linha, 0));
        tempoAnt = Math.round(numeroLinha(linha, 1) * 10) / 10;
        eventosSessaoAnt = Math.round(numeroLinha(linha, 2) * 10) / 10;
      } else {
        ativosAtual = Math.round(numeroLinha(linha, 0));
        tempoAtual = Math.round(numeroLinha(linha, 1) * 10) / 10;
        eventosSessaoAtual = Math.round(numeroLinha(linha, 2) * 10) / 10;
      }
    }

    const ev = acumularEventosProduto(relatorios[1], norm);

    const mapaPicos = new Map<string, { sessoes: number; aberturas: number }>();
    for (const linha of relatorios[3]?.rows ?? []) {
      const id = dimensaoLinha(linha, 0);
      if (!ehDimensaoValida(id)) continue;
      const atual = mapaPicos.get(id) ?? { sessoes: 0, aberturas: 0 };
      atual.sessoes += numeroLinha(linha, 0);
      atual.aberturas += numeroLinha(linha, 1) *
        calcularFatorNormalizacaoGa4("acao_croqui", dimensaoLinha(linha, 1), norm);
      mapaPicos.set(id, atual);
    }
    const totalSessoesPicos = [...mapaPicos.values()].reduce(
      (s, item) => s + item.sessoes,
      0,
    );
    const picosMaisAcessados: ItemPicoMaisAcessadoPainel[] = [...mapaPicos.entries()]
      .map(([idCroqui, dados]) => ({
        id_croqui: idCroqui,
        rotulo: mapaNomes.get(idCroqui) ?? idCroqui,
        sessoes: Math.round(dados.sessoes),
        aberturas: Math.round(dados.aberturas),
        percentual_sessoes: totalSessoesPicos > 0
          ? Math.round((dados.sessoes / totalSessoesPicos) * 1000) / 10
          : null,
      }))
      .sort((a, b) => b.sessoes - a.sessoes);

    const mapaVersoesDia = new Map<string, Record<string, number>>();
    for (const linha of relatorios[6]?.rows ?? []) {
      const versao = dimensaoLinha(linha, 1);
      if (!ehDimensaoValida(versao)) continue;
      const data = formatarDataGa4(dimensaoLinha(linha, 0));
      const reg = mapaVersoesDia.get(data) ?? {};
      reg[versao] = (reg[versao] ?? 0) + Math.round(numeroLinha(linha, 0));
      mapaVersoesDia.set(data, reg);
    }
    const distribuicaoVersaoPorDia: SerieVersaoDiaPainel[] = [...mapaVersoesDia.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([data, usuarios_por_versao]) => ({ data, usuarios_por_versao }));

    return {
      inicio: params.inicio,
      fim: params.fim,
      historico_normalizado: norm,
      latencia_pendente_cadastro_ga4: latencia.pendenteCadastro,
      fonte_ga4_indisponivel: null,
      umami_web: umami.dados,
      umami_erro: umami.erro,
      umami_aresta_cc: umamiArestaCc.dados,
      umami_aresta_cc_erro: umamiArestaCc.erro,
      escaladores_ativos: calcularScorecard(ativosAtual, ativosAnt),
      tempo_sessao_segundos: calcularScorecard(tempoAtual, tempoAnt),
      eventos_por_sessao: calcularScorecard(eventosSessaoAtual, eventosSessaoAnt),
      croquis_abertos: calcularScorecard(
        Math.round(ev.croquisAtual),
        Math.round(ev.croquisAnt),
      ),
      setores_visualizados: calcularScorecard(
        Math.round(ev.setoresAtual),
        Math.round(ev.setoresAnt),
      ),
      escaladas_consultadas: calcularScorecard(
        Math.round(ev.escaladasAtual),
        Math.round(ev.escaladasAnt),
      ),
      sessoes_por_dia: construirSerieTemporal(relatorios[2] ?? {}),
      picos_mais_acessados: picosMaisAcessados,
      novos_escaladores_por_dia: construirSerieTemporal(relatorios[4] ?? {}),
      distribuicao_plataforma: acumularRankingSimples(relatorios[5]),
      distribuicao_versao_por_dia: distribuicaoVersaoPorDia,
      uso_por_aba: acumularRankingSimples(relatorios[7]),
      aberturas_online_vs_offline: acumularRankingNormalizado(
        relatorios[8],
        "acao_croqui",
        norm,
      ),
      origens_home: acumularRankingNormalizado(
        relatorios[9],
        "acao_croqui",
        norm,
        (chave) => chave.startsWith("home_"),
      ),
      latencia_por_tier: latencia.itens,
    };
  }

  private montarRespostaCroqui(
    croquiId: string,
    nomeCroqui: string | null,
    params: ParametrosConsultaAnalyticsInterno,
    relatorios: RelatorioGa4[],
  ): RespostaAnalyticsCroqui {
    const norm = params.normalizarHistorico;

    let ativosAtual = 0;
    let ativosAnt = 0;
    let engajAtual = 0;
    let engajAnt = 0;
    let sessoesAtual = 0;
    let sessoesAnt = 0;
    for (const linha of relatorios[0]?.rows ?? []) {
      if (dimensaoLinha(linha, 0) === "date_range_1") {
        ativosAnt = Math.round(numeroLinha(linha, 0));
        engajAnt = numeroLinha(linha, 1);
        sessoesAnt = numeroLinha(linha, 2);
      } else {
        ativosAtual = Math.round(numeroLinha(linha, 0));
        engajAtual = numeroLinha(linha, 1);
        sessoesAtual = numeroLinha(linha, 2);
      }
    }

    const ev = acumularEventosProduto(relatorios[1], norm);

    const engajMedioAtual = ativosAtual > 0
      ? Math.round((engajAtual / ativosAtual) * 10) / 10
      : null;
    const engajMedioAnt = ativosAnt > 0
      ? Math.round((engajAnt / ativosAnt) * 10) / 10
      : null;
    const acoesVisitaAtual = sessoesAtual > 0
      ? Math.round((ev.totalAtual / sessoesAtual) * 10) / 10
      : null;
    const acoesVisitaAnt = sessoesAnt > 0
      ? Math.round((ev.totalAnt / sessoesAnt) * 10) / 10
      : null;

    return {
      croqui_id: croquiId,
      nome_croqui: nomeCroqui,
      inicio: params.inicio,
      fim: params.fim,
      historico_normalizado: norm,
      fonte_ga4_indisponivel: null,
      escaladores_no_pico: calcularScorecard(ativosAtual, ativosAnt),
      tempo_engajamento_medio_segundos: calcularScorecard(
        engajMedioAtual,
        engajMedioAnt,
      ),
      acoes_por_visita: calcularScorecard(acoesVisitaAtual, acoesVisitaAnt),
      acessos_ao_croqui: calcularScorecard(
        Math.round(ev.croquisAtual),
        Math.round(ev.croquisAnt),
      ),
      setores_explorados: calcularScorecard(
        Math.round(ev.setoresAtual),
        Math.round(ev.setoresAnt),
      ),
      escaladas_consultadas: calcularScorecard(
        Math.round(ev.escaladasAtual),
        Math.round(ev.escaladasAnt),
      ),
      top_setores: acumularRankingNormalizado(relatorios[2], null, norm),
      top_escaladas: acumularRankingNormalizado(relatorios[3], "acao_escalada", norm),
      sessoes_por_dia: construirSerieTemporal(relatorios[4] ?? {}),
      downloads_offline_por_dia: construirSerieTemporal(relatorios[5] ?? {}),
      online_vs_offline: acumularRankingNormalizado(
        relatorios[6],
        "acao_croqui",
        norm,
      ),
      origens_descoberta: acumularRankingNormalizado(
        relatorios[7],
        "acao_croqui",
        norm,
      ),
    };
  }

  private async consultarUmamiSequencial(
    inicio: string,
    fim: string,
  ): Promise<{
    umamiWeb: { dados: ResumoUmamiWebPainel | null; erro: string | null };
    umamiArestaCc: { dados: ResumoUmamiWebPainel | null; erro: string | null };
  }> {
    // Consulta sequencial entre os dois sites reduz pela metade o pico de conexões
    // simultâneas contra o PostgreSQL serverless do Umami (3 em vez de 6).
    const umamiWeb = await this.consultarUmamiSite(
      this.umamiWebsiteId,
      inicio,
      fim,
      "umami_web",
      "arestaclimb.com",
    );
    const umamiArestaCc = await this.consultarUmamiSite(
      this.umamiWebsiteIdArestaCc,
      inicio,
      fim,
      "umami_aresta_cc",
      "aresta.cc",
    );
    return { umamiWeb, umamiArestaCc };
  }

  private async buscarUmamiComRetry(
    url: string,
    headers: Record<string, string>,
  ): Promise<Response> {
    const primeira = await this.fetchFn(url, {
      headers,
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (primeira.status < 500) {
      return primeira;
    }
    await primeira.body?.cancel();
    return await this.fetchFn(url, {
      headers,
      signal: AbortSignal.timeout(this.timeoutMs),
    });
  }

  private async lerTrechoErroUmami(resp: Response, rotulo: string): Promise<string | null> {
    if (resp.ok) {
      await resp.body?.cancel();
      return null;
    }
    const texto = (await resp.text()).replace(/\s+/g, " ").trim().slice(0, 240);
    return texto.length > 0 ? `${rotulo}=${texto}` : `${rotulo}=HTTP ${resp.status}`;
  }

  private async consultarUmamiSite(
    websiteId: string | undefined,
    inicio: string,
    fim: string,
    operacaoSentry: string,
    rotuloSite: string,
  ): Promise<{ dados: ResumoUmamiWebPainel | null; erro: string | null }> {
    if (!websiteId || !this.umamiApiToken) {
      return { dados: null, erro: null };
    }

    const startAt = Date.parse(`${inicio}T00:00:00Z`);
    const endAt = Date.parse(`${fim}T23:59:59.999Z`);
    const headers = {
      Authorization: `Bearer ${this.umamiApiToken}`,
      Accept: "application/json",
    };
    const base = `${this.umamiBaseUrl}/api/websites/${encodeURIComponent(websiteId)}`;

    try {
      const [resStats, resPaginas, resPaises] = await Promise.all([
        this.buscarUmamiComRetry(
          `${base}/stats?startAt=${startAt}&endAt=${endAt}`,
          headers,
        ),
        this.buscarUmamiComRetry(
          `${base}/metrics?startAt=${startAt}&endAt=${endAt}&type=path&limit=10`,
          headers,
        ),
        this.buscarUmamiComRetry(
          `${base}/metrics?startAt=${startAt}&endAt=${endAt}&type=country&limit=10`,
          headers,
        ),
      ]);

      if (!resStats.ok || !resPaginas.ok || !resPaises.ok) {
        const trechos = (
          await Promise.all([
            this.lerTrechoErroUmami(resStats, "stats"),
            this.lerTrechoErroUmami(resPaginas, "path"),
            this.lerTrechoErroUmami(resPaises, "country"),
          ])
        ).filter((item): item is string => item !== null);
        throw new Error(
          `Umami Web API (${rotuloSite}) respondeu status inesperado (${resStats.status}/${resPaginas.status}/${resPaises.status}): ${trechos.join("; ")}.`,
        );
      }

      const stats = (await resStats.json()) as Record<string, unknown>;
      const paginasBruto = (await resPaginas.json()) as Array<{ x?: string; y?: number }>;
      const paisesBruto = (await resPaises.json()) as Array<{ x?: string; y?: number }>;

      const mapaPaginas = new Map<string, number>();
      for (const item of paginasBruto) {
        if (item.x) mapaPaginas.set(item.x, (mapaPaginas.get(item.x) ?? 0) + (item.y ?? 0));
      }
      const mapaPaises = new Map<string, number>();
      for (const item of paisesBruto) {
        if (item.x) mapaPaises.set(item.x, (mapaPaises.get(item.x) ?? 0) + (item.y ?? 0));
      }

      return {
        dados: {
          pageviews: Math.round(extrairNumeroUmami(stats.pageviews)),
          visitantes: Math.round(extrairNumeroUmami(stats.visitors)),
          visitas: Math.round(extrairNumeroUmami(stats.visits)),
          rejeicoes: Math.round(extrairNumeroUmami(stats.bounces)),
          tempo_total_segundos: Math.round(extrairNumeroUmami(stats.totaltime)),
          paginas_principais: construirRanking(mapaPaginas),
          paises_principais: construirRanking(mapaPaises),
        },
        erro: null,
      };
    } catch (erro: unknown) {
      await this.reportarSentry(erro, operacaoSentry);
      return {
        dados: null,
        erro:
          `Falha ao consultar métricas do Umami (${rotuloSite}). Detalhes registrados no Sentry.`,
      };
    }
  }

  private async lerCache<T>(chave: string): Promise<T | null> {
    if (!this.cache) return null;
    const hit = await this.cache.match(chave);
    if (!hit) return null;
    return (await hit.json()) as T;
  }

  private async gravarCache(chave: string, valor: unknown): Promise<void> {
    if (!this.cache) return;
    await this.cache.put(
      chave,
      new Response(JSON.stringify(valor), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": `public, max-age=${TTL_CACHE_ANALYTICS_SEGUNDOS}`,
        },
      }),
    );
  }

  private async reportarSentry(erro: unknown, operacao: string): Promise<void> {
    await relatarErroSentry(
      erro,
      {
        dsn: this.sentryDsn,
        servico: "painel-api",
        ambiente: this.sentryAmbiente,
        tags: { operacao },
      },
      this.relatorSentry,
    );
  }
}
