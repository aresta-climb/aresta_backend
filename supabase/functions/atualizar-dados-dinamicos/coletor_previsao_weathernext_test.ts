// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { RelatorSentryFake } from "../compartilhado/relator_sentry_fake.ts";
import type { TokenOAuthGoogleEmCache } from "./autenticacao_google_jwt.ts";
import {
  ClienteBigQueryFake,
  gerarCredenciaisServiceAccountFake,
  type LinhaPrevisaoFakeWeatherNext,
} from "./cliente_bigquery_fake.ts";
import {
  acumularCotaMensalBigQuery,
  coletarPrevisaoWeatherNext,
  ehRodadaPrincipalWeatherNext,
  LIMIAR_ALERTA_COTA_BIGQUERY_BYTES,
  MAX_RODADAS_WEATHERNEXT_POR_TICK,
} from "./coletor_previsao_weathernext.ts";
import { GuardaOrcamentoExecucao } from "./registro_fontes_clima.ts";
import { RegistroSaudeFontes } from "./saude_fontes.ts";

const PICOS_BR = [
  { id: "br_mg_cipo", latitude: -19.34, longitude: -43.62 },
  { id: "br_rj_urca", latitude: -22.95, longitude: -43.16 },
];

function criarHorasFake(
  horizonte: number,
  extrasPorHora: Record<number, Partial<LinhaPrevisaoFakeWeatherNext>> = {},
): LinhaPrevisaoFakeWeatherNext[] {
  const horas: LinhaPrevisaoFakeWeatherNext[] = [];
  for (let h = 1; h <= horizonte; h++) {
    horas.push({
      hours: h,
      temperature_2m_mean: 298.15, // 25.0 °C
      temperature_2m_p10: 295.15,
      temperature_2m_p50: 298.15,
      temperature_2m_p90: 301.15,
      dewpoint_temperature_2m_mean: 290.15, // 17.0 °C
      total_precipitation_1hr_mean: "1.5E-3", // 1.5 mm/h
      total_precipitation_1hr_p10: 0,
      total_precipitation_1hr_p25: 0.0005,
      total_precipitation_1hr_p50: 0.001,
      total_precipitation_1hr_p75: 0.002,
      total_precipitation_1hr_p90: 0.004,
      imerg_tp_1hr_mean: 0.0012,
      imerg_tp_1hr_p50: 0.0009,
      imerg_tp_1hr_p90: 0.0035,
      wind_speed_10m_mean: 5.0, // 18.0 km/h
      wind_speed_10m_p90: 8.5, // 30.6 km/h
      u_component_of_wind_10m_mean: -3.0, // vento vindo de Leste -> 90°
      v_component_of_wind_10m_mean: 0.0,
      total_cloud_cover_mean: 0.456, // 45.6 %
      low_cloud_cover_mean: 0.123, // 12.3 %
      surface_solar_radiation_downwards_1hr_mean: 1_800_000, // 500.0 W/m²
      total_sky_direct_solar_radiation_at_surface_1hr_mean: 1_440_000, // 400.0 W/m²
      mean_sea_level_pressure_mean: 101_325, // 1013.3 hPa
      ...(extrasPorHora[h] ?? {}),
    });
  }
  return horas;
}

async function criarCenarioFake() {
  const sa = await gerarCredenciaisServiceAccountFake(
    "https://oauth2.fake.local/token",
  );
  const fake = new ClienteBigQueryFake({
    publicKey: sa.publicKey,
    clientEmail: sa.credenciais.client_email,
  });
  const cacheTokens = new Map<string, TokenOAuthGoogleEmCache>();
  return { sa, fake, cacheTokens };
}

Deno.test("coletor_previsao_weathernext: classifica rodadas principais (00/06/12/18Z) e intermediárias", () => {
  assertEquals(ehRodadaPrincipalWeatherNext(new Date("2026-12-22T00:00:00Z")), true);
  assertEquals(ehRodadaPrincipalWeatherNext(new Date("2026-12-22T06:00:00Z")), true);
  assertEquals(ehRodadaPrincipalWeatherNext(new Date("2026-12-22T12:00:00Z")), true);
  assertEquals(ehRodadaPrincipalWeatherNext(new Date("2026-12-22T18:00:00Z")), true);
  assertEquals(ehRodadaPrincipalWeatherNext(new Date("2026-12-22T07:00:00Z")), false);
});

