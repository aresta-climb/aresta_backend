// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import http from "node:http";
import { RelatorSentryFake } from "../compartilhado/relator_sentry_fake.ts";
import { coletarPrevisaoOpenMeteo } from "./coletor_previsao_open_meteo.ts";
import { RegistroSaudeFontes } from "./saude_fontes.ts";
import type { PicoCoordenada } from "./tipos_clima.ts";

const PICOS: PicoCoordenada[] = [
  { id: "br_mg_cipo", latitude: -19.34, longitude: -43.62 },
  { id: "br_rj_urca", latitude: -22.95, longitude: -43.16 },
  { id: "br_sp_pedra_bela", latitude: -22.79, longitude: -46.44 },
];

Deno.test("coletor_previsao_open_meteo: agrupa picos em lotes multi-coordenadas preservando elevation individual, uv_index no GFS e omitindo vetores 100% nulos", async () => {
  const consultas: URL[] = [];
  const servidor = http.createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    consultas.push(u);
    const modelo = u.searchParams.get("models");
    const lats = (u.searchParams.get("latitude") ?? "").split(",").filter(Boolean);
    const montarItem = (idx: number) => ({
      hourly: {
        time: ["2026-12-19T12:00", "2026-12-19T13:00"],
        temperature_2m: [25.4 - idx, null],
        dew_point_2m: [18.1, 18.5],
        relative_humidity_2m: [65, 68],
        precipitation: [0.0, 1.2 + idx],
        precipitation_probability:
          modelo === "ecmwf_aifs025_single" ? [null, null] : [20, 80],
        wind_speed_10m: [10.5, 12.0],
        wind_gusts_10m: [15.0, 18.0],
        wind_direction_10m: [90, 95],
        shortwave_radiation: [500, 420],
        weather_code: [3, null],
        cloud_cover: [60, 75],
        cloud_cover_low: [20, 35],
        direct_radiation: [380, 310],
        pressure_msl: [1014.2, 1013.8],
        ...(modelo === "gfs_seamless" ? { uv_index: [6.2, 4.1] } : {}),
      },
    });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify(
        lats.length > 1 ? lats.map((_v, idx) => montarItem(idx)) : montarItem(0),
      ),
    );
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

  try {
    const agora = new Date("2026-12-19T12:03:00.000Z");
    const saude = new RegistroSaudeFontes(() => agora);

    // 1. Todos os 3 picos com altitude conhecida -> 1 única requisição em lote!
    const resTodosAlt = await coletarPrevisaoOpenMeteo({
      fonteId: "open_meteo_gfs",
      picos: PICOS,
      altitudesPorPico: {
        br_mg_cipo: 1120.4,
        br_rj_urca: 396,
        br_sp_pedra_bela: 1121,
      },
      agora,
      urlBase: `${base}/v1/forecast`,
      saude,
    });
    assertEquals(resTodosAlt.status, "ok");
    assertEquals(consultas.length, 1);
    assertEquals(consultas[0].searchParams.get("latitude"), "-19.34,-22.95,-22.79");
    assertEquals(consultas[0].searchParams.get("longitude"), "-43.62,-43.16,-46.44");
    assertEquals(consultas[0].searchParams.get("elevation"), "1120,396,1121");
    assertEquals(consultas[0].searchParams.get("forecast_hours"), "384");
    const hourlyGfs = consultas[0].searchParams.get("hourly") ?? "";
    assert(hourlyGfs.includes("uv_index"));
    assert(hourlyGfs.includes("cloud_cover"));
    assert(hourlyGfs.includes("cloud_cover_low"));
    assert(hourlyGfs.includes("direct_radiation"));
    assert(hourlyGfs.includes("pressure_msl"));
    assertEquals(resTodosAlt.seriesPorPico.br_mg_cipo.temp_c, [25.4, null]);
    assertEquals(resTodosAlt.seriesPorPico.br_rj_urca.temp_c, [24.4, null]);
    assertEquals(resTodosAlt.seriesPorPico.br_sp_pedra_bela.temp_c, [23.4, null]);
    assertEquals(resTodosAlt.seriesPorPico.br_mg_cipo.indice_uv, [6.2, 4.1]);
    assertEquals(resTodosAlt.seriesPorPico.br_mg_cipo.cobertura_nuvens_pct, [60, 75]);
    assertEquals(resTodosAlt.seriesPorPico.br_mg_cipo.nuvens_baixas_pct, [20, 35]);
    assertEquals(resTodosAlt.seriesPorPico.br_mg_cipo.radiacao_solar_direta_wm2, [380, 310]);
    assertEquals(resTodosAlt.seriesPorPico.br_mg_cipo.pressao_nivel_mar_hpa, [1014.2, 1013.8]);
    assertEquals(resTodosAlt.seriesPorPico.br_mg_cipo.rodada_modelo_utc, "");
    assertEquals(resTodosAlt.seriesPorPico.br_mg_cipo.inicio_utc, "2026-12-19T12:00:00Z");

    // 2. Mistura de picos com e sem altitude separa em sub-lotes para preservar elevation exato
    consultas.length = 0;
    const resMisto = await coletarPrevisaoOpenMeteo({
      fonteId: "open_meteo_ecmwf_aifs",
      picos: PICOS.slice(0, 2),
      altitudesPorPico: { br_mg_cipo: 1120 },
      agora,
      urlBase: `${base}/v1/forecast`,
      saude,
    });
    assertEquals(resMisto.status, "ok");
    assertEquals(consultas.length, 2);
    assertEquals(consultas[0].searchParams.get("forecast_hours"), "360");
    assertEquals(consultas[0].searchParams.get("elevation"), "1120");
    assertEquals(consultas[1].searchParams.get("elevation"), null);
    assertEquals(resMisto.seriesPorPico.br_mg_cipo.resolucao_nativa_horas, 6);
    assertEquals(resMisto.seriesPorPico.br_mg_cipo.prob_chuva_pct, undefined);
    assertEquals(resMisto.seriesPorPico.br_mg_cipo.indice_uv, undefined);
  } finally {
    servidor.close();
  }
});

