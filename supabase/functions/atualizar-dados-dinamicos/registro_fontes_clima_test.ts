// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals } from "@std/assert";
import {
  atualizarBackoffAposFalha,
  calcularSlotAtual,
  ehFontePublicaDinamica,
  FONTES_CLIMA_REGISTRADAS,
  GuardaOrcamentoExecucao,
  limparBackoffFonte,
  obterDefinicaoFonte,
  selecionarFontesParaTick,
  type BackoffFonte,
} from "./registro_fontes_clima.ts";

Deno.test("registro_fontes_clima: declara exatamente as 13 fontes canônicas com exposição e horizontes máximos corretos", () => {
  assertEquals(FONTES_CLIMA_REGISTRADAS.length, 13);
  const categorias = new Set(FONTES_CLIMA_REGISTRADAS.map((f) => f.categoria));
  assertEquals(categorias, new Set([
    "MEDICAO_TEMPO_REAL",
    "MEDICAO_COM_ATRASO",
    "PREVISAO",
    "ALERTA_OFICIAL",
  ]));
  assertEquals(obterDefinicaoFonte("open_meteo_ecmwf_ifs")?.resolucaoNativaHoras, 3);
  assertEquals(obterDefinicaoFonte("open_meteo_ecmwf_ifs")?.horizonteHoras, 120);
  assertEquals(obterDefinicaoFonte("open_meteo_ecmwf_ifs")?.modeloOpenMeteo, "ecmwf_ifs");
  assertEquals(obterDefinicaoFonte("open_meteo_ecmwf_ifs")?.nomeFonte, "ECMWF IFS 9 km");
  assertEquals(obterDefinicaoFonte("open_meteo_ecmwf_ifs")?.gradeDeduplicacaoGraus, 0.09);
  assertEquals(obterDefinicaoFonte("open_meteo_ukmo")?.gradeDeduplicacaoGraus, 0.09);
  assertEquals(obterDefinicaoFonte("met_norway")?.gradeDeduplicacaoGraus, 0.09);
  assertEquals(obterDefinicaoFonte("weathernext_3")?.gradeDeduplicacaoGraus, 0.1);
  assertEquals(obterDefinicaoFonte("open_meteo_icon")?.gradeDeduplicacaoGraus, 0.125);
  assertEquals(obterDefinicaoFonte("open_meteo_gfs")?.gradeDeduplicacaoGraus, 0.125);
  assertEquals(obterDefinicaoFonte("open_meteo_gem")?.gradeDeduplicacaoGraus, 0.15);
  assertEquals(obterDefinicaoFonte("open_meteo_ecmwf_aifs")?.gradeDeduplicacaoGraus, 0.25);
  assertEquals(obterDefinicaoFonte("open_meteo_ecmwf_aifs")?.resolucaoNativaHoras, 6);
  assertEquals(obterDefinicaoFonte("open_meteo_ecmwf_aifs")?.horizonteHoras, 120);
  assertEquals(obterDefinicaoFonte("open_meteo_gfs")?.resolucaoNativaHoras, 1);
  assertEquals(obterDefinicaoFonte("open_meteo_gfs")?.horizonteHoras, 120);
  assertEquals(obterDefinicaoFonte("open_meteo_icon")?.horizonteHoras, 120);
  assertEquals(obterDefinicaoFonte("open_meteo_ukmo")?.horizonteHoras, 120);
  assertEquals(obterDefinicaoFonte("open_meteo_gem")?.cicloMinutos, 718);
  assertEquals(obterDefinicaoFonte("open_meteo_gem")?.slotPreferencial, 5);
  assertEquals(obterDefinicaoFonte("open_meteo_gem")?.horizonteHoras, 120);
  assertEquals(obterDefinicaoFonte("inmet_avisos")?.cicloMinutos, 28);
  assertEquals(obterDefinicaoFonte("nasa_firms_inpe")?.cicloMinutos, 58);

  const wn = obterDefinicaoFonte("weathernext_3");
  assertEquals(wn?.categoria, "PREVISAO");
  assertEquals(wn?.exposicao, "PRIVADO_DATALAKE");
  assertEquals(wn?.cicloMinutos, 0);
  assertEquals(wn?.resolucaoNativaHoras, 1);
  assertEquals(wn?.slotPreferencial, null);
  assertEquals(ehFontePublicaDinamica("weathernext_3"), false);
  assertEquals(ehFontePublicaDinamica("open_meteo_gfs"), true);
  assertEquals(ehFontePublicaDinamica("met_norway"), true);
  assertEquals(ehFontePublicaDinamica("inexistente"), false);
  assertEquals(obterDefinicaoFonte("inexistente"), undefined);
});

