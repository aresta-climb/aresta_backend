// SPDX-License-Identifier: MPL-2.0
// Copyright (C) 2026 Aresta Contributors

import {
  assertEquals,
  assertStringIncludes,
} from "@std/assert";
import { VerificadorLojasPublicacaoFake } from "./verificador_lojas_publicacao_fake.ts";
import {
  avaliarPromocaoMonotonicaIssue,
  classificarOcorrenciaSentry,
  PALETA_LABELS_GITHUB,
  resolverRepositorioPorServicoSentry,
} from "../src/classificador_ambiente_sentry.ts";

Deno.test("classificador_ambiente_sentry: classifica builds -dev, debug, smoke_ci e Robo Caotico como DEV sem consultar lojas", async () => {
  const lojasFake = new VerificadorLojasPublicacaoFake();

  // 1. Build com sufixo -dev em aresta-app (erro nao-fatal)
  const devErro = await classificarOcorrenciaSentry(
    {
      issue: {
        id: "9001",
        title: "FormatException: JSON inesperado",
        level: "error",
        project: { slug: "aresta-app" },
      },
      evento: {
        release: "app.escalada.croquis@0.7.1-dev+109",
        dist: "109",
        environment: "production",
        tags: [["os.name", "Android"]],
      },
    },
    lojasFake,
  );

  assertEquals(devErro.origem, "dev");
  assertEquals(devErro.severidade, "erro");
  assertEquals(devErro.ehRoboCaotico, false);
  assertEquals(devErro.tituloIssue, "⚪ [DEV • ERRO] FormatException: JSON inesperado");
  assertEquals(devErro.labels, ["origem:dev", "bug", "prioridade:p3-baixa"]);
  assertEquals(devErro.canalDestino, "bugs_pre_prod");
  assertEquals(devErro.prioridadeNtfy, 2);
  assertEquals(lojasFake.consultasRealizadas.length, 0);

  // 2. Crash Fatal do Robo Caotico
  const caosFatal = await classificarOcorrenciaSentry(
    {
      issue: {
        id: "9002",
        title: "IndexError: list index out of range",
        level: "fatal",
        project: { slug: "aresta-editor" },
      },
      evento: {
        release: "aresta-editor@0.6.10",
        environment: "robo_caotico",
        tags: [{ key: "origem_crash", value: "robo_caotico" }],
      },
    },
    lojasFake,
  );

  assertEquals(caosFatal.origem, "dev");
  assertEquals(caosFatal.severidade, "fatal");
  assertEquals(caosFatal.ehRoboCaotico, true);
  assertEquals(caosFatal.tituloIssue, "🤖 [CAOS • FATAL] IndexError: list index out of range");
  assertEquals(caosFatal.labels, ["origem:dev", "severidade:fatal", "prioridade:p2-media"]);
  assertEquals(caosFatal.canalDestino, "bugs_pre_prod");
  assertEquals(caosFatal.prioridadeNtfy, 2);

  // 3. compile_mode debug e smoke_ci
  const debugFatal = await classificarOcorrenciaSentry({
    evento: {
      project: 4512313345966080,
      title: "FlutterError: setState during build",
      level: "error",
      web_url: "https://aresta-climb.sentry.io/issues/9003/",
      contexts: {
        dart_context: { compile_mode: "debug" },
        contexto_erro: { fatal: true },
      },
    },
  });
  assertEquals(debugFatal.origem, "dev");
  assertEquals(debugFatal.severidade, "fatal");
  assertEquals(debugFatal.idIssueSentry, "9003");
  assertEquals(debugFatal.tituloIssue, "⚪ [DEV • FATAL] FlutterError: setState during build");

  const smokeErro = await classificarOcorrenciaSentry({
    issue: { id: "9004", title: "Falha smoke", project: { slug: "aresta-editor" } },
    evento: { environment: "smoke_ci", release: "aresta-editor@0.7.0" },
  });
  assertEquals(smokeErro.origem, "dev");
  assertEquals(smokeErro.repositorio, "aresta-climb/aresta_db");
});

