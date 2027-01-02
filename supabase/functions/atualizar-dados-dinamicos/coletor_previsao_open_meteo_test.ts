// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import http from "node:http";
import { RelatorSentryFake } from "../compartilhado/relator_sentry_fake.ts";
import {
  coletarPrevisaoOpenMeteo,
  MAX_FALHAS_CONSECUTIVAS_LOTES_OPEN_METEO,
  TAMANHO_LOTE_OPEN_METEO_PADRAO,
  TIMEOUT_OPEN_METEO_PADRAO_MS,
  TIMEOUT_PROXY_OPEN_METEO_PADRAO_MS,
} from "./coletor_previsao_open_meteo.ts";
import type { CelulaGradeClima } from "./grade_celulas_clima.ts";
import { GuardaOrcamentoExecucao } from "./registro_fontes_clima.ts";
import { RegistroSaudeFontes } from "./saude_fontes.ts";

const CELULAS_GFS: CelulaGradeClima[] = [
  { celulaId: "g0.25:-19.250,-43.500", gradeGraus: 0.25, latitude: -19.25, longitude: -43.5 },
  { celulaId: "g0.25:-23.000,-43.250", gradeGraus: 0.25, latitude: -23.0, longitude: -43.25 },
  { celulaId: "g0.25:-22.750,-46.500", gradeGraus: 0.25, latitude: -22.75, longitude: -46.5 },
];

