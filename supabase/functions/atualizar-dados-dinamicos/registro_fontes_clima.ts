// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Registro declarativo das 12 fontes climáticas da PEA-0017, escalonador de slots de 10 minutos,
 * backoff exponencial individual por fonte e guarda preventiva de orçamento de execução.
 */

export type CategoriaFonteClima =
  | "MEDICAO_TEMPO_REAL"
  | "MEDICAO_COM_ATRASO"
  | "PREVISAO"
  | "ALERTA_OFICIAL";

/** Define se uma fonte pode alimentar o bucket público dinâmico ou é restrita ao Data Lake privado. */
export type ExposicaoFonteClima = "PUBLICO_DINAMICO" | "PRIVADO_DATALAKE";

export type IdFonteOpenMeteo =
  | "open_meteo_ecmwf_ifs"
  | "open_meteo_ecmwf_aifs"
  | "open_meteo_gfs"
  | "open_meteo_icon"
  | "open_meteo_ukmo"
  | "open_meteo_gem";

export type IdFontePrevisaoPublica = IdFonteOpenMeteo | "met_norway";

export type IdFontePrevisaoClima = IdFontePrevisaoPublica | "weathernext_3";

export const FONTES_PREVISAO_PUBLICAS: ReadonlyArray<IdFontePrevisaoPublica> = [
  "open_meteo_ecmwf_ifs",
  "open_meteo_ecmwf_aifs",
  "open_meteo_gfs",
  "open_meteo_icon",
  "open_meteo_ukmo",
  "open_meteo_gem",
  "met_norway",
];

export const FONTES_PREVISAO_TODAS: ReadonlyArray<IdFontePrevisaoClima> = [
  ...FONTES_PREVISAO_PUBLICAS,
  "weathernext_3",
];

export type IdFonteClima =
  | "cemaden"
  | "rainviewer"
  | "nasa_firms_inpe"
  | "pardig"
  | "inmet_avisos"
  | IdFontePrevisaoClima;

export interface DefinicaoFonteClima {
  fonteId: IdFonteClima;
  categoria: CategoriaFonteClima;
  exposicao: ExposicaoFonteClima;
  nomeFonte: string;
  cicloMinutos: number;
  resolucaoNativaHoras: number;
  /** Slot preferencial (0..5 correspondendo a :03, :13, :23, :33, :43, :53), ou `null` para qualquer slot. */
  slotPreferencial: number | null;
  modeloOpenMeteo?: string;
  /** Horizonte público em horas consultado no Open-Meteo (`120 h` = 5 dias do app; `168 h` e calibração ficam no S3 do `aresta_pipelines`). */
  horizonteHoras?: number;
  /** Resolução espacial nativa de deduplicação por célula em graus (declarada nos 8 modelos de previsão, PEA-0040). */
  gradeDeduplicacaoGraus?: number;
  incluiUvIndex?: boolean;
}

export interface BackoffFonte {
  falhas_consecutivas: number;
  proximo_retry_em: string;
  ultimo_erro: string;
}

export const MAX_FONTES_PREVISAO_POR_TICK = 2;
export const MAX_FONTES_OPEN_METEO_POR_TICK = 1;
export const TOLERANCIA_ATRASO_SLOT_MINUTOS = 60;
export const LIMITE_BACKOFF_MINUTOS = 60;
export const LIMITE_WALL_CLOCK_PADRAO_MS = 90_000;
export const LIMITE_CPU_PADRAO_MS = 1_400;