Deno.test("classificador_ambiente_sentry: limita simuladores, emuladores AOSP e Firebase Test Lab (robo_loja) a TESTE", async () => {
  const lojasFake = new VerificadorLojasPublicacaoFake();
  lojasFake.registrarBuildsProducao("android", "com.arestaclimb.fixalog", {
    builds: ["28"],
  });

  // Mesmo que o build 28 esteja em producao na loja, simulador limita a TESTE
  const preLaunchSimulador = await classificarOcorrenciaSentry(
    {
      issue: {
        id: "777",
        title: "HttpException: Invalid Compact JWS",
        level: "fatal",
        project: { slug: "fixalog" },
      },
      evento: {
        release: "com.arestaclimb.fixalog@0.2.9+28",
        dist: "28",
        environment: "production",
        contexts: {
          device: { simulator: true, model: "sdk_gphone64_arm64" },
          os: { name: "Android" },
        },
      },
    },
    lojasFake,
  );

  assertEquals(preLaunchSimulador.origem, "teste");
  assertEquals(preLaunchSimulador.severidade, "fatal");
  assertEquals(preLaunchSimulador.ehSimuladorOuAutomacao, true);
  assertEquals(
    preLaunchSimulador.tituloIssue,
    "🟠 [TESTE • FATAL] HttpException: Invalid Compact JWS",
  );
  assertEquals(preLaunchSimulador.labels, [
    "origem:teste",
    "severidade:fatal",
    "prioridade:p1-alta",
  ]);
  assertEquals(preLaunchSimulador.canalDestino, "bugs_pre_prod");
  assertEquals(preLaunchSimulador.prioridadeNtfy, 3);
  assertStringIncludes(preLaunchSimulador.corpoIssueMarkdown, "Simulador / Automação de Loja");
  assertEquals(lojasFake.consultasRealizadas.length, 0);

  // Aparelho fisico do Firebase Test Lab (simulator: false, mas tag robo_loja: true)
  const fisicoTestLab = await classificarOcorrenciaSentry(
    {
      issue: { id: "778", title: "Timeout OAuth", level: "error", project: { slug: "aresta-app" } },
      evento: {
        release: "app.escalada.croquis@0.7.0+108",
        tags: [
          ["robo_loja", "true"],
          ["os.name", "Android"],
        ],
        contexts: { device: { simulator: false, model: "Pixel 7" } },
      },
    },
    lojasFake,
  );
  assertEquals(fisicoTestLab.origem, "teste");
  assertEquals(fisicoTestLab.ehSimuladorOuAutomacao, true);
  assertEquals(fisicoTestLab.tituloIssue, "🟡 [TESTE • ERRO] Timeout OAuth");

  // Assinatura ranchu/sdk_gphone no modelo mesmo sem booleano simulator
  const emuladorPorModelo = await classificarOcorrenciaSentry({
    issue: { id: "779", title: "Erro GPU", level: "error", project: { slug: "aresta-app" } },
    evento: {
      release: "app.escalada.croquis@0.7.0+108",
      contexts: { device: { chipset: "AOSP ranchu" } },
    },
  });
  assertEquals(emuladorPorModelo.origem, "teste");
  assertEquals(emuladorPorModelo.ehSimuladorOuAutomacao, true);
});

