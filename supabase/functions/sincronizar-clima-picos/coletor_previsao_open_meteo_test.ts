// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals } from "@std/assert";
import http from "node:http";
import { coletarPrevisaoOpenMeteo } from "./coletor_previsao_open_meteo.ts";
import { RegistroSaudeFontes } from "./saude_fontes.ts";
import type { PicoCoordenada } from "./tipos_clima.ts";

const PICOS: PicoCoordenada[] = [
  { id: "br_mg_cipo", latitude: -19.34, longitude: -43.62 },
  { id: "br_rj_urca", latitude: -22.95, longitude: -43.16 },
];

Deno.test("coletor_previsao_open_meteo: coleta 1 req/pico com uv_index no GFS, omite variáveis 100% nulas e mantém rodada_modelo_utc vazia", async () => {
  const consultas: string[] = [];
  const servidor = http.createServer((req, res) => {
    consultas.push(req.url ?? "");
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    const modelo = u.searchParams.get("models");
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        hourly: {
          time: ["2026-12-19T12:00", "2026-12-19T13:00"],
          temperature_2m: [25.4, null],
          dew_point_2m: [18.1, 18.5],
          relative_humidity_2m: [65, 68],
          precipitation: [0.0, 1.2],
          precipitation_probability: modelo === "ecmwf_aifs025_single" ? [null, null] : [20, 80],
          wind_speed_10m: [10.5, 12.0],
          wind_gusts_10m: [15.0, 18.0],
          wind_direction_10m: [90, 95],
          shortwave_radiation: [500, 420],
          weather_code: [3, null],
          ...(modelo === "gfs_seamless" ? { uv_index: [6.2, 4.1] } : {}),
        },
      }),
    );
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

  try {
    const agora = new Date("2026-12-19T12:03:00.000Z");
    const saude = new RegistroSaudeFontes(() => agora);

    const resGfs = await coletarPrevisaoOpenMeteo({
      fonteId: "open_meteo_gfs",
      picos: PICOS,
      altitudesPorPico: { br_mg_cipo: 1120 },
      agora,
      urlBase: `${base}/v1/forecast`,
      saude,
    });
    assertEquals(resGfs.status, "ok");
    assertEquals(resGfs.abortadoPorCota, false);
    assertEquals(Object.keys(resGfs.seriesPorPico).length, 2);
    const serieCipo = resGfs.seriesPorPico.br_mg_cipo;
    assertEquals(serieCipo.fonte_id, "open_meteo_gfs");
    assertEquals(serieCipo.nome_fonte, "NOAA GFS Seamless");
    assertEquals(serieCipo.rodada_modelo_utc, "");
    assertEquals(serieCipo.inicio_utc, "2026-12-19T12:00:00Z");
    assertEquals(serieCipo.passo_horas, 1);
    assertEquals(serieCipo.horizonte_horas, 2);
    assertEquals(serieCipo.resolucao_nativa_horas, 1);
    assertEquals(serieCipo.temp_c, [25.4, null]);
    assertEquals(serieCipo.codigo_wmo, [3, null]);
    assertEquals(serieCipo.indice_uv, [6.2, 4.1]);
    assert(consultas.some((c) => c.includes("elevation=1120")));
    assert(consultas.some((c) => c.includes("uv_index")));

    // Modelo AIFS com precipitation_probability 100% nula omite o vetor
    const resAifs = await coletarPrevisaoOpenMeteo({
      fonteId: "open_meteo_ecmwf_aifs",
      picos: [PICOS[0]],
      agora,
      urlBase: `${base}/v1/forecast`,
      saude,
    });
    assertEquals(resAifs.seriesPorPico.br_mg_cipo.resolucao_nativa_horas, 6);
    assertEquals(resAifs.seriesPorPico.br_mg_cipo.prob_chuva_pct, undefined);
    assertEquals(resAifs.seriesPorPico.br_mg_cipo.indice_uv, undefined);
  } finally {
    servidor.close();
  }
});

Deno.test("coletor_previsao_open_meteo: trata falha parcial sem abortar e aborta imediatamente em HTTP 429/403", async () => {
  let modo: "parcial" | "cota" | "falha_total" = "parcial";
  let chamadas = 0;
  const servidor = http.createServer((req, res) => {
    chamadas++;
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    if (modo === "cota") {
      res.writeHead(429).end("Too Many Requests");
      return;
    }
    if (modo === "falha_total" || u.searchParams.get("latitude") === "-22.95") {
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
      picos: PICOS,
      agora,
      urlBase: `${base}/v1/forecast`,
      saude: saudeParcial,
      concorrencia: 1,
    });
    assertEquals(resParcial.status, "parcial");
    assertEquals(Object.keys(resParcial.seriesPorPico), ["br_mg_cipo"]);
    assertEquals(saudeParcial.paraJson().open_meteo_icon.status, "parcial");

    // HTTP 429 aborta imediatamente sem disparar o segundo pico
    modo = "cota";
    chamadas = 0;
    const saudeCota = new RegistroSaudeFontes(() => agora);
    const resCota = await coletarPrevisaoOpenMeteo({
      fonteId: "open_meteo_ukmo",
      picos: PICOS,
      agora,
      urlBase: `${base}/v1/forecast`,
      saude: saudeCota,
      concorrencia: 1,
    });
    assertEquals(resCota.status, "falha");
    assertEquals(resCota.abortadoPorCota, true);
    assertEquals(chamadas, 1);
    assertEquals(saudeCota.paraJson().open_meteo_ukmo.status, "falha");

    // Falha em 100% dos picos
    modo = "falha_total";
    const saudeFalha = new RegistroSaudeFontes(() => agora);
    const resFalha = await coletarPrevisaoOpenMeteo({
      fonteId: "open_meteo_gem",
      picos: PICOS,
      agora,
      urlBase: `${base}/v1/forecast`,
      saude: saudeFalha,
      concorrencia: 1,
    });
    assertEquals(resFalha.status, "falha");
    assertEquals(resFalha.abortadoPorCota, false);

    // Resposta sem hourly.time falha explicitamente
    const resSemHourly = await coletarPrevisaoOpenMeteo({
      fonteId: "open_meteo_ecmwf_ifs",
      picos: [PICOS[0]],
      agora,
      fetchFn: () => Promise.resolve(new Response(JSON.stringify({}), { status: 200 })),
    });
    assertEquals(resSemHourly.status, "falha");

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