/** Catálogo canônico das 13 fontes climáticas (PEA-0017 + PEA-0035 + Adendo Horizontes Máximos). */
export const FONTES_CLIMA_REGISTRADAS: ReadonlyArray<DefinicaoFonteClima> = [
  {
    fonteId: "cemaden",
    categoria: "MEDICAO_TEMPO_REAL",
    exposicao: "PUBLICO_DINAMICO",
    nomeFonte: "CEMADEN Pluviômetros",
    cicloMinutos: 9,
    resolucaoNativaHoras: 0,
    slotPreferencial: null,
  },
  {
    fonteId: "rainviewer",
    categoria: "MEDICAO_TEMPO_REAL",
    exposicao: "PUBLICO_DINAMICO",
    nomeFonte: "RainViewer Radar Doppler",
    cicloMinutos: 9,
    resolucaoNativaHoras: 0,
    slotPreferencial: null,
  },
  {
    fonteId: "nasa_firms_inpe",
    categoria: "MEDICAO_TEMPO_REAL",
    exposicao: "PUBLICO_DINAMICO",
    nomeFonte: "NASA FIRMS / INPE Queimadas",
    cicloMinutos: 58,
    resolucaoNativaHoras: 0,
    slotPreferencial: 1,
  },
  {
    fonteId: "pardig",
    categoria: "MEDICAO_COM_ATRASO",
    exposicao: "PUBLICO_DINAMICO",
    nomeFonte: "Google DeepMind PARDIG-NRT",
    cicloMinutos: 0,
    resolucaoNativaHoras: 0,
    slotPreferencial: null,
  },
  {
    fonteId: "inmet_avisos",
    categoria: "ALERTA_OFICIAL",
    exposicao: "PUBLICO_DINAMICO",
    nomeFonte: "INMET Avisos Meteorológicos",
    cicloMinutos: 28,
    resolucaoNativaHoras: 0,
    slotPreferencial: null,
  },
  {
    fonteId: "open_meteo_ecmwf_ifs",
    categoria: "PREVISAO",
    exposicao: "PUBLICO_DINAMICO",
    nomeFonte: "ECMWF IFS 9 km",
    cicloMinutos: 358,
    resolucaoNativaHoras: 3,
    slotPreferencial: 0,
    modeloOpenMeteo: "ecmwf_ifs",
    horizonteHoras: 120,
    gradeDeduplicacaoGraus: 0.09,
  },
  {
    fonteId: "open_meteo_ecmwf_aifs",
    categoria: "PREVISAO",
    exposicao: "PUBLICO_DINAMICO",
    nomeFonte: "ECMWF AIFS 0.25°",
    cicloMinutos: 358,
    resolucaoNativaHoras: 6,
    slotPreferencial: 1,
    modeloOpenMeteo: "ecmwf_aifs025_single",
    horizonteHoras: 120,
    gradeDeduplicacaoGraus: 0.25,
  },
  {
    fonteId: "open_meteo_gfs",
    categoria: "PREVISAO",
    exposicao: "PUBLICO_DINAMICO",
    nomeFonte: "NOAA GFS Seamless",
    cicloMinutos: 358,
    resolucaoNativaHoras: 1,
    slotPreferencial: 2,
    modeloOpenMeteo: "gfs_seamless",
    horizonteHoras: 120,
    gradeDeduplicacaoGraus: 0.125,
    incluiUvIndex: true,
  },
  {
    fonteId: "open_meteo_icon",
    categoria: "PREVISAO",
    exposicao: "PUBLICO_DINAMICO",
    nomeFonte: "DWD ICON Global",
    cicloMinutos: 358,
    resolucaoNativaHoras: 1,
    slotPreferencial: 3,
    modeloOpenMeteo: "icon_global",
    horizonteHoras: 120,
    gradeDeduplicacaoGraus: 0.125,
  },
  {
    fonteId: "open_meteo_ukmo",
    categoria: "PREVISAO",
    exposicao: "PUBLICO_DINAMICO",
    nomeFonte: "UK Met Office Global 10 km",
    cicloMinutos: 358,
    resolucaoNativaHoras: 1,
    slotPreferencial: 4,
    modeloOpenMeteo: "ukmo_global_deterministic_10km",
    horizonteHoras: 120,
    gradeDeduplicacaoGraus: 0.09,
  },
  {
    fonteId: "met_norway",
    categoria: "PREVISAO",
    exposicao: "PUBLICO_DINAMICO",
    nomeFonte: "MET Norway Locationforecast",
    cicloMinutos: 358,
    resolucaoNativaHoras: 1,
    slotPreferencial: 5,
    gradeDeduplicacaoGraus: 0.09,
  },
  {
    fonteId: "open_meteo_gem",
    categoria: "PREVISAO",
    exposicao: "PUBLICO_DINAMICO",
    nomeFonte: "CMC GEM Global",
    cicloMinutos: 718,
    resolucaoNativaHoras: 3,
    slotPreferencial: 5,
    modeloOpenMeteo: "gem_global",
    horizonteHoras: 120,
    gradeDeduplicacaoGraus: 0.15,
  },
  {
    fonteId: "weathernext_3",
    categoria: "PREVISAO",
    exposicao: "PRIVADO_DATALAKE",
    nomeFonte: "Google DeepMind WeatherNext 3 (0.1°)",
    cicloMinutos: 0,
    resolucaoNativaHoras: 1,
    slotPreferencial: null,
    gradeDeduplicacaoGraus: 0.1,
  },
];

