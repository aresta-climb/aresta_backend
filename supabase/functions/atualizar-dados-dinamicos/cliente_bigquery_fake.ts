// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Biblioteca `test-only` de Fake determinístico para OAuth2 Google (`POST /token`) e
 * BigQuery REST API v2 (`POST /queries`, `GET /queries/{jobId}`, `GET /jobs/{jobId}`).
 *
 * Verifica criptograficamente o JWT `RS256` contra a chave pública real, valida o contrato
 * REST v2 (`useLegacySql: false`, `parameterMode: "NAMED"`, `location: "US"`,
 * `jobCreationMode: "JOB_CREATION_REQUIRED"`, ausência de `JOIN`), codifica respostas no
 * formato nativo `f`/`v` (com `serie_json` compacto de 23 colunas por passo horário no Passo 2)
 * e simula polling, paginação e falhas determinísticas.
 */

import http from "node:http";
import {
  type CredenciaisServiceAccountGoogle,
  ESCOPO_OAUTH_BIGQUERY,
} from "./autenticacao_google_jwt.ts";
import { parsearNumeroBigQuery } from "./cliente_bigquery_rest.ts";
import { chaveCelulaGrade0p1 } from "./filtro_paises_restritos.ts";
import { arredondar } from "./geometria_contornos.ts";

export interface LinhaPrevisaoFakeWeatherNext {
  hours: number;
  temperature_2m_mean?: number | string | null;
  temperature_2m_p10?: number | string | null;
  temperature_2m_p50?: number | string | null;
  temperature_2m_p90?: number | string | null;
  dewpoint_temperature_2m_mean?: number | string | null;
  total_precipitation_1hr_mean?: number | string | null;
  total_precipitation_1hr_p10?: number | string | null;
  total_precipitation_1hr_p25?: number | string | null;
  total_precipitation_1hr_p50?: number | string | null;
  total_precipitation_1hr_p75?: number | string | null;
  total_precipitation_1hr_p90?: number | string | null;
  imerg_tp_1hr_mean?: number | string | null;
  imerg_tp_1hr_p50?: number | string | null;
  imerg_tp_1hr_p90?: number | string | null;
  wind_speed_10m_mean?: number | string | null;
  wind_speed_10m_p90?: number | string | null;
  u_component_of_wind_10m_mean?: number | string | null;
  v_component_of_wind_10m_mean?: number | string | null;
  total_cloud_cover_mean?: number | string | null;
  low_cloud_cover_mean?: number | string | null;
  surface_solar_radiation_downwards_1hr_mean?: number | string | null;
  total_sky_direct_solar_radiation_at_surface_1hr_mean?: number | string | null;
  mean_sea_level_pressure_mean?: number | string | null;
}

export interface CelulaFakeWeatherNext {
  lat: number;
  lon: number;
  horas: ReadonlyArray<LinhaPrevisaoFakeWeatherNext>;
}

export interface RodadaFakeWeatherNext {
  initTimeUtc: string;
  horizonteHoras: number;
  celulas: ReadonlyArray<CelulaFakeWeatherNext>;
}

export interface OpcoesClienteBigQueryFake {
  publicKey: CryptoKey;
  clientEmail: string;
  tokenUriEsperada?: string;
  projectId?: string;
  accessTokenEmitido?: string;
}

export interface ChamadaRegistradaBigQueryFake {
  metodo: string;
  pathname: string;
  corpo?: Record<string, unknown>;
}

interface JobArmazenadoFake {
  rows: Array<{ f: Array<{ v: unknown }> }>;
  totalBytesBilled: number;
  cacheHit: boolean;
  ciclosRestantesPendente: number;
  tamanhoPagina: number;
}

