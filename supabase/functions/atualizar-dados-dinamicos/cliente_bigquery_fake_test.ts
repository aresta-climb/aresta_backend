// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals } from "@std/assert";
import {
  assinarJwtServiceAccountGoogle,
  ESCOPO_OAUTH_BIGQUERY,
} from "./autenticacao_google_jwt.ts";
import {
  ClienteBigQueryFake,
  gerarCredenciaisServiceAccountFake,
} from "./cliente_bigquery_fake.ts";

const URL_QUERIES =
  "https://bigquery.googleapis.com/bigquery/v2/projects/app-escalada-croquis/queries";
const URL_JOBS =
  "https://bigquery.googleapis.com/bigquery/v2/projects/app-escalada-croquis/jobs";
const SQL_PASSO2_DUAS_CELULAS =
  "SELECT FORMAT_TIMESTAMP('%Y-%m-%dT%H:%M:%SZ', t.init_time), ST_X(t.geography), ST_Y(t.geography), CONCAT('[', IFNULL((SELECT STRING_AGG(CONCAT('[', CAST(f.hours AS STRING), ']'), ',' ORDER BY f.hours) FROM UNNEST(t.forecast) AS f WHERE f.hours <= @horizonte_max_h), ''), ']') AS serie_json FROM tbl AS t WHERE t.init_time IN UNNEST(@inits_utc) AND ST_DWITHIN(t.geography, ST_GEOGFROMTEXT('MULTIPOINT(-43.6 -19.3, -43.2 -22.9)'), 1000)";

async function criarFakeComRodada(): Promise<{
  sa: Awaited<ReturnType<typeof gerarCredenciaisServiceAccountFake>>;
  fake: ClienteBigQueryFake;
  fetchFn: typeof fetch;
}> {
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
        {
          lat: -19.3,
          lon: -43.6,
          horas: [{ hours: 1, temperature_2m_mean: 298.15 }],
        },
        {
          lat: -22.9,
          lon: -43.2,
          horas: [{ hours: 1, temperature_2m_mean: 300.15 }],
        },
      ],
    },
  ]);
  return { sa, fake, fetchFn: fake.criarFetchFn() };
}

Deno.test("cliente_bigquery_fake: rejeita JWT malformado, com claim aud divergente ou payload corrompido com HTTP 401", async () => {
  const { sa, fetchFn } = await criarFakeComRodada();

  // Menos de 3 segmentos
  const respCurto = await fetchFn("https://oauth2.fake.local/token", {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: "sem-pontos",
    }).toString(),
  });
  assertEquals(respCurto.status, 401);

  // Payload base64/JSON inválido
  const respCorrompido = await fetchFn("https://oauth2.fake.local/token", {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: "a.b.c",
    }).toString(),
  });
  assertEquals(respCorrompido.status, 401);

  // JWT assinado para aud divergente da URL /token
  const jwtAudErrada = await assinarJwtServiceAccountGoogle(
    { ...sa.credenciais, token_uri: "https://outro-endpoint.local/token" },
    new Date("2026-12-22T14:00:00Z"),
    ESCOPO_OAUTH_BIGQUERY,
  );
  const respAudErrada = await fetchFn("https://oauth2.fake.local/token", {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwtAudErrada,
    }).toString(),
  });
  assertEquals(respAudErrada.status, 401);
});

Deno.test("cliente_bigquery_fake: emite access_token para JWT RS256 válido e respeita erro HTTP OAuth configurado", async () => {
  const { sa, fake, fetchFn } = await criarFakeComRodada();
  const jwtValido = await assinarJwtServiceAccountGoogle(
    sa.credenciais,
    new Date("2026-12-22T14:00:00Z"),
    ESCOPO_OAUTH_BIGQUERY,
  );

  const respOk = await fetchFn("https://oauth2.fake.local/token", {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwtValido,
    }).toString(),
  });
  assertEquals(respOk.status, 200);
  const { access_token: token } = (await respOk.json()) as { access_token: string };
  assert(token.length > 0);

  fake.configurarRespostaHttpOAuth(503);
  const respErro = await fetchFn("https://oauth2.fake.local/token", {
    method: "POST",
    body: "",
  });
  assertEquals(respErro.status, 503);
});

