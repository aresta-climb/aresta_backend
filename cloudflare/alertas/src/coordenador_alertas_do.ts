// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Biblioteca de coordenação atômica cross-isolate para o `aresta-alertas-worker`.
 *
 * Centraliza:
 * 1. Persistência fortemente consistente no SQLite do Durable Object (`RepositorioIssuesCoordenadorSql`).
 * 2. Derivação determinística de chaves de coordenação de webhooks (`resolverChaveCoordenacaoWebhook`).
 * 3. Seleção canônica de Issues do GitHub excluindo duplicatas descartadas (`selecionarIssueCanonicaElegivel`).
 * 4. Guarda anti-cascata para fechamento GitHub -> Sentry (`deveSincronizarFechamentoParaSentry`).
 * 5. Classe base `CoordenadorAlertasDurableObject` com fila FIFO por instância e reporte Fail-Fast ao Sentry.
 */

import {
  InterfaceRelatorSentry,
  relatarErroSentry,
  relatorSentryPadrao,
} from "../../../supabase/functions/compartilhado/relator_sentry.ts";
import {
  ArmazenamentoSqlCompativel,
  EstadoDurableObjectSqlCompativel,
  InterfaceRepositorioIssuesCoordenador,
  RegistroIssueCanonica,
} from "./coordenador_alertas_fake.ts";

export type {
  ArmazenamentoSqlCompativel,
  CursorSqlCompativel,
  EstadoDurableObjectSqlCompativel,
  InterfaceRepositorioIssuesCoordenador,
  NamespaceDurableObjectCompativel,
  RegistroIssueCanonica,
  StubDurableObjectCompativel,
} from "./coordenador_alertas_fake.ts";

const REGEX_LINK_SENTRY_COORDENADOR =
  /https:\/\/[a-zA-Z0-9.-]*sentry\.io(?:\/organizations\/[^/\s]+)?\/issues\/([0-9]+)(?:\/[^\s)]*)?/;

const SQL_CRIAR_TABELA_ISSUES_CANONICAS = `
  CREATE TABLE IF NOT EXISTS issues_canonicas (
    chave TEXT PRIMARY KEY,
    repositorio TEXT NOT NULL,
    numero_issue INTEGER NOT NULL,
    url_issue TEXT NOT NULL,
    atualizada_em_ms INTEGER NOT NULL
  )
`;

interface LinhaIssueCanonicaSql extends Record<string, unknown> {
  chave: string;
  repositorio: string;
  numero_issue: number;
  url_issue: string;
  atualizada_em_ms: number;
}

/**
 * Repositório síncrono e fortemente consistente sobre `ctx.storage.sql` do Durable Object.
 */
export class RepositorioIssuesCoordenadorSql implements InterfaceRepositorioIssuesCoordenador {
  private readonly sql: ArmazenamentoSqlCompativel;

  constructor(sql: ArmazenamentoSqlCompativel, inicializarAgora = true) {
    this.sql = sql;
    if (inicializarAgora) {
      this.garantirSchema();
    }
  }

  garantirSchema(): void {
    this.sql.exec(SQL_CRIAR_TABELA_ISSUES_CANONICAS);
  }

  obter(chave: string): RegistroIssueCanonica | null {
    const linhas = this.sql
      .exec<LinhaIssueCanonicaSql>(
        "SELECT chave, repositorio, numero_issue, url_issue, atualizada_em_ms FROM issues_canonicas WHERE chave = ?",
        chave,
      )
      .toArray();
    if (linhas.length === 0) {
      return null;
    }
    const linha = linhas[0];
    return {
      chave: String(linha.chave),
      repositorio: String(linha.repositorio),
      numeroIssue: Number(linha.numero_issue),
      urlIssue: String(linha.url_issue),
      atualizadaEmMs: Number(linha.atualizada_em_ms),
    };
  }

  salvar(registro: RegistroIssueCanonica): void {
    this.sql.exec(
      "INSERT OR REPLACE INTO issues_canonicas (chave, repositorio, numero_issue, url_issue, atualizada_em_ms) VALUES (?, ?, ?, ?, ?)",
      registro.chave,
      registro.repositorio,
      registro.numeroIssue,
      registro.urlIssue,
      registro.atualizadaEmMs,
    );
  }

  remover(chave: string): void {
    this.sql.exec("DELETE FROM issues_canonicas WHERE chave = ?", chave);
  }
}

/**
 * Normaliza componentes de chave de coordenação para roteamento determinístico via `idFromName`.
 */
