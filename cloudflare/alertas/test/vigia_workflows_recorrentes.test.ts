// SPDX-License-Identifier: MPL-2.0
// Copyright (C) 2026 Aresta Contributors

import { assertEquals } from "@std/assert";
import {
  atingiuMinimoFalhasConsecutivasCancelamento,
  avaliarSaudeWorkflowRecorrente,
  CATALOGO_DISPAROS_WORKFLOWS_30M,
  CATALOGO_WORKFLOWS_RECORRENTES,
  CRON_DISPARO_DATALAKE_30M,
  CRON_VIGIA_WORKFLOWS_RECORRENTES,
  extrairNomeArquivoWorkflow,
} from "../src/vigia_workflows_recorrentes.ts";

Deno.test("CATALOGO_WORKFLOWS_RECORRENTES: cobre integralmente os 16 workflows recorrentes dos 6 repositórios", () => {
  assertEquals(CATALOGO_WORKFLOWS_RECORRENTES.length, 16);
  assertEquals(CRON_VIGIA_WORKFLOWS_RECORRENTES, "0 13 * * *");
  assertEquals(CRON_DISPARO_DATALAKE_30M, "7,37 * * * *");
  assertEquals(CATALOGO_DISPAROS_WORKFLOWS_30M, [
    {
      repositorio: "aresta-climb/aresta_pipelines",
      arquivoWorkflow: "coletar-datalake-estendido.yml",
      ref: "main",
    },
  ]);

  const repositorios = new Set(CATALOGO_WORKFLOWS_RECORRENTES.map((w) => w.repositorio));
  assertEquals(repositorios.size, 6);
  assertEquals(repositorios.has("aresta-climb/aresta_backend"), true);
  assertEquals(repositorios.has("aresta-climb/arestaclimb.com"), true);
  assertEquals(repositorios.has("aresta-climb/aresta_app"), true);
  assertEquals(repositorios.has("aresta-climb/fixalog"), true);
  assertEquals(repositorios.has("aresta-climb/aresta_db"), true);
  assertEquals(repositorios.has("aresta-climb/aresta_pipelines"), true);

  for (const wf of CATALOGO_WORKFLOWS_RECORRENTES) {
    assertEquals(wf.arquivoWorkflow.endsWith(".yml"), true);
    assertEquals(wf.janelaMaximaSemExecucaoHoras > 0 && wf.janelaMaximaSemExecucaoHoras <= 36, true);
  }
});

Deno.test("extrairNomeArquivoWorkflow: normaliza caminhos completos .github/workflows/<arquivo>.yml", () => {
  assertEquals(
    extrairNomeArquivoWorkflow(".github/workflows/robo-caotico-diario.yml"),
    "robo-caotico-diario.yml",
  );
  assertEquals(
    extrairNomeArquivoWorkflow("auditoria-mutacao-semanal.yml"),
    "auditoria-mutacao-semanal.yml",
  );
  assertEquals(extrairNomeArquivoWorkflow(""), "");
});

