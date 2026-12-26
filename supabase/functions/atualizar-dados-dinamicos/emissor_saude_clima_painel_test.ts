// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertExists } from "@std/assert";
import {
  type RequisicaoIngestaoSaudeClima,
  ROTA_INGERIR_SAUDE_CLIMA,
} from "../../../aresta_api/openapi/generated/ts/painel.ts";
import { RelatorSentryFake } from "../compartilhado/relator_sentry_fake.ts";
import {
  enviarSaudeClimaPainel,
  FONTES_CLIMA_PAINEL_13,
  montarPayloadSaudeClimaPainel,
} from "./emissor_saude_clima_painel.ts";
import { RegistroSaudeFontes } from "./saude_fontes.ts";

Deno.test("emissor_saude_clima_painel: monta payload canonico com as 13 fontes, coleta real vs ociosa, limpa carimbos Sentry, BigQuery e UFs CEMADEN", () => {
  const agora = new Date("2026-12-26T10:03:12Z");
  const saude = new RegistroSaudeFontes(() => agora);
  saude.registrarParcial(
    "cemaden",
    "UF MG indisponível [falhas_consecutivas=2] [alerta_sentry_em=2026-12-26T09:50:00Z]",
  );
  saude.registrarSucesso("open_meteo_ecmwf_ifs", "12 células coletadas");
  saude.registrarSucesso("pardig", "nenhum quadro novo");
  saude.registrarSucesso("weathernext_3", "aguardando janela de 07Z");

  const payload = montarPayloadSaudeClimaPainel({
    geradoEm: agora.toISOString(),
    duracaoMs: 4123.7,
    cpuMs: 382.2,
    saudeAtual: saude,
    fontesComColetaNoTick: new Set(["cemaden", "open_meteo_ecmwf_ifs"]),
    ultimaAtualizacaoPorFonte: {
      cemaden: "2026-12-26T10:03:00Z",
      open_meteo_ecmwf_ifs: "2026-12-26T10:03:05Z",
      pardig: "2026-12-26T10:03:12Z",
      weathernext_3: "2026-12-26T10:03:12Z",
    },
    ultimoQuadroPardigUtc: "2026-12-26T09:45:00Z",
    ultimoInitWeatherNextUtc: "2026-12-26T00:00:00Z",
    bytesMesBigQuery: 214_748_364_800,
    ufsFalhasCemaden: ["mg", "SP", "mg", "invalida"],
  });

  assertEquals(payload.ts, "2026-12-26T10:03:12.000Z");
  assertEquals(payload.duracao_ms, 4124);
  assertEquals(payload.cpu_ms, 382);
  assertEquals(Object.keys(payload.fontes).length, FONTES_CLIMA_PAINEL_13.length);
  assertEquals(payload.fontes.cemaden, {
    status: "parcial",
    coletou: true,
    rodada_utc: "2026-12-26T10:03:00Z",
    detalhe: "UF MG indisponível",
  });
  assertEquals(payload.fontes.open_meteo_ecmwf_ifs, {
    status: "ok",
    coletou: true,
    rodada_utc: "2026-12-26T10:03:05Z",
    detalhe: "12 células coletadas",
  });
  assertEquals(payload.fontes.pardig, {
    status: "ok",
    coletou: false,
    rodada_utc: "2026-12-26T09:45:00Z",
    detalhe: "nenhum quadro novo",
  });
  assertEquals(payload.fontes.weathernext_3, {
    status: "ok",
    coletou: false,
    rodada_utc: "2026-12-26T00:00:00Z",
    detalhe: "aguardando janela de 07Z",
    bytes_mes: 214_748_364_800,
  });
  assertEquals(payload.fontes.rainviewer, {
    status: "indisponivel",
    coletou: false,
    rodada_utc: null,
    detalhe: null,
  });
  assertEquals(payload.ufs_falhas_cemaden, ["MG", "SP"]);
});

