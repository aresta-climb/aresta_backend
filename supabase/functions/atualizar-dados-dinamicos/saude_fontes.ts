// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import type { EstadoFonteJson } from "../../../aresta_api/openapi/generated/ts/clima.ts";
import {
  type InterfaceRelatorSentry,
  obterDsnSentryPadrao,
  relatarErroSentry,
} from "../compartilhado/relator_sentry.ts";

export type { EstadoFonteJson };

/** Estado de uma fonte externa em uma execução do coletor. */
export type StatusFonte = EstadoFonteJson["status"];

/** Intervalo mínimo (`6 horas`) entre reenvios ao Sentry quando uma subfonte permanece degradada. */
export const INTERVALO_BATIMENTO_PERSISTENCIA_SENTRY_MS = 6 * 60 * 60 * 1000;

/**
 * Quantidade mínima de ciclos consecutivos degradados antes de disparar alerta ao Sentry por subfonte.
 * - `cemaden` e `inmet_avisos` (APIs federais `gov.br`) exigem `3` ciclos reais consecutivos
 *   (~`30–40 min` contínuos em falha considerando o backoff anti-drift `9 -> 19 min`), absorvendo
 *   oscilações/timeouts pontuais do `gov.br` sem comprometer o monitoramento de quedas reais.
 * - `pardig`, `weathernext_3`, `arquivamento_r2_historico`, os 6 modelos `open_meteo_*`,
 *   `met_norway`, `rainviewer`, queimadas (`nasa_firms`, `nasa_firms_inpe`, `inpe_bdqueimadas`) e
 *   leituras internas de snapshots estáticos no PostgREST exigem `2` ciclos reais seguidos,
 *   evitando ruído de *flapping* e timeouts pontuais de rede/satélite sem mascarar
 *   indisponibilidades reais (`publicacao_r2_dinamico` permanece em `1` ciclo por ser crítica).
 */
export const CICLOS_MINIMOS_ALERTA_SENTRY_POR_FONTE: Readonly<
  Record<string, number>
> = {
  cemaden: 3,
  inmet_avisos: 3,
  pardig: 2,
  weathernext_3: 2,
  arquivamento_r2_historico: 2,
  leitura_altimetria_supabase: 2,
  leitura_malha_viaria_supabase: 2,
  open_meteo_ecmwf_ifs: 2,
  open_meteo_ecmwf_aifs: 2,
  open_meteo_gfs: 2,
  open_meteo_icon: 2,
  open_meteo_ukmo: 2,
  open_meteo_gem: 2,
  met_norway: 2,
  rainviewer: 2,
  nasa_firms: 2,
  nasa_firms_inpe: 2,
  inpe_bdqueimadas: 2,
};

const PESO_STATUS: Record<StatusFonte, number> = { ok: 0, parcial: 1, falha: 2 };
const REGEX_CARIMBO_ALERTA_SENTRY =
  /\s*\[(?:alerta_sentry_em|falhas_consecutivas)=[^\]]+\]/g;
const REGEX_EXTRAIR_ALERTA_SENTRY = /\[alerta_sentry_em=([^\]]+)\]/;
const REGEX_EXTRAIR_FALHAS_CONSECUTIVAS = /\[falhas_consecutivas=(\d+)\]/;

export interface OpcoesReporteTransicoesSaudeSentry {
  saudeAtual: RegistroSaudeFontes;
  saudeAnterior: Record<string, EstadoFonteJson>;
  relator?: InterfaceRelatorSentry;
  dsn?: string;
  servico?: string;
  ambiente?: string;
  agora?: Date;
  ciclosMinimosPorFonte?: Record<string, number>;
}

/**
 * Extrai a contagem de ciclos degradados consecutivos gravada no `detalhe` da execução anterior.
 */
