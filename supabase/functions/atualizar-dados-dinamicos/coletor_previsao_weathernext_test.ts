// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals } from "@std/assert";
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
} from "./coletor_previsao_weathernext.ts";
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
  const sa = await gerarCredenciaisServiceAccountFake("https://oauth2.fake.local/token");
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
    estadoAtual: { mes: "2026-12", bytesMes: LIMIAR_ALERTA_COTA_BIGQUERY_BYTES - 10 },
    bytesNovos: 100,
    agora: agoraDez,
    relatorSentry: sentry,
    dsnSentry: "https://pub@o1.ingest.sentry.io/1",
  });
  assertEquals(c2.alertouNestaChamada, true);
  assertEquals(c2.ultimoAlertaEm, agoraDez.toISOString());
  assertEquals(sentry.eventos.length, 1);
  assertEquals(sentry.eventos[0].nivel, "warning");

  // Deduplica alerta 10 min depois
  const c3 = await acumularCotaMensalBigQuery({
    estadoAtual: c2,
    bytesNovos: 10_000_000,
    agora: new Date("2026-12-22T15:10:00Z"),
    relatorSentry: sentry,
    dsnSentry: "https://pub@o1.ingest.sentry.io/1",
  });
  assertEquals(c3.alertouNestaChamada, false);
  assertEquals(sentry.eventos.length, 1);

  // Virada de mês UTC zera acumulador e limpa ultimoAlertaEm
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
    agora: new Date("2026-12-22T13:50:00Z"), // janela 06Z abre às 13:55Z
    saude,
    fetchFn: fake.criarFetchFn(),
    cacheTokens,
  });

  assertEquals(res.houveErroFatal, false);
  assertEquals(res.rodadasColetadas.length, 0);
  assertEquals(res.bytesCobrados, 0);
  assertEquals(fake.chamadas.length, 0);
});

Deno.test("coletor_previsao_weathernext: coleta 2 passos filtrando países restritos, convertendo 21 métricas arredondadas e replicando células 0.1°", async () => {
  const { sa, fake, cacheTokens } = await criarCenarioFake();
  const picos = [
    { id: "br_mg_cipo_a", latitude: -19.34, longitude: -43.62 },
    { id: "br_mg_cipo_b", latitude: -19.31, longitude: -43.58 }, // mesma célula -19.3,-43.6
    { id: "jp_mizugaki", latitude: 35.89, longitude: 138.59 }, // bloqueado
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
              total_precipitation_1hr_mean: "NaN", // vira null (nunca 0)
              u_component_of_wind_10m_mean: -3.0, // 90°
              v_component_of_wind_10m_mean: 0.0,
            },
            2: {
              u_component_of_wind_10m_mean: 0.0001, // arredonda 360 -> 0°
              v_component_of_wind_10m_mean: -10.0,
            },
            3: {
              u_component_of_wind_10m_mean: null, // vento_dir -> null
              v_component_of_wind_10m_mean: null,
            },
          }),
        },
        { lat: 35.9, lon: 138.6, horas: criarHorasFake(48) },
      ],
    },
    {
      initTimeUtc: "2026-12-22T07:00:00Z",
      horizonteHoras: 48,
      celulas: [{ lat: -19.3, lon: -43.6, horas: criarHorasFake(50) }], // recorta intermediária em 48h
    },
  ]);

  const agora = new Date("2026-12-22T14:20:00Z");
  const saude = new RegistroSaudeFontes(() => agora);
  const res = await coletarPrevisaoWeatherNext({
    picos,
    credenciaisJson: sa.credenciaisJson,
    ultimoInitWeatherNextUtc: "2026-12-22T05:00:00Z",
    ultimaDataArquivadaUtc: "2026-12-21",
    agora,
    saude,
    fetchFn: fake.criarFetchFn(),
    cacheTokens,
  });

  assertEquals(res.houveErroFatal, false);
  assertEquals(res.rodadasColetadas.length, 2);
  assertEquals(res.ultimoInitCandidatoUtc, "2026-12-22T07:00:00Z");
  assertEquals(res.bytesCobrados, 10_485_760 + 850_000_000);
  assertEquals(saude.paraJson().weathernext_3.status, "ok");

  const rodada06 = res.rodadasColetadas[0];
  assertEquals(Object.keys(rodada06.previsoes_por_pico).sort(), ["br_mg_cipo_a", "br_mg_cipo_b"]);
  assertEquals(rodada06.previsoes_por_pico.jp_mizugaki, undefined);
  const s06 = rodada06.previsoes_por_pico.br_mg_cipo_a;
  assertEquals(s06.horizonte_horas, 360);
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

  assertEquals(res.rodadasColetadas[1].previsoes_por_pico.br_mg_cipo_a.horizonte_horas, 48);
  assertEquals(res.rodadasColetadas[1].previsoes_por_pico.br_mg_cipo_a.temp_c?.length, 48);
});