Deno.test("classificador_ambiente_sentry: diferencia Editor Beta vs Producao e consulta lojas Android/iOS para builds mobile", async () => {
  const lojasFake = new VerificadorLojasPublicacaoFake();
  lojasFake.registrarBuildsProducao("android", "app.escalada.croquis", { builds: ["102"] });
  lojasFake.registrarBuildsProducao("ios", "app.escalada.croquis", {
    builds: ["102"],
    versoes: ["0.6.2"],
  });

  // 1. Editor Desktop no canal beta -> TESTE
  const editorBeta = await classificarOcorrenciaSentry({
    issue: { id: "801", title: "Erro ao exportar", level: "error", project: { slug: "aresta-editor" } },
    evento: {
      release: "aresta-editor@0.6.10",
      tags: [["canal", "beta"]],
    },
  });
  assertEquals(editorBeta.origem, "teste");
  assertEquals(editorBeta.tituloIssue, "🟡 [TESTE • ERRO] Erro ao exportar");

  // 2. Editor Desktop no canal producao -> PRODUCAO
  const editorProd = await classificarOcorrenciaSentry({
    issue: { id: "802", title: "Falha git push", level: "fatal", project: { slug: "aresta-editor" } },
    evento: {
      release: "aresta-editor@0.6.10",
      tags: [["canal", "producao"]],
    },
  });
  assertEquals(editorProd.origem, "producao");
  assertEquals(editorProd.severidade, "fatal");
  assertEquals(editorProd.tituloIssue, "🚨 [PROD • FATAL] Falha git push");
  assertEquals(editorProd.labels, [
    "origem:producao",
    "severidade:fatal",
    "prioridade:p0-critica",
  ]);
  assertEquals(editorProd.canalDestino, "incidentes_prod");
  assertEquals(editorProd.prioridadeNtfy, 5);

  // 3. Mobile Android: build 108 ainda restrito a Internal/Closed/Open Testing -> TESTE
  const androidTeste = await classificarOcorrenciaSentry(
    {
      issue: { id: "803", title: "Erro Sync", level: "error", project: { slug: "aresta-app" } },
      evento: {
        release: "app.escalada.croquis@0.7.0+108",
        contexts: { os: { name: "Android" } },
      },
    },
    lojasFake,
  );
  assertEquals(androidTeste.origem, "teste");
  assertEquals(androidTeste.prioridadeNtfy, 3);

  // 4. Mobile iOS: build 102 publicado na App Store -> PRODUCAO (erro nao-fatal = prio 4)
  const iosProd = await classificarOcorrenciaSentry(
    {
      issue: { id: "804", title: "Erro Cache", level: "error", project: { slug: "aresta-app" } },
      evento: {
        release: "0.6.2+102",
        tags: [["os", "iOS 18.1"]],
      },
    },
    lojasFake,
  );
  assertEquals(iosProd.origem, "producao");
  assertEquals(iosProd.tituloIssue, "🔴 [PROD • ERRO] Erro Cache");
  assertEquals(iosProd.labels, ["origem:producao", "bug", "prioridade:p1-alta"]);
  assertEquals(iosProd.canalDestino, "incidentes_prod");
  assertEquals(iosProd.prioridadeNtfy, 4);

  // 5. Quando loja nao esta configurada para a plataforma, assume conservadoramente PRODUCAO
  const lojasSemCred = new VerificadorLojasPublicacaoFake();
  const semCredProd = await classificarOcorrenciaSentry(
    {
      issue: { id: "805", title: "Crash Startup", level: "error", project: { slug: "fixalog" } },
      evento: {
        contexts: {
          app: { app_version: "0.3.0", app_build: "30" },
          os: { name: "Android" },
        },
      },
    },
    lojasSemCred,
  );
  assertEquals(semCredProd.origem, "producao");

  // 5b. Evento mobile sem SO Android/iOS identificado assume conservadoramente PRODUCAO
  const mobileSemOs = await classificarOcorrenciaSentry(
    {
      issue: { id: "806", title: "Erro Web/Desktop", level: "error", project: { slug: "aresta-app" } },
      evento: { release: "app.escalada.croquis@0.7.0+108" },
    },
    lojasFake,
  );
  assertEquals(mobileSemOs.origem, "producao");

  // 6. Repositorios backend e web
  assertEquals(resolverRepositorioPorServicoSentry("aresta-backend"), "aresta-climb/aresta_backend");
  assertEquals(resolverRepositorioPorServicoSentry("arestaclimb-com"), "aresta-climb/arestaclimb.com");
  assertEquals(PALETA_LABELS_GITHUB.length, 10);
});

