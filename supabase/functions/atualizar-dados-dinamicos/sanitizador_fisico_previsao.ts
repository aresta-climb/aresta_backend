// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Sanitizador físico puro aplicado exclusivamente na fronteira pública (`aresta-dinamico`),
 * preservando os dados brutos originais no Data Lake privado (`aresta-clima-historico`).
 *
 * Distingue ruído numérico pequeno de modelos NWP/IA (recebe clamp para a borda física válida,
 * garantindo `+0` sem `-0.0`) de valores grosseiramente inválidos (convertidos em ausência
 * explícita `null`, sem fabricar zeros, e agregados para reporte deduplicado ao Sentry).
 */

import type { SeriePrevisaoHistoricoR2 } from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";

/** Variáveis públicas da série horária sujeitas a sanitização na fronteira pública. */
export type VariavelPrevisaoFloatPublica =
  | "temp_c"
  | "ponto_orvalho_c"
  | "umidade_pct"
  | "chuva_mm"
  | "prob_chuva_pct"
  | "vento_kmh"
  | "rajada_kmh"
  | "vento_dir_graus"
  | "radiacao_solar_wm2"
  | "indice_uv"
  | "indice_uv_ceu_limpo"
  | "neblina_pct";

export type VariavelPrevisaoSanitizavel =
  | VariavelPrevisaoFloatPublica
  | "codigo_wmo";

/** Resumo agregado por `(fonteId, variavel)` de anomalias físicas grosseiras descartadas. */
export interface ResumoAnomaliaFisica {
  fonteId: string;
  variavel: VariavelPrevisaoSanitizavel;
  ocorrencias: number;
  menorValor: number;
  maiorValor: number;
  picosAmostra: string[];
}

export interface ContextoSanitizacaoFisica {
  acumulador?: AcumuladorAnomaliasFisicas;
  fonteId: string;
  picoId?: string;
}

const LIMITE_AMOSTRA_PICOS_ANOMALIA = 10;

interface RegistroAnomaliaMutavel {
  fonteId: string;
  variavel: VariavelPrevisaoSanitizavel;
  ocorrencias: number;
  menorValor: number;
  maiorValor: number;
  picos: Set<string>;
}

/**
 * Acumulador puro em memória que deduplica anomalias físicas grosseiras por `(fonteId, variavel)`
 * durante um ciclo de montagem, evitando múltiplos alertas no Sentry para o mesmo modelo.
 */
export class AcumuladorAnomaliasFisicas {
  private readonly registros = new Map<string, RegistroAnomaliaMutavel>();

  public registrar(
    fonteId: string,
    variavel: VariavelPrevisaoSanitizavel,
    valor: number,
    picoId?: string,
  ): void {
    const chave = `${fonteId}::${variavel}`;
    const existente = this.registros.get(chave);
    if (!existente) {
      const picos = new Set<string>();
      if (picoId) picos.add(picoId);
      this.registros.set(chave, {
        fonteId,
        variavel,
        ocorrencias: 1,
        menorValor: valor,
        maiorValor: valor,
        picos,
      });
      return;
    }
    existente.ocorrencias++;
    if (valor < existente.menorValor) existente.menorValor = valor;
    if (valor > existente.maiorValor) existente.maiorValor = valor;
    if (picoId) existente.picos.add(picoId);
  }

  public listarResumos(): ResumoAnomaliaFisica[] {
    return Array.from(this.registros.values())
      .sort((a, b) =>
        a.fonteId.localeCompare(b.fonteId) ||
        a.variavel.localeCompare(b.variavel)
      )
      .map((reg) => ({
        fonteId: reg.fonteId,
        variavel: reg.variavel,
        ocorrencias: reg.ocorrencias,
        menorValor: reg.menorValor,
        maiorValor: reg.maiorValor,
        picosAmostra: Array.from(reg.picos)
          .sort()
          .slice(0, LIMITE_AMOSTRA_PICOS_ANOMALIA),
      }));
  }
}

type RegraSanitizacaoFloat =
  | { tipo: "livre" }
  | { tipo: "nao_negativo"; toleranciaNegativa: number }
  | { tipo: "percentual"; tolerancia: number }
  | { tipo: "angulo" };

const REGRAS_FLOAT_PUBLICAS: Readonly<
  Record<VariavelPrevisaoFloatPublica, RegraSanitizacaoFloat>
> = {
  temp_c: { tipo: "livre" },
  ponto_orvalho_c: { tipo: "livre" },
  chuva_mm: { tipo: "nao_negativo", toleranciaNegativa: 0.5 },
  vento_kmh: { tipo: "nao_negativo", toleranciaNegativa: 1.0 },
  rajada_kmh: { tipo: "nao_negativo", toleranciaNegativa: 1.0 },
  radiacao_solar_wm2: { tipo: "nao_negativo", toleranciaNegativa: 5.0 },
  indice_uv: { tipo: "nao_negativo", toleranciaNegativa: 0.5 },
  indice_uv_ceu_limpo: { tipo: "nao_negativo", toleranciaNegativa: 0.5 },
  umidade_pct: { tipo: "percentual", tolerancia: 2.0 },
  prob_chuva_pct: { tipo: "percentual", tolerancia: 2.0 },
  neblina_pct: { tipo: "percentual", tolerancia: 2.0 },
  vento_dir_graus: { tipo: "angulo" },
};

const VARIAVEIS_FLOAT_PUBLICAS: ReadonlyArray<VariavelPrevisaoFloatPublica> = [
  "temp_c",
  "ponto_orvalho_c",
  "umidade_pct",
  "chuva_mm",
  "prob_chuva_pct",
  "vento_kmh",
  "rajada_kmh",
  "vento_dir_graus",
  "radiacao_solar_wm2",
  "indice_uv",
  "indice_uv_ceu_limpo",
  "neblina_pct",
];