Deno.test("coletor_previsao_weathernext: isola falha de credencial ausente sem lançar exceção", async () => {
  const saude = new RegistroSaudeFontes(() => new Date("2026-12-22T15:00:00Z"));
  const res = await coletarPrevisaoWeatherNext({
    picos: PICOS_BR,
    credenciaisJson: "",
    ultimoInitWeatherNextUtc: null,
    ultimaDataArquivadaUtc: null,
    agora: new Date("2026-12-22T15:00:00Z"),
    saude,
  });

  assertEquals(res.houveErroFatal, true);
  assertEquals(saude.paraJson().weathernext_3.status, "falha");
});

Deno.test("coletor_previsao_weathernext: retorna 0 bytes e status ok quando todos os picos estão em países restritos", async () => {
  const { sa, fake, cacheTokens } = await criarCenarioFake();
  const saude = new RegistroSaudeFontes();

  const res = await coletarPrevisaoWeatherNext({
    picos: [{ id: "jp_mizugaki", latitude: 35.89, longitude: 138.59 }],
    credenciaisJson: sa.credenciaisJson,
    ultimoInitWeatherNextUtc: null,
    ultimaDataArquivadaUtc: null,
    agora: new Date("2026-12-22T15:13:00Z"),
    saude,
    fetchFn: fake.criarFetchFn(),
    cacheTokens,
  });

  assertEquals(res.houveErroFatal, false);
  assertEquals(res.bytesCobrados, 0);
  assertEquals(saude.paraJson().weathernext_3.status, "ok");
});

Deno.test("coletor_previsao_weathernext: inicia em cold-start (agora - 8h truncado) quando cursor anterior é nulo", async () => {
  const { sa, fake, cacheTokens } = await criarCenarioFake();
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

  const res = await coletarPrevisaoWeatherNext({
    picos: PICOS_BR,
    credenciaisJson: sa.credenciaisJson,
    ultimoInitWeatherNextUtc: null,
    ultimaDataArquivadaUtc: null,
    agora: new Date("2026-12-22T15:13:00Z"),
    saude: new RegistroSaudeFontes(),
    fetchFn: fake.criarFetchFn(),
    cacheTokens,
  });

  assertEquals(res.rodadasColetadas.length, 1);
  assertEquals(res.ultimoInitCandidatoUtc, "2026-12-22T07:00:00Z");
});

