// SPDX-License-Identifier: MPL-2.0
// Copyright (C) 2026 Aresta Contributors

import {
  ResultadoObterStatusWorkflowGithub,
  ResumoExecucaoWorkflowGithub,
} from "./tipos.ts";

/**
 * Expressão cron UTC dedicada à auditoria diária (*dead-man's switch*) dos 16 workflows recorrentes
 * (`13:00 UTC` / `10:00 BRT`, duas horas após o encerramento da janela matinal `05:00–11:00 UTC`).
 */
export const CRON_VIGIA_WORKFLOWS_RECORRENTES = "0 13 * * *";

/**
 * Expressão cron UTC determinística (`:07` e `:37`) para acionar via `workflow_dispatch`
 * os coletores contínuos de alta cadência que sofrem atraso/descarte no `on.schedule` do GitHub.
 */
export const CRON_DISPARO_DATALAKE_30M = "7,37 * * * *";

/**
 * Definição de um workflow disparado deterministicamente via `workflow_dispatch` a cada 30 min.
 */
export interface DefinicaoDisparoWorkflow {
  repositorio: string;
  arquivoWorkflow: string;
  ref: string;
}

/**
 * Catálogo de workflows disparados a cada 30 minutos pelo cron determinístico do Worker.
 */
export const CATALOGO_DISPAROS_WORKFLOWS_30M: readonly DefinicaoDisparoWorkflow[] = [
  {
    repositorio: "aresta-climb/aresta_pipelines",
    arquivoWorkflow: "coletar-datalake-estendido.yml",
    ref: "main",
  },
];

/**
 * Mínimo de falhas/cancelamentos consecutivos exigidos em execuções `schedule` para que uma
 * conclusão `cancelled` dispare abertura de Issue e notificação operacional.
 */
export const MINIMO_FALHAS_CONSECUTIVAS_CANCELAMENTO_SCHEDULE = 2;

/**
 * Definição canônica de um workflow recorrente monitorado pelo vigia *dead-man's switch*.
 */
export interface DefinicaoWorkflowRecorrente {
  repositorio: string;
  arquivoWorkflow: string;
  nomeWorkflow: string;
  janelaMaximaSemExecucaoHoras: number;
}

/**
 * Motivos determinísticos de falha detectados pelo vigia *dead-man's switch*.
 */
export type MotivoAnomaliaWorkflowRecorrente =
  | "workflow_desativado"
  | "sem_execucao_recente"
  | "execucao_atrasada";

/**
 * Resultado da avaliação de saúde de um workflow recorrente.
 */
export interface AvaliacaoSaudeWorkflowRecorrente {
  saudavel: boolean;
  motivo?: MotivoAnomaliaWorkflowRecorrente;
  estadoWorkflow?: string;
  horasSemExecucao?: number;
  ultimaExecucaoIso?: string;
  urlUltimaExecucao?: string;
}

/**
 * Catálogo canônico dos 16 workflows recorrentes ativos nos 6 repositórios do ecossistema Aresta.
 */
export const CATALOGO_WORKFLOWS_RECORRENTES: readonly DefinicaoWorkflowRecorrente[] = [
  // aresta_backend (3)
  {
    repositorio: "aresta-climb/aresta_backend",
    arquivoWorkflow: "smoke-pos-deploy-borda.yml",
    nomeWorkflow: "Smoke Sintético Pós-Deploy na Borda (Read-Only)",
    janelaMaximaSemExecucaoHoras: 36,
  },
  {
    repositorio: "aresta-climb/aresta_backend",
    arquivoWorkflow: "smoke-docker-gcp-recorrente.yml",
    nomeWorkflow: "Smoke Docker GCP Recorrente",
    janelaMaximaSemExecucaoHoras: 36,
  },
  {
    repositorio: "aresta-climb/aresta_backend",
    arquivoWorkflow: "auditoria-mutacao-semanal.yml",
    nomeWorkflow: "Auditoria de Mutation Testing (Backend)",
    janelaMaximaSemExecucaoHoras: 36,
  },
  // arestaclimb.com (2)
  {
    repositorio: "aresta-climb/arestaclimb.com",
    arquivoWorkflow: "smoke-e2e-recorrente.yml",
    nomeWorkflow: "Smoke E2E Recorrente (Playwright + CSP)",
    janelaMaximaSemExecucaoHoras: 36,
  },
  {
    repositorio: "aresta-climb/arestaclimb.com",
    arquivoWorkflow: "auditoria-mutacao-semanal.yml",
    nomeWorkflow: "Auditoria de Mutation Testing (Stryker)",
    janelaMaximaSemExecucaoHoras: 36,
  },
  // aresta_app (3)
  {
    repositorio: "aresta-climb/aresta_app",
    arquivoWorkflow: "robo-caotico-diario.yml",
    nomeWorkflow: "Robô Caótico Diário (15 min)",
    janelaMaximaSemExecucaoHoras: 36,
  },
  {
    repositorio: "aresta-climb/aresta_app",
    arquivoWorkflow: "smoke-pos-build-recorrente.yml",
    nomeWorkflow: "Smoke Pós-Build Recorrente (Android + iOS)",
    janelaMaximaSemExecucaoHoras: 36,
  },
  {
    repositorio: "aresta-climb/aresta_app",
    arquivoWorkflow: "auditoria-mutacao-recorrente.yml",
    nomeWorkflow: "Auditoria de Mutation Testing (App)",
    janelaMaximaSemExecucaoHoras: 36,
  },
  // fixalog (3)
  {
    repositorio: "aresta-climb/fixalog",
    arquivoWorkflow: "robo-caotico-diario.yml",
    nomeWorkflow: "Robô Caótico Diário (15 min)",
    janelaMaximaSemExecucaoHoras: 36,
  },
  {
    repositorio: "aresta-climb/fixalog",
    arquivoWorkflow: "smoke-pos-build-recorrente.yml",
    nomeWorkflow: "Smoke Pós-Build Recorrente (Android + iOS)",
    janelaMaximaSemExecucaoHoras: 36,
  },
  {
    repositorio: "aresta-climb/fixalog",
    arquivoWorkflow: "auditoria-mutacao-recorrente.yml",
    nomeWorkflow: "Auditoria de Mutation Testing (Fixalog)",
    janelaMaximaSemExecucaoHoras: 36,
  },
  // aresta_db (3)
  {
    repositorio: "aresta-climb/aresta_db",
    arquivoWorkflow: "robo-caotico-diario.yml",
    nomeWorkflow: "Robô Caótico Diário do Editor (15 min)",
    janelaMaximaSemExecucaoHoras: 36,
  },
  {
    repositorio: "aresta-climb/aresta_db",
    arquivoWorkflow: "smoke-pos-build-recorrente.yml",
    nomeWorkflow: "Smoke Pós-Build Recorrente do Editor (Linux + Windows + macOS)",
    janelaMaximaSemExecucaoHoras: 36,
  },
  {
    repositorio: "aresta-climb/aresta_db",
    arquivoWorkflow: "auditoria-mutacao-recorrente.yml",
    nomeWorkflow: "Auditoria de Mutation Testing (Aresta DB)",
    janelaMaximaSemExecucaoHoras: 36,
  },
  // aresta_pipelines (2)
  {
    repositorio: "aresta-climb/aresta_pipelines",
    arquivoWorkflow: "coletar-datalake-estendido.yml",
    nomeWorkflow: "Coletar Data Lake Estendido para R2 v2 (30 min)",
    janelaMaximaSemExecucaoHoras: 6,
  },
  {
    repositorio: "aresta-climb/aresta_pipelines",
    arquivoWorkflow: "sincronizar-chirps-datalake.yml",
    nomeWorkflow: "Sincronizar CHIRPS Preliminary (Append TAR Google Drive 24h)",
    janelaMaximaSemExecucaoHoras: 36,
  },
];

