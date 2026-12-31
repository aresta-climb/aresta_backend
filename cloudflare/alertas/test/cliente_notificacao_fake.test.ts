// SPDX-License-Identifier: MPL-2.0
// Copyright (C) 2026 Aresta Contributors

import { assertEquals } from "@std/assert";
import {
  ClienteDiscordFake,
  ClienteGithubAppFake,
  ClienteNtfyFake,
  ClienteResendFake,
  ClienteSentryFake,
  ClienteWahaFake,
  FilaRetentativasFake,
} from "./cliente_notificacao_fake.ts";

Deno.test("ClienteWahaFake: registra mensagens enviadas com sessao default e permite limpar estado", async () => {
  const wahaFake = new ClienteWahaFake();

  const resultado = await wahaFake.enviarMensagemGrupo({
    urlBase: "https://waha.arestaclimb.com",
    chaveApi: "chave-secreta",
    chatId: "120363000001@g.us",
    texto: "🚨 Alerta de teste",
  });

  assertEquals(resultado.sucesso, true);
  assertEquals(resultado.statusHttp, 201);
  assertEquals(wahaFake.mensagensEnviadas.length, 1);
  assertEquals(wahaFake.mensagensEnviadas[0].sessao, "default");
  assertEquals(wahaFake.mensagensEnviadas[0].chatId, "120363000001@g.us");

  const resComAccess = await wahaFake.enviarMensagemGrupo({
    urlBase: "https://waha.arestaclimb.com",
    chaveApi: "chave-secreta",
    chatId: "120363000001@g.us",
    texto: "🚨 Alerta Zero Trust",
    cfAccessClientId: "cf-id-teste.access",
    cfAccessClientSecret: "cf-secret-teste",
  });
  assertEquals(resComAccess.sucesso, true);
  assertEquals(wahaFake.mensagensEnviadas[1].cfAccessClientId, "cf-id-teste.access");
  assertEquals(wahaFake.mensagensEnviadas[1].cfAccessClientSecret, "cf-secret-teste");

  wahaFake.limpar();
  assertEquals(wahaFake.mensagensEnviadas.length, 0);
});

Deno.test("ClienteWahaFake: simula falha deterministica quando deveFalhar esta ativo", async () => {
  const wahaFake = new ClienteWahaFake();
  wahaFake.deveFalhar = true;
  wahaFake.statusFalha = 504;
  wahaFake.mensagemFalha = "Timeout no Cloudflare Tunnel";

  const resultado = await wahaFake.enviarMensagemGrupo({
    urlBase: "https://waha.arestaclimb.com",
    chaveApi: "chave-secreta",
    chatId: "120363000001@g.us",
    texto: "🚨 Alerta",
    sessao: "principal",
  });

  assertEquals(resultado.sucesso, false);
  assertEquals(resultado.statusHttp, 504);
  assertEquals(resultado.erro, "Timeout no Cloudflare Tunnel");
  assertEquals(wahaFake.mensagensEnviadas.length, 0);
});

Deno.test("ClienteResendFake: registra e-mails de contingencia e permite simular falha e limpeza", async () => {
  const resendFake = new ClienteResendFake();

  const resSucesso = await resendFake.enviarEmailFallback({
    chaveApi: "re_123",
    remetente: "alerta@login.arestaclimb.com",
    destinatario: "contato@arestaclimb.com",
    assunto: "[CONTINGÊNCIA WHATSAPP] 🚨 Emergência",
    texto: "Conteúdo do alerta",
    motivoFalhaWaha: "HTTP 502",
  });

  assertEquals(resSucesso.sucesso, true);
  assertEquals(resSucesso.statusHttp, 200);
  assertEquals(resSucesso.idEmail, "email-fake-1");
  assertEquals(resendFake.emailsEnviados.length, 1);
  assertEquals(resendFake.emailsEnviados[0].destinatario, "contato@arestaclimb.com");

  resendFake.deveFalhar = true;
  resendFake.statusFalha = 429;

  const resFalha = await resendFake.enviarEmailFallback({
    chaveApi: "re_123",
    remetente: "alerta@login.arestaclimb.com",
    destinatario: "contato@arestaclimb.com",
    assunto: "Assunto",
    texto: "Texto",
    motivoFalhaWaha: "Timeout",
  });

  assertEquals(resFalha.sucesso, false);
  assertEquals(resFalha.statusHttp, 429);
  assertEquals(resendFake.emailsEnviados.length, 1);

  resendFake.limpar();
  assertEquals(resendFake.emailsEnviados.length, 0);
  assertEquals(resendFake.deveFalhar, false);
});

