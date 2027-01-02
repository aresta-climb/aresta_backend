// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals } from "@std/assert";
import {
  atualizarBackoffAposFalha,
  type BackoffFonte,
  calcularSlotAtual,
  FONTES_CLIMA_REGISTRADAS,
  FONTES_MIGRADAS_PIPELINES,
  GuardaOrcamentoExecucao,
  limparBackoffFonte,
  obterDefinicaoFonte,
  selecionarFontesParaTick,
} from "./registro_fontes_clima.ts";

Deno.test("registro_fontes_clima: declara exclusivamente as 4 fontes de tempo real e alertas da Edge Function", () => {
  assertEquals(
    FONTES_CLIMA_REGISTRADAS.map((f) => f.fonteId),
    ["cemaden", "rainviewer", "nasa_firms_inpe", "inmet_avisos"],
  );
  assertEquals(obterDefinicaoFonte("cemaden")?.cicloMinutos, 9);
  assertEquals(obterDefinicaoFonte("rainviewer")?.cicloMinutos, 9);
  assertEquals(obterDefinicaoFonte("nasa_firms_inpe")?.cicloMinutos, 58);
  assertEquals(obterDefinicaoFonte("nasa_firms_inpe")?.slotPreferencial, 1);
  assertEquals(obterDefinicaoFonte("inmet_avisos")?.cicloMinutos, 28);

  // Fontes migradas para aresta_pipelines não constam no escalonador da Edge Function
  for (const migrada of FONTES_MIGRADAS_PIPELINES) {
    assertEquals(obterDefinicaoFonte(migrada), undefined);
  }
  assertEquals(obterDefinicaoFonte("inexistente"), undefined);
});

Deno.test("registro_fontes_clima: seleciona fontes por frescor, slot preferencial, atraso severo e backoff exponencial", () => {
  assertEquals(calcularSlotAtual(new Date("2026-12-19T12:03:00Z")), 0);
  assertEquals(calcularSlotAtual(new Date("2026-12-19T12:13:00Z")), 1);
  assertEquals(calcularSlotAtual(new Date("2026-12-19T12:53:00Z")), 5);

  // Cold-start executa todas as 4 fontes
  const agoraCold = new Date("2026-12-19T12:03:00Z");
  const planoCold = selecionarFontesParaTick({
    agora: agoraCold,
    ultimaAtualizacaoPorFonte: {},
    backoffPorFonte: {},
  });
  assertEquals(planoCold.executar, [
    "cemaden",
    "rainviewer",
    "nasa_firms_inpe",
    "inmet_avisos",
  ]);
  assertEquals(planoCold.puladasPorFrescor, []);
  assertEquals(planoCold.puladasPorBackoff, []);

  // Slot 2 (:23): cemaden e rainviewer vencidos (>= 9m); nasa_firms_inpe vencido (60m) mas fora do slot 1 e < 118m; inmet_avisos fresco (20m < 28m)
  const agoraSlot2 = new Date("2026-12-19T18:23:00Z");
  const planoSlot2 = selecionarFontesParaTick({
    agora: agoraSlot2,
    ultimaAtualizacaoPorFonte: {
      cemaden: "2026-12-19T18:13:00Z",
      rainviewer: "2026-12-19T18:13:00Z",
      nasa_firms_inpe: "2026-12-19T17:23:00Z",
      inmet_avisos: "2026-12-19T18:03:00Z",
    },
    backoffPorFonte: {},
  });
  assertEquals(planoSlot2.executar, ["cemaden", "rainviewer"]);
  assertEquals(planoSlot2.puladasPorFrescor, ["nasa_firms_inpe", "inmet_avisos"]);

  // Atraso severo (>= ciclo + 60m) dispara nasa_firms_inpe mesmo fora do slot 1
  const planoAtrasoSevero = selecionarFontesParaTick({
    agora: agoraSlot2,
    ultimaAtualizacaoPorFonte: {
      cemaden: "2026-12-19T18:20:00Z",
      rainviewer: "2026-12-19T18:20:00Z",
      nasa_firms_inpe: "2026-12-19T16:00:00Z",
      inmet_avisos: "2026-12-19T18:20:00Z",
    },
    backoffPorFonte: {},
  });
  assertEquals(planoAtrasoSevero.executar, ["nasa_firms_inpe"]);

  // Backoff exponencial anti-drift: 9m -> 19m -> 39m -> 59m
  let backoffs: Record<string, BackoffFonte> = {};
  backoffs = atualizarBackoffAposFalha(backoffs, "cemaden", agoraSlot2, new Error("timeout"));
  assertEquals(backoffs.cemaden.falhas_consecutivas, 1);
  assertEquals(backoffs.cemaden.proximo_retry_em, "2026-12-19T18:32:00.000Z");
  assertEquals(backoffs.cemaden.ultimo_erro, "timeout");

  backoffs = atualizarBackoffAposFalha(backoffs, "cemaden", agoraSlot2, "HTTP 503");
  assertEquals(backoffs.cemaden.proximo_retry_em, "2026-12-19T18:42:00.000Z");

  backoffs = atualizarBackoffAposFalha(backoffs, "cemaden", agoraSlot2, "HTTP 503");
  assertEquals(backoffs.cemaden.proximo_retry_em, "2026-12-19T19:02:00.000Z");

  backoffs = atualizarBackoffAposFalha(backoffs, "cemaden", agoraSlot2, "HTTP 503");
  assertEquals(backoffs.cemaden.proximo_retry_em, "2026-12-19T19:22:00.000Z");

  const planoBackoff = selecionarFontesParaTick({
    agora: new Date("2026-12-19T18:53:00Z"),
    ultimaAtualizacaoPorFonte: {},
    backoffPorFonte: backoffs,
  });
  assertEquals(planoBackoff.puladasPorBackoff, ["cemaden"]);
  assertEquals(planoBackoff.executar.includes("cemaden"), false);

  const limpo = limparBackoffFonte(backoffs, "cemaden");
  assertEquals(limpo.cemaden, undefined);
  assertEquals(limparBackoffFonte(limpo, "inexistente"), {});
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

  // Construtor padrão usa relógio e Deno.cpuUsage reais
  const guardaPadrao = new GuardaOrcamentoExecucao();
  assertEquals(guardaPadrao.possuiOrcamento(), true);
});
