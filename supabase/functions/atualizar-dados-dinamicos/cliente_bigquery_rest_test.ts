// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import {
  ClienteBigQueryFake,
  gerarCredenciaisServiceAccountFake,
} from "./cliente_bigquery_fake.ts";
import {
  ErroConsultaBigQueryRest,
  executarConsultaBigQueryRest,
  parsearInteiroNaoNegativoBigQuery,
  parsearNumeroBigQuery,
} from "./cliente_bigquery_rest.ts";
import { GuardaOrcamentoExecucao } from "./registro_fontes_clima.ts";

const SQL_PASSO1 =
  "SELECT FORMAT_TIMESTAMP('%Y-%m-%dT%H:%M:%SZ', t.init_time), ARRAY_LENGTH(t.forecast) FROM tbl AS t WHERE t.init_time >= TIMESTAMP(@proximo_init_utc)";
const SQL_PASSO2 =
  "SELECT FORMAT_TIMESTAMP('%Y-%m-%dT%H:%M:%SZ', t.init_time), ST_X(t.geography), ST_Y(t.geography), CONCAT('[', IFNULL((SELECT STRING_AGG(CONCAT('[', CAST(f.hours AS STRING), ']'), ',' ORDER BY f.hours) FROM UNNEST(t.forecast) AS f WHERE f.hours <= @horizonte_max_h), ''), ']') AS serie_json FROM tbl AS t WHERE t.init_time IN UNNEST(@inits_utc) AND ST_DWITHIN(t.geography, ST_GEOGFROMTEXT('MULTIPOINT(-43.6 -19.3, -43.2 -22.9)'), 1000)";

async function criarFakePadrao(): Promise<ClienteBigQueryFake> {
  const sa = await gerarCredenciaisServiceAccountFake("https://oauth2.fake.local/token");
  const fake = new ClienteBigQueryFake({
    publicKey: sa.publicKey,
    clientEmail: sa.credenciais.client_email,
    projectId: "app-escalada-croquis",
  });
  fake.definirRodadasDisponiveis([
    {
      initTimeUtc: "2026-12-22T06:00:00Z",
      horizonteHoras: 360,
      celulas: [
        { lat: -19.3, lon: -43.6, horas: [{ hours: 1, temperature_2m_mean: 298.15 }] },
        { lat: -22.9, lon: -43.2, horas: [{ hours: 1, temperature_2m_mean: 300.15 }] },
      ],
    },
  ]);
  return fake;
}

Deno.test("cliente_bigquery_rest: converte números científicos e rejeita NaN/Infinity para null em parsearNumeroBigQuery", () => {
  assertEquals(parsearNumeroBigQuery("298.15"), 298.15);
  assertEquals(parsearNumeroBigQuery("1.0E-5"), 0.00001);
  assertEquals(parsearNumeroBigQuery(42.5), 42.5);
  assertEquals(parsearNumeroBigQuery(Number.NaN), null);
  assertEquals(parsearNumeroBigQuery("NaN"), null);
  assertEquals(parsearNumeroBigQuery("Infinity"), null);
  assertEquals(parsearNumeroBigQuery("-Infinity"), null);
  assertEquals(parsearNumeroBigQuery(null), null);
  assertEquals(parsearNumeroBigQuery(""), null);
  assertEquals(parsearNumeroBigQuery({}), null);
});

Deno.test("cliente_bigquery_rest: valida estritamente inteiros INT64 não negativos", () => {
  assertEquals(parsearInteiroNaoNegativoBigQuery("850000000"), 850_000_000);
  assertEquals(parsearInteiroNaoNegativoBigQuery(0), 0);
  assertEquals(parsearInteiroNaoNegativoBigQuery(-5), null);
  assertEquals(parsearInteiroNaoNegativoBigQuery("-1"), null);
  assertEquals(parsearInteiroNaoNegativoBigQuery("12.5"), null);
  assertEquals(parsearInteiroNaoNegativoBigQuery(undefined), null);
});

