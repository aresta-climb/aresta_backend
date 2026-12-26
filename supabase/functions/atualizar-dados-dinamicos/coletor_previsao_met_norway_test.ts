// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals } from "@std/assert";
import http from "node:http";
import { coletarPrevisaoMetNorway } from "./coletor_previsao_met_norway.ts";
import type { CelulaGradeClima } from "./grade_celulas_clima.ts";
import { RegistroSaudeFontes } from "./saude_fontes.ts";

const CELULA_PUBLICA: CelulaGradeClima = {
  celulaId: "g0.09:-19.350,-43.650",
  gradeGraus: 0.09,
  latitude: -19.35,
  longitude: -43.65,
};

const CELULA_PRIVADA: CelulaGradeClima = {
  celulaId: "g0.09:-15.750,-47.880",
  gradeGraus: 0.09,
  latitude: -15.75,
  longitude: -47.88,
};

Deno.test("coletor_previsao_met_norway: envia User-Agent sem altitude individual, captura geometry.coordinates[2] em altitude_modelo_m e honra Expires/HTTP 304", async () => {
  const requisicoes: Array<{
    url: string;
    userAgent: string;
    ifModifiedSince?: string;
  }> = [];
  let modo: "200" | "304" | "429" = "200";

  const servidor = http.createServer((req, res) => {
    requisicoes.push({
      url: req.url ?? "",
      userAgent: String(req.headers["user-agent"] ?? ""),
      ifModifiedSince: req.headers["if-modified-since"] as string | undefined,
    });
    if (modo === "429") {
      res.writeHead(429).end("Rate limit");
      return;
    }
    if (modo === "304") {
      res.writeHead(304, {
        Expires: "Sat, 19 Dec 2026 22:00:00 GMT",
      }).end();
      return;
    }
    res.writeHead(200, {
      "content-type": "application/json",
      Expires: "Sat, 19 Dec 2026 14:00:00 GMT",
      "Last-Modified": "Sat, 19 Dec 2026 11:45:00 GMT",
    });
    res.end(
      JSON.stringify({
        geometry: { type: "Point", coordinates: [-43.65, -19.35, 1085] },
        properties: {
          meta: { updated_at: "2026-12-19T11:30:00Z" },
          timeseries: [
            {
              time: "2026-12-19T12:00:00Z",
              data: {
                instant: {
                  details: {
                    air_temperature: 24.5,
                    dew_point_temperature: 17.2,
                    relative_humidity: 72.0,
                    wind_speed: 5.0,
                    wind_from_direction: 120.0,
                    ultraviolet_index_clear_sky: 8.4,
                    fog_area_fraction: 12.5,
                  },
                },
                next_1_hours: {
                  details: { precipitation_amount: 1.4 },
                },
              },
            },
            {
              time: "2026-12-19T14:00:00Z",
              data: {
                instant: {
                  details: {
                    air_temperature: 26.0,
                    wind_speed: 2.5,
                  },
                },
                next_6_hours: {
                  details: { precipitation_amount: 3.0 },
                },
              },
            },
          ],
        },
      }),
    );
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

  try {
    const agora1 = new Date("2026-12-19T12:03:00Z");
    const saude1 = new RegistroSaudeFontes(() => agora1);
    const res1 = await coletarPrevisaoMetNorway({
      celulas: [CELULA_PUBLICA],
      cacheAnterior: {},
      seriesAnterioresPorCelula: {},
      agora: agora1,
      urlBase: `${base}/complete`,
      saude: saude1,
    });
    assertEquals(res1.status, "ok");
    assert(requisicoes[0].userAgent.includes("ArestaClimb"));
    assert(requisicoes[0].url.includes("lat=-19.3500"));
    assert(requisicoes[0].url.includes("lon=-43.6500"));
    assert(!requisicoes[0].url.includes("altitude="));

    const serie = res1.seriesPorCelula[CELULA_PUBLICA.celulaId];
    assertEquals(serie.fonte_id, "met_norway");
    assertEquals(serie.latitude_celula, -19.35);
    assertEquals(serie.longitude_celula, -43.65);
    assertEquals(serie.altitude_modelo_m, 1085);
    assertEquals(serie.rodada_modelo_utc, "2026-12-19T11:30:00Z");
    assertEquals(serie.inicio_utc, "2026-12-19T12:00:00Z");
    assertEquals(serie.horizonte_horas, 3);
    assertEquals(serie.temp_c, [24.5, null, 26.0]);
    assertEquals(serie.vento_kmh, [18.0, null, 9.0]);
    assertEquals(serie.chuva_mm, [1.4, null, 3.0]);
    assertEquals(serie.ponto_orvalho_c, [17.2, null, null]);
    assertEquals(serie.indice_uv_ceu_limpo, [8.4, null, null]);
    assertEquals(serie.neblina_pct, [12.5, null, null]);
    assertEquals(serie.rajada_kmh, undefined);
    assertEquals(
      res1.cacheAtualizado[CELULA_PUBLICA.celulaId].ultima_rodada_modelo_utc,
      "2026-12-19T11:30:00Z",
    );
    assertEquals(
      res1.cacheAtualizado[CELULA_PUBLICA.celulaId].ultimo_inicio_utc,
      "2026-12-19T12:00:00Z",
    );

    // Dentro da janela Expires: zero nova chamada HTTP
    const agora2 = new Date("2026-12-19T13:00:00Z");
    const res2 = await coletarPrevisaoMetNorway({
      celulas: [CELULA_PUBLICA],
      cacheAnterior: res1.cacheAtualizado,
      seriesAnterioresPorCelula: res1.seriesPorCelula,
      agora: agora2,
      urlBase: `${base}/complete`,
      saude: new RegistroSaudeFontes(() => agora2),
    });
    assertEquals(requisicoes.length, 1);
    assertEquals(
      res2.seriesPorCelula[CELULA_PUBLICA.celulaId].coletado_em,
      serie.coletado_em,
    );
    assertEquals(res2.atualizadosNaRodada, 0);

    // Após Expires com HTTP 304: envia If-Modified-Since e preserva série
    modo = "304";
    const agora3 = new Date("2026-12-19T15:00:00Z");
    const res3 = await coletarPrevisaoMetNorway({
      celulas: [CELULA_PUBLICA],
      cacheAnterior: res1.cacheAtualizado,
      seriesAnterioresPorCelula: res1.seriesPorCelula,
      agora: agora3,
      urlBase: `${base}/complete`,
      saude: new RegistroSaudeFontes(() => agora3),
    });
    assertEquals(requisicoes.length, 2);
    assertEquals(requisicoes[1].ifModifiedSince, "Sat, 19 Dec 2026 11:45:00 GMT");
    assertEquals(res3.atualizadosNaRodada, 0);
    assertEquals(Object.keys(res3.seriesAtualizadasPorCelula).length, 0);

    // Após Expires com HTTP 200 mas mesma rodada: preserva série anterior
    modo = "200";
    const agoraMesma = new Date("2026-12-19T22:30:00Z");
    const resMesma = await coletarPrevisaoMetNorway({
      celulas: [CELULA_PUBLICA],
      cacheAnterior: res3.cacheAtualizado,
      seriesAnterioresPorCelula: res3.seriesPorCelula,
      agora: agoraMesma,
      urlBase: `${base}/complete`,
      saude: new RegistroSaudeFontes(() => agoraMesma),
    });
    assertEquals(resMesma.atualizadosNaRodada, 0);
    assertEquals(Object.keys(resMesma.seriesAtualizadasPorCelula).length, 0);

    // HTTP 429 aborta com abortadoPorCota = true
    modo = "429";
    const agora4 = new Date("2026-12-19T23:00:00Z");
    const res4 = await coletarPrevisaoMetNorway({
      celulas: [CELULA_PUBLICA],
      cacheAnterior: res3.cacheAtualizado,
      seriesAnterioresPorCelula: res3.seriesPorCelula,
      agora: agora4,
      urlBase: `${base}/complete`,
      saude: new RegistroSaudeFontes(() => agora4),
    });
    assertEquals(res4.status, "falha");
    assertEquals(res4.abortadoPorCota, true);

    // Falha parcial + geometry sem altitude (altitude_modelo_m = null) + payloads malformados
    let chamadaParcial = 0;
    const resParcial = await coletarPrevisaoMetNorway({
      celulas: [CELULA_PUBLICA, CELULA_PRIVADA],
      cacheAnterior: {},
      seriesAnterioresPorCelula: {},
      agora: agora4,
      urlBase: `${base}/complete`,
      saude: new RegistroSaudeFontes(() => agora4),
      concorrencia: 1,
      fetchFn: () => {
        if (chamadaParcial++ === 0) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                properties: {
                  meta: { updated_at: "2026-12-19T22:00:00Z" },
                  timeseries: [
                    {
                      time: "2026-12-19T23:00:00Z",
                      data: {
                        instant: {
                          details: {
                            air_temperature: 20,
                            wind_speed_of_gust: 10,
                          },
                        },
                      },
                    },
                    { time: "invalido", data: {} },
                    { time: "2026-12-19T22:00:00Z", data: {} },
                  ],
                },
              }),
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(new Response("erro", { status: 500 }));
      },
    });
    assertEquals(resParcial.status, "parcial");
    assertEquals(resParcial.seriesPorCelula[CELULA_PUBLICA.celulaId].altitude_modelo_m, null);
    assertEquals(resParcial.seriesPorCelula[CELULA_PUBLICA.celulaId].rajada_kmh, [36]);

    // Respostas malformadas
    const resSemTs = await coletarPrevisaoMetNorway({
      celulas: [CELULA_PUBLICA],
      cacheAnterior: {},
      seriesAnterioresPorCelula: {},
      agora: agora4,
      fetchFn: () => Promise.resolve(new Response(JSON.stringify({}), { status: 200 })),
    });
    assertEquals(resSemTs.status, "falha");

    const resDataInv = await coletarPrevisaoMetNorway({
      celulas: [CELULA_PUBLICA],
      cacheAnterior: {},
      seriesAnterioresPorCelula: {},
      agora: agora4,
      fetchFn: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({ properties: { timeseries: [{ time: "invalido" }] } }),
            { status: 200 },
          ),
        ),
    });
    assertEquals(resDataInv.status, "falha");
  } finally {
    servidor.closeAllConnections?.();
    servidor.close();
  }
});