const CONCLUSOES_FALHA_OU_CANCELAMENTO = new Set<string>([
  "cancelled",
  "failure",
  "timed_out",
  "startup_failure",
]);

/**
 * Extrai o nome-base do arquivo YAML a partir de um caminho como `.github/workflows/foo.yml`.
 */
export function extrairNomeArquivoWorkflow(caminhoWorkflow: string): string {
  const normalizado = caminhoWorkflow.trim().replaceAll("\\", "/");
  if (!normalizado) {
    return "";
  }
  const partes = normalizado.split("/");
  return partes[partes.length - 1] || "";
}

/**
 * Verifica se uma execução `schedule` concluída como `cancelled` atingiu o mínimo de
 * falhas/cancelamentos consecutivos (`minimoConsecutivas = 2`), evitando ruído em
 * cancelamentos isolados transitórios de runner.
 */
export function atingiuMinimoFalhasConsecutivasCancelamento(
  execucoesRecentes: readonly ResumoExecucaoWorkflowGithub[],
  runIdAtual: number | string,
  minimoConsecutivas: number = MINIMO_FALHAS_CONSECUTIVAS_CANCELAMENTO_SCHEDULE,
): boolean {
  const idAtualTexto = String(runIdAtual);
  const anterioresSemAtual = execucoesRecentes.filter(
    (execucao) => String(execucao.id) !== idAtualTexto,
  );

  // A execução atual já é conhecida como `cancelled` (conta como 1)
  let consecutivas = 1;
  for (const execucao of anterioresSemAtual) {
    if (CONCLUSOES_FALHA_OU_CANCELAMENTO.has(execucao.conclusao)) {
      consecutivas += 1;
      if (consecutivas >= minimoConsecutivas) {
        return true;
      }
    } else {
      break;
    }
  }
  return consecutivas >= minimoConsecutivas;
}

/**
 * Avalia se um workflow recorrente está ativo e executou dentro da sua janela máxima esperada.
 */
export function avaliarSaudeWorkflowRecorrente(
  definicao: DefinicaoWorkflowRecorrente,
  status: ResultadoObterStatusWorkflowGithub,
  agoraMs: number,
): AvaliacaoSaudeWorkflowRecorrente {
  const estadoWorkflow = status.estadoWorkflow || "desconhecido";
  if (estadoWorkflow !== "active") {
    const ultima = status.execucoesRecentes[0];
    return {
      saudavel: false,
      motivo: "workflow_desativado",
      estadoWorkflow,
      ultimaExecucaoIso: ultima?.criadoEmIso,
      urlUltimaExecucao: ultima?.htmlUrl,
    };
  }

  const ultima = status.execucoesRecentes[0];
  if (!ultima) {
    return {
      saudavel: false,
      motivo: "sem_execucao_recente",
      estadoWorkflow,
    };
  }

  const ultimaMs = Date.parse(ultima.criadoEmIso);
  const horasSemExecucao = Math.round(((agoraMs - ultimaMs) / 3_600_000) * 10) / 10;
  if (horasSemExecucao > definicao.janelaMaximaSemExecucaoHoras) {
    return {
      saudavel: false,
      motivo: "execucao_atrasada",
      estadoWorkflow,
      horasSemExecucao,
      ultimaExecucaoIso: ultima.criadoEmIso,
      urlUltimaExecucao: ultima.htmlUrl,
    };
  }

  return {
    saudavel: true,
    estadoWorkflow,
    horasSemExecucao,
    ultimaExecucaoIso: ultima.criadoEmIso,
    urlUltimaExecucao: ultima.htmlUrl,
  };
}