/** Gera par RSA 2048-bit real e JSON PKCS#8 de Service Account para testes determinísticos. */
export async function gerarCredenciaisServiceAccountFake(
  tokenUri = "https://oauth2.fake.local/token",
  clientEmail = "aresta-clima@app-escalada-croquis.iam.gserviceaccount.com",
): Promise<{
  credenciaisJson: string;
  credenciais: CredenciaisServiceAccountGoogle;
  publicKey: CryptoKey;
}> {
  const par = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const pkcs8 = new Uint8Array(
    await crypto.subtle.exportKey("pkcs8", par.privateKey),
  );
  let bin = "";
  for (let i = 0; i < pkcs8.length; i++) bin += String.fromCharCode(pkcs8[i]);
  const b64 = btoa(bin).replace(/(.{64})/g, "$1\n");
  const credenciais: CredenciaisServiceAccountGoogle = {
    client_email: clientEmail,
    private_key: `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----\n`,
    token_uri: tokenUri,
  };
  return {
    credenciaisJson: JSON.stringify(credenciais),
    credenciais,
    publicKey: par.publicKey,
  };
}

function decodificarBase64Url(texto: string): Uint8Array<ArrayBuffer> {
  const norm = texto.replace(/-/g, "+").replace(/_/g, "/");
  const pad = norm.length % 4 === 0 ? "" : "=".repeat(4 - (norm.length % 4));
  const bin = atob(norm + pad);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const ZERO_ABSOLUTO_C = 273.15;

function converterNum(
  bruto: number | string | null | undefined,
  fn: (n: number) => number,
): number | null {
  const n = parsearNumeroBigQuery(bruto);
  if (n === null) return null;
  const v = fn(n);
  return v === 0 ? 0 : v;
}

function calcularDirecaoVentoSqlFake(
  uBruto: number | string | null | undefined,
  vBruto: number | string | null | undefined,
): number | null {
  const u = parsearNumeroBigQuery(uBruto);
  const v = parsearNumeroBigQuery(vBruto);
  if (u === null || v === null) return null;
  const rad = Math.atan2(-u, -v);
  const grausBruto = rad < 0
    ? (rad * 180) / Math.PI + 360
    : (rad * 180) / Math.PI;
  const graus = arredondar(grausBruto, 1);
  return graus === 360 || graus === 0 ? 0 : graus;
}

function codificarLinhaCompactaBigQuery(
  linha: LinhaPrevisaoFakeWeatherNext,
): Array<number | null> {
  return [
    linha.hours,
    converterNum(linha.temperature_2m_mean, (k) => arredondar(k - ZERO_ABSOLUTO_C, 2)),
    converterNum(linha.temperature_2m_p10, (k) => arredondar(k - ZERO_ABSOLUTO_C, 2)),
    converterNum(linha.temperature_2m_p50, (k) => arredondar(k - ZERO_ABSOLUTO_C, 2)),
    converterNum(linha.temperature_2m_p90, (k) => arredondar(k - ZERO_ABSOLUTO_C, 2)),
    converterNum(linha.dewpoint_temperature_2m_mean, (k) => arredondar(k - ZERO_ABSOLUTO_C, 2)),
    converterNum(linha.total_precipitation_1hr_mean, (m) => arredondar(m * 1000, 4)),
    converterNum(linha.total_precipitation_1hr_p10, (m) => arredondar(m * 1000, 4)),
    converterNum(linha.total_precipitation_1hr_p25, (m) => arredondar(m * 1000, 4)),
    converterNum(linha.total_precipitation_1hr_p50, (m) => arredondar(m * 1000, 4)),
    converterNum(linha.total_precipitation_1hr_p75, (m) => arredondar(m * 1000, 4)),
    converterNum(linha.total_precipitation_1hr_p90, (m) => arredondar(m * 1000, 4)),
    converterNum(linha.imerg_tp_1hr_mean, (m) => arredondar(m * 1000, 4)),
    converterNum(linha.imerg_tp_1hr_p50, (m) => arredondar(m * 1000, 4)),
    converterNum(linha.imerg_tp_1hr_p90, (m) => arredondar(m * 1000, 4)),
    converterNum(linha.wind_speed_10m_mean, (ms) => arredondar(ms * 3.6, 2)),
    converterNum(linha.wind_speed_10m_p90, (ms) => arredondar(ms * 3.6, 2)),
    calcularDirecaoVentoSqlFake(
      linha.u_component_of_wind_10m_mean,
      linha.v_component_of_wind_10m_mean,
    ),
    converterNum(linha.total_cloud_cover_mean, (f) => arredondar(f * 100, 1)),
    converterNum(linha.low_cloud_cover_mean, (f) => arredondar(f * 100, 1)),
    converterNum(
      linha.surface_solar_radiation_downwards_1hr_mean,
      (j) => arredondar(j / 3600, 1),
    ),
    converterNum(
      linha.total_sky_direct_solar_radiation_at_surface_1hr_mean,
      (j) => arredondar(j / 3600, 1),
    ),
    converterNum(linha.mean_sea_level_pressure_mean, (pa) => arredondar(pa / 100, 1)),
  ];
}

function extrairCelulasMultipoint(sql: string): Set<string> | null {
  const match = /MULTIPOINT\(([^)]+)\)/i.exec(sql);
  if (!match) return null;
  const chaves = new Set<string>();
  for (const par of match[1].split(",")) {
    const [lonStr, latStr] = par.trim().split(/\s+/);
    const lon = Number(lonStr);
    const lat = Number(latStr);
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      chaves.add(chaveCelulaGrade0p1(lat, lon));
    }
  }
  return chaves;
}