Deno.test("coletor_previsao_weathernext: acumulador de cota mensal soma bytes, alerta Sentry uma vez em >= 80% de 1 TiB e zera na virada do mês", async () => {
  const sentry = new RelatorSentryFake();
  const agoraDez = new Date("2026-12-22T15:00:00Z");

  const c1 = await acumularCotaMensalBigQuery({
    estadoAtual: { mes: "2026-12" },
    bytesNovos: 50_000_000,
    agora: agoraDez,
    relatorSentry: sentry,
    dsnSentry: "https://pub@o1.ingest.sentry.io/1",
  });
  assertEquals(c1.bytesMes, 50_000_000);
  assertEquals(c1.alertouNestaChamada, false);
  assertEquals(sentry.eventos.length, 0);

  const c2 = await acumularCotaMensalBigQuery({
    estadoAtual: {
      mes: "2026-12",
      bytesMes: LIMIAR_ALERTA_COTA_BIGQUERY_BYTES - 10,
    },
    bytesNovos: 100,
    agora: agoraDez,
    relatorSentry: sentry,
    dsnSentry: "https://pub@o1.ingest.sentry.io/1",
  });
  assertEquals(c2.alertouNestaChamada, true);
  assertEquals(c2.ultimoAlertaEm, agoraDez.toISOString());
  assertEquals(sentry.eventos.length, 1);

  const c3 = await acumularCotaMensalBigQuery({
    estadoAtual: c2,
    bytesNovos: 10_000_000,
    agora: new Date("2026-12-22T15:10:00Z"),
    relatorSentry: sentry,
    dsnSentry: "https://pub@o1.ingest.sentry.io/1",
  });
  assertEquals(c3.alertouNestaChamada, false);
  assertEquals(sentry.eventos.length, 1);

  const cJan = await acumularCotaMensalBigQuery({
    estadoAtual: c3,
    bytesNovos: 10_485_760,
    agora: new Date("2027-01-01T00:13:00Z"),
    relatorSentry: sentry,
    dsnSentry: "https://pub@o1.ingest.sentry.io/1",
  });
  assertEquals(cJan.mes, "2027-01");
  assertEquals(cJan.bytesMes, 10_485_760);
  assertEquals(cJan.ultimoAlertaEm, undefined);
});

Deno.test("coletor_previsao_weathernext: aguarda antes da janela mínima com 0 chamadas HTTP e 0 bytes cobrados", async () => {
  const { sa, fake, cacheTokens } = await criarCenarioFake();
  const saude = new RegistroSaudeFontes(() => new Date("2026-12-22T13:50:00Z"));

  const res = await coletarPrevisaoWeatherNext({
    picos: PICOS_BR,
    credenciaisJson: sa.credenciaisJson,
    ultimoInitWeatherNextUtc: "2026-12-22T05:00:00Z",
    ultimaDataArquivadaUtc: "2026-12-21",
    agora: new Date("2026-12-22T13:50:00Z"),
    saude,
    fetchFn: fake.criarFetchFn(),
    cacheTokens,
  });

  assertEquals(res.houveErroFatal, false);
  assertEquals(res.rodadasColetadas.length, 0);
  assertEquals(res.bytesCobrados, 0);
  assertEquals(fake.chamadas.length, 0);
});

