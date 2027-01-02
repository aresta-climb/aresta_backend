// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Registro declarativo das 4 fontes climáticas em tempo real e alertas da Edge Function
 * `atualizar-dados-dinamicos` (`PMA-0068`), escalonador de slots de 10 minutos,
 * backoff exponencial individual por fonte e guarda preventiva de orçamento de execução.
 *
 * (Previsões numéricas/IA, MET Norway, WeatherNext 3 e PARDIG-NRT foram migrados
 * integralmente para `aresta_pipelines`.)
 */

export type CategoriaFonteClima = "MEDICAO_TEMPO_REAL" | "ALERTA_OFICIAL";

export type IdFonteClima =
  | "cemaden"
  | "rainviewer"
  | "nasa_firms_inpe"
  | "inmet_avisos";

export interface DefinicaoFonteClima {
  fonteId: IdFonteClima;
  categoria: CategoriaFonteClima;
  nomeFonte: string;
  cicloMinutos: number;
  /** Slot preferencial (0..5 correspondendo a :03, :13, :23, :33, :43, :53), ou `null` para qualquer slot. */
  slotPreferencial: number | null;
}

export interface BackoffFonte {
  falhas_consecutivas: number;
  proximo_retry_em: string;
  ultimo_erro: string;
}

export const TOLERANCIA_ATRASO_SLOT_MINUTOS = 60;
export const LIMITE_BACKOFF_MINUTOS = 60;
export const LIMITE_WALL_CLOCK_PADRAO_MS = 90_000;
export const LIMITE_CPU_PADRAO_MS = 1_400;

/** Catálogo canônico das 4 fontes em tempo real e alertas coletadas pela Edge Function a cada 10 min. */
export const FONTES_CLIMA_REGISTRADAS: ReadonlyArray<DefinicaoFonteClima> = [
  {
    fonteId: "cemaden",
    categoria: "MEDICAO_TEMPO_REAL",
    nomeFonte: "CEMADEN Pluviômetros",
    cicloMinutos: 9,
    slotPreferencial: null,
  },
  {
    fonteId: "rainviewer",
    categoria: "MEDICAO_TEMPO_REAL",
    nomeFonte: "RainViewer Radar Doppler",
    cicloMinutos: 9,
    slotPreferencial: null,
  },
  {
    fonteId: "nasa_firms_inpe",
    categoria: "MEDICAO_TEMPO_REAL",
    nomeFonte: "NASA FIRMS / INPE Queimadas",
    cicloMinutos: 58,
    slotPreferencial: 1,
  },
  {
    fonteId: "inmet_avisos",
    categoria: "ALERTA_OFICIAL",
    nomeFonte: "INMET Avisos Meteorológicos",
    cicloMinutos: 28,
    slotPreferencial: null,
  },
];

/** Chaves legadas de fontes migradas para `aresta_pipelines` podadas do estado da Edge Function. */
export const FONTES_MIGRADAS_PIPELINES: ReadonlyArray<string> = [
  "pardig",
  "met_norway",
  "weathernext_3",
  "open_meteo_ecmwf_ifs",
  "open_meteo_ecmwf_aifs",
  "open_meteo_gfs",
  "open_meteo_icon",
  "open_meteo_ukmo",
  "open_meteo_gem",
];

const MAPA_FONTES = new Map<string, DefinicaoFonteClima>(
  FONTES_CLIMA_REGISTRADAS.map((f) => [f.fonteId, f]),
);

/** Retorna a definição declarativa de uma fonte da Edge Function pelo seu `fonte_id`. */
export function obterDefinicaoFonte(
  fonteId: string,
): DefinicaoFonteClima | undefined {
  return MAPA_FONTES.get(fonteId);
}

/** Calcula o slot de 10 minutos (`0..5` correspondente a `:03..:53` UTC). */
export function calcularSlotAtual(agora: Date): number {
  return Math.floor(agora.getUTCMinutes() / 10);
}

export interface EntradaSelecaoFontesTick {
  agora: Date;
  ultimaAtualizacaoPorFonte: Readonly<Record<string, string>>;
  backoffPorFonte: Readonly<Record<string, BackoffFonte>>;
}

export interface PlanoExecucaoTick {
  slotAtual: number;
  executar: IdFonteClima[];
  puladasPorFrescor: IdFonteClima[];
  puladasPorBackoff: IdFonteClima[];
}

/**
 * Seleciona deterministicamente quais das 4 fontes devem executar no tick atual
 * respeitando ciclo anti-drift, escalonamento por slot e backoff ativo.
 */
export function selecionarFontesParaTick(
  entrada: EntradaSelecaoFontesTick,
): PlanoExecucaoTick {
  const agoraMs = entrada.agora.getTime();
  const slotAtual = calcularSlotAtual(entrada.agora);

  const executar: IdFonteClima[] = [];
  const puladasPorFrescor: IdFonteClima[] = [];
  const puladasPorBackoff: IdFonteClima[] = [];

  for (const fonte of FONTES_CLIMA_REGISTRADAS) {
    const backoff = entrada.backoffPorFonte[fonte.fonteId];
    if (backoff && Date.parse(backoff.proximo_retry_em) > agoraMs) {
      puladasPorBackoff.push(fonte.fonteId);
      continue;
    }

    const ultimaIso = entrada.ultimaAtualizacaoPorFonte[fonte.fonteId];
    const idadeMinutos = ultimaIso && Number.isFinite(Date.parse(ultimaIso))
      ? (agoraMs - Date.parse(ultimaIso)) / 60_000
      : Infinity;

    if (idadeMinutos < fonte.cicloMinutos) {
      puladasPorFrescor.push(fonte.fonteId);
      continue;
    }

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
  }

  return { slotAtual, executar, puladasPorFrescor, puladasPorBackoff };
}

/**
 * Calcula o próximo backoff exponencial anti-drift (`9 -> 19 -> 39 -> 59 min`), alinhado
 * aos ticks de 10 min do `pg_cron`.
 */
export function atualizarBackoffAposFalha(
  atual: Readonly<Record<string, BackoffFonte>>,
  fonteId: string,
  agora: Date,
  erro: unknown,
): Record<string, BackoffFonte> {
  const anterior = atual[fonteId];
  const falhas = (anterior?.falhas_consecutivas ?? 0) + 1;
  const atrasoBaseMin = Math.max(
    1,
    Math.min(LIMITE_BACKOFF_MINUTOS, 10 * Math.pow(2, falhas - 1)) - 1,
  );
  return {
    ...atual,
    [fonteId]: {
      falhas_consecutivas: falhas,
      proximo_retry_em: new Date(
        agora.getTime() + atrasoBaseMin * 60_000,
      ).toISOString(),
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