Deno.test("cliente_bigquery_rest: envia timeoutServidorMs < timeoutMs por padrão e rejeita configuração inválida sob Fail-Fast", async () => {
  const fake = await criarFakePadrao();

  await executarConsultaBigQueryRest({
    projectId: "app-escalada-croquis",
    accessToken: fake.accessTokenEmitido,
    query: SQL_PASSO1,
    queryParameters: [
      {
        name: "proximo_init_utc",
        parameterType: { type: "STRING" },
        parameterValue: { value: "2026-12-22T06:00:00Z" },
      },
    ],
    useQueryCache: false,
    timeoutMs: 20_000,
    fetchFn: fake.criarFetchFn(),
  });

  const corpoEnviado = fake.chamadas[0]?.corpo;
  assert(typeof corpoEnviado?.timeoutMs === "number");
  assert(corpoEnviado.timeoutMs < 20_000);

  await assertRejects(() =>
    executarConsultaBigQueryRest({
      projectId: "app-escalada-croquis",
      accessToken: fake.accessTokenEmitido,
      query: SQL_PASSO1,
      queryParameters: [],
      useQueryCache: false,
      timeoutServidorMs: 10_000,
      timeoutMs: 10_000,
      fetchFn: fake.criarFetchFn(),
    })
  );
  await assertRejects(() =>
    executarConsultaBigQueryRest({
      projectId: "app-escalada-croquis",
      accessToken: fake.accessTokenEmitido,
      query: SQL_PASSO1,
      queryParameters: [],
      useQueryCache: false,
      timeoutServidorMs: 0,
      timeoutMs: 10_000,
      fetchFn: fake.criarFetchFn(),
    })
  );
});

Deno.test("cliente_bigquery_rest: conclui consulta lenta via polling jobComplete=false sem abortar cliente HTTP quando timeoutServidorMs < timeoutMs", async () => {
  const fake = await criarFakePadrao();
  // Consulta demora 60 ms no servidor; timeoutServidorMs=20 ms devolve jobComplete=false sem estourar timeoutMs=2000 ms
  fake.configurarAtrasoRespostaQueriesMs(60);

  const res = await executarConsultaBigQueryRest({
    projectId: "app-escalada-croquis",
    accessToken: fake.accessTokenEmitido,
    query: SQL_PASSO2,
    queryParameters: [
      {
        name: "inits_utc",
        parameterType: { type: "ARRAY", arrayType: { type: "TIMESTAMP" } },
        parameterValue: { arrayValues: [{ value: "2026-12-22T06:00:00Z" }] },
      },
      {
        name: "horizonte_max_h",
        parameterType: { type: "INT64" },
        parameterValue: { value: "360" },
      },
    ],
    useQueryCache: true,
    timeoutServidorMs: 20,
    timeoutMs: 2000,
    intervaloPollingMs: 5,
    fetchFn: fake.criarFetchFn(),
  });

  assertEquals(res.rows.length, 2);
  assert(fake.chamadas.some((c) => c.metodo === "GET" && c.pathname.includes("/queries/")));
});

Deno.test("cliente_bigquery_rest: drena múltiplas páginas via pageToken e consulta GET /jobs quando totalBytesBilled é omitido", async () => {
  const fake = await criarFakePadrao();
  fake.configurarCiclosJobPendente(1);
  fake.configurarTamanhoPagina(1);
  fake.configurarOmitirTotalBytesBilledNoQueries(true);
  fake.configurarBytesBilledCompleto(840_123_456);

  const res = await executarConsultaBigQueryRest({
    projectId: "app-escalada-croquis",
    accessToken: fake.accessTokenEmitido,
    query: SQL_PASSO2,
    queryParameters: [
      {
        name: "inits_utc",
        parameterType: { type: "ARRAY", arrayType: { type: "TIMESTAMP" } },
        parameterValue: { arrayValues: [{ value: "2026-12-22T06:00:00Z" }] },
      },
      {
        name: "horizonte_max_h",
        parameterType: { type: "INT64" },
        parameterValue: { value: "360" },
      },
    ],
    useQueryCache: false,
    fetchFn: fake.criarFetchFn(),
    intervaloPollingMs: 1,
  });

  assertEquals(res.rows.length, 2);
  assertEquals(res.totalBytesBilled, 840_123_456);
  assertEquals(res.cacheHit, false);
});