Deno.test("coletor_previsao_weathernext: coleta picos públicos e pontos privados elegíveis em um único MULTIPOINT 0.10° retornando séries por célula v2", async () => {
  const { sa, fake, cacheTokens } = await criarCenarioFake();
  const picos = [
    { id: "br_mg_cipo_a", latitude: -19.34, longitude: -43.62 },
    { id: "br_mg_cipo_b", latitude: -19.31, longitude: -43.58 }, // mesma célula g0.1:-19.300,-43.600
    { id: "jp_mizugaki", latitude: 35.89, longitude: 138.59 }, // bloqueado
  ];
  const pontosCalibracao = [
    { id: "cal_cemaden_df", latitude: -15.79, longitude: -47.88 }, // g0.1:-15.800,-47.900
    { id: "jp_privado", latitude: 35.68, longitude: 139.76 }, // bloqueado
  ];
  fake.definirRodadasDisponiveis([
    {
      initTimeUtc: "2026-12-22T06:00:00Z",
      horizonteHoras: 360,
      celulas: [
        {
          lat: -19.3,
          lon: -43.6,
          horas: criarHorasFake(360, {
            1: {
              temperature_2m_mean: 298.150000000004,
              total_precipitation_1hr_mean: "NaN",
              u_component_of_wind_10m_mean: -3.0,
              v_component_of_wind_10m_mean: 0.0,
            },
            2: {
              u_component_of_wind_10m_mean: 0.0001,
              v_component_of_wind_10m_mean: -10.0,
            },
            3: {
              u_component_of_wind_10m_mean: null,
              v_component_of_wind_10m_mean: null,
            },
          }),
        },
        { lat: -15.8, lon: -47.9, horas: criarHorasFake(360) },
        { lat: 35.9, lon: 138.6, horas: criarHorasFake(48) },
      ],
    },
    {
      initTimeUtc: "2026-12-22T07:00:00Z",
      horizonteHoras: 48,
      celulas: [
        { lat: -19.3, lon: -43.6, horas: criarHorasFake(50) },
        { lat: -15.8, lon: -47.9, horas: criarHorasFake(48) },
      ],
    },
  ]);

  const agora = new Date("2026-12-22T14:20:00Z");
  const saude = new RegistroSaudeFontes(() => agora);
  const res = await coletarPrevisaoWeatherNext({
    picos,
    pontosCalibracao,
    credenciaisJson: sa.credenciaisJson,
    ultimoInitWeatherNextUtc: "2026-12-22T05:00:00Z",
    ultimaDataArquivadaUtc: "2026-12-21",
    agora,
    saude,
    fetchFn: fake.criarFetchFn(),
    cacheTokens,
  });

  assertEquals(MAX_RODADAS_WEATHERNEXT_POR_TICK, 1);
  assertEquals(res.houveErroFatal, false);
  assertEquals(res.rodadasColetadas.length, 1);
  assertEquals(res.ultimoInitCandidatoUtc, "2026-12-22T06:00:00Z");
  assertEquals(res.bytesCobrados, 10_485_760 + 850_000_000);
  assertEquals(saude.paraJson().weathernext_3.status, "ok");

  const rodada06 = res.rodadasColetadas[0];
  assertEquals(rodada06.rodadaModeloUtc, "2026-12-22T06:00:00Z");
  assertEquals(Object.keys(rodada06.previsoesPorCelula).sort(), [
    "g0.1:-15.800,-47.900",
    "g0.1:-19.300,-43.600",
  ]);
  const s06 = rodada06.previsoesPorCelula["g0.1:-19.300,-43.600"];
  assertEquals(s06.horizonte_horas, 360);
  assertEquals(s06.latitude_celula, -19.3);
  assertEquals(s06.longitude_celula, -43.6);
  assertEquals(s06.altitude_modelo_m, null);
  assertEquals(s06.rodada_modelo_utc, "2026-12-22T06:00:00Z");
  assertEquals(s06.inicio_utc, "2026-12-22T07:00:00Z");
  assertEquals(s06.temp_c?.[0], 25);
  assertEquals(s06.chuva_mm?.[0], null);
  assertEquals(s06.chuva_mm?.[1], 1.5);
  assertEquals(s06.vento_kmh?.[0], 18);
  assertEquals(s06.vento_dir_graus?.[0], 90);
  assertEquals(s06.vento_dir_graus?.[1], 0);
  assertEquals(s06.vento_dir_graus?.[2], null);
  assertEquals(s06.cobertura_nuvens_pct?.[0], 45.6);
  assertEquals(s06.nuvens_baixas_pct?.[0], 12.3);
  assertEquals(s06.radiacao_solar_wm2?.[0], 500);
  assertEquals(s06.radiacao_solar_direta_wm2?.[0], 400);
  assertEquals(s06.pressao_nivel_mar_hpa?.[0], 1013.3);
  assertEquals(s06.umidade_pct, undefined);

  // Passo 2 deve emitir SQL compactado em JSON (STRING_AGG -> serie_json) sem ARRAY(SELECT AS STRUCT)
  const chamadaPasso2 = fake.chamadas.find(
    (c) =>
      c.metodo === "POST" &&
      c.pathname.endsWith("/queries") &&
      typeof c.corpo?.query === "string" &&
      c.corpo.query.includes("MULTIPOINT"),
  );
  const sqlPasso2Enviado = String(chamadaPasso2?.corpo?.query ?? "");
  assert(sqlPasso2Enviado.includes("STRING_AGG"));
  assert(sqlPasso2Enviado.includes("AS serie_json"));
  assert(sqlPasso2Enviado.includes("IS_NAN("));
  assert(sqlPasso2Enviado.includes("IS_INF("));
  assert(!sqlPasso2Enviado.includes("SELECT AS STRUCT"));

  // Tick seguinte coleta a rodada 07Z (48 h) respeitando o teto de 1 rodada por tick
  const resTick2 = await coletarPrevisaoWeatherNext({
    picos,
    pontosCalibracao,
    credenciaisJson: sa.credenciaisJson,
    ultimoInitWeatherNextUtc: res.ultimoInitCandidatoUtc,
    ultimaDataArquivadaUtc: "2026-12-21",
    agora: new Date("2026-12-22T14:30:00Z"),
    saude,
    fetchFn: fake.criarFetchFn(),
    cacheTokens,
  });
  assertEquals(resTick2.houveErroFatal, false);
  assertEquals(resTick2.rodadasColetadas.length, 1);
  assertEquals(resTick2.ultimoInitCandidatoUtc, "2026-12-22T07:00:00Z");
  assertEquals(resTick2.rodadasColetadas[0].rodadaModeloUtc, "2026-12-22T07:00:00Z");
  assertEquals(
    resTick2.rodadasColetadas[0].previsoesPorCelula["g0.1:-19.300,-43.600"].horizonte_horas,
    48,
  );
});