Deno.test("coletor_previsao_open_meteo: extrai reason/Retry-After em HTTP 429, trata falha parcial entre lotes e rejeita payload inconsistente", async () => {
  let modo: "parcial" | "cota" | "falha_total" = "parcial";
  let chamadas = 0;
  const servidor = http.createServer((req, res) => {
    chamadas++;
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    if (modo === "cota") {
      res.writeHead(429, {
        "content-type": "application/json",
        "retry-after": "900",
      });
      res.end(
        JSON.stringify({
          error: true,
          reason: "Minutely API request limit exceeded. Please try again in one minute.",
        }),
      );
      return;
    }
    if (modo === "falha_total" || u.searchParams.get("latitude")?.includes("-22.95")) {
      res.writeHead(502).end("Bad Gateway");
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        hourly: {
          time: ["2026-12-19T12:00"],
          temperature_2m: [22.0],
          precipitation: [0.0],
        },
      }),
    );
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

  try {
    const agora = new Date("2026-12-19T12:03:00.000Z");
    const saudeParcial = new RegistroSaudeFontes(() => agora);
    const resParcial = await coletarPrevisaoOpenMeteo({
      fonteId: "open_meteo_icon",
      picos: PICOS.slice(0, 2),
      agora,
      urlBase: `${base}/v1/forecast`,
      saude: saudeParcial,
      tamanhoLote: 1,
    });
    assertEquals(resParcial.status, "parcial");
    assertEquals(Object.keys(resParcial.seriesPorPico), ["br_mg_cipo"]);
    assertEquals(saudeParcial.paraJson().open_meteo_icon.status, "parcial");

    // HTTP 429 extrai reason + Retry-After e aborta imediatamente antes do próximo lote
    modo = "cota";
    chamadas = 0;
    const saudeCota = new RegistroSaudeFontes(() => agora);
    const resCota = await coletarPrevisaoOpenMeteo({
      fonteId: "open_meteo_ukmo",
      picos: PICOS.slice(0, 2),
      agora,
      urlBase: `${base}/v1/forecast`,
      saude: saudeCota,
      tamanhoLote: 1,
    });
    assertEquals(resCota.status, "falha");
    assertEquals(resCota.abortadoPorCota, true);
    assertEquals(resCota.retryAfterSegundos, 900);
    assertStringIncludes(resCota.erroResumo ?? "", "HTTP 429");
    assertStringIncludes(resCota.erroResumo ?? "", "Minutely API request limit exceeded");
    assertEquals(chamadas, 1);

    // Falha em 100% dos lotes
    modo = "falha_total";
    const saudeFalha = new RegistroSaudeFontes(() => agora);
    const resFalha = await coletarPrevisaoOpenMeteo({
      fonteId: "open_meteo_gem",
      picos: PICOS.slice(0, 2),
      agora,
      urlBase: `${base}/v1/forecast`,
      saude: saudeFalha,
      tamanhoLote: 2,
    });
    assertEquals(resFalha.status, "falha");
    assertEquals(resFalha.abortadoPorCota, false);

    // Resposta com tamanho divergente do lote falha explicitamente
    const resDivergente = await coletarPrevisaoOpenMeteo({
      fonteId: "open_meteo_ecmwf_ifs",
      picos: PICOS.slice(0, 2),
      agora,
      fetchFn: () =>
        Promise.resolve(
          new Response(
            JSON.stringify([
              { hourly: { time: ["2026-12-19T12:00"], temperature_2m: [20] } },
            ]),
            { status: 200 },
          ),
        ),
    });
    assertEquals(resDivergente.status, "falha");

    // Fonte desconhecida lança erro Fail-Fast
    let lancouInvalida = false;
    try {
      await coletarPrevisaoOpenMeteo({
        fonteId: "invalida" as "open_meteo_gfs",
        picos: [PICOS[0]],
        agora,
      });
    } catch {
      lancouInvalida = true;
    }
    assert(lancouInvalida);
  } finally {
    servidor.close();
  }
});

