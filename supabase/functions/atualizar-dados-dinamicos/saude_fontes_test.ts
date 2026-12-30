// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import assert from "node:assert/strict";
import test from "node:test";
import { RelatorSentryFake } from "../compartilhado/relator_sentry_fake.ts";
import {
  extrairUltimoAlertaSentryIso,
  limparCarimboAlertaSentry,
  RegistroSaudeFontes,
  reportarTransicoesSaudeSentry,
} from "./saude_fontes.ts";

test(
  "RegistroSaudeFontes registra sucesso, falha e degradação parcial com horário e mensagem, sem perder a primeira falha",
  () => {
    const agora = new Date("2026-12-02T04:00:00Z");
    const registro = new RegistroSaudeFontes(() => agora);

    registro.registrarSucesso("radar_rainviewer", "13 tiles z=7");
    registro.registrarParcial("cobertura_radar", "2 de 6 tiles falharam");
    registro.registrarFalha("nasa_firms", new Error("HTTP 503"));
    registro.registrarSucesso("inpe_bdqueimadas", "fallback de nasa_firms");
    // Um sucesso posterior na mesma fonte não apaga a falha já registrada na execução
    registro.registrarSucesso("nasa_firms", "ignorado");
    registro.registrarSucessoPreservado(
      "historico_cemaden",
      "2026-12-02T03:30:00.000Z",
      "reutilizado (30 min < 55 min)",
    );
    registro.registrarSucessoPreservado(
      "nasa_firms",
      "2026-12-02T03:30:00.000Z",
      "ignorado por falha prévia",
    );

    const json = registro.paraJson();
    assert.deepEqual(json["radar_rainviewer"], {
      status: "ok",
      verificado_em: "2026-12-02T04:00:00.000Z",
      detalhe: "13 tiles z=7",
    });
    assert.equal(json["cobertura_radar"].status, "parcial");
    assert.equal(json["nasa_firms"].status, "falha");
    assert.equal(json["nasa_firms"].detalhe, "HTTP 503");
    assert.deepEqual(json["historico_cemaden"], {
      status: "ok",
      verificado_em: "2026-12-02T03:30:00.000Z",
      detalhe: "reutilizado (30 min < 55 min)",
    });
    assert.equal(json["inpe_bdqueimadas"].detalhe, "fallback de nasa_firms");

    assert.equal(registro.possuiFalha("nasa_firms"), true);
    assert.equal(registro.possuiFalha("radar_rainviewer"), false);
    assert.deepEqual(registro.fontesDegradadas().sort(), [
      "cobertura_radar",
      "nasa_firms",
    ]);
  },
);

test(
  "registrarFalhaPreservada mantém verificado_em original do início do backoff sem sobrescrever falha prévia",
  () => {
    const registro = new RegistroSaudeFontes(
      () => new Date("2026-12-12T15:30:00Z"),
    );
    registro.registrarFalhaPreservada(
      "radar_quadro_anterior",
      "2026-12-12T15:00:00.000Z",
      "backoff ativo (30 min < 60 min): HTTP 429 Daily API request limit exceeded",
    );
    registro.registrarSucesso("radar_quadro_anterior", "ignorado");

    assert.deepEqual(registro.paraJson()["radar_quadro_anterior"], {
      status: "falha",
      verificado_em: "2026-12-12T15:00:00.000Z",
      detalhe:
        "backoff ativo (30 min < 60 min): HTTP 429 Daily API request limit exceeded",
    });
  },
);

