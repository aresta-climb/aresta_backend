// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Cliente HTTP de produção para consulta de Issues abertas `[Croqui]` em `aresta-climb/aresta_db`.
 *
 * Implementa rigorosamente o filtro seguro da PEA-0044:
 * - Autentica via GitHub App (`PAINEL_GITHUB_APP_*`, tokens efêmeros de 1 h) em Fail-Fast;
 * - Aplica exatamente `sanitizarLabel` (50 chars) idêntico a `app-feedback/handler.ts`;
 * - Pagina todas as páginas via cabeçalho `Link: rel="next"`;
 * - Descarta `pull_request` e exige casamento exato delimitado pelo `croqui_id` completo;
 * - Nunca consulta nem expõe `feedback_diagnosticos` (privacidade);
 * - Cache volátil interno na borda por `300 s`.
 */

import type {
  FeedbackAbertoCroqui,
  RespostaFeedbacksCroqui,
} from "../../../aresta_api/openapi/generated/ts/painel.ts";
import {
  type CredencialGithubApp,
  ProvedorTokenGithubApp,
  validarCredencialGithubApp,
} from "./autenticacao_github_app.ts";
import type { CacheVolatilPainel } from "./cliente_sentry_api.ts";

export interface InterfaceClienteGithubFeedbacks {
  listarFeedbacksAbertosCroqui(croquiId: string): Promise<RespostaFeedbacksCroqui>;
}

export const REPOSITORIO_FEEDBACKS_PADRAO = "aresta-climb/aresta_db";
export const TIMEOUT_GITHUB_FEEDBACKS_MS = 8_000;
export const TTL_CACHE_FEEDBACKS_SEGUNDOS = 300;
const MAX_PAGINAS_GITHUB_PADRAO = 20;

export interface OpcoesClienteGithubFeedbacksHttp {
  credencialGithubApp: CredencialGithubApp;
  provedorTokenGithub?: ProvedorTokenGithubApp;
  repositorio?: string;
  cache?: CacheVolatilPainel;
  fetchFn?: typeof fetch;
  agora?: () => Date;
  timeoutMs?: number;
  maxPaginas?: number;
}

interface IssueBrutaGithub {
  number?: unknown;
  title?: unknown;
  body?: unknown;
  created_at?: unknown;
  labels?: unknown;
  html_url?: unknown;
  comments?: unknown;
  pull_request?: unknown;
}

/**
 * Reproduz integralmente `sanitizarLabel` de `supabase/functions/app-feedback/handler.ts`
 * (remoção de vírgula e quebras de linha + truncamento em 50 caracteres).
 */
export function sanitizarLabelGithubFeedback(label: string): string {
  return label.replace(/[,\r\n]/g, "").trim().slice(0, 50);
}

/**
 * Aplica casamento exato e delimitado pelo `croqui_id` completo para impedir colisão entre
 * slugs com prefixo comum ou truncados em 50 caracteres.
 */
export function issueCorrespondeAoCroqui(
  titulo: string,
  corpo: string | null,
  croquiId: string,
): boolean {
  if (titulo.startsWith(`[Croqui | ${croquiId}]`)) {
    return true;
  }
  return (corpo ?? "").includes(`- **Pico / Croqui:** \`${croquiId}\``);
}

/**
 * Extrai a URL da próxima página (`rel="next"`) do cabeçalho RFC 5988 `Link` do GitHub,
 * exigindo origem estritamente igual a `https://api.github.com` para impedir exfiltração do token.
 */
export function extrairProximaUrlLink(cabecalhoLink: string | null): string | null {
  if (!cabecalhoLink) return null;
  for (const parte of cabecalhoLink.split(",")) {
    const match = /^\s*<([^>]+)>(.*)$/.exec(parte);
    if (!match) continue;
    const [, urlCandidata, parametros] = match;
    if (!/;\s*rel="next"(?:\s*;|\s*$)/.test(parametros)) continue;
    try {
      const parsed = new URL(urlCandidata);
      if (parsed.origin === "https://api.github.com") {
        return parsed.toString();
      }
    } catch {
      return null;
    }
  }
  return null;
}

function normalizarLabelsGithub(bruto: unknown): string[] {
  if (!Array.isArray(bruto)) return [];
  const nomes: string[] = [];
  for (const item of bruto) {
    if (typeof item === "string" && item.trim().length > 0) {
      nomes.push(item.trim());
    } else if (
      item &&
      typeof item === "object" &&
      typeof (item as { name?: unknown }).name === "string"
    ) {
      const nome = ((item as { name: string }).name).trim();
      if (nome.length > 0) nomes.push(nome);
    }
  }
  return nomes;
}

