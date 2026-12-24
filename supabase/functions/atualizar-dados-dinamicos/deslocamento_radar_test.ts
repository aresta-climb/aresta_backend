// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import assert from "node:assert/strict";
import test from "node:test";
import { medirDeslocamentoCelula } from "./deslocamento_radar.ts";

const LINHAS = 40;
const COLUNAS = 40;
const PASSO = 0.075;
const LAT_REFERENCIA = -19.5;

/** Campo sintético com uma célula gaussiana centrada em `(rc, cc)` (linhas crescem para o norte). */
function campoComCelula(rc: number, cc: number, pico = 6): number[][] {
  return Array.from(
    { length: LINHAS },
    (_, r) =>
      Array.from({ length: COLUNAS }, (_, c) => {
        const d2 = (r - rc) ** 2 + (c - cc) ** 2;
        const v = pico * Math.exp(-d2 / 8);
        return v >= 0.6 ? v : 0;
      }),
  );
}

function mascaraChuvosa(campo: number[][]): Array<[number, number]> {
  const pontos: Array<[number, number]> = [];
  campo.forEach((linha, r) =>
    linha.forEach((v, c) => {
      if (v > 0) pontos.push([r, c]);
    })
  );
  return pontos;
}

test("deslocamento_radar: mede rumo e velocidade de uma célula deslocada entre quadros com refinamento subcélula", () => {
  const anterior = campoComCelula(18, 18);
  const atual = campoComCelula(20, 21);

  const resultado = medirDeslocamentoCelula({
    campoAtual: atual,
    campoAnterior: anterior,
    mascara: mascaraChuvosa(atual),
    passoLatGraus: PASSO,
    passoLonGraus: PASSO,
    latReferencia: LAT_REFERENCIA,
    intervaloMinutos: 20,
  });

  const dyKm = 2 * PASSO * 111.32;
  const dxKm = 3 * PASSO * 111.32 * Math.cos((LAT_REFERENCIA * Math.PI) / 180);
  const velocidadeEsperada = Math.hypot(dxKm, dyKm) * 3;
  const rumoEsperado = (Math.atan2(dxKm, dyKm) * 180) / Math.PI;

  assert.equal(resultado.fonte, "radar");
  assert.ok(
    Math.abs(resultado.velocidadeKmh - velocidadeEsperada) /
        velocidadeEsperada < 0.1,
    `velocidade ${resultado.velocidadeKmh} distante de ${velocidadeEsperada}`,
  );
  assert.ok(
    Math.abs(resultado.rumoGraus - rumoEsperado) < 5,
    `rumo ${resultado.rumoGraus} distante de ${rumoEsperado}`,
  );
});

test("deslocamento_radar: célula parada entre quadros é medida pelo radar com velocidade nula", () => {
  const campo = campoComCelula(20, 20);
  const resultado = medirDeslocamentoCelula({
    campoAtual: campo,
    campoAnterior: campo,
    mascara: mascaraChuvosa(campo),
    passoLatGraus: PASSO,
    passoLonGraus: PASSO,
    latReferencia: LAT_REFERENCIA,
    intervaloMinutos: 20,
  });
  assert.deepEqual(resultado, {
    fonte: "radar",
    rumoGraus: 0,
    velocidadeKmh: 0,
  });
});

test("deslocamento_radar: sem chuva no quadro anterior o deslocamento fica indisponível", () => {
  const atual = campoComCelula(20, 20);
  const vazio = campoComCelula(-100, -100);
  const resultado = medirDeslocamentoCelula({
    campoAtual: atual,
    campoAnterior: vazio,
    mascara: mascaraChuvosa(atual),
    passoLatGraus: PASSO,
    passoLonGraus: PASSO,
    latReferencia: LAT_REFERENCIA,
    intervaloMinutos: 20,
  });
  assert.deepEqual(resultado, {
    fonte: "indisponivel",
    rumoGraus: 0,
    velocidadeKmh: 0,
  });
});

test("deslocamento_radar: célula com menos de 4 pontos chuvosos fica indisponível", () => {
  const atual = campoComCelula(20, 20);
  const resultado = medirDeslocamentoCelula({
    campoAtual: atual,
    campoAnterior: atual,
    mascara: [[20, 20], [20, 21], [21, 20]],
    passoLatGraus: PASSO,
    passoLonGraus: PASSO,
    latReferencia: LAT_REFERENCIA,
    intervaloMinutos: 20,
  });
  assert.equal(resultado.fonte, "indisponivel");
});

test("deslocamento_radar: correspondência na borda da janela de busca é ambígua e fica indisponível", () => {
  const anterior = campoComCelula(8, 8);
  const atual = campoComCelula(20, 20);
  const resultado = medirDeslocamentoCelula({
    campoAtual: atual,
    campoAnterior: anterior,
    mascara: mascaraChuvosa(atual),
    passoLatGraus: PASSO,
    passoLonGraus: PASSO,
    latReferencia: LAT_REFERENCIA,
    intervaloMinutos: 20,
    deslocamentoMaximoKm: 25,
  });
  assert.equal(resultado.fonte, "indisponivel");
});

test("deslocamento_radar: intervalo entre quadros não positivo torna a medição indisponível", () => {
  const campo = campoComCelula(20, 20);
  const resultado = medirDeslocamentoCelula({
    campoAtual: campo,
    campoAnterior: campo,
    mascara: mascaraChuvosa(campo),
    passoLatGraus: PASSO,
    passoLonGraus: PASSO,
    latReferencia: LAT_REFERENCIA,
    intervaloMinutos: 0,
  });
  assert.equal(resultado.fonte, "indisponivel");
});