export class ClienteBigQueryFake {
  public readonly accessTokenEmitido: string;
  public readonly chamadas: ChamadaRegistradaBigQueryFake[] = [];
  private readonly publicKey: CryptoKey;
  private readonly clientEmail: string;
  private tokenUriEsperada?: string;
  private readonly projectId: string;
  private rodadas: RodadaFakeWeatherNext[] = [];
  private bytesBilledPing = 10_485_760;
  private bytesBilledCompleto = 850_000_000;
  private omitirTotalBytesBilledNoQueries = false;
  private omitirJobIdNaResposta = false;
  private cacheHit = false;
  private ciclosJobPendente = 0;
  private atrasoRespostaQueriesMs = 0;
  private tamanhoPagina = 1000;
  private celulasOmitidas = new Set<string>();
  private statusHttpOAuth: number | null = null;
  private statusHttpQueries: number | null = null;
  private statusHttpJobs: number | null = null;
  private sequenciaJob = 0;
  private readonly jobs = new Map<string, JobArmazenadoFake>();

  constructor(opcoes: OpcoesClienteBigQueryFake) {
    this.publicKey = opcoes.publicKey;
    this.clientEmail = opcoes.clientEmail;
    this.tokenUriEsperada = opcoes.tokenUriEsperada;
    this.projectId = opcoes.projectId ?? "app-escalada-croquis";
    this.accessTokenEmitido =
      opcoes.accessTokenEmitido ?? "ya29.fake-weathernext-token";
  }

  public definirRodadasDisponiveis(rodadas: ReadonlyArray<RodadaFakeWeatherNext>): void {
    this.rodadas = [...rodadas];
  }

  public configurarBytesBilledPing(bytes: number): void {
    this.bytesBilledPing = bytes;
  }

  public configurarBytesBilledCompleto(bytes: number): void {
    this.bytesBilledCompleto = bytes;
  }

  public configurarOmitirTotalBytesBilledNoQueries(omitir: boolean): void {
    this.omitirTotalBytesBilledNoQueries = omitir;
  }

  public configurarOmitirJobIdNaResposta(omitir: boolean): void {
    this.omitirJobIdNaResposta = omitir;
  }

  public configurarCacheHit(cacheHit: boolean): void {
    this.cacheHit = cacheHit;
  }

  public configurarCiclosJobPendente(ciclos: number): void {
    this.ciclosJobPendente = ciclos;
  }

  public configurarAtrasoRespostaQueriesMs(atrasoMs: number): void {
    this.atrasoRespostaQueriesMs = Math.max(0, atrasoMs);
  }

  public configurarTamanhoPagina(tamanho: number): void {
    this.tamanhoPagina = Math.max(1, tamanho);
  }

  public configurarCelulasOmitidas(chaves: ReadonlyArray<string>): void {
    this.celulasOmitidas = new Set(chaves);
  }

  public configurarRespostaHttpOAuth(status: number | null): void {
    this.statusHttpOAuth = status;
  }

  public configurarRespostaHttpQueries(status: number | null): void {
    this.statusHttpQueries = status;
  }

  public configurarRespostaHttpJobs(status: number | null): void {
    this.statusHttpJobs = status;
  }