/**
 * Implementação HTTP de produção para consulta de feedbacks `[Croqui]` no GitHub.
 */
export class ClienteGithubFeedbacksHttp implements InterfaceClienteGithubFeedbacks {
  private readonly credencialGithubApp: CredencialGithubApp;
  private readonly provedorTokenGithub: ProvedorTokenGithubApp;
  private readonly repositorio: string;
  private readonly cache?: CacheVolatilPainel;
  private readonly fetchFn: typeof fetch;
  private readonly agora: () => Date;
  private readonly timeoutMs: number;
  private readonly maxPaginas: number;

  constructor(opcoes: OpcoesClienteGithubFeedbacksHttp) {
    this.credencialGithubApp = validarCredencialGithubApp(opcoes.credencialGithubApp);
    this.repositorio = opcoes.repositorio?.trim() || REPOSITORIO_FEEDBACKS_PADRAO;
    this.cache = opcoes.cache;
    this.fetchFn = opcoes.fetchFn ?? fetch;
    this.agora = opcoes.agora ?? (() => new Date());
    this.timeoutMs = opcoes.timeoutMs ?? TIMEOUT_GITHUB_FEEDBACKS_MS;
    this.maxPaginas = opcoes.maxPaginas ?? MAX_PAGINAS_GITHUB_PADRAO;
    this.provedorTokenGithub = opcoes.provedorTokenGithub ??
      new ProvedorTokenGithubApp({
        fetchFn: this.fetchFn,
        agora: this.agora,
        timeoutMs: this.timeoutMs,
      });
  }

  public async listarFeedbacksAbertosCroqui(
    croquiId: string,
  ): Promise<RespostaFeedbacksCroqui> {
    const chaveCache =
      `https://cache.painel.internal/croquis/${encodeURIComponent(croquiId)}/feedbacks`;
    if (this.cache) {
      const emCache = await this.cache.match(chaveCache);
      if (emCache) {
        return (await emCache.json()) as RespostaFeedbacksCroqui;
      }
    }

    const tokenGithub = await this.provedorTokenGithub.obterTokenInstalacao(
      this.credencialGithubApp,
    );
    const labelPico = sanitizarLabelGithubFeedback(`pico:${croquiId}`);
    const labelsParam = encodeURIComponent(`feedback:croqui,${labelPico}`);
    let proximaUrl: string | null =
      `https://api.github.com/repos/${this.repositorio}/issues?state=open&labels=${labelsParam}&per_page=100`;

    const itensPorNumero = new Map<number, FeedbackAbertoCroqui>();
    let paginaAtual = 0;

    while (proximaUrl && paginaAtual < this.maxPaginas) {
      paginaAtual += 1;
      const resp = await this.fetchFn(proximaUrl, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${tokenGithub}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "aresta-painel-api",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (!resp.ok) {
        const texto = await resp.text();
        throw new Error(
          `GitHub API retornou HTTP ${resp.status} ao listar feedbacks: ${texto}`,
        );
      }

      const lista = (await resp.json()) as IssueBrutaGithub[];
      for (const item of lista) {
        if (item.pull_request !== undefined) {
          continue;
        }
        const numero = typeof item.number === "number" ? item.number : 0;
        const titulo = typeof item.title === "string" ? item.title : "";
        const corpo = typeof item.body === "string" ? item.body : null;
        if (numero <= 0 || !issueCorrespondeAoCroqui(titulo, corpo, croquiId)) {
          continue;
        }
        itensPorNumero.set(numero, {
          numero,
          titulo,
          criado_em: typeof item.created_at === "string" ? item.created_at : "",
          labels: normalizarLabelsGithub(item.labels),
          html_url: typeof item.html_url === "string" ? item.html_url : "",
          comentarios: typeof item.comments === "number" ? item.comments : 0,
        });
      }

      proximaUrl = extrairProximaUrlLink(resp.headers.get("Link"));
    }

    const itens = [...itensPorNumero.values()].sort((a, b) =>
      b.criado_em !== a.criado_em
        ? b.criado_em.localeCompare(a.criado_em)
        : b.numero - a.numero
    );

    const resposta: RespostaFeedbacksCroqui = {
      croqui_id: croquiId,
      total_abertos: itens.length,
      itens,
      consultado_em: this.agora().toISOString(),
    };

    if (this.cache) {
      await this.cache.put(
        chaveCache,
        new Response(JSON.stringify(resposta), {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": `public, max-age=${TTL_CACHE_FEEDBACKS_SEGUNDOS}`,
          },
        }),
      );
    }

    return resposta;
  }
}
