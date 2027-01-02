// SPDX-License-Identifier: MPL-2.0
// Copyright (C) 2026 Aresta Contributors

import {
  ROTA_OBTER_ESTADO_CONSENSO_META,
} from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import {
  decodificarEstadoConsensoClima,
} from "../../../aresta_api/proto/generated/ts/dinamico.ts";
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
 * Chave R2 canônica do manifesto de estado do consenso climático (`v2/meta/estado_consenso.binarypb`),
 * derivada diretamente de `aresta_api` (sem duplicação manual de rota).
 */
export const CHAVE_ESTADO_CONSENSO_R2 = ROTA_OBTER_ESTADO_CONSENSO_META.replace(
  /^\/+/,
  "",
);

/**
 * Idade máxima tolerada (`45 min`) para `v2/meta/estado_consenso.binarypb` antes de pular o
 * GitHub Actions e acionar failover direto para o GCP Cloud Run Job.
 */
export const LIMITE_IDADE_CONSENSO_FAILOVER_MIN = 45;

/**
 * Tolerância máxima de adiantamento de relógio (*clock skew* futuro) aceita em `gerado_em`.
 */
export const TOLERANCIA_CLOCK_SKEW_FUTURO_MS = 5 * 60_000;

/**
 * Quórum mínimo de pilares NWP ativos exigido pela PMA-0068 no manifesto `EstadoConsensoClima`.
 */
export const QUORUM_MINIMO_PILARES_CONSENSO = 4;

/**
 * Expressão cron e slug Sentry Crons dedicados ao smoke semanal do Cloud Run Job (terça `09:07 UTC`).
 */
export const CRON_SMOKE_SEMANAL_CLOUD_RUN = "7 9 * * 2";
export const SLUG_MONITOR_SMOKE_SEMANAL_CLOUD_RUN = "smoke-semanal-cloud-run";

const REGEX_DATA_LOCAL_ISO = /^\d{4}-\d{2}-\d{2}$/;

function ehDataLocalIsoValida(dataIso: string): boolean {
  if (!REGEX_DATA_LOCAL_ISO.test(dataIso)) {
    return false;
  }
  const ts = Date.parse(`${dataIso}T00:00:00Z`);
  return Number.isFinite(ts) && new Date(ts).toISOString().slice(0, 10) === dataIso;
}
const REGEX_SHARD_COM_WN3 =
  /^v2\/consenso\/shards\/s([0-9]{2,})\.binarypb\?v=[0-9a-f]{64}$/;

/**
 * Motivo determinístico da avaliação de frescor e integridade de `v2/meta/estado_consenso.binarypb`.
 */
export type MotivoAvaliacaoFrescorConsenso =
  | "ok"
  | "atrasado"
  | "ausente"
  | "corrompido";

/**
 * Resultado da avaliação de frescor e integridade estrutural de `EstadoConsensoClima`.
 */
export interface AvaliacaoFrescorEstadoConsenso {
  fresco: boolean;
  motivo: MotivoAvaliacaoFrescorConsenso;
  idadeMinutos: number | null;
  geradoEmIso: string | null;
  detalheErro?: string;
}

/**
 * Identifica a janela semanal de smoke do GCP Cloud Run Job (terça-feira `09:00..09:29 UTC`),
 * cobrindo o disparo `:07` mesmo sob jitter do agendador sem jamais colidir com `:37`.
 */
export function ehJanelaSmokeSemanalCloudRun(instanteAgendadoMs: number): boolean {
  const data = new Date(instanteAgendadoMs);
  return data.getUTCDay() === 2 && data.getUTCHours() === 9 && data.getUTCMinutes() < 30;
}

/**
 * Decodifica e valida estruturalmente `v2/meta/estado_consenso.binarypb` contra truncamento,
 * variante trocada (`sem_wn3`), quórum insuficiente, `gerado_em` futuro excessivo e atraso `> 45 min`.
 */
