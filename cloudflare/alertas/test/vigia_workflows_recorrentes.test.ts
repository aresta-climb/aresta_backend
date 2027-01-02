// SPDX-License-Identifier: MPL-2.0
// Copyright (C) 2026 Aresta Contributors

import { assertEquals } from "@std/assert";
import {
  codificarEstadoConsensoClima,
  type EstadoConsensoClima,
} from "../../../aresta_api/proto/generated/ts/dinamico.ts";
import {
  ROTA_OBTER_ESTADO_CONSENSO_META,
} from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import {
  atingiuMinimoFalhasConsecutivasCancelamento,
  avaliarFrescorEstadoConsenso,
  avaliarSaudeWorkflowRecorrente,
  CATALOGO_DISPAROS_WORKFLOWS_30M,
  CATALOGO_WORKFLOWS_RECORRENTES,
  CHAVE_ESTADO_CONSENSO_R2,
  CRON_DISPARO_DATALAKE_30M,
  CRON_SMOKE_SEMANAL_CLOUD_RUN,
  CRON_VIGIA_WORKFLOWS_RECORRENTES,
  ehJanelaSmokeSemanalCloudRun,
  extrairNomeArquivoWorkflow,
  LIMITE_IDADE_CONSENSO_FAILOVER_MIN,
  SLUG_MONITOR_SMOKE_SEMANAL_CLOUD_RUN,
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

Deno.test("ehJanelaSmokeSemanalCloudRun: ativa exclusivamente terça-feira 09:00..09:29 UTC (resistente a jitter sem colidir com 09:37)", () => {
  assertEquals(CRON_SMOKE_SEMANAL_CLOUD_RUN, "7 9 * * 2");
  assertEquals(SLUG_MONITOR_SMOKE_SEMANAL_CLOUD_RUN, "smoke-semanal-cloud-run");
  assertEquals(LIMITE_IDADE_CONSENSO_FAILOVER_MIN, 45);
  assertEquals(
    CHAVE_ESTADO_CONSENSO_R2,
    ROTA_OBTER_ESTADO_CONSENSO_META.replace(/^\/+/, ""),
  );

  // Terça-feira 2026-12-29 09:07:00Z -> dentro da janela
  assertEquals(ehJanelaSmokeSemanalCloudRun(Date.parse("2026-12-29T09:07:00Z")), true);
  // Terça-feira 09:12:45Z (jitter de cron) -> dentro da janela
  assertEquals(ehJanelaSmokeSemanalCloudRun(Date.parse("2026-12-29T09:12:45Z")), true);
  // Terça-feira 09:37:00Z (ciclo seguinte) -> fora da janela
  assertEquals(ehJanelaSmokeSemanalCloudRun(Date.parse("2026-12-29T09:37:00Z")), false);
  // Terça-feira 08:37:00Z -> fora da janela
  assertEquals(ehJanelaSmokeSemanalCloudRun(Date.parse("2026-12-29T08:37:00Z")), false);
  // Quarta-feira 2026-12-30 09:07:00Z -> fora da janela
  assertEquals(ehJanelaSmokeSemanalCloudRun(Date.parse("2026-12-30T09:07:00Z")), false);
});

Deno.test("avaliarFrescorEstadoConsenso: valida idade <= 45 min, integridade estrutural anti-truncamento e skew futuro <= 5 min", () => {
  const agoraMs = Date.parse("2026-12-31T14:37:00Z");
  const hashValido = "a".repeat(64);
  const criarEstadoBase = (
    overrides: Partial<EstadoConsensoClima> = {},
  ): EstadoConsensoClima => ({
    gerado_em: "2026-12-31T14:07:00Z",
    data_inicial_local: "2026-12-31",
    inclui_weathernext_3: true,
    degradado: false,
    total_pilares_ativos: 12,
    fontes_ausentes: [],
    saude_fontes: [],
    shards: [
      {
        shard_id: 0,
        caminho_relativo_versionado: `v2/consenso/shards/s00.binarypb?v=${hashValido}`,
      },
    ],
    resumos_picos: [],
    ...overrides,
  });

  // 1. Fresco (30 min <= 45 min) -> ok
  const resOk = avaliarFrescorEstadoConsenso(
    codificarEstadoConsensoClima(criarEstadoBase()),
    agoraMs,
  );
  assertEquals(resOk.fresco, true);
  assertEquals(resOk.motivo, "ok");
  assertEquals(resOk.idadeMinutos, 30);
  assertEquals(resOk.geradoEmIso, "2026-12-31T14:07:00Z");

  // 2. Exatamente no limite (45 min) -> ok
  const resLimite = avaliarFrescorEstadoConsenso(
    codificarEstadoConsensoClima(
      criarEstadoBase({ gerado_em: "2026-12-31T13:52:00Z" }),
    ),
    agoraMs,
  );
  assertEquals(resLimite.fresco, true);
  assertEquals(resLimite.idadeMinutos, 45);

  // 3. Atrasado (46 min > 45 min) -> atrasado
  const resAtrasado = avaliarFrescorEstadoConsenso(
    codificarEstadoConsensoClima(
      criarEstadoBase({ gerado_em: "2026-12-31T13:51:00Z" }),
    ),
    agoraMs,
  );
  assertEquals(resAtrasado.fresco, false);
  assertEquals(resAtrasado.motivo, "atrasado");
  assertEquals(resAtrasado.idadeMinutos, 46);

  // 4. Ausente (null) -> ausente
  const resAusente = avaliarFrescorEstadoConsenso(null, agoraMs);
  assertEquals(resAusente.fresco, false);
  assertEquals(resAusente.motivo, "ausente");
  assertEquals(resAusente.idadeMinutos, null);

  // 5. Payload truncado logo após o campo 1 (gerado_em) -> rejeitado como corrompido!
  const bytesValidos = codificarEstadoConsensoClima(criarEstadoBase());
  const bytesTruncadosPosCampo1 = bytesValidos.slice(0, 24);
  const resTruncado = avaliarFrescorEstadoConsenso(bytesTruncadosPosCampo1, agoraMs);
  assertEquals(resTruncado.fresco, false);
  assertEquals(resTruncado.motivo, "corrompido");

  // 6. gerado_em no futuro > 5 min (clock skew corrompido) -> corrompido
  const resFuturo = avaliarFrescorEstadoConsenso(
    codificarEstadoConsensoClima(
      criarEstadoBase({ gerado_em: "2026-12-31T14:43:00Z" }),
    ),
    agoraMs,
  );
  assertEquals(resFuturo.fresco, false);
  assertEquals(resFuturo.motivo, "corrompido");

  // 7. Pequeno clock skew futuro (<= 5 min) -> aceito com idade 0
  const resSkewPequeno = avaliarFrescorEstadoConsenso(
    codificarEstadoConsensoClima(
      criarEstadoBase({ gerado_em: "2026-12-31T14:39:00Z" }),
    ),
    agoraMs,
  );
  assertEquals(resSkewPequeno.fresco, true);
  assertEquals(resSkewPequeno.idadeMinutos, 0);

  // 8. Variante errada (inclui_weathernext_3 === false), quórum < 4, data inválida, shard vazio/duplicado/caminho inválido -> corrompido
  const casosCorrompidos: EstadoConsensoClima[] = [
    criarEstadoBase({ gerado_em: "data-invalida" }),
    criarEstadoBase({ inclui_weathernext_3: false }),
    criarEstadoBase({ data_inicial_local: "31-12-2026" }),
    criarEstadoBase({ data_inicial_local: "2026-02-30" }),
    criarEstadoBase({ total_pilares_ativos: 3 }),
    criarEstadoBase({ shards: [] }),
    criarEstadoBase({
      shards: [
        { shard_id: 0, caminho_relativo_versionado: `v2/consenso/shards/s01.binarypb?v=${hashValido}` },
      ],
    }),
    criarEstadoBase({
      shards: [
        { shard_id: 0, caminho_relativo_versionado: `v2/consenso/shards/s00.binarypb?v=${hashValido}` },
        { shard_id: 0, caminho_relativo_versionado: `v2/consenso/shards/s00.binarypb?v=${hashValido}` },
      ],
    }),
    criarEstadoBase({
      shards: [
        { shard_id: 0, caminho_relativo_versionado: `v2/consenso/sem_wn3/shards/s00.binarypb?v=${hashValido}` },
      ],
    }),
  ];
  for (const caso of casosCorrompidos) {
    const res = avaliarFrescorEstadoConsenso(codificarEstadoConsensoClima(caso), agoraMs);
    assertEquals(res.fresco, false);
    assertEquals(res.motivo, "corrompido");
  }

  // 9. Bytes lixo com campo desconhecido e wireType 7 (inválido) disparam catch de decodificação Protobuf -> corrompido
  const resLixo = avaliarFrescorEstadoConsenso(new Uint8Array([0x57]), agoraMs);
  assertEquals(resLixo.fresco, false);
  assertEquals(resLixo.motivo, "corrompido");
  assertEquals(resLixo.detalheErro?.startsWith("Falha ao decodificar EstadoConsensoClima:"), true);
});