Deno.test("classificador_ambiente_sentry: promove monotonicamente titulo e labels sem jamais rebaixar e preserva labels humanas", async () => {
  const caosErro = await classificarOcorrenciaSentry({
    issue: { id: "500", title: "Falha render", level: "error", project: { slug: "aresta-app" } },
    evento: { environment: "robo_caotico", release: "app.escalada.croquis@0.7.1-dev+109" },
  });
  assertEquals(caosErro.tituloIssue, "🤖 [CAOS • ERRO] Falha render");

  const prodErro = await classificarOcorrenciaSentry({
    issue: { id: "500", title: "Falha render", level: "error", project: { slug: "aresta-app" } },
    evento: { environment: "production", release: "app.escalada.croquis@0.7.0+108" },
  });

  // 1. Promocao de DEV (com label humana 'area:mapa') para PROD • ERRO
  const promocao = avaliarPromocaoMonotonicaIssue(
    {
      tituloAtual: "⚪ [DEV • FATAL] Falha render",
      labelsAtuais: ["origem:dev", "severidade:fatal", "prioridade:p2-media", "area:mapa"],
    },
    prodErro,
  );

  assertEquals(promocao.houvePromocao, true);
  assertEquals(promocao.tituloFinal, "🔴 [PROD • ERRO] Falha render");
  assertEquals(promocao.labelsFinais, [
    "area:mapa",
    "origem:producao",
    "bug",
    "prioridade:p1-alta",
  ]);
  assertStringIncludes(promocao.comentarioMarkdown, "Escalonamento Automático");

  // 2. Protecao contra rebaixamento: issue ja e PROD • FATAL (inferido pelo titulo legado/atual) e recebe evento DEV
  const tentativaRebaixamento = avaliarPromocaoMonotonicaIssue(
    {
      tituloAtual: "🚨 [PROD • FATAL] Falha render",
      labelsAtuais: ["origem:producao", "severidade:fatal", "prioridade:p0-critica", "area:mapa"],
    },
    caosErro,
  );

  assertEquals(tentativaRebaixamento.houvePromocao, false);
  assertEquals(tentativaRebaixamento.tituloFinal, "🚨 [PROD • FATAL] Falha render");
  assertEquals(tentativaRebaixamento.labelsFinais, [
    "origem:producao",
    "severidade:fatal",
    "prioridade:p0-critica",
    "area:mapa",
  ]);
  assertEquals(tentativaRebaixamento.canalAlertaEfetivo, "incidentes_prod");
  assertStringIncludes(tentativaRebaixamento.comentarioMarkdown, "Nova Ocorrência Detectada");

  // 3. Inferencia de estado atual a partir de issue legada sem labels origem:* (ex: bug simples ou emergencia antiga)
  const promocaoDeLegada = avaliarPromocaoMonotonicaIssue(
    {
      tituloAtual: "🐛 [Sentry] Falha render",
      labelsAtuais: ["bug"],
    },
    prodErro,
  );
  assertEquals(promocaoDeLegada.houvePromocao, true);
  assertEquals(promocaoDeLegada.tituloFinal, "🔴 [PROD • ERRO] Falha render");

  const protecaoEmergenciaLegada = avaliarPromocaoMonotonicaIssue(
    {
      tituloAtual: "🚨 [EMERGÊNCIA] Crash Fatal: Falha render",
      labelsAtuais: ["emergencia"],
    },
    caosErro,
  );
  assertEquals(protecaoEmergenciaLegada.houvePromocao, false);
  assertEquals(protecaoEmergenciaLegada.canalAlertaEfetivo, "incidentes_prod");

  // 4. Protecao contra rebaixamento em PROD • ERRO (prio 4) e TESTE (prio 3) quando chega ocorrencia DEV
  const protecaoProdErro = avaliarPromocaoMonotonicaIssue(
    {
      tituloAtual: "🔴 [PROD • ERRO] Falha render",
      labelsAtuais: ["origem:producao", "bug", "prioridade:p1-alta"],
    },
    caosErro,
  );
  assertEquals(protecaoProdErro.houvePromocao, false);
  assertEquals(protecaoProdErro.prioridadeNtfyEfetiva, 4);

  const protecaoTesteErro = avaliarPromocaoMonotonicaIssue(
    {
      tituloAtual: "🟡 [TESTE • ERRO] Falha render",
      labelsAtuais: ["origem:teste", "bug", "prioridade:p2-media"],
    },
    caosErro,
  );
  assertEquals(protecaoTesteErro.houvePromocao, false);
  assertEquals(protecaoTesteErro.canalAlertaEfetivo, "bugs_pre_prod");
  assertEquals(protecaoTesteErro.prioridadeNtfyEfetiva, 3);

  const protecaoTesteFatal = avaliarPromocaoMonotonicaIssue(
    {
      tituloAtual: "🟠 [TESTE • FATAL] Falha render",
      labelsAtuais: ["origem:teste", "severidade:fatal", "prioridade:p1-alta"],
    },
    caosErro,
  );
  assertEquals(protecaoTesteFatal.houvePromocao, false);
  assertEquals(protecaoTesteFatal.ordemEfetiva, 4);
});

