// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Interfaces e bibliotecas Fake determinísticas para o proxy live da Sentry Business REST API
 * e para o cache volátil compatível com `caches.default` da Cloudflare.
 */

import type {
  IssueAbertaSentry,
  ParametrosConsultaErrosSentry,
  PontoSerieErrosSentry,
  RespostaErrosSentry,
} from "../../../aresta_api/openapi/generated/ts/painel.ts";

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
  "aresta-feedback-gateway",
  "aresta-previa-relay",
  "aresta-fixalog-worker",
  "gcp-vm-servicos-monitor",
  "painel-api",
];

/**
 * Fake fiel ao comportamento do `caches.default` da Cloudflare: ignora silenciosamente
 * respostas com `Cache-Control: no-store`, armazenando apenas entradas com `max-age` público.
 */
export class CacheVolatilPainelFake implements CacheVolatilPainel {
  private readonly entradas = new Map<string, { corpo: string; status: number }>();

  private extrairChave(chave: string | Request): string {
    return typeof chave === "string" ? chave : chave.url;
  }

  public match(chave: string | Request): Promise<Response | undefined> {
    const item = this.entradas.get(this.extrairChave(chave));
    if (!item) {
      return Promise.resolve(undefined);
    }
    return Promise.resolve(
      new Response(item.corpo, {
        status: item.status,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      }),
    );
  }

  public async put(chave: string | Request, resposta: Response): Promise<void> {
    const cacheControl = (resposta.headers.get("Cache-Control") ?? "").toLowerCase();
    if (cacheControl.includes("no-store") || !cacheControl.includes("max-age=")) {
      await resposta.body?.cancel();
      return;
    }
    const corpo = await resposta.text();
    this.entradas.set(this.extrairChave(chave), { corpo, status: resposta.status });
  }
}

/**
 * Fake determinístico para testes do roteador e jornada E2E sem dependência de rede externa.
 */
export class ClienteSentryApiFake implements InterfaceClienteSentryApi {
  public erroForcado: string | null = null;
  public chamadas: ParametrosConsultaErrosSentry[] = [];
  public projetosDisponiveis: string[] = [
    "aresta-app",
    "aresta-backend",
    "aresta-editor",
    "aresta-painel",
    "arestaclimb-com",
    "fixalog",
  ];
  public issuesBase: IssueAbertaSentry[] = [
    {
      id: "1001",
      short_id: "ARESTA-BACKEND-1",
      titulo: "Timeout ao consultar R2",
      projeto: "aresta-backend",
      servico: "painel-api",
      ambiente: "producao",
      nivel: "error",
      eventos: 12,
      usuarios_afetados: 2,
      primeira_vez: "2026-12-25T10:00:00Z",
      ultima_vez: "2026-12-26T00:00:00Z",
      permalink: "https://sentry.io/issues/1001/",
      github_issue_url: "https://github.com/aresta-climb/aresta_backend/issues/12",
    },
    {
      id: "1002",
      short_id: "ARESTA-APP-7",
      titulo: "Exceção de rede offline",
      projeto: "aresta-app",
      servico: null,
      ambiente: "production",
      nivel: "error",
      eventos: 5,
      usuarios_afetados: 4,
      primeira_vez: "2026-12-25T12:00:00Z",
      ultima_vez: "2026-12-26T00:30:00Z",
      permalink: "https://sentry.io/issues/1002/",
      github_issue_url: null,
    },
  ];

  public consultarErros(
    params: ParametrosConsultaErrosSentry,
  ): Promise<RespostaErrosSentry> {
    this.chamadas.push({ ...params });
    if (this.erroForcado) {
      return Promise.reject(new Error(this.erroForcado));
    }

    const periodo = params.periodo?.trim() || "7d";
    const projeto = params.projeto?.trim() || null;
    const servico = params.servico?.trim() || null;
    const ambiente = params.ambiente ?? null;

    const filtradas = this.issuesBase.filter((issue) => {
      if (projeto && issue.projeto !== projeto) return false;
      if (servico && issue.servico !== servico) return false;
      if (ambiente === "producao" && !["producao", "production", "prod"].includes(issue.ambiente ?? "")) {
        return false;
      }
      if (ambiente === "teste" && !["teste", "test", "beta", "staging"].includes(issue.ambiente ?? "")) {
        return false;
      }
      if (ambiente === "dev" && !["dev", "development", "debug"].includes(issue.ambiente ?? "")) {
        return false;
      }
      return true;
    });

    const serie: PontoSerieErrosSentry[] = filtradas.map((issue) => ({
      ts: "2026-12-26T00:00:00Z",
      projeto: issue.projeto,
      quantidade: issue.eventos,
    }));
    const totalEventos = serie.reduce((soma, p) => soma + p.quantidade, 0);

    return Promise.resolve({
      periodo,
      projeto,
      servico,
      ambiente,
      total_eventos: totalEventos,
      serie,
      issues_abertas: filtradas,
      projetos_disponiveis: [...this.projetosDisponiveis],
      servicos_disponiveis: [...SERVICOS_BACKEND_CANONICOS],
      gerado_em: "2026-12-26T01:00:00Z",
    });
  }
}