Deno.test("coletor_previsao_open_meteo: agrupa células em lotes sem enviar elevation individual, captura elevation em altitude_modelo_m e omite vetores 100% nulos", async () => {
  const consultas: URL[] = [];
  const servidor = http.createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    consultas.push(u);
    const modelo = u.searchParams.get("models");
    const lats = (u.searchParams.get("latitude") ?? "").split(",").filter(Boolean);
    const montarItem = (idx: number) => ({
      elevation: idx === 2 ? null : 1050 + idx * 100,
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

    const resGfs = await coletarPrevisaoOpenMeteo({
      fonteId: "open_meteo_gfs",
      celulas: CELULAS_GFS,
      agora,
      urlBase: `${base}/v1/forecast`,
      saude,
    });
    assertEquals(resGfs.status, "ok");
    assertEquals(consultas.length, 1);
    assertEquals(consultas[0].searchParams.get("latitude"), "-19.25,-23,-22.75");
    assertEquals(consultas[0].searchParams.get("longitude"), "-43.5,-43.25,-46.5");
    assertEquals(consultas[0].searchParams.get("elevation"), null);
    assertEquals(consultas[0].searchParams.get("forecast_hours"), "120");
    const hourlyGfs = consultas[0].searchParams.get("hourly") ?? "";
    assert(hourlyGfs.includes("uv_index"));

    const s0 = resGfs.seriesPorCelula[CELULAS_GFS[0].celulaId];
    const s1 = resGfs.seriesPorCelula[CELULAS_GFS[1].celulaId];
    const s2 = resGfs.seriesPorCelula[CELULAS_GFS[2].celulaId];
    assertEquals(s0.latitude_celula, -19.25);
    assertEquals(s0.longitude_celula, -43.5);
    assertEquals(s0.altitude_modelo_m, 1050);
    assertEquals(s1.altitude_modelo_m, 1150);
    assertEquals(s2.altitude_modelo_m, null);
    assertEquals(s0.temp_c, [25.4, null]);
    assertEquals(s0.indice_uv, [6.2, 4.1]);
    assertEquals(s0.cobertura_nuvens_pct, [60, 75]);
    assertEquals(s0.nuvens_baixas_pct, [20, 35]);
    assertEquals(s0.radiacao_solar_direta_wm2, [380, 310]);
    assertEquals(s0.pressao_nivel_mar_hpa, [1014.2, 1013.8]);
    assertEquals(s0.rodada_modelo_utc, "");
    assertEquals(s0.inicio_utc, "2026-12-19T12:00:00Z");

    // ECMWF IFS 9 km usa models=ecmwf_ifs e AIFS omite prob_chuva_pct 100% nulo e uv_index
    consultas.length = 0;
    const resIfs = await coletarPrevisaoOpenMeteo({
      fonteId: "open_meteo_ecmwf_ifs",
      celulas: [CELULAS_GFS[0]],
      agora,
      urlBase: `${base}/v1/forecast`,
      saude,
    });
    assertEquals(resIfs.status, "ok");
    assertEquals(consultas[0].searchParams.get("models"), "ecmwf_ifs");
    assertEquals(resIfs.seriesPorCelula[CELULAS_GFS[0].celulaId].nome_fonte, "ECMWF IFS 9 km");

    consultas.length = 0;
    const resAifs = await coletarPrevisaoOpenMeteo({
      fonteId: "open_meteo_ecmwf_aifs",
      celulas: CELULAS_GFS.slice(0, 2),
      agora,
      urlBase: `${base}/v1/forecast`,
      tamanhoLote: 1,
      saude,
    });
    assertEquals(resAifs.status, "ok");
    assertEquals(consultas.length, 2);
    assertEquals(
      resAifs.seriesPorCelula[CELULAS_GFS[0].celulaId].prob_chuva_pct,
      undefined,
    );
    assertEquals(
      resAifs.seriesPorCelula[CELULAS_GFS[0].celulaId].indice_uv,
      undefined,
    );
  } finally {
    servidor.closeAllConnections?.();
    servidor.close();
  }
});

Deno.test("coletor_previsao_open_meteo: extrai reason/Retry-After em 429, trata falha parcial e nunca vaza celula_id em saude_fontes", async () => {
  let modo: "parcial" | "cota" | "falha_total" | "sem_hourly" = "parcial";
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
          reason: "Minutely API request limit exceeded.",
        }),
      );
      return;
    }
    if (modo === "sem_hourly") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ elevation: 800, hourly: {} }));
      return;
    }
    if (modo === "falha_total" || u.searchParams.get("latitude")?.includes("-23")) {
      res.writeHead(502).end("Bad Gateway");
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        elevation: 950,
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
      celulas: CELULAS_GFS.slice(0, 2),
      agora,
      urlBase: `${base}/v1/forecast`,
      saude: saudeParcial,
      tamanhoLote: 1,
    });
    assertEquals(resParcial.status, "parcial");
    assertEquals(Object.keys(resParcial.seriesPorCelula), [CELULAS_GFS[0].celulaId]);
    assertEquals(saudeParcial.paraJson().open_meteo_icon.status, "parcial");

    // Erro sem hourly.time não deve vazar celula_id nem coordenadas privadas no detalhe de saúde
    modo = "sem_hourly";
    const saudePrivacidade = new RegistroSaudeFontes(() => agora);
    const celulaPrivadaSentinela: CelulaGradeClima = {
      celulaId: "g0.25:-15.750,-47.750",
      gradeGraus: 0.25,
      latitude: -15.75,
      longitude: -47.75,
    };
    const resSemHourly = await coletarPrevisaoOpenMeteo({
      fonteId: "open_meteo_icon",
      celulas: [celulaPrivadaSentinela],
      agora,
      urlBase: `${base}/v1/forecast`,
      saude: saudePrivacidade,
    });
    assertEquals(resSemHourly.status, "falha");
    const detalheSaude = saudePrivacidade.paraJson().open_meteo_icon.detalhe ?? "";
    assert(!detalheSaude.includes(celulaPrivadaSentinela.celulaId));
    assert(!detalheSaude.includes("-15.75"));

    // HTTP 429 extrai reason + Retry-After e aborta imediatamente
    modo = "cota";
    chamadas = 0;
    const resCota = await coletarPrevisaoOpenMeteo({
      fonteId: "open_meteo_ukmo",
      celulas: CELULAS_GFS.slice(0, 2),
      agora,
      urlBase: `${base}/v1/forecast`,
      saude: new RegistroSaudeFontes(() => agora),
      tamanhoLote: 1,
    });
    assertEquals(resCota.status, "falha");
    assertEquals(resCota.abortadoPorCota, true);
    assertEquals(resCota.retryAfterSegundos, 900);
    assertStringIncludes(resCota.erroResumo ?? "", "HTTP 429");
    assertEquals(chamadas, 1);

    modo = "falha_total";
    const resFalha = await coletarPrevisaoOpenMeteo({
      fonteId: "open_meteo_gem",
      celulas: CELULAS_GFS.slice(0, 2),
      agora,
      urlBase: `${base}/v1/forecast`,
      saude: new RegistroSaudeFontes(() => agora),
    });
    assertEquals(resFalha.status, "falha");
    assertEquals(resFalha.abortadoPorCota, false);

    // Tamanho divergente falha explicitamente
    const resDivergente = await coletarPrevisaoOpenMeteo({
      fonteId: "open_meteo_ecmwf_ifs",
      celulas: CELULAS_GFS.slice(0, 2),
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

    let lancouInvalida = false;
    try {
      await coletarPrevisaoOpenMeteo({
        fonteId: "invalida" as "open_meteo_gfs",
        celulas: [CELULAS_GFS[0]],
        agora,
      });
    } catch {
      lancouInvalida = true;
    }
    assert(lancouInvalida);
  } finally {
    servidor.closeAllConnections?.();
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
          elevation: 1100,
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
          elevation: 1100,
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

    const resProxyOk = await coletarPrevisaoOpenMeteo({
      fonteId: "open_meteo_gfs",
      celulas: [CELULAS_GFS[0]],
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
    assertEquals(resProxyOk.seriesPorCelula[CELULAS_GFS[0].celulaId].temp_c, [21.5]);

    modoProxy = "erro_502";
    const resFallback = await coletarPrevisaoOpenMeteo({
      fonteId: "open_meteo_gfs",
      celulas: [CELULAS_GFS[0]],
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
    assertEquals(resFallback.seriesPorCelula[CELULAS_GFS[0].celulaId].temp_c, [22.5]);
    assertEquals(sentryFake.eventos.length, 1);
    assertEquals(sentryFake.eventos[0].fingerprint, ["open-meteo-proxy-fallback"]);

    modoProxy = "cota_429";
    chamadasDiretas = 0;
    sentryFake.limpar();
    const resCotaProxy = await coletarPrevisaoOpenMeteo({
      fonteId: "open_meteo_ukmo",
      celulas: [CELULAS_GFS[0]],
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
    servidor.closeAllConnections?.();
    servidor.close();
  }
});

Deno.test("coletor_previsao_open_meteo: fatia 67 células em lotes padrão de 25 (timeout padrão 20 s) e inclui número do lote em falha parcial sem vazar celula_id", async () => {
  assertEquals(TAMANHO_LOTE_OPEN_METEO_PADRAO, 25);
  assertEquals(TIMEOUT_OPEN_METEO_PADRAO_MS, 20_000);

  const celulas67: CelulaGradeClima[] = Array.from({ length: 67 }, (_, i) => {
    const lat = Number((-10 - i * 0.15).toFixed(3));
    const lon = Number((-40 - (i % 7) * 0.15).toFixed(3));
    return {
      celulaId: `g0.15:${lat.toFixed(3)},${lon.toFixed(3)}`,
      gradeGraus: 0.15,
      latitude: lat,
      longitude: lon,
    };
  });

  const tamanhosLotesRecebidos: number[] = [];
  let falharPrimeiroLote = false;
  const servidor = http.createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    const lats = (u.searchParams.get("latitude") ?? "").split(",").filter(Boolean);
    tamanhosLotesRecebidos.push(lats.length);
    if (falharPrimeiroLote && tamanhosLotesRecebidos.length === 1) {
      res.writeHead(504).end("Gateway Timeout");
      return;
    }
    const montarItem = () => ({
      elevation: 900,
      hourly: {
        time: ["2026-12-27T06:00"],
        temperature_2m: [24.0],
        precipitation: [0.0],
      },
    });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify(
        lats.length > 1 ? lats.map(() => montarItem()) : montarItem(),
      ),
    );
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

  try {
    const agora = new Date("2026-12-27T06:53:00.000Z");
    const saudeOk = new RegistroSaudeFontes(() => agora);
    const resOk = await coletarPrevisaoOpenMeteo({
      fonteId: "open_meteo_gem",
      celulas: celulas67,
      agora,
      urlBase: `${base}/v1/forecast`,
      saude: saudeOk,
    });
    assertEquals(resOk.status, "ok");
    assertEquals(Object.keys(resOk.seriesPorCelula).length, 67);
    assertEquals(tamanhosLotesRecebidos, [25, 25, 17]);
    assertStringIncludes(
      saudeOk.paraJson().open_meteo_gem.detalhe ?? "",
      "67 células (120 h, 3 lotes)",
    );

    // Falha apenas no lote 1/3 -> parcial identificando o lote sem vazar celula_id ou coordenadas
    tamanhosLotesRecebidos.length = 0;
    falharPrimeiroLote = true;
    const saudeParcial = new RegistroSaudeFontes(() => agora);
    const resParcial = await coletarPrevisaoOpenMeteo({
      fonteId: "open_meteo_gem",
      celulas: celulas67,
      agora,
      urlBase: `${base}/v1/forecast`,
      saude: saudeParcial,
    });
    assertEquals(resParcial.status, "parcial");
    assertEquals(Object.keys(resParcial.seriesPorCelula).length, 42);
    const detalheParcial = saudeParcial.paraJson().open_meteo_gem.detalhe ?? "";
    assertStringIncludes(detalheParcial, "42/67 células coletadas");
    assertStringIncludes(detalheParcial, "lote 1/3");
    assert(!detalheParcial.includes(celulas67[0].celulaId));
    assert(!detalheParcial.includes("-10.000"));
  } finally {
    servidor.closeAllConnections?.();
    servidor.close();
  }
});

Deno.test("coletor_previsao_open_meteo: timeout ou truncamento durante leitura do corpo HTTP 200 do proxy aciona fallback direto reportado ao Sentry", async () => {
  let chamadasProxy = 0;
  let chamadasDiretas = 0;
  const encerradoresStream: Array<() => void> = [];
  const servidor = http.createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    if (u.pathname === "/proxy/v1/forecast") {
      chamadasProxy++;
      // Devolve headers HTTP 200 imediatamente, mas segura o corpo além de timeoutMs
      res.writeHead(200, { "content-type": "application/json" });
      res.write('{"elevation":900,"hourly":');
      encerradoresStream.push(() => {
        if (!res.writableEnded) res.end();
      });
      return;
    }
    if (u.pathname === "/direto/v1/forecast") {
      chamadasDiretas++;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          elevation: 900,
          hourly: {
            time: ["2026-12-27T06:00"],
            temperature_2m: [23.1],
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
    const agora = new Date("2026-12-27T06:53:00.000Z");
    const sentryFake = new RelatorSentryFake();
    const res = await coletarPrevisaoOpenMeteo({
      fonteId: "open_meteo_gem",
      celulas: [CELULAS_GFS[0]],
      agora,
      urlBase: `${base}/direto/v1/forecast`,
      urlProxy: `${base}/proxy/v1/forecast`,
      tokenProxy: "segredo-vm",
      timeoutMs: 120,
      relatorSentry: sentryFake,
      dsnSentry: "https://pub@o1.ingest.sentry.io/999",
    });

    assertEquals(res.status, "ok");
    assertEquals(res.usouFallbackDireto, true);
    assertEquals(chamadasProxy, 1);
    assertEquals(chamadasDiretas, 1);
    assertEquals(res.seriesPorCelula[CELULAS_GFS[0].celulaId].temp_c, [23.1]);
    assertEquals(sentryFake.eventos.length, 1);
    assertEquals(sentryFake.eventos[0].fingerprint, ["open-meteo-proxy-fallback"]);
  } finally {
    for (const encerrar of encerradoresStream) encerrar();
    servidor.closeAllConnections?.();
    servidor.close();
  }
});

Deno.test("coletor_previsao_open_meteo: desativa proxy no mesmo tick após 1ª falha (1 evento Sentry) e aciona circuit-breaker após 2 lotes falhos consecutivos", async () => {
  assertEquals(MAX_FALHAS_CONSECUTIVAS_LOTES_OPEN_METEO, 2);

  const celulas4: CelulaGradeClima[] = [
    ...CELULAS_GFS,
    { celulaId: "g0.25:-25.500,-49.250", gradeGraus: 0.25, latitude: -25.5, longitude: -49.25 },
  ];

  let chamadasProxy = 0;
  let chamadasDiretas = 0;
  let modoDireto: "ok" | "falha_tudo" | "ok_so_lote1" = "ok";

  const fetchFake: typeof fetch = (input) => {
    const u = new URL(String(input));
    if (u.pathname.startsWith("/proxy")) {
      chamadasProxy++;
      return Promise.resolve(new Response("Proxy timeout", { status: 504 }));
    }
    chamadasDiretas++;
    if (
      modoDireto === "falha_tudo" ||
      (modoDireto === "ok_so_lote1" && chamadasDiretas > 1)
    ) {
      return Promise.resolve(new Response("Upstream timeout", { status: 504 }));
    }
    return Promise.resolve(
      new Response(
        JSON.stringify({
          elevation: 900,
          hourly: {
            time: ["2026-12-27T18:00"],
            temperature_2m: [22.0],
            precipitation: [0.0],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
  };

  const agora = new Date("2026-12-27T18:53:00.000Z");
  const sentryFake = new RelatorSentryFake();
  const dsn = "https://pub@o1.ingest.sentry.io/999";

  // 1. Proxy cai no lote 1, direto saudável -> proxy não é reconsultado nos lotes 2..4 (1 único evento Sentry)
  const rProxyOff = await coletarPrevisaoOpenMeteo({
    fonteId: "open_meteo_gem",
    celulas: celulas4,
    agora,
    tamanhoLote: 1,
    urlBase: "https://direto.local/v1/forecast",
    urlProxy: "https://proxy.local/proxy/v1/forecast",
    tokenProxy: "tok",
    relatorSentry: sentryFake,
    dsnSentry: dsn,
    fetchFn: fetchFake,
  });
  assertEquals(rProxyOff.status, "ok");
  assertEquals(rProxyOff.usouFallbackDireto, true);
  assertEquals(chamadasProxy, 1);
  assertEquals(chamadasDiretas, 4);
  assertEquals(sentryFake.eventos.length, 1);

  // 2. Proxy e direto falham -> circuit-breaker interrompe após 2 lotes falhos (sem varrer lotes 3 e 4)
  chamadasProxy = 0;
  chamadasDiretas = 0;
  modoDireto = "falha_tudo";
  sentryFake.limpar();
  const saudeCbFalha = new RegistroSaudeFontes(() => agora);
  const rCbFalha = await coletarPrevisaoOpenMeteo({
    fonteId: "open_meteo_gem",
    celulas: celulas4,
    agora,
    tamanhoLote: 1,
    urlBase: "https://direto.local/v1/forecast",
    urlProxy: "https://proxy.local/proxy/v1/forecast",
    tokenProxy: "tok",
    saude: saudeCbFalha,
    relatorSentry: sentryFake,
    dsnSentry: dsn,
    fetchFn: fetchFake,
  });
  assertEquals(rCbFalha.status, "falha");
  assertEquals(chamadasProxy, 1);
  assertEquals(chamadasDiretas, 2);
  assertEquals(sentryFake.eventos.length, 1);
  assertStringIncludes(rCbFalha.erroResumo ?? "", "circuit-breaker");

  // 3. Lote 1 OK, lotes 2 e 3 falham -> circuit-breaker pula lote 4 e devolve parcial 1/4
  chamadasProxy = 0;
  chamadasDiretas = 0;
  modoDireto = "ok_so_lote1";
  const saudeCbParcial = new RegistroSaudeFontes(() => agora);
  const rCbParcial = await coletarPrevisaoOpenMeteo({
    fonteId: "open_meteo_gem",
    celulas: celulas4,
    agora,
    tamanhoLote: 1,
    urlBase: "https://direto.local/v1/forecast",
    saude: saudeCbParcial,
    fetchFn: fetchFake,
  });
  assertEquals(rCbParcial.status, "parcial");
  assertEquals(chamadasDiretas, 3);
  assertEquals(Object.keys(rCbParcial.seriesPorCelula).length, 1);
  assertStringIncludes(
    saudeCbParcial.paraJson().open_meteo_gem.detalhe ?? "",
    "1/4 células coletadas",
  );
  assertStringIncludes(rCbParcial.erroResumo ?? "", "circuit-breaker");
});

Deno.test("coletor_previsao_open_meteo: respeita GuardaOrcamentoExecucao entre lotes e antes do fallback direto", async () => {
  const agora = new Date("2026-12-27T18:53:00.000Z");

  // 1. Estoura orçamento após lote 1 OK -> interrompe lotes 2 e 3 sem HTTP extra
  let relogioMs = 0;
  const guardaEntreLotes = new GuardaOrcamentoExecucao({
    limiteWallClockMs: 1_000,
    agoraMs: () => relogioMs,
    lerCpuMs: () => 0,
  });
  let chamadas = 0;
  const rParcialOrc = await coletarPrevisaoOpenMeteo({
    fonteId: "open_meteo_gem",
    celulas: CELULAS_GFS,
    agora,
    tamanhoLote: 1,
    guardaOrcamento: guardaEntreLotes,
    fetchFn: () => {
      chamadas++;
      relogioMs += 1_200;
      return Promise.resolve(
        new Response(
          JSON.stringify({
            elevation: 900,
            hourly: {
              time: ["2026-12-27T18:00"],
              temperature_2m: [22.0],
              precipitation: [0.0],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    },
  });
  assertEquals(chamadas, 1);
  assertEquals(rParcialOrc.status, "parcial");
  assertEquals(Object.keys(rParcialOrc.seriesPorCelula).length, 1);
  assertStringIncludes(rParcialOrc.erroResumo ?? "", "guarda de orçamento (wall_clock)");

  // 2. Estoura orçamento durante tentativa do proxy -> não gasta mais tempo no fallback direto
  let relogioProxyMs = 0;
  const guardaAntesDireto = new GuardaOrcamentoExecucao({
    limiteWallClockMs: 1_000,
    agoraMs: () => relogioProxyMs,
    lerCpuMs: () => 0,
  });
  let chamadasProxy = 0;
  let chamadasDiretas = 0;
  const rSemDireto = await coletarPrevisaoOpenMeteo({
    fonteId: "open_meteo_gem",
    celulas: CELULAS_GFS,
    agora,
    tamanhoLote: 1,
    urlBase: "https://direto.local/v1/forecast",
    urlProxy: "https://proxy.local/proxy/v1/forecast",
    tokenProxy: "tok",
    guardaOrcamento: guardaAntesDireto,
    relatorSentry: new RelatorSentryFake(),
    dsnSentry: "https://pub@o1.ingest.sentry.io/999",
    fetchFn: (input) => {
      const u = new URL(String(input));
      if (u.pathname.startsWith("/proxy")) {
        chamadasProxy++;
        relogioProxyMs += 1_500;
        return Promise.resolve(new Response("timeout", { status: 504 }));
      }
      chamadasDiretas++;
      return Promise.resolve(new Response("ok", { status: 200 }));
    },
  });
  assertEquals(chamadasProxy, 1);
  assertEquals(chamadasDiretas, 0);
  assertEquals(rSemDireto.status, "falha");
  assertStringIncludes(rSemDireto.erroResumo ?? "", "guarda de orçamento (wall_clock)");
});

Deno.test("coletor_previsao_open_meteo: reporta fallback proxy ao Sentry após buscarDireto diferenciando proxy_vm vs upstream_open_meteo vs orcamento_execucao (Issue #51)", async () => {
  const agora = new Date("2026-12-28T16:43:00.000Z");
  const dsn = "https://pub@o1.ingest.sentry.io/999";

  // 1. Proxy falha, direto responde 200 -> nivel warning, origem_falha=proxy_vm, resultado_fallback_direto=sucesso
  const sentrySucesso = new RelatorSentryFake();
  const rOk = await coletarPrevisaoOpenMeteo({
    fonteId: "open_meteo_ukmo",
    celulas: [CELULAS_GFS[0]],
    agora,
    urlBase: "https://direto.local/v1/forecast",
    urlProxy: "https://proxy.local/proxy/v1/forecast",
    tokenProxy: "tok",
    relatorSentry: sentrySucesso,
    dsnSentry: dsn,
    fetchFn: (input) => {
      if (String(input).includes("/proxy/")) {
        return Promise.reject(new DOMException("Signal timed out.", "TimeoutError"));
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            elevation: 900,
            hourly: {
              time: ["2026-12-28T16:00"],
              temperature_2m: [24.0],
              precipitation: [0.0],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    },
  });
  assertEquals(rOk.status, "ok");
  assertEquals(sentrySucesso.eventos.length, 1);
  assertEquals(sentrySucesso.eventos[0].nivel, "warning");
  assertEquals(sentrySucesso.eventos[0].tags?.origem_falha, "proxy_vm");
  assertEquals(sentrySucesso.eventos[0].extras?.resultado_fallback_direto, "sucesso");
  assert(typeof sentrySucesso.eventos[0].extras?.duracao_proxy_ms === "number");
  assert(typeof sentrySucesso.eventos[0].extras?.duracao_direto_ms === "number");

  // 2. Proxy falha e direto também falha -> nivel error, origem_falha=upstream_open_meteo, resultado_fallback_direto=erro
  const sentryErro = new RelatorSentryFake();
  const rErro = await coletarPrevisaoOpenMeteo({
    fonteId: "open_meteo_gem",
    celulas: [CELULAS_GFS[0]],
    agora,
    urlBase: "https://direto.local/v1/forecast",
    urlProxy: "https://proxy.local/proxy/v1/forecast",
    tokenProxy: "tok",
    relatorSentry: sentryErro,
    dsnSentry: dsn,
    fetchFn: () => Promise.reject(new DOMException("Signal timed out.", "TimeoutError")),
  });
  assertEquals(rErro.status, "falha");
  assertEquals(sentryErro.eventos.length, 1);
  assertEquals(sentryErro.eventos[0].nivel, "error");
  assertEquals(sentryErro.eventos[0].tags?.origem_falha, "upstream_open_meteo");
  assertEquals(sentryErro.eventos[0].extras?.resultado_fallback_direto, "erro");
  assertStringIncludes(String(sentryErro.eventos[0].extras?.motivo_direto ?? ""), "Signal timed out.");

  // 3. Proxy falha e direto devolve HTTP 429 (cota) -> nivel error, origem_falha=upstream_open_meteo, resultado_fallback_direto=cota
  const sentryCota = new RelatorSentryFake();
  const rCota = await coletarPrevisaoOpenMeteo({
    fonteId: "open_meteo_gfs",
    celulas: [CELULAS_GFS[0]],
    agora,
    urlBase: "https://direto.local/v1/forecast",
    urlProxy: "https://proxy.local/proxy/v1/forecast",
    tokenProxy: "tok",
    relatorSentry: sentryCota,
    dsnSentry: dsn,
    fetchFn: (input) =>
      String(input).includes("/proxy/")
        ? Promise.resolve(new Response("Gateway timeout", { status: 504 }))
        : Promise.resolve(
          new Response(JSON.stringify({ reason: "Rate limit" }), {
            status: 429,
            headers: { "retry-after": "120" },
          }),
        ),
  });
  assertEquals(rCota.abortadoPorCota, true);
  assertEquals(sentryCota.eventos.length, 1);
  assertEquals(sentryCota.eventos[0].nivel, "error");
  assertEquals(sentryCota.eventos[0].tags?.origem_falha, "upstream_open_meteo");
  assertEquals(sentryCota.eventos[0].extras?.resultado_fallback_direto, "cota");

  // 4. Proxy falha e guarda de orçamento estoura antes do direto -> nivel error, origem_falha=orcamento_execucao
  let relogioMs = 0;
  const sentryOrc = new RelatorSentryFake();
  await coletarPrevisaoOpenMeteo({
    fonteId: "open_meteo_icon",
    celulas: [CELULAS_GFS[0]],
    agora,
    urlBase: "https://direto.local/v1/forecast",
    urlProxy: "https://proxy.local/proxy/v1/forecast",
    tokenProxy: "tok",
    guardaOrcamento: new GuardaOrcamentoExecucao({
      limiteWallClockMs: 500,
      agoraMs: () => relogioMs,
      lerCpuMs: () => 0,
    }),
    relatorSentry: sentryOrc,
    dsnSentry: dsn,
    fetchFn: () => {
      relogioMs = 900;
      return Promise.resolve(new Response("timeout", { status: 504 }));
    },
  });
  assertEquals(sentryOrc.eventos.length, 1);
  assertEquals(sentryOrc.eventos[0].nivel, "error");
  assertEquals(sentryOrc.eventos[0].tags?.origem_falha, "orcamento_execucao");
  assertEquals(sentryOrc.eventos[0].extras?.resultado_fallback_direto, "orcamento_esgotado");
  assertEquals(sentryOrc.eventos[0].extras?.duracao_direto_ms, 0);
});

Deno.test("coletor_previsao_open_meteo: usa timeout reduzido dedicado para o proxy (12 s) preservando 20 s no fallback direto (Issue #51)", async () => {
  assertEquals(TIMEOUT_PROXY_OPEN_METEO_PADRAO_MS, 12_000);
  assertEquals(TIMEOUT_OPEN_METEO_PADRAO_MS, 20_000);

  // 1. Sem timeoutProxyMs explícito, registra timeout_proxy_ms=12000 nos extras do Sentry
  const sentryPadrao = new RelatorSentryFake();
  const agora = new Date("2027-01-01T10:43:00.000Z");
  const rPadrao = await coletarPrevisaoOpenMeteo({
    fonteId: "open_meteo_ukmo",
    celulas: [CELULAS_GFS[0]],
    agora,
    urlBase: "https://direto.local/v1/forecast",
    urlProxy: "https://proxy.local/proxy/v1/forecast",
    tokenProxy: "tok",
    relatorSentry: sentryPadrao,
    dsnSentry: "https://pub@o1.ingest.sentry.io/999",
    fetchFn: (input) => {
      if (String(input).includes("/proxy/")) {
        return Promise.reject(new DOMException("Signal timed out.", "TimeoutError"));
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            elevation: 900,
            hourly: {
              time: ["2027-01-01T10:00"],
              temperature_2m: [22.0],
              precipitation: [0.0],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    },
  });
  assertEquals(rPadrao.status, "ok");
  assertEquals(rPadrao.usouFallbackDireto, true);
  assertEquals(sentryPadrao.eventos[0].extras?.timeout_proxy_ms, 12_000);

  // 2. Com timeoutProxyMs curto (60 ms) e timeoutMs amplo (5000 ms), proxy travado aborta rápido e direto responde 200
  const encerradores: Array<() => void> = [];
  const servidor = http.createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    if (u.pathname === "/proxy/v1/forecast") {
      encerradores.push(() => {
        if (!res.writableEnded) res.end();
      });
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        elevation: 900,
        hourly: {
          time: ["2027-01-01T10:00"],
          temperature_2m: [21.0],
          precipitation: [0.0],
        },
      }),
    );
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

  try {
    const sentryCurto = new RelatorSentryFake();
    const rCurto = await coletarPrevisaoOpenMeteo({
      fonteId: "open_meteo_ukmo",
      celulas: [CELULAS_GFS[0]],
      agora,
      urlBase: `${base}/direto/v1/forecast`,
      urlProxy: `${base}/proxy/v1/forecast`,
      tokenProxy: "tok",
      timeoutProxyMs: 60,
      timeoutMs: 5_000,
      relatorSentry: sentryCurto,
      dsnSentry: "https://pub@o1.ingest.sentry.io/999",
    });
    assertEquals(rCurto.status, "ok");
    assertEquals(rCurto.usouFallbackDireto, true);
    assertEquals(sentryCurto.eventos[0].extras?.timeout_proxy_ms, 60);
    assertEquals(sentryCurto.eventos[0].tags?.origem_falha, "proxy_vm");
  } finally {
    for (const encerrar of encerradores) encerrar();
    servidor.closeAllConnections?.();
    servidor.close();
  }
});