  private async verificarJwt(assertion: string, audEsperada: string): Promise<boolean> {
    const partes = assertion.split(".");
    if (partes.length !== 3) return false;
    try {
      const payload = JSON.parse(
        new TextDecoder().decode(decodificarBase64Url(partes[1])),
      ) as Record<string, unknown>;
      if (
        payload.iss !== this.clientEmail ||
        payload.scope !== ESCOPO_OAUTH_BIGQUERY ||
        payload.aud !== audEsperada ||
        typeof payload.iat !== "number" ||
        typeof payload.exp !== "number" ||
        payload.exp <= payload.iat
      ) {
        return false;
      }
      return await crypto.subtle.verify(
        "RSASSA-PKCS1-v1_5",
        this.publicKey,
        decodificarBase64Url(partes[2]),
        new TextEncoder().encode(`${partes[0]}.${partes[1]}`),
      );
    } catch {
      return false;
    }
  }

  private montarRespostaPaginaJob(
    jobId: string,
    job: JobArmazenadoFake,
    offset: number,
  ): Record<string, unknown> {
    const fatia = job.rows.slice(offset, offset + job.tamanhoPagina);
    const proximoOffset = offset + fatia.length;
    const resp: Record<string, unknown> = {
      kind: "bigquery#queryResponse",
      jobComplete: true,
      totalRows: String(job.rows.length),
      cacheHit: job.cacheHit,
      rows: fatia,
    };
    if (!this.omitirJobIdNaResposta) {
      resp.jobReference = {
        projectId: this.projectId,
        jobId,
        location: "US",
      };
    }
    if (!this.omitirTotalBytesBilledNoQueries) {
      resp.totalBytesBilled = String(job.cacheHit ? 0 : job.totalBytesBilled);
    }
    if (proximoOffset < job.rows.length) {
      resp.pageToken = `offset:${proximoOffset}`;
    }
    return resp;
  }