Deno.test("cliente_bigquery_rest: contabiliza 0 bytes quando resposta inicial ou GET /jobs indica cacheHit=true", async () => {
  const fake = await criarFakePadrao();
  fake.configurarCacheHit(true);

  const resDireto = await executarConsultaBigQueryRest({
    projectId: "app-escalada-croquis",
    accessToken: fake.accessTokenEmitido,
    query: SQL_PASSO1,
    queryParameters: [
      {
        name: "proximo_init_utc",
        parameterType: { type: "STRING" },
        parameterValue: { value: "2026-12-22T06:00:00Z" },
      },
    ],
    useQueryCache: false,
    fetchFn: fake.criarFetchFn(),
  });
  assertEquals(resDireto.cacheHit, true);
  assertEquals(resDireto.totalBytesBilled, 0);

  // GET /jobs devolvendo cacheHit=true quando totalBytesBilled é omitido na query inicial
  const resViaJob = await executarConsultaBigQueryRest({
    projectId: "app-escalada-croquis",
    accessToken: fake.accessTokenEmitido,
    query: SQL_PASSO1,
    queryParameters: [],
    useQueryCache: false,
    fetchFn: (u) => {
      if (String(u).includes("/jobs/j_cache")) {
        return Promise.resolve(
          new Response(JSON.stringify({ statistics: { query: { cacheHit: true } } })),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({ jobComplete: true, jobReference: { jobId: "j_cache" }, rows: [] }),
        ),
      );
    },
  });
  assertEquals(resViaJob.cacheHit, true);
  assertEquals(resViaJob.totalBytesBilled, 0);
});

Deno.test("cliente_bigquery_rest: captura totalBytesBilled na página subsequente quando omitido na primeira página", async () => {
  const res = await executarConsultaBigQueryRest({
    projectId: "app-escalada-croquis",
    accessToken: "token",
    query: SQL_PASSO1,
    queryParameters: [],
    useQueryCache: false,
    fetchFn: (u) => {
      if (String(u).includes("pageToken=p2")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              jobComplete: true,
              totalBytesBilled: "20971520",
              rows: [{ f: [{ v: "2" }] }],
            }),
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            jobComplete: true,
            jobReference: { jobId: "j_pag" },
            pageToken: "p2",
            totalRows: "2",
            rows: [{ f: [{ v: "1" }] }],
          }),
        ),
      );
    },
  });

  assertEquals(res.rows.length, 2);
  assertEquals(res.totalBytesBilled, 20_971_520);
});

Deno.test("cliente_bigquery_rest: falha Fail-Fast em erros HTTP no POST /queries, polling, paginação ou GET /jobs", async () => {
  const fake = await criarFakePadrao();
  const opcoesBase = {
    projectId: "app-escalada-croquis",
    accessToken: fake.accessTokenEmitido,
    query: SQL_PASSO1,
    queryParameters: [
      {
        name: "proximo_init_utc",
        parameterType: { type: "STRING" },
        parameterValue: { value: "2026-12-22T06:00:00Z" },
      },
    ],
    useQueryCache: false,
    intervaloPollingMs: 1,
  };

  fake.configurarRespostaHttpQueries(503);
  await assertRejects(() =>
    executarConsultaBigQueryRest({ ...opcoesBase, fetchFn: fake.criarFetchFn() })
  );

  fake.configurarRespostaHttpQueries(null);
  fake.configurarOmitirTotalBytesBilledNoQueries(true);
  fake.configurarRespostaHttpJobs(502);
  await assertRejects(() =>
    executarConsultaBigQueryRest({ ...opcoesBase, fetchFn: fake.criarFetchFn() })
  );

  await assertRejects(() =>
    executarConsultaBigQueryRest({
      ...opcoesBase,
      fetchFn: (u) =>
        String(u).includes("/queries/j1")
          ? Promise.resolve(new Response("erro", { status: 500 }))
          : Promise.resolve(
            new Response(JSON.stringify({ jobComplete: false, jobReference: { jobId: "j1" } })),
          ),
    })
  );

  await assertRejects(() =>
    executarConsultaBigQueryRest({
      ...opcoesBase,
      fetchFn: (u) =>
        String(u).includes("pageToken=p2")
          ? Promise.resolve(new Response("erro", { status: 500 }))
          : Promise.resolve(
            new Response(
              JSON.stringify({
                jobComplete: true,
                jobReference: { jobId: "j3" },
                pageToken: "p2",
                rows: [],
              }),
            ),
          ),
    })
  );
});