Deno.test("coletor_previsao_weathernext: retém coleta e alerta Sentry quando Passo 1 retorna horizonte parcial há mais de 1h", async () => {
  const { sa, fake, cacheTokens } = await criarCenarioFake();
  fake.definirRodadasDisponiveis([
    { initTimeUtc: "2026-12-22T06:00:00Z", horizonteHoras: 120, celulas: [] },
  ]);
  const sentry = new RelatorSentryFake();

  const res = await coletarPrevisaoWeatherNext({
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

  assertEquals(res.houveErroFatal, false);
  assertEquals(res.rodadasColetadas.length, 0);
  assertEquals(res.ultimoInitCandidatoUtc, "2026-12-22T05:00:00Z");
  assert(
    sentry.eventos.some((e) =>
      e.fingerprint?.includes("weathernext-horizonte-menor-que-esperado")
    ),
  );
});

Deno.test("coletor_previsao_weathernext: registra status parcial e alerta Sentry quando Passo 2 omite célula esperada", async () => {
  const { sa, fake, cacheTokens } = await criarCenarioFake();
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
  const sentry = new RelatorSentryFake();
  const saude = new RegistroSaudeFontes();

  const res = await coletarPrevisaoWeatherNext({
    picos: PICOS_BR,
    credenciaisJson: sa.credenciaisJson,
    ultimoInitWeatherNextUtc: "2026-12-22T06:00:00Z",
    ultimaDataArquivadaUtc: "2026-12-21",
    agora: new Date("2026-12-22T14:30:00Z"),
    saude,
    relatorSentry: sentry,
    dsnSentry: "https://pub@o1.ingest.sentry.io/1",
    fetchFn: fake.criarFetchFn(),
    cacheTokens,
  });

  assertEquals(res.rodadasColetadas.length, 1);
  assertEquals(saude.paraJson().weathernext_3.status, "parcial");
  assert(sentry.eventos.some((e) => e.fingerprint?.includes("weathernext-celula-faltante")));
});

Deno.test("coletor_previsao_weathernext: aguarda rodada alvo quando rodada posterior está disponível há menos de 2h", async () => {
  const { sa, fake, cacheTokens } = await criarCenarioFake();
  fake.definirRodadasDisponiveis([
    {
      initTimeUtc: "2026-12-22T07:00:00Z",
      horizonteHoras: 48,
      celulas: [{ lat: -19.3, lon: -43.6, horas: criarHorasFake(48) }],
    },
  ]);

  const res = await coletarPrevisaoWeatherNext({
    picos: PICOS_BR,
    credenciaisJson: sa.credenciaisJson,
    ultimoInitWeatherNextUtc: "2026-12-22T05:00:00Z",
    ultimaDataArquivadaUtc: "2026-12-21",
    agora: new Date("2026-12-22T14:30:00Z"),
    saude: new RegistroSaudeFontes(),
    fetchFn: fake.criarFetchFn(),
    cacheTokens,
  });

  assertEquals(res.rodadasColetadas.length, 0);
  assertEquals(res.lacunasPuladas.length, 0);
  assertEquals(res.ultimoInitCandidatoUtc, "2026-12-22T05:00:00Z");
});

Deno.test("coletor_previsao_weathernext: pula lacuna permanente e coleta rodada posterior madura há mais de 2h", async () => {
  const { sa, fake, cacheTokens } = await criarCenarioFake();
  fake.definirRodadasDisponiveis([
    {
      initTimeUtc: "2026-12-22T08:00:00Z",
      horizonteHoras: 48,
      celulas: [
        { lat: -19.3, lon: -43.6, horas: criarHorasFake(48) },
        { lat: -22.9, lon: -43.2, horas: criarHorasFake(48) },
      ],
    },
  ]);
  const sentry = new RelatorSentryFake();
  const saude = new RegistroSaudeFontes();

  const res = await coletarPrevisaoWeatherNext({
    picos: PICOS_BR,
    credenciaisJson: sa.credenciaisJson,
    ultimoInitWeatherNextUtc: "2026-12-22T06:00:00Z",
    ultimaDataArquivadaUtc: "2026-12-21",
    agora: new Date("2026-12-22T17:30:00Z"),
    saude,
    relatorSentry: sentry,
    dsnSentry: "https://pub@o1.ingest.sentry.io/1",
    fetchFn: fake.criarFetchFn(),
    cacheTokens,
  });

  assertEquals(res.lacunasPuladas, ["2026-12-22T07:00:00Z"]);
  assertEquals(res.rodadasColetadas.length, 1);
  assertEquals(res.ultimoInitCandidatoUtc, "2026-12-22T08:00:00Z");
  assertEquals(saude.paraJson().weathernext_3.status, "parcial");
});

Deno.test("coletor_previsao_weathernext: aguarda rodada principal (06Z) até 4h após janela mesmo quando intermediária (07Z) já superou 2h, e pula após > 4h", async () => {
  const { sa, fake, cacheTokens } = await criarCenarioFake();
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

  // 06Z abre 13:55Z (+4h = 17:55Z); 07Z abre 14:10Z (+2h = 16:10Z).
  // Às 16:30Z: 07Z já tem > 2h, mas 06Z tem apenas 2h35 (< 4h) -> deve aguardar!
  const resAguardando = await coletarPrevisaoWeatherNext({
    picos: PICOS_BR,
    credenciaisJson: sa.credenciaisJson,
    ultimoInitWeatherNextUtc: "2026-12-22T05:00:00Z",
    ultimaDataArquivadaUtc: "2026-12-21",
    agora: new Date("2026-12-22T16:30:00Z"),
    saude: new RegistroSaudeFontes(),
    fetchFn: fake.criarFetchFn(),
    cacheTokens,
  });

  assertEquals(resAguardando.rodadasColetadas.length, 0);
  assertEquals(resAguardando.lacunasPuladas.length, 0);
  assertEquals(resAguardando.ultimoInitCandidatoUtc, "2026-12-22T05:00:00Z");

  // Às 18:00Z: 06Z superou 4h após sua janela (13:55Z + 4h = 17:55Z) e 07Z já está madura (> 2h) -> pula 06Z e coleta 07Z!
  const sentry = new RelatorSentryFake();
  const saudePulo = new RegistroSaudeFontes();
  const resPulando = await coletarPrevisaoWeatherNext({
    picos: PICOS_BR,
    credenciaisJson: sa.credenciaisJson,
    ultimoInitWeatherNextUtc: "2026-12-22T05:00:00Z",
    ultimaDataArquivadaUtc: "2026-12-21",
    agora: new Date("2026-12-22T18:00:00Z"),
    saude: saudePulo,
    relatorSentry: sentry,
    dsnSentry: "https://pub@o1.ingest.sentry.io/1",
    fetchFn: fake.criarFetchFn(),
    cacheTokens,
  });

  assertEquals(resPulando.lacunasPuladas, ["2026-12-22T06:00:00Z"]);
  assertEquals(resPulando.rodadasColetadas.length, 1);
  assertEquals(resPulando.ultimoInitCandidatoUtc, "2026-12-22T07:00:00Z");
  assertEquals(saudePulo.paraJson().weathernext_3.status, "parcial");
  assert(
    sentry.eventos.some((e) =>
      e.fingerprint?.includes("weathernext-lacuna-permanente")
    ),
  );
});

Deno.test("coletor_previsao_weathernext: marca lacuna permanente e avança 1h quando Passo 1 permanece vazio por mais de 12h", async () => {
  const { sa, fake, cacheTokens } = await criarCenarioFake();
  const saude = new RegistroSaudeFontes();

  const res = await coletarPrevisaoWeatherNext({
    picos: PICOS_BR,
    credenciaisJson: sa.credenciaisJson,
    ultimoInitWeatherNextUtc: "2026-12-22T05:00:00Z",
    ultimaDataArquivadaUtc: "2026-12-21",
    agora: new Date("2026-12-23T02:30:00Z"),
    saude,
    fetchFn: fake.criarFetchFn(),
    cacheTokens,
  });

  assertEquals(res.lacunasPuladas, ["2026-12-22T06:00:00Z"]);
  assertEquals(res.ultimoInitCandidatoUtc, "2026-12-22T06:00:00Z");
  assertEquals(saude.paraJson().weathernext_3.status, "parcial");
});

Deno.test("coletor_previsao_weathernext: salta atraso > 24h e jamais consulta datas já arquivadas", async () => {
  const { sa, fake, cacheTokens } = await criarCenarioFake();
  const sentry = new RelatorSentryFake();
  const saude = new RegistroSaudeFontes();

  const res = await coletarPrevisaoWeatherNext({
    picos: PICOS_BR,
    credenciaisJson: sa.credenciaisJson,
    ultimoInitWeatherNextUtc: "2026-12-18T10:00:00Z",
    ultimaDataArquivadaUtc: "2026-12-21",
    agora: new Date("2026-12-24T15:13:00Z"),
    saude,
    relatorSentry: sentry,
    dsnSentry: "https://pub@o1.ingest.sentry.io/1",
    fetchFn: fake.criarFetchFn(),
    cacheTokens,
  });

  assertEquals(res.houveErroFatal, false);
  assert(res.lacunasPuladas.length > 0);
  assertEquals(res.ultimoInitCandidatoUtc, "2026-12-24T06:00:00Z");
  assertEquals(saude.paraJson().weathernext_3.status, "parcial");
});

Deno.test("coletor_previsao_weathernext: registra lacuna sem chamar BigQuery quando cursor arquivado salta para janela futura", async () => {
  const { sa, fake, cacheTokens } = await criarCenarioFake();

  const res = await coletarPrevisaoWeatherNext({
    picos: PICOS_BR,
    credenciaisJson: sa.credenciaisJson,
    ultimoInitWeatherNextUtc: "2026-12-21T20:00:00Z",
    ultimaDataArquivadaUtc: "2026-12-21",
    agora: new Date("2026-12-22T02:00:00Z"),
    saude: new RegistroSaudeFontes(),
    fetchFn: fake.criarFetchFn(),
    cacheTokens,
  });

  assertEquals(res.bytesCobrados, 0);
  assertEquals(res.lacunasPuladas.length, 1);
  assertEquals(fake.chamadas.length, 0);
});

Deno.test("coletor_previsao_weathernext: falha isoladamente quando Passo 2 retorna zero células elegíveis", async () => {
  const { sa, fake, cacheTokens } = await criarCenarioFake();
  fake.definirRodadasDisponiveis([
    { initTimeUtc: "2026-12-22T07:00:00Z", horizonteHoras: 48, celulas: [] },
  ]);

  const res = await coletarPrevisaoWeatherNext({
    picos: PICOS_BR,
    credenciaisJson: sa.credenciaisJson,
    ultimoInitWeatherNextUtc: "2026-12-22T06:00:00Z",
    ultimaDataArquivadaUtc: "2026-12-21",
    agora: new Date("2026-12-22T14:30:00Z"),
    saude: new RegistroSaudeFontes(),
    fetchFn: fake.criarFetchFn(),
    cacheTokens,
  });

  assertEquals(res.houveErroFatal, true);
});

Deno.test("coletor_previsao_weathernext: falha Fail-Fast (isolada) diante de linha malformada ou rodada/célula inesperada no BigQuery", async () => {
  const { sa, cacheTokens } = await criarCenarioFake();
  const baseOpcoes = {
    picos: PICOS_BR,
    credenciaisJson: sa.credenciaisJson,
    ultimoInitWeatherNextUtc: "2026-12-22T06:00:00Z",
    ultimaDataArquivadaUtc: "2026-12-21",
    agora: new Date("2026-12-22T14:30:00Z"),
    cacheTokens,
  };

  const criarFetchSeq = (passo1Rows: unknown[], passo2Rows?: unknown[]): typeof fetch => {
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
        new Response(JSON.stringify({ jobComplete: true, totalBytesBilled: "10", rows })),
      );
    };
  };

  // 1. Linha inválida no Passo 1
  const rP1 = await coletarPrevisaoWeatherNext({
    ...baseOpcoes,
    fetchFn: criarFetchSeq([{ f: [{ v: "invalido" }, { v: "48" }] }]),
  });
  assertEquals(rP1.houveErroFatal, true);

  // 2. Linha malformada no Passo 2 (coordenada nula)
  const rP2Coord = await coletarPrevisaoWeatherNext({
    ...baseOpcoes,
    fetchFn: criarFetchSeq(
      [{ f: [{ v: "2026-12-22T07:00:00Z" }, { v: "48" }] }],
      [{ f: [{ v: "2026-12-22T07:00:00Z" }, { v: null }, { v: "-19.3" }, { v: [] }] }],
    ),
  });
  assertEquals(rP2Coord.houveErroFatal, true);

  // 3. Rodada não solicitada no Passo 2
  const rP2Init = await coletarPrevisaoWeatherNext({
    ...baseOpcoes,
    fetchFn: criarFetchSeq(
      [{ f: [{ v: "2026-12-22T07:00:00Z" }, { v: "48" }] }],
      [{ f: [{ v: "2026-12-22T09:00:00Z" }, { v: "-43.6" }, { v: "-19.3" }, { v: [] }] }],
    ),
  });
  assertEquals(rP2Init.houveErroFatal, true);

  // 4. Célula não solicitada no Passo 2
  const rP2Celula = await coletarPrevisaoWeatherNext({
    ...baseOpcoes,
    fetchFn: criarFetchSeq(
      [{ f: [{ v: "2026-12-22T07:00:00Z" }, { v: "48" }] }],
      [{ f: [{ v: "2026-12-22T07:00:00Z" }, { v: "-10.0" }, { v: "-10.0" }, { v: [] }] }],
    ),
  });
  assertEquals(rP2Celula.houveErroFatal, true);
});