  private async processarRequisicao(
    metodo: string,
    url: URL,
    cabecalhoAuth: string,
    corpoTexto: string,
  ): Promise<{ status: number; json: Record<string, unknown> }> {
    const pathname = url.pathname;

    if (metodo === "POST" && pathname.endsWith("/token")) {
      this.chamadas.push({ metodo, pathname });
      if (this.statusHttpOAuth !== null) {
        return { status: this.statusHttpOAuth, json: { error: "oauth_erro_simulado" } };
      }
      const params = new URLSearchParams(corpoTexto);
      const grantType = params.get("grant_type");
      const assertion = params.get("assertion") ?? "";
      const audEsperada = this.tokenUriEsperada ?? url.toString();
      if (
        grantType !== "urn:ietf:params:oauth:grant-type:jwt-bearer" ||
        !(await this.verificarJwt(assertion, audEsperada))
      ) {
        return { status: 401, json: { error: "invalid_grant" } };
      }
      return {
        status: 200,
        json: {
          access_token: this.accessTokenEmitido,
          expires_in: 3600,
          token_type: "Bearer",
        },
      };
    }

    if (cabecalhoAuth !== `Bearer ${this.accessTokenEmitido}`) {
      return { status: 401, json: { error: { message: "Token ausente ou inválido" } } };
    }

    const prefixoProjeto = `/bigquery/v2/projects/${this.projectId}`;

    // POST /queries
    if (metodo === "POST" && pathname === `${prefixoProjeto}/queries`) {
      const corpo = JSON.parse(corpoTexto || "{}") as Record<string, unknown>;
      this.chamadas.push({ metodo, pathname, corpo });
      if (this.statusHttpQueries !== null) {
        return {
          status: this.statusHttpQueries,
          json: { error: { message: "Erro simulado BigQuery queries" } },
        };
      }
      if (
        corpo.useLegacySql !== false ||
        corpo.parameterMode !== "NAMED" ||
        corpo.location !== "US" ||
        corpo.jobCreationMode !== "JOB_CREATION_REQUIRED" ||
        typeof corpo.query !== "string"
      ) {
        return {
          status: 400,
          json: { error: { message: "Contrato BigQuery REST v2 violado" } },
        };
      }

      if (this.atrasoRespostaQueriesMs > 0) {
        const timeoutServidorReq = typeof corpo.timeoutMs === "number"
          ? corpo.timeoutMs
          : this.atrasoRespostaQueriesMs;
        await new Promise<void>((r) =>
          setTimeout(r, Math.min(this.atrasoRespostaQueriesMs, timeoutServidorReq))
        );
      }

      const sql = corpo.query;
      const paramsLista = Array.isArray(corpo.queryParameters)
        ? (corpo.queryParameters as Array<{
          name: string;
          parameterValue?: { value?: string; arrayValues?: Array<{ value?: string }> };
        }>)
        : [];
      const paramsMapa = new Map(paramsLista.map((p) => [p.name, p.parameterValue]));
      const ehPasso1 = sql.includes("ARRAY_LENGTH(t.forecast)");

      let rows: Array<{ f: Array<{ v: unknown }> }> = [];
      let billed = this.bytesBilledPing;

      if (ehPasso1) {
        if (corpo.useQueryCache !== false) {
          return {
            status: 400,
            json: { error: { message: "Passo 1 exige useQueryCache: false" } },
          };
        }
        const proximoIso = paramsMapa.get("proximo_init_utc")?.value ?? "";
        const proximoMs = Date.parse(proximoIso);
        const fimJanelaMs = proximoMs + 24 * 3_600_000;
        const filtradas = this.rodadas
          .filter((r) => {
            const ms = Date.parse(r.initTimeUtc);
            return Number.isFinite(ms) && ms >= proximoMs && ms < fimJanelaMs;
          })
          .sort((a, b) => a.initTimeUtc.localeCompare(b.initTimeUtc));
        rows = filtradas.map((r) => ({
          f: [{ v: r.initTimeUtc }, { v: String(r.horizonteHoras) }],
        }));
      } else {
        if (/\bJOIN\b/i.test(sql)) {
          return {
            status: 400,
            json: { error: { message: "JOIN proibido na consulta WeatherNext 3" } },
          };
        }
        const celulasSolicitadas = extrairCelulasMultipoint(sql);
        if (!celulasSolicitadas) {
          return {
            status: 400,
            json: { error: { message: "Passo 2 exige literal MULTIPOINT válido" } },
          };
        }
        billed = this.bytesBilledCompleto;
        const initsAlvo = new Set(
          (paramsMapa.get("inits_utc")?.arrayValues ?? [])
            .map((a) => a.value)
            .filter((v): v is string => typeof v === "string"),
        );
        const horizonteMax = Number(paramsMapa.get("horizonte_max_h")?.value ?? "360");

        for (const rodada of this.rodadas) {
          if (!initsAlvo.has(rodada.initTimeUtc)) continue;
          for (const celula of rodada.celulas) {
            const chave = chaveCelulaGrade0p1(celula.lat, celula.lon);
            if (!celulasSolicitadas.has(chave) || this.celulasOmitidas.has(chave)) continue;
            const horasFiltradas = celula.horas
              .filter((h) => h.hours <= horizonteMax)
              .sort((a, b) => a.hours - b.hours);
            rows.push({
              f: [
                { v: rodada.initTimeUtc },
                { v: String(celula.lon) },
                { v: String(celula.lat) },
                {
                  v: JSON.stringify(
                    horasFiltradas.map(codificarLinhaCompactaBigQuery),
                  ),
                },
              ],
            });
          }
        }
      }

      const jobId = `job_fake_${++this.sequenciaJob}`;
      const timeoutServidorReq = typeof corpo.timeoutMs === "number"
        ? corpo.timeoutMs
        : Infinity;
      const excedeuTimeoutServidor =
        this.atrasoRespostaQueriesMs > 0 &&
        this.atrasoRespostaQueriesMs > timeoutServidorReq;
      const job: JobArmazenadoFake = {
        rows,
        totalBytesBilled: billed,
        cacheHit: this.cacheHit,
        ciclosRestantesPendente: excedeuTimeoutServidor
          ? Math.max(1, this.ciclosJobPendente)
          : this.ciclosJobPendente,
        tamanhoPagina: this.tamanhoPagina,
      };
      this.jobs.set(jobId, job);

      if (job.ciclosRestantesPendente > 0) {
        job.ciclosRestantesPendente--;
        return {
          status: 200,
          json: {
            kind: "bigquery#queryResponse",
            jobComplete: false,
            ...(this.omitirJobIdNaResposta
              ? {}
              : {
                jobReference: {
                  projectId: this.projectId,
                  jobId,
                  location: "US",
                },
              }),
          },
        };
      }

      return { status: 200, json: this.montarRespostaPaginaJob(jobId, job, 0) };
    }

    // GET /queries/{jobId}
    if (metodo === "GET" && pathname.startsWith(`${prefixoProjeto}/queries/`)) {
      this.chamadas.push({ metodo, pathname });
      const jobId = pathname.slice(`${prefixoProjeto}/queries/`.length);
      const job = this.jobs.get(jobId);
      if (!job) return { status: 404, json: { error: { message: "Job não encontrado" } } };
      if (job.ciclosRestantesPendente > 0) {
        job.ciclosRestantesPendente--;
        return {
          status: 200,
          json: {
            kind: "bigquery#getQueryResultsResponse",
            jobComplete: false,
            jobReference: { projectId: this.projectId, jobId, location: "US" },
          },
        };
      }
      const pageToken = url.searchParams.get("pageToken");
      const offset = pageToken?.startsWith("offset:")
        ? Number(pageToken.slice("offset:".length))
        : 0;
      return { status: 200, json: this.montarRespostaPaginaJob(jobId, job, offset) };
    }

    // GET /jobs/{jobId}
    if (metodo === "GET" && pathname.startsWith(`${prefixoProjeto}/jobs/`)) {
      this.chamadas.push({ metodo, pathname });
      if (this.statusHttpJobs !== null) {
        return {
          status: this.statusHttpJobs,
          json: { error: { message: "Erro simulado GET /jobs" } },
        };
      }
      const jobId = pathname.slice(`${prefixoProjeto}/jobs/`.length);
      const job = this.jobs.get(jobId);
      if (!job) return { status: 404, json: { error: { message: "Job não encontrado" } } };
      return {
        status: 200,
        json: {
          kind: "bigquery#job",
          jobReference: { projectId: this.projectId, jobId, location: "US" },
          status: { state: "DONE" },
          statistics: {
            query: {
              totalBytesBilled: String(job.cacheHit ? 0 : job.totalBytesBilled),
              totalBytesProcessed: String(job.totalBytesBilled),
              cacheHit: job.cacheHit,
            },
          },
        },
      };
    }

    return { status: 404, json: { error: { message: `Rota não simulada: ${pathname}` } } };
  }