Deno.test("ClienteDiscordFake: registra mensagens de webhook enviadas e permite simular falha deterministica e limpeza", async () => {
  const discordFake = new ClienteDiscordFake();

  const resSucesso = await discordFake.enviarMensagemWebhook({
    urlWebhook: "https://discord.com/api/webhooks/123/abc",
    texto: "@everyone 🚨 Teste de emergência",
  });

  assertEquals(resSucesso.sucesso, true);
  assertEquals(resSucesso.statusHttp, 200);
  assertEquals(resSucesso.urlMensagem, "https://discord.com/channels/1000/2000/3001");
  assertEquals(discordFake.mensagensEnviadas.length, 1);
  assertEquals(discordFake.mensagensEnviadas[0].urlWebhook, "https://discord.com/api/webhooks/123/abc");
  assertEquals(discordFake.mensagensEnviadas[0].texto, "@everyone 🚨 Teste de emergência");

  discordFake.deveFalhar = true;
  discordFake.statusFalha = 429;
  discordFake.mensagemFalha = "Rate limit excedido no Discord";

  const resFalha = await discordFake.enviarMensagemWebhook({
    urlWebhook: "https://discord.com/api/webhooks/123/abc",
    texto: "Outra mensagem",
  });

  assertEquals(resFalha.sucesso, false);
  assertEquals(resFalha.statusHttp, 429);
  assertEquals(resFalha.erro, "Rate limit excedido no Discord");
  assertEquals(discordFake.mensagensEnviadas.length, 1);

  discordFake.limpar();
  assertEquals(discordFake.mensagensEnviadas.length, 0);
  assertEquals(discordFake.deveFalhar, false);
});

Deno.test("ClienteGithubAppFake: registra criacao e sincronizacao de issues e permite simular falhas e limpeza", async () => {
  const githubFake = new ClienteGithubAppFake();

  const resCriacao = await githubFake.criarIssueEmergencia({
    clientId: "client-id",
    privateKey: "private-key",
    installationId: "12345",
    repositorio: "aresta-climb/aresta_backend",
    titulo: "🚨 [EMERGÊNCIA] Crash fatal no worker",
    corpo: "Detalhes do erro: https://aresta-climb.sentry.io/issues/999/",
    labels: ["emergencia"],
  });

  assertEquals(resCriacao.sucesso, true);
  assertEquals(resCriacao.statusHttp, 201);
  assertEquals(resCriacao.numeroIssue, 1);
  assertEquals(resCriacao.urlIssue, "https://github.com/aresta-climb/aresta_backend/issues/1");
  assertEquals(resCriacao.comentarioAdicionado, false);
  assertEquals(githubFake.issuesCriadas.length, 1);
  assertEquals(githubFake.comentariosAdicionados.length, 0);

  const resDuplicada = await githubFake.criarIssueEmergencia({
    clientId: "client-id",
    privateKey: "private-key",
    installationId: "12345",
    repositorio: "aresta-climb/aresta_backend",
    titulo: "🚨 [EMERGÊNCIA] Crash fatal no worker",
    corpo: "Nova ocorrencia do erro: https://aresta-climb.sentry.io/issues/999/",
    labels: ["emergencia"],
  });

  assertEquals(resDuplicada.sucesso, true);
  assertEquals(resDuplicada.statusHttp, 201);
  assertEquals(resDuplicada.numeroIssue, 1);
  assertEquals(resDuplicada.urlIssue, "https://github.com/aresta-climb/aresta_backend/issues/1");
  assertEquals(resDuplicada.comentarioAdicionado, true);
  assertEquals(githubFake.issuesCriadas.length, 1);
  assertEquals(githubFake.comentariosAdicionados.length, 1);
  assertEquals(githubFake.comentariosAdicionados[0].repositorio, "aresta-climb/aresta_backend");
  assertEquals(githubFake.comentariosAdicionados[0].numeroIssue, 1);
  assertEquals(
    githubFake.comentariosAdicionados[0].corpo,
    "### 🔄 Nova Ocorrência Detectada\n\nNova ocorrencia do erro: https://aresta-climb.sentry.io/issues/999/",
  );

  const resSync = await githubFake.sincronizarEstadoIssuePorIdSentry({
    clientId: "client-id",
    privateKey: "private-key",
    installationId: "12345",
    idIssueSentry: "999",
    novoEstado: "closed",
  });

  assertEquals(resSync.sucesso, true);
  assertEquals(resSync.statusHttp, 200);
  assertEquals(resSync.issuesAtualizadas, 1);
  assertEquals(resSync.issuesEncontradas, 1);
  assertEquals(githubFake.sincronizacoesEstado.length, 1);
  assertEquals(githubFake.sincronizacoesEstado[0].novoEstado, "closed");

  githubFake.definirResultadoSincronizacaoPorIdSentry("40404", {
    issuesEncontradas: 0,
    issuesAtualizadas: 0,
  });
  const resSyncSemIssue = await githubFake.sincronizarEstadoIssuePorIdSentry({
    clientId: "client-id",
    privateKey: "private-key",
    installationId: "12345",
    idIssueSentry: "40404",
    novoEstado: "open",
  });
  assertEquals(resSyncSemIssue.sucesso, true);
  assertEquals(resSyncSemIssue.issuesEncontradas, 0);
  assertEquals(resSyncSemIssue.issuesAtualizadas, 0);

  githubFake.deveFalhar = true;
  githubFake.statusFalha = 503;
  githubFake.mensagemFalha = "GitHub API fora do ar";

  const resFalhaCriacao = await githubFake.criarIssueEmergencia({
    clientId: "client-id",
    privateKey: "private-key",
    installationId: "12345",
    repositorio: "aresta-climb/aresta_app",
    titulo: "Erro",
    corpo: "Corpo",
    labels: ["emergencia"],
  });
  assertEquals(resFalhaCriacao.sucesso, false);
  assertEquals(resFalhaCriacao.statusHttp, 503);
  assertEquals(resFalhaCriacao.erro, "GitHub API fora do ar");

  const resFalhaSync = await githubFake.sincronizarEstadoIssuePorIdSentry({
    clientId: "client-id",
    privateKey: "private-key",
    installationId: "12345",
    idIssueSentry: "999",
    novoEstado: "open",
  });
  assertEquals(resFalhaSync.sucesso, false);
  assertEquals(resFalhaSync.statusHttp, 503);

  const resFalhaSteps = await githubFake.obterStepsFalhosWorkflowRun({
    clientId: "client-id",
    privateKey: "private-key",
    installationId: "12345",
    repositorio: "aresta-climb/aresta_db",
    runId: 500,
  });
  assertEquals(resFalhaSteps.sucesso, false);
  assertEquals(resFalhaSteps.statusHttp, 503);

  githubFake.limpar();
  githubFake.definirStepsFalhosWorkflowRun(500, ["Run Validator"]);
  const resStepsOk = await githubFake.obterStepsFalhosWorkflowRun({
    clientId: "client-id",
    privateKey: "private-key",
    installationId: "12345",
    repositorio: "aresta-climb/aresta_db",
    runId: 500,
  });
  assertEquals(resStepsOk.sucesso, true);
  assertEquals(resStepsOk.nomesStepsFalhos, ["Run Validator"]);
  assertEquals(githubFake.consultasStepsWorkflow.length, 1);

  githubFake.limpar();
  assertEquals(githubFake.issuesCriadas.length, 0);
  assertEquals(githubFake.sincronizacoesEstado.length, 0);
  assertEquals(githubFake.consultasStepsWorkflow.length, 0);
  assertEquals(githubFake.deveFalhar, false);
});