Deno.test("cliente_bigquery_fake: rejeita contrato REST v2 inválido, Passo 1 com cache, JOIN e Passo 2 sem MULTIPOINT", async () => {
  const { fake, fetchFn } = await criarFakeComRodada();
  const auth = { Authorization: `Bearer ${fake.accessTokenEmitido}` };

  // Sem Bearer válido -> 401
  assertEquals((await fetchFn(URL_QUERIES, { method: "POST", body: "{}" })).status, 401);

  // Sem useLegacySql:false -> 400
  assertEquals(
    (await fetchFn(URL_QUERIES, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ query: "SELECT 1" }),
    })).status,
    400,
  );

  // Passo 1 com useQueryCache:true -> 400
  assertEquals(
    (await fetchFn(URL_QUERIES, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        query: "SELECT ARRAY_LENGTH(t.forecast) FROM tbl AS t",
        useLegacySql: false,
        parameterMode: "NAMED",
        location: "US",
        jobCreationMode: "JOB_CREATION_REQUIRED",
        useQueryCache: true,
      }),
    })).status,
    400,
  );

  // Passo 2 com JOIN proibido -> 400
  assertEquals(
    (await fetchFn(URL_QUERIES, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        query: "SELECT * FROM a JOIN b ON a.id = b.id",
        useLegacySql: false,
        parameterMode: "NAMED",
        location: "US",
        jobCreationMode: "JOB_CREATION_REQUIRED",
      }),
    })).status,
    400,
  );

  // Passo 2 sem literal MULTIPOINT -> 400
  assertEquals(
    (await fetchFn(URL_QUERIES, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        query: "SELECT t.init_time FROM tbl AS t",
        useLegacySql: false,
        parameterMode: "NAMED",
        location: "US",
        jobCreationMode: "JOB_CREATION_REQUIRED",
      }),
    })).status,
    400,
  );
});

Deno.test("cliente_bigquery_fake: executa Passo 1 retornando rodadas na janela de 24h com bytesBilledPing", async () => {
  const { fake, fetchFn } = await criarFakeComRodada();
  fake.configurarBytesBilledPing(12_345_678);

  const resp = await fetchFn(new URL(URL_QUERIES), {
    method: "POST",
    headers: { Authorization: `Bearer ${fake.accessTokenEmitido}` },
    body: JSON.stringify({
      query:
        "SELECT FORMAT_TIMESTAMP('%Y-%m-%dT%H:%M:%SZ', t.init_time), ARRAY_LENGTH(t.forecast) FROM tbl AS t WHERE t.init_time >= TIMESTAMP(@proximo_init_utc)",
      useLegacySql: false,
      parameterMode: "NAMED",
      location: "US",
      jobCreationMode: "JOB_CREATION_REQUIRED",
      useQueryCache: false,
      queryParameters: [
        {
          name: "proximo_init_utc",
          parameterType: { type: "STRING" },
          parameterValue: { value: "2026-12-22T06:00:00Z" },
        },
      ],
    }),
  });

  assertEquals(resp.status, 200);
  const dados = (await resp.json()) as {
    totalBytesBilled: string;
    rows: Array<{ f: Array<{ v: string }> }>;
  };
  assertEquals(dados.totalBytesBilled, "12345678");
  assertEquals(dados.rows.length, 1);
  assertEquals(dados.rows[0].f[0].v, "2026-12-22T06:00:00Z");
  assertEquals(dados.rows[0].f[1].v, "360");
});

