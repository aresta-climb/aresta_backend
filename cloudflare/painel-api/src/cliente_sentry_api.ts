// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Cliente live read-only para a Sentry Business REST API (`https://us.sentry.io/api/0/`).
 *
 * Resolve `slug <-> project_id` numérico via `/organizations/{org}/projects/`, aplica
 * `category=error&outcome=accepted` em `stats_v2`, expande ambientes equivalentes de mobile,
 * desktop e backend e aplica cache volátil interno de 180 s (`public, max-age=180` no
 * `caches.default`, preservando `Cache-Control: no-store` nas respostas externas do Worker).
 */

import type {
  IssueAbertaSentry,
  ParametrosConsultaErrosSentry,
  PontoSerieErrosSentry,
  RespostaErrosSentry,
} from "../../../aresta_api/openapi/generated/ts/painel.ts";
import { ErroDominioPainel } from "./cliente_supabase_painel.ts";

export interface CacheVolatilPainel {
  match(chave: string | Request): Promise<Response | undefined>;
  put(chave: string | Request, resposta: Response): Promise<void>;
}

export interface InterfaceClienteSentryApi {
  consultarErros(params: ParametrosConsultaErrosSentry): Promise<RespostaErrosSentry>;
}

export const SERVICOS_BACKEND_CANONICOS: readonly string[] = [
  "atualizar-dados-dinamicos",
  "processar-exclusoes-agendadas",
  "app-feedback",
  "git-proxy",
  "create-pr",
  "aresta-alertas-worker",
  "aresta-catalogo",
  "aresta-app-links",
  "cloudflare-cemaden-proxy",
  "aresta-feedback-gateway",
  "aresta-previa-relay",
  "aresta-fixalog-worker",
  "gcp-vm-servicos-monitor",
  "painel-api",
];

export const TIMEOUT_SENTRY_API_MS = 8_000;
export const TTL_CACHE_SENTRY_SEGUNDOS = 180;
const URL_BASE_SENTRY_API = "https://us.sentry.io/api/0";
const REGEX_SERVICO_SENTRY_VALIDO = /^[A-Za-z0-9._-]{1,64}$/;

const PERIODOS_VALIDOS = new Set(["24h", "7d", "14d", "30d"]);

const AMBIENTES_EQUIVALENTES: Record<"producao" | "teste" | "dev", readonly string[]> = {
  producao: ["producao", "production", "prod"],
  teste: ["teste", "test", "beta", "staging", "pre_launch_report", "internal"],
  dev: ["dev", "development", "debug", "robo_caotico", "smoke_ci"],
};

/**
 * Expande o ambiente canônico do painel para todos os rótulos reais emitidos por
 * `aresta_backend`, `aresta_app`, `fixalog`, `aresta_editor` e `arestaclimb.com`.
 */
export function expandirAmbientesSentry(
  ambiente: "producao" | "teste" | "dev" | null | undefined,
): string[] {
  if (!ambiente) {
    return [];
  }
  return [...AMBIENTES_EQUIVALENTES[ambiente]];
}

export interface OpcoesClienteSentryApiHttp {
  organizacao: string;
  tokenApi: string;
  fetchFn?: typeof fetch;
  cache?: CacheVolatilPainel;
  timeoutMs?: number;
  agoraIso?: () => string;
}

interface ProjetoSentryBruto {
  id: string;
  slug: string;
}

interface RespostaStatsV2Bruta {
  intervals?: string[];
  groups?: Array<{
    by?: { project?: number | string; outcome?: string };
    series?: { "sum(quantity)"?: number[] };
  }>;
}

interface RespostaEventsStatsBruta {
  data?: Array<[number, Array<{ count?: number }>]>;
}

interface IssueSentryBruta {
  id: string;
  shortId?: string;
  title?: string;
  project?: { slug?: string };
  level?: string;
  count?: string | number;
  userCount?: number;
  firstSeen?: string;
  lastSeen?: string;
  permalink?: string;
  tags?: Array<{ key?: string; value?: string }>;
  annotations?: string[];
}