Deno.test("coletor_previsao_weathernext: isola falha de credencial ausente e retorna 0 bytes quando todos os pontos estão em países restritos", async () => {
  const saude = new RegistroSaudeFontes(() => new Date("2026-12-22T15:00:00Z"));
  const resCred = await coletarPrevisaoWeatherNext({
    picos: PICOS_BR,
    credenciaisJson: "",
    ultimoInitWeatherNextUtc: null,
    ultimaDataArquivadaUtc: null,
    agora: new Date("2026-12-22T15:00:00Z"),
    saude,
  });
  assertEquals(resCred.houveErroFatal, true);
  assertEquals(saude.paraJson().weathernext_3.status, "falha");

  const { sa, fake, cacheTokens } = await criarCenarioFake();
  const saudeRestrito = new RegistroSaudeFontes();
  const resRestrito = await coletarPrevisaoWeatherNext({
    picos: [{ id: "jp_mizugaki", latitude: 35.89, longitude: 138.59 }],
    credenciaisJson: sa.credenciaisJson,
    ultimoInitWeatherNextUtc: null,
    ultimaDataArquivadaUtc: null,
    agora: new Date("2026-12-22T15:13:00Z"),
    saude: saudeRestrito,
    fetchFn: fake.criarFetchFn(),
    cacheTokens,
  });
  assertEquals(resRestrito.houveErroFatal, false);
  assertEquals(resRestrito.bytesCobrados, 0);
  assertEquals(saudeRestrito.paraJson().weathernext_3.status, "ok");
});