test(
  "reportarTransicoesSaudeSentry alerta na transição de queda, suprime duplicatas abaixo de 6h e reemite batimento após 6h",
  async () => {
    const sentryFake = new RelatorSentryFake();
    const dsn = "https://chave@o1.ingest.sentry.io/999";

    // Ciclo 1 (10:00Z): transição ok -> falha dispara alerta imediato ("queda") e grava carimbo
    const t0 = new Date("2026-12-12T10:00:00.000Z");
    const saudeCiclo1 = new RegistroSaudeFontes(() => t0);
    saudeCiclo1.registrarSucesso("radar_rainviewer", "24 tiles");
    saudeCiclo1.registrarFalha(
      "radar_quadro_anterior",
      new Error("HTTP 429: Daily API request limit exceeded"),
    );

    const enviados1 = await reportarTransicoesSaudeSentry({
      saudeAtual: saudeCiclo1,
      saudeAnterior: {
        radar_quadro_anterior: {
          status: "ok",
          verificado_em: "2026-12-12T09:50:00.000Z",
          detalhe: "36 pontos",
        },
      },
      relator: sentryFake,
      dsn,
      agora: t0,
    });

    assert.equal(enviados1, 1);
    assert.equal(sentryFake.eventos.length, 1);
    assert.equal(sentryFake.eventos[0].nivel, "warning");
    assert.equal(
      sentryFake.eventos[0].servico,
      "supabase-atualizar-dados-dinamicos",
    );
    assert.deepEqual(sentryFake.eventos[0].tags, {
      servico: "supabase-atualizar-dados-dinamicos",
      fonte: "radar_quadro_anterior",
      status_fonte: "falha",
      transicao: "queda",
    });
    assert.equal(
      extrairUltimoAlertaSentryIso(
        saudeCiclo1.paraJson()["radar_quadro_anterior"].detalhe,
      ),
      "2026-12-12T10:00:00.000Z",
    );

    // Ciclo 2 (10:20Z, 20 min depois): falha persiste em backoff -> NÃO envia alerta duplicado e preserva carimbo 10:00Z
    const t1 = new Date("2026-12-12T10:20:00.000Z");
    const saudeCiclo2 = new RegistroSaudeFontes(() => t1);
    saudeCiclo2.registrarFalhaPreservada(
      "radar_quadro_anterior",
      "2026-12-12T10:00:00.000Z",
      "backoff 60m ativo: HTTP 429",
    );

    const enviados2 = await reportarTransicoesSaudeSentry({
      saudeAtual: saudeCiclo2,
      saudeAnterior: saudeCiclo1.paraJson(),
      relator: sentryFake,
      dsn,
      agora: t1,
    });

    assert.equal(enviados2, 0);
    assert.equal(sentryFake.eventos.length, 1);
    assert.equal(
      extrairUltimoAlertaSentryIso(
        saudeCiclo2.paraJson()["radar_quadro_anterior"].detalhe,
      ),
      "2026-12-12T10:00:00.000Z",
    );
    assert.equal(
      limparCarimboAlertaSentry(
        saudeCiclo2.paraJson()["radar_quadro_anterior"].detalhe,
      ),
      "backoff 60m ativo: HTTP 429",
    );

    // Ciclo 3 (16:05Z, > 6h depois): falha ainda persiste -> reemite batimento "persistencia_6h" e atualiza carimbo
    const t2 = new Date("2026-12-12T16:05:00.000Z");
    const saudeCiclo3 = new RegistroSaudeFontes(() => t2);
    saudeCiclo3.registrarFalha(
      "radar_quadro_anterior",
      new Error("HTTP 429: Daily API request limit exceeded"),
    );

    const enviados3 = await reportarTransicoesSaudeSentry({
      saudeAtual: saudeCiclo3,
      saudeAnterior: saudeCiclo2.paraJson(),
      relator: sentryFake,
      dsn,
      agora: t2,
    });

    assert.equal(enviados3, 1);
    assert.equal(sentryFake.eventos.length, 2);
    assert.equal(sentryFake.eventos[1].tags["transicao"], "persistencia_6h");
    assert.equal(
      extrairUltimoAlertaSentryIso(
        saudeCiclo3.paraJson()["radar_quadro_anterior"].detalhe,
      ),
      "2026-12-12T16:05:00.000Z",
    );

    // Ciclo 4 (17:10Z): fonte se recupera para "ok" -> remove qualquer carimbo Sentry, rearmando próximas quedas
    const t3 = new Date("2026-12-12T17:10:00.000Z");
    const saudeCiclo4 = new RegistroSaudeFontes(() => t3);
    saudeCiclo4.registrarSucesso("radar_quadro_anterior", "36 pontos");
    const enviados4 = await reportarTransicoesSaudeSentry({
      saudeAtual: saudeCiclo4,
      saudeAnterior: saudeCiclo3.paraJson(),
      relator: sentryFake,
      dsn,
      agora: t3,
    });
    assert.equal(enviados4, 0);
    assert.equal(
      extrairUltimoAlertaSentryIso(
        saudeCiclo4.paraJson()["radar_quadro_anterior"].detalhe,
      ),
      null,
    );

    // Sem DSN configurado (modo dev local), não grava carimbo falso de envio e trata carimbos inválidos com segurança
    const saudeSemDsn = new RegistroSaudeFontes(() => t3);
    saudeSemDsn.registrarParcial("cobertura_radar", "");
    const enviadosSemDsn = await reportarTransicoesSaudeSentry({
      saudeAtual: saudeSemDsn,
      saudeAnterior: {},
      relator: sentryFake,
      dsn: "",
      agora: t3,
    });
    assert.equal(enviadosSemDsn, 0);
    assert.equal(saudeSemDsn.paraJson()["cobertura_radar"].detalhe, "");
    assert.equal(
      extrairUltimoAlertaSentryIso("[alerta_sentry_em=data-invalida]"),
      null,
    );
    assert.equal(extrairUltimoAlertaSentryIso(undefined), null);
    assert.equal(limparCarimboAlertaSentry(undefined), "");

    // Preserva pior status em chamadas preservadas, ignora atualizarDetalhe inexistente e conta falha com detalhe vazio
    const saudeEdge = new RegistroSaudeFontes(() => t3);
    saudeEdge.registrarFalha("fonte_x", new Error("falha inicial"));
    saudeEdge.registrarParcialPreservado("fonte_x", t3.toISOString(), "ignorado");
    saudeEdge.registrarFalhaPreservada("fonte_x", t3.toISOString(), "ignorado");
    saudeEdge.atualizarDetalhe("fonte_inexistente", "ignorado");
    assert.equal(saudeEdge.paraJson()["fonte_x"].detalhe, "falha inicial");
    assert.equal(saudeEdge.paraJson()["fonte_inexistente"], undefined);

    const saudeAnteriorSemDetalhe = new RegistroSaudeFontes(() => t3);
    saudeAnteriorSemDetalhe.registrarFalha("cemaden", new Error("erro 2"));
    await reportarTransicoesSaudeSentry({
      saudeAtual: saudeAnteriorSemDetalhe,
      saudeAnterior: {
        cemaden: { status: "falha", verificado_em: t2.toISOString(), detalhe: "" },
      },
      relator: sentryFake,
      dsn,
      agora: t3,
    });
    assert.match(
      saudeAnteriorSemDetalhe.paraJson()["cemaden"].detalhe ?? "",
      /\[falhas_consecutivas=2\]/,
    );
  },
);