const MAPA_FONTES = new Map<string, DefinicaoFonteClima>(
  FONTES_CLIMA_REGISTRADAS.map((f) => [f.fonteId, f]),
);

/** Retorna a definição declarativa de uma fonte pelo seu `fonte_id`. */
export function obterDefinicaoFonte(
  fonteId: string,
): DefinicaoFonteClima | undefined {
  return MAPA_FONTES.get(fonteId);
}

/**
 * Valida por lista de permissão estrita se `fonteId` está registrada e autorizada
 * para exposição no bucket público dinâmico (`exposicao === "PUBLICO_DINAMICO"`).
 */
export function ehFontePublicaDinamica(fonteId: string): boolean {
  return MAPA_FONTES.get(fonteId)?.exposicao === "PUBLICO_DINAMICO";
}

/** Calcula o slot de 10 minutos (`0..5` correspondente a `:03..:53` UTC). */
export function calcularSlotAtual(agora: Date): number {
  return Math.floor(agora.getUTCMinutes() / 10);
}

export interface EntradaSelecaoFontesTick {
  agora: Date;
  ultimaAtualizacaoPorFonte: Readonly<Record<string, string>>;
  backoffPorFonte: Readonly<Record<string, BackoffFonte>>;
  maxPrevisoesPorTick?: number;
  /**
   * Fontes com ciclo multi-tick em andamento (ex.: `met_norway` fatiado em lotes de 65 células)
   * autorizadas a prosseguir no próximo tick fora do `slotPreferencial`, respeitando backoff
   * e teto `maxPrevisoesPorTick`.
   */
  fontesEmContinuacao?: ReadonlySet<IdFonteClima>;
}

export interface PlanoExecucaoTick {
  slotAtual: number;
  executar: IdFonteClima[];
  puladasPorFrescor: IdFonteClima[];
  puladasPorBackoff: IdFonteClima[];
}

/**
 * Seleciona deterministicamente quais fontes devem executar no tick atual respeitando
 * ciclo anti-drift, escalonamento por slot, teto de previsões por tick e backoff ativo.
 */