Deno.test("coletor_previsao_weathernext: cold-start, horizonte parcial, célula omitida (sem vazar celula_id), lacunas e atraso > 24h", async () => {
  const { sa, fake, cacheTokens } = await criarCenarioFake();

  // 1. Cold-start
  fake.definirRodadasDisponiveis([
    {
      initTimeUtc: "2026-12-22T07:00:00Z",
      horizonteHoras: 48,
      celulas: [
        { lat: -19.3, lon: -43.6, horas: criarHorasFake(48) },
        { lat: -22.9, lon: -43.2, horas: criarHorasFake(48) },
      ],
    },
  ]);
  const rCold = await coletarPrevisaoWeatherNext({
    picos: PICOS_BR,
    credenciaisJson: sa.credenciaisJson,
    ultimoInitWeatherNextUtc: null,
    ultimaDataArquivadaUtc: null,
    agora: new Date("2026-12-22T15:13:00Z"),
    saude: new RegistroSaudeFontes(),
    fetchFn: fake.criarFetchFn(),
    cacheTokens,
  });
  assertEquals(rCold.rodadasColetadas.length, 1);
  assertEquals(rCold.ultimoInitCandidatoUtc, "2026-12-22T07:00:00Z");

  // 2. Horizonte parcial > 1h após janela alerta Sentry
  fake.definirRodadasDisponiveis([
    { initTimeUtc: "2026-12-22T06:00:00Z", horizonteHoras: 120, celulas: [] },
  ]);
  const sentry = new RelatorSentryFake();
  const rParcialH = await coletarPrevisaoWeatherNext({
    picos: PICOS_BR,
    credenciaisJson: sa.credenciaisJson,
    ultimoInitWeatherNextUtc: "2026-12-22T05:00:00Z",
    ultimaDataArquivadaUtc: "2026-12-21",
    agora: new Date("2026-12-22T15:10:00Z"),
    saude: new RegistroSaudeFontes(),
    relatorSentry: sentry,
    dsnSentry: "https://pub@o1.ingest.sentry.io/1",
    fetchFn: fake.criarFetchFn(),
    cacheTokens,
  });
  assertEquals(rParcialH.rodadasColetadas.length, 0);
  assert(
    sentry.eventos.some((e) =>
      e.fingerprint?.includes("weathernext-horizonte-menor-que-esperado")
    ),
  );

  // 3. Célula omitida -> parcial e alerta Sentry sem vazar celula_id
  fake.definirRodadasDisponiveis([
    {
      initTimeUtc: "2026-12-22T07:00:00Z",
      horizonteHoras: 48,
      celulas: [
        { lat: -19.3, lon: -43.6, horas: criarHorasFake(48) },
        { lat: -22.9, lon: -43.2, horas: criarHorasFake(48) },
      ],
    },
  ]);
  fake.configurarCelulasOmitidas(["-22.9,-43.2"]);
  const saudeOmitida = new RegistroSaudeFontes();
  sentry.limpar();
  const rOmitida = await coletarPrevisaoWeatherNext({
    picos: PICOS_BR,
    credenciaisJson: sa.credenciaisJson,
    ultimoInitWeatherNextUtc: "2026-12-22T06:00:00Z",
    ultimaDataArquivadaUtc: "2026-12-21",
    agora: new Date("2026-12-22T14:30:00Z"),
    saude: saudeOmitida,
    relatorSentry: sentry,
    dsnSentry: "https://pub@o1.ingest.sentry.io/1",
    fetchFn: fake.criarFetchFn(),
    cacheTokens,
  });
  assertEquals(rOmitida.rodadasColetadas.length, 1);
  assertEquals(saudeOmitida.paraJson().weathernext_3.status, "parcial");
  assert(!(saudeOmitida.paraJson().weathernext_3.detalhe ?? "").includes("-22.9"));
  assert(
    sentry.eventos.some((e) =>
      e.fingerprint?.includes("weathernext-celula-faltante")
    ),
  );
  fake.configurarCelulasOmitidas([]);

  // 4. Aguarda rodada alvo quando posterior < 2h e pula após > 4h para rodada principal
  fake.definirRodadasDisponiveis([
    {
      initTimeUtc: "2026-12-22T07:00:00Z",
      horizonteHoras: 48,
      celulas: [
        { lat: -19.3, lon: -43.6, horas: criarHorasFake(48) },
        { lat: -22.9, lon: -43.2, horas: criarHorasFake(48) },
      ],
    },
  ]);
  const rAguarda = await coletarPrevisaoWeatherNext({
    picos: PICOS_BR,
    credenciaisJson: sa.credenciaisJson,
    ultimoInitWeatherNextUtc: "2026-12-22T05:00:00Z",
    ultimaDataArquivadaUtc: "2026-12-21",
    agora: new Date("2026-12-22T16:30:00Z"),
    saude: new RegistroSaudeFontes(),
    fetchFn: fake.criarFetchFn(),
    cacheTokens,
  });
  assertEquals(rAguarda.rodadasColetadas.length, 0);

  const rPula = await coletarPrevisaoWeatherNext({
    picos: PICOS_BR,
    credenciaisJson: sa.credenciaisJson,
    ultimoInitWeatherNextUtc: "2026-12-22T05:00:00Z",
    ultimaDataArquivadaUtc: "2026-12-21",
    agora: new Date("2026-12-22T18:00:00Z"),
    saude: new RegistroSaudeFontes(),
    relatorSentry: sentry,
    dsnSentry: "https://pub@o1.ingest.sentry.io/1",
    fetchFn: fake.criarFetchFn(),
    cacheTokens,
  });
  assertEquals(rPula.lacunasPuladas, ["2026-12-22T06:00:00Z"]);
  assertEquals(rPula.rodadasColetadas.length, 1);

  // 5. Passo 1 vazio > 12h avança 1h como lacuna permanente
  fake.definirRodadasDisponiveis([]);
  const r12h = await coletarPrevisaoWeatherNext({
    picos: PICOS_BR,
    credenciaisJson: sa.credenciaisJson,
    ultimoInitWeatherNextUtc: "2026-12-22T05:00:00Z",
    ultimaDataArquivadaUtc: "2026-12-21",
    agora: new Date("2026-12-23T02:30:00Z"),
    saude: new RegistroSaudeFontes(),
    fetchFn: fake.criarFetchFn(),
    cacheTokens,
  });
  assertEquals(r12h.lacunasPuladas, ["2026-12-22T06:00:00Z"]);

  // 6. Atraso > 24h e cursor arquivado
  const r24h = await coletarPrevisaoWeatherNext({
    picos: PICOS_BR,
    credenciaisJson: sa.credenciaisJson,
    ultimoInitWeatherNextUtc: "2026-12-18T10:00:00Z",
    ultimaDataArquivadaUtc: "2026-12-21",
    agora: new Date("2026-12-24T15:13:00Z"),
    saude: new RegistroSaudeFontes(),
    fetchFn: fake.criarFetchFn(),
    cacheTokens,
  });
  assertEquals(r24h.ultimoInitCandidatoUtc, "2026-12-24T06:00:00Z");

  const rArq = await coletarPrevisaoWeatherNext({
    picos: PICOS_BR,
    credenciaisJson: sa.credenciaisJson,
    ultimoInitWeatherNextUtc: "2026-12-21T20:00:00Z",
    ultimaDataArquivadaUtc: "2026-12-21",
    agora: new Date("2026-12-22T02:00:00Z"),
    saude: new RegistroSaudeFontes(),
    fetchFn: fake.criarFetchFn(),
    cacheTokens,
  });
  assertEquals(rArq.bytesCobrados, 0);
  assertEquals(rArq.lacunasPuladas.length, 1);
});