Deno.test("cliente_bigquery_rest: falha Fail-Fast ao exceder limite de polling ou guarda de orçamento", async () => {
  const fake = await criarFakePadrao();
  fake.configurarCiclosJobPendente(5);

  await assertRejects(() =>
    executarConsultaBigQueryRest({
      projectId: "app-escalada-croquis",
      accessToken: fake.accessTokenEmitido,
      query: SQL_PASSO1,
      queryParameters: [
        {
          name: "proximo_init_utc",
          parameterType: { type: "STRING" },
          parameterValue: { value: "2026-12-22T06:00:00Z" },
        },
      ],
      useQueryCache: false,
      maxPollsJob: 2,
      intervaloPollingMs: 1,
      guardaOrcamento: new GuardaOrcamentoExecucao({ limiteWallClockMs: 0 }),
      fetchFn: fake.criarFetchFn(),
    })
  );

  await assertRejects(() =>
    executarConsultaBigQueryRest({
      projectId: "app-escalada-croquis",
      accessToken: fake.accessTokenEmitido,
      query: SQL_PASSO1,
      queryParameters: [],
      useQueryCache: false,
      guardaOrcamento: new GuardaOrcamentoExecucao({ limiteWallClockMs: 0 }),
      fetchFn: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              jobComplete: true,
              jobReference: { jobId: "j2" },
              pageToken: "p2",
              rows: [],
            }),
          ),
        ),
    })
  );
});

Deno.test("cliente_bigquery_rest: falha Fail-Fast em respostas inconsistentes (ausência de jobId/totalBytesBilled ou totalRows divergente)", async () => {
  const fake = await criarFakePadrao();
  fake.configurarOmitirTotalBytesBilledNoQueries(true);
  fake.configurarOmitirJobIdNaResposta(true);

  const opcoesBase = {
    projectId: "app-escalada-croquis",
    accessToken: fake.accessTokenEmitido,
    query: SQL_PASSO1,
    queryParameters: [
      {
        name: "proximo_init_utc",
        parameterType: { type: "STRING" },
        parameterValue: { value: "2026-12-22T06:00:00Z" },
      },
    ],
    useQueryCache: false,
    intervaloPollingMs: 1,
  };

  await assertRejects(() =>
    executarConsultaBigQueryRest({ ...opcoesBase, fetchFn: fake.criarFetchFn() })
  );

  await assertRejects(() =>
    executarConsultaBigQueryRest({
      ...opcoesBase,
      fetchFn: () => Promise.resolve(new Response(JSON.stringify({ jobComplete: false }))),
    })
  );

  await assertRejects(() =>
    executarConsultaBigQueryRest({
      ...opcoesBase,
      fetchFn: () =>
        Promise.resolve(
          new Response(JSON.stringify({ jobComplete: true, pageToken: "p2", rows: [] })),
        ),
    })
  );

  await assertRejects(() =>
    executarConsultaBigQueryRest({
      ...opcoesBase,
      fetchFn: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              jobComplete: true,
              totalRows: "5",
              totalBytesBilled: "10",
              rows: [{ f: [{ v: "1" }] }],
            }),
          ),
        ),
    })
  );

  await assertRejects(() =>
    executarConsultaBigQueryRest({
      ...opcoesBase,
      fetchFn: (u) =>
        String(u).includes("/jobs/j4")
          ? Promise.resolve(new Response(JSON.stringify({ statistics: { query: {} } })))
          : Promise.resolve(
            new Response(
              JSON.stringify({ jobComplete: true, jobReference: { jobId: "j4" }, rows: [] }),
            ),
          ),
    })
  );
});