Deno.test("emissor_saude_clima_painel: ignora silenciosamente sem token, envia POST autenticado em servidor HTTP local e reporta falhas HTTP/rede ao Sentry", async () => {
  const payload = montarPayloadSaudeClimaPainel({
    geradoEm: "2026-12-26T10:03:12Z",
    duracaoMs: 1200,
    cpuMs: null,
    saudeAtual: new RegistroSaudeFontes(),
    ultimaAtualizacaoPorFonte: {},
    ufsFalhasCemaden: [],
  });
  assertEquals(payload.cpu_ms, null);

  // 1. Sem token -> não faz requisição nem alerta Sentry
  const sentrySemToken = new RelatorSentryFake();
  const resIgnorado = await enviarSaudeClimaPainel({
    token: "   ",
    payload,
    relatorSentry: sentrySemToken,
    dsnSentry: "https://chave@sentry.io/1",
  });
  assertEquals(resIgnorado.ignoradoSemToken, true);
  assertEquals(resIgnorado.enviado, false);
  assertEquals(sentrySemToken.eventos.length, 0);

  // 2. Servidor HTTP local real -> 201 OK e 502 erro reportado ao Sentry
  let modoErro = false;
  let rotaRecebida = "";
  let authRecebida = "";
  let corpoRecebido: RequisicaoIngestaoSaudeClima | null = null;

  const ac = new AbortController();
  let porta = 0;
  const servidor = Deno.serve(
    {
      hostname: "127.0.0.1",
      port: 0,
      signal: ac.signal,
      onListen: ({ port }) => {
        porta = port;
      },
    },
    async (req) => {
      rotaRecebida = new URL(req.url).pathname;
      authRecebida = req.headers.get("authorization") ?? "";
      corpoRecebido = (await req.json()) as RequisicaoIngestaoSaudeClima;
      if (modoErro) {
        return new Response("erro upstream", { status: 502 });
      }
      return Response.json({ aceito: true }, { status: 201 });
    },
  );

  try {
    const urlBase = `http://127.0.0.1:${porta}/`;
    const sentryOk = new RelatorSentryFake();
    const resOk = await enviarSaudeClimaPainel({
      urlBase,
      token: "segredo-clima-123",
      payload,
      relatorSentry: sentryOk,
      dsnSentry: "https://chave@sentry.io/1",
    });

    assertEquals(resOk.enviado, true);
    assertEquals(resOk.statusHttp, 201);
    assertEquals(rotaRecebida, ROTA_INGERIR_SAUDE_CLIMA);
    assertEquals(authRecebida, "Bearer segredo-clima-123");
    assertExists(corpoRecebido);
    assertEquals(sentryOk.eventos.length, 0);

    // HTTP 502 -> reporta ao Sentry sem lançar exceção
    modoErro = true;
    const sentryErroHttp = new RelatorSentryFake();
    const resHttp = await enviarSaudeClimaPainel({
      urlBase,
      token: "segredo-clima-123",
      payload,
      relatorSentry: sentryErroHttp,
      dsnSentry: "https://chave@sentry.io/1",
    });
    assertEquals(resHttp.enviado, false);
    assertEquals(resHttp.statusHttp, 502);
    assertEquals(sentryErroHttp.eventos.length, 1);

    // Erro de rede -> reporta ao Sentry sem lançar exceção
    const sentryRede = new RelatorSentryFake();
    const resRede = await enviarSaudeClimaPainel({
      urlBase,
      token: "segredo-clima-123",
      payload,
      fetchFn: () => Promise.reject(new Error("Falha TCP simulada")),
      relatorSentry: sentryRede,
      dsnSentry: "https://chave@sentry.io/1",
    });
    assertEquals(resRede.enviado, false);
    assertEquals(resRede.statusHttp, null);
    assertEquals(resRede.erro, "Falha TCP simulada");
    assertEquals(sentryRede.eventos.length, 1);
  } finally {
    ac.abort();
    await servidor.finished;
  }
});
