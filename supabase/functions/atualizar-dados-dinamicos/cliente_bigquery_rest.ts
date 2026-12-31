// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Cliente leve da Google BigQuery REST API v2 (`POST /queries`, `GET /queries/{jobId}`,
 * `GET /jobs/{jobId}`), aplicando sempre `useLegacySql: false`, `parameterMode: "NAMED"`,
 * `location: "US"`, `jobCreationMode: "JOB_CREATION_REQUIRED"`, timeout de servidor
 * estritamente menor que o abort HTTP do cliente (permitindo polling real de `jobComplete: false`),
 * paginação integral via `pageToken` e leitura estrita de `totalBytesBilled`.
 */

import type { GuardaOrcamentoExecucao } from "./registro_fontes_clima.ts";

export const URL_BASE_BIGQUERY_PADRAO = "https://bigquery.googleapis.com";
export const LOCALIZACAO_BIGQUERY_PADRAO = "US";
export const TIMEOUT_SERVIDOR_BIGQUERY_PADRAO_MS = 10_000;
export const TIMEOUT_HTTP_BIGQUERY_PADRAO_MS = 20_000;
const MAX_POLLS_JOB_PADRAO = 10;
const INTERVALO_POLLING_PADRAO_MS = 500;
const MAX_RESULTS_POR_PAGINA_PADRAO = 1000;

export interface ParametroConsultaBigQuery {
  name: string;
  parameterType: {
    type: string;
    arrayType?: { type: string };
  };
  parameterValue: {
    value?: string;
    arrayValues?: Array<{ value: string }>;
  };
}

export interface CelulaBigQuery {
  v: unknown;
}

export interface LinhaBigQuery {
  f: CelulaBigQuery[];
}

export interface OpcoesConsultaBigQueryRest {
  projectId: string;
  accessToken: string;
  query: string;
  queryParameters: ReadonlyArray<ParametroConsultaBigQuery>;
  useQueryCache: boolean;
  location?: string;
  urlBase?: string;
  /** Espera máxima no servidor BigQuery antes de devolver `jobComplete: false` (deve ser `< timeoutMs`). */
  timeoutServidorMs?: number;
  /** Limite do `AbortSignal.timeout` do cliente HTTP (deve ser `> timeoutServidorMs`). */
  timeoutMs?: number;
  maxResults?: number;
  maxPollsJob?: number;
  intervaloPollingMs?: number;
  guardaOrcamento?: GuardaOrcamentoExecucao;
  fetchFn?: typeof fetch;
}

export interface ResultadoConsultaBigQueryRest {
  rows: LinhaBigQuery[];
  totalBytesBilled: number;
  cacheHit: boolean;
  jobId?: string;
}

export interface MetadadosErroConsultaBigQueryRest {
  totalBytesBilled: number | null;
  cacheHit: boolean;
  jobId?: string;
  paginasLidas: number;
  linhasLidas: number;
  totalRowsEsperado: number | null;
}

/**
 * Erro lançado após `jobComplete: true` preservando `totalBytesBilled` já cobrados e metadados
 * de paginação, impedindo perda de contabilização na cota mensal do BigQuery (Issue #118).
 */
export class ErroConsultaBigQueryRest extends Error {
  readonly totalBytesBilled: number | null;
  readonly cacheHit: boolean;
  readonly jobId?: string;
  readonly paginasLidas: number;
  readonly linhasLidas: number;
  readonly totalRowsEsperado: number | null;

  constructor(mensagem: string, meta: MetadadosErroConsultaBigQueryRest) {
    super(mensagem);
    this.name = "ErroConsultaBigQueryRest";
    this.totalBytesBilled = meta.cacheHit ? 0 : meta.totalBytesBilled;
    this.cacheHit = meta.cacheHit;
    this.jobId = meta.jobId;
    this.paginasLidas = meta.paginasLidas;
    this.linhasLidas = meta.linhasLidas;
    this.totalRowsEsperado = meta.totalRowsEsperado;
  }
}

interface RespostaQueriesBigQueryJson {
  jobComplete?: boolean;
  jobReference?: { jobId?: string; location?: string };
  totalBytesBilled?: unknown;
  totalRows?: unknown;
  cacheHit?: boolean;
  rows?: LinhaBigQuery[];
  pageToken?: string;
}