Deno.test("coletor_previsao_weathernext: falha Fail-Fast (isolada) quando struct de passos horários é inválido, incompleto ou com hours < 1", async () => {
  const { sa, cacheTokens } = await criarCenarioFake();
  const baseOpcoes = {
    picos: PICOS_BR,
    credenciaisJson: sa.credenciaisJson,
    ultimoInitWeatherNextUtc: "2026-12-22T06:00:00Z",
    ultimaDataArquivadaUtc: "2026-12-21",
    agora: new Date("2026-12-22T14:30:00Z"),
    cacheTokens,
  };

  const criarFetchStruct = (structBruto: unknown): typeof fetch => {
    let n = 0;
    return (input) => {
      if (String(input).endsWith("/token")) {
        return Promise.resolve(
          new Response(JSON.stringify({ access_token: "tk", expires_in: 3600 })),
        );
      }
      n++;
      const rows = n === 1
        ? [{ f: [{ v: "2026-12-22T07:00:00Z" }, { v: "48" }] }]
        : [{ f: [{ v: "2026-12-22T07:00:00Z" }, { v: "-43.6" }, { v: "-19.3" }, { v: structBruto }] }];
      return Promise.resolve(
        new Response(JSON.stringify({ jobComplete: true, totalBytesBilled: "10", rows })),
      );
    };
  };

  // 1. Não é array
  assertEquals(
    (await coletarPrevisaoWeatherNext({ ...baseOpcoes, fetchFn: criarFetchStruct("nao-array") }))
      .houveErroFatal,
    true,
  );

  // 2. Item com menos de 24 colunas
  assertEquals(
    (await coletarPrevisaoWeatherNext({
      ...baseOpcoes,
      fetchFn: criarFetchStruct([{ v: { f: [{ v: "1" }] } }]),
    })).houveErroFatal,
    true,
  );

  // 3. Item com hours = 0 (< 1)
  const colunas24Zero = Array.from({ length: 24 }, (_, i) => ({ v: i === 0 ? "0" : null }));
  assertEquals(
    (await coletarPrevisaoWeatherNext({
      ...baseOpcoes,
      fetchFn: criarFetchStruct([{ v: { f: colunas24Zero } }]),
    })).houveErroFatal,
    true,
  );

  // 4. Exceção não-Error sanitizada corretamente
  assertEquals(
    (await coletarPrevisaoWeatherNext({
      ...baseOpcoes,
      fetchFn: () => Promise.reject("erro-string-nao-error"),
    })).houveErroFatal,
    true,
  );
});