test(
  "reportarTransicoesSaudeSentry isola fingerprint por fonte e exige 3 ciclos consecutivos reais para alertar oscilação de cemaden",
  async () => {
    const sentryFake = new RelatorSentryFake();
    const dsn = "https://chave@o1.ingest.sentry.io/999";

    // Ciclo 1 (T+0): falha pontual isolada do CEMADEN (ok -> parcial) registra contagem mas NÃO dispara Sentry
    const t0 = new Date("2026-12-24T04:43:00.000Z");
    const saudeCiclo1 = new RegistroSaudeFontes(() => t0);
    saudeCiclo1.registrarParcial(
      "cemaden",
      "1026 PCDs ativas; 1/8 UFs falharam",
    );

    const enviados1 = await reportarTransicoesSaudeSentry({
      saudeAtual: saudeCiclo1,
      saudeAnterior: {
        cemaden: {
          status: "ok",
          verificado_em: "2026-12-24T04:33:00.000Z",
          detalhe: "1200 PCDs ativas",
        },
      },
      relator: sentryFake,
      dsn,
      agora: t0,
    });

    assert.equal(enviados1, 0);
    assert.equal(sentryFake.eventos.length, 0);
    assert.equal(
      limparCarimboAlertaSentry(saudeCiclo1.paraJson()["cemaden"].detalhe),
      "1026 PCDs ativas; 1/8 UFs falharam",
    );
    assert.match(
      saudeCiclo1.paraJson()["cemaden"].detalhe ?? "",
      /\[falhas_consecutivas=1\]/,
    );

    // Ciclo 2 (T+10 min): 2ª falha real consecutiva ainda é absorvida sem abrir issue (registra [falhas_consecutivas=2])
    const t1 = new Date("2026-12-24T04:53:00.000Z");
    const saudeCiclo2 = new RegistroSaudeFontes(() => t1);
    saudeCiclo2.registrarFalha(
      "cemaden",
      new Error("Signal timed out"),
    );

    const enviados2 = await reportarTransicoesSaudeSentry({
      saudeAtual: saudeCiclo2,
      saudeAnterior: saudeCiclo1.paraJson(),
      relator: sentryFake,
      dsn,
      agora: t1,
    });

    assert.equal(enviados2, 0);
    assert.equal(sentryFake.eventos.length, 0);
    assert.match(
      saudeCiclo2.paraJson()["cemaden"].detalhe ?? "",
      /\[falhas_consecutivas=2\]/,
    );

    // Ciclo intermediário pulado por backoff de 19 min (T+20 min, propagado): NÃO incrementa falhas_consecutivas nem dispara queda!
    const tBackoff = new Date("2026-12-24T05:03:00.000Z");
    const saudePropagada = new RegistroSaudeFontes(() => tBackoff);
    saudePropagada.propagarNaoExecutadas(saudeCiclo2.paraJson(), ["cemaden"]);
    assert.equal(saudePropagada.ehPropagada("cemaden"), true);

    const enviadosBackoff = await reportarTransicoesSaudeSentry({
      saudeAtual: saudePropagada,
      saudeAnterior: saudeCiclo2.paraJson(),
      relator: sentryFake,
      dsn,
      agora: tBackoff,
    });
    assert.equal(enviadosBackoff, 0);
    assert.equal(sentryFake.eventos.length, 0);
    assert.match(
      saudePropagada.paraJson()["cemaden"].detalhe ?? "",
      /\[falhas_consecutivas=2\]/,
    );

    // Ciclo 3 (T+30 min): executa de verdade após o backoff e continua degradado (3º ciclo real) -> dispara alerta!
    const t2 = new Date("2026-12-24T05:13:00.000Z");
    const saudeCiclo3 = new RegistroSaudeFontes(() => t2);
    saudeCiclo3.registrarFalha(
      "cemaden",
      new Error("Signal timed out"),
    );

    const enviados3 = await reportarTransicoesSaudeSentry({
      saudeAtual: saudeCiclo3,
      saudeAnterior: saudePropagada.paraJson(),
      relator: sentryFake,
      dsn,
      agora: t2,
    });

    assert.equal(enviados3, 1);
    assert.equal(sentryFake.eventos.length, 1);
    assert.deepEqual(sentryFake.eventos[0].fingerprint, [
      "saude-fonte",
      "supabase-atualizar-dados-dinamicos",
      "cemaden",
    ]);
    assert.equal(sentryFake.eventos[0].tags["transicao"], "queda");
    assert.equal(sentryFake.eventos[0].extras["falhas_consecutivas"], 3);
    assert.equal(
      extrairUltimoAlertaSentryIso(saudeCiclo3.paraJson()["cemaden"].detalhe),
      "2026-12-24T05:13:00.000Z",
    );

    // Ciclo 4 (T+70 min): persiste degradado dentro da janela de 6h -> suprime duplicata
    const t3 = new Date("2026-12-24T05:53:00.000Z");
    const saudeCiclo4 = new RegistroSaudeFontes(() => t3);
    saudeCiclo4.registrarFalha(
      "cemaden",
      new Error("Signal timed out"),
    );

    const enviados4 = await reportarTransicoesSaudeSentry({
      saudeAtual: saudeCiclo4,
      saudeAnterior: saudeCiclo3.paraJson(),
      relator: sentryFake,
      dsn,
      agora: t3,
    });

    assert.equal(enviados4, 0);
    assert.equal(sentryFake.eventos.length, 1);

    // Após 6h, mesmo propagada (em backoff), uma fonte já alertada reemite batimento de persistência
    const t6h = new Date("2026-12-24T11:18:00.000Z");
    const saude6hPropagada = new RegistroSaudeFontes(() => t6h);
    saude6hPropagada.propagarNaoExecutadas(saudeCiclo4.paraJson(), ["cemaden"]);
    const enviados6h = await reportarTransicoesSaudeSentry({
      saudeAtual: saude6hPropagada,
      saudeAnterior: saudeCiclo4.paraJson(),
      relator: sentryFake,
      dsn,
      agora: t6h,
    });
    assert.equal(enviados6h, 1);
    assert.equal(sentryFake.eventos[1].tags["transicao"], "persistencia_6h");
  },
);