  public criarFetchFn(): typeof fetch {
    return async (
      input: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
          ? input.toString()
          : input.url,
      );
      const metodo = (init?.method ?? "GET").toUpperCase();
      const headers = new Headers(init?.headers);
      const corpoTexto = typeof init?.body === "string" ? init.body : "";
      const { status, json } = await this.processarRequisicao(
        metodo,
        url,
        headers.get("authorization") ?? "",
        corpoTexto,
      );
      return new Response(JSON.stringify(json), {
        status,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      });
    };
  }

  /** Inicia servidor HTTP real em `127.0.0.1:0` para testes de integração de fronteira (`index_test.ts`). */
  public async iniciarServidorLocal(): Promise<{
    urlBaseBigQuery: string;
    tokenUri: string;
    encerrar: () => Promise<void>;
  }> {
    const servidor = http.createServer((req, res) => {
      const chunks: Uint8Array[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const corpoTexto = Buffer.concat(chunks).toString("utf8");
        const portaAtual = (servidor.address() as { port: number }).port;
        const url = new URL(req.url ?? "/", `http://127.0.0.1:${portaAtual}`);
        void this.processarRequisicao(
          (req.method ?? "GET").toUpperCase(),
          url,
          String(req.headers.authorization ?? ""),
          corpoTexto,
        ).then(({ status, json }) => {
          res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
          res.end(JSON.stringify(json));
        });
      });
    });
    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    const porta = (servidor.address() as { port: number }).port;
    const base = `http://127.0.0.1:${porta}`;
    this.tokenUriEsperada = `${base}/token`;
    return {
      urlBaseBigQuery: base,
      tokenUri: `${base}/token`,
      encerrar: () => new Promise<void>((r) => servidor.close(() => r())),
    };
  }
}