Deno.test("coletor_previsao_met_norway: aplica Expires, If-Modified-Since -> 304 e mesmaRodada em célula exclusiva de calibração sem serieAnterior em estado_celulas_clima", async () => {
  let modo: "200" | "304" = "200";
  let chamadas = 0;
  let ultimoIfModifiedSince: string | null = null;
  const payload = {
    geometry: { type: "Point", coordinates: [-47.88, -15.75, 1020] },
    properties: {
      meta: { updated_at: "2026-12-22T06:00:00Z" },
      timeseries: [
        {
          time: "2026-12-22T06:00:00Z",
          data: {
            instant: {
              details: {
                air_temperature: 21.0,
                cloud_area_fraction: 62.5,
                cloud_area_fraction_low: 18.0,
                air_pressure_at_sea_level: 1015.4,
              },
            },
            next_1_hours: { details: { precipitation_amount: 0.0 } },
          },
        },
        {
          time: "2026-12-31T06:00:00Z", // +216 h (> 120 h)
          data: {
            instant: {
              details: {
                air_temperature: 27.5,
                cloud_area_fraction: 10.0,
                air_pressure_at_sea_level: 1011.2,
              },
            },
            next_6_hours: { details: { precipitation_amount: 1.8 } },
          },
        },
      ],
    },
  };

  const fetchFake: typeof fetch = (_input, init) => {
    chamadas++;
    const h = (init?.headers ?? {}) as Record<string, string>;
    ultimoIfModifiedSince = h["If-Modified-Since"] ?? null;
    if (modo === "304") {
      return Promise.resolve(
        new Response(null, {
          status: 304,
          headers: { Expires: "Tue, 22 Dec 2026 09:00:00 GMT" },
        }),
      );
    }
    return Promise.resolve(
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: {
          "content-type": "application/json",
          Expires: "Tue, 22 Dec 2026 07:00:00 GMT",
          "Last-Modified": "Tue, 22 Dec 2026 06:05:00 GMT",
        },
      }),
    );
  };

  // 1. Primeira coleta da célula privada -> HTTP 200, grava horizonte completo (217 h) e metadados no cache
  const saude1 = new RegistroSaudeFontes(() => new Date("2026-12-22T06:10:00Z"));
  const r1 = await coletarPrevisaoMetNorway({
    celulas: [CELULA_PRIVADA],
    cacheAnterior: {},
    seriesAnterioresPorCelula: {},
    agora: new Date("2026-12-22T06:10:00Z"),
    saude: saude1,
    fetchFn: fetchFake,
  });
  assertEquals(r1.status, "ok");
  assertEquals(r1.atualizadosNaRodada, 1);
  assertEquals(r1.seriesAtualizadasPorCelula[CELULA_PRIVADA.celulaId].horizonte_horas, 217);
  assertEquals(r1.seriesAtualizadasPorCelula[CELULA_PRIVADA.celulaId].altitude_modelo_m, 1020);
  assertEquals(r1.cacheAtualizado[CELULA_PRIVADA.celulaId].ultima_rodada_modelo_utc, "2026-12-22T06:00:00Z");

  // 2. Próximo tick dentro do Expires SEM serieAnterior (célula privada não fica em estado_celulas_clima) -> 0 HTTP!
  const rExpires = await coletarPrevisaoMetNorway({
    celulas: [CELULA_PRIVADA],
    cacheAnterior: r1.cacheAtualizado,
    seriesAnterioresPorCelula: {},
    agora: new Date("2026-12-22T06:30:00Z"),
    fetchFn: fetchFake,
  });
  assertEquals(rExpires.status, "ok");
  assertEquals(chamadas, 1);
  assertEquals(rExpires.atualizadosNaRodada, 0);
  assertEquals(Object.keys(rExpires.seriesAtualizadasPorCelula).length, 0);

  // 3. Após Expires com HTTP 304 SEM serieAnterior -> envia If-Modified-Since, status ok, 0 atualizados
  modo = "304";
  const r304 = await coletarPrevisaoMetNorway({
    celulas: [CELULA_PRIVADA],
    cacheAnterior: r1.cacheAtualizado,
    seriesAnterioresPorCelula: {},
    agora: new Date("2026-12-22T07:30:00Z"),
    fetchFn: fetchFake,
  });
  assertEquals(r304.status, "ok");
  assertEquals(chamadas, 2);
  assertEquals(ultimoIfModifiedSince, "Tue, 22 Dec 2026 06:05:00 GMT");
  assertEquals(r304.atualizadosNaRodada, 0);
  assertEquals(Object.keys(r304.seriesAtualizadasPorCelula).length, 0);
  assertEquals(r304.cacheAtualizado[CELULA_PRIVADA.celulaId].ultima_rodada_modelo_utc, "2026-12-22T06:00:00Z");
  assertEquals(r304.cacheAtualizado[CELULA_PRIVADA.celulaId].ultimo_horizonte_horas, 217);

  // 4. Após novo Expires com HTTP 200 mas mesma rodada SEM serieAnterior -> detecta mesmaRodada via cache!
  modo = "200";
  const r200Repetido = await coletarPrevisaoMetNorway({
    celulas: [CELULA_PRIVADA],
    cacheAnterior: r304.cacheAtualizado,
    seriesAnterioresPorCelula: {},
    agora: new Date("2026-12-22T09:30:00Z"),
    fetchFn: fetchFake,
  });
  assertEquals(r200Repetido.status, "ok");
  assertEquals(chamadas, 3);
  assertEquals(r200Repetido.atualizadosNaRodada, 0);
  assertEquals(Object.keys(r200Repetido.seriesAtualizadasPorCelula).length, 0);

  // 5. HTTP 304 com cache legado contendo apenas last_modified herda rodada/inicio de serieAnterior
  modo = "304";
  const r304Herdado = await coletarPrevisaoMetNorway({
    celulas: [CELULA_PRIVADA],
    cacheAnterior: {
      [CELULA_PRIVADA.celulaId]: {
        last_modified: "Tue, 22 Dec 2026 06:05:00 GMT",
      },
    },
    seriesAnterioresPorCelula: r1.seriesPorCelula,
    agora: new Date("2026-12-22T10:30:00Z"),
    fetchFn: fetchFake,
  });
  assertEquals(r304Herdado.status, "ok");
  assertEquals(
    r304Herdado.cacheAtualizado[CELULA_PRIVADA.celulaId].ultima_rodada_modelo_utc,
    "2026-12-22T06:00:00Z",
  );
  assertEquals(
    r304Herdado.cacheAtualizado[CELULA_PRIVADA.celulaId].ultimo_inicio_utc,
    "2026-12-22T06:00:00Z",
  );
});