test(
  "registrarParcialPreservado e propagarNaoExecutadas preservam status, timestamp e carimbo Sentry entre slots",
  () => {
    const registro = new RegistroSaudeFontes(
      () => new Date("2026-12-19T12:23:00.000Z"),
    );
    registro.registrarSucesso("open_meteo_gfs", "32 picos");
    registro.propagarNaoExecutadas(
      {
        open_meteo_ecmwf_ifs: {
          status: "ok",
          verificado_em: "2026-12-19T12:03:00.000Z",
          detalhe: "32 picos",
        },
        open_meteo_icon: {
          status: "parcial",
          verificado_em: "2026-12-19T11:33:00.000Z",
          detalhe: "30/32 picos [alerta_sentry_em=2026-12-19T11:33:00.000Z]",
        },
        open_meteo_ukmo: {
          status: "falha",
          verificado_em: "2026-12-19T11:43:00.000Z",
          detalhe: "HTTP 429 [alerta_sentry_em=2026-12-19T11:43:00.000Z]",
        },
        open_meteo_gfs: {
          status: "falha",
          verificado_em: "2026-12-19T06:23:00.000Z",
          detalhe: "antigo ignorado pois já rodou neste tick",
        },
      },
      [
        "open_meteo_ecmwf_ifs",
        "open_meteo_icon",
        "open_meteo_ukmo",
        "open_meteo_gfs",
        "inexistente",
      ],
    );

    const json = registro.paraJson();
    assert.equal(json.open_meteo_gfs.status, "ok");
    assert.equal(json.open_meteo_ecmwf_ifs.verificado_em, "2026-12-19T12:03:00.000Z");
    assert.equal(json.open_meteo_icon.status, "parcial");
    assert.equal(
      extrairUltimoAlertaSentryIso(json.open_meteo_icon.detalhe),
      "2026-12-19T11:33:00.000Z",
    );
    assert.equal(json.open_meteo_ukmo.status, "falha");
    assert.equal(json.inexistente, undefined);
  },
);