Deno.test("classificador_ambiente_sentry: roteia tag aresta-editor-web para arestaclimb.com e aceita tag servico em portugues", async () => {
  assertEquals(
    resolverRepositorioPorServicoSentry("aresta-editor-web"),
    "aresta-climb/arestaclimb.com",
  );

  const webEditorEvento = await classificarOcorrenciaSentry({
    evento: {
      issue_id: "9911",
      title: "ReferenceError: editor web",
      level: "error",
      environment: "production",
      tags: [["service", "aresta-editor-web"]],
    },
  });
  assertEquals(webEditorEvento.projetoSlug, "aresta-editor-web");
  assertEquals(webEditorEvento.repositorio, "aresta-climb/arestaclimb.com");

  const backendWorkerEvento = await classificarOcorrenciaSentry({
    evento: {
      issue_id: "9912",
      title: "TypeError: Cannot read properties of undefined",
      level: "error",
      environment: "producao",
      tags: [["servico", "cloudflare-app-links"]],
    },
  });
  assertEquals(backendWorkerEvento.projetoSlug, "cloudflare-app-links");
  assertEquals(backendWorkerEvento.repositorio, "aresta-climb/aresta_backend");
});

Deno.test("classificador_ambiente_sentry: extrai release quando Sentry API retorna objeto { version } em vez de string", async () => {
  const resultado = await classificarOcorrenciaSentry({
    issue: {
      id: "7901294909",
      title: "Falha ao ler dados do croqui baixado",
      level: "fatal",
      project: { slug: "aresta-app" },
    },
    evento: {
      release: {
        version: "app.escalada.croquis@0.6.2+102",
        shortVersion: "0.6.2",
      },
      environment: "production",
      tags: [["os.name", "Android"]],
    },
  });

  assertEquals(resultado.release, "app.escalada.croquis@0.6.2+102");
  assertEquals(resultado.versao, "0.6.2");
  assertEquals(resultado.build, "102");
  assertStringIncludes(resultado.corpoIssueMarkdown, "`app.escalada.croquis@0.6.2+102`");
});

Deno.test("classificador_ambiente_sentry: resolve projeto em event_alert real via evento.url e evento.project (ID numerico), normaliza URL canonica e falha rapido sem projeto", async () => {
  const { assertRejects, assertThrows } = await import(
    "@std/assert"
  );

  // 1. Payload fiel de event_alert do aresta-editor (sem issue e sem tag service/servico)
  const eventoAlertEditor = await classificarOcorrenciaSentry({
    evento: {
      issue_id: "7908160566",
      project: 4511980560515072,
      url: "https://sentry.io/api/0/projects/aresta-climb/aresta-editor/events/c64a0a96ffef49c2a62d353c4b81a405/",
      web_url:
        "https://sentry.io/organizations/aresta-climb/issues/7908160566/events/c64a0a96ffef49c2a62d353c4b81a405/",
      title: "RuntimeError: Erro durante a compilação do croqui",
      level: "fatal",
      environment: "robo_caotico",
      release: "aresta-editor@0.6.10-dev",
      tags: [
        ["canal", "producao"],
        ["origem_crash", "robo_caotico"],
      ],
    },
  });
  assertEquals(eventoAlertEditor.projetoSlug, "aresta-editor");
  assertEquals(eventoAlertEditor.repositorio, "aresta-climb/aresta_db");
  assertEquals(
    eventoAlertEditor.urlIssueSentry,
    "https://aresta-climb.sentry.io/issues/7908160566/",
  );
  assertEquals(eventoAlertEditor.origem, "dev");
  assertEquals(eventoAlertEditor.ehRoboCaotico, true);

  // 2. Payload de event_alert contendo apenas ID numerico de projeto (sem evento.url) para todos os 6 projetos
  const casosIds: Array<[number, string, string]> = [
    [4512313345966080, "aresta-app", "aresta-climb/aresta_app"],
    [4511980560515072, "aresta-editor", "aresta-climb/aresta_db"],
    [4512313384239104, "aresta-backend", "aresta-climb/aresta_backend"],
    [4512313437913088, "arestaclimb-com", "aresta-climb/arestaclimb.com"],
    [4512399433269248, "fixalog", "aresta-climb/fixalog"],
    [4512685630291968, "aresta_pipelines", "aresta-climb/aresta_pipelines"],
  ];
  for (const [idProjeto, slugEsperado, repoEsperado] of casosIds) {
    const cls = await classificarOcorrenciaSentry({
      evento: {
        issue_id: "7000",
        project: idProjeto,
        title: "Erro generico",
        level: "error",
        environment: "production",
      },
    });
    assertEquals(cls.projetoSlug, slugEsperado);
    assertEquals(cls.repositorio, repoEsperado);
  }

  // 3. Fail-Fast: projeto desconhecido ou ausente lanca erro explicito sem fallback silencioso para aresta_app
  assertThrows(() => resolverRepositorioPorServicoSentry("projeto-desconhecido"));
  assertThrows(() => resolverRepositorioPorServicoSentry(""));
  await assertRejects(() =>
    classificarOcorrenciaSentry({
      evento: { title: "Erro sem projeto", level: "fatal" },
    })
  );
});