function normalizarZeroPositivo(valor: number): number {
  return valor === 0 ? 0 : valor;
}

function sanitizarValorFloat(
  variavel: VariavelPrevisaoFloatPublica,
  valor: number | null | undefined,
  contexto?: ContextoSanitizacaoFisica,
): number | null {
  if (typeof valor !== "number" || !Number.isFinite(valor)) return null;
  const regra = REGRAS_FLOAT_PUBLICAS[variavel];

  if (regra.tipo === "livre") {
    return normalizarZeroPositivo(valor);
  }
  if (regra.tipo === "nao_negativo") {
    if (valor >= 0) return normalizarZeroPositivo(valor);
    if (valor >= -regra.toleranciaNegativa) return 0;
    contexto?.acumulador?.registrar(
      contexto.fonteId,
      variavel,
      valor,
      contexto.picoId,
    );
    return null;
  }
  if (regra.tipo === "percentual") {
    if (valor >= 0 && valor <= 100) return normalizarZeroPositivo(valor);
    if (valor >= -regra.tolerancia && valor < 0) return 0;
    if (valor > 100 && valor <= 100 + regra.tolerancia) return 100;
    contexto?.acumulador?.registrar(
      contexto.fonteId,
      variavel,
      valor,
      contexto.picoId,
    );
    return null;
  }

  // Direção angular do vento: preserva [0, 360] (incluindo 360° = Norte) e normaliza [-360, 720]
  if (valor >= 0 && valor <= 360) return normalizarZeroPositivo(valor);
  if (valor >= -360 && valor <= 720) {
    return normalizarZeroPositivo(((valor % 360) + 360) % 360);
  }
  contexto?.acumulador?.registrar(
    contexto.fonteId,
    variavel,
    valor,
    contexto.picoId,
  );
  return null;
}

/** Sanitiza um único valor horário de precipitação (`mm`), separando ruído `[-0.5, 0)` de valor grosseiro `< -0.5`. */
export function sanitizarValorChuvaMm(
  valor: number | null | undefined,
  contexto?: ContextoSanitizacaoFisica,
): number | null {
  return sanitizarValorFloat("chuva_mm", valor, contexto);
}

/** Sanitiza e recorta até `limite` um vetor float público sem mutar o array de entrada. */
export function sanitizarVetorFloatPublico(
  variavel: VariavelPrevisaoFloatPublica,
  vetor: ReadonlyArray<number | null> | undefined,
  limite: number,
  contexto?: ContextoSanitizacaoFisica,
): (number | null)[] | undefined {
  if (!vetor || vetor.length === 0) return undefined;
  return vetor
    .slice(0, limite)
    .map((v) => sanitizarValorFloat(variavel, v, contexto));
}

/** Sanitiza e recorta até `limite` o vetor `codigo_wmo` (`0..99` válido; `-1` ausência; demais viram ausência + alerta). */
export function sanitizarVetorWmoPublico(
  vetor: ReadonlyArray<number | null> | undefined,
  limite: number,
  contexto?: ContextoSanitizacaoFisica,
): (number | null)[] | undefined {
  if (!vetor || vetor.length === 0) return undefined;
  return vetor.slice(0, limite).map((v) => {
    if (typeof v !== "number" || !Number.isFinite(v)) return null;
    const inteiro = Math.trunc(v);
    if (inteiro >= 0 && inteiro <= 99) return inteiro;
    if (inteiro === -1) return null;
    contexto?.acumulador?.registrar(
      contexto.fonteId,
      "codigo_wmo",
      inteiro,
      contexto.picoId,
    );
    return null;
  });
}

/**
 * Cria uma cópia recortada até `limite` e fisicamente sanitizada de uma série pública,
 * mantendo apenas os 13 vetores suportados pelo contrato público sem mutar a série original do Data Lake.
 */
export function sanitizarSerieParaFronteiraPublica(
  serie: SeriePrevisaoHistoricoR2,
  limite: number,
  contexto?: { acumulador?: AcumuladorAnomaliasFisicas; picoId?: string },
): SeriePrevisaoHistoricoR2 {
  const horizonte = Math.min(limite, serie.horizonte_horas);
  const ctx: ContextoSanitizacaoFisica = {
    acumulador: contexto?.acumulador,
    fonteId: serie.fonte_id,
    picoId: contexto?.picoId,
  };
  const saida: SeriePrevisaoHistoricoR2 = {
    fonte_id: serie.fonte_id,
    nome_fonte: serie.nome_fonte,
    coletado_em: serie.coletado_em,
    rodada_modelo_utc: serie.rodada_modelo_utc,
    inicio_utc: serie.inicio_utc,
    passo_horas: serie.passo_horas,
    horizonte_horas: horizonte,
    resolucao_nativa_horas: serie.resolucao_nativa_horas,
  };

  for (const chave of VARIAVEIS_FLOAT_PUBLICAS) {
    const vetor = serie[chave];
    if (Array.isArray(vetor)) {
      const sanitizado = sanitizarVetorFloatPublico(chave, vetor, horizonte, ctx);
      if (sanitizado) {
        (saida as unknown as Record<string, unknown>)[chave] = sanitizado;
      }
    }
  }

  if (Array.isArray(serie.codigo_wmo)) {
    const wmoSanitizado = sanitizarVetorWmoPublico(
      serie.codigo_wmo,
      horizonte,
      ctx,
    );
    if (wmoSanitizado) {
      saida.codigo_wmo = wmoSanitizado;
    }
  }

  return saida;
}