function normalizarSegmentoChave(valor: unknown): string {
  return String(valor ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Deriva a chave global do Durable Object para um webhook autenticado.
 * Retorna `null` para eventos sem risco de corrida (ex.: feedbacks comunitários, PRs, healthcheck).
 */
export function resolverChaveCoordenacaoWebhook(
  caminho: string,
  headers: Headers,
  payload: Record<string, unknown>,
): string | null {
  const caminhoNormalizado = caminho.replace(/\/+$/, "") || "/";

  if (caminhoNormalizado === "/webhook/sentry") {
    const recurso = headers.get("sentry-hook-resource") || "event_alert";
    const acao = String(payload?.action ?? "");
    const dados = (payload?.data ?? {}) as Record<string, unknown>;
    const issue = (dados.issue ?? {}) as Record<string, unknown>;
    const evento = (dados.event ?? {}) as Record<string, unknown>;

    const idIssueSentry = String(issue.id ?? evento.issue_id ?? "").trim();
    if (idIssueSentry) {
      return `sentry:${idIssueSentry}`;
    }

    if (
      recurso === "metric_alert" &&
      (acao === "critical" || acao === "warning" || acao === "triggered")
    ) {
      const titulo = normalizarSegmentoChave(
        dados.description_title || "alerta critico de metrica",
      );
      return `metrica:${titulo}`;
    }

    return null;
  }

  if (caminhoNormalizado === "/webhook/github") {
    const eventoGithub = headers.get("x-github-event") || "";
    const acao = String(payload?.action ?? "");
    const repositorio = normalizarSegmentoChave(
      (payload?.repository as Record<string, unknown> | undefined)?.full_name,
    );

    if (eventoGithub === "issues") {
      const corpo = String((payload?.issue as Record<string, unknown> | undefined)?.body ?? "");
      const matchSentry = corpo.match(REGEX_LINK_SENTRY_COORDENADOR);
      if (matchSentry?.[1]) {
        return `sentry:${matchSentry[1]}`;
      }
      return null;
    }

    if (eventoGithub === "workflow_run" && acao === "completed") {
      const run = (payload?.workflow_run ?? {}) as Record<string, unknown>;
      const nomeWorkflow = normalizarSegmentoChave(run.name);
      const branch = normalizarSegmentoChave(run.head_branch);
      if (repositorio && nomeWorkflow && branch) {
        return `ci:${repositorio}:${nomeWorkflow}:${branch}`;
      }
      return null;
    }

    if (eventoGithub === "check_run" && acao === "completed") {
      const checkRun = (payload?.check_run ?? {}) as Record<string, unknown>;
      const suite = (checkRun.check_suite ?? {}) as Record<string, unknown>;
      const nomeCheck = normalizarSegmentoChave(checkRun.name);
      const branch = normalizarSegmentoChave(suite.head_branch);
      if (repositorio && nomeCheck && branch) {
        return `check:${repositorio}:${nomeCheck}:${branch}`;
      }
      return null;
    }

    if (eventoGithub === "status") {
      const contexto = normalizarSegmentoChave(payload?.context);
      if (repositorio && contexto) {
        return `status:${repositorio}:${contexto}`;
      }
      return null;
    }
  }

  return null;
}

/**
 * Representação mínima de uma Issue retornada pela API do GitHub para seleção canônica.
 */
export interface IssueGithubCandidata {
  number: number;
  state?: string;
  state_reason?: string | null;
  pull_request?: unknown;
}

const MOTIVOS_FECHAMENTO_DESCARTADO = new Set(["not_planned", "duplicate"]);

/**
 * Indica se uma Issue fechada no GitHub foi descartada (`not_planned` ou `duplicate`)
 * e portanto não deve jamais ser reaberta automaticamente nem acionar resolução no Sentry.
 */
export function ehMotivoFechamentoDescartado(stateReason: string | null | undefined): boolean {
  return MOTIVOS_FECHAMENTO_DESCARTADO.has(normalizarSegmentoChave(stateReason));
}

/**
 * Seleciona a Issue canônica elegível entre candidatas do GitHub:
 * - Exclui Pull Requests e Issues fechadas como `not_planned` ou `duplicate`.
 * - Prioriza Issues abertas (`numeroPreferido` primeiro, depois menor número).
 * - Na ausência de abertas, prioriza Issues fechadas concluídas (`numeroPreferido` primeiro, depois menor número).
 */
export function selecionarIssueCanonicaElegivel<T extends IssueGithubCandidata>(
  candidatas: T[],
  numeroPreferido?: number,
): T | undefined {
  const elegiveis = candidatas.filter(
    (item) =>
      !item.pull_request &&
      !(item.state === "closed" && ehMotivoFechamentoDescartado(item.state_reason)),
  );
  if (elegiveis.length === 0) {
    return undefined;
  }

  const abertas = elegiveis
    .filter((item) => item.state !== "closed")
    .sort((a, b) => a.number - b.number);
  if (abertas.length > 0) {
    if (numeroPreferido !== undefined) {
      const preferidaAberta = abertas.find((item) => item.number === numeroPreferido);
      if (preferidaAberta) {
        return preferidaAberta;
      }
    }
    return abertas[0];
  }

  const fechadasConcluidas = elegiveis.sort((a, b) => a.number - b.number);
  if (numeroPreferido !== undefined) {
    const preferidaFechada = fechadasConcluidas.find((item) => item.number === numeroPreferido);
    if (preferidaFechada) {
      return preferidaFechada;
    }
  }
  return fechadasConcluidas[0];
}

/**
 * Decisão da guarda anti-cascata ao receber `issues.closed` no GitHub para uma Issue vinculada ao Sentry.
 */
export interface DecisaoSincronizacaoFechamentoSentry {
  sincronizar: boolean;
  motivoIgnorado?: "fechamento_nao_concluido" | "outra_issue_aberta";
}

/**
 * Determina se o fechamento de uma Issue no GitHub deve marcar a Issue correspondente como `resolved` no Sentry.
 */
export function deveSincronizarFechamentoParaSentry(
  stateReason: string | null | undefined,
  possuiOutraIssueAberta: boolean,
): DecisaoSincronizacaoFechamentoSentry {
  if (ehMotivoFechamentoDescartado(stateReason)) {
    return { sincronizar: false, motivoIgnorado: "fechamento_nao_concluido" };
  }
  if (possuiOutraIssueAberta) {
    return { sincronizar: false, motivoIgnorado: "outra_issue_aberta" };
  }
  return { sincronizar: true };
}

/**
 * Campos mínimos de ambiente exigidos pelo `CoordenadorAlertasDurableObject` para observabilidade.
 */
export interface AmbienteMinimoCoordenador {
  SENTRY_DSN?: string;
  SENTRY_ENVIRONMENT?: string;
  relatorSentry?: InterfaceRelatorSentry;
  repositorioIssuesCoordenador?: InterfaceRepositorioIssuesCoordenador;
}

export type ProcessadorRequisicaoCoordenador<TAmbiente extends AmbienteMinimoCoordenador> = (
  requisicao: Request,
  env: TAmbiente & { repositorioIssuesCoordenador: InterfaceRepositorioIssuesCoordenador },
) => Promise<Response>;

/**
 * Durable Object SQLite responsável por serializar em fila FIFO todas as requisições
 * concorrentes de um mesmo incidente (`idFromName(chave)`) sem segurar `blockConcurrencyWhile`
 * sobre chamadas HTTP externas.
 */
export class CoordenadorAlertasDurableObject<
  TAmbiente extends AmbienteMinimoCoordenador = AmbienteMinimoCoordenador,
> {
  private readonly env: TAmbiente;
  private readonly processador: ProcessadorRequisicaoCoordenador<TAmbiente>;
  private readonly repositorio: RepositorioIssuesCoordenadorSql;
  private readonly pronto: Promise<void>;
  private filaExecucao: Promise<void> = Promise.resolve();

  constructor(
    estado: EstadoDurableObjectSqlCompativel,
    env: TAmbiente,
    processador: ProcessadorRequisicaoCoordenador<TAmbiente>,
  ) {
    this.env = env;
    this.processador = processador;
    this.repositorio = new RepositorioIssuesCoordenadorSql(estado.storage.sql, false);
    const inicializar = (): Promise<void> => {
      this.repositorio.garantirSchema();
      return Promise.resolve();
    };
    this.pronto = estado.blockConcurrencyWhile
      ? estado.blockConcurrencyWhile(inicializar)
      : inicializar();
  }

  async fetch(requisicao: Request): Promise<Response> {
    await this.pronto;
    const anterior = this.filaExecucao;
    let liberar!: () => void;
    this.filaExecucao = anterior.then(
      () =>
        new Promise<void>((resolve) => {
          liberar = resolve;
        }),
    );

    await anterior;
    try {
      return await this.processador(requisicao, {
        ...this.env,
        repositorioIssuesCoordenador: this.repositorio,
      });
    } catch (erro: unknown) {
      await relatarErroSentry(
        erro,
        {
          dsn: this.env.SENTRY_DSN,
          servico: "aresta-alertas-worker",
          ambiente: this.env.SENTRY_ENVIRONMENT?.trim() || "producao",
          requisicao,
          tags: { componente: "coordenador_alertas_do" },
        },
        this.env.relatorSentry ?? relatorSentryPadrao,
      );
      throw erro;
    } finally {
      liberar();
    }
  }
}