Deno.test("atingiuMinimoFalhasConsecutivasCancelamento: exige ao menos 2 falhas/cancelamentos seguidos sem duplicar runIdAtual", () => {
  // 1a ocorrência após sucesso -> NÃO alerta
  assertEquals(
    atingiuMinimoFalhasConsecutivasCancelamento(
      [
        { id: 100, conclusao: "success", evento: "schedule", criadoEmIso: "2026-12-27T05:00:00Z" },
      ],
      101,
    ),
    false,
  );

  // Histórico vazio -> apenas 1 ocorrência -> NÃO alerta
  assertEquals(
    atingiuMinimoFalhasConsecutivasCancelamento([], 101),
    false,
  );

  // runIdAtual já indexado + anterior sucesso -> apenas 1 ocorrência -> NÃO alerta
  assertEquals(
    atingiuMinimoFalhasConsecutivasCancelamento(
      [
        { id: 101, conclusao: "cancelled", evento: "schedule", criadoEmIso: "2026-12-28T05:00:00Z" },
        { id: 100, conclusao: "success", evento: "schedule", criadoEmIso: "2026-12-27T05:00:00Z" },
      ],
      101,
    ),
    false,
  );

  // 2 cancelamentos seguidos (runIdAtual ainda fora da lista) -> ALERTA
  assertEquals(
    atingiuMinimoFalhasConsecutivasCancelamento(
      [
        { id: 100, conclusao: "cancelled", evento: "schedule", criadoEmIso: "2026-12-27T05:00:00Z" },
      ],
      101,
    ),
    true,
  );

  // 2 cancelamentos seguidos (runIdAtual já indexado) -> ALERTA
  assertEquals(
    atingiuMinimoFalhasConsecutivasCancelamento(
      [
        { id: 101, conclusao: "cancelled", evento: "schedule", criadoEmIso: "2026-12-28T05:00:00Z" },
        { id: 100, conclusao: "cancelled", evento: "schedule", criadoEmIso: "2026-12-27T05:00:00Z" },
      ],
      101,
    ),
    true,
  );

  // Cancelamento imediatamente após failure ou timed_out -> 2 falhas seguidas -> ALERTA
  assertEquals(
    atingiuMinimoFalhasConsecutivasCancelamento(
      [
        { id: 100, conclusao: "failure", evento: "schedule", criadoEmIso: "2026-12-27T05:00:00Z" },
      ],
      101,
    ),
    true,
  );
  assertEquals(
    atingiuMinimoFalhasConsecutivasCancelamento(
      [
        { id: 100, conclusao: "timed_out", evento: "schedule", criadoEmIso: "2026-12-27T05:00:00Z" },
      ],
      101,
    ),
    true,
  );
});

Deno.test("avaliarSaudeWorkflowRecorrente: detecta workflow desativado, sem execução ou atrasado acima da janela máxima", () => {
  const agoraMs = Date.parse("2026-12-28T13:00:00Z");
  const wf = CATALOGO_WORKFLOWS_RECORRENTES[0];

  // Saudável: ativo e executou há 6h
  const saudavel = avaliarSaudeWorkflowRecorrente(
    wf,
    {
      sucesso: true,
      statusHttp: 200,
      estadoWorkflow: "active",
      execucoesRecentes: [
        { id: 1, conclusao: "success", evento: "schedule", criadoEmIso: "2026-12-28T07:00:00Z" },
      ],
    },
    agoraMs,
  );
  assertEquals(saudavel.saudavel, true);

  // Desativado por inatividade (60 dias) -> falha imediata mesmo com execução recente
  const desativado = avaliarSaudeWorkflowRecorrente(
    wf,
    {
      sucesso: true,
      statusHttp: 200,
      estadoWorkflow: "disabled_inactivity",
      execucoesRecentes: [
        { id: 1, conclusao: "success", evento: "schedule", criadoEmIso: "2026-12-28T07:00:00Z" },
      ],
    },
    agoraMs,
  );
  assertEquals(desativado.saudavel, false);
  assertEquals(desativado.motivo, "workflow_desativado");

  // Sem nenhuma execução concluída
  const semExecucao = avaliarSaudeWorkflowRecorrente(
    wf,
    {
      sucesso: true,
      statusHttp: 200,
      estadoWorkflow: "active",
      execucoesRecentes: [],
    },
    agoraMs,
  );
  assertEquals(semExecucao.saudavel, false);
  assertEquals(semExecucao.motivo, "sem_execucao_recente");

  // Última execução há 40h (> 36h)
  const atrasado = avaliarSaudeWorkflowRecorrente(
    wf,
    {
      sucesso: true,
      statusHttp: 200,
      estadoWorkflow: "active",
      execucoesRecentes: [
        { id: 1, conclusao: "success", evento: "schedule", criadoEmIso: "2026-12-26T21:00:00Z" },
      ],
    },
    agoraMs,
  );
  assertEquals(atrasado.saudavel, false);
  assertEquals(atrasado.motivo, "execucao_atrasada");
  assertEquals(atrasado.horasSemExecucao, 40);
});