Deno.test("cliente_bigquery_rest: preserva totalBytesBilled e contexto diagnóstico em ErroConsultaBigQueryRest quando falha pós-jobComplete", async () => {
  // 1. Interrupção por guarda de orçamento (wall_clock) na paginação
  let relogioMs = 0;
  const guardaWall = new GuardaOrcamentoExecucao({
    limiteWallClockMs: 500,
    limiteCpuMs: 5_000,
    agoraMs: () => relogioMs,
    lerCpuMs: () => 42,
  });
  const erroWall = await assertRejects(
    () =>
      executarConsultaBigQueryRest({
        projectId: "app-escalada-croquis",
        accessToken: "token",
        query: SQL_PASSO2,
        queryParameters: [],
        useQueryCache: true,
        guardaOrcamento: guardaWall,
        fetchFn: () => {
          relogioMs = 950;
          return Promise.resolve(
            new Response(
              JSON.stringify({
                jobComplete: true,
                jobReference: { jobId: "j_wall" },
                totalBytesBilled: "3700424704",
                totalRows: "197",
                pageToken: "p2",
                rows: [{ f: [{ v: "1" }] }],
              }),
            ),
          );
        },
      }),
    ErroConsultaBigQueryRest,
  );
  assertEquals(erroWall.totalBytesBilled, 3_700_424_704);
  assertEquals(erroWall.cacheHit, false);
  assertEquals(erroWall.jobId, "j_wall");
  assertEquals(erroWall.paginasLidas, 1);
  assertEquals(erroWall.linhasLidas, 1);
  assertEquals(erroWall.totalRowsEsperado, 197);
  assertStringIncludes(erroWall.message, "wall_clock");
  assertStringIncludes(erroWall.message, "1 pág.");
  assertStringIncludes(erroWall.message, "1/197 linhas");
  assertStringIncludes(erroWall.message, "wall 950 ms");
  assert(erroWall.message.length <= 160);

  // 2. Interrupção por CPU na paginação com cacheHit=true -> totalBytesBilled = 0
  let cpuMs = 0;
  const guardaCpu = new GuardaOrcamentoExecucao({
    limiteWallClockMs: 90_000,
    limiteCpuMs: 1_500,
    agoraMs: () => 120,
    lerCpuMs: () => cpuMs,
  });
  const erroCpu = await assertRejects(
    () =>
      executarConsultaBigQueryRest({
        projectId: "app-escalada-croquis",
        accessToken: "token",
        query: SQL_PASSO2,
        queryParameters: [],
        useQueryCache: true,
        guardaOrcamento: guardaCpu,
        fetchFn: () => {
          cpuMs = 1_800;
          return Promise.resolve(
            new Response(
              JSON.stringify({
                jobComplete: true,
                jobReference: { jobId: "j_cpu" },
                cacheHit: true,
                pageToken: "p2",
                rows: [{ f: [{ v: "1" }] }],
              }),
            ),
          );
        },
      }),
    ErroConsultaBigQueryRest,
  );
  assertEquals(erroCpu.cacheHit, true);
  assertEquals(erroCpu.totalBytesBilled, 0);
  assertStringIncludes(erroCpu.message, "cpu");
  assertStringIncludes(erroCpu.message, "1/? linhas");
  assertStringIncludes(erroCpu.message, "CPU 1800 ms");

  // 3. Erro HTTP na página 2 preserva totalBytesBilled da página 1
  const erroPagHttp = await assertRejects(
    () =>
      executarConsultaBigQueryRest({
        projectId: "app-escalada-croquis",
        accessToken: "token",
        query: SQL_PASSO2,
        queryParameters: [],
        useQueryCache: true,
        fetchFn: (u) =>
          String(u).includes("pageToken=p2")
            ? Promise.resolve(new Response("erro", { status: 503 }))
            : Promise.resolve(
              new Response(
                JSON.stringify({
                  jobComplete: true,
                  jobReference: { jobId: "j_http" },
                  totalBytesBilled: "12345678",
                  totalRows: "10",
                  pageToken: "p2",
                  rows: [{ f: [{ v: "1" }] }],
                }),
              ),
            ),
      }),
    ErroConsultaBigQueryRest,
  );
  assertEquals(erroPagHttp.totalBytesBilled, 12_345_678);
  assertEquals(erroPagHttp.paginasLidas, 1);

  // 4. Divergência de totalRows preserva totalBytesBilled
  const erroRows = await assertRejects(
    () =>
      executarConsultaBigQueryRest({
        projectId: "app-escalada-croquis",
        accessToken: "token",
        query: SQL_PASSO2,
        queryParameters: [],
        useQueryCache: true,
        fetchFn: () =>
          Promise.resolve(
            new Response(
              JSON.stringify({
                jobComplete: true,
                jobReference: { jobId: "j_rows" },
                totalBytesBilled: "99999",
                totalRows: "5",
                rows: [{ f: [{ v: "1" }] }],
              }),
            ),
          ),
      }),
    ErroConsultaBigQueryRest,
  );
  assertEquals(erroRows.totalBytesBilled, 99_999);
  assertEquals(erroRows.linhasLidas, 1);
  assertEquals(erroRows.totalRowsEsperado, 5);
});