export function selecionarFontesParaTick(
  entrada: EntradaSelecaoFontesTick,
): PlanoExecucaoTick {
  const agoraMs = entrada.agora.getTime();
  const slotAtual = calcularSlotAtual(entrada.agora);
  const maxPrevisoes = entrada.maxPrevisoesPorTick ?? MAX_FONTES_PREVISAO_POR_TICK;

  const executar: IdFonteClima[] = [];
  const puladasPorFrescor: IdFonteClima[] = [];
  const puladasPorBackoff: IdFonteClima[] = [];

  const candidatasPrevisao: Array<{
    fonte: DefinicaoFonteClima;
    prioridadeSlot: number;
    atrasoMinutos: number;
  }> = [];

  for (const fonte of FONTES_CLIMA_REGISTRADAS) {
    const backoff = entrada.backoffPorFonte[fonte.fonteId];
    if (backoff && Date.parse(backoff.proximo_retry_em) > agoraMs) {
      puladasPorBackoff.push(fonte.fonteId);
      continue;
    }

    if (fonte.cicloMinutos === 0) {
      executar.push(fonte.fonteId);
      continue;
    }

    const emContinuacao = Boolean(
      entrada.fontesEmContinuacao?.has(fonte.fonteId),
    );
    const ultimaIso = entrada.ultimaAtualizacaoPorFonte[fonte.fonteId];
    const idadeMinutos = ultimaIso && Number.isFinite(Date.parse(ultimaIso))
      ? (agoraMs - Date.parse(ultimaIso)) / 60_000
      : Infinity;

    if (idadeMinutos < fonte.cicloMinutos && !emContinuacao) {
      puladasPorFrescor.push(fonte.fonteId);
      continue;
    }

    if (fonte.categoria !== "PREVISAO") {
      const noSlot =
        fonte.slotPreferencial === null || fonte.slotPreferencial === slotAtual;
      const atrasoSevero =
        !Number.isFinite(idadeMinutos) ||
        idadeMinutos >= fonte.cicloMinutos + TOLERANCIA_ATRASO_SLOT_MINUTOS;
      if (noSlot || atrasoSevero) {
        executar.push(fonte.fonteId);
      } else {
        puladasPorFrescor.push(fonte.fonteId);
      }
      continue;
    }

    const noSlot =
      fonte.slotPreferencial === null || fonte.slotPreferencial === slotAtual;
    const atrasoSevero =
      !Number.isFinite(idadeMinutos) ||
      idadeMinutos >= fonte.cicloMinutos + TOLERANCIA_ATRASO_SLOT_MINUTOS;
    if (noSlot || atrasoSevero || emContinuacao) {
      candidatasPrevisao.push({
        fonte,
        prioridadeSlot: noSlot || emContinuacao ? 0 : 1,
        atrasoMinutos: idadeMinutos - fonte.cicloMinutos,
      });
    } else {
      puladasPorFrescor.push(fonte.fonteId);
    }
  }

  candidatasPrevisao.sort((a, b) => {
    if (a.prioridadeSlot !== b.prioridadeSlot) {
      return a.prioridadeSlot - b.prioridadeSlot;
    }
    return b.atrasoMinutos - a.atrasoMinutos;
  });

  let previsoesSelecionadas = 0;
  let openMeteoSelecionadas = 0;

  for (const item of candidatasPrevisao) {
    const ehOpenMeteo = Boolean(item.fonte.modeloOpenMeteo);
    if (
      previsoesSelecionadas >= maxPrevisoes ||
      (ehOpenMeteo && openMeteoSelecionadas >= MAX_FONTES_OPEN_METEO_POR_TICK)
    ) {
      puladasPorFrescor.push(item.fonte.fonteId);
      continue;
    }
    executar.push(item.fonte.fonteId);
    previsoesSelecionadas++;
    if (ehOpenMeteo) openMeteoSelecionadas++;
  }

  return { slotAtual, executar, puladasPorFrescor, puladasPorBackoff };
}

/**
 * Calcula o próximo backoff exponencial anti-drift (`9 -> 19 -> 39 -> 59 min`), alinhado
 * aos ticks de 10 min do `pg_cron`, respeitando `retryAfterSegundos` quando maior (teto `60 min`).
 */