Deno.test("ClienteGithubAppFake: definirFalhaStepsWorkflowRun falha isoladamente a consulta de steps sem impedir abertura de issue", async () => {
  const githubFake = new ClienteGithubAppFake();
  githubFake.definirFalhaStepsWorkflowRun("HTTP 502 ao consultar jobs", 502);

  const resSteps = await githubFake.obterStepsFalhosWorkflowRun({
    clientId: "client-id",
    privateKey: "private-key",
    installationId: "12345",
    repositorio: "aresta-climb/aresta_db",
    runId: 777,
  });
  assertEquals(resSteps.sucesso, false);
  assertEquals(resSteps.statusHttp, 502);
  assertEquals(resSteps.erro, "HTTP 502 ao consultar jobs");
  assertEquals(resSteps.nomesStepsFalhos, []);

  const resIssue = await githubFake.criarIssueEmergencia({
    clientId: "client-id",
    privateKey: "private-key",
    installationId: "12345",
    repositorio: "aresta-climb/aresta_db",
    titulo: "Issue de Teste",
    corpo: "Corpo de Teste",
    labels: ["emergencia"],
  });
  assertEquals(resIssue.sucesso, true);

  githubFake.definirFalhaStepsWorkflowRun(null);
  githubFake.definirStepsFalhosWorkflowRun(777, ["[VALIDACAO_PR] Recusa"]);
  const resStepsOk = await githubFake.obterStepsFalhosWorkflowRun({
    clientId: "client-id",
    privateKey: "private-key",
    installationId: "12345",
    repositorio: "aresta-climb/aresta_db",
    runId: 777,
  });
  assertEquals(resStepsOk.sucesso, true);
  assertEquals(resStepsOk.nomesStepsFalhos, ["[VALIDACAO_PR] Recusa"]);

  githubFake.definirFalhaStepsWorkflowRun("erro temporario", 500);
  githubFake.limpar();
  const resAposLimpar = await githubFake.obterStepsFalhosWorkflowRun({
    clientId: "client-id",
    privateKey: "private-key",
    installationId: "12345",
    repositorio: "aresta-climb/aresta_db",
    runId: 777,
  });
  assertEquals(resAposLimpar.sucesso, true);
});