export function avaliarFrescorEstadoConsenso(
  bytes: Uint8Array | null,
  agoraMs: number,
  limiteMinutos: number = LIMITE_IDADE_CONSENSO_FAILOVER_MIN,
): AvaliacaoFrescorEstadoConsenso {
  if (!bytes || bytes.byteLength === 0) {
    return {
      fresco: false,
      motivo: "ausente",
      idadeMinutos: null,
      geradoEmIso: null,
      detalheErro: "Objeto v2/meta/estado_consenso.binarypb ausente ou vazio no R2.",
    };
  }

  let estado: ReturnType<typeof decodificarEstadoConsensoClima>;
  try {
    estado = decodificarEstadoConsensoClima(bytes);
  } catch (erro: unknown) {
    const detalhe = erro instanceof Error ? erro.message : String(erro);
    return {
      fresco: false,
      motivo: "corrompido",
      idadeMinutos: null,
      geradoEmIso: null,
      detalheErro: `Falha ao decodificar EstadoConsensoClima: ${detalhe}`,
    };
  }

  const geradoEmIso = (estado.gerado_em || "").trim();
  const geradoMs = Date.parse(geradoEmIso);
  if (!geradoEmIso || !Number.isFinite(geradoMs)) {
    return {
      fresco: false,
      motivo: "corrompido",
      idadeMinutos: null,
      geradoEmIso: null,
      detalheErro: "Campo gerado_em ausente ou ISO-8601 inválido em EstadoConsensoClima.",
    };
  }

  if (geradoMs - agoraMs > TOLERANCIA_CLOCK_SKEW_FUTURO_MS) {
    return {
      fresco: false,
      motivo: "corrompido",
      idadeMinutos: null,
      geradoEmIso,
      detalheErro: `gerado_em no futuro acima da tolerância (${geradoEmIso}).`,
    };
  }

  if (estado.inclui_weathernext_3 !== true) {
    return {
      fresco: false,
      motivo: "corrompido",
      idadeMinutos: null,
      geradoEmIso,
      detalheErro: "EstadoConsensoClima inválido: inclui_weathernext_3 deve ser true.",
    };
  }

  if (!ehDataLocalIsoValida((estado.data_inicial_local || "").trim())) {
    return {
      fresco: false,
      motivo: "corrompido",
      idadeMinutos: null,
      geradoEmIso,
      detalheErro: "Campo data_inicial_local ausente ou inválido em EstadoConsensoClima.",
    };
  }

  if (estado.total_pilares_ativos < QUORUM_MINIMO_PILARES_CONSENSO) {
    return {
      fresco: false,
      motivo: "corrompido",
      idadeMinutos: null,
      geradoEmIso,
      detalheErro: `Quórum insuficiente em EstadoConsensoClima (${estado.total_pilares_ativos} < ${QUORUM_MINIMO_PILARES_CONSENSO}).`,
    };
  }

  if (estado.shards.length === 0) {
    return {
      fresco: false,
      motivo: "corrompido",
      idadeMinutos: null,
      geradoEmIso,
      detalheErro: "Lista shards vazia em EstadoConsensoClima (possível truncamento).",
    };
  }

  const idsShards = new Set<number>();
  for (const shard of estado.shards) {
    if (idsShards.has(shard.shard_id)) {
      return {
        fresco: false,
        motivo: "corrompido",
        idadeMinutos: null,
        geradoEmIso,
        detalheErro: `shard_id duplicado (${shard.shard_id}) em EstadoConsensoClima.`,
      };
    }
    idsShards.add(shard.shard_id);

    const match = REGEX_SHARD_COM_WN3.exec(shard.caminho_relativo_versionado);
    if (!match || Number(match[1]) !== shard.shard_id) {
      return {
        fresco: false,
        motivo: "corrompido",
        idadeMinutos: null,
        geradoEmIso,
        detalheErro:
          `caminho_relativo_versionado inválido para shard ${shard.shard_id}: ${shard.caminho_relativo_versionado}`,
      };
    }
  }

  const idadeMinutos = Math.max(
    0,
    Math.round(((agoraMs - geradoMs) / 60_000) * 10) / 10,
  );
  const fresco = idadeMinutos <= limiteMinutos;
  return {
    fresco,
    motivo: fresco ? "ok" : "atrasado",
    idadeMinutos,
    geradoEmIso,
  };
}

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