Deno.test("classificador_ambiente_sentry: propaga git_sha, data e estado dirty para a Issue GitHub e resumo de alertas", async () => {
  // 1. Tag git_sha hexadecimal curto + git_commit_data com release presente
  const comCommitLimpo = await classificarOcorrenciaSentry({
    issue: {
      id: "9101",
      title: "HttpException: 404 estado_clima_picos",
      level: "fatal",
      project: { slug: "aresta-app" },
    },
    evento: {
      release: "app.escalada.croquis@0.7.4-dev+115",
      environment: "development",
      tags: [
        ["git_sha", "636793c9"],
        ["git_commit_data", "2026-12-24"],
      ],
    },
  });
  assertEquals(comCommitLimpo.commitSha, "636793c9");
  assertEquals(comCommitLimpo.commitData, "2026-12-24");
  assertStringIncludes(
    comCommitLimpo.corpoIssueMarkdown,
    "- **Commit:** [`636793c9`](https://github.com/aresta-climb/aresta_app/commit/636793c9) *(2026-12-24)*",
  );
  assertStringIncludes(
    comCommitLimpo.resumoAlertaTexto,
    "• *Release:* `app.escalada.croquis@0.7.4-dev+115` (`636793c9`)",
  );

  // 2. Hash completo (40 chars) com sufixo -dirty preserva link para o commit base e destaca working tree sujo
  const shaCompleto = "636793c9abcdef1234567890abcdef1234567890";
  const comCommitSujo = await classificarOcorrenciaSentry({
    issue: {
      id: "9102",
      title: "StateError: teste local",
      level: "error",
      project: { slug: "aresta-app" },
    },
    evento: {
      release: "app.escalada.croquis@0.7.4-dev+115",
      environment: "development",
      tags: [{ key: "git_sha", value: `${shaCompleto}-dirty` }],
    },
  });
  assertEquals(comCommitSujo.commitSha, `${shaCompleto}-dirty`);
  assertStringIncludes(
    comCommitSujo.corpoIssueMarkdown,
    `- **Commit:** [\`636793c9\`](https://github.com/aresta-climb/aresta_app/commit/${shaCompleto}) *(working tree sujo / \`-dirty\`)*`,
  );
  assertStringIncludes(
    comCommitSujo.resumoAlertaTexto,
    "• *Release:* `app.escalada.croquis@0.7.4-dev+115` (`636793c9-dirty`)",
  );

  // 3. Fallback por tag commit / contexts.app.git_sha sem release exibe linha propria de Commit no alerta
  const semReleaseComCommit = await classificarOcorrenciaSentry({
    issue: {
      id: "9103",
      title: "TypeError: erro backend",
      level: "error",
      project: { slug: "aresta-backend" },
    },
    evento: {
      environment: "production",
      contexts: {
        app: {
          git_sha: "a1b2c3d4",
          git_commit_data: "2026-12-25",
        },
      },
    },
  });
  assertEquals(semReleaseComCommit.commitSha, "a1b2c3d4");
  assertEquals(semReleaseComCommit.commitData, "2026-12-25");
  assertStringIncludes(
    semReleaseComCommit.corpoIssueMarkdown,
    "- **Commit:** [`a1b2c3d4`](https://github.com/aresta-climb/aresta_backend/commit/a1b2c3d4) *(2026-12-25)*",
  );
  assertStringIncludes(semReleaseComCommit.resumoAlertaTexto, "• *Commit:* `a1b2c3d4`");

  // 4. Tag commit nao-hexadecimal exibe identificador literal sem link quebrado
  const commitNaoHex = await classificarOcorrenciaSentry({
    issue: {
      id: "9104",
      title: "Erro local",
      level: "error",
      project: { slug: "aresta-editor" },
    },
    evento: {
      release: "aresta-editor@0.7.0-dev",
      environment: "dev",
      tags: [["commit", "build-local-manual"]],
    },
  });
  assertStringIncludes(commitNaoHex.corpoIssueMarkdown, "- **Commit:** `build-local-manual`");
  assertEquals(commitNaoHex.corpoIssueMarkdown.includes("/commit/build-local-manual"), false);
  assertStringIncludes(
    commitNaoHex.resumoAlertaTexto,
    "• *Release:* `aresta-editor@0.7.0-dev` (`build-local-manual`)",
  );

  // 5. Evento sem metadados de commit omite linha e sufixo sem placeholders vazios
  const semCommit = await classificarOcorrenciaSentry({
    issue: {
      id: "9105",
      title: "Erro sem commit",
      level: "error",
      project: { slug: "aresta-app" },
    },
    evento: {
      release: "app.escalada.croquis@0.7.3+114",
      environment: "development",
    },
  });
  assertEquals(semCommit.commitSha, "");
  assertEquals(semCommit.commitData, "");
  assertEquals(semCommit.corpoIssueMarkdown.includes("**Commit:**"), false);
  assertEquals(semCommit.resumoAlertaTexto.includes("• *Commit:*"), false);

  // 6. Comentario de nova ocorrencia / promocao herda a linha Commit automaticamente
  const promocao = avaliarPromocaoMonotonicaIssue(
    {
      tituloAtual: "⚪ [DEV • ERRO] HttpException: 404 estado_clima_picos",
      labelsAtuais: ["origem:dev", "bug", "prioridade:p3-baixa"],
    },
    comCommitLimpo,
  );
  assertEquals(promocao.houvePromocao, true);
  assertStringIncludes(
    promocao.comentarioMarkdown,
    "- **Commit:** [`636793c9`](https://github.com/aresta-climb/aresta_app/commit/636793c9) *(2026-12-24)*",
  );
});

Deno.test("classificador_ambiente_sentry: roteia aresta-painel para aresta_painel e painel-api para aresta_backend", () => {
  assertEquals(
    resolverRepositorioPorServicoSentry("aresta-painel"),
    "aresta-climb/aresta_painel",
  );
  assertEquals(
    resolverRepositorioPorServicoSentry("aresta_painel"),
    "aresta-climb/aresta_painel",
  );
  assertEquals(
    resolverRepositorioPorServicoSentry("painel-api"),
    "aresta-climb/aresta_backend",
  );
  assertEquals(
    resolverRepositorioPorServicoSentry("aresta-painel-api"),
    "aresta-climb/aresta_backend",
  );
  assertEquals(
    resolverRepositorioPorServicoSentry("aresta_pipelines"),
    "aresta-climb/aresta_pipelines",
  );
  assertEquals(
    resolverRepositorioPorServicoSentry("aresta-pipelines"),
    "aresta-climb/aresta_pipelines",
  );
  assertEquals(
    resolverRepositorioPorServicoSentry("aresta-pipelines-datalake-30m"),
    "aresta-climb/aresta_pipelines",
  );
});