Deno.test("cliente_bigquery_fake: simula múltiplos ciclos jobComplete=false, paginação pageToken e auditoria GET /jobs", async () => {
  const { fake, fetchFn } = await criarFakeComRodada();
  const auth = { Authorization: `Bearer ${fake.accessTokenEmitido}` };

  // Inclui segunda rodada não solicitada em inits_utc para validar filtragem exata por rodada
  fake.definirRodadasDisponiveis([
    {
      initTimeUtc: "2026-12-22T06:00:00Z",
      horizonteHoras: 360,
      celulas: [
        { lat: -19.3, lon: -43.6, horas: [{ hours: 1, temperature_2m_mean: 298.15 }] },
        { lat: -22.9, lon: -43.2, horas: [{ hours: 1, temperature_2m_mean: 300.15 }] },
      ],
    },
    {
      initTimeUtc: "2026-12-22T07:00:00Z",
      horizonteHoras: 48,
      celulas: [{ lat: -19.3, lon: -43.6, horas: [{ hours: 1, temperature_2m_mean: 299.15 }] }],
    },
  ]);

  fake.configurarCiclosJobPendente(2);
  fake.configurarTamanhoPagina(1);
  fake.configurarOmitirTotalBytesBilledNoQueries(true);
  fake.configurarBytesBilledCompleto(850_000_000);

  const respQuery = await fetchFn(URL_QUERIES, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({
      query: SQL_PASSO2_DUAS_CELULAS,
      useLegacySql: false,
      parameterMode: "NAMED",
      location: "US",
      jobCreationMode: "JOB_CREATION_REQUIRED",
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
    }),
  });
  const p0 = (await respQuery.json()) as {
    jobComplete: boolean;
    jobReference: { jobId: string };
    totalBytesBilled?: string;
  };
  assertEquals(p0.jobComplete, false);
  assertEquals(p0.totalBytesBilled, undefined);

  // 1º GET /queries ainda pendente (2º ciclo)
  const respPollPendente = await fetchFn(
    new Request(`${URL_QUERIES}/${p0.jobReference.jobId}?location=US`),
    { headers: auth },
  );
  const pPendente = (await respPollPendente.json()) as { jobComplete: boolean };
  assertEquals(pPendente.jobComplete, false);

  // 2º GET /queries conclui com página 1 + pageToken
  const respPoll1 = await fetchFn(`${URL_QUERIES}/${p0.jobReference.jobId}?location=US`, {
    headers: auth,
  });
  const p1 = (await respPoll1.json()) as {
    jobComplete: boolean;
    rows: Array<{ f: Array<{ v: string }> }>;
    pageToken?: string;
    totalRows: string;
  };
  assertEquals(p1.jobComplete, true);
  assertEquals(p1.totalRows, "2");
  assertEquals(p1.rows.length, 1);
  assert(typeof p1.pageToken === "string");
  assertEquals(typeof p1.rows[0].f[3].v, "string");
  const tuplasP1 = JSON.parse(p1.rows[0].f[3].v) as Array<Array<number | null>>;
  assertEquals(tuplasP1.length, 1);
  assertEquals(tuplasP1[0].length, 23);
  assertEquals(tuplasP1[0][0], 1);
  assertEquals(tuplasP1[0][1], 25);

  // Página 2 completa sem pageToken
  const respPoll2 = await fetchFn(
    `${URL_QUERIES}/${p0.jobReference.jobId}?location=US&pageToken=${p1.pageToken}`,
    { headers: auth },
  );
  const p2 = (await respPoll2.json()) as { rows: unknown[]; pageToken?: string };
  assertEquals(p2.rows.length, 1);
  assertEquals(p2.pageToken, undefined);

  // GET /jobs devolve statistics.query.totalBytesBilled
  const respJob = await fetchFn(`${URL_JOBS}/${p0.jobReference.jobId}?location=US`, {
    headers: auth,
  });
  const jobJson = (await respJob.json()) as {
    statistics: { query: { totalBytesBilled: string } };
  };
  assertEquals(jobJson.statistics.query.totalBytesBilled, "850000000");
});