Deno.test("registro_fontes_clima: escalona fontes de previsão por slot, limita cold-start a 2 previsões/tick e respeita backoff exponencial", () => {
  assertEquals(calcularSlotAtual(new Date("2026-12-19T12:03:00Z")), 0);
  assertEquals(calcularSlotAtual(new Date("2026-12-19T12:23:00Z")), 2);
  assertEquals(calcularSlotAtual(new Date("2026-12-19T12:53:00Z")), 5);

  // Cold-start (estado vazio): executa tempo real, pardig, inmet e no máximo 2 previsões (sendo no máximo 1 Open-Meteo + met_norway)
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
  assert(planoCold.executar.includes("weathernext_3"));
  const previsoesPublicasCold = planoCold.executar.filter(
    (id) =>
      obterDefinicaoFonte(id)?.categoria === "PREVISAO" &&
      ehFontePublicaDinamica(id),
  );
  assertEquals(previsoesPublicasCold, ["open_meteo_ecmwf_ifs", "met_norway"]);

  // Backoff ativo em weathernext_3 impede sua inclusão sem afetar as demais fontes
  const planoComBackoffWn = selecionarFontesParaTick({
    agora: agoraCold,
    ultimaAtualizacaoPorFonte: {},
    backoffPorFonte: atualizarBackoffAposFalha({}, "weathernext_3", agoraCold, "HTTP 503"),
  });
  assert(planoComBackoffWn.puladasPorBackoff.includes("weathernext_3"));
  assert(!planoComBackoffWn.executar.includes("weathernext_3"));

  // Mesmo quando apenas fontes Open-Meteo estão vencidas (met_norway fresco), executa no máximo 1 Open-Meteo por tick
  const planoApenasOpenMeteo = selecionarFontesParaTick({
    agora: new Date("2026-12-19T12:43:00Z"), // slot 4
    ultimaAtualizacaoPorFonte: {
      met_norway: "2026-12-19T12:00:00Z",
    },
    backoffPorFonte: {},
  });
  const openMeteoExecutadas = planoApenasOpenMeteo.executar.filter((id) =>
    Boolean(obterDefinicaoFonte(id)?.modeloOpenMeteo)
  );
  assertEquals(openMeteoExecutadas, ["open_meteo_ukmo"]);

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

  // Backoff exponencial anti-drift: 9m -> 19m -> 39m -> 59m (alinha aos ticks de 10 min)
  let backoffs: Record<string, BackoffFonte> = {};
  backoffs = atualizarBackoffAposFalha(backoffs, "open_meteo_gfs", agoraSlot2, "HTTP 429");
  assertEquals(backoffs.open_meteo_gfs.falhas_consecutivas, 1);
  assertEquals(backoffs.open_meteo_gfs.proximo_retry_em, "2026-12-19T18:32:00.000Z");

  backoffs = atualizarBackoffAposFalha(backoffs, "open_meteo_gfs", agoraSlot2, "HTTP 429");
  assertEquals(backoffs.open_meteo_gfs.proximo_retry_em, "2026-12-19T18:42:00.000Z");

  backoffs = atualizarBackoffAposFalha(backoffs, "open_meteo_gfs", agoraSlot2, "HTTP 429");
  assertEquals(backoffs.open_meteo_gfs.proximo_retry_em, "2026-12-19T19:02:00.000Z");

  backoffs = atualizarBackoffAposFalha(backoffs, "open_meteo_gfs", agoraSlot2, "HTTP 429");
  assertEquals(backoffs.open_meteo_gfs.proximo_retry_em, "2026-12-19T19:22:00.000Z"); // teto anti-drift 59m

  // Retry-After maior que o backoff base é respeitado até o teto de 60 min
  const backoffRetryAfter = atualizarBackoffAposFalha(
    {},
    "open_meteo_ukmo",
    agoraSlot2,
    "HTTP 429",
    { retryAfterSegundos: 1500 },
  );
  assertEquals(
    backoffRetryAfter.open_meteo_ukmo.proximo_retry_em,
    "2026-12-19T18:48:00.000Z", // +25 min
  );
  const backoffRetryAfterTeto = atualizarBackoffAposFalha(
    {},
    "open_meteo_ukmo",
    agoraSlot2,
    "HTTP 429",
    { retryAfterSegundos: 9999 },
  );
  assertEquals(
    backoffRetryAfterTeto.open_meteo_ukmo.proximo_retry_em,
    "2026-12-19T19:23:00.000Z", // teto 60 min
  );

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

Deno.test("registro_fontes_clima: GuardaOrcamentoExecucao sinaliza estouro preventivo por wall-clock ou CPU antes do hard-kill", () => {
  let relogioMs = 1000;
  let cpuMs = 100;
  const guarda = new GuardaOrcamentoExecucao({
    limiteWallClockMs: 5000,
    limiteCpuMs: 1400,
    agoraMs: () => relogioMs,
    lerCpuMs: () => cpuMs,
  });
  assertEquals(guarda.possuiOrcamento(), true);
  assertEquals(guarda.decorridoMs(), 0);
  assertEquals(guarda.cpuDecorridaMs(), 0);
  assertEquals(guarda.motivoEstouro(), null);

  relogioMs = 5999;
  cpuMs = 1499;
  assertEquals(guarda.possuiOrcamento(), true);

  relogioMs = 6000;
  assertEquals(guarda.possuiOrcamento(), false);
  assertEquals(guarda.estourou(), true);
  assertEquals(guarda.motivoEstouro(), "wall_clock");

  // Estouro por CPU antes de atingir wall-clock
  let cpuMs2 = 50;
  const guardaCpu = new GuardaOrcamentoExecucao({
    limiteWallClockMs: 90_000,
    limiteCpuMs: 1400,
    agoraMs: () => 1000,
    lerCpuMs: () => cpuMs2,
  });
  assertEquals(guardaCpu.possuiOrcamento(), true);
  cpuMs2 = 1450;
  assertEquals(guardaCpu.possuiOrcamento(), false);
  assertEquals(guardaCpu.cpuDecorridaMs(), 1400);
  assertEquals(guardaCpu.motivoEstouro(), "cpu");
});

Deno.test("registro_fontes_clima: fontesEmContinuacao permite concluir lotes pendentes de met_norway fora do slot preferencial junto com Open-Meteo", () => {
  const agoraSlot0 = new Date("2026-12-27T12:03:00Z"); // slot 0 (ecmwf_ifs), met_norway é slot 5
  const planoSemCont = selecionarFontesParaTick({
    agora: agoraSlot0,
    ultimaAtualizacaoPorFonte: {
      open_meteo_ecmwf_ifs: "2026-12-27T06:00:00Z",
      open_meteo_ecmwf_aifs: "2026-12-27T11:00:00Z",
      open_meteo_gfs: "2026-12-27T11:00:00Z",
      open_meteo_icon: "2026-12-27T11:00:00Z",
      open_meteo_ukmo: "2026-12-27T11:00:00Z",
      open_meteo_gem: "2026-12-27T11:00:00Z",
      met_norway: "2026-12-27T06:00:00Z", // 363 min (>= 358, < 418 atraso severo)
    },
    backoffPorFonte: {},
  });
  assertEquals(planoSemCont.executar.includes("open_meteo_ecmwf_ifs"), true);
  assertEquals(planoSemCont.executar.includes("met_norway"), false);

  const planoComCont = selecionarFontesParaTick({
    agora: agoraSlot0,
    ultimaAtualizacaoPorFonte: {
      open_meteo_ecmwf_ifs: "2026-12-27T06:00:00Z",
      open_meteo_ecmwf_aifs: "2026-12-27T11:00:00Z",
      open_meteo_gfs: "2026-12-27T11:00:00Z",
      open_meteo_icon: "2026-12-27T11:00:00Z",
      open_meteo_ukmo: "2026-12-27T11:00:00Z",
      open_meteo_gem: "2026-12-27T11:00:00Z",
      met_norway: "2026-12-27T06:00:00Z",
    },
    backoffPorFonte: {},
    fontesEmContinuacao: new Set(["met_norway"]),
  });
  assertEquals(planoComCont.executar.includes("open_meteo_ecmwf_ifs"), true);
  assertEquals(planoComCont.executar.includes("met_norway"), true);
});