function extrairFalhasConsecutivas(detalhe?: string): number {
  if (!detalhe) return 0;
  const correspondencia = REGEX_EXTRAIR_FALHAS_CONSECUTIVAS.exec(detalhe);
  if (!correspondencia) return 0;
  const valor = Number(correspondencia[1]);
  return Number.isInteger(valor) && valor > 0 ? valor : 0;
}

function anexarMarcadorDetalhe(detalheLimpo: string, marcador: string): string {
  return detalheLimpo.length > 0 ? `${detalheLimpo} ${marcador}` : marcador;
}

/**
 * Extrai o timestamp ISO-8601 do último envio ao Sentry embutido no campo `detalhe` de uma subfonte degradada.
 */
export function extrairUltimoAlertaSentryIso(detalhe?: string): string | null {
  if (!detalhe) return null;
  const correspondencia = REGEX_EXTRAIR_ALERTA_SENTRY.exec(detalhe);
  if (!correspondencia) return null;
  const iso = correspondencia[1].trim();
  return Number.isFinite(Date.parse(iso)) ? iso : null;
}

/**
 * Remove marcadores internos `[alerta_sentry_em=...]` para preservar a mensagem diagnóstica limpa.
 */
export function limparCarimboAlertaSentry(detalhe?: string): string {
  if (!detalhe) return "";
  return detalhe.replace(REGEX_CARIMBO_ALERTA_SENTRY, "").trim();
}

function anexarCarimboAlertaSentry(detalheLimpo: string, alertaIso: string): string {
  return detalheLimpo.length > 0
    ? `${detalheLimpo} [alerta_sentry_em=${alertaIso}]`
    : `[alerta_sentry_em=${alertaIso}]`;
}

/**
 * Registro de saúde das fontes externas de uma execução do coletor.
 *
 * Existe para eliminar degradações silenciosas (Princípio VIII do `AGENTS.md`): toda falha
 * ou substituição de fonte fica gravada no snapshot, exposta aos clientes e reportada ao Sentry.
 * O pior status de uma fonte na execução prevalece — um sucesso posterior nunca apaga uma falha.
 */
export class RegistroSaudeFontes {
  private readonly estados = new Map<string, EstadoFonteJson>();
  private readonly propagadas = new Set<string>();
  private readonly relogio: () => Date;

  constructor(relogio: () => Date = () => new Date()) {
    this.relogio = relogio;
  }

  registrarSucesso(fonte: string, detalhe = ""): void {
    this.registrar(fonte, "ok", detalhe);
  }

  /** Preserva o instante real de uma coleta anterior reutilizada dentro da janela de frescor. */
  registrarSucessoPreservado(
    fonte: string,
    verificadoEmIso: string,
    detalhe = "",
  ): void {
    const anterior = this.estados.get(fonte);
    if (anterior && PESO_STATUS[anterior.status] >= PESO_STATUS.ok) return;
    this.estados.set(fonte, {
      status: "ok",
      verificado_em: verificadoEmIso,
      detalhe,
    });
  }

  registrarParcial(fonte: string, detalhe: string): void {
    this.registrar(fonte, "parcial", detalhe);
  }

  /** Preserva um status `parcial` de execução anterior sem atualizar `verificado_em` ou apagar falhas prévias. */
  registrarParcialPreservado(
    fonte: string,
    verificadoEmIso: string,
    detalhe: string,
  ): void {
    const anterior = this.estados.get(fonte);
    if (anterior && PESO_STATUS[anterior.status] >= PESO_STATUS.parcial) return;
    this.estados.set(fonte, {
      status: "parcial",
      verificado_em: verificadoEmIso,
      detalhe,
    });
  }