Deno.test("ClienteGithubAppFake: fecha issues operacionais abertas por titulo com comentario de resolucao e simula falha", async () => {
  const githubFake = new ClienteGithubAppFake();
  await githubFake.criarIssueEmergencia({
    clientId: "cid",
    privateKey: "pk",
    installationId: "1",
    repositorio: "aresta-climb/aresta_backend",
    titulo: "🔴 [FALHA DE CI/CD] Deploy Supabase Functions & Migrations (main)",
    corpo: "Falha inicial",
    labels: ["origem:producao", "bug", "prioridade:p1-alta"],
  });

  const resFechamento = await githubFake.fecharIssuesOperacionaisResolvidas({
    clientId: "cid",
    privateKey: "pk",
    installationId: "1",
    repositorio: "aresta-climb/aresta_backend",
    titulosAlvo: [
      "🔴 [FALHA DE CI/CD] Deploy Supabase Functions & Migrations (main)",
      "🐛 [FALHA DE CI/CD] Deploy Supabase Functions & Migrations (main)",
    ],
    comentarioResolucao: "Resolvido automaticamente na execução verde.",
  });

  assertEquals(resFechamento.sucesso, true);
  assertEquals(resFechamento.issuesFechadas, 1);
  assertEquals(githubFake.issuesCriadas[0].estado, "closed");
  assertEquals(githubFake.comentariosAdicionados.length, 1);

  githubFake.deveFalhar = true;
  const resFalha = await githubFake.fecharIssuesOperacionaisResolvidas({
    clientId: "cid",
    privateKey: "pk",
    installationId: "1",
    repositorio: "aresta-climb/aresta_backend",
    titulosAlvo: ["🔴 [FALHA DE CI/CD] Qualquer (main)"],
    comentarioResolucao: "Resolvido.",
  });
  assertEquals(resFalha.sucesso, false);
});

Deno.test("ClienteSentryFake: registra atualizacoes de status resolved/unresolved e permite simular falha e limpeza", async () => {
  const sentryFake = new ClienteSentryFake();

  const resSucesso = await sentryFake.atualizarStatusIssue({
    tokenApi: "sntrys_token",
    idIssueSentry: "888",
    novoStatus: "resolved",
  });

  assertEquals(resSucesso.sucesso, true);
  assertEquals(resSucesso.statusHttp, 200);
  assertEquals(sentryFake.atualizacoesStatus.length, 1);
  assertEquals(sentryFake.atualizacoesStatus[0].idIssueSentry, "888");
  assertEquals(sentryFake.atualizacoesStatus[0].novoStatus, "resolved");

  sentryFake.deveFalhar = true;
  sentryFake.statusFalha = 500;
  sentryFake.mensagemFalha = "Sentry API indisponível";

  const resFalha = await sentryFake.atualizarStatusIssue({
    tokenApi: "sntrys_token",
    idIssueSentry: "888",
    novoStatus: "unresolved",
  });
  assertEquals(resFalha.sucesso, false);
  assertEquals(resFalha.statusHttp, 500);
  assertEquals(resFalha.erro, "Sentry API indisponível");

  sentryFake.limpar();
  assertEquals(sentryFake.atualizacoesStatus.length, 0);
  assertEquals(sentryFake.deveFalhar, false);

  sentryFake.registrarEventoMaisRecenteIssue("777", {
    release: "app.escalada.croquis@0.7.0+108",
    level: "fatal",
  });
  const resEvento = await sentryFake.obterEventoMaisRecenteIssue({
    tokenApi: "sntrys_token",
    idIssueSentry: "777",
  });
  assertEquals(resEvento.sucesso, true);
  assertEquals(resEvento.evento?.release, "app.escalada.croquis@0.7.0+108");

  const resSemEvento = await sentryFake.obterEventoMaisRecenteIssue({
    tokenApi: "sntrys_token",
    idIssueSentry: "inexistente",
  });
  assertEquals(resSemEvento.sucesso, false);
  assertEquals(resSemEvento.statusHttp, 404);
  assertEquals(resSemEvento.evento, undefined);

  sentryFake.deveFalhar = true;
  const resFalhaEvento = await sentryFake.obterEventoMaisRecenteIssue({
    tokenApi: "sntrys_token",
    idIssueSentry: "777",
  });
  assertEquals(resFalhaEvento.sucesso, false);
  sentryFake.limpar();
  assertEquals(sentryFake.consultasEventoRecente.length, 0);
});