test(
  "reportarTransicoesSaudeSentry exige 2 falhas consecutivas para leitura_malha_viaria_supabase e leitura_altimetria_supabase antes de alertar",
  async () => {
    const sentryFake = new RelatorSentryFake();
    const dsn = "https://chave@o1.ingest.sentry.io/999";
    const t0 = new Date("2026-12-23T00:23:00.000Z");
    const t1 = new Date("2026-12-23T00:33:00.000Z");

    const saude1 = new RegistroSaudeFontes(() => t0);
    saude1.registrarFalha(
      "leitura_malha_viaria_supabase",
      new Error("Signal timed out."),
    );
    saude1.registrarFalha(
      "leitura_altimetria_supabase",
      new Error("Signal timed out."),
    );

    // 1ª falha isolada: registra [falhas_consecutivas=1] sem abrir issue no Sentry
    const enviados1 = await reportarTransicoesSaudeSentry({
      saudeAtual: saude1,
      saudeAnterior: {
        leitura_malha_viaria_supabase: {
          status: "ok",
          verificado_em: "2026-12-22T00:23:00.000Z",
          detalhe: "osm-br-v6-32-b44debe0",
        },
        leitura_altimetria_supabase: {
          status: "ok",
          verificado_em: "2026-12-22T00:23:00.000Z",
          detalhe: "32 picos já gravados",
        },
      },
      relator: sentryFake,
      dsn,
      agora: t0,
    });
    assert.equal(enviados1, 0);
    assert.equal(sentryFake.eventos.length, 0);
    assert.match(
      saude1.paraJson().leitura_malha_viaria_supabase.detalhe ?? "",
      /\[falhas_consecutivas=1\]/,
    );
    assert.match(
      saude1.paraJson().leitura_altimetria_supabase.detalhe ?? "",
      /\[falhas_consecutivas=1\]/,
    );

    // 2ª falha seguida em leitura_malha_viaria_supabase dispara alerta; recuperação em altimetria não dispara
    const saude2 = new RegistroSaudeFontes(() => t1);
    saude2.registrarFalha(
      "leitura_malha_viaria_supabase",
      new Error("Signal timed out."),
    );
    saude2.registrarSucesso("leitura_altimetria_supabase", "32 picos já gravados");

    const enviados2 = await reportarTransicoesSaudeSentry({
      saudeAtual: saude2,
      saudeAnterior: saude1.paraJson(),
      relator: sentryFake,
      dsn,
      agora: t1,
    });
    assert.equal(enviados2, 1);
    assert.equal(sentryFake.eventos.length, 1);
    assert.equal(
      sentryFake.eventos[0].tags["fonte"],
      "leitura_malha_viaria_supabase",
    );
    assert.equal(sentryFake.eventos[0].tags["transicao"], "queda");
  },
);

test(
  "reportarTransicoesSaudeSentry exige 2 falhas consecutivas para pardig antes de alertar",
  async () => {
    const sentryFake = new RelatorSentryFake();
    const dsn = "https://chave@o1.ingest.sentry.io/999";
    const t0 = new Date("2026-12-23T06:23:00.000Z");
    const t1 = new Date("2026-12-23T06:33:00.000Z");

    const saude1 = new RegistroSaudeFontes(() => t0);
    saude1.registrarFalha(
      "pardig",
      new Error("PARDIG chunk precipitation (20261222T231500) HTTP 429"),
    );

    const enviados1 = await reportarTransicoesSaudeSentry({
      saudeAtual: saude1,
      saudeAnterior: {
        pardig: {
          status: "ok",
          verificado_em: "2026-12-23T06:13:00.000Z",
          detalhe: "1 quadros coletados",
        },
      },
      relator: sentryFake,
      dsn,
      agora: t0,
    });
    assert.equal(enviados1, 0);
    assert.equal(sentryFake.eventos.length, 0);
    assert.match(
      saude1.paraJson().pardig.detalhe ?? "",
      /\[falhas_consecutivas=1\]/,
    );

    const saude2 = new RegistroSaudeFontes(() => t1);
    saude2.registrarFalha(
      "pardig",
      new Error("PARDIG chunk precipitation (20261222T231500) HTTP 429"),
    );

    const enviados2 = await reportarTransicoesSaudeSentry({
      saudeAtual: saude2,
      saudeAnterior: saude1.paraJson(),
      relator: sentryFake,
      dsn,
      agora: t1,
    });
    assert.equal(enviados2, 1);
    assert.equal(sentryFake.eventos.length, 1);
    assert.equal(sentryFake.eventos[0].tags["fonte"], "pardig");
    assert.equal(sentryFake.eventos[0].tags["transicao"], "queda");
  },
);