  /**
   * Propaga de `saudeAnterior` o estado preservado (status, `verificado_em` e carimbos Sentry)
   * para fontes que não foram executadas no tick atual (frescor de slot ou backoff).
   */
  propagarNaoExecutadas(
    saudeAnterior: Readonly<Record<string, EstadoFonteJson>>,
    fontes: ReadonlyArray<string>,
  ): void {
    for (const fonte of fontes) {
      if (this.estados.has(fonte)) continue;
      const anterior = saudeAnterior[fonte];
      if (!anterior) continue;
      this.propagadas.add(fonte);
      if (anterior.status === "ok") {
        this.registrarSucessoPreservado(
          fonte,
          anterior.verificado_em,
          anterior.detalhe ?? "",
        );
      } else if (anterior.status === "parcial") {
        this.registrarParcialPreservado(
          fonte,
          anterior.verificado_em,
          anterior.detalhe ?? "",
        );
      } else {
        this.registrarFalhaPreservada(
          fonte,
          anterior.verificado_em,
          anterior.detalhe ?? "",
        );
      }
    }
  }

  registrarFalha(fonte: string, erro: unknown): void {
    const detalhe = erro instanceof Error ? erro.message : String(erro);
    this.registrar(fonte, "falha", detalhe);
  }

  /**
   * Preserva o `verificado_em` original de uma falha anterior durante a janela de backoff ativo,
   * garantindo que a janela de espera expire exatamente após o prazo configurado.
   */
  registrarFalhaPreservada(
    fonte: string,
    verificadoEmIso: string,
    detalhe: string,
  ): void {
    const anterior = this.estados.get(fonte);
    if (anterior && PESO_STATUS[anterior.status] >= PESO_STATUS.falha) return;
    this.estados.set(fonte, {
      status: "falha",
      verificado_em: verificadoEmIso,
      detalhe,
    });
  }

  /** Atualiza apenas o texto diagnóstico de uma fonte já registrada (ex.: anexando carimbo de alerta Sentry). */
  atualizarDetalhe(fonte: string, novoDetalhe: string): void {
    const atual = this.estados.get(fonte);
    if (!atual) return;
    this.estados.set(fonte, {
      ...atual,
      detalhe: novoDetalhe,
    });
  }

  /** Indica se o estado atual da fonte foi apenas propagado de `saudeAnterior` (não executada no tick). */
  ehPropagada(fonte: string): boolean {
    return this.propagadas.has(fonte);
  }

  possuiFalha(fonte: string): boolean {
    return this.estados.get(fonte)?.status === "falha";
  }

  /** Fontes com status `parcial` ou `falha` nesta execução. */
  fontesDegradadas(): string[] {
    return [...this.estados.entries()]
      .filter(([, e]) => e.status !== "ok")
      .map(([fonte]) => fonte);
  }

  paraJson(): Record<string, EstadoFonteJson> {
    return Object.fromEntries(this.estados.entries());
  }

  private registrar(fonte: string, status: StatusFonte, detalhe: string): void {
    this.propagadas.delete(fonte);
    const anterior = this.estados.get(fonte);
    if (anterior && PESO_STATUS[anterior.status] >= PESO_STATUS[status]) return;
    this.estados.set(fonte, {
      status,
      verificado_em: this.relogio().toISOString(),
      detalhe,
    });
  }
}

/**
 * Reporta ao Sentry subfontes degradadas (`falha` ou `parcial`) imediatamente na transição de queda
 * (`ok`/ausente -> degradado) e em batimentos espaçados a cada 6 horas caso a indisponibilidade persista,
 * evitando tanto falhas silenciosas quanto exaustão da cota do Sentry em execuções de `pg_cron` de 10 minutos.
 */
