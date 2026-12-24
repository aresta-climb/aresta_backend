// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Medição do deslocamento de células de chuva entre dois quadros do radar Doppler (PEA-0015).
 *
 * Busca o deslocamento inteiro que maximiza a similaridade (cosseno) entre o campo atual dentro
 * da célula e o campo anterior deslocado, refinando o pico por interpolação parabólica. Quando a
 * medição não é confiável, retorna `indisponivel` com rumo e velocidade `0` — nunca infere direção.
 */

import { arredondar } from "./geometria_contornos.ts";

const KM_POR_GRAU = 111.32;

export interface EntradaDeslocamentoCelula {
  /** Campo de radar puro (`mm/h`) do quadro atual; linhas crescem para o norte e colunas para leste. */
  campoAtual: ReadonlyArray<ReadonlyArray<number>>;
  /** Campo de radar puro (`mm/h`) do quadro anterior, na mesma grade. */
  campoAnterior: ReadonlyArray<ReadonlyArray<number>>;
  /** Pontos `[linha, coluna]` da grade pertencentes à célula no quadro atual. */
  mascara: ReadonlyArray<readonly [number, number]>;
  passoLatGraus: number;
  passoLonGraus: number;
  latReferencia: number;
  /** Intervalo real entre os quadros, em minutos. */
  intervaloMinutos: number;
  /** Deslocamento máximo plausível no intervalo (padrão `40 km`). */
  deslocamentoMaximoKm?: number;
  /** Similaridade mínima aceita no pico (padrão `0,5`). */
  correlacaoMinima?: number;
  /** Quantidade mínima de pontos chuvosos na célula (padrão `4`). */
  minimoPontosChuvosos?: number;
}

export interface DeslocamentoMedido {
  fonte: "radar" | "indisponivel";
  /** Graus a partir do norte, no sentido para onde a célula se move. */
  rumoGraus: number;
  velocidadeKmh: number;
}

const INDISPONIVEL: DeslocamentoMedido = {
  fonte: "indisponivel",
  rumoGraus: 0,
  velocidadeKmh: 0,
};

/** Mede o deslocamento de uma célula de chuva entre o quadro anterior e o atual. */
export function medirDeslocamentoCelula(
  entrada: EntradaDeslocamentoCelula,
): DeslocamentoMedido {
  const {
    campoAtual,
    campoAnterior,
    mascara,
    passoLatGraus,
    passoLonGraus,
    latReferencia,
    intervaloMinutos,
  } = entrada;
  const deslocamentoMaximoKm = entrada.deslocamentoMaximoKm ?? 40;
  const correlacaoMinima = entrada.correlacaoMinima ?? 0.5;
  const minimoPontos = entrada.minimoPontosChuvosos ?? 4;

  if (intervaloMinutos <= 0) return INDISPONIVEL;
  const chuvosos = mascara.filter(([r, c]) => (campoAtual[r]?.[c] ?? 0) > 0);
  if (chuvosos.length < minimoPontos) return INDISPONIVEL;

  const kmPorLinha = passoLatGraus * KM_POR_GRAU;
  const kmPorColuna = passoLonGraus * KM_POR_GRAU *
    Math.cos((latReferencia * Math.PI) / 180);
  const maxLinhas = Math.ceil(deslocamentoMaximoKm / kmPorLinha);
  const maxColunas = Math.ceil(deslocamentoMaximoKm / kmPorColuna);

  const lerAnterior = (r: number, c: number): number =>
    campoAnterior[r]?.[c] ?? 0;
  const normaAtual = Math.sqrt(
    chuvosos.reduce((s, [r, c]) => s + campoAtual[r][c] ** 2, 0),
  );

  const similaridade = (dr: number, dc: number): number => {
    let produto = 0;
    let normaAnterior2 = 0;
    for (const [r, c] of chuvosos) {
      const b = lerAnterior(r - dr, c - dc);
      produto += campoAtual[r][c] * b;
      normaAnterior2 += b * b;
    }
    return normaAnterior2 > 0
      ? produto / (normaAtual * Math.sqrt(normaAnterior2))
      : 0;
  };

  let melhor = { dr: 0, dc: 0, valor: -Infinity };
  for (let dr = -maxLinhas; dr <= maxLinhas; dr++) {
    for (let dc = -maxColunas; dc <= maxColunas; dc++) {
      const valor = similaridade(dr, dc);
      if (valor > melhor.valor) melhor = { dr, dc, valor };
    }
  }

  if (
    melhor.valor < correlacaoMinima ||
    Math.abs(melhor.dr) === maxLinhas ||
    Math.abs(melhor.dc) === maxColunas
  ) {
    return INDISPONIVEL;
  }

  const refinarParabolico = (antes: number, centro: number, depois: number) => {
    const denominador = antes - 2 * centro + depois;
    return denominador < 0
      ? Math.max(-0.5, Math.min(0.5, (antes - depois) / (2 * denominador)))
      : 0;
  };
  const drRefinado = melhor.dr + refinarParabolico(
    similaridade(melhor.dr - 1, melhor.dc),
    melhor.valor,
    similaridade(melhor.dr + 1, melhor.dc),
  );
  const dcRefinado = melhor.dc + refinarParabolico(
    similaridade(melhor.dr, melhor.dc - 1),
    melhor.valor,
    similaridade(melhor.dr, melhor.dc + 1),
  );

  const norteKm = drRefinado * kmPorLinha;
  const lesteKm = dcRefinado * kmPorColuna;
  const velocidadeKmh = arredondar(
    Math.hypot(norteKm, lesteKm) / (intervaloMinutos / 60),
    1,
  );
  if (velocidadeKmh < 1) {
    return { fonte: "radar", rumoGraus: 0, velocidadeKmh: 0 };
  }
  const rumoGraus = arredondar(
    ((Math.atan2(lesteKm, norteKm) * 180) / Math.PI + 360) % 360,
    1,
  );
  return { fonte: "radar", rumoGraus, velocidadeKmh };
}