test(
  "reportarTransicoesSaudeSentry exige 2 ciclos consecutivos degradados para weathernext_3 e arquivamento_r2_historico antes de alertar",
  async () => {
    const sentryFake = new RelatorSentryFake();
    const dsn = "https://chave@o1.ingest.sentry.io/999";
    const t0 = new Date("2026-12-24T12:03:00.000Z");
    const t1 = new Date("2026-12-24T12:13:00.000Z");

    const saude1 = new RegistroSaudeFontes(() => t0);
    saude1.registrarFalha("weathernext_3", new Error("BigQuery HTTP 503"));
    saude1.registrarParcial(
      "arquivamento_r2_historico",
      "Dia 2026-12-23 fechado com 20/24 rodadas",
    );

    const enviados1 = await reportarTransicoesSaudeSentry({
      saudeAtual: saude1,
      saudeAnterior: {
        weathernext_3: {
          status: "ok",
          verificado_em: "2026-12-24T11:53:00.000Z",
          detalhe: "aguardando janela",
        },
        arquivamento_r2_historico: {
          status: "ok",
          verificado_em: "2026-12-24T11:53:00.000Z",
          detalhe: "nenhum dia elegível",
        },
      },
      relator: sentryFake,
      dsn,
      agora: t0,
    });
    assert.equal(enviados1, 0);
    assert.equal(sentryFake.eventos.length, 0);
    assert.match(
      saude1.paraJson().weathernext_3.detalhe ?? "",
      /\[falhas_consecutivas=1\]/,
    );
    assert.match(
      saude1.paraJson().arquivamento_r2_historico.detalhe ?? "",
      /\[falhas_consecutivas=1\]/,
    );

    // No 2º ciclo consecutivo: weathernext_3 persiste falhando (alerta!), arquivamento recupera (não alerta)
    const saude2 = new RegistroSaudeFontes(() => t1);
    saude2.registrarFalha("weathernext_3", new Error("BigQuery HTTP 503"));
    saude2.registrarSucesso(
      "arquivamento_r2_historico",
      "nenhum dia elegível para fechamento",
    );

    const enviados2 = await reportarTransicoesSaudeSentry({
      saudeAtual: saude2,
      saudeAnterior: saude1.paraJson(),
      relator: sentryFake,
      dsn,
      agora: t1,
    });
    assert.equal(enviados2, 1);
    assert.equal(sentryFake.eventos.length, 1);
    assert.equal(sentryFake.eventos[0].tags["fonte"], "weathernext_3");
    assert.equal(sentryFake.eventos[0].tags["transicao"], "queda");
  },
);