export async function reportarTransicoesSaudeSentry(
  opcoes: OpcoesReporteTransicoesSaudeSentry,
): Promise<number> {
  const agora = opcoes.agora ?? new Date();
  const agoraIso = agora.toISOString();
  const agoraMs = agora.getTime();
  const servico = opcoes.servico ?? "supabase-atualizar-dados-dinamicos";
  const dsn = obterDsnSentryPadrao(opcoes.dsn);
  const ciclosMinimosMapa = {
    ...CICLOS_MINIMOS_ALERTA_SENTRY_POR_FONTE,
    ...(opcoes.ciclosMinimosPorFonte ?? {}),
  };
  const atualJson = opcoes.saudeAtual.paraJson();
  let alertasEnviados = 0;

  for (const [fonte, estadoAtual] of Object.entries(atualJson)) {
    if (estadoAtual.status === "ok") {
      continue;
    }

    const detalheLimpo = limparCarimboAlertaSentry(estadoAtual.detalhe);
    const anterior = opcoes.saudeAnterior[fonte];
    const estavaDegradada = Boolean(anterior && anterior.status !== "ok");
    const ultimoAlertaIso = estavaDegradada
      ? extrairUltimoAlertaSentryIso(anterior?.detalhe)
      : null;
    const falhasAnteriores = estavaDegradada
      ? Math.max(1, extrairFalhasConsecutivas(anterior?.detalhe))
      : 0;
    const ehPropagada = opcoes.saudeAtual.ehPropagada(fonte);
    const falhasConsecutivas = ehPropagada
      ? falhasAnteriores
      : falhasAnteriores + 1;
    const ciclosMinimos = Math.max(1, ciclosMinimosMapa[fonte] ?? 1);

    // Fonte propagada (pulada por backoff ou frescor) nunca dispara nova queda nem infla falhasConsecutivas
    if (ehPropagada && !ultimoAlertaIso) {
      if (falhasConsecutivas > 0) {
        opcoes.saudeAtual.atualizarDetalhe(
          fonte,
          anexarMarcadorDetalhe(
            detalheLimpo,
            `[falhas_consecutivas=${falhasConsecutivas}]`,
          ),
        );
      }
      continue;
    }

    if (!ultimoAlertaIso && falhasConsecutivas < ciclosMinimos) {
      opcoes.saudeAtual.atualizarDetalhe(
        fonte,
        anexarMarcadorDetalhe(
          detalheLimpo,
          `[falhas_consecutivas=${falhasConsecutivas}]`,
        ),
      );
      continue;
    }

    const idadeUltimoAlertaMs = ultimoAlertaIso
      ? agoraMs - Date.parse(ultimoAlertaIso)
      : Infinity;

    const deveAlertar =
      !ultimoAlertaIso ||
      idadeUltimoAlertaMs >= INTERVALO_BATIMENTO_PERSISTENCIA_SENTRY_MS;

    if (!deveAlertar && ultimoAlertaIso) {
      opcoes.saudeAtual.atualizarDetalhe(
        fonte,
        anexarCarimboAlertaSentry(detalheLimpo, ultimoAlertaIso),
      );
      continue;
    }

    const transicao = !ultimoAlertaIso ? "queda" : "persistencia_6h";
    const erroAlerta = new Error(
      `[${servico}] Subfonte '${fonte}' degradada (${estadoAtual.status}): ${
        detalheLimpo || "sem detalhe"
      }`,
    );
    const enviado = await relatarErroSentry(
      erroAlerta,
      {
        dsn,
        servico,
        ambiente: opcoes.ambiente,
        nivel: "warning",
        fingerprint: ["saude-fonte", servico, fonte],
        tags: {
          fonte,
          status_fonte: estadoAtual.status,
          transicao,
        },
        extras: {
          fonte,
          status: estadoAtual.status,
          verificado_em: estadoAtual.verificado_em,
          detalhe: detalheLimpo,
          falhas_consecutivas: falhasConsecutivas,
        },
      },
      opcoes.relator,
    );

    if (enviado) {
      alertasEnviados++;
      opcoes.saudeAtual.atualizarDetalhe(
        fonte,
        anexarCarimboAlertaSentry(detalheLimpo, agoraIso),
      );
    } else {
      opcoes.saudeAtual.atualizarDetalhe(fonte, detalheLimpo);
    }
  }

  return alertasEnviados;
}