Deno.test("ClienteGithubAppFake: sincroniza paleta de labels e executa ciclo completo de criacao, fechamento, reabertura com promocao e anti-rebaixamento por ID Sentry", async () => {
  const { classificarOcorrenciaSentry } = await import("../src/classificador_ambiente_sentry.ts");
  const githubFake = new ClienteGithubAppFake();

  const clsDev = await classificarOcorrenciaSentry({
    issue: { id: "4242", title: "Falha SQLite", level: "error", project: { slug: "aresta-app" } },
    evento: { release: "app.escalada.croquis@0.7.1-dev+109" },
  });

  // 1. Criacao inedita em DEV
  const r1 = await githubFake.registrarOuPromoverIssueSentry({
    clientId: "cid",
    privateKey: "pk",
    installationId: "inst",
    classificacao: clsDev,
  });
  assertEquals(r1.sucesso, true);
  assertEquals(r1.acaoRealizada, "criada");
  assertEquals(r1.houvePromocao, false);
  assertEquals(r1.tituloFinal, "⚪ [DEV • ERRO] Falha SQLite");
  assertEquals(githubFake.paletasSincronizadasPorRepo.has("aresta-climb/aresta_app"), true);

  // 2. Nova ocorrencia igual com issue aberta -> apenas comenta sem promover
  const r2 = await githubFake.registrarOuPromoverIssueSentry({
    clientId: "cid",
    privateKey: "pk",
    installationId: "inst",
    classificacao: clsDev,
  });
  assertEquals(r2.acaoRealizada, "comentada_aberta");
  assertEquals(r2.houvePromocao, false);

  // 3. Promocao com issue ainda aberta (DEV • ERRO -> TESTE • FATAL)
  const clsTesteFatal = await classificarOcorrenciaSentry({
    issue: { id: "4242", title: "Falha SQLite", level: "fatal", project: { slug: "aresta-app" } },
    evento: { release: "app.escalada.croquis@0.7.0+108", environment: "beta" },
  });
  const r3 = await githubFake.registrarOuPromoverIssueSentry({
    clientId: "cid",
    privateKey: "pk",
    installationId: "inst",
    classificacao: clsTesteFatal,
  });
  assertEquals(r3.acaoRealizada, "promovida_aberta");
  assertEquals(r3.houvePromocao, true);
  assertEquals(r3.tituloFinal, "🟠 [TESTE • FATAL] Falha SQLite");

  // 4. Fechamento da issue via sync resolved do Sentry
  const resClose = await githubFake.sincronizarEstadoIssuePorIdSentry({
    clientId: "cid",
    privateKey: "pk",
    installationId: "inst",
    idIssueSentry: "4242",
    novoEstado: "closed",
  });
  assertEquals(resClose.issuesAtualizadas, 1);

  // 5. Reabertura sem promocao (evento em DEV nao rebaixa TESTE • FATAL)
  const r4 = await githubFake.registrarOuPromoverIssueSentry({
    clientId: "cid",
    privateKey: "pk",
    installationId: "inst",
    classificacao: clsDev,
  });
  assertEquals(r4.acaoRealizada, "reaberta_mantida");
  assertEquals(r4.houvePromocao, false);
  assertEquals(r4.tituloFinal, "🟠 [TESTE • FATAL] Falha SQLite");

  // 6. Fecha novamente e reabre com promocao para PROD • ERRO
  await githubFake.sincronizarEstadoIssuePorIdSentry({
    clientId: "cid",
    privateKey: "pk",
    installationId: "inst",
    idIssueSentry: "4242",
    novoEstado: "closed",
  });
  const clsProdErro = await classificarOcorrenciaSentry({
    issue: { id: "4242", title: "Falha SQLite", level: "error", project: { slug: "aresta-app" } },
    evento: { release: "app.escalada.croquis@0.7.0+108", environment: "production" },
  });
  const r5 = await githubFake.registrarOuPromoverIssueSentry({
    clientId: "cid",
    privateKey: "pk",
    installationId: "inst",
    classificacao: clsProdErro,
  });
  assertEquals(r5.acaoRealizada, "reaberta_e_promovida");
  assertEquals(r5.houvePromocao, true);
  assertEquals(r5.tituloFinal, "🔴 [PROD • ERRO] Falha SQLite");
  assertEquals(r5.canalAlertaEfetivo, "incidentes_prod");

  // 7. Upsert sem idIssueSentry (ex: event_alert sem URL numerica) deduplica por titulo e sync padrao em fake limpo
  const clsSemId = await classificarOcorrenciaSentry({
    evento: {
      project: "aresta-app",
      title: "Evento sem ID",
      level: "fatal",
      web_url: "https://aresta-climb.sentry.io/issues/",
    },
  });
  const rSemId = await githubFake.registrarOuPromoverIssueSentry({
    clientId: "cid",
    privateKey: "pk",
    installationId: "inst",
    classificacao: clsSemId,
  });
  assertEquals(rSemId.acaoRealizada, "criada");

  const fakeLimpo = new ClienteGithubAppFake();
  const syncPadrao = await fakeLimpo.sincronizarEstadoIssuePorIdSentry({
    clientId: "cid",
    privateKey: "pk",
    installationId: "inst",
    idIssueSentry: "123",
    novoEstado: "closed",
  });
  assertEquals(syncPadrao.issuesEncontradas, 0);
  assertEquals(syncPadrao.issuesAtualizadas, 0);

  // 8. Janela de supressao de duplicata recente e atraso de reverificacao antes de criar
  let tempoFakeMs = 1_000_000;
  const fakeCorrida = new ClienteGithubAppFake(() => tempoFakeMs);
  const clsFatalEditor = await classificarOcorrenciaSentry({
    issue: { id: "7908", title: "Crash editor", level: "fatal", project: { slug: "aresta-editor" } },
    evento: { environment: "robo_caotico", release: "aresta-editor@0.6.10-dev" },
  });

  const c1 = await fakeCorrida.registrarOuPromoverIssueSentry({
    clientId: "cid",
    privateKey: "pk",
    installationId: "inst",
    classificacao: clsFatalEditor,
    janelaSupressaoDuplicataMs: 120_000,
  });
  assertEquals(c1.acaoRealizada, "criada");

  // Dentro da janela de 120s sem promocao -> ignorada_duplicata_recente (sem comentario)
  tempoFakeMs += 10_000;
  const c2 = await fakeCorrida.registrarOuPromoverIssueSentry({
    clientId: "cid",
    privateKey: "pk",
    installationId: "inst",
    classificacao: clsFatalEditor,
    janelaSupressaoDuplicataMs: 120_000,
  });
  assertEquals(c2.acaoRealizada, "ignorada_duplicata_recente");
  assertEquals(fakeCorrida.comentariosAdicionados.length, 0);

  // Apos ultrapassar 120s -> comenta normalmente
  tempoFakeMs += 130_000;
  const c3 = await fakeCorrida.registrarOuPromoverIssueSentry({
    clientId: "cid",
    privateKey: "pk",
    installationId: "inst",
    classificacao: clsFatalEditor,
    janelaSupressaoDuplicataMs: 120_000,
  });
  assertEquals(c3.acaoRealizada, "comentada_aberta");
  assertEquals(fakeCorrida.comentariosAdicionados.length, 1);

  // 8b. Persistencia no RepositorioIssuesCoordenadorSql, exclusao de duplicata fechada not_planned e listagem de issues abertas
  const { EstadoDurableObjectSqlFake } = await import("./coordenador_alertas_fake.ts");
  const { RepositorioIssuesCoordenadorSql } = await import("../src/coordenador_alertas_do.ts");
  const repoSql = new RepositorioIssuesCoordenadorSql(new EstadoDurableObjectSqlFake().storage.sql);
  const clsDuplicata = await classificarOcorrenciaSentry({
    evento: {
      issue_id: "7909",
      project: 4511980560515072,
      title: "Crash concorrente",
      level: "fatal",
      environment: "robo_caotico",
    },
  });

  const c4 = await fakeCorrida.registrarOuPromoverIssueSentry({
    clientId: "cid",
    privateKey: "pk",
    installationId: "inst",
    classificacao: clsDuplicata,
    repositorioIssuesCoordenador: repoSql,
  });
  assertEquals(c4.acaoRealizada, "criada");
  const chaveSql = "sentry:aresta-climb/aresta_db:7909";
  assertEquals(repoSql.obter(chaveSql)?.numeroIssue, c4.numeroIssue);

  // Marca a issue criada como fechada not_planned -> nova ocorrencia NAO a reabre e cria nova issue limpa
  fakeCorrida.fecharIssueSimulada(c4.numeroIssue!, "not_planned");
  const c5 = await fakeCorrida.registrarOuPromoverIssueSentry({
    clientId: "cid",
    privateKey: "pk",
    installationId: "inst",
    classificacao: clsDuplicata,
    repositorioIssuesCoordenador: repoSql,
  });
  assertEquals(c5.acaoRealizada, "criada");
  assertEquals(c5.numeroIssue !== c4.numeroIssue, true);
  assertEquals(repoSql.obter(chaveSql)?.numeroIssue, c5.numeroIssue);

  // Listagem de issues abertas por ID Sentry (sucesso e falha)
  const abertas = await fakeCorrida.listarIssuesAbertasPorIdSentry({
    clientId: "cid",
    privateKey: "pk",
    installationId: "inst",
    repositorio: "aresta-climb/aresta_db",
    idIssueSentry: "7909",
  });
  assertEquals(abertas.sucesso, true);
  assertEquals(abertas.numerosIssuesAbertas, [c5.numeroIssue!]);

  // 9. Falha simulada
  githubFake.deveFalhar = true;
  const rFalha = await githubFake.registrarOuPromoverIssueSentry({
    clientId: "cid",
    privateKey: "pk",
    installationId: "inst",
    classificacao: clsProdErro,
  });
  assertEquals(rFalha.sucesso, false);
  const rFalhaAbertas = await githubFake.listarIssuesAbertasPorIdSentry({
    clientId: "cid",
    privateKey: "pk",
    installationId: "inst",
    repositorio: "aresta-climb/aresta_app",
    idIssueSentry: "4242",
  });
  assertEquals(rFalhaAbertas.sucesso, false);
});