test(
  "reportarTransicoesSaudeSentry exige 3 ciclos consecutivos reais para alertar oscilação pontual de inmet_avisos",
  async () => {
    const sentryFake = new RelatorSentryFake();
    const dsn = "https://chave@o1.ingest.sentry.io/999";

    const t0 = new Date("2026-12-26T13:03:00.000Z");
    const t1 = new Date("2026-12-26T13:13:00.000Z");
    const tBackoff = new Date("2026-12-26T13:23:00.000Z");
    const t2 = new Date("2026-12-26T13:33:00.000Z");

    // 1ª falha isolada (timeout transitório do gov.br): NÃO dispara Sentry
    const saude1 = new RegistroSaudeFontes(() => t0);
    saude1.registrarFalha("inmet_avisos", new Error("Signal timed out."));
    const enviados1 = await reportarTransicoesSaudeSentry({
      saudeAtual: saude1,
      saudeAnterior: {
        inmet_avisos: {
          status: "ok",
          verificado_em: "2026-12-26T12:33:00.000Z",
          detalhe: "4 avisos ativos sobre picos",
        },
      },
      relator: sentryFake,
      dsn,
      agora: t0,
    });
    assert.equal(enviados1, 0);
    assert.equal(sentryFake.eventos.length, 0);
    assert.match(
      saude1.paraJson().inmet_avisos.detalhe ?? "",
      /\[falhas_consecutivas=1\]/,
    );

    // 2ª falha real consecutiva ainda absorvida sem abrir issue P1
    const saude2 = new RegistroSaudeFontes(() => t1);
    saude2.registrarFalha("inmet_avisos", new Error("Signal timed out."));
    const enviados2 = await reportarTransicoesSaudeSentry({
      saudeAtual: saude2,
      saudeAnterior: saude1.paraJson(),
      relator: sentryFake,
      dsn,
      agora: t1,
    });
    assert.equal(enviados2, 0);
    assert.equal(sentryFake.eventos.length, 0);
    assert.match(
      saude2.paraJson().inmet_avisos.detalhe ?? "",
      /\[falhas_consecutivas=2\]/,
    );

    // Ciclo intermediário propagado em backoff não infla falhas_consecutivas
    const saudeProp = new RegistroSaudeFontes(() => tBackoff);
    saudeProp.propagarNaoExecutadas(saude2.paraJson(), ["inmet_avisos"]);
    const enviadosProp = await reportarTransicoesSaudeSentry({
      saudeAtual: saudeProp,
      saudeAnterior: saude2.paraJson(),
      relator: sentryFake,
      dsn,
      agora: tBackoff,
    });
    assert.equal(enviadosProp, 0);
    assert.equal(sentryFake.eventos.length, 0);

    // 3ª falha real consecutiva dispara alerta ao Sentry (indisponibilidade real)
    const saude3 = new RegistroSaudeFontes(() => t2);
    saude3.registrarFalha("inmet_avisos", new Error("Signal timed out."));
    const enviados3 = await reportarTransicoesSaudeSentry({
      saudeAtual: saude3,
      saudeAnterior: saudeProp.paraJson(),
      relator: sentryFake,
      dsn,
      agora: t2,
    });
    assert.equal(enviados3, 1);
    assert.equal(sentryFake.eventos.length, 1);
    assert.equal(sentryFake.eventos[0].tags["fonte"], "inmet_avisos");
    assert.equal(sentryFake.eventos[0].tags["transicao"], "queda");
    assert.equal(sentryFake.eventos[0].extras["falhas_consecutivas"], 3);
  },
);

test(
  "reportarTransicoesSaudeSentry exige 2 ciclos consecutivos reais para alertar qualquer modelo open_meteo_*",
  async () => {
    const modelosOpenMeteo = [
      "open_meteo_ecmwf_ifs",
      "open_meteo_ecmwf_aifs",
      "open_meteo_gfs",
      "open_meteo_icon",
      "open_meteo_ukmo",
      "open_meteo_gem",
    ] as const;

    const sentryFake = new RelatorSentryFake();
    const dsn = "https://chave@o1.ingest.sentry.io/999";
    const t0 = new Date("2026-12-27T05:53:00.000Z");
    const tPropagado = new Date("2026-12-27T06:03:00.000Z");
    const t1 = new Date("2026-12-27T06:53:00.000Z");

    // 1ª falha/parcial isolada em cada modelo: absorvida sem abrir issue no Sentry
    const saudeAnteriorOk: Record<
      string,
      { status: "ok"; verificado_em: string; detalhe: string }
    > = {};
    const saude1 = new RegistroSaudeFontes(() => t0);
    for (const modelo of modelosOpenMeteo) {
      saudeAnteriorOk[modelo] = {
        status: "ok",
        verificado_em: "2026-12-26T17:53:00.000Z",
        detalhe: "67 células",
      };
      saude1.registrarParcial(
        modelo,
        "42/67 células coletadas (lote 1/3: Signal timed out.)",
      );
    }

    const enviados1 = await reportarTransicoesSaudeSentry({
      saudeAtual: saude1,
      saudeAnterior: saudeAnteriorOk,
      relator: sentryFake,
      dsn,
      agora: t0,
    });
    assert.equal(enviados1, 0);
    assert.equal(sentryFake.eventos.length, 0);
    for (const modelo of modelosOpenMeteo) {
      assert.match(
        saude1.paraJson()[modelo].detalhe ?? "",
        /\[falhas_consecutivas=1\]/,
      );
    }

    // Ciclo intermediário propagado (backoff/slot) não infla falhas_consecutivas nem dispara alerta
    const saudeProp = new RegistroSaudeFontes(() => tPropagado);
    saudeProp.propagarNaoExecutadas(saude1.paraJson(), [...modelosOpenMeteo]);
    const enviadosProp = await reportarTransicoesSaudeSentry({
      saudeAtual: saudeProp,
      saudeAnterior: saude1.paraJson(),
      relator: sentryFake,
      dsn,
      agora: tPropagado,
    });
    assert.equal(enviadosProp, 0);
    assert.equal(sentryFake.eventos.length, 0);

    // 2º ciclo real consecutivo degradado dispara alerta real para cada modelo persistente
    const saude2 = new RegistroSaudeFontes(() => t1);
    for (const modelo of modelosOpenMeteo) {
      saude2.registrarParcial(
        modelo,
        "42/67 células coletadas (lote 1/3: Signal timed out.)",
      );
    }
    const enviados2 = await reportarTransicoesSaudeSentry({
      saudeAtual: saude2,
      saudeAnterior: saudeProp.paraJson(),
      relator: sentryFake,
      dsn,
      agora: t1,
    });
    assert.equal(enviados2, modelosOpenMeteo.length);
    assert.equal(sentryFake.eventos.length, modelosOpenMeteo.length);
    for (const ev of sentryFake.eventos) {
      assert.equal(ev.tags["transicao"], "queda");
      assert.equal(ev.extras["falhas_consecutivas"], 2);
    }
  },
);