Deno.test("coletor_previsao_weathernext: falha isoladamente sem vazar celula_id diante de respostas inválidas no BigQuery", async () => {
  const { sa, cacheTokens } = await criarCenarioFake();
  const baseOpcoes = {
    picos: PICOS_BR,
    credenciaisJson: sa.credenciaisJson,
    ultimoInitWeatherNextUtc: "2026-12-22T06:00:00Z",
    ultimaDataArquivadaUtc: "2026-12-21",
    agora: new Date("2026-12-22T14:30:00Z"),
    cacheTokens,
  };

  const criarFetchSeq = (
    passo1Rows: unknown[],
    passo2Rows?: unknown[],
  ): typeof fetch => {
    let n = 0;
    return (input) => {
      if (String(input).endsWith("/token")) {
        return Promise.resolve(
          new Response(JSON.stringify({ access_token: "tk", expires_in: 3600 })),
        );
      }
      n++;
      const rows = n === 1 ? passo1Rows : (passo2Rows ?? []);
      return Promise.resolve(
        new Response(
          JSON.stringify({ jobComplete: true, totalBytesBilled: "10", rows }),
        ),
      );
    };
  };

  assertEquals(
    (await coletarPrevisaoWeatherNext({
      ...baseOpcoes,
      fetchFn: criarFetchSeq([{ f: [{ v: "invalido" }, { v: "48" }] }]),
    })).houveErroFatal,
    true,
  );
  assertEquals(
    (await coletarPrevisaoWeatherNext({
      ...baseOpcoes,
      fetchFn: criarFetchSeq(
        [{ f: [{ v: "2026-12-22T07:00:00Z" }, { v: "48" }] }],
        [{ f: [{ v: "2026-12-22T07:00:00Z" }, { v: null }, { v: "-19.3" }, { v: [] }] }],
      ),
    })).houveErroFatal,
    true,
  );
  assertEquals(
    (await coletarPrevisaoWeatherNext({
      ...baseOpcoes,
      fetchFn: criarFetchSeq(
        [{ f: [{ v: "2026-12-22T07:00:00Z" }, { v: "48" }] }],
        [{ f: [{ v: "2026-12-22T09:00:00Z" }, { v: "-43.6" }, { v: "-19.3" }, { v: [] }] }],
      ),
    })).houveErroFatal,
    true,
  );

  // Célula não solicitada NÃO interpola coordenadas na mensagem de erro/saúde
  const saudeCelula = new RegistroSaudeFontes();
  const rCel = await coletarPrevisaoWeatherNext({
    ...baseOpcoes,
    saude: saudeCelula,
    fetchFn: criarFetchSeq(
      [{ f: [{ v: "2026-12-22T07:00:00Z" }, { v: "48" }] }],
      [{ f: [{ v: "2026-12-22T07:00:00Z" }, { v: "-10.0" }, { v: "-10.0" }, { v: [] }] }],
    ),
  });
  assertEquals(rCel.houveErroFatal, true);
  assert(!(saudeCelula.paraJson().weathernext_3.detalhe ?? "").includes("-10.0"));

  // Zero células elegíveis no Passo 2
  assertEquals(
    (await coletarPrevisaoWeatherNext({
      ...baseOpcoes,
      fetchFn: criarFetchSeq(
        [{ f: [{ v: "2026-12-22T07:00:00Z" }, { v: "48" }] }],
        [],
      ),
    })).houveErroFatal,
    true,
  );

  // JSON compacto inválido: não-string, JSON malformado, não-array, < 23 colunas, hours = 0 e rejeição string
  const criarFetchSerieJson = (serieJsonBruto: unknown): typeof fetch =>
    criarFetchSeq(
      [{ f: [{ v: "2026-12-22T07:00:00Z" }, { v: "48" }] }],
      [{
        f: [
          { v: "2026-12-22T07:00:00Z" },
          { v: "-43.6" },
          { v: "-19.3" },
          { v: serieJsonBruto },
        ],
      }],
    );

  assertEquals(
    (await coletarPrevisaoWeatherNext({
      ...baseOpcoes,
      fetchFn: criarFetchSerieJson(123),
    })).houveErroFatal,
    true,
  );
  assertEquals(
    (await coletarPrevisaoWeatherNext({
      ...baseOpcoes,
      fetchFn: criarFetchSerieJson("{json-invalido"),
    })).houveErroFatal,
    true,
  );
  assertEquals(
    (await coletarPrevisaoWeatherNext({
      ...baseOpcoes,
      fetchFn: criarFetchSerieJson("{}"),
    })).houveErroFatal,
    true,
  );
  assertEquals(
    (await coletarPrevisaoWeatherNext({
      ...baseOpcoes,
      fetchFn: criarFetchSerieJson("[[1,25]]"),
    })).houveErroFatal,
    true,
  );
  const colunas23Zero = JSON.stringify([
    Array.from({ length: 23 }, (_, i) => (i === 0 ? 0 : null)),
  ]);
  assertEquals(
    (await coletarPrevisaoWeatherNext({
      ...baseOpcoes,
      fetchFn: criarFetchSerieJson(colunas23Zero),
    })).houveErroFatal,
    true,
  );
  assertEquals(
    (await coletarPrevisaoWeatherNext({
      ...baseOpcoes,
      fetchFn: () => Promise.reject("erro-string-nao-error"),
    })).houveErroFatal,
    true,
  );
});