Deno.test("coletor_previsao_open_meteo: usa proxy autenticado com fallback direto reportado ao Sentry em falha do proxy (sem fallback em 429)", async () => {
  let modoProxy: "ok" | "erro_502" | "cota_429" = "ok";
  let chamadasProxy = 0;
  let chamadasDiretas = 0;
  let authRecebidaProxy = "";
  let cfClientIdProxy = "";
  let cfClientSecretProxy = "";
  let cfClientIdDireto = "";

  const servidor = http.createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    if (u.pathname === "/proxy/v1/forecast") {
      chamadasProxy++;
      authRecebidaProxy = String(req.headers.authorization ?? "");
      cfClientIdProxy = String(req.headers["cf-access-client-id"] ?? "");
      cfClientSecretProxy = String(req.headers["cf-access-client-secret"] ?? "");
      if (modoProxy === "erro_502") {
        res.writeHead(502).end("Tunnel down");
        return;
      }
      if (modoProxy === "cota_429") {
        res.writeHead(429, { "retry-after": "120" }).end(
          JSON.stringify({ reason: "Hourly API request limit exceeded" }),
        );
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          hourly: {
            time: ["2026-12-19T12:00"],
            temperature_2m: [21.5],
            precipitation: [0.0],
          },
        }),
      );
      return;
    }
    if (u.pathname === "/direto/v1/forecast") {
      chamadasDiretas++;
      cfClientIdDireto = String(req.headers["cf-access-client-id"] ?? "");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          hourly: {
            time: ["2026-12-19T12:00"],
            temperature_2m: [22.5],
            precipitation: [0.0],
          },
        }),
      );
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

  try {
    const agora = new Date("2026-12-19T12:03:00.000Z");
    const sentryFake = new RelatorSentryFake();
    const dsn = "https://pub@o1.ingest.sentry.io/999";

    // 1. Proxy saudável: envia Bearer token + Service Token CF Access, 0 chamadas diretas, 0 eventos Sentry
    const resProxyOk = await coletarPrevisaoOpenMeteo({
      fonteId: "open_meteo_gfs",
      picos: [PICOS[0]],
      agora,
      urlBase: `${base}/direto/v1/forecast`,
      urlProxy: `${base}/proxy/v1/forecast`,
      tokenProxy: "segredo-vm",
      cfAccessClientId: "svc-id-openmeteo.access",
      cfAccessClientSecret: "svc-secret-openmeteo",
      relatorSentry: sentryFake,
      dsnSentry: dsn,
    });
    assertEquals(resProxyOk.status, "ok");
    assertEquals(chamadasProxy, 1);
    assertEquals(chamadasDiretas, 0);
    assertEquals(authRecebidaProxy, "Bearer segredo-vm");
    assertEquals(cfClientIdProxy, "svc-id-openmeteo.access");
    assertEquals(cfClientSecretProxy, "svc-secret-openmeteo");
    assertEquals(sentryFake.eventos.length, 0);
    assertEquals(resProxyOk.seriesPorPico.br_mg_cipo.temp_c, [21.5]);

    // 2. Proxy falha (HTTP 502): reporta ao Sentry e cai para chamada direta (sem vazar CF Access para Open-Meteo)
    modoProxy = "erro_502";
    const resFallback = await coletarPrevisaoOpenMeteo({
      fonteId: "open_meteo_gfs",
      picos: [PICOS[0]],
      agora,
      urlBase: `${base}/direto/v1/forecast`,
      urlProxy: `${base}/proxy/v1/forecast`,
      tokenProxy: "segredo-vm",
      cfAccessClientId: "svc-id-openmeteo.access",
      cfAccessClientSecret: "svc-secret-openmeteo",
      relatorSentry: sentryFake,
      dsnSentry: dsn,
    });
    assertEquals(resFallback.status, "ok");
    assertEquals(resFallback.usouFallbackDireto, true);
    assertEquals(chamadasDiretas, 1);
    assertEquals(cfClientIdDireto, "");
    assertEquals(resFallback.seriesPorPico.br_mg_cipo.temp_c, [22.5]);
    assertEquals(sentryFake.eventos.length, 1);
    assertEquals(sentryFake.eventos[0].fingerprint, ["open-meteo-proxy-fallback"]);
    assertEquals(sentryFake.eventos[0].tags.origem_falha, "proxy_vm");

    // 3. HTTP 429 repassado pelo proxy NÃO dispara fallback direto nem evento de falha do proxy
    modoProxy = "cota_429";
    chamadasDiretas = 0;
    sentryFake.limpar();
    const resCotaProxy = await coletarPrevisaoOpenMeteo({
      fonteId: "open_meteo_ukmo",
      picos: [PICOS[0]],
      agora,
      urlBase: `${base}/direto/v1/forecast`,
      urlProxy: `${base}/proxy/v1/forecast`,
      tokenProxy: "segredo-vm",
      relatorSentry: sentryFake,
      dsnSentry: dsn,
    });
    assertEquals(resCotaProxy.status, "falha");
    assertEquals(resCotaProxy.abortadoPorCota, true);
    assertEquals(resCotaProxy.retryAfterSegundos, 120);
    assertEquals(chamadasDiretas, 0);
    assertEquals(sentryFake.eventos.length, 0);
  } finally {
    servidor.close();
  }
});
