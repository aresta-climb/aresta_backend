// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals } from "@std/assert";
import {
  atualizarBackoffAposFalha,
  calcularSlotAtual,
  FONTES_CLIMA_REGISTRADAS,
  GuardaOrcamentoExecucao,
  limparBackoffFonte,
  obterDefinicaoFonte,
  selecionarFontesParaTick,
  type BackoffFonte,
} from "./registro_fontes_clima.ts";

Deno.test("registro_fontes_clima: declara exatamente as 12 fontes canônicas nas 4 categorias com metadados corretos", () => {
  assertEquals(FONTES_CLIMA_REGISTRADAS.length, 12);
  const categorias = new Set(FONTES_CLIMA_REGISTRADAS.map((f) => f.categoria));
  assertEquals(categorias, new Set([
    "MEDICAO_TEMPO_REAL",
    "MEDICAO_COM_ATRASO",
    "PREVISAO",
    "ALERTA_OFICIAL",
  ]));
  assertEquals(obterDefinicaoFonte("open_meteo_ecmwf_ifs")?.resolucaoNativaHoras, 3);
  assertEquals(obterDefinicaoFonte("open_meteo_ecmwf_aifs")?.resolucaoNativaHoras, 6);
  assertEquals(obterDefinicaoFonte("open_meteo_gfs")?.resolucaoNativaHoras, 1);
  assertEquals(obterDefinicaoFonte("open_meteo_gem")?.cicloMinutos, 718);
  assertEquals(obterDefinicaoFonte("inmet_avisos")?.cicloMinutos, 28);
  assertEquals(obterDefinicaoFonte("nasa_firms_inpe")?.cicloMinutos, 58);
  assertEquals(obterDefinicaoFonte("inexistente"), undefined);
});

Deno.test("registro_fontes_clima: escalona fontes de previsão por slot, limita cold-start a 2 previsões/tick e respeita backoff exponencial", () => {
  assertEquals(calcularSlotAtual(new Date("2026-12-19T12:03:00Z")), 0);
  assertEquals(calcularSlotAtual(new Date("2026-12-19T12:23:00Z")), 2);
  assertEquals(calcularSlotAtual(new Date("2026-12-19T12:53:00Z")), 5);

  // Cold-start (estado vazio): executa tempo real, pardig, inmet e no máximo 2 fontes de previsão
  const agoraCold = new Date("2026-12-19T12:03:00Z");
  const planoCold = selecionarFontesParaTick({
    agora: agoraCold,
    ultimaAtualizacaoPorFonte: {},
    backoffPorFonte: {},
  });
  assert(planoCold.executar.includes("cemaden"));
  assert(planoCold.executar.includes("rainviewer"));
  assert(planoCold.executar.includes("pardig"));
  assert(planoCold.executar.includes("inmet_avisos"));
  const previsoesCold = planoCold.executar.filter(
    (id) => obterDefinicaoFonte(id)?.categoria === "PREVISAO",
  );
  assertEquals(previsoesCold.length, 2);
  assertEquals(previsoesCold[0], "open_meteo_ecmwf_ifs"); // slot preferencial 0 priorizado

  // Regime estacionário no slot 2 (:23): apenas open_meteo_gfs vencido roda;
  // nasa_firms_inpe (vencido 60m mas preferencial slot 1) e open_meteo_icon (vencido 360m mas preferencial slot 3) aguardam seu slot
  const agoraSlot2 = new Date("2026-12-19T18:23:00Z");
  const ultimaEstacionario: Record<string, string> = {
    cemaden: "2026-12-19T18:13:00Z",
    rainviewer: "2026-12-19T18:13:00Z",
    nasa_firms_inpe: "2026-12-19T17:23:00Z", // 60 min >= 58 min, mas fora do slot 1 e < 58+60 min -> aguarda slot 1
    inmet_avisos: "2026-12-19T18:03:00Z",
    open_meteo_ecmwf_ifs: "2026-12-19T18:03:00Z",
    open_meteo_ecmwf_aifs: "2026-12-19T18:13:00Z",
    open_meteo_gfs: "2026-12-19T12:23:00Z", // 360 min >= 358 min -> vencida no slot 2
    open_meteo_icon: "2026-12-19T12:23:00Z", // 360 min >= 358 min, fora do slot 3 e < 358+60 min -> aguarda slot 3
    open_meteo_ukmo: "2026-12-19T15:43:00Z",
    met_norway: "2026-12-19T15:53:00Z",
    open_meteo_gem: "2026-12-19T12:43:00Z",
  };
  const planoSlot2 = selecionarFontesParaTick({
    agora: agoraSlot2,
    ultimaAtualizacaoPorFonte: ultimaEstacionario,
    backoffPorFonte: {},
  });
  assert(planoSlot2.executar.includes("open_meteo_gfs"));
  assert(!planoSlot2.executar.includes("nasa_firms_inpe")); // só 10 min desde 18:13 (< 58 min)
  assert(!planoSlot2.executar.includes("inmet_avisos")); // só 20 min desde 18:03 (< 28 min)
  assert(!planoSlot2.executar.includes("open_meteo_ecmwf_ifs"));

  // Backoff exponencial: 10m -> 20m -> 40m -> 60m (teto)
  let backoffs: Record<string, BackoffFonte> = {};
  backoffs = atualizarBackoffAposFalha(backoffs, "open_meteo_gfs", agoraSlot2, "HTTP 429");
  assertEquals(backoffs.open_meteo_gfs.falhas_consecutivas, 1);
  assertEquals(backoffs.open_meteo_gfs.proximo_retry_em, "2026-12-19T18:33:00.000Z");

  backoffs = atualizarBackoffAposFalha(backoffs, "open_meteo_gfs", agoraSlot2, "HTTP 429");
  assertEquals(backoffs.open_meteo_gfs.proximo_retry_em, "2026-12-19T18:43:00.000Z");

  backoffs = atualizarBackoffAposFalha(backoffs, "open_meteo_gfs", agoraSlot2, "HTTP 429");
  assertEquals(backoffs.open_meteo_gfs.proximo_retry_em, "2026-12-19T19:03:00.000Z");

  backoffs = atualizarBackoffAposFalha(backoffs, "open_meteo_gfs", agoraSlot2, "HTTP 429");
  assertEquals(backoffs.open_meteo_gfs.proximo_retry_em, "2026-12-19T19:23:00.000Z"); // teto 60m

  const planoEmBackoff = selecionarFontesParaTick({
    agora: new Date("2026-12-19T18:53:00Z"),
    ultimaAtualizacaoPorFonte: ultimaEstacionario,
    backoffPorFonte: backoffs,
  });
  assert(planoEmBackoff.puladasPorBackoff.includes("open_meteo_gfs"));
  assert(!planoEmBackoff.executar.includes("open_meteo_gfs"));

  const limpo = limparBackoffFonte(backoffs, "open_meteo_gfs");
  assertEquals(limpo.open_meteo_gfs, undefined);
});

Deno.test("registro_fontes_clima: GuardaOrcamentoExecucao sinaliza estouro preventivo antes do hard-kill", () => {
  let relogioMs = 1000;
  const guarda = new GuardaOrcamentoExecucao({
    limiteWallClockMs: 5000,
    agoraMs: () => relogioMs,
  });
  assertEquals(guarda.possuiOrcamento(), true);
  assertEquals(guarda.decorridoMs(), 0);
  relogioMs = 5999;
  assertEquals(guarda.possuiOrcamento(), true);
  relogioMs = 6000;
  assertEquals(guarda.possuiOrcamento(), false);
  assertEquals(guarda.estourou(), true);
});