Deno.test("cliente_bigquery_fake: devolve jobComplete=false quando atraso excede timeoutMs do servidor e suporta cacheHit e omissão de jobId", async () => {
  const { fake, fetchFn } = await criarFakeComRodada();
  const auth = { Authorization: `Bearer ${fake.accessTokenEmitido}` };

  fake.configurarAtrasoRespostaQueriesMs(30);
  fake.configurarCacheHit(true);
  fake.configurarOmitirJobIdNaResposta(true);
  fake.configurarCelulasOmitidas(["-22.9,-43.2"]);

  const respLenta = await fetchFn(URL_QUERIES, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({
      query: SQL_PASSO2_DUAS_CELULAS,
      useLegacySql: false,
      parameterMode: "NAMED",
      location: "US",
      jobCreationMode: "JOB_CREATION_REQUIRED",
      timeoutMs: 10,
      queryParameters: [
        {
          name: "inits_utc",
          parameterType: { type: "ARRAY", arrayType: { type: "TIMESTAMP" } },
          parameterValue: { arrayValues: [{ value: "2026-12-22T06:00:00Z" }] },
        },
      ],
    }),
  });
  const dadosLenta = (await respLenta.json()) as {
    jobComplete: boolean;
    jobReference?: unknown;
  };
  assertEquals(dadosLenta.jobComplete, false);
  assertEquals(dadosLenta.jobReference, undefined);

  // Sem timeoutMs no corpo -> aguarda atraso inteiro e devolve pronto com cacheHit=true (0 bytes)
  fake.configurarAtrasoRespostaQueriesMs(5);
  fake.configurarOmitirJobIdNaResposta(false);
  const respPronta = await fetchFn(URL_QUERIES, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({
      query: SQL_PASSO2_DUAS_CELULAS,
      useLegacySql: false,
      parameterMode: "NAMED",
      location: "US",
      jobCreationMode: "JOB_CREATION_REQUIRED",
      queryParameters: [
        {
          name: "inits_utc",
          parameterType: { type: "ARRAY", arrayType: { type: "TIMESTAMP" } },
          parameterValue: { arrayValues: [{ value: "2026-12-22T06:00:00Z" }] },
        },
      ],
    }),
  });
  const dadosPronta = (await respPronta.json()) as {
    jobComplete: boolean;
    totalBytesBilled: string;
    rows: unknown[];
    jobReference: { jobId: string };
  };
  assertEquals(dadosPronta.jobComplete, true);
  assertEquals(dadosPronta.totalBytesBilled, "0");
  assertEquals(dadosPronta.rows.length, 1); // célula -22.9,-43.2 omitida

  // GET /jobs com cacheHit=true devolve totalBytesBilled="0"
  const respJobCache = await fetchFn(`${URL_JOBS}/${dadosPronta.jobReference.jobId}`, {
    headers: auth,
  });
  const jobCache = (await respJobCache.json()) as {
    statistics: { query: { totalBytesBilled: string; cacheHit: boolean } };
  };
  assertEquals(jobCache.statistics.query.cacheHit, true);
  assertEquals(jobCache.statistics.query.totalBytesBilled, "0");
});

Deno.test("cliente_bigquery_fake: retorna HTTP 404 em jobs/rotas desconhecidas e injeta erros HTTP em queries e jobs", async () => {
  const { fake, fetchFn } = await criarFakeComRodada();
  const auth = { Authorization: `Bearer ${fake.accessTokenEmitido}` };

  assertEquals((await fetchFn(`${URL_JOBS}/nao_existe?location=US`, { headers: auth })).status, 404);
  assertEquals(
    (await fetchFn(`${URL_QUERIES}/nao_existe?location=US`, { headers: auth })).status,
    404,
  );
  assertEquals(
    (await fetchFn("https://bigquery.googleapis.com/bigquery/v2/desconhecida", { headers: auth }))
      .status,
    404,
  );

  fake.configurarRespostaHttpQueries(503);
  assertEquals(
    (await fetchFn(URL_QUERIES, { method: "POST", headers: auth, body: "{}" })).status,
    503,
  );

  fake.configurarRespostaHttpJobs(502);
  assertEquals((await fetchFn(`${URL_JOBS}/qualquer`, { headers: auth })).status, 502);
});

Deno.test("cliente_bigquery_fake: inicia servidor HTTP real em 127.0.0.1 aceitando OAuth2 e consultas BigQuery", async () => {
  const { sa, fake } = await criarFakeComRodada();
  const servidor = await fake.iniciarServidorLocal();
  try {
    const respSemToken = await fetch(
      `${servidor.urlBaseBigQuery}/bigquery/v2/projects/app-escalada-croquis/queries`,
      { method: "POST", body: "{}" },
    );
    assertEquals(respSemToken.status, 401);
    await respSemToken.body?.cancel();

    const jwtLocal = await assinarJwtServiceAccountGoogle(
      { ...sa.credenciais, token_uri: servidor.tokenUri },
      new Date("2026-12-22T14:00:00Z"),
      ESCOPO_OAUTH_BIGQUERY,
    );
    const respToken = await fetch(servidor.tokenUri, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: jwtLocal,
      }).toString(),
    });
    assertEquals(respToken.status, 200);
    await respToken.body?.cancel();
  } finally {
    await servidor.encerrar();
  }
});