Deno.test("coletor_previsao_weathernext: preserva totalBytesBilled do Passo 2 quando paginação falha pós-jobComplete (Issue #118)", async () => {
  const { sa, cacheTokens } = await criarCenarioFake();

  const executarCenario = async (cacheHitPasso2: boolean) => {
    let chamada = 0;
    let relogioMs = 0;
    const guarda = new GuardaOrcamentoExecucao({
      limiteWallClockMs: 500,
      agoraMs: () => relogioMs,
      lerCpuMs: () => 0,
    });
    const saude = new RegistroSaudeFontes();

    const res = await coletarPrevisaoWeatherNext({
      picos: [PICOS_BR[0]],
      credenciaisJson: sa.credenciaisJson,
      ultimoInitWeatherNextUtc: "2026-12-22T06:00:00Z",
      ultimaDataArquivadaUtc: "2026-12-21",
      agora: new Date("2026-12-22T15:00:00Z"),
      cacheTokens,
      guardaOrcamento: guarda,
      saude,
      fetchFn: (input) => {
        if (String(input).endsWith("/token")) {
          return Promise.resolve(
            new Response(JSON.stringify({ access_token: "tk", expires_in: 3600 })),
          );
        }
        chamada++;
        if (chamada === 1) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                jobComplete: true,
                totalBytesBilled: "10485760",
                rows: [{ f: [{ v: "2026-12-22T07:00:00Z" }, { v: "48" }] }],
              }),
            ),
          );
        }
        relogioMs = 900;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              jobComplete: true,
              jobReference: { jobId: "job_p2_interrompido" },
              cacheHit: cacheHitPasso2,
              totalBytesBilled: "500000000",
              totalRows: "197",
              pageToken: "pag_2",
              rows: [{
                f: [
                  { v: "2026-12-22T07:00:00Z" },
                  { v: "-43.6" },
                  { v: "-19.3" },
                  { v: "[]" },
                ],
              }],
            }),
          ),
        );
      },
    });
    return { res, detalhe: saude.paraJson().weathernext_3.detalhe ?? "" };
  };

  // 1. Sem cacheHit: soma Passo 1 (10_485_760) + Passo 2 cobrado antes da interrupção (500_000_000)
  const c1 = await executarCenario(false);
  assertEquals(c1.res.houveErroFatal, true);
  assertEquals(c1.res.bytesCobrados, 510_485_760);
  assertStringIncludes(c1.detalhe, "wall_clock");
  assertStringIncludes(c1.detalhe, "1 pág.");
  assertStringIncludes(c1.detalhe, "1/197 linhas");
  assert(!c1.detalhe.includes("-43.6") && !c1.detalhe.includes("-19.3"));

  // 2. Com cacheHit=true no Passo 2: contabiliza 0 para Passo 2, preservando apenas Passo 1
  const c2 = await executarCenario(true);
  assertEquals(c2.res.houveErroFatal, true);
  assertEquals(c2.res.bytesCobrados, 10_485_760);
});