Deno.test("FilaRetentativasFake: enfileira, lista e remove itens pendentes em memoria", async () => {
  const filaFake = new FilaRetentativasFake();

  await filaFake.enfileirar({
    id: "item-1",
    tipo: "criar_issue_emergencia",
    criadoEmIso: "2026-10-25T12:00:00.000Z",
    tentativas: 1,
    dadosIssue: {
      repositorio: "aresta-climb/aresta_backend",
      titulo: "🚨 Emergência",
      corpo: "Corpo",
      labels: ["emergencia"],
      textoAlertaBase: "🚨 Emergência",
    },
  });

  const pendentes = await filaFake.listarPendentes();
  assertEquals(pendentes.length, 1);
  assertEquals(pendentes[0].id, "item-1");

  await filaFake.remover("item-1");
  assertEquals((await filaFake.listarPendentes()).length, 0);

  await filaFake.enfileirar({
    id: "item-2",
    tipo: "enviar_notificacao_discord",
    criadoEmIso: "2026-10-25T12:01:00.000Z",
    tentativas: 1,
    dadosDiscord: {
      categoria: "incidentes_prod",
      texto: "🚨 Alerta pendente",
    },
  });
  filaFake.limpar();
  assertEquals((await filaFake.listarPendentes()).length, 0);
});

