// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertExists } from "@std/assert";
import {
  type RequisicaoIngestaoSaudeClima,
  ROTA_INGERIR_SAUDE_CLIMA,
} from "../../../aresta_api/openapi/generated/ts/painel.ts";
import {
  type EstadoConsensoClima,
  StatusSaudeFonteDinamica_Enum,
} from "../../../aresta_api/proto/generated/ts/dinamico.ts";
import { RelatorSentryFake } from "../compartilhado/relator_sentry_fake.ts";
import {
  enviarSaudeClimaPainel,
  FONTES_CLIMA_PAINEL_EDGE_4,
  montarPayloadSaudeClimaPainel,
} from "./emissor_saude_clima_painel.ts";
import { RegistroSaudeFontes } from "./saude_fontes.ts";

Deno.test("emissor_saude_clima_painel: emite 4 fontes da Edge Function mais apenas pilares presentes em EstadoConsensoClima sem fabricar indisponiveis", () => {
  const agora = new Date("2026-12-26T10:03:12Z");
  const saude = new RegistroSaudeFontes(() => agora);
  saude.registrarParcial(
    "cemaden",
    "UF MG indisponível [falhas_consecutivas=2] [alerta_sentry_em=2026-12-26T09:50:00Z]",
  );
  saude.registrarSucesso("rainviewer", "12 tiles");

  const consenso: EstadoConsensoClima = {
    gerado_em: "2026-12-26T10:00:00Z",
    data_inicial_local: "2026-12-26",
    inclui_weathernext_3: true,
    degradado: false,
    total_pilares_ativos: 12,
    fontes_ausentes: [],
    saude_fontes: [
      {
        fonte_id: "ecmwf_ifs",
        status: StatusSaudeFonteDinamica_Enum.OK,
        verificado_em: "2026-12-26T10:00:00Z",
        ultima_coleta_valida_em: "2026-12-26T06:00:00Z",
        detalhe: "rodada 06Z",
      },
      {
        fonte_id: "ncep_gfs013",
        status: StatusSaudeFonteDinamica_Enum.PARCIAL,
        verificado_em: "2026-12-26T10:00:00Z",
        ultima_coleta_valida_em: "2026-12-26T06:00:00Z",
        detalhe: "atraso parcial",
      },
      {
        fonte_id: "dwd_icon_unificado",
        status: StatusSaudeFonteDinamica_Enum.DEGRADADA,
        verificado_em: "2026-12-26T10:00:00Z",
        ultima_coleta_valida_em: "",
        detalhe: "falha upstream",
      },
      {
        fonte_id: "weathernext_3",
        status: StatusSaudeFonteDinamica_Enum.INDISPONIVEL,
        verificado_em: "2026-12-26T10:00:00Z",
        ultima_coleta_valida_em: "",
        detalhe: "",
      },
      {
        // Pilar do consenso não presente nas 13 fontes do Painel -> ignorado
        fonte_id: "ncep_aigfs025",
        status: StatusSaudeFonteDinamica_Enum.OK,
        verificado_em: "2026-12-26T10:00:00Z",
        ultima_coleta_valida_em: "2026-12-26T06:00:00Z",
        detalhe: "ok",
      },
    ],
    shards: [],
    resumos_picos: [],
  };

  const payload = montarPayloadSaudeClimaPainel({
    geradoEm: agora.toISOString(),
    duracaoMs: 4123.7,
    cpuMs: 382.2,
    saudeAtual: saude,
    fontesComColetaNoTick: new Set(["cemaden"]),
    ultimaAtualizacaoPorFonte: {
      cemaden: "2026-12-26T10:03:00Z",
      rainviewer: "2026-12-26T10:03:05Z",
    },
    estadoConsenso: consenso,
    consensoAtualizadoNoTick: true,
    ufsFalhasCemaden: ["mg", "SP", "mg", "invalida"],
  });

  assertEquals(payload.ts, "2026-12-26T10:03:12.000Z");
  assertEquals(payload.duracao_ms, 4124);
  assertEquals(payload.cpu_ms, 382);
  // 4 da Edge Function + 4 pilares mapeados presentes (ecmwf_aifs/ukmo ausentes NÃO fabricados)
  assertEquals(Object.keys(payload.fontes).length, FONTES_CLIMA_PAINEL_EDGE_4.length + 4);
  assertEquals(payload.fontes.cemaden, {
    status: "parcial",
    coletou: true,
    rodada_utc: "2026-12-26T10:03:00Z",
    detalhe: "UF MG indisponível",
  });
  assertEquals(payload.fontes.rainviewer, {
    status: "ok",
    coletou: false,
    rodada_utc: "2026-12-26T10:03:05Z",
    detalhe: "12 tiles",
  });
  assertEquals(payload.fontes.nasa_firms_inpe, {
    status: "indisponivel",
    coletou: false,
    rodada_utc: null,
    detalhe: null,
  });
  assertEquals(payload.fontes.open_meteo_ecmwf_ifs, {
    status: "ok",
    coletou: true,
    rodada_utc: "2026-12-26T06:00:00Z",
    detalhe: "rodada 06Z",
  });
  assertEquals(payload.fontes.open_meteo_gfs, {
    status: "parcial",
    coletou: true,
    rodada_utc: "2026-12-26T06:00:00Z",
    detalhe: "atraso parcial",
  });
  assertEquals(payload.fontes.open_meteo_icon, {
    status: "falha",
    coletou: true,
    rodada_utc: null,
    detalhe: "falha upstream",
  });
  assertEquals(payload.fontes.weathernext_3, {
    status: "indisponivel",
    coletou: true,
    rodada_utc: null,
    detalhe: null,
  });
  assertEquals("open_meteo_ecmwf_aifs" in payload.fontes, false);
  assertEquals("pardig" in payload.fontes, false);
  assertEquals("ncep_aigfs025" in payload.fontes, false);
  assertEquals(payload.ufs_falhas_cemaden, ["MG", "SP"]);

  // Sem estadoConsenso (ex.: bootstrap 404): emite estritamente as 4 fontes da Edge Function
  const payloadSemConsenso = montarPayloadSaudeClimaPainel({
    geradoEm: agora.toISOString(),
    duracaoMs: 100,
    saudeAtual: saude,
    ultimaAtualizacaoPorFonte: {},
    estadoConsenso: null,
    ufsFalhasCemaden: [],
  });
  assertEquals(Object.keys(payloadSemConsenso.fontes).sort(), [...FONTES_CLIMA_PAINEL_EDGE_4].sort());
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