test(
  "reportarTransicoesSaudeSentry exige 2 ciclos consecutivos reais para queimadas, met_norway e rainviewer, mantendo alerta imediato em publicacao_r2_dinamico",
  async () => {
    const fontesDoisCiclos = [
      "nasa_firms",
      "nasa_firms_inpe",
      "inpe_bdqueimadas",
      "met_norway",
      "rainviewer",
    ] as const;

    const sentryFake = new RelatorSentryFake();
    const dsn = "https://chave@o1.ingest.sentry.io/999";
    const t0 = new Date("2026-12-29T22:13:00.000Z");
    const tPropagado = new Date("2026-12-29T22:23:00.000Z");
    const t1 = new Date("2026-12-29T23:13:00.000Z");

    const saudeAnteriorOk: Record<
      string,
      { status: "ok"; verificado_em: string; detalhe: string }
    > = {};
    const saude1 = new RegistroSaudeFontes(() => t0);
    for (const fonte of fontesDoisCiclos) {
      saudeAnteriorOk[fonte] = {
        status: "ok",
        verificado_em: "2026-12-29T21:13:00.000Z",
        detalhe: "ok anterior",
      };
      saude1.registrarParcial(fonte, "Signal timed out.");
    }

    // 1ª falha/parcial isolada é absorvida sem abrir issue no Sentry
    const enviados1 = await reportarTransicoesSaudeSentry({
      saudeAtual: saude1,
      saudeAnterior: saudeAnteriorOk,
      relator: sentryFake,
      dsn,
      agora: t0,
    });
    assert.equal(enviados1, 0);
    assert.equal(sentryFake.eventos.length, 0);
    for (const fonte of fontesDoisCiclos) {
      assert.match(
        saude1.paraJson()[fonte].detalhe ?? "",
        /\[falhas_consecutivas=1\]/,
      );
    }

    // Tick intermediário propagado não infla falhas_consecutivas nem alerta
    const saudeProp = new RegistroSaudeFontes(() => tPropagado);
    saudeProp.propagarNaoExecutadas(saude1.paraJson(), [...fontesDoisCiclos]);
    const enviadosProp = await reportarTransicoesSaudeSentry({
      saudeAtual: saudeProp,
      saudeAnterior: saude1.paraJson(),
      relator: sentryFake,
      dsn,
      agora: tPropagado,
    });
    assert.equal(enviadosProp, 0);
    assert.equal(sentryFake.eventos.length, 0);

    // 2ª falha real consecutiva dispara alerta ao Sentry (e publicação R2 continua imediata no 1º ciclo)
    const saude2 = new RegistroSaudeFontes(() => t1);
    for (const fonte of fontesDoisCiclos) {
      saude2.registrarParcial(fonte, "Signal timed out.");
    }
    saude2.registrarFalha("publicacao_r2_dinamico", new Error("HTTP 500 R2"));
    const enviados2 = await reportarTransicoesSaudeSentry({
      saudeAtual: saude2,
      saudeAnterior: saudeProp.paraJson(),
      relator: sentryFake,
      dsn,
      agora: t1,
    });
    assert.equal(enviados2, fontesDoisCiclos.length + 1);
    const eventoR2 = sentryFake.eventos.find(
      (ev) => ev.tags["fonte"] === "publicacao_r2_dinamico",
    );
    assert.ok(eventoR2);
    assert.equal(eventoR2.extras["falhas_consecutivas"], 1);
    for (const fonte of fontesDoisCiclos) {
      const ev = sentryFake.eventos.find((e) => e.tags["fonte"] === fonte);
      assert.ok(ev);
      assert.equal(ev.tags["transicao"], "queda");
      assert.equal(ev.extras["falhas_consecutivas"], 2);
    }
  },
);
