// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals } from "@std/assert";
import http from "node:http";
import { coletarPrevisaoMetNorway } from "./coletor_previsao_met_norway.ts";
import { RegistroSaudeFontes } from "./saude_fontes.ts";
import type { PicoCoordenada } from "./tipos_clima.ts";

const PICOS: PicoCoordenada[] = [
  { id: "br_mg_cipo", latitude: -19.341234, longitude: -43.629876 },
];

Deno.test("coletor_previsao_met_norway: envia User-Agent, trunca coordenadas, converte vento m/s->km/h, omite 100% nulos e honra Expires/HTTP 304", async () => {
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
      picos: PICOS,
      altitudesPorPico: { br_mg_cipo: 1120.7 },
      cacheAnterior: {},
      seriesAnterioresPorPico: {},
      agora: agora1,
      urlBase: `${base}/complete`,
      saude: saude1,
    });
    assertEquals(res1.status, "ok");
    assert(requisicoes[0].userAgent.includes("ArestaClimb"));
    assert(requisicoes[0].url.includes("lat=-19.3412"));
    assert(requisicoes[0].url.includes("lon=-43.6299"));
    assert(requisicoes[0].url.includes("altitude=1121"));

    const serie = res1.seriesPorPico.br_mg_cipo;
    assertEquals(serie.fonte_id, "met_norway");
    assertEquals(serie.rodada_modelo_utc, "2026-12-19T11:30:00Z");
    assertEquals(serie.inicio_utc, "2026-12-19T12:00:00Z");
    assertEquals(serie.horizonte_horas, 3);
    assertEquals(serie.temp_c, [24.5, null, 26.0]);
    assertEquals(serie.vento_kmh, [18.0, null, 9.0]); // 5.0 * 3.6 e 2.5 * 3.6
    assertEquals(serie.chuva_mm, [1.4, null, 3.0]);
    assertEquals(serie.ponto_orvalho_c, [17.2, null, null]);
    assertEquals(serie.indice_uv_ceu_limpo, [8.4, null, null]);
    assertEquals(serie.neblina_pct, [12.5, null, null]);
    // Variáveis 100% ausentes (como wind_speed_of_gust) são omitidas
    assertEquals(serie.rajada_kmh, undefined);
    assertEquals(serie.prob_chuva_pct, undefined);

    // Dentro da janela Expires (13:00 < 14:00): zero nova chamada HTTP
    const agora2 = new Date("2026-12-19T13:00:00Z");
    const res2 = await coletarPrevisaoMetNorway({
      picos: PICOS,
      cacheAnterior: res1.cacheAtualizado,
      seriesAnterioresPorPico: res1.seriesPorPico,
      agora: agora2,
      urlBase: `${base}/complete`,
      saude: new RegistroSaudeFontes(() => agora2),
    });
    assertEquals(requisicoes.length, 1);
    assertEquals(res2.seriesPorPico.br_mg_cipo.coletado_em, serie.coletado_em);
    assertEquals(res2.atualizadosNaRodada, 0);

    // Após Expires (15:00 > 14:00) com HTTP 304: envia If-Modified-Since e preserva série
    modo = "304";
    const agora3 = new Date("2026-12-19T15:00:00Z");
    const res3 = await coletarPrevisaoMetNorway({
      picos: PICOS,
      cacheAnterior: res1.cacheAtualizado,
      seriesAnterioresPorPico: res1.seriesPorPico,
      agora: agora3,
      urlBase: `${base}/complete`,
      saude: new RegistroSaudeFontes(() => agora3),
    });
    assertEquals(requisicoes.length, 2);
    assertEquals(requisicoes[1].ifModifiedSince, "Sat, 19 Dec 2026 11:45:00 GMT");
    assertEquals(res3.seriesPorPico.br_mg_cipo.coletado_em, serie.coletado_em);
    assertEquals(res3.atualizadosNaRodada, 0);
    assertEquals(
      res3.cacheAtualizado.br_mg_cipo.expires_em,
      "2026-12-19T22:00:00.000Z",
    );
    assertEquals(Object.keys(res3.seriesAtualizadasPorPico).length, 0);

    // Após Expires (22:30 > 22:00) com HTTP 200 mas mesmo updated_at: preserva série anterior e não re-uploda
    modo = "200";
    const agoraMesmaRodada = new Date("2026-12-19T22:30:00Z");
    const resMesmaRodada = await coletarPrevisaoMetNorway({
      picos: PICOS,
      cacheAnterior: res3.cacheAtualizado,
      seriesAnterioresPorPico: res3.seriesPorPico,
      agora: agoraMesmaRodada,
      urlBase: `${base}/complete`,
      saude: new RegistroSaudeFontes(() => agoraMesmaRodada),
    });
    assertEquals(resMesmaRodada.atualizadosNaRodada, 0);
    assertEquals(Object.keys(resMesmaRodada.seriesAtualizadasPorPico).length, 0);
    assertEquals(
      resMesmaRodada.seriesPorPico.br_mg_cipo.coletado_em,
      serie.coletado_em,
    );

    // HTTP 429 aborta com abortadoPorCota = true
    modo = "429";
    const agora4 = new Date("2026-12-19T23:00:00Z");
    const res4 = await coletarPrevisaoMetNorway({
      picos: PICOS,
      cacheAnterior: res3.cacheAtualizado,
      seriesAnterioresPorPico: res3.seriesPorPico,
      agora: agora4,
      urlBase: `${base}/complete`,
      saude: new RegistroSaudeFontes(() => agora4),
    });
    assertEquals(res4.status, "falha");
    assertEquals(res4.abortadoPorCota, true);

    // Falha parcial (1 de 2 picos falha com HTTP 500) + rajada e payloads malformados
    let chamadaParcial = 0;
    const resParcial = await coletarPrevisaoMetNorway({
      picos: [
        PICOS[0],
        { id: "br_rj_falho", latitude: -22.95, longitude: -43.16 },
      ],
      cacheAnterior: {},
      seriesAnterioresPorPico: {},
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
                    { time: "2026-12-30T00:00:00Z", data: {} },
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
    assertEquals(resParcial.seriesPorPico.br_mg_cipo.rajada_kmh, [36]);

    // Respostas malformadas (sem timeseries ou timestamp inicial inválido)
    const resSemTs = await coletarPrevisaoMetNorway({
      picos: PICOS,
      cacheAnterior: {},
      seriesAnterioresPorPico: {},
      agora: agora4,
      fetchFn: () => Promise.resolve(new Response(JSON.stringify({}), { status: 200 })),
    });
    assertEquals(resSemTs.status, "falha");

    const resDataInv = await coletarPrevisaoMetNorway({
      picos: PICOS,
      cacheAnterior: {},
      seriesAnterioresPorPico: {},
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
    servidor.close();
  }
});