export function atualizarBackoffAposFalha(
  atual: Readonly<Record<string, BackoffFonte>>,
  fonteId: string,
  agora: Date,
  erro: unknown,
  opcoes: { retryAfterSegundos?: number } = {},
): Record<string, BackoffFonte> {
  const anterior = atual[fonteId];
  const falhas = (anterior?.falhas_consecutivas ?? 0) + 1;
  const atrasoBaseMin = Math.max(
    1,
    Math.min(LIMITE_BACKOFF_MINUTOS, 10 * Math.pow(2, falhas - 1)) - 1,
  );
  let atrasoMs = atrasoBaseMin * 60_000;
  if (
    typeof opcoes.retryAfterSegundos === "number" &&
    Number.isFinite(opcoes.retryAfterSegundos) &&
    opcoes.retryAfterSegundos > 0
  ) {
    atrasoMs = Math.min(
      LIMITE_BACKOFF_MINUTOS * 60_000,
      Math.max(atrasoMs, Math.round(opcoes.retryAfterSegundos * 1000)),
    );
  }
  return {
    ...atual,
    [fonteId]: {
      falhas_consecutivas: falhas,
      proximo_retry_em: new Date(agora.getTime() + atrasoMs).toISOString(),
      ultimo_erro: erro instanceof Error ? erro.message : String(erro),
    },
  };
}

/** Remove a entrada de backoff de uma fonte após coleta válida. */
export function limparBackoffFonte(
  atual: Readonly<Record<string, BackoffFonte>>,
  fonteId: string,
): Record<string, BackoffFonte> {
  if (!(fonteId in atual)) return { ...atual };
  const copia = { ...atual };
  delete copia[fonteId];
  return copia;
}

function lerCpuProcessoMsPadrao(): number {
  const denoGlobal = Deno as unknown as {
    cpuUsage?: () => { user: number; system: number };
  };
  if (typeof denoGlobal.cpuUsage === "function") {
    const uso = denoGlobal.cpuUsage();
    return (uso.user + uso.system) / 1_000;
  }
  return 0;
}

export type MotivoEstouroOrcamento = "wall_clock" | "cpu";

/**
 * Guarda interna de orçamento (*soft deadline*) que monitora wall-clock e CPU ativa (`Deno.cpuUsage()`)
 * para interromper novas coletas antes de um *hard-kill* (`546 WORKER_RESOURCE_LIMIT` / `504`),
 * permitindo publicar e persistir o que já foi coletado.
 */
export class GuardaOrcamentoExecucao {
  private readonly limiteWallClockMs: number;
  private readonly limiteCpuMs: number;
  private readonly agoraMs: () => number;
  private readonly lerCpuMs: () => number;
  private readonly inicioMs: number;
  private readonly inicioCpuMs: number;
  private motivo: MotivoEstouroOrcamento | null = null;

  constructor(
    opcoes: {
      limiteWallClockMs?: number;
      limiteCpuMs?: number;
      agoraMs?: () => number;
      lerCpuMs?: () => number;
    } = {},
  ) {
    this.limiteWallClockMs =
      opcoes.limiteWallClockMs ?? LIMITE_WALL_CLOCK_PADRAO_MS;
    this.limiteCpuMs = opcoes.limiteCpuMs ?? LIMITE_CPU_PADRAO_MS;
    this.agoraMs = opcoes.agoraMs ?? (() => Date.now());
    this.lerCpuMs = opcoes.lerCpuMs ?? lerCpuProcessoMsPadrao;
    this.inicioMs = this.agoraMs();
    this.inicioCpuMs = this.lerCpuMs();
  }

  public decorridoMs(): number {
    return Math.max(0, this.agoraMs() - this.inicioMs);
  }

  public cpuDecorridaMs(): number {
    return Math.max(0, Math.round(this.lerCpuMs() - this.inicioCpuMs));
  }

  public possuiOrcamento(): boolean {
    if (this.decorridoMs() >= this.limiteWallClockMs) {
      this.motivo = this.motivo ?? "wall_clock";
      return false;
    }
    if (this.cpuDecorridaMs() >= this.limiteCpuMs) {
      this.motivo = this.motivo ?? "cpu";
      return false;
    }
    return true;
  }

  public estourou(): boolean {
    return this.motivo !== null;
  }

  public motivoEstouro(): MotivoEstouroOrcamento | null {
    return this.motivo;
  }
}