/** Converte célula escalar do BigQuery (inclusive notação científica) em número finito ou `null` (nunca `0`). */
export function parsearNumeroBigQuery(valor: unknown): number | null {
  if (typeof valor === "number") {
    return Number.isFinite(valor) ? valor : null;
  }
  if (typeof valor === "string") {
    const limpo = valor.trim();
    if (!limpo) return null;
    const n = Number(limpo);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Valida estritamente um inteiro INT64 não negativo serializado como string ou número pelo BigQuery. */
export function parsearInteiroNaoNegativoBigQuery(valor: unknown): number | null {
  if (typeof valor === "number") {
    return Number.isSafeInteger(valor) && valor >= 0 ? valor : null;
  }
  if (typeof valor === "string" && /^\d+$/.test(valor.trim())) {
    const n = Number(valor.trim());
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

async function esperarMs(ms: number): Promise<void> {
  await new Promise<void>((r) => setTimeout(r, ms));
}

async function consultarBytesBilledDoJob(opcoes: {
  urlBase: string;
  projectId: string;
  jobId: string;
  location: string;
  accessToken: string;
  timeoutMs: number;
  fetchFn: typeof fetch;
}): Promise<{ totalBytesBilled: number; cacheHit: boolean }> {
  const url =
    `${opcoes.urlBase}/bigquery/v2/projects/${encodeURIComponent(opcoes.projectId)}/jobs/${
      encodeURIComponent(opcoes.jobId)
    }?location=${encodeURIComponent(opcoes.location)}&fields=${
      encodeURIComponent("statistics.query(totalBytesBilled,totalBytesProcessed,cacheHit)")
    }`;
  const resp = await opcoes.fetchFn(url, {
    method: "GET",
    headers: { Authorization: `Bearer ${opcoes.accessToken}` },
    signal: AbortSignal.timeout(opcoes.timeoutMs),
  });
  if (!resp.ok) {
    await resp.body?.cancel();
    throw new Error(`BigQuery GET /jobs falhou: HTTP ${resp.status}`);
  }
  const dados = (await resp.json()) as {
    statistics?: { query?: { totalBytesBilled?: unknown; cacheHit?: boolean } };
  };
  const queryStats = dados.statistics?.query;
  if (queryStats?.cacheHit === true) {
    return { totalBytesBilled: 0, cacheHit: true };
  }
  const billed = parsearInteiroNaoNegativoBigQuery(queryStats?.totalBytesBilled);
  if (billed === null) {
    throw new Error("Resposta BigQuery GET /jobs sem totalBytesBilled válido.");
  }
  return { totalBytesBilled: billed, cacheHit: false };
}

/**
 * Executa uma consulta SQL padrão parametrizada na BigQuery REST API v2, mantendo
 * `timeoutServidorMs < timeoutMs` para permitir polling limpo de `jobComplete: false`,
 * drenando todas as páginas de `pageToken` e garantindo contabilização exata de `totalBytesBilled`.
 */
export async function executarConsultaBigQueryRest(
  opcoes: OpcoesConsultaBigQueryRest,
): Promise<ResultadoConsultaBigQueryRest> {
  const urlBase = (opcoes.urlBase ?? URL_BASE_BIGQUERY_PADRAO).replace(/\/+$/, "");
  const location = opcoes.location ?? LOCALIZACAO_BIGQUERY_PADRAO;
  const timeoutMs = opcoes.timeoutMs ?? TIMEOUT_HTTP_BIGQUERY_PADRAO_MS;
  const timeoutServidorMs = opcoes.timeoutServidorMs ??
    Math.min(TIMEOUT_SERVIDOR_BIGQUERY_PADRAO_MS, Math.floor(timeoutMs / 2));
  if (timeoutServidorMs <= 0 || timeoutServidorMs >= timeoutMs) {
    throw new Error(
      `Configuração inválida de timeout BigQuery: timeoutServidorMs (${timeoutServidorMs}) deve ser > 0 e < timeoutMs (${timeoutMs}).`,
    );
  }
  const maxResults = opcoes.maxResults ?? MAX_RESULTS_POR_PAGINA_PADRAO;
  const maxPolls = opcoes.maxPollsJob ?? MAX_POLLS_JOB_PADRAO;
  const intervaloPollingMs = opcoes.intervaloPollingMs ?? INTERVALO_POLLING_PADRAO_MS;
  const fetchFn = opcoes.fetchFn ?? fetch;

  const urlQueries =
    `${urlBase}/bigquery/v2/projects/${encodeURIComponent(opcoes.projectId)}/queries`;
  const respInicial = await fetchFn(urlQueries, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${opcoes.accessToken}`,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify({
      query: opcoes.query,
      useLegacySql: false,
      parameterMode: "NAMED",
      queryParameters: opcoes.queryParameters,
      location,
      jobCreationMode: "JOB_CREATION_REQUIRED",
      useQueryCache: opcoes.useQueryCache,
      timeoutMs: timeoutServidorMs,
      maxResults,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!respInicial.ok) {
    await respInicial.body?.cancel();
    throw new Error(`BigQuery POST /queries falhou: HTTP ${respInicial.status}`);
  }

  let paginaAtual = (await respInicial.json()) as RespostaQueriesBigQueryJson;
  const jobId = paginaAtual.jobReference?.jobId;
  const jobLocation = paginaAtual.jobReference?.location ?? location;

  let polls = 0;
  while (paginaAtual.jobComplete === false) {
    if (!jobId) {
      throw new Error("BigQuery retornou jobComplete=false sem jobReference.jobId.");
    }
    if (
      polls >= maxPolls ||
      (opcoes.guardaOrcamento && !opcoes.guardaOrcamento.possuiOrcamento())
    ) {
      throw new Error("BigQuery excedeu o limite de polling/orçamento antes de concluir o job.");
    }
    polls++;
    await esperarMs(intervaloPollingMs);
    const urlPoll = `${urlQueries}/${encodeURIComponent(jobId)}?location=${
      encodeURIComponent(jobLocation)
    }&timeoutMs=${timeoutServidorMs}&maxResults=${maxResults}`;
    const respPoll = await fetchFn(urlPoll, {
      method: "GET",
      headers: { Authorization: `Bearer ${opcoes.accessToken}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!respPoll.ok) {
      await respPoll.body?.cancel();
      throw new Error(`BigQuery GET /queries polling falhou: HTTP ${respPoll.status}`);
    }
    paginaAtual = (await respPoll.json()) as RespostaQueriesBigQueryJson;
  }

  const rows: LinhaBigQuery[] = Array.isArray(paginaAtual.rows)
    ? [...paginaAtual.rows]
    : [];
  let cacheHit = paginaAtual.cacheHit === true;
  let totalBytesBilled = parsearInteiroNaoNegativoBigQuery(
    paginaAtual.totalBytesBilled,
  );
  const totalRowsEsperado = parsearInteiroNaoNegativoBigQuery(
    paginaAtual.totalRows,
  );

  let paginasLidas = 1;
  const criarErroPosJob = (mensagem: string): ErroConsultaBigQueryRest =>
    new ErroConsultaBigQueryRest(mensagem, {
      totalBytesBilled,
      cacheHit,
      jobId,
      paginasLidas,
      linhasLidas: rows.length,
      totalRowsEsperado,
    });

  let pageToken = paginaAtual.pageToken;
  while (pageToken) {
    if (!jobId) {
      throw criarErroPosJob("BigQuery retornou pageToken sem jobId para paginação.");
    }
    if (opcoes.guardaOrcamento && !opcoes.guardaOrcamento.possuiOrcamento()) {
      const motivo = opcoes.guardaOrcamento.motivoEstouro() ?? "wall_clock";
      const totalRowsTxt = totalRowsEsperado !== null ? String(totalRowsEsperado) : "?";
      throw criarErroPosJob(
        `BigQuery interrompido na paginação (${motivo}, ${paginasLidas} pág., ${rows.length}/${totalRowsTxt} linhas, wall ${opcoes.guardaOrcamento.decorridoMs()} ms, CPU ${opcoes.guardaOrcamento.cpuDecorridaMs()} ms).`,
      );
    }
    const urlPag = `${urlQueries}/${encodeURIComponent(jobId)}?location=${
      encodeURIComponent(jobLocation)
    }&pageToken=${encodeURIComponent(pageToken)}&maxResults=${maxResults}`;
    const respPag = await fetchFn(urlPag, {
      method: "GET",
      headers: { Authorization: `Bearer ${opcoes.accessToken}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!respPag.ok) {
      await respPag.body?.cancel();
      throw criarErroPosJob(`BigQuery paginação falhou: HTTP ${respPag.status}`);
    }
    const proxima = (await respPag.json()) as RespostaQueriesBigQueryJson;
    paginasLidas++;
    if (Array.isArray(proxima.rows)) rows.push(...proxima.rows);
    if (totalBytesBilled === null) {
      totalBytesBilled = parsearInteiroNaoNegativoBigQuery(
        proxima.totalBytesBilled,
      );
    }
    pageToken = proxima.pageToken;
  }

  if (totalRowsEsperado !== null && rows.length !== totalRowsEsperado) {
    throw criarErroPosJob(
      `BigQuery retornou ${rows.length} linhas de ${totalRowsEsperado} esperadas.`,
    );
  }

  if (cacheHit) {
    return { rows, totalBytesBilled: 0, cacheHit: true, jobId };
  }

  if (totalBytesBilled === null) {
    if (!jobId) {
      throw new Error(
        "Resposta BigQuery sem totalBytesBilled e sem jobId para auditoria de cota.",
      );
    }
    const statsJob = await consultarBytesBilledDoJob({
      urlBase,
      projectId: opcoes.projectId,
      jobId,
      location: jobLocation,
      accessToken: opcoes.accessToken,
      timeoutMs,
      fetchFn,
    });
    totalBytesBilled = statsJob.totalBytesBilled;
    cacheHit = statsJob.cacheHit;
  }

  return { rows, totalBytesBilled, cacheHit, jobId };
}