Deno.test("ClienteNtfyFake: registra notificacoes push com prioridade, icone e acoes e permite simular falha e limpeza", async () => {
  const ntfyFake = new ClienteNtfyFake();

  const resSucesso = await ntfyFake.enviarNotificacaoPush({
    urlBase: "https://ntfy.sh",
    topico: "aresta-emergencias-123",
    titulo: "Aresta Climb • 🚨 [EMERGÊNCIA] Crash Fatal",
    mensagem: "Detalhes do crash",
    prioridade: 5,
    tags: ["rotating_light", "emergencia"],
    iconeUrl: "https://alertas.arestaclimb.com/icones/emergencia.webp",
    urlClique: "https://github.com/aresta-climb/aresta_backend/issues/1",
    acoes: [
      {
        action: "view",
        label: "Abrir no GitHub",
        url: "https://github.com/aresta-climb/aresta_backend/issues/1",
      },
    ],
    tokenApi: "tk_secreto",
  });

  assertEquals(resSucesso.sucesso, true);
  assertEquals(resSucesso.statusHttp, 200);
  assertEquals(ntfyFake.notificacoesEnviadas.length, 1);
  assertEquals(ntfyFake.notificacoesEnviadas[0].prioridade, 5);
  assertEquals(
    ntfyFake.notificacoesEnviadas[0].iconeUrl,
    "https://alertas.arestaclimb.com/icones/emergencia.webp",
  );

  ntfyFake.deveFalhar = true;
  ntfyFake.statusFalha = 502;
  ntfyFake.mensagemFalha = "ntfy indisponível";

  const resFalha = await ntfyFake.enviarNotificacaoPush({
    urlBase: "https://ntfy.sh",
    topico: "aresta-bugs-123",
    titulo: "Bug",
    mensagem: "Detalhe",
    prioridade: 3,
  });
  assertEquals(resFalha.sucesso, false);
  assertEquals(resFalha.statusHttp, 502);
  assertEquals(resFalha.erro, "ntfy indisponível");

  ntfyFake.limpar();
  assertEquals(ntfyFake.notificacoesEnviadas.length, 0);
  assertEquals(ntfyFake.deveFalhar, false);
});