function extrairUrlGithubDeAnotacoes(anotacoes?: string[]): string | null {
  if (!Array.isArray(anotacoes)) return null;
  for (const item of anotacoes) {
    const match = /https:\/\/github\.com\/[^\s"'<>]+/.exec(item);
    if (match) {
      return match[0];
    }
  }
  return null;
}

function extrairValorTag(
  tags: Array<{ key?: string; value?: string }> | undefined,
  chave: string,
): string | null {
  if (!Array.isArray(tags)) return null;
  const encontrada = tags.find((t) => t.key === chave);
  return typeof encontrada?.value === "string" && encontrada.value.trim().length > 0
    ? encontrada.value.trim()
    : null;
}

function resolverIntervaloStats(periodo: string): string {
  return periodo === "24h" ? "1h" : "1d";
}

/** Implementação HTTP de produção do cliente Sentry Business REST API. */
export class ClienteSentryApiHttp implements InterfaceClienteSentryApi {
  private readonly organizacao: string;
  private readonly tokenApi: string;
  private readonly fetchFn: typeof fetch;
  private readonly cache?: CacheVolatilPainel;
  private readonly timeoutMs: number;
  private readonly agoraIso: () => string;

  constructor(opcoes: OpcoesClienteSentryApiHttp) {
    this.organizacao = opcoes.organizacao.trim();
    this.tokenApi = opcoes.tokenApi.trim();
    this.fetchFn = opcoes.fetchFn ?? fetch;
    this.cache = opcoes.cache;
    this.timeoutMs = opcoes.timeoutMs ?? TIMEOUT_SENTRY_API_MS;
    this.agoraIso = opcoes.agoraIso ?? (() => new Date().toISOString());
  }

  public async consultarErros(
    params: ParametrosConsultaErrosSentry,
  ): Promise<RespostaErrosSentry> {
    const periodoBruto = params.periodo?.trim() || "7d";
    const periodo = PERIODOS_VALIDOS.has(periodoBruto) ? periodoBruto : "7d";
    const projetoSlug = params.projeto?.trim() || null;
    const servico = params.servico?.trim() || null;
    if (servico !== null && !REGEX_SERVICO_SENTRY_VALIDO.test(servico)) {
      throw new ErroDominioPainel(
        "SERVICO_INVALIDO",
        400,
        "Parâmetro servico contém caracteres inválidos.",
      );
    }
    const ambiente = params.ambiente ?? null;

    const chaveCache =
      `https://cache-interno.painel.arestaclimb.com/sentry?org=${encodeURIComponent(this.organizacao)}&periodo=${periodo}&projeto=${encodeURIComponent(projetoSlug ?? "")}&servico=${encodeURIComponent(servico ?? "")}&ambiente=${encodeURIComponent(ambiente ?? "")}`;

    if (this.cache) {
      const hit = await this.cache.match(chaveCache);
      if (hit) {
        return (await hit.json()) as RespostaErrosSentry;
      }
    }

    const projetos = await this.obterJson<ProjetoSentryBruto[]>(
      `/organizations/${encodeURIComponent(this.organizacao)}/projects/`,
    );
    const idPorSlug = new Map<string, string>();
    const slugPorId = new Map<string, string>();
    for (const proj of projetos) {
      idPorSlug.set(proj.slug, String(proj.id));
      slugPorId.set(String(proj.id), proj.slug);
    }

    let projectIdFiltrado: string | null = null;
    if (projetoSlug) {
      const encontrado = idPorSlug.get(projetoSlug);
      if (!encontrado) {
        throw new ErroDominioPainel(
          "PROJETO_SENTRY_DESCONHECIDO",
          400,
          `Projeto Sentry desconhecido: '${projetoSlug}'.`,
        );
      }
      projectIdFiltrado = encontrado;
    }

    const ambientesExpandidos = expandirAmbientesSentry(ambiente);
    const intervalo = resolverIntervaloStats(periodo);

    const [serie, issuesBrutas] = await Promise.all([
      servico || ambientesExpandidos.length > 0
        ? this.consultarSerieEventsStats({
          periodo,
          intervalo,
          projectId: projectIdFiltrado,
          projetoRotulo: projetoSlug ?? "todos",
          servico,
          ambientes: ambientesExpandidos,
        })
        : this.consultarSerieStatsV2({
          periodo,
          intervalo,
          projectId: projectIdFiltrado,
          slugPorId,
        }),
      this.consultarIssuesAbertas({
        periodo,
        projectId: projectIdFiltrado,
        servico,
        ambientes: ambientesExpandidos,
      }),
    ]);

    const issuesAbertas: IssueAbertaSentry[] = issuesBrutas.map((item) => ({
      id: String(item.id),
      short_id: item.shortId ?? String(item.id),
      titulo: item.title ?? "(sem título)",
      projeto: item.project?.slug ?? projetoSlug ?? "desconhecido",
      servico: extrairValorTag(item.tags, "servico") ?? servico,
      ambiente: extrairValorTag(item.tags, "environment"),
      nivel: item.level ?? "error",
      eventos: Number(item.count ?? 0),
      usuarios_afetados: Number(item.userCount ?? 0),
      primeira_vez: item.firstSeen ?? this.agoraIso(),
      ultima_vez: item.lastSeen ?? this.agoraIso(),
      permalink: item.permalink ?? "",
      github_issue_url: extrairUrlGithubDeAnotacoes(item.annotations),
    }));

    const totalEventos = serie.reduce((soma, ponto) => soma + ponto.quantidade, 0);
    const resposta: RespostaErrosSentry = {
      periodo,
      projeto: projetoSlug,
      servico,
      ambiente,
      total_eventos: totalEventos,
      serie,
      issues_abertas: issuesAbertas,
      projetos_disponiveis: [...idPorSlug.keys()].sort(),
      servicos_disponiveis: [...SERVICOS_BACKEND_CANONICOS],
      gerado_em: this.agoraIso(),
    };

    if (this.cache) {
      await this.cache.put(
        chaveCache,
        new Response(JSON.stringify(resposta), {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": `public, max-age=${TTL_CACHE_SENTRY_SEGUNDOS}`,
          },
        }),
      );
    }

    return resposta;
  }

  private async consultarSerieStatsV2(opcoes: {
    periodo: string;
    intervalo: string;
    projectId: string | null;
    slugPorId: Map<string, string>;
  }): Promise<PontoSerieErrosSentry[]> {
    const query = new URLSearchParams({
      field: "sum(quantity)",
      category: "error",
      outcome: "accepted",
      interval: opcoes.intervalo,
      statsPeriod: opcoes.periodo,
    });
    query.append("groupBy", "project");
    query.append("groupBy", "outcome");
    if (opcoes.projectId) {
      query.set("project", opcoes.projectId);
    }

    const bruto = await this.obterJson<RespostaStatsV2Bruta>(
      `/organizations/${encodeURIComponent(this.organizacao)}/stats_v2/?${query.toString()}`,
    );

    const intervalos = bruto.intervals ?? [];
    const pontos: PontoSerieErrosSentry[] = [];
    for (const grupo of bruto.groups ?? []) {
      if (grupo.by?.outcome && grupo.by.outcome !== "accepted") {
        continue;
      }
      const idBruto = String(grupo.by?.project ?? "");
      const slug = opcoes.slugPorId.get(idBruto) ?? idBruto;
      const quantidades = grupo.series?.["sum(quantity)"] ?? [];
      for (let i = 0; i < intervalos.length; i++) {
        pontos.push({
          ts: intervalos[i],
          projeto: slug,
          quantidade: Number(quantidades[i] ?? 0),
        });
      }
    }
    return pontos;
  }

  private async consultarSerieEventsStats(opcoes: {
    periodo: string;
    intervalo: string;
    projectId: string | null;
    projetoRotulo: string;
    servico: string | null;
    ambientes: string[];
  }): Promise<PontoSerieErrosSentry[]> {
    const query = new URLSearchParams({
      yAxis: "count()",
      interval: opcoes.intervalo,
      statsPeriod: opcoes.periodo,
      query: opcoes.servico
        ? `event.type:error servico:${opcoes.servico}`
        : "event.type:error",
    });
    if (opcoes.projectId) {
      query.set("project", opcoes.projectId);
    }
    for (const amb of opcoes.ambientes) {
      query.append("environment", amb);
    }

    const bruto = await this.obterJson<RespostaEventsStatsBruta>(
      `/organizations/${encodeURIComponent(this.organizacao)}/events-stats/?${query.toString()}`,
    );

    return (bruto.data ?? []).map(([epochSeg, buckets]) => ({
      ts: new Date(epochSeg * 1000).toISOString(),
      projeto: opcoes.projetoRotulo,
      quantidade: buckets.reduce((soma, b) => soma + Number(b.count ?? 0), 0),
    }));
  }

  private consultarIssuesAbertas(opcoes: {
    periodo: string;
    projectId: string | null;
    servico: string | null;
    ambientes: string[];
  }): Promise<IssueSentryBruta[]> {
    const filtros = ["is:unresolved"];
    if (opcoes.servico) {
      filtros.push(`servico:${opcoes.servico}`);
    }
    const query = new URLSearchParams({
      query: filtros.join(" "),
      sort: "freq",
      limit: "25",
      statsPeriod: opcoes.periodo,
    });
    if (opcoes.projectId) {
      query.set("project", opcoes.projectId);
    }
    for (const amb of opcoes.ambientes) {
      query.append("environment", amb);
    }
    return this.obterJson<IssueSentryBruta[]>(
      `/organizations/${encodeURIComponent(this.organizacao)}/issues/?${query.toString()}`,
    );
  }

  private async obterJson<T>(caminho: string): Promise<T> {
    const resp = await this.fetchFn(`${URL_BASE_SENTRY_API}${caminho}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${this.tokenApi}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!resp.ok) {
      const corpo = await resp.text();
      throw new Error(
        `Sentry API respondeu HTTP ${resp.status} em ${caminho}: ${corpo.slice(0, 200)}`,
      );
    }
    return (await resp.json()) as T;
  }
}