Deno.test("ClienteGithubAppFake: obterStatusWorkflowRecorrente respeita configuração, filtro por evento, falha e limpar()", async () => {
  const agoraMs = Date.parse("2026-12-28T13:00:00Z");
  const githubFake = new ClienteGithubAppFake(() => agoraMs);

  // Padrão saudável para workflow não configurado explicitamente
  const resPadrao = await githubFake.obterStatusWorkflowRecorrente({
    clientId: "cid",
    privateKey: "pk",
    installationId: "inst",
    repositorio: "aresta-climb/aresta_app",
    arquivoWorkflow: "robo-caotico-diario.yml",
    branch: "main",
  });
  assertEquals(resPadrao.sucesso, true);
  assertEquals(resPadrao.estadoWorkflow, "active");
  assertEquals(resPadrao.execucoesRecentes.length, 1);

  // Configuração explícita com filtro por evento e limite
  githubFake.definirStatusWorkflowRecorrente(
    "aresta-climb/aresta_app",
    "robo-caotico-diario.yml",
    "disabled_inactivity",
    [
      { id: 10, conclusao: "cancelled", evento: "schedule", criadoEmIso: "2026-12-28T05:00:00Z" },
      { id: 9, conclusao: "success", evento: "workflow_dispatch", criadoEmIso: "2026-12-27T12:00:00Z" },
      { id: 8, conclusao: "cancelled", evento: "schedule", criadoEmIso: "2026-12-27T05:00:00Z" },
    ],
  );
  const resFiltrado = await githubFake.obterStatusWorkflowRecorrente({
    clientId: "cid",
    privateKey: "pk",
    installationId: "inst",
    repositorio: "aresta-climb/aresta_app",
    arquivoWorkflow: "robo-caotico-diario.yml",
    evento: "schedule",
    limite: 1,
  });
  assertEquals(resFiltrado.estadoWorkflow, "disabled_inactivity");
  assertEquals(resFiltrado.execucoesRecentes.length, 1);
  assertEquals(resFiltrado.execucoesRecentes[0].id, 10);

  // Falha determinística
  githubFake.definirFalhaStatusWorkflowRecorrente("Rate limit", 403);
  const resFalha = await githubFake.obterStatusWorkflowRecorrente({
    clientId: "cid",
    privateKey: "pk",
    installationId: "inst",
    repositorio: "aresta-climb/aresta_app",
    arquivoWorkflow: "robo-caotico-diario.yml",
  });
  assertEquals(resFalha.sucesso, false);
  assertEquals(resFalha.statusHttp, 403);

  githubFake.limpar();
  assertEquals(githubFake.consultasStatusWorkflow.length, 0);
});

Deno.test("ClienteGithubAppFake: dispararWorkflowDispatch registra disparos, simula falhas e limpa estado", async () => {
  const githubFake = new ClienteGithubAppFake();
  const resOk = await githubFake.dispararWorkflowDispatch({
    clientId: "cid",
    privateKey: "pk",
    installationId: "inst",
    repositorio: "aresta-climb/aresta_pipelines",
    arquivoWorkflow: "coletar-datalake-estendido.yml",
    ref: "main",
  });
  assertEquals(resOk.sucesso, true);
  assertEquals(resOk.statusHttp, 204);
  assertEquals(githubFake.disparosWorkflow.length, 1);
  assertEquals(githubFake.disparosWorkflow[0].arquivoWorkflow, "coletar-datalake-estendido.yml");

  githubFake.definirFalhaDisparoWorkflow("Permissão actions:write ausente", 403);
  const resFalha = await githubFake.dispararWorkflowDispatch({
    clientId: "cid",
    privateKey: "pk",
    installationId: "inst",
    repositorio: "aresta-climb/aresta_pipelines",
    arquivoWorkflow: "coletar-datalake-estendido.yml",
    ref: "main",
  });
  assertEquals(resFalha.sucesso, false);
  assertEquals(resFalha.statusHttp, 403);
  assertEquals(resFalha.erro, "Permissão actions:write ausente");

  githubFake.definirFalhaDisparoWorkflow(null);
  githubFake.deveFalhar = true;
  const resFalhaGeral = await githubFake.dispararWorkflowDispatch({
    clientId: "cid",
    privateKey: "pk",
    installationId: "inst",
    repositorio: "aresta-climb/aresta_pipelines",
    arquivoWorkflow: "coletar-datalake-estendido.yml",
    ref: "main",
  });
  assertEquals(resFalhaGeral.sucesso, false);
  assertEquals(resFalhaGeral.statusHttp, 503);

  githubFake.limpar();
  assertEquals(githubFake.disparosWorkflow.length, 0);
});
