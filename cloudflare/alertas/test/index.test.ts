// SPDX-License-Identifier: MPL-2.0
// Copyright (C) 2026 Aresta Contributors

import {
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import {
  codificarEstadoConsensoClima,
  type EstadoConsensoClima,
} from "../../../aresta_api/proto/generated/ts/dinamico.ts";
import { RelatorSentryFake } from "../../../supabase/functions/compartilhado/relator_sentry_fake.ts";
import { RelatorSentryCronsFake } from "../../../supabase/functions/compartilhado/sentry_crons_fake.ts";
import { BucketR2LeituraFake } from "./bucket_r2_leitura_fake.ts";
import { ClienteCloudRunJobsFake } from "./cliente_cloud_run_jobs_fake.ts";
import {
  CHAVE_ESTADO_CONSENSO_R2,
  CRON_SMOKE_SEMANAL_CLOUD_RUN,
  SLUG_MONITOR_SMOKE_SEMANAL_CLOUD_RUN,
} from "../src/vigia_workflows_recorrentes.ts";
import {
  ClienteDiscordFake,
  ClienteGithubAppFake,
  ClienteNtfyFake,
  ClienteResendFake,
  ClienteSentryFake,
  ClienteWahaFake,
  FilaRetentativasFake,
} from "./cliente_notificacao_fake.ts";
import {
  EstadoDurableObjectSqlFake,
  NamespaceCoordenadorAlertasFake,
} from "./coordenador_alertas_fake.ts";
import { RepositorioIssuesCoordenadorSql } from "../src/coordenador_alertas_do.ts";
import {
  URL_ICONE_BUGS_PRE_PROD,
  URL_ICONE_COMUNIDADE_PRS,
  URL_ICONE_INCIDENTES_PROD,
} from "../src/icones_alertas_webp.ts";
import { VerificadorLojasPublicacaoFake } from "./verificador_lojas_publicacao_fake.ts";
import worker, {
  AmbienteAlertas,
  assinarHmacSha256Hex,
  ClienteDiscordHttp,
  ClienteGithubAppHttp,
  ClienteNtfyHttp,
  ClienteResendHttp,
  ClienteSentryHttp,
  ClienteWahaHttp,
  CoordenadorAlertasDurableObject,
  FilaRetentativasKv,
  executarCronAlertas,
  processarFilaRetentativas,
  sanitizarEventoProprioSentry,
} from "../src/index.ts";

function criarAmbientePadrao(
  wahaFake?: ClienteWahaFake,
  resendFake?: ClienteResendFake,
  discordFake?: ClienteDiscordFake,
): AmbienteAlertas {
  return {
    DISCORD_WEBHOOK_EMERGENCIAS_URL:
      "https://discord.com/api/webhooks/incidentes-prod/token",
    DISCORD_WEBHOOK_BUGS_URL:
      "https://discord.com/api/webhooks/bugs-pre-prod/token",
    DISCORD_WEBHOOK_COMUNIDADE_URL:
      "https://discord.com/api/webhooks/comunidade-prs/token",
    NTFY_BASE_URL: "https://ntfy.arestaclimb.com",
    NTFY_TOPICO_INCIDENTES_PROD: "incidentes-prod",
    NTFY_TOPICO_BUGS_PRE_PROD: "bugs-pre-prod",
    NTFY_TOPICO_COMUNIDADE_PRS: "comunidade-e-prs",
    WAHA_BASE_URL: "https://waha.arestaclimb.com",
    WAHA_API_KEY: "waha-secret-key",
    WAHA_SESSION: "default",
    WHATSAPP_GRUPO_EMERGENCIAS_ID: "120363000001@g.us",
    WHATSAPP_GRUPO_BUGS_ID: "120363000002@g.us",
    WHATSAPP_GRUPO_COMUNIDADE_ID: "120363000003@g.us",
    SENTRY_WEBHOOK_SECRET: "segredo-sentry-hmac",
    GITHUB_WEBHOOK_SECRET: "segredo-github-hmac",
    RESEND_API_KEY: "re_chave_secreta",
    EMAIL_REMETENTE_ALERTA: "alerta@login.arestaclimb.com",
    EMAIL_DESTINATARIO_FALLBACK: "contato@arestaclimb.com",
    clienteDiscord: discordFake,
    clienteWaha: wahaFake,
    clienteResend: resendFake,
  };
}

Deno.test("alertas-worker: responde a OPTIONS com 204, healthcheck em / e /health com 200, 405 para PUT, 404 para rota desconhecida e sanitiza headers sensiveis no Sentry", async () => {
  const wahaFake = new ClienteWahaFake();
  const resendFake = new ClienteResendFake();
  const env = criarAmbientePadrao(wahaFake, resendFake);

  const resOptions = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", { method: "OPTIONS" }),
    env,
  );
  assertEquals(resOptions.status, 204);

  const resHealth = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/health", { method: "GET" }),
    env,
  );
  assertEquals(resHealth.status, 200);
  assertEquals(resHealth.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assertEquals((await resHealth.json()).servico, "aresta-alertas-worker");

  const resRoot = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/", { method: "GET" }),
    env,
  );
  assertEquals(resRoot.status, 200);
  assertEquals(resRoot.headers.get("X-Robots-Tag"), "noindex, nofollow");

  const resPut = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", { method: "PUT" }),
    env,
  );
  assertEquals(resPut.status, 405);

  const res404 = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/rota-inexistente", { method: "POST" }),
    env,
  );
  assertEquals(res404.status, 404);

  const eventoSanitizado = sanitizarEventoProprioSentry({
    request: {
      headers: {
        authorization: "Bearer segredo",
        cookie: "sessao=1",
        "sentry-hook-signature": "abc",
        "x-hub-signature-256": "sha256=123",
        "user-agent": "Teste",
      },
    },
  });
  assertEquals(eventoSanitizado.request.headers.authorization, undefined);
  assertEquals(eventoSanitizado.request.headers["user-agent"], "Teste");
  assertEquals(sanitizarEventoProprioSentry({}), {});
});

Deno.test("alertas-worker: serve os 3 icones WebP dedicados em /icones/incidentes_prod.webp, /icones/bugs_pre_prod.webp e /icones/comunidade_prs.webp", async () => {
  const env = criarAmbientePadrao();

  for (const caminho of [
    "/icones/incidentes_prod.webp",
    "/icones/bugs_pre_prod.webp",
    "/icones/comunidade_prs.webp",
  ]) {
    const res = await worker.fetch(
      new Request(`https://alertas.arestaclimb.com${caminho}`, { method: "GET" }),
      env,
    );
    assertEquals(res.status, 200);
    assertEquals(res.headers.get("content-type"), "image/webp");
    assertStringIncludes(res.headers.get("cache-control") || "", "immutable");
    const bytes = new Uint8Array(await res.arrayBuffer());
    assertEquals(bytes.length > 4000 && bytes.length < 25000, true);
    assertEquals(new TextDecoder().decode(bytes.slice(0, 4)), "RIFF");
    assertEquals(new TextDecoder().decode(bytes.slice(8, 12)), "WEBP");
  }
});

Deno.test("alertas-worker: rejeita POST /webhook/sentry e POST /webhook/github com assinatura HMAC ausente ou invalida (401)", async () => {
  const wahaFake = new ClienteWahaFake();
  const resendFake = new ClienteResendFake();
  const env = criarAmbientePadrao(wahaFake, resendFake);

  const resSentrySemAssinatura = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      body: JSON.stringify({ action: "triggered" }),
    }),
    env,
  );
  assertEquals(resSentrySemAssinatura.status, 401);

  const resSentryAssinaturaInvalida = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      headers: { "sentry-hook-signature": "assinatura-falsa" },
      body: JSON.stringify({ action: "triggered" }),
    }),
    env,
  );
  assertEquals(resSentryAssinaturaInvalida.status, 401);

  const resGithubAssinaturaInvalida = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: {
        "x-github-event": "issues",
        "x-hub-signature-256": "sha256=invalido",
      },
      body: JSON.stringify({ action: "opened" }),
    }),
    env,
  );
  assertEquals(resGithubAssinaturaInvalida.status, 401);
  assertEquals(wahaFake.mensagensEnviadas.length, 0);
});

Deno.test("alertas-worker: classifica ocorrencias Sentry em DEV, TESTE (simulador e faixas pre-prod das lojas) e PRODUCAO, roteando para os canais e prioridades corretos", async () => {
  const discordFake = new ClienteDiscordFake();
  const ntfyFake = new ClienteNtfyFake();
  const githubFake = new ClienteGithubAppFake();
  const sentryFake = new ClienteSentryFake();
  const lojasFake = new VerificadorLojasPublicacaoFake();
  const resendFake = new ClienteResendFake();

  lojasFake.registrarBuildsProducao("android", "app.escalada.croquis", {
    builds: ["102"],
  });

  const env = criarAmbientePadrao(undefined, resendFake, discordFake);
  env.CANAL_ALERTAS_ATIVO = "discord";
  env.SENTRY_API_TOKEN = "sntrys_token";
  env.ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID = "app-id";
  env.ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY = "key";
  env.ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID = "123";
  env.clienteNtfy = ntfyFake;
  env.clienteGithubApp = githubFake;
  env.clienteSentry = sentryFake;
  env.verificadorLojas = lojasFake;

  // 1. Issue fatal em build -dev -> DEV • FATAL -> Canal 2 (bugs-pre-prod) + ntfy prio 2 (silencioso)
  sentryFake.registrarEventoMaisRecenteIssue("1001", {
    release: "app.escalada.croquis@0.7.1-dev+109",
    level: "fatal",
    environment: "debug",
    tags: [["os.name", "Android"]],
  });
  const payloadDev = JSON.stringify({
    action: "created",
    data: {
      issue: {
        id: "1001",
        title: "FlutterError: setState during build",
        level: "fatal",
        web_url: "https://aresta-climb.sentry.io/issues/1001/",
        project: { slug: "aresta-app" },
      },
    },
  });
  const sigDev = await assinarHmacSha256Hex(env.SENTRY_WEBHOOK_SECRET, payloadDev);
  const resDev = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      headers: { "sentry-hook-signature": sigDev, "sentry-hook-resource": "issue" },
      body: payloadDev,
    }),
    env,
  );
  assertEquals(resDev.status, 200);
  assertEquals(githubFake.issuesCriadas[0].titulo, "⚪ [DEV • FATAL] FlutterError: setState during build");
  assertEquals(githubFake.issuesCriadas[0].labels, [
    "origem:dev",
    "severidade:fatal",
    "prioridade:p2-media",
  ]);
  assertEquals(discordFake.mensagensEnviadas[0].urlWebhook, env.DISCORD_WEBHOOK_BUGS_URL);
  assertEquals(discordFake.mensagensEnviadas[0].avatarUrl, URL_ICONE_BUGS_PRE_PROD);
  assertEquals(ntfyFake.notificacoesEnviadas[0].topico, "bugs-pre-prod");
  assertEquals(ntfyFake.notificacoesEnviadas[0].prioridade, 2);
  assertEquals(ntfyFake.notificacoesEnviadas[0].iconeUrl, URL_ICONE_BUGS_PRE_PROD);

  // 2. Issue em build sem -dev (build 108), mas ainda fora da track production da Play Store -> TESTE • ERRO -> Canal 2 + ntfy prio 3
  sentryFake.registrarEventoMaisRecenteIssue("1002", {
    release: "app.escalada.croquis@0.7.0+108",
    dist: "108",
    level: "error",
    environment: "production",
    tags: [["os.name", "Android"]],
  });
  const payloadTeste = JSON.stringify({
    action: "created",
    data: {
      issue: {
        id: "1002",
        title: "Exception: Falha ao baixar miniatura",
        level: "error",
        web_url: "https://aresta-climb.sentry.io/issues/1002/",
        project: { slug: "aresta-app" },
      },
    },
  });
  const sigTeste = await assinarHmacSha256Hex(env.SENTRY_WEBHOOK_SECRET, payloadTeste);
  const resTeste = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      headers: { "sentry-hook-signature": sigTeste, "sentry-hook-resource": "issue" },
      body: payloadTeste,
    }),
    env,
  );
  assertEquals(resTeste.status, 200);
  assertEquals(githubFake.issuesCriadas[1].titulo, "🟡 [TESTE • ERRO] Exception: Falha ao baixar miniatura");
  assertEquals(discordFake.mensagensEnviadas[1].urlWebhook, env.DISCORD_WEBHOOK_BUGS_URL);
  assertEquals(ntfyFake.notificacoesEnviadas[1].topico, "bugs-pre-prod");
  assertEquals(ntfyFake.notificacoesEnviadas[1].prioridade, 3);

  // 3. Issue em build 102 publicado em Producao, mas rodando em Simulador/Robo de Loja -> limitado a TESTE
  sentryFake.registrarEventoMaisRecenteIssue("1003", {
    release: "app.escalada.croquis@0.6.2+102",
    dist: "102",
    level: "fatal",
    tags: [["os.name", "Android"], ["robo_loja", "true"]],
  });
  const payloadSim = JSON.stringify({
    action: "created",
    data: {
      issue: {
        id: "1003",
        title: "HttpException: Invalid Compact JWS",
        level: "fatal",
        web_url: "https://aresta-climb.sentry.io/issues/1003/",
        project: { slug: "aresta-app" },
      },
    },
  });
  const sigSim = await assinarHmacSha256Hex(env.SENTRY_WEBHOOK_SECRET, payloadSim);
  await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      headers: { "sentry-hook-signature": sigSim, "sentry-hook-resource": "issue" },
      body: payloadSim,
    }),
    env,
  );
  assertEquals(githubFake.issuesCriadas[2].titulo, "🟠 [TESTE • FATAL] HttpException: Invalid Compact JWS");
  assertEquals(discordFake.mensagensEnviadas[2].urlWebhook, env.DISCORD_WEBHOOK_BUGS_URL);
  assertEquals(ntfyFake.notificacoesEnviadas[2].prioridade, 3);

  // 4. Issue nao-fatal em build 102 publicado em Producao em celular real -> PROD • ERRO -> Canal 1 (incidentes-prod) + ntfy prio 4!
  sentryFake.registrarEventoMaisRecenteIssue("1004", {
    release: "app.escalada.croquis@0.6.2+102",
    dist: "102",
    level: "error",
    tags: [["os.name", "Android"]],
    contexts: { device: { simulator: false, model: "moto g34 5G" } },
  });
  const payloadProdErro = JSON.stringify({
    action: "created",
    data: {
      issue: {
        id: "1004",
        title: "SyncService: Falha ao atualizar indice",
        level: "error",
        web_url: "https://aresta-climb.sentry.io/issues/1004/",
        project: { slug: "aresta-app" },
      },
    },
  });
  const sigProdErro = await assinarHmacSha256Hex(env.SENTRY_WEBHOOK_SECRET, payloadProdErro);
  await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      headers: { "sentry-hook-signature": sigProdErro, "sentry-hook-resource": "issue" },
      body: payloadProdErro,
    }),
    env,
  );
  assertEquals(githubFake.issuesCriadas[3].titulo, "🔴 [PROD • ERRO] SyncService: Falha ao atualizar indice");
  assertEquals(discordFake.mensagensEnviadas[3].urlWebhook, env.DISCORD_WEBHOOK_EMERGENCIAS_URL);
  assertEquals(discordFake.mensagensEnviadas[3].avatarUrl, URL_ICONE_INCIDENTES_PROD);
  assertEquals(ntfyFake.notificacoesEnviadas[3].topico, "incidentes-prod");
  assertEquals(ntfyFake.notificacoesEnviadas[3].prioridade, 4);
  assertEquals(ntfyFake.notificacoesEnviadas[3].iconeUrl, URL_ICONE_INCIDENTES_PROD);

  // 5. Spike metric_alert -> Canal 1 (incidentes-prod) + ntfy prio 5
  const corpoSpike = JSON.stringify({
    action: "critical",
    data: {
      description_title: "Spike de erros em aresta-backend (> 30/5min)",
      description_text: "47 eventos nos últimos 5 minutos",
      web_url: "https://aresta-climb.sentry.io/alerts/rules/details/22/",
    },
  });
  const sigSpike = await assinarHmacSha256Hex(env.SENTRY_WEBHOOK_SECRET, corpoSpike);
  await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      headers: { "sentry-hook-signature": sigSpike, "sentry-hook-resource": "metric_alert" },
      body: corpoSpike,
    }),
    env,
  );
  assertEquals(discordFake.mensagensEnviadas[4].urlWebhook, env.DISCORD_WEBHOOK_EMERGENCIAS_URL);
  assertEquals(ntfyFake.notificacoesEnviadas[4].prioridade, 5);
});

Deno.test("alertas-worker: promove monotonicamente issue fechada ou aberta de DEV para PRODUCAO na regressao/recorrencia e nunca rebaixa", async () => {
  const discordFake = new ClienteDiscordFake();
  const ntfyFake = new ClienteNtfyFake();
  const githubFake = new ClienteGithubAppFake();
  const sentryFake = new ClienteSentryFake();
  const resendFake = new ClienteResendFake();

  const env = criarAmbientePadrao(undefined, resendFake, discordFake);
  env.CANAL_ALERTAS_ATIVO = "discord";
  env.SENTRY_API_TOKEN = "sntrys_token";
  env.ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID = "app-id";
  env.ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY = "key";
  env.ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID = "123";
  env.clienteNtfy = ntfyFake;
  env.clienteGithubApp = githubFake;
  env.clienteSentry = sentryFake;

  // 1. Nasce em DEV
  sentryFake.registrarEventoMaisRecenteIssue("5550", {
    release: "aresta-editor@0.6.10-dev",
    level: "error",
  });
  const corpoCreated = JSON.stringify({
    action: "created",
    data: {
      issue: {
        id: "5550",
        title: "KeyError: 'via_esportiva'",
        level: "error",
        web_url: "https://aresta-climb.sentry.io/issues/5550/",
        project: { slug: "aresta-editor" },
      },
    },
  });
  const sig1 = await assinarHmacSha256Hex(env.SENTRY_WEBHOOK_SECRET, corpoCreated);
  await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      headers: { "sentry-hook-signature": sig1, "sentry-hook-resource": "issue" },
      body: corpoCreated,
    }),
    env,
  );
  assertEquals(githubFake.issuesCriadas.length, 1);
  assertEquals(githubFake.issuesCriadas[0].titulo, "⚪ [DEV • ERRO] KeyError: 'via_esportiva'");
  assertEquals(ntfyFake.notificacoesEnviadas[0].topico, "bugs-pre-prod");
  assertEquals(ntfyFake.notificacoesEnviadas[0].prioridade, 2);

  // 2. Resolvida no Sentry -> fecha no GitHub
  const corpoResolved = JSON.stringify({
    action: "resolved",
    data: { issue: { id: "5550" } },
  });
  const sig2 = await assinarHmacSha256Hex(env.SENTRY_WEBHOOK_SECRET, corpoResolved);
  await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      headers: { "sentry-hook-signature": sig2, "sentry-hook-resource": "issue" },
      body: corpoResolved,
    }),
    env,
  );
  assertEquals(githubFake.issuesCriadas[0].estado, "closed");

  // 3. Regride (unresolved) agora em PRODUCAO como FATAL! -> Reabre Issue #1, promove para PROD • FATAL e alerta #incidentes-prod com prio 5!
  sentryFake.registrarEventoMaisRecenteIssue("5550", {
    release: "aresta-editor@0.6.10",
    level: "fatal",
    tags: [["canal", "producao"]],
  });
  const corpoUnresolvedProd = JSON.stringify({
    action: "unresolved",
    data: {
      issue: {
        id: "5550",
        title: "KeyError: 'via_esportiva'",
        level: "fatal",
        web_url: "https://aresta-climb.sentry.io/issues/5550/",
        project: { slug: "aresta-editor" },
      },
    },
  });
  const sig3 = await assinarHmacSha256Hex(env.SENTRY_WEBHOOK_SECRET, corpoUnresolvedProd);
  await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      headers: { "sentry-hook-signature": sig3, "sentry-hook-resource": "issue" },
      body: corpoUnresolvedProd,
    }),
    env,
  );
  assertEquals(githubFake.issuesCriadas.length, 1); // Nao duplicou!
  assertEquals(githubFake.issuesCriadas[0].estado, "open");
  assertEquals(githubFake.issuesCriadas[0].titulo, "🚨 [PROD • FATAL] KeyError: 'via_esportiva'");
  assertEquals(githubFake.issuesCriadas[0].labels, [
    "origem:producao",
    "severidade:fatal",
    "prioridade:p0-critica",
  ]);
  assertEquals(discordFake.mensagensEnviadas[1].urlWebhook, env.DISCORD_WEBHOOK_EMERGENCIAS_URL);
  assertEquals(ntfyFake.notificacoesEnviadas[1].topico, "incidentes-prod");
  assertEquals(ntfyFake.notificacoesEnviadas[1].prioridade, 5);

  // 4. Desenvolvedor reproduz o erro localmente em -dev via event_alert nao-fatal com issue ja aberta em PROD -> NAO rebaixa e ignora spam!
  const corpoEventDev = JSON.stringify({
    action: "triggered",
    data: {
      event: {
        issue_id: "5550",
        title: "KeyError: 'via_esportiva'",
        level: "error",
        release: "aresta-editor@0.6.11-dev",
        url: "https://sentry.io/api/0/projects/aresta-climb/aresta-editor/events/5550/",
        web_url: "https://aresta-climb.sentry.io/issues/5550/",
      },
    },
  });
  const sig4 = await assinarHmacSha256Hex(env.SENTRY_WEBHOOK_SECRET, corpoEventDev);
  const res4 = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      headers: { "sentry-hook-signature": sig4, "sentry-hook-resource": "event_alert" },
      body: corpoEventDev,
    }),
    env,
  );
  assertEquals(res4.status, 200);
  assertEquals(githubFake.issuesCriadas[0].titulo, "🚨 [PROD • FATAL] KeyError: 'via_esportiva'");
  assertEquals(ntfyFake.notificacoesEnviadas.length, 2); // Nao enviou push extra de spam
});

Deno.test("alertas-worker: roteia feedbacks do app, issues manuais e PRs para o 3o canal (comunidade-e-prs) e evita duplicar issues abertas/reabertas pelo bot para o Sentry", async () => {
  const discordFake = new ClienteDiscordFake();
  const ntfyFake = new ClienteNtfyFake();
  const wahaFake = new ClienteWahaFake();
  const sentryFake = new ClienteSentryFake();
  const resendFake = new ClienteResendFake();

  const env = criarAmbientePadrao(wahaFake, resendFake, discordFake);
  env.CANAL_ALERTAS_ATIVO = "ambos";
  env.SENTRY_API_TOKEN = "sntrys_token";
  env.clienteNtfy = ntfyFake;
  env.clienteSentry = sentryFake;

  // 1. Feedback enviado pelo App (criado por aresta-climb-bot SEM link do Sentry) -> Canal 3 (comunidade-e-prs)
  const corpoFeedback = JSON.stringify({
    action: "opened",
    sender: { login: "aresta-climb-bot[bot]", type: "Bot" },
    repository: { full_name: "aresta-climb/aresta_db" },
    issue: {
      number: 55,
      title: "[Croqui | cipo] Grau sugerido 7a",
      html_url: "https://github.com/aresta-climb/aresta_db/issues/55",
      labels: [{ name: "feedback:croqui" }],
      body: "Descrição do feedback comunitário",
    },
  });
  const sigFb = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, corpoFeedback);
  const resFb = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "issues", "x-hub-signature-256": `sha256=${sigFb}` },
      body: corpoFeedback,
    }),
    env,
  );
  assertEquals(resFb.status, 200);
  assertEquals(discordFake.mensagensEnviadas[0].urlWebhook, env.DISCORD_WEBHOOK_COMUNIDADE_URL);
  assertEquals(discordFake.mensagensEnviadas[0].avatarUrl, URL_ICONE_COMUNIDADE_PRS);
  assertEquals(ntfyFake.notificacoesEnviadas[0].topico, "comunidade-e-prs");
  assertEquals(ntfyFake.notificacoesEnviadas[0].prioridade, 3);
  assertEquals(ntfyFake.notificacoesEnviadas[0].iconeUrl, URL_ICONE_COMUNIDADE_PRS);
  assertEquals(wahaFake.mensagensEnviadas[0].chatId, "120363000003@g.us");

  // 2. Pull Request aberto e reaberto -> Canal 3 (comunidade-e-prs)
  for (const acaoPr of ["opened", "reopened"]) {
    const corpoPr = JSON.stringify({
      action: acaoPr,
      repository: { full_name: "aresta-climb/aresta_db" },
      pull_request: {
        number: 88,
        title: "Sugestão: Novo setor em Ouro Preto",
        html_url: "https://github.com/aresta-climb/aresta_db/pull/88",
        user: { login: "colaborador" },
      },
    });
    const sigPr = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, corpoPr);
    await worker.fetch(
      new Request("https://alertas.arestaclimb.com/webhook/github", {
        method: "POST",
        headers: { "x-github-event": "pull_request", "x-hub-signature-256": `sha256=${sigPr}` },
        body: corpoPr,
      }),
      env,
    );
  }
  assertEquals(discordFake.mensagensEnviadas.length, 3);
  assertEquals(discordFake.mensagensEnviadas[1].urlWebhook, env.DISCORD_WEBHOOK_COMUNIDADE_URL);
  assertEquals(discordFake.mensagensEnviadas[2].urlWebhook, env.DISCORD_WEBHOOK_COMUNIDADE_URL);

  // 3. Issue do Sentry aberta ou reaberta automaticamente pelo Aresta Climb Bot -> IGNORADA no /webhook/github para evitar duplicidade!
  for (const acaoBot of ["opened", "reopened"]) {
    const corpoIssueSentryBot = JSON.stringify({
      action: acaoBot,
      sender: { login: "aresta-climb-bot[bot]", type: "Bot" },
      repository: { full_name: "aresta-climb/aresta_app" },
      issue: {
        number: 99,
        title: "🔴 [PROD • ERRO] Falha sync",
        html_url: "https://github.com/aresta-climb/aresta_app/issues/99",
        labels: [{ name: "origem:producao" }, { name: "bug" }],
        body: "Investigação Sentry: https://aresta-climb.sentry.io/issues/1004/",
      },
    });
    const sigBot = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, corpoIssueSentryBot);
    const resIgn = await worker.fetch(
      new Request("https://alertas.arestaclimb.com/webhook/github", {
        method: "POST",
        headers: { "x-github-event": "issues", "x-hub-signature-256": `sha256=${sigBot}` },
        body: corpoIssueSentryBot,
      }),
      env,
    );
    assertEquals((await resIgn.json()).ignorado, true);
  }
  assertEquals(discordFake.mensagensEnviadas.length, 3);

  // 4. Humano reabre manualmente no GitHub uma Issue de PROD, uma de DEV e uma comunitária -> sincroniza Sentry e notifica o canal correto!
  const reaberturasHumanas = [
    {
      labels: ["origem:producao", "severidade:fatal"],
      body: "https://aresta-climb.sentry.io/issues/2001/",
      webhookEsperado: env.DISCORD_WEBHOOK_EMERGENCIAS_URL,
      prioEsperada: 5,
    },
    {
      labels: ["origem:producao", "bug"],
      body: "https://aresta-climb.sentry.io/issues/2002/",
      webhookEsperado: env.DISCORD_WEBHOOK_EMERGENCIAS_URL,
      prioEsperada: 4,
    },
    {
      labels: ["origem:dev", "bug"],
      body: "https://aresta-climb.sentry.io/issues/2003/",
      webhookEsperado: env.DISCORD_WEBHOOK_BUGS_URL,
      prioEsperada: 2,
    },
    {
      labels: ["origem:teste", "bug"],
      body: "https://aresta-climb.sentry.io/issues/2004/",
      webhookEsperado: env.DISCORD_WEBHOOK_BUGS_URL,
      prioEsperada: 3,
    },
    {
      labels: ["enhancement"],
      body: "Sugestão manual sem link sentry",
      webhookEsperado: env.DISCORD_WEBHOOK_COMUNIDADE_URL,
      prioEsperada: 3,
    },
  ];

  for (const caso of reaberturasHumanas) {
    const corpo = JSON.stringify({
      action: "reopened",
      sender: { login: "renato", type: "User" },
      repository: { full_name: "aresta-climb/aresta_app" },
      issue: {
        number: 120,
        title: "Issue reaberta por humano",
        html_url: "https://github.com/aresta-climb/aresta_app/issues/120",
        labels: caso.labels.map((name) => ({ name })),
        body: caso.body,
      },
    });
    const sig = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, corpo);
    await worker.fetch(
      new Request("https://alertas.arestaclimb.com/webhook/github", {
        method: "POST",
        headers: { "x-github-event": "issues", "x-hub-signature-256": `sha256=${sig}` },
        body: corpo,
      }),
      env,
    );
    const ultimaDiscord = discordFake.mensagensEnviadas.at(-1)!;
    const ultimaNtfy = ntfyFake.notificacoesEnviadas.at(-1)!;
    assertEquals(ultimaDiscord.urlWebhook, caso.webhookEsperado);
    assertEquals(ultimaNtfy.prioridade, caso.prioEsperada);
  }
  assertEquals(sentryFake.atualizacoesStatus.length, 4);

  // 5. Humano fecha issue no GitHub -> resolve no Sentry (e bot fechando não gera loop)
  for (const sender of [
    { login: "renato", type: "User" },
    { login: "aresta-climb-bot[bot]", type: "Bot" },
  ]) {
    const corpoClose = JSON.stringify({
      action: "closed",
      sender,
      repository: { full_name: "aresta-climb/aresta_app" },
      issue: {
        number: 120,
        title: "Issue fechada",
        body: "https://aresta-climb.sentry.io/issues/2001/",
      },
    });
    const sigClose = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, corpoClose);
    const resClose = await worker.fetch(
      new Request("https://alertas.arestaclimb.com/webhook/github", {
        method: "POST",
        headers: { "x-github-event": "issues", "x-hub-signature-256": `sha256=${sigClose}` },
        body: corpoClose,
      }),
      env,
    );
    assertEquals(resClose.status, 200);
  }
  assertEquals(sentryFake.atualizacoesStatus.length, 5);
});

Deno.test("alertas-worker: roteia allowlist critica de CI/deploy para incidentes-prod (prio 5) e demais falhas de CI/check_run/status em main/master/v* para bugs-pre-prod silencioso (prio 2)", async () => {
  const discordFake = new ClienteDiscordFake();
  const ntfyFake = new ClienteNtfyFake();
  const githubFake = new ClienteGithubAppFake();
  const resendFake = new ClienteResendFake();

  const env = criarAmbientePadrao(undefined, resendFake, discordFake);
  env.CANAL_ALERTAS_ATIVO = "discord";
  env.ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID = "app-id";
  env.ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY = "key";
  env.ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID = "123";
  env.clienteNtfy = ntfyFake;
  env.clienteGithubApp = githubFake;

  // 1. deploy.yml do aresta_db -> prio 5 em incidentes-prod
  githubFake.definirStepsFalhosWorkflowRun(1002, ["Upload R2"]);
  const corpoDeployDb = JSON.stringify({
    action: "completed",
    repository: { full_name: "aresta-climb/aresta_db" },
    workflow_run: {
      id: 1002,
      name: "Deploy para Cloudflare R2 e D1",
      path: ".github/workflows/deploy.yml",
      head_branch: "main",
      conclusion: "failure",
      html_url: "https://github.com/aresta-climb/aresta_db/actions/runs/1002",
      head_commit: { message: "feat: novos croquis", author: { name: "Renato" } },
    },
  });
  const sig1 = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, corpoDeployDb);
  await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "workflow_run", "x-hub-signature-256": `sha256=${sig1}` },
      body: corpoDeployDb,
    }),
    env,
  );
  assertEquals(discordFake.mensagensEnviadas[0].urlWebhook, env.DISCORD_WEBHOOK_EMERGENCIAS_URL);
  assertEquals(ntfyFake.notificacoesEnviadas[0].topico, "incidentes-prod");
  assertEquals(ntfyFake.notificacoesEnviadas[0].prioridade, 5);

  // 2. pr-db-validator.yml com apenas recusa legitima ([VALIDACAO_PR]) -> ignorado
  githubFake.definirStepsFalhosWorkflowRun(1003, ["[VALIDACAO_PR] Recusa na Validação do Database"]);
  const corpoRecusa = JSON.stringify({
    action: "completed",
    repository: { full_name: "aresta-climb/aresta_db" },
    workflow_run: {
      id: 1003,
      name: "Validador do Database (PR)",
      path: ".github/workflows/pr-db-validator.yml",
      head_branch: "sugestao-1",
      conclusion: "failure",
      html_url: "https://github.com/aresta-climb/aresta_db/actions/runs/1003",
    },
  });
  const sig2 = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, corpoRecusa);
  const resRecusa = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "workflow_run", "x-hub-signature-256": `sha256=${sig2}` },
      body: corpoRecusa,
    }),
    env,
  );
  assertEquals((await resRecusa.json()).ignorado, true);

  // 3. pr-db-validator.yml com erro interno -> prio 5 em incidentes-prod
  githubFake.definirStepsFalhosWorkflowRun(1004, ["Erro Interno no Script de Validação"]);
  const corpoErroPr = JSON.stringify({
    action: "completed",
    repository: { full_name: "aresta-climb/aresta_db" },
    workflow_run: {
      id: 1004,
      name: "Validador do Database (PR)",
      path: ".github/workflows/pr-db-validator.yml",
      head_branch: "sugestao-1",
      conclusion: "failure",
      html_url: "https://github.com/aresta-climb/aresta_db/actions/runs/1004",
    },
  });
  const sig3 = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, corpoErroPr);
  await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "workflow_run", "x-hub-signature-256": `sha256=${sig3}` },
      body: corpoErroPr,
    }),
    env,
  );
  assertEquals(ntfyFake.notificacoesEnviadas[1].topico, "incidentes-prod");
  assertEquals(ntfyFake.notificacoesEnviadas[1].prioridade, 5);

  // 4. Workflow geral em main/v*, check_run Cloudflare e status Vercel -> prio 2 silencioso em bugs-pre-prod
  const corpoWfGeral = JSON.stringify({
    action: "completed",
    repository: { full_name: "aresta-climb/aresta_db" },
    workflow_run: {
      id: 1005,
      name: "Build Editor Linux",
      path: ".github/workflows/build_editor_linux.yml",
      head_branch: "v1.0.0",
      conclusion: "failure",
      html_url: "https://github.com/aresta-climb/aresta_db/actions/runs/1005",
    },
  });
  const sig4 = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, corpoWfGeral);
  await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "workflow_run", "x-hub-signature-256": `sha256=${sig4}` },
      body: corpoWfGeral,
    }),
    env,
  );
  assertEquals(discordFake.mensagensEnviadas[2].urlWebhook, env.DISCORD_WEBHOOK_BUGS_URL);
  assertEquals(ntfyFake.notificacoesEnviadas[2].topico, "bugs-pre-prod");
  assertEquals(ntfyFake.notificacoesEnviadas[2].prioridade, 2);
  assertEquals(
    githubFake.issuesCriadas[2].titulo,
    "🧪 [FALHA DE CI PRÉ-PROD] Build Editor Linux (v1.0.0)",
  );
  assertEquals(githubFake.issuesCriadas[2].labels, ["origem:teste", "bug", "prioridade:p2-media"]);

  const corpoCheckCf = JSON.stringify({
    action: "completed",
    repository: { full_name: "aresta-climb/aresta_backend" },
    check_run: {
      name: "Workers Builds: aresta-previa",
      conclusion: "failure",
      details_url: "https://dash.cloudflare.com/build/1",
      app: { slug: "cloudflare-workers-and-pages" },
      check_suite: { head_branch: "main", head_commit: { message: "deploy", author: { name: "Renato" } } },
    },
  });
  const sig5 = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, corpoCheckCf);
  await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "check_run", "x-hub-signature-256": `sha256=${sig5}` },
      body: corpoCheckCf,
    }),
    env,
  );
  assertEquals(discordFake.mensagensEnviadas[3].urlWebhook, env.DISCORD_WEBHOOK_BUGS_URL);
  assertEquals(ntfyFake.notificacoesEnviadas[3].topico, "bugs-pre-prod");
  assertEquals(ntfyFake.notificacoesEnviadas[3].prioridade, 2);
  assertEquals(
    githubFake.issuesCriadas[3].titulo,
    "🧪 [FALHA DE DEPLOY PRÉ-PROD] Workers Builds: aresta-previa (main)",
  );
  assertEquals(githubFake.issuesCriadas[3].labels, ["origem:teste", "bug", "prioridade:p2-media"]);

  const corpoVercel = JSON.stringify({
    state: "failure",
    context: "Vercel",
    description: "Deployment has failed",
    target_url: "https://vercel.com/dpl/1",
    repository: { full_name: "aresta-climb/umami" },
    branches: [{ name: "master" }],
    commit: { commit: { message: "chore: update", author: { name: "Renato" } } },
  });
  const sig6 = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, corpoVercel);
  await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "status", "x-hub-signature-256": `sha256=${sig6}` },
      body: corpoVercel,
    }),
    env,
  );
  assertEquals(discordFake.mensagensEnviadas[4].urlWebhook, env.DISCORD_WEBHOOK_BUGS_URL);
  assertEquals(ntfyFake.notificacoesEnviadas[4].topico, "bugs-pre-prod");
  assertEquals(ntfyFake.notificacoesEnviadas[4].prioridade, 2);
  assertEquals(
    githubFake.issuesCriadas[4].titulo,
    "🧪 [FALHA DE DEPLOY PRÉ-PROD] Vercel (master)",
  );
  assertEquals(githubFake.issuesCriadas[4].labels, ["origem:teste", "bug", "prioridade:p2-media"]);

  // Ignora workflow com sucesso, branch feature, Dependabot dinamico na main, check_run github-actions, status canceled e ping
  for (const [evento, payload] of [
    ["workflow_run", { action: "completed", workflow_run: { conclusion: "success", head_branch: "main" } }],
    ["workflow_run", { action: "completed", workflow_run: { conclusion: "failure", head_branch: "feat-x" } }],
    [
      "workflow_run",
      {
        action: "completed",
        repository: { full_name: "aresta-climb/arestaclimb.com" },
        workflow_run: {
          name: "npm_and_yarn in /. for qs - Update #1827258989",
          path: "dynamic/dependabot/dependabot-updates",
          event: "dynamic",
          conclusion: "failure",
          head_branch: "main",
        },
      },
    ],
    [
      "workflow_run",
      {
        action: "completed",
        repository: { full_name: "aresta-climb/arestaclimb.com" },
        sender: { login: "dependabot[bot]" },
        workflow_run: {
          name: "Dependabot Updates",
          path: "",
          event: "dynamic",
          actor: { login: "dependabot[bot]" },
          conclusion: "failure",
          head_branch: "main",
        },
      },
    ],
    ["check_run", { action: "completed", check_run: { conclusion: "failure", app: { slug: "github-actions" }, check_suite: { head_branch: "main" } } }],
    ["status", { state: "failure", description: "Canceled", branches: [{ name: "main" }] }],
    ["ping", { zen: "ok" }],
  ] as const) {
    const raw = JSON.stringify(payload);
    const s = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, raw);
    const r = await worker.fetch(
      new Request("https://alertas.arestaclimb.com/webhook/github", {
        method: "POST",
        headers: { "x-github-event": evento, "x-hub-signature-256": `sha256=${s}` },
        body: raw,
      }),
      env,
    );
    assertEquals((await r.json()).ignorado, true);
  }
});

Deno.test("alertas-worker: suporta modos whatsapp/discord, enfileira falhas no KV para os 3 canais, aciona fallback Resend e reprocessa via scheduled", async () => {
  const discordFake = new ClienteDiscordFake();
  const ntfyFake = new ClienteNtfyFake();
  const wahaFake = new ClienteWahaFake();
  const githubFake = new ClienteGithubAppFake();
  const resendFake = new ClienteResendFake();
  const mapaKv = new Map<string, string>();
  const kvSimulado = {
    async put(c: string, v: string): Promise<void> {
      mapaKv.set(c, v);
    },
    async get(c: string): Promise<string | null> {
      return mapaKv.get(c) ?? null;
    },
    async delete(c: string): Promise<void> {
      mapaKv.delete(c);
    },
    async list(op?: { prefix?: string }): Promise<{ keys: Array<{ name: string }> }> {
      const p = op?.prefix ?? "";
      return { keys: Array.from(mapaKv.keys()).filter((k) => k.startsWith(p)).map((name) => ({ name })) };
    },
  };

  const env = criarAmbientePadrao(wahaFake, resendFake, discordFake);
  env.CANAL_ALERTAS_ATIVO = "ambos";
  env.ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID = "app-id";
  env.ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY = "key";
  env.ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID = "123";
  env.FILA_RETENTATIVAS_ALERTAS = kvSimulado;
  env.clienteNtfy = ntfyFake;
  env.clienteGithubApp = githubFake;

  // Outage geral em todos os canais primários (GitHub + Discord + ntfy + WAHA) -> enfileira KV e envia Resend
  githubFake.deveFalhar = true;
  discordFake.deveFalhar = true;
  ntfyFake.deveFalhar = true;
  wahaFake.deveFalhar = true;

  // 1. Sentry DEV • ERRO durante outage
  const corpoSentryDev = JSON.stringify({
    action: "created",
    data: {
      issue: {
        id: "3301",
        title: "Erro dev em outage",
        level: "error",
        web_url: "https://aresta-climb.sentry.io/issues/3301/",
        project: { slug: "aresta-editor" },
      },
      event: { release: "aresta-editor@0.6.10-dev" },
    },
  });
  const sig1 = await assinarHmacSha256Hex(env.SENTRY_WEBHOOK_SECRET, corpoSentryDev);
  const promessas: Promise<unknown>[] = [];
  const res1 = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      headers: { "sentry-hook-signature": sig1, "sentry-hook-resource": "issue" },
      body: corpoSentryDev,
    }),
    env,
    { waitUntil: (p) => promessas.push(p) },
  );
  await Promise.all(promessas);
  assertEquals(res1.status, 200);
  assertEquals((await res1.json()).entregueVia, "resend_fallback");
  assertEquals(resendFake.emailsEnviados.length, 1);

  // 2. PR comunitário durante outage (enfileira Discord comunidade_prs + ntfy) e Spike (enfileira operacional criarIssueEmergencia + Discord incidentes_prod)
  const corpoPr = JSON.stringify({
    action: "opened",
    repository: { full_name: "aresta-climb/aresta_db" },
    pull_request: { number: 1, title: "PR outage", html_url: "https://github.com/aresta-climb/aresta_db/pull/1" },
  });
  const sigPr = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, corpoPr);
  await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "pull_request", "x-hub-signature-256": `sha256=${sigPr}` },
      body: corpoPr,
    }),
    env,
  );

  const corpoSpike = JSON.stringify({
    action: "triggered",
    data: {
      description_title: "Spike outage",
      web_url: "https://aresta-climb.sentry.io/alerts/1/",
      metric_alert: { projects: ["aresta-app"] },
    },
  });
  const sigSpike = await assinarHmacSha256Hex(env.SENTRY_WEBHOOK_SECRET, corpoSpike);
  await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      headers: { "sentry-hook-signature": sigSpike, "sentry-hook-resource": "metric_alert" },
      body: corpoSpike,
    }),
    env,
  );

  const filaKv = new FilaRetentativasKv(kvSimulado);
  assertEquals((await filaKv.listarPendentes()).length, 8);

  // Restaura serviços e aciona worker.scheduled
  githubFake.deveFalhar = false;
  discordFake.deveFalhar = false;
  ntfyFake.deveFalhar = false;
  wahaFake.deveFalhar = false;

  await (worker as any).scheduled(
    { cron: "*/5 * * * *", scheduledTime: Date.now() },
    env,
    { waitUntil: () => {} },
  );
  assertEquals((await filaKv.listarPendentes()).length, 0);
  assertEquals(githubFake.issuesCriadas.length, 2);

  // Modo exclusivamente whatsapp e processarFilaRetentativas sem fila configurada
  await processarFilaRetentativas({
    SENTRY_WEBHOOK_SECRET: "s",
    GITHUB_WEBHOOK_SECRET: "g",
    RESEND_API_KEY: "r",
  });
  env.CANAL_ALERTAS_ATIVO = "whatsapp";
  delete env.NTFY_TOPICO_COMUNIDADE_PRS;
  const resWa = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "pull_request", "x-hub-signature-256": `sha256=${sigPr}` },
      body: corpoPr,
    }),
    env,
  );
  assertEquals((await resWa.json()).entregueVia, "whatsapp_waha");
});

Deno.test("Clientes HTTP reais (Discord, ntfy, WAHA, Resend, Sentry e GitHub App com PKCS#8, labels e High-Water Mark): cumprem contratos HTTP e tratam falhas", async () => {
  // 1. ClienteDiscordHttp, ClienteNtfyHttp, ClienteWahaHttp, ClienteResendHttp e ClienteSentryHttp
  const discordHttp = new ClienteDiscordHttp(async (_u, init) => {
    if (!init?.method || init.method === "GET") {
      return new Response(JSON.stringify({ guild_id: "777" }), { status: 200 });
    }
    return new Response(JSON.stringify({ id: "999", channel_id: "888" }), { status: 200 });
  });
  const resDisc1 = await discordHttp.enviarMensagemWebhook({
    urlWebhook: "https://discord.com/api/webhooks/1/a",
    texto: "@everyone " + "X".repeat(2100),
    avatarUrl: URL_ICONE_INCIDENTES_PROD,
  });
  assertEquals(resDisc1.sucesso, true);
  assertEquals(resDisc1.urlMensagem, "https://discord.com/channels/777/888/999");
  // Segunda chamada usa cache de guild_id e URL já com query
  const resDisc2 = await discordHttp.enviarMensagemWebhook({
    urlWebhook: "https://discord.com/api/webhooks/1/a?thread_id=1",
    texto: "curto",
  });
  assertEquals(resDisc2.sucesso, true);

  assertEquals(
    (await new ClienteDiscordHttp(async () => new Response("err", { status: 429 }))
      .enviarMensagemWebhook({ urlWebhook: "https://discord.com/api/webhooks/1/a?wait=true", texto: "t" }))
      .sucesso,
    false,
  );
  assertEquals(
    (await new ClienteDiscordHttp(async () => {
      throw new Error("rede");
    }).enviarMensagemWebhook({ urlWebhook: "https://discord.com/api/webhooks/1/a", texto: "t" }))
      .statusHttp,
    0,
  );

  const ntfyOk = await new ClienteNtfyHttp(async () => new Response("{}", { status: 200 }))
    .enviarNotificacaoPush({
      urlBase: "https://ntfy.arestaclimb.com/",
      topico: "incidentes-prod",
      titulo: "T",
      mensagem: "M",
      prioridade: 5,
      iconeUrl: URL_ICONE_INCIDENTES_PROD,
      urlClique: "https://github.com/aresta-climb",
      acoes: [{ action: "view", label: "GitHub", url: "https://github.com/aresta-climb" }],
      tokenApi: "tok",
    });
  assertEquals(ntfyOk.sucesso, true);
  assertEquals(
    (await new ClienteNtfyHttp(async () => new Response("err", { status: 500 }))
      .enviarNotificacaoPush({ urlBase: "https://ntfy.sh", topico: "t", titulo: "T", mensagem: "M", prioridade: 2 }))
      .sucesso,
    false,
  );
  assertEquals(
    (await new ClienteNtfyHttp(async () => {
      throw new Error("ntfy down");
    }).enviarNotificacaoPush({ urlBase: "https://ntfy.sh", topico: "t", titulo: "T", mensagem: "M", prioridade: 2 }))
      .statusHttp,
    0,
  );

  assertEquals(
    (await new ClienteWahaHttp(async () => new Response("{}", { status: 200 }))
      .enviarMensagemGrupo({ urlBase: "https://waha.arestaclimb.com/", chaveApi: "k", chatId: "1@g.us", texto: "oi" }))
      .sucesso,
    true,
  );
  assertEquals(
    (await new ClienteWahaHttp(async () => new Response("bad", { status: 502 }))
      .enviarMensagemGrupo({ urlBase: "https://waha.arestaclimb.com", chaveApi: "k", chatId: "1@g.us", texto: "oi" }))
      .sucesso,
    false,
  );
  assertEquals(
    (await new ClienteWahaHttp(async () => {
      throw new Error("waha down");
    }).enviarMensagemGrupo({ urlBase: "https://waha.arestaclimb.com", chaveApi: "k", chatId: "1@g.us", texto: "oi" }))
      .statusHttp,
    0,
  );

  assertEquals(
    (await new ClienteResendHttp(async () => new Response("{}", { status: 200 }))
      .enviarEmailFallback({ chaveApi: "r", remetente: "a@b.com", destinatario: "c@d.com", assunto: "S", texto: "T", motivoFalhaWaha: "M" }))
      .sucesso,
    true,
  );
  assertEquals(
    (await new ClienteResendHttp(async () => {
      throw new Error("resend down");
    }).enviarEmailFallback({ chaveApi: "r", remetente: "a@b.com", destinatario: "c@d.com", assunto: "S", texto: "T", motivoFalhaWaha: "M" }))
      .sucesso,
    false,
  );

  // ClienteSentryHttp: PUT status + GET events/latest
  const sentryHttp = new ClienteSentryHttp(async (input) => {
    const url = String(input);
    if (url.endsWith("/events/latest/")) {
      return new Response(JSON.stringify({ id: "ev1", release: "aresta-editor@0.6.10" }), { status: 200 });
    }
    return new Response(JSON.stringify({ id: "1", status: "resolved" }), { status: 200 });
  });
  assertEquals(
    (await sentryHttp.atualizarStatusIssue({ tokenApi: "t", idIssueSentry: "1", novoStatus: "resolved" })).sucesso,
    true,
  );
  const evLatest = await sentryHttp.obterEventoMaisRecenteIssue({ tokenApi: "t", idIssueSentry: "1" });
  assertEquals(evLatest.sucesso, true);
  assertEquals(evLatest.evento?.release, "aresta-editor@0.6.10");

  const sentryHttpErro = new ClienteSentryHttp(async () => new Response("denied", { status: 403 }));
  assertEquals((await sentryHttpErro.atualizarStatusIssue({ tokenApi: "t", idIssueSentry: "1", novoStatus: "resolved" })).statusHttp, 403);
  assertEquals((await sentryHttpErro.obterEventoMaisRecenteIssue({ tokenApi: "t", idIssueSentry: "1" })).statusHttp, 403);

  const sentryHttpRede = new ClienteSentryHttp(async () => {
    throw new Error("sentry offline");
  });
  assertEquals((await sentryHttpRede.atualizarStatusIssue({ tokenApi: "t", idIssueSentry: "1", novoStatus: "resolved" })).statusHttp, 0);
  assertEquals((await sentryHttpRede.obterEventoMaisRecenteIssue({ tokenApi: "t", idIssueSentry: "1" })).statusHttp, 0);

  // 2. ClienteGithubAppHttp: RSA real + sincronizacao de paleta de labels (201 + 422->PATCH) + registrarOuPromoverIssueSentry (criacao e promocao) + criarIssueEmergencia + sync + jobs
  const parRsa = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const pkcs8Bytes = new Uint8Array(await crypto.subtle.exportKey("pkcs8", parRsa.privateKey));
  let bin = "";
  for (let i = 0; i < pkcs8Bytes.length; i++) bin += String.fromCharCode(pkcs8Bytes[i]);
  const pemPkcs8 = `-----BEGIN PRIVATE KEY-----\n${btoa(bin)}\n-----END PRIVATE KEY-----`;

  let issueCriadaNoMock: any = null;
  let patchesLabels = 0;
  const githubHttp = new ClienteGithubAppHttp(async (input, init) => {
    const url = String(input);
    const metodo = init?.method || "GET";
    if (url.endsWith("/access_tokens")) {
      return new Response(JSON.stringify({ token: "ghs_tok" }), { status: 201 });
    }
    if (url.endsWith("/labels") && metodo === "POST") {
      const body = JSON.parse(String(init?.body));
      if (body.name === "bug") {
        return new Response(JSON.stringify({ message: "Validation Failed" }), { status: 422 });
      }
      return new Response(JSON.stringify({ name: body.name }), { status: 201 });
    }
    if (url.includes("/labels/") && metodo === "PATCH") {
      patchesLabels++;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    if (url.includes("/search/issues")) {
      return new Response(
        JSON.stringify({ items: issueCriadaNoMock ? [issueCriadaNoMock] : [] }),
        { status: 200 },
      );
    }
    if (url.includes("/issues?state=all")) {
      return new Response(
        JSON.stringify(issueCriadaNoMock ? [issueCriadaNoMock] : []),
        { status: 200 },
      );
    }
    if (url.endsWith("/repos/aresta-climb/aresta_app/issues") && metodo === "POST") {
      const body = JSON.parse(String(init?.body));
      issueCriadaNoMock = {
        number: 42,
        title: body.title,
        state: "closed",
        labels: body.labels.map((name: string) => ({ name })),
        html_url: "https://github.com/aresta-climb/aresta_app/issues/42",
        repository_url: "https://api.github.com/repos/aresta-climb/aresta_app",
      };
      return new Response(JSON.stringify(issueCriadaNoMock), { status: 201 });
    }
    if (url.endsWith("/issues/42") && metodo === "PATCH") {
      const body = JSON.parse(String(init?.body));
      issueCriadaNoMock = {
        ...issueCriadaNoMock,
        state: body.state ?? issueCriadaNoMock.state,
        title: body.title ?? issueCriadaNoMock.title,
        labels: (body.labels ?? []).map((name: string) => ({ name })),
      };
      return new Response(JSON.stringify(issueCriadaNoMock), { status: 200 });
    }
    if (url.endsWith("/issues/42/comments") && metodo === "POST") {
      return new Response(JSON.stringify({ id: 1 }), { status: 201 });
    }
    if (url.includes("/issues?state=open")) {
      return new Response(
        JSON.stringify([{ number: 42, title: "🚨 [FALHA] CI", html_url: "https://github.com/aresta-climb/aresta_app/issues/42" }]),
        { status: 200 },
      );
    }
    if (url.endsWith("/actions/runs/900/jobs")) {
      return new Response(
        JSON.stringify({ jobs: [{ steps: [{ name: "Run Validator", conclusion: "failure" }] }] }),
        { status: 200 },
      );
    }
    return new Response("not found", { status: 404 });
  });

  const { classificarOcorrenciaSentry } = await import("../src/classificador_ambiente_sentry.ts");
  const clsDev = await classificarOcorrenciaSentry({
    issue: { id: "9191", title: "Erro HTTP", level: "error", project: { slug: "aresta-app" } },
    evento: { release: "app.escalada.croquis@0.7.1-dev+109" },
  });
  const rCreate = await githubHttp.registrarOuPromoverIssueSentry({
    clientId: "Iv1.1",
    privateKey: pemPkcs8,
    installationId: "1",
    classificacao: clsDev,
  });
  assertEquals(rCreate.sucesso, true);
  assertEquals(rCreate.acaoRealizada, "criada");
  assertEquals(patchesLabels, 1);

  const clsProd = await classificarOcorrenciaSentry({
    issue: { id: "9191", title: "Erro HTTP", level: "fatal", project: { slug: "aresta-app" } },
    evento: { release: "app.escalada.croquis@0.7.0+108" },
  });
  const rPromote = await githubHttp.registrarOuPromoverIssueSentry({
    clientId: "Iv1.1",
    privateKey: pemPkcs8,
    installationId: "1",
    classificacao: clsProd,
  });
  assertEquals(rPromote.sucesso, true);
  assertEquals(rPromote.acaoRealizada, "reaberta_e_promovida");
  assertEquals(rPromote.tituloFinal, "🚨 [PROD • FATAL] Erro HTTP");
  assertEquals(patchesLabels, 1); // Cache de paleta por repositório evitou ressincronização!

  const rDupOperacional = await githubHttp.criarIssueEmergencia({
    clientId: "Iv1.1",
    privateKey: pemPkcs8,
    installationId: "1",
    repositorio: "aresta-climb/aresta_app",
    titulo: "🚨 [FALHA] CI",
    corpo: "Detalhe",
    labels: ["emergencia"],
  });
  assertEquals(rDupOperacional.comentarioAdicionado, true);

  const rSync = await githubHttp.sincronizarEstadoIssuePorIdSentry({
    clientId: "Iv1.1",
    privateKey: pemPkcs8,
    installationId: "1",
    idIssueSentry: "9191",
    novoEstado: "closed",
  });
  assertEquals(rSync.issuesAtualizadas, 1);

  const rJobs = await githubHttp.obterStepsFalhosWorkflowRun({
    clientId: "Iv1.1",
    privateKey: pemPkcs8,
    installationId: "1",
    repositorio: "aresta-climb/aresta_app",
    runId: 900,
  });
  assertEquals(rJobs.nomesStepsFalhos, ["Run Validator"]);

  // 3. Cobertura integral de PKCS#1 (BEGIN RSA PRIVATE KEY), falhas HTTP do GitHub/Discord e cenarios de borda do Worker
  // Extrai o OctetString PKCS#1 interno do DER PKCS#8 (offset 26 em chaves RSA-2048 padrao) para testar envolverPkcs1EmPkcs8 real
  let idxOctet = 0;
  for (let i = 0; i < pkcs8Bytes.length - 4; i++) {
    if (pkcs8Bytes[i] === 0x04 && pkcs8Bytes[i + 1] === 0x82 && pkcs8Bytes[i + 4] === 0x30) {
      idxOctet = i + 4;
      break;
    }
  }
  const pkcs1Bytes = pkcs8Bytes.slice(idxOctet);
  let binPkcs1 = "";
  for (let i = 0; i < pkcs1Bytes.length; i++) binPkcs1 += String.fromCharCode(pkcs1Bytes[i]);
  const pemPkcs1 = `-----BEGIN RSA PRIVATE KEY-----\n${btoa(binPkcs1)}\n-----END RSA PRIVATE KEY-----`;

  // Testa PKCS#1 + criacao inedita em criarIssueEmergencia + sync no mesmo estado (continue) + guild_id ausente no Discord
  const discordSemGuild = new ClienteDiscordHttp(async (_u, init) => {
    if (!init?.method || init.method === "GET") {
      return new Response(JSON.stringify({}), { status: 200 });
    }
    return new Response(JSON.stringify({ id: "1", channel_id: "2" }), { status: 200 });
  });
  const resSemGuild = await discordSemGuild.enviarMensagemWebhook({
    urlWebhook: "https://discord.com/api/webhooks/9/z",
    texto: "sem guild",
  });
  assertEquals(resSemGuild.sucesso, true);
  assertEquals(resSemGuild.urlMensagem, undefined);

  const ghPkcs1 = new ClienteGithubAppHttp(async (input, init) => {
    const url = String(input);
    const m = init?.method || "GET";
    if (url.endsWith("/access_tokens")) return new Response(JSON.stringify({ token: "tok" }), { status: 201 });
    if (url.includes("/issues?state=open")) return new Response(JSON.stringify([]), { status: 200 });
    if (url.endsWith("/issues") && m === "POST") {
      return new Response(JSON.stringify({ number: 1, html_url: "https://github.com/aresta-climb/aresta_app/issues/1" }), { status: 201 });
    }
    if (url.includes("/search/issues")) {
      return new Response(
        JSON.stringify({
          items: [{ number: 1, state: "closed", title: "🔴 [PROD • ERRO] X", labels: ["origem:producao"], repository_url: "https://api.github.com/repos/aresta-climb/aresta_app" }],
        }),
        { status: 200 },
      );
    }
    return new Response("{}", { status: 200 });
  });
  const resNovaOp = await ghPkcs1.criarIssueEmergencia({
    clientId: "Iv1.1",
    privateKey: pemPkcs1,
    installationId: "1",
    repositorio: "aresta-climb/aresta_app",
    titulo: "🚨 [FALHA] Nova",
    corpo: "Corpo",
    labels: ["emergencia"],
  });
  assertEquals(resNovaOp.sucesso, true);
  assertEquals(resNovaOp.comentarioAdicionado, false);

  const resSyncMesmoEstado = await ghPkcs1.sincronizarEstadoIssuePorIdSentry({
    clientId: "Iv1.1",
    privateKey: pemPkcs1,
    installationId: "1",
    idIssueSentry: "1",
    novoEstado: "closed",
  });
  assertEquals(resSyncMesmoEstado.issuesAtualizadas, 0);

  // Falha de token (/access_tokens 401) -> aciona catch de todos os 4 metodos de ClienteGithubAppHttp
  const ghFalhaToken = new ClienteGithubAppHttp(async () => new Response("bad jwt", { status: 401 }));
  assertEquals((await ghFalhaToken.criarIssueEmergencia({ clientId: "c", privateKey: pemPkcs8, installationId: "1", repositorio: "r/a", titulo: "t", corpo: "c", labels: [] })).statusHttp, 0);
  assertEquals((await ghFalhaToken.registrarOuPromoverIssueSentry({ clientId: "c", privateKey: pemPkcs8, installationId: "1", classificacao: clsDev })).statusHttp, 0);
  assertEquals((await ghFalhaToken.sincronizarEstadoIssuePorIdSentry({ clientId: "c", privateKey: pemPkcs8, installationId: "1", idIssueSentry: "1", novoEstado: "closed" })).statusHttp, 0);
  assertEquals((await ghFalhaToken.obterStepsFalhosWorkflowRun({ clientId: "c", privateKey: pemPkcs8, installationId: "1", repositorio: "r/a", runId: 1 })).statusHttp, 0);

  // Falhas HTTP granulares em cada endpoint do GitHub (list, post issue, comment, search, patch, jobs)
  for (const etapaFalha of ["list", "comment_op", "post_op", "search", "post_sentry", "patch_sentry", "comment_sentry", "jobs"] as const) {
    const ghErroEtapa = new ClienteGithubAppHttp(async (input, init) => {
      const url = String(input);
      const m = init?.method || "GET";
      if (url.endsWith("/access_tokens")) return new Response(JSON.stringify({ token: "tok" }), { status: 201 });
      if (url.endsWith("/labels")) return new Response("{}", { status: 201 });
      if (url.includes("/issues?state=open")) {
        if (etapaFalha === "list") return new Response("err", { status: 500 });
        if (etapaFalha === "comment_op") return new Response(JSON.stringify([{ number: 7, title: "T" }]), { status: 200 });
        return new Response("[]", { status: 200 });
      }
      if (url.includes("/issues?state=all")) {
        return new Response("[]", { status: 200 });
      }
      if (url.includes("/search/issues")) {
        if (etapaFalha === "search") return new Response("err", { status: 500 });
        if (etapaFalha === "post_sentry") return new Response(JSON.stringify({ items: [] }), { status: 200 });
        return new Response(
          JSON.stringify({ items: [{ number: 7, state: "closed", title: "⚪ [DEV • ERRO] T", labels: ["origem:dev"], repository_url: "https://api.github.com/repos/aresta-climb/aresta_app" }] }),
          { status: 200 },
        );
      }
      if (url.endsWith("/issues") && m === "POST") {
        if (etapaFalha === "post_op" || etapaFalha === "post_sentry") return new Response("err", { status: 500 });
        return new Response(JSON.stringify({ number: 7 }), { status: 201 });
      }
      if (url.endsWith("/issues/7") && m === "PATCH") {
        if (etapaFalha === "patch_sentry") return new Response("err", { status: 500 });
        return new Response("{}", { status: 200 });
      }
      if (url.endsWith("/comments") && m === "POST") {
        if (etapaFalha === "comment_op" || etapaFalha === "comment_sentry") return new Response("err", { status: 500 });
        return new Response("{}", { status: 201 });
      }
      if (url.includes("/jobs")) return new Response("err", { status: 500 });
      return new Response("{}", { status: 200 });
    });

    if (etapaFalha === "list" || etapaFalha === "comment_op" || etapaFalha === "post_op") {
      assertEquals((await ghErroEtapa.criarIssueEmergencia({ clientId: "c", privateKey: pemPkcs8, installationId: "1", repositorio: "aresta-climb/aresta_app", titulo: "T", corpo: "C", labels: [] })).sucesso, false);
    } else if (etapaFalha === "search") {
      assertEquals((await ghErroEtapa.registrarOuPromoverIssueSentry({ clientId: "c", privateKey: pemPkcs8, installationId: "1", classificacao: clsProd })).sucesso, false);
      assertEquals((await ghErroEtapa.sincronizarEstadoIssuePorIdSentry({ clientId: "c", privateKey: pemPkcs8, installationId: "1", idIssueSentry: "1", novoEstado: "closed" })).sucesso, false);
    } else if (etapaFalha === "jobs") {
      assertEquals((await ghErroEtapa.obterStepsFalhosWorkflowRun({ clientId: "c", privateKey: pemPkcs8, installationId: "1", repositorio: "aresta-climb/aresta_app", runId: 1 })).sucesso, false);
    } else {
      assertEquals((await ghErroEtapa.registrarOuPromoverIssueSentry({ clientId: "c", privateKey: pemPkcs8, installationId: "1", classificacao: clsProd })).sucesso, false);
    }
  }

  // Cenarios de borda no roteador HTTP: resolved sem id, acao assigned ignorada, event_alert nao-fatal que promove issue aberta, filaRetentativas direta e construtores default
  const filaMemoria = new FilaRetentativasFake();
  const githubFakeBorda = new ClienteGithubAppFake();
  const discordFakeBorda = new ClienteDiscordFake();
  const envBorda = criarAmbientePadrao(undefined, new ClienteResendFake(), discordFakeBorda);
  envBorda.CANAL_ALERTAS_ATIVO = "discord";
  envBorda.ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID = "id";
  envBorda.ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY = pemPkcs8;
  envBorda.ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID = "1";
  envBorda.APPSTORE_APP_IDS_JSON = JSON.stringify({ "app.escalada.croquis": "123" });
  envBorda.ANDROID_PLAY_STORE_CONFIG_JSON_VIEW_ONLY = JSON.stringify({
    client_email: "leitor@aresta.iam.gserviceaccount.com",
    private_key: pemPkcs8,
  });
  const kvMemoriaBorda = new Map<string, string>([
    [
      "loja:producao:android:app.escalada.croquis",
      JSON.stringify({ builds: ["999"], versoes: [] }),
    ],
  ]);
  envBorda.FILA_RETENTATIVAS_ALERTAS = {
    async get(chave: string) {
      return kvMemoriaBorda.get(chave) ?? null;
    },
    async put(chave: string, valor: string) {
      kvMemoriaBorda.set(chave, valor);
    },
    async delete(chave: string) {
      kvMemoriaBorda.delete(chave);
    },
    async list() {
      return { keys: [] };
    },
  };
  envBorda.filaRetentativas = filaMemoria;
  envBorda.clienteGithubApp = githubFakeBorda;
  envBorda.clienteNtfy = new ClienteNtfyFake();

  // Android build 100 fora da track production (cache KV [999]) usando ANDROID_PLAY_STORE_CONFIG_JSON_VIEW_ONLY -> TESTE
  const rawAndroidPreProd = JSON.stringify({
    action: "created",
    data: {
      issue: { id: "8799", title: "Bug faixa interna Android", level: "error", project: { slug: "aresta-app" } },
      event: {
        release: "app.escalada.croquis@0.7.2+100",
        dist: "100",
        environment: "production",
        tags: [["os.name", "Android"]],
      },
    },
  });
  const sAndroidPreProd = await assinarHmacSha256Hex(envBorda.SENTRY_WEBHOOK_SECRET, rawAndroidPreProd);
  await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      headers: { "sentry-hook-signature": sAndroidPreProd, "sentry-hook-resource": "issue" },
      body: rawAndroidPreProd,
    }),
    envBorda,
  );
  assertEquals(githubFakeBorda.issuesCriadas[0].titulo, "🟡 [TESTE • ERRO] Bug faixa interna Android");

  // resolved sem idIssueSentry -> ignorado
  for (const payloadIgn of [
    { action: "resolved", data: {} },
    { action: "assigned", data: { issue: { id: "1" } } },
  ]) {
    const raw = JSON.stringify(payloadIgn);
    const s = await assinarHmacSha256Hex(envBorda.SENTRY_WEBHOOK_SECRET, raw);
    const r = await worker.fetch(
      new Request("https://alertas.arestaclimb.com/webhook/sentry", {
        method: "POST",
        headers: { "sentry-hook-signature": s, "sentry-hook-resource": "issue" },
        body: raw,
      }),
      envBorda,
    );
    assertEquals((await r.json()).ignorado, true);
  }

  // Cria issue em DEV e promove via event_alert nao-fatal em PROD!
  const rawDev = JSON.stringify({
    action: "created",
    data: {
      issue: { id: "8800", title: "Bug escalavel", level: "error", project: { slug: "aresta-editor" } },
      event: { release: "aresta-editor@0.6.10-dev" },
    },
  });
  const sDev = await assinarHmacSha256Hex(envBorda.SENTRY_WEBHOOK_SECRET, rawDev);
  await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      headers: { "sentry-hook-signature": sDev, "sentry-hook-resource": "issue" },
      body: rawDev,
    }),
    envBorda,
  );

  const rawEventProdErro = JSON.stringify({
    action: "triggered",
    data: {
      event: {
        issue_id: "8800",
        title: "Bug escalavel",
        level: "error",
        release: "aresta-editor@0.6.10",
        url: "https://sentry.io/api/0/projects/aresta-climb/aresta-editor/events/8800/",
        web_url: "https://aresta-climb.sentry.io/issues/8800/",
        tags: [["canal", "producao"]],
      },
    },
  });
  const sEvProd = await assinarHmacSha256Hex(envBorda.SENTRY_WEBHOOK_SECRET, rawEventProdErro);
  const resEvProd = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      headers: { "sentry-hook-signature": sEvProd, "sentry-hook-resource": "event_alert" },
      body: rawEventProdErro,
    }),
    envBorda,
  );
  assertEquals(resEvProd.status, 200);
  assertEquals(githubFakeBorda.issuesCriadas[1].titulo, "🔴 [PROD • ERRO] Bug escalavel");
  assertEquals(discordFakeBorda.mensagensEnviadas.at(-1)?.urlWebhook, envBorda.DISCORD_WEBHOOK_EMERGENCIAS_URL);

  // Issue aberta no GitHub sem campo labels e instancia default de ClienteGithubAppHttp via globalThis.fetch isolado
  const rawSemLabels = JSON.stringify({
    action: "opened",
    repository: { full_name: "aresta-climb/aresta_db" },
    issue: { number: 3, title: "Dúvida comunitária", html_url: "https://github.com/aresta-climb/aresta_db/issues/3" },
  });
  const sSemLabels = await assinarHmacSha256Hex(envBorda.GITHUB_WEBHOOK_SECRET, rawSemLabels);
  await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "issues", "x-hub-signature-256": `sha256=${sSemLabels}` },
      body: rawSemLabels,
    }),
    envBorda,
  );
  assertEquals(discordFakeBorda.mensagensEnviadas.at(-1)?.urlWebhook, envBorda.DISCORD_WEBHOOK_COMUNIDADE_URL);

  const fetchDeterministico: typeof fetch = () =>
    Promise.resolve(new Response(JSON.stringify({ token: "t", items: [] }), { status: 200 }));
  const envRealDefault: AmbienteAlertas = {
    SENTRY_WEBHOOK_SECRET: "seg",
    GITHUB_WEBHOOK_SECRET: "gh",
    RESEND_API_KEY: "re",
    ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID: "Iv1.1",
    ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY: pemPkcs8,
    ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID: "1",
    fetchFn: fetchDeterministico,
  };
  const rawClose = JSON.stringify({ action: "resolved", data: { issue: { id: "99" } } });
  const sigClose = await assinarHmacSha256Hex("seg", rawClose);
  const resDef = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      headers: { "sentry-hook-signature": sigClose, "sentry-hook-resource": "issue" },
      body: rawClose,
    }),
    envRealDefault,
  );
  assertEquals(resDef.status, 200);
});

Deno.test("alertas-worker: ignora recusa legitima de governanca PEA em PR do aresta_db e fecha automaticamente alertas de CI/Deploy quando main volta a passar", async () => {
  const discordFake = new ClienteDiscordFake();
  const ntfyFake = new ClienteNtfyFake();
  const githubFake = new ClienteGithubAppFake();

  const env: AmbienteAlertas = {
    DISCORD_WEBHOOK_EMERGENCIAS_URL: "https://discord.com/api/webhooks/1/emerg",
    DISCORD_WEBHOOK_BUGS_URL: "https://discord.com/api/webhooks/2/bugs",
    NTFY_TOPICO_INCIDENTES_PROD: "aresta-prod",
    NTFY_TOPICO_BUGS_PRE_PROD: "bugs-pre-prod",
    SENTRY_WEBHOOK_SECRET: "seg-sentry",
    GITHUB_WEBHOOK_SECRET: "seg-github",
    RESEND_API_KEY: "re_key",
    ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID: "Iv1.1",
    ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY: "pk",
    ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID: "1",
    clienteDiscord: discordFake,
    clienteNtfy: ntfyFake,
    clienteGithubApp: githubFake,
  };

  // 1. Falha exclusiva na etapa "[VALIDACAO_PR] Validar Declaração no Corpo do Pull Request" em PR do aresta_db deve ser ignorada (sem P0!)
  githubFake.definirStepsFalhosWorkflowRun(49127695703, [
    "[VALIDACAO_PR] Validar Declaração no Corpo do Pull Request",
  ]);
  const rawPrPea = JSON.stringify({
    action: "completed",
    repository: { full_name: "aresta-climb/aresta_db" },
    workflow_run: {
      id: 49127695703,
      name: "Validador de Código (Unit Tests)",
      path: ".github/workflows/pr-code-validator.yml",
      head_branch: "feat/teste-pea",
      conclusion: "failure",
      html_url: "https://github.com/aresta-climb/aresta_db/actions/runs/49127695703",
    },
  });
  const sigPea = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, rawPrPea);
  const resPea = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "workflow_run", "x-hub-signature-256": `sha256=${sigPea}` },
      body: rawPrPea,
    }),
    env,
  );
  assertEquals((await resPea.json()).ignorado, true);
  assertEquals(githubFake.issuesCriadas.length, 0);

  // 2. Abre issue de falha de CI na main e depois fecha automaticamente quando workflow_run volta a success
  const rawCiFail = JSON.stringify({
    action: "completed",
    repository: { full_name: "aresta-climb/aresta_backend" },
    workflow_run: {
      id: 1001,
      name: "Deploy Supabase Functions & Migrations",
      path: ".github/workflows/deploy-functions.yml",
      head_branch: "main",
      conclusion: "failure",
      html_url: "https://github.com/aresta-climb/aresta_backend/actions/runs/1001",
    },
  });
  const sigCiFail = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, rawCiFail);
  await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "workflow_run", "x-hub-signature-256": `sha256=${sigCiFail}` },
      body: rawCiFail,
    }),
    env,
  );
  assertEquals(githubFake.issuesCriadas.length, 1);
  assertEquals(githubFake.issuesCriadas[0].estado, "open");

  const rawCiOk = JSON.stringify({
    action: "completed",
    repository: { full_name: "aresta-climb/aresta_backend" },
    workflow_run: {
      id: 1002,
      name: "Deploy Supabase Functions & Migrations",
      path: ".github/workflows/deploy-functions.yml",
      head_branch: "main",
      conclusion: "success",
      html_url: "https://github.com/aresta-climb/aresta_backend/actions/runs/1002",
    },
  });
  const sigCiOk = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, rawCiOk);
  const resCiOk = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "workflow_run", "x-hub-signature-256": `sha256=${sigCiOk}` },
      body: rawCiOk,
    }),
    env,
  );
  const bodyCiOk = await resCiOk.json();
  assertEquals(bodyCiOk.issuesFechadas, 1);
  assertEquals(githubFake.issuesCriadas[0].estado, "closed");

  // 3. Mesmo ciclo para check_run externo (Cloudflare Workers Builds / Pages) na main
  const rawCfFail = JSON.stringify({
    action: "completed",
    repository: { full_name: "aresta-climb/arestaclimb.com" },
    check_run: {
      name: "Cloudflare Pages",
      conclusion: "failure",
      details_url: "https://dash.cloudflare.com/build/fail",
      app: { slug: "cloudflare-pages" },
      check_suite: { head_branch: "main" },
    },
  });
  const sigCfFail = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, rawCfFail);
  await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "check_run", "x-hub-signature-256": `sha256=${sigCfFail}` },
      body: rawCfFail,
    }),
    env,
  );
  assertEquals(githubFake.issuesCriadas.length, 2);
  assertEquals(githubFake.issuesCriadas[1].estado, "open");

  const rawCfOk = JSON.stringify({
    action: "completed",
    repository: { full_name: "aresta-climb/arestaclimb.com" },
    check_run: {
      name: "Cloudflare Pages",
      conclusion: "success",
      details_url: "https://dash.cloudflare.com/build/ok",
      app: { slug: "cloudflare-pages" },
      check_suite: { head_branch: "main" },
    },
  });
  const sigCfOk = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, rawCfOk);
  const resCfOk = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "check_run", "x-hub-signature-256": `sha256=${sigCfOk}` },
      body: rawCfOk,
    }),
    env,
  );
  const bodyCfOk = await resCfOk.json();
  assertEquals(bodyCfOk.issuesFechadas, 1);
  assertEquals(githubFake.issuesCriadas[1].estado, "closed");
});

Deno.test("ClienteGithubAppHttp: deduplica issue Sentry mesmo com atraso da Search API via KV e listagem recente consistente", async () => {
  const parRsa = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const pkcs8Bytes = new Uint8Array(await crypto.subtle.exportKey("pkcs8", parRsa.privateKey));
  let bin = "";
  for (let i = 0; i < pkcs8Bytes.length; i++) bin += String.fromCharCode(pkcs8Bytes[i]);
  const pemPkcs8 = `-----BEGIN PRIVATE KEY-----\n${btoa(bin)}\n-----END PRIVATE KEY-----`;

  let postCriacoes = 0;
  let comentarios = 0;
  const issuesRecentes: Array<Record<string, any>> = [];
  const repoSql = new RepositorioIssuesCoordenadorSql(new EstadoDurableObjectSqlFake().storage.sql);

  const githubHttp = new ClienteGithubAppHttp(async (input, init) => {
    const url = String(input);
    const metodo = init?.method || "GET";
    if (url.endsWith("/access_tokens")) {
      return new Response(JSON.stringify({ token: "ghs_tok" }), { status: 201 });
    }
    if (url.endsWith("/labels") && metodo === "POST") {
      return new Response(JSON.stringify({ ok: true }), { status: 201 });
    }
    // Simula atraso de indexação da Search API do GitHub (sempre retorna vazio!)
    if (url.includes("/search/issues")) {
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }
    if (url.includes("/issues?state=all")) {
      return new Response(JSON.stringify(issuesRecentes), { status: 200 });
    }
    if (url.endsWith("/repos/aresta-climb/aresta_app/issues") && metodo === "POST") {
      postCriacoes++;
      const body = JSON.parse(String(init?.body));
      const nova = {
        number: 62,
        title: body.title,
        body: body.body,
        state: "open",
        labels: body.labels.map((name: string) => ({ name })),
        html_url: "https://github.com/aresta-climb/aresta_app/issues/62",
      };
      issuesRecentes.push(nova);
      return new Response(JSON.stringify(nova), { status: 201 });
    }
    if (url.endsWith("/repos/aresta-climb/aresta_app/issues/62") && metodo === "GET") {
      return new Response(JSON.stringify(issuesRecentes[0]), { status: 200 });
    }
    if (url.endsWith("/issues/62/comments") && metodo === "POST") {
      comentarios++;
      return new Response(JSON.stringify({ id: comentarios }), { status: 201 });
    }
    return new Response("not found", { status: 404 });
  });

  const { classificarOcorrenciaSentry } = await import("../src/classificador_ambiente_sentry.ts");
  const cls = await classificarOcorrenciaSentry({
    issue: { id: "7901294909", title: "Falha croqui", level: "fatal", project: { slug: "aresta-app" } },
    evento: { release: { version: "app.escalada.croquis@0.6.2+102" }, environment: "production" },
  });

  // 1a chamada (issue.created) -> cria #62 e grava no SQLite fortemente consistente do DO
  const r1 = await githubHttp.registrarOuPromoverIssueSentry({
    clientId: "Iv1.1",
    privateKey: pemPkcs8,
    installationId: "1",
    classificacao: cls,
    repositorioIssuesCoordenador: repoSql,
  });
  assertEquals(r1.acaoRealizada, "criada");
  assertEquals(postCriacoes, 1);
  assertEquals(repoSql.obter("sentry:aresta-climb/aresta_app:7901294909")?.numeroIssue, 62);

  // 2a chamada (event_alert.triggered) com Search API vazia -> resolve via SQLite sem duplicar!
  const r2 = await githubHttp.registrarOuPromoverIssueSentry({
    clientId: "Iv1.1",
    privateKey: pemPkcs8,
    installationId: "1",
    classificacao: cls,
    repositorioIssuesCoordenador: repoSql,
  });
  assertEquals(r2.acaoRealizada, "comentada_aberta");
  assertEquals(r2.numeroIssue, 62);
  assertEquals(postCriacoes, 1);

  // 3a chamada sem registro SQLite e Search API ainda vazia -> resolve via listagem recente consistente (?state=all)!
  const r3 = await githubHttp.registrarOuPromoverIssueSentry({
    clientId: "Iv1.1",
    privateKey: pemPkcs8,
    installationId: "1",
    classificacao: cls,
  });
  assertEquals(r3.acaoRealizada, "comentada_aberta");
  assertEquals(r3.numeroIssue, 62);
  assertEquals(postCriacoes, 1);

  // 4. fecharIssuesOperacionaisResolvidas no cliente HTTP real: fecha issue correspondente, trata erro HTTP e falha de rede
  let fechouPatch = false;
  const ghFechar = new ClienteGithubAppHttp(async (input, init) => {
    const url = String(input);
    const metodo = init?.method || "GET";
    if (url.endsWith("/access_tokens")) {
      return new Response(JSON.stringify({ token: "ghs_tok" }), { status: 201 });
    }
    if (url.includes("/issues?state=open")) {
      return new Response(
        JSON.stringify([
          { number: 10, title: "🔴 [FALHA DE DEPLOY] Cloudflare Pages (main)" },
          { number: 11, title: "Outra issue", pull_request: {} },
          { number: 12, title: "Outro título" },
        ]),
        { status: 200 },
      );
    }
    if (url.endsWith("/issues/10/comments") && metodo === "POST") {
      return new Response(JSON.stringify({ id: 99 }), { status: 201 });
    }
    if (url.endsWith("/issues/10") && metodo === "PATCH") {
      fechouPatch = true;
      return new Response(JSON.stringify({ number: 10, state: "closed" }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  });
  const resFecharOk = await ghFechar.fecharIssuesOperacionaisResolvidas({
    clientId: "Iv1.1",
    privateKey: pemPkcs8,
    installationId: "1",
    repositorio: "aresta-climb/arestaclimb.com",
    titulosAlvo: ["🔴 [FALHA DE DEPLOY] Cloudflare Pages (main)"],
    comentarioResolucao: "Resolvido.",
  });
  assertEquals(resFecharOk.sucesso, true);
  assertEquals(resFecharOk.issuesFechadas, 1);
  assertEquals(fechouPatch, true);

  const ghFecharHttp500 = new ClienteGithubAppHttp(async (input) => {
    if (String(input).endsWith("/access_tokens")) {
      return new Response(JSON.stringify({ token: "ghs_tok" }), { status: 201 });
    }
    return new Response("erro", { status: 500 });
  });
  const resFechar500 = await ghFecharHttp500.fecharIssuesOperacionaisResolvidas({
    clientId: "Iv1.1",
    privateKey: pemPkcs8,
    installationId: "1",
    repositorio: "aresta-climb/arestaclimb.com",
    titulosAlvo: ["🔴 [FALHA DE DEPLOY] Cloudflare Pages (main)"],
    comentarioResolucao: "Resolvido.",
  });
  assertEquals(resFechar500.sucesso, false);
  assertEquals(resFechar500.statusHttp, 500);

  const ghFecharRede = new ClienteGithubAppHttp(async () => {
    throw new Error("Sem rede");
  });
  const resFecharRede = await ghFecharRede.fecharIssuesOperacionaisResolvidas({
    clientId: "Iv1.1",
    privateKey: pemPkcs8,
    installationId: "1",
    repositorio: "aresta-climb/arestaclimb.com",
    titulosAlvo: ["🔴 [FALHA DE DEPLOY] Cloudflare Pages (main)"],
    comentarioResolucao: "Resolvido.",
  });
  assertEquals(resFecharRede.sucesso, false);
  assertEquals(resFecharRede.statusHttp, 0);
});

Deno.test("alertas-worker: webhooks simultaneos issue.created e event_alert do aresta-editor abrem apenas 1 issue no aresta_db sem duplicar no aresta_app nem spammar alertas", async () => {
  const { RelatorSentryFake } = await import(
    "../../../supabase/functions/compartilhado/relator_sentry_fake.ts"
  );
  let tempoFakeMs = 2_000_000;
  const discordFake = new ClienteDiscordFake();
  const ntfyFake = new ClienteNtfyFake();
  const githubFake = new ClienteGithubAppFake(() => tempoFakeMs);
  const sentryFake = new ClienteSentryFake();
  const relatorFake = new RelatorSentryFake();

  const env = criarAmbientePadrao(undefined, new ClienteResendFake(), discordFake);
  env.CANAL_ALERTAS_ATIVO = "discord";
  env.SENTRY_DSN = "https://pub@o1.ingest.sentry.io/1";
  env.SENTRY_API_TOKEN = "sntrys_token";
  env.ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID = "app-id";
  env.ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY = "key";
  env.ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID = "123";
  env.clienteNtfy = ntfyFake;
  env.clienteGithubApp = githubFake;
  env.clienteSentry = sentryFake;
  env.relatorSentry = relatorFake;

  // 1. Disparo simultaneo fiel ao incidente aresta_db#134 / aresta_app#74 (issue.created + event_alert.triggered sem tag service)
  sentryFake.registrarEventoMaisRecenteIssue("7908160566", {
    release: "aresta-editor@0.6.10-dev",
    level: "fatal",
    environment: "robo_caotico",
    tags: [["origem_crash", "robo_caotico"]],
  });
  const corpoIssue = JSON.stringify({
    action: "created",
    data: {
      issue: {
        id: "7908160566",
        title: "RuntimeError: Erro durante a compilação do croqui",
        level: "fatal",
        web_url: "https://aresta-climb.sentry.io/issues/7908160566/",
        project: { slug: "aresta-editor" },
      },
    },
  });
  const corpoEventAlert = JSON.stringify({
    action: "triggered",
    data: {
      event: {
        issue_id: "7908160566",
        project: 4511980560515072,
        url: "https://sentry.io/api/0/projects/aresta-climb/aresta-editor/events/c64a0a96ffef49c2a62d353c4b81a405/",
        web_url:
          "https://sentry.io/organizations/aresta-climb/issues/7908160566/events/c64a0a96ffef49c2a62d353c4b81a405/",
        title: "RuntimeError: Erro durante a compilação do croqui",
        level: "fatal",
        environment: "robo_caotico",
        release: "aresta-editor@0.6.10-dev",
        tags: [["origem_crash", "robo_caotico"]],
      },
    },
  });
  const sigIssue = await assinarHmacSha256Hex(env.SENTRY_WEBHOOK_SECRET, corpoIssue);
  const sigEvent = await assinarHmacSha256Hex(env.SENTRY_WEBHOOK_SECRET, corpoEventAlert);

  const [res1, res2] = await Promise.all([
    worker.fetch(
      new Request("https://alertas.arestaclimb.com/webhook/sentry", {
        method: "POST",
        headers: { "sentry-hook-signature": sigIssue, "sentry-hook-resource": "issue" },
        body: corpoIssue,
      }),
      env,
    ),
    worker.fetch(
      new Request("https://alertas.arestaclimb.com/webhook/sentry", {
        method: "POST",
        headers: { "sentry-hook-signature": sigEvent, "sentry-hook-resource": "event_alert" },
        body: corpoEventAlert,
      }),
      env,
    ),
  ]);
  assertEquals(res1.status, 200);
  assertEquals(res2.status, 200);
  assertEquals(githubFake.issuesCriadas.length, 1);
  assertEquals(githubFake.issuesCriadas[0].repositorio, "aresta-climb/aresta_db");
  assertEquals(githubFake.comentariosAdicionados.length, 0);
  assertEquals(discordFake.mensagensEnviadas.length, 1);
  assertEquals(ntfyFake.notificacoesEnviadas.length, 1);

  // 2. Ordem inversa: event_alert chega antes de issue.created para outra issue do editor -> tambem cria apenas 1 issue no aresta_db
  sentryFake.registrarEventoMaisRecenteIssue("7908160567", {
    release: "aresta-editor@0.6.10-dev",
    level: "fatal",
    environment: "robo_caotico",
  });
  const corpoEvent2 = JSON.stringify({
    action: "triggered",
    data: {
      event: {
        issue_id: "7908160567",
        project: 4511980560515072,
        title: "ValueError: imagem PNG invalida",
        level: "fatal",
        environment: "robo_caotico",
        release: "aresta-editor@0.6.10-dev",
      },
    },
  });
  const corpoIssue2 = JSON.stringify({
    action: "created",
    data: {
      issue: {
        id: "7908160567",
        title: "ValueError: imagem PNG invalida",
        level: "fatal",
        web_url: "https://aresta-climb.sentry.io/issues/7908160567/",
        project: { slug: "aresta-editor" },
      },
    },
  });
  const sigE2 = await assinarHmacSha256Hex(env.SENTRY_WEBHOOK_SECRET, corpoEvent2);
  const sigI2 = await assinarHmacSha256Hex(env.SENTRY_WEBHOOK_SECRET, corpoIssue2);

  await Promise.all([
    worker.fetch(
      new Request("https://alertas.arestaclimb.com/webhook/sentry", {
        method: "POST",
        headers: { "sentry-hook-signature": sigE2, "sentry-hook-resource": "event_alert" },
        body: corpoEvent2,
      }),
      env,
    ),
    worker.fetch(
      new Request("https://alertas.arestaclimb.com/webhook/sentry", {
        method: "POST",
        headers: { "sentry-hook-signature": sigI2, "sentry-hook-resource": "issue" },
        body: corpoIssue2,
      }),
      env,
    ),
  ]);
  assertEquals(githubFake.issuesCriadas.length, 2);
  assertEquals(githubFake.issuesCriadas[1].repositorio, "aresta-climb/aresta_db");
  assertEquals(discordFake.mensagensEnviadas.length, 2);
  assertEquals(ntfyFake.notificacoesEnviadas.length, 2);

  // 3. Promocao dentro da janela de 2 min (CAOS • FATAL -> PROD • FATAL) NAO e suprimida!
  tempoFakeMs += 5_000;
  const corpoPromocao = JSON.stringify({
    action: "triggered",
    data: {
      event: {
        issue_id: "7908160566",
        project: 4511980560515072,
        title: "RuntimeError: Erro durante a compilação do croqui",
        level: "fatal",
        release: "aresta-editor@0.6.10",
        tags: [["canal", "producao"]],
      },
    },
  });
  const sigPromo = await assinarHmacSha256Hex(env.SENTRY_WEBHOOK_SECRET, corpoPromocao);
  const resPromo = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      headers: { "sentry-hook-signature": sigPromo, "sentry-hook-resource": "event_alert" },
      body: corpoPromocao,
    }),
    env,
  );
  assertEquals(resPromo.status, 200);
  assertEquals(
    githubFake.issuesCriadas[0].titulo,
    "🚨 [PROD • FATAL] RuntimeError: Erro durante a compilação do croqui",
  );
  assertEquals(discordFake.mensagensEnviadas.length, 3);
  assertEquals(ntfyFake.notificacoesEnviadas.at(-1)?.topico, "incidentes-prod");

  // 4. Apos a janela de 120s: event_alert nao-fatal no mesmo patamar e ignorado, mas fatal alerta normalmente
  tempoFakeMs += 180_000;
  const corpoNaoFatal = JSON.stringify({
    action: "triggered",
    data: {
      event: {
        issue_id: "7908160566",
        project: 4511980560515072,
        title: "RuntimeError: Erro durante a compilação do croqui",
        level: "error",
        release: "aresta-editor@0.6.10-dev",
      },
    },
  });
  const sigNaoFatal = await assinarHmacSha256Hex(env.SENTRY_WEBHOOK_SECRET, corpoNaoFatal);
  const resNaoFatal = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      headers: { "sentry-hook-signature": sigNaoFatal, "sentry-hook-resource": "event_alert" },
      body: corpoNaoFatal,
    }),
    env,
  );
  assertEquals((await resNaoFatal.json()).ignoradoPorJaEstarNoPatamar, true);
  assertEquals(ntfyFake.notificacoesEnviadas.length, 3);

  tempoFakeMs += 180_000;
  const resFatalRecorrente = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      headers: { "sentry-hook-signature": sigPromo, "sentry-hook-resource": "event_alert" },
      body: corpoPromocao,
    }),
    env,
  );
  assertEquals(resFatalRecorrente.status, 200);
  assertEquals(ntfyFake.notificacoesEnviadas.length, 4);

  // 5. Fail-Fast: payload sem projeto identificavel retorna 422, nao cria issue e reporta ao Sentry via relatorSentry
  const corpoSemProjeto = JSON.stringify({
    action: "triggered",
    data: {
      event: {
        issue_id: "999999",
        title: "Erro de projeto desconhecido",
        level: "fatal",
      },
    },
  });
  const sigSemProjeto = await assinarHmacSha256Hex(env.SENTRY_WEBHOOK_SECRET, corpoSemProjeto);
  const resSemProjeto = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      headers: { "sentry-hook-signature": sigSemProjeto, "sentry-hook-resource": "event_alert" },
      body: corpoSemProjeto,
    }),
    env,
  );
  assertEquals(resSemProjeto.status, 422);
  assertEquals(githubFake.issuesCriadas.length, 2);
  assertEquals(relatorFake.eventos.length, 1);

  // 6. Fechamento no GitHub de issue legada com link /organizations/aresta-climb/issues/<id>/events/... sincroniza resolved no Sentry
  const corpoFechamentoLegado = JSON.stringify({
    action: "closed",
    sender: { login: "renato", type: "User" },
    repository: { full_name: "aresta-climb/aresta_app" },
    issue: {
      number: 62,
      body: "- **Investigação Sentry:** https://sentry.io/organizations/aresta-climb/issues/7901294909/events/c7ebd0f86184461abce173057f2bdd00/",
    },
  });
  const sigFech = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, corpoFechamentoLegado);
  const resFech = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "issues", "x-hub-signature-256": `sha256=${sigFech}` },
      body: corpoFechamentoLegado,
    }),
    env,
  );
  assertEquals(resFech.status, 200);
  assertEquals(sentryFake.atualizacoesStatus.at(-1)?.idIssueSentry, "7901294909");
  assertEquals(sentryFake.atualizacoesStatus.at(-1)?.novoStatus, "resolved");

  // 7. metric_alert com data.metric_alert.projects roteia para o repositorio correto mesmo com titulo generico (e falha 422 sem projeto)
  const corpoMetricaEditor = JSON.stringify({
    action: "critical",
    data: {
      description_title: "Spike inesperado (> 10/min)",
      description_text: "15 eventos",
      web_url: "https://aresta-climb.sentry.io/alerts/rules/details/99/",
      metric_alert: { projects: ["aresta-editor"] },
    },
  });
  const sigMetrica = await assinarHmacSha256Hex(env.SENTRY_WEBHOOK_SECRET, corpoMetricaEditor);
  const resMetrica = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      headers: { "sentry-hook-signature": sigMetrica, "sentry-hook-resource": "metric_alert" },
      body: corpoMetricaEditor,
    }),
    env,
  );
  assertEquals(resMetrica.status, 200);
  assertEquals(githubFake.issuesCriadas.at(-1)?.repositorio, "aresta-climb/aresta_db");

  const corpoMetricaSemProjeto = JSON.stringify({
    action: "critical",
    data: {
      description_title: "Spike anonimo",
      web_url: "https://aresta-climb.sentry.io/alerts/rules/details/100/",
    },
  });
  const sigMetricaSem = await assinarHmacSha256Hex(env.SENTRY_WEBHOOK_SECRET, corpoMetricaSemProjeto);
  const resMetricaSem = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      headers: { "sentry-hook-signature": sigMetricaSem, "sentry-hook-resource": "metric_alert" },
      body: corpoMetricaSemProjeto,
    }),
    env,
  );
  assertEquals(resMetricaSem.status, 422);
  assertEquals(relatorFake.eventos.length, 2);
});

Deno.test("ClienteGithubAppHttp: descarta ponteiro SQLite de duplicata not_planned, lista issues abertas por ID Sentry, fecha via SQLite e suprime duplicata recente", async () => {
  const { classificarOcorrenciaSentry } = await import("../src/classificador_ambiente_sentry.ts");
  const parRsa = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const pkcs8Bytes = new Uint8Array(await crypto.subtle.exportKey("pkcs8", parRsa.privateKey));
  let bin = "";
  for (let i = 0; i < pkcs8Bytes.length; i++) bin += String.fromCharCode(pkcs8Bytes[i]);
  const pemPkcs8 = `-----BEGIN PRIVATE KEY-----\n${btoa(bin)}\n-----END PRIVATE KEY-----`;

  const agoraIso = "2026-12-19T16:00:34.000Z";
  const agoraMs = Date.parse("2026-12-19T16:00:36.000Z");
  let postsCriacao = 0;
  let postsComentario = 0;
  const repoSql = new RepositorioIssuesCoordenadorSql(new EstadoDurableObjectSqlFake().storage.sql);
  // Simula ponteiro SQLite obsoleto apontando para duplicata #173 fechada como not_planned
  repoSql.salvar({
    chave: "sentry:aresta-climb/aresta_db:7908160566",
    repositorio: "aresta-climb/aresta_db",
    numeroIssue: 173,
    urlIssue: "https://github.com/aresta-climb/aresta_db/issues/173",
    atualizadaEmMs: agoraMs - 10_000,
  });

  // 1. Ponteiro #173 esta fechado como not_planned -> descarta ponteiro, ignora #173 na Search API e escolhe #134 aberta (suprimindo duplicata recente)!
  const ghHttp = new ClienteGithubAppHttp(
    async (input, init) => {
      const url = String(input);
      const m = init?.method || "GET";
      if (url.endsWith("/access_tokens")) return new Response(JSON.stringify({ token: "tok" }), { status: 201 });
      if (url.endsWith("/labels")) return new Response("{}", { status: 201 });
      if (url.endsWith("/issues/173") && m === "GET") {
        return new Response(
          JSON.stringify({
            number: 173,
            state: "closed",
            state_reason: "not_planned",
            body: "https://aresta-climb.sentry.io/issues/7908160566/",
          }),
          { status: 200 },
        );
      }
      if (url.includes("/search/issues")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                number: 173,
                title: "🤖 [CAOS • FATAL] RuntimeError: Erro",
                state: "closed",
                state_reason: "not_planned",
              },
              {
                number: 134,
                title: "🤖 [CAOS • FATAL] RuntimeError: Erro",
                state: "open",
                created_at: agoraIso,
                updated_at: agoraIso,
                body: "- **Investigação Sentry:** https://aresta-climb.sentry.io/issues/7908160566/",
                labels: [{ name: "origem:dev" }, { name: "severidade:fatal" }, { name: "prioridade:p2-media" }],
                html_url: "https://github.com/aresta-climb/aresta_db/issues/134",
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/issues") && m === "POST") {
        postsCriacao++;
        return new Response(JSON.stringify({ number: 135 }), { status: 201 });
      }
      if (url.endsWith("/comments") && m === "POST") {
        postsComentario++;
        return new Response("{}", { status: 201 });
      }
      return new Response("not found", { status: 404 });
    },
    () => agoraMs,
  );

  const cls = await classificarOcorrenciaSentry({
    evento: {
      issue_id: "7908160566",
      project: 4511980560515072,
      title: "RuntimeError: Erro",
      level: "fatal",
      environment: "robo_caotico",
    },
  });

  const res = await ghHttp.registrarOuPromoverIssueSentry({
    clientId: "cid",
    privateKey: pemPkcs8,
    installationId: "1",
    classificacao: cls,
    repositorioIssuesCoordenador: repoSql,
    janelaSupressaoDuplicataMs: 120_000,
  });

  assertEquals(res.sucesso, true);
  assertEquals(res.acaoRealizada, "ignorada_duplicata_recente");
  assertEquals(res.numeroIssue, 134);
  assertEquals(repoSql.obter("sentry:aresta-climb/aresta_db:7908160566")?.numeroIssue, 134);
  assertEquals(postsCriacao, 0);
  assertEquals(postsComentario, 0);

  // 1b. Ponteiro SQLite obsoleto retornando 404 na API do GitHub e limpo e rebuscado sem erro
  const repoSql404 = new RepositorioIssuesCoordenadorSql(new EstadoDurableObjectSqlFake().storage.sql);
  repoSql404.salvar({
    chave: "sentry:aresta-climb/aresta_db:7908160566",
    repositorio: "aresta-climb/aresta_db",
    numeroIssue: 999,
    urlIssue: "https://github.com/aresta-climb/aresta_db/issues/999",
    atualizadaEmMs: agoraMs - 10_000,
  });
  const res404 = await ghHttp.registrarOuPromoverIssueSentry({
    clientId: "cid",
    privateKey: pemPkcs8,
    installationId: "1",
    classificacao: cls,
    repositorioIssuesCoordenador: repoSql404,
    janelaSupressaoDuplicataMs: 120_000,
  });
  assertEquals(res404.sucesso, true);
  assertEquals(res404.numeroIssue, 134);
  assertEquals(repoSql404.obter("sentry:aresta-climb/aresta_db:7908160566")?.numeroIssue, 134);

  // 2. Falha HTTP na listagem fortemente consistente (?state=all) retorna erro explicito
  const ghErroRecentes = new ClienteGithubAppHttp(async (input) => {
    const url = String(input);
    if (url.endsWith("/access_tokens")) return new Response(JSON.stringify({ token: "tok" }), { status: 201 });
    if (url.endsWith("/labels")) return new Response("{}", { status: 201 });
    if (url.includes("/search/issues")) return new Response(JSON.stringify({ items: [] }), { status: 200 });
    if (url.includes("/issues?state=all")) return new Response("boom", { status: 502 });
    return new Response("{}", { status: 200 });
  });
  const resErro = await ghErroRecentes.registrarOuPromoverIssueSentry({
    clientId: "cid",
    privateKey: pemPkcs8,
    installationId: "1",
    classificacao: cls,
  });
  assertEquals(resErro.sucesso, false);
  assertEquals(resErro.statusHttp, 502);

  // 3. listarIssuesAbertasPorIdSentry (sucesso excluindo PRs, erro HTTP 500 e erro de rede)
  const ghListar = new ClienteGithubAppHttp(async (input) => {
    const url = String(input);
    if (url.endsWith("/access_tokens")) return new Response(JSON.stringify({ token: "tok" }), { status: 201 });
    if (url.includes("/issues?state=open")) {
      return new Response(
        JSON.stringify([
          { number: 172, body: "https://aresta-climb.sentry.io/issues/7916645167/" },
          { number: 173, body: "https://aresta-climb.sentry.io/issues/7916645167/", pull_request: {} },
          { number: 174, body: "Outro erro sem link" },
        ]),
        { status: 200 },
      );
    }
    return new Response("not found", { status: 404 });
  });
  const resListar = await ghListar.listarIssuesAbertasPorIdSentry({
    clientId: "cid",
    privateKey: pemPkcs8,
    installationId: "1",
    repositorio: "aresta-climb/aresta_db",
    idIssueSentry: "7916645167",
  });
  assertEquals(resListar.sucesso, true);
  assertEquals(resListar.numerosIssuesAbertas, [172]);

  const ghListar500 = new ClienteGithubAppHttp(async (input) => {
    if (String(input).endsWith("/access_tokens")) return new Response(JSON.stringify({ token: "tok" }), { status: 201 });
    return new Response("erro", { status: 500 });
  });
  assertEquals(
    (await ghListar500.listarIssuesAbertasPorIdSentry({
      clientId: "cid",
      privateKey: pemPkcs8,
      installationId: "1",
      repositorio: "aresta-climb/aresta_db",
      idIssueSentry: "7916645167",
    })).statusHttp,
    500,
  );

  const ghListarRede = new ClienteGithubAppHttp(async () => {
    throw new Error("Sem rede listar");
  });
  assertEquals(
    (await ghListarRede.listarIssuesAbertasPorIdSentry({
      clientId: "cid",
      privateKey: pemPkcs8,
      installationId: "1",
      repositorio: "aresta-climb/aresta_db",
      idIssueSentry: "7916645167",
    })).sucesso,
    false,
  );

  // 4. sincronizarEstadoIssuePorIdSentry fecha issue registrada no SQLite mesmo se Search API estiver atrasada (vazia)
  const repoSqlSync = new RepositorioIssuesCoordenadorSql(new EstadoDurableObjectSqlFake().storage.sql);
  repoSqlSync.salvar({
    chave: "sentry:7916645167",
    repositorio: "aresta-climb/aresta_db",
    numeroIssue: 172,
    urlIssue: "https://github.com/aresta-climb/aresta_db/issues/172",
    atualizadaEmMs: agoraMs,
  });
  let fechouViaSql = false;
  const ghSyncSql = new ClienteGithubAppHttp(async (input, init) => {
    const url = String(input);
    const m = init?.method || "GET";
    if (url.endsWith("/access_tokens")) return new Response(JSON.stringify({ token: "tok" }), { status: 201 });
    if (url.includes("/search/issues")) return new Response(JSON.stringify({ items: [] }), { status: 200 });
    if (url.endsWith("/repos/aresta-climb/aresta_db/issues/172") && m === "GET") {
      return new Response(JSON.stringify({ number: 172, state: "open" }), { status: 200 });
    }
    if (url.endsWith("/repos/aresta-climb/aresta_db/issues/172") && m === "PATCH") {
      fechouViaSql = true;
      return new Response(JSON.stringify({ number: 172, state: "closed" }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  });
  const resSyncSql = await ghSyncSql.sincronizarEstadoIssuePorIdSentry({
    clientId: "cid",
    privateKey: pemPkcs8,
    installationId: "1",
    idIssueSentry: "7916645167",
    novoEstado: "closed",
    repositorioIssuesCoordenador: repoSqlSync,
  });
  assertEquals(resSyncSql.sucesso, true);
  assertEquals(resSyncSql.issuesAtualizadas, 1);
  assertEquals(fechouViaSql, true);

  // 5. Construtor padrao com relogio real suprime duplicata recente
  const ghPadraoRelogioReal = new ClienteGithubAppHttp(async (input) => {
    const url = String(input);
    if (url.endsWith("/access_tokens")) return new Response(JSON.stringify({ token: "tok" }), { status: 201 });
    if (url.endsWith("/labels")) return new Response("{}", { status: 201 });
    if (url.includes("/search/issues")) {
      return new Response(
        JSON.stringify({
          items: [
            {
              number: 134,
              title: "🤖 [CAOS • FATAL] RuntimeError: Erro",
              state: "open",
              updated_at: new Date().toISOString(),
              labels: [{ name: "origem:dev" }, { name: "severidade:fatal" }, { name: "prioridade:p2-media" }],
            },
          ],
        }),
        { status: 200 },
      );
    }
    return new Response("{}", { status: 200 });
  });
  const resRelogioReal = await ghPadraoRelogioReal.registrarOuPromoverIssueSentry({
    clientId: "cid",
    privateKey: pemPkcs8,
    installationId: "1",
    classificacao: cls,
    janelaSupressaoDuplicataMs: 120_000,
  });
  assertEquals(resRelogioReal.acaoRealizada, "ignorada_duplicata_recente");
});

Deno.test("alertas-worker: scheduled emite check-ins Sentry Crons (in_progress -> ok) em execucao saudavel", async () => {
  const relatorCronsFake = new RelatorSentryCronsFake();
  const filaFake = new FilaRetentativasFake();
  const env: AmbienteAlertas = {
    ...criarAmbientePadrao(),
    SENTRY_DSN: "https://chave@o123.ingest.sentry.io/456",
    SENTRY_ENVIRONMENT: "producao",
    filaRetentativas: filaFake,
    relatorSentryCrons: relatorCronsFake,
  };

  await (worker as any).scheduled(
    { cron: "*/5 * * * *", scheduledTime: Date.now() },
    env,
    { waitUntil: () => {} },
  );

  assertEquals(relatorCronsFake.checkIns.length, 2);
  assertEquals(relatorCronsFake.checkIns[0].monitorSlug, "aresta-alertas-worker");
  assertEquals(relatorCronsFake.checkIns[0].status, "in_progress");
  assertEquals(relatorCronsFake.checkIns[0].expressaoCron, "*/5 * * * *");
  assertEquals(relatorCronsFake.checkIns[1].status, "ok");
  assertEquals(
    relatorCronsFake.checkIns[1].checkInId,
    relatorCronsFake.checkIns[0].checkInId,
  );
  assertEquals(
    typeof relatorCronsFake.checkIns[1].duracaoSegundos,
    "number",
  );
});

Deno.test("alertas-worker: executarCronAlertas reporta erro ao Sentry, emite check-in error e relanca excecao em falha", async () => {
  const relatorCronsFake = new RelatorSentryCronsFake();
  const relatorSentryFake = new RelatorSentryFake();
  const filaComFalha = {
    enfileirar: () => Promise.resolve(),
    listarPendentes: () => Promise.reject(new Error("KV indisponivel")),
    remover: () => Promise.resolve(),
  };
  const env: AmbienteAlertas = {
    ...criarAmbientePadrao(),
    SENTRY_DSN: "https://chave@o123.ingest.sentry.io/456",
    SENTRY_CRONS_MONITOR_SLUG: "alertas-custom-cron",
    filaRetentativas: filaComFalha,
    relatorSentry: relatorSentryFake,
    relatorSentryCrons: relatorCronsFake,
  };

  await assertRejects(
    () => executarCronAlertas(env, { cron: "*/5 * * * *" }),
    Error,
    "KV indisponivel",
  );

  assertEquals(relatorSentryFake.eventos.length, 1);
  assertEquals(relatorSentryFake.eventos[0].servico, "aresta-alertas-worker");
  assertEquals(relatorCronsFake.checkIns.length, 2);
  assertEquals(relatorCronsFake.checkIns[0].monitorSlug, "alertas-custom-cron");
  assertEquals(relatorCronsFake.checkIns[0].status, "in_progress");
  assertEquals(relatorCronsFake.checkIns[1].status, "error");
  assertEquals(
    relatorCronsFake.checkIns[1].checkInId,
    relatorCronsFake.checkIns[0].checkInId,
  );
});

Deno.test("alertas-worker (PEA-0043): filtra recusas legitimas de PR estritamente pelo prefixo [VALIDACAO_PR] e dispara P0 em timed_out, startup_failure, steps mistos, legado ou falha de API", async () => {
  const discordFake = new ClienteDiscordFake();
  const ntfyFake = new ClienteNtfyFake();
  const githubFake = new ClienteGithubAppFake();
  const relatorSentryFake = new RelatorSentryFake();

  const env: AmbienteAlertas = {
    ...criarAmbientePadrao(),
    SENTRY_DSN: "https://chave@o123.ingest.sentry.io/456",
    DISCORD_WEBHOOK_EMERGENCIAS_URL: "https://discord.com/api/webhooks/1/emerg",
    NTFY_BASE_URL: "https://ntfy.arestaclimb.com",
    ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID: "Iv1.1",
    ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY: "pk",
    ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID: "1",
    clienteDiscord: discordFake,
    clienteNtfy: ntfyFake,
    clienteGithubApp: githubFake,
    relatorSentry: relatorSentryFake,
  };

  const enviarWorkflowRun = async (execucao: Record<string, unknown>) => {
    const corpo = JSON.stringify({
      action: "completed",
      repository: { full_name: "aresta-climb/aresta_db" },
      workflow_run: execucao,
    });
    const sig = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, corpo);
    const resp = await worker.fetch(
      new Request("https://alertas.arestaclimb.com/webhook/github", {
        method: "POST",
        headers: { "x-github-event": "workflow_run", "x-hub-signature-256": `sha256=${sig}` },
        body: corpo,
      }),
      env,
    );
    return await resp.json();
  };

  // 1. 100% steps [VALIDACAO_PR] nos 2 workflows criticos de PR do aresta_db -> ignorado
  for (const [idx, wf] of [
    { name: "Validador do Database (PR)", path: ".github/workflows/pr-db-validator.yml" },
    { name: "Integrador de Pull Requests", path: ".github/workflows/pr-integrator.yml" },
  ].entries()) {
    const runId = 5000 + idx;
    githubFake.definirStepsFalhosWorkflowRun(runId, [
      "[VALIDACAO_PR] Recusa legítima de validação",
    ]);
    const res = await enviarWorkflowRun({
      id: runId,
      name: wf.name,
      path: wf.path,
      head_branch: `edicao-teste-${idx}`,
      conclusion: "failure",
      html_url: `https://github.com/aresta-climb/aresta_db/actions/runs/${runId}`,
    });
    assertEquals(res.ignorado, true);
  }
  // pr-code-validator.yml em branch de PR (mesmo com erro interno/Dependabot) e sempre ignorado
  githubFake.definirStepsFalhosWorkflowRun(5009, ["[ERRO_INTERNO_CI] Erro Interno no Pytest"]);
  const resCodeValidator = await enviarWorkflowRun({
    id: 5009,
    name: "Validador de Código (Unit Tests)",
    path: ".github/workflows/pr-code-validator.yml",
    head_branch: "dependabot/uv/setuptools-84.1.0",
    conclusion: "failure",
    html_url: "https://github.com/aresta-climb/aresta_db/actions/runs/5009",
  });
  assertEquals(resCodeValidator.ignorado, true);
  assertEquals(githubFake.issuesCriadas.length, 0);

  // 2. Step legado sem prefixo ("Run Validator") -> P0 (corte limpo, sem fallback legado)
  githubFake.definirStepsFalhosWorkflowRun(5010, ["Run Validator"]);
  const resLegado = await enviarWorkflowRun({
    id: 5010,
    name: "Validador do Database (PR)",
    path: ".github/workflows/pr-db-validator.yml",
    head_branch: "edicao-legado",
    conclusion: "failure",
    html_url: "https://github.com/aresta-climb/aresta_db/actions/runs/5010",
  });
  assertEquals(resLegado.ignorado, undefined);
  assertEquals(ntfyFake.notificacoesEnviadas.at(-1)?.prioridade, 5);
  assertEquals(ntfyFake.notificacoesEnviadas.at(-1)?.topico, "incidentes-prod");

  // 3. Steps mistos ([VALIDACAO_PR] + [ERRO_INTERNO_CI]) -> P0
  githubFake.definirStepsFalhosWorkflowRun(5011, [
    "[VALIDACAO_PR] Recusa",
    "[ERRO_INTERNO_CI] Erro Interno",
  ]);
  await enviarWorkflowRun({
    id: 5011,
    name: "Validador do Database (PR)",
    path: ".github/workflows/pr-db-validator.yml",
    head_branch: "edicao-misto",
    conclusion: "failure",
    html_url: "https://github.com/aresta-climb/aresta_db/actions/runs/5011",
  });
  assertEquals(ntfyFake.notificacoesEnviadas.at(-1)?.prioridade, 5);

  // 4. Lista vazia de steps -> P0
  githubFake.definirStepsFalhosWorkflowRun(5012, []);
  await enviarWorkflowRun({
    id: 5012,
    name: "Validador do Database (PR)",
    path: ".github/workflows/pr-db-validator.yml",
    head_branch: "edicao-vazio",
    conclusion: "failure",
    html_url: "https://github.com/aresta-climb/aresta_db/actions/runs/5012",
  });
  assertEquals(ntfyFake.notificacoesEnviadas.at(-1)?.prioridade, 5);

  // 5. timed_out e startup_failure MESMO com todos os steps tendo [VALIDACAO_PR] -> P0
  for (const [runId, conclusao] of [
    [5013, "timed_out"],
    [5014, "startup_failure"],
  ] as const) {
    githubFake.definirStepsFalhosWorkflowRun(runId, [
      "[VALIDACAO_PR] Recusa na Validação do Database",
    ]);
    const res = await enviarWorkflowRun({
      id: runId,
      name: "Validador do Database (PR)",
      path: ".github/workflows/pr-db-validator.yml",
      head_branch: `edicao-${conclusao}`,
      conclusion: conclusao,
      html_url: `https://github.com/aresta-climb/aresta_db/actions/runs/${runId}`,
    });
    assertEquals(res.ignorado, undefined);
    assertEquals(ntfyFake.notificacoesEnviadas.at(-1)?.prioridade, 5);
  }

  // 6. Falha na API de steps (sucesso: false) -> reporta ao Sentry + inclui diagnostico na Issue P0
  githubFake.definirFalhaStepsWorkflowRun("HTTP 503 na API de jobs", 503);
  await enviarWorkflowRun({
    id: 5015,
    name: "Validador do Database (PR)",
    path: ".github/workflows/pr-db-validator.yml",
    head_branch: "edicao-erro-api",
    conclusion: "failure",
    html_url: "https://github.com/aresta-climb/aresta_db/actions/runs/5015",
  });
  assertEquals(relatorSentryFake.eventos.length, 1);
  assertEquals(relatorSentryFake.eventos[0].tags?.etapa, "obter_steps_workflow_run");
  const ultimaIssue = githubFake.issuesCriadas.at(-1);
  assertEquals(
    ultimaIssue?.corpo.includes("falha ao consultar steps: HTTP 503 na API de jobs"),
    true,
  );

  // 7. Cliente GitHub App ausente em workflow de PR -> reporta ao Sentry e inclui diagnostico no alerta P0
  const envSemGithubApp: AmbienteAlertas = {
    ...criarAmbientePadrao(),
    SENTRY_DSN: "https://chave@o123.ingest.sentry.io/456",
    DISCORD_WEBHOOK_EMERGENCIAS_URL: "https://discord.com/api/webhooks/1/emerg",
    NTFY_BASE_URL: "https://ntfy.arestaclimb.com",
    clienteDiscord: discordFake,
    clienteNtfy: ntfyFake,
    relatorSentry: relatorSentryFake,
  };
  const corpoSemGh = JSON.stringify({
    action: "completed",
    repository: { full_name: "aresta-climb/aresta_db" },
    workflow_run: {
      id: 5016,
      name: "Validador do Database (PR)",
      path: ".github/workflows/pr-db-validator.yml",
      head_branch: "edicao-sem-gh",
      conclusion: "failure",
      html_url: "https://github.com/aresta-climb/aresta_db/actions/runs/5016",
    },
  });
  const sigSemGh = await assinarHmacSha256Hex(envSemGithubApp.GITHUB_WEBHOOK_SECRET, corpoSemGh);
  await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "workflow_run", "x-hub-signature-256": `sha256=${sigSemGh}` },
      body: corpoSemGh,
    }),
    envSemGithubApp,
  );
  assertEquals(relatorSentryFake.eventos.length, 2);
  assertEquals(relatorSentryFake.eventos[1].tags?.status_http, "sem_cliente");
  assertEquals(
    discordFake.mensagensEnviadas.at(-1)?.texto.includes("cliente GitHub App não configurado"),
    true,
  );
});

Deno.test("alertas-worker (PEA-0043): Monitor de Release do Editor dispara P0 apenas em branch critica e fecha automaticamente no retorno ao verde", async () => {
  const discordFake = new ClienteDiscordFake();
  const ntfyFake = new ClienteNtfyFake();
  const githubFake = new ClienteGithubAppFake();

  const env: AmbienteAlertas = {
    ...criarAmbientePadrao(),
    DISCORD_WEBHOOK_EMERGENCIAS_URL: "https://discord.com/api/webhooks/1/emerg",
    NTFY_BASE_URL: "https://ntfy.arestaclimb.com",
    ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID: "Iv1.1",
    ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY: "pk",
    ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID: "1",
    clienteDiscord: discordFake,
    clienteNtfy: ntfyFake,
    clienteGithubApp: githubFake,
  };

  const enviarMonitor = async (branch: string, conclusion: string, runId: number) => {
    const corpo = JSON.stringify({
      action: "completed",
      repository: { full_name: "aresta-climb/aresta_db" },
      workflow_run: {
        id: runId,
        name: "Monitor de Release do Editor",
        path: ".github/workflows/monitor-release-editor.yml",
        head_branch: branch,
        conclusion,
        html_url: `https://github.com/aresta-climb/aresta_db/actions/runs/${runId}`,
      },
    });
    const sig = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, corpo);
    const resp = await worker.fetch(
      new Request("https://alertas.arestaclimb.com/webhook/github", {
        method: "POST",
        headers: { "x-github-event": "workflow_run", "x-hub-signature-256": `sha256=${sig}` },
        body: corpo,
      }),
      env,
    );
    return await resp.json();
  };

  // 1. Falha em branch de feature (workflow_dispatch manual de teste) -> ignorada (nao abre P0 orfao)
  githubFake.definirStepsFalhosWorkflowRun(6001, ["Verificar Defasagem de Release"]);
  const resFeat = await enviarMonitor("feat/teste-monitor", "failure", 6001);
  assertEquals(resFeat.ignorado, true);
  assertEquals(githubFake.issuesCriadas.length, 0);

  // 2. Falha na main -> P0 prioridade 5 em incidentes-prod com titulo de deploy/CI
  githubFake.definirStepsFalhosWorkflowRun(6002, ["Verificar Defasagem de Release"]);
  await enviarMonitor("main", "failure", 6002);
  assertEquals(ntfyFake.notificacoesEnviadas.length, 1);
  assertEquals(ntfyFake.notificacoesEnviadas[0].topico, "incidentes-prod");
  assertEquals(ntfyFake.notificacoesEnviadas[0].prioridade, 5);
  assertEquals(githubFake.issuesCriadas.length, 1);
  assertEquals(
    githubFake.issuesCriadas[0].titulo,
    "🚨 [FALHA DE DEPLOY/CI] Monitor de Release do Editor (main)",
  );
  assertEquals(githubFake.issuesCriadas[0].labels, [
    "origem:producao",
    "emergencia",
    "prioridade:p0-critica",
  ]);
  assertEquals(githubFake.issuesCriadas[0].estado, "open");

  // 3. Sucesso subsequente na main (push de version.py na release) -> fecha a Issue automaticamente
  await enviarMonitor("main", "success", 6003);
  assertEquals(githubFake.issuesCriadas[0].estado, "closed");
  assertEquals(
    githubFake.comentariosAdicionados.at(-1)?.corpo.includes("runs/6003"),
    true,
  );
});

Deno.test("alertas-worker: CoordenadorAlertasDurableObject rejeita HMAC 401 na borda e serializa webhooks simultaneos cross-isolate via SQLite sem duplicar", async () => {
  const tempoFakeMs = 5_000_000;
  const discordFake = new ClienteDiscordFake();
  const ntfyFake = new ClienteNtfyFake();
  const githubFake = new ClienteGithubAppFake(() => tempoFakeMs);
  const sentryFake = new ClienteSentryFake();
  const relatorFake = new RelatorSentryFake();

  const envBase: AmbienteAlertas = {
    ...criarAmbientePadrao(undefined, new ClienteResendFake(), discordFake),
    CANAL_ALERTAS_ATIVO: "discord",
    SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
    SENTRY_API_TOKEN: "sntrys_token",
    ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID: "app-id",
    ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY: "key",
    ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID: "123",
    clienteNtfy: ntfyFake,
    clienteGithubApp: githubFake,
    clienteSentry: sentryFake,
    relatorSentry: relatorFake,
  };

  const nsDo = new NamespaceCoordenadorAlertasFake(
    (estado) => new CoordenadorAlertasDurableObject(estado, envBase),
  );
  const envComDo: AmbienteAlertas = { ...envBase, COORDENADOR_ALERTAS_DO: nsDo };

  // 1. Assinatura HMAC invalida e rejeitada na borda (401) sem acionar nenhum Durable Object
  const res401Sentry = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      headers: { "sentry-hook-signature": "invalida", "sentry-hook-resource": "issue" },
      body: JSON.stringify({ action: "created", data: { issue: { id: "7916645167" } } }),
    }),
    envComDo,
  );
  assertEquals(res401Sentry.status, 401);
  assertEquals(nsDo.chavesConsultadas.length, 0);

  const res401Github = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-hub-signature-256": "sha256=invalida", "x-github-event": "issues" },
      body: JSON.stringify({ action: "closed", issue: { body: "https://aresta-climb.sentry.io/issues/7916645167/" } }),
    }),
    envComDo,
  );
  assertEquals(res401Github.status, 401);
  assertEquals(nsDo.chavesConsultadas.length, 0);

  // 2. issue.created e event_alert.triggered simultaneos passam pela mesma instancia DO ("sentry:7916645167")
  sentryFake.registrarEventoMaisRecenteIssue("7916645167", {
    release: "aresta-editor@0.7.1",
    level: "error",
    environment: "producao",
    tags: [["canal", "producao"]],
  });
  const corpoIssue = JSON.stringify({
    action: "created",
    data: {
      issue: {
        id: "7916645167",
        title: "ModuleNotFoundError: No module named 'winrt.windows.applicationmodel'",
        level: "error",
        web_url: "https://aresta-climb.sentry.io/issues/7916645167/",
        project: { slug: "aresta-editor" },
      },
    },
  });
  const corpoEvent = JSON.stringify({
    action: "triggered",
    data: {
      event: {
        issue_id: "7916645167",
        project: 4511980560515072,
        title: "ModuleNotFoundError: No module named 'winrt.windows.applicationmodel'",
        level: "error",
        release: "aresta-editor@0.7.1",
        tags: [["canal", "producao"]],
      },
    },
  });
  const sigIssue = await assinarHmacSha256Hex(envComDo.SENTRY_WEBHOOK_SECRET, corpoIssue);
  const sigEvent = await assinarHmacSha256Hex(envComDo.SENTRY_WEBHOOK_SECRET, corpoEvent);

  const [r1, r2] = await Promise.all([
    worker.fetch(
      new Request("https://alertas.arestaclimb.com/webhook/sentry", {
        method: "POST",
        headers: { "sentry-hook-signature": sigIssue, "sentry-hook-resource": "issue" },
        body: corpoIssue,
      }),
      envComDo,
    ),
    worker.fetch(
      new Request("https://alertas.arestaclimb.com/webhook/sentry", {
        method: "POST",
        headers: { "sentry-hook-signature": sigEvent, "sentry-hook-resource": "event_alert" },
        body: corpoEvent,
      }),
      envComDo,
    ),
  ]);
  assertEquals(r1.status, 200);
  assertEquals(r2.status, 200);
  assertEquals(nsDo.listarChavesInstanciadas(), ["sentry:7916645167"]);
  assertEquals(githubFake.issuesCriadas.length, 1);
  assertEquals(discordFake.mensagensEnviadas.length, 1);
  assertEquals(ntfyFake.notificacoesEnviadas.length, 1);

  // Registro canônico gravado no SQLite da instância do DO
  const estadoDo = nsDo.obterEstadoInstancia("sentry:7916645167")!;
  const repoInspecao = new RepositorioIssuesCoordenadorSql(estadoDo.storage.sql);
  assertEquals(repoInspecao.obter("sentry:aresta-climb/aresta_db:7916645167")?.numeroIssue, 1);
  assertEquals(repoInspecao.obter("sentry:7916645167")?.numeroIssue, 1);

  // 3. Issue comunitaria sem link Sentry (chave null) executa sem instanciar nenhum DO adicional
  const corpoComunidade = JSON.stringify({
    action: "opened",
    sender: { login: "escalador", type: "User" },
    repository: { full_name: "aresta-climb/aresta_db" },
    issue: {
      number: 200,
      title: "Novo croqui na Serra",
      body: "Gostaria de sugerir a inclusao deste setor.",
      html_url: "https://github.com/aresta-climb/aresta_db/issues/200",
      labels: [],
    },
  });
  const sigCom = await assinarHmacSha256Hex(envComDo.GITHUB_WEBHOOK_SECRET, corpoComunidade);
  const rCom = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "issues", "x-hub-signature-256": `sha256=${sigCom}` },
      body: corpoComunidade,
    }),
    envComDo,
  );
  assertEquals(rCom.status, 200);
  assertEquals(nsDo.listarChavesInstanciadas(), ["sentry:7916645167"]);
});

Deno.test("alertas-worker: guarda anti-cascata impede resolver Sentry ao fechar duplicata (not_planned/duplicate/outra aberta) e nunca reabre duplicata descartada", async () => {
  let tempoFakeMs = 6_000_000;
  const discordFake = new ClienteDiscordFake();
  const ntfyFake = new ClienteNtfyFake();
  const githubFake = new ClienteGithubAppFake(() => tempoFakeMs);
  const sentryFake = new ClienteSentryFake();

  const envBase: AmbienteAlertas = {
    ...criarAmbientePadrao(undefined, new ClienteResendFake(), discordFake),
    CANAL_ALERTAS_ATIVO: "discord",
    SENTRY_API_TOKEN: "sntrys_token",
    ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID: "app-id",
    ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY: "key",
    ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID: "123",
    clienteNtfy: ntfyFake,
    clienteGithubApp: githubFake,
    clienteSentry: sentryFake,
  };
  const nsDo = new NamespaceCoordenadorAlertasFake(
    (estado) => new CoordenadorAlertasDurableObject(estado, envBase),
  );
  const envComDo: AmbienteAlertas = { ...envBase, COORDENADOR_ALERTAS_DO: nsDo };

  // Simula 2 issues abertas legadas (#1 canonica e #2 duplicata) para o mesmo ID Sentry 7916645167
  const corpoComSentry = "- **Investigação Sentry:** https://aresta-climb.sentry.io/issues/7916645167/";
  await githubFake.criarIssueEmergencia({
    clientId: "app-id",
    privateKey: "key",
    installationId: "123",
    repositorio: "aresta-climb/aresta_db",
    titulo: "🔴 [PROD • ERRO] ModuleNotFoundError (canônica)",
    corpo: corpoComSentry,
    labels: ["origem:producao", "severidade:erro", "prioridade:p1-alta"],
  });
  await githubFake.criarIssueEmergencia({
    clientId: "app-id",
    privateKey: "key",
    installationId: "123",
    repositorio: "aresta-climb/aresta_db",
    titulo: "🔴 [PROD • ERRO] ModuleNotFoundError (duplicata)",
    corpo: corpoComSentry,
    labels: ["origem:producao", "severidade:erro", "prioridade:p1-alta"],
  });
  assertEquals(githubFake.issuesCriadas.length, 2);

  const enviarWebhookGithubIssue = async (
    action: "closed" | "reopened",
    numero: number,
    stateReason: string | null,
  ) => {
    const corpo = JSON.stringify({
      action,
      sender: { login: "RenatoUtsch", type: "User" },
      repository: { full_name: "aresta-climb/aresta_db" },
      issue: {
        number: numero,
        title: githubFake.issuesCriadas[numero - 1].titulo,
        body: corpoComSentry,
        html_url: `https://github.com/aresta-climb/aresta_db/issues/${numero}`,
        state_reason: stateReason,
        labels: [{ name: "origem:producao" }],
      },
    });
    const sig = await assinarHmacSha256Hex(envComDo.GITHUB_WEBHOOK_SECRET, corpo);
    const resp = await worker.fetch(
      new Request("https://alertas.arestaclimb.com/webhook/github", {
        method: "POST",
        headers: { "x-github-event": "issues", "x-hub-signature-256": `sha256=${sig}` },
        body: corpo,
      }),
      envComDo,
    );
    return { status: resp.status, dados: await resp.json() };
  };

  // 1. Fechar duplicata #2 como not_planned quando SQLite apontava para #2 -> limpa ponteiro obsoleto e NAO resolve Sentry!
  const estadoDoPre = nsDo.get(nsDo.idFromName("sentry:7916645167"));
  void estadoDoPre;
  const repoDoPre = new RepositorioIssuesCoordenadorSql(
    nsDo.obterEstadoInstancia("sentry:7916645167")!.storage.sql,
  );
  repoDoPre.salvar({
    chave: "sentry:aresta-climb/aresta_db:7916645167",
    repositorio: "aresta-climb/aresta_db",
    numeroIssue: 2,
    urlIssue: "https://github.com/aresta-climb/aresta_db/issues/2",
    atualizadaEmMs: tempoFakeMs,
  });
  repoDoPre.salvar({
    chave: "sentry:7916645167",
    repositorio: "aresta-climb/aresta_db",
    numeroIssue: 2,
    urlIssue: "https://github.com/aresta-climb/aresta_db/issues/2",
    atualizadaEmMs: tempoFakeMs,
  });
  githubFake.fecharIssueSimulada(2, "not_planned");
  const rNotPlanned = await enviarWebhookGithubIssue("closed", 2, "not_planned");
  assertEquals(rNotPlanned.status, 200);
  assertEquals(rNotPlanned.dados.sincronizadoSentry, false);
  assertEquals(rNotPlanned.dados.motivoIgnorado, "fechamento_nao_concluido");
  assertEquals(sentryFake.atualizacoesStatus.length, 0);
  assertEquals(repoDoPre.obter("sentry:aresta-climb/aresta_db:7916645167"), null);
  assertEquals(repoDoPre.obter("sentry:7916645167"), null);

  // 2. Fechar duplicata #2 como duplicate -> NAO resolve Sentry!
  githubFake.fecharIssueSimulada(2, "duplicate");
  const rDuplicate = await enviarWebhookGithubIssue("closed", 2, "duplicate");
  assertEquals(rDuplicate.dados.sincronizadoSentry, false);
  assertEquals(rDuplicate.dados.motivoIgnorado, "fechamento_nao_concluido");
  assertEquals(sentryFake.atualizacoesStatus.length, 0);

  // 3. Fechar duplicata #2 como completed enquanto #1 ainda esta aberta -> NAO resolve Sentry e aponta SQLite para #1!
  githubFake.fecharIssueSimulada(2, "completed");
  const rOutraAberta = await enviarWebhookGithubIssue("closed", 2, "completed");
  assertEquals(rOutraAberta.dados.sincronizadoSentry, false);
  assertEquals(rOutraAberta.dados.motivoIgnorado, "outra_issue_aberta");
  assertEquals(sentryFake.atualizacoesStatus.length, 0);
  const repoDo = new RepositorioIssuesCoordenadorSql(
    nsDo.obterEstadoInstancia("sentry:7916645167")!.storage.sql,
  );
  assertEquals(repoDo.obter("sentry:aresta-climb/aresta_db:7916645167")?.numeroIssue, 1);

  // 4. Fechar a ULTIMA issue aberta (#1) como completed -> resolve Sentry normalmente!
  githubFake.fecharIssueSimulada(1, "completed");
  const rUltima = await enviarWebhookGithubIssue("closed", 1, "completed");
  assertEquals(rUltima.dados.sincronizadoSentry, true);
  assertEquals(sentryFake.atualizacoesStatus.length, 1);
  assertEquals(sentryFake.atualizacoesStatus[0].novoStatus, "resolved");

  // 5. Sentry envia issue.unresolved com #2 fechada como not_planned e #1 como completed -> reabre SOMENTE #1 (nunca #2)!
  githubFake.fecharIssueSimulada(2, "not_planned");
  tempoFakeMs += 200_000;
  sentryFake.registrarEventoMaisRecenteIssue("7916645167", {
    release: "aresta-editor@0.7.1",
    level: "error",
    environment: "producao",
    tags: [["canal", "producao"]],
  });
  const corpoUnresolved = JSON.stringify({
    action: "unresolved",
    data: {
      issue: {
        id: "7916645167",
        title: "ModuleNotFoundError",
        level: "error",
        web_url: "https://aresta-climb.sentry.io/issues/7916645167/",
        project: { slug: "aresta-editor" },
      },
    },
  });
  const sigUnres = await assinarHmacSha256Hex(envComDo.SENTRY_WEBHOOK_SECRET, corpoUnresolved);
  const rUnres = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      headers: { "sentry-hook-signature": sigUnres, "sentry-hook-resource": "issue" },
      body: corpoUnresolved,
    }),
    envComDo,
  );
  assertEquals(rUnres.status, 200);
  assertEquals(githubFake.issuesCriadas[0].estado, "open");
  assertEquals(githubFake.issuesCriadas[1].estado, "closed");

  // 6. Humano reabre #1 -> sincroniza unresolved no Sentry e atualiza SQLite para #1
  const rReopen = await enviarWebhookGithubIssue("reopened", 1, null);
  assertEquals(rReopen.status, 200);
  assertEquals(sentryFake.atualizacoesStatus.at(-1)?.novoStatus, "unresolved");
  assertEquals(repoDo.obter("sentry:aresta-climb/aresta_db:7916645167")?.numeroIssue, 1);
});

Deno.test("alertas-worker: clientes HTTP externos aplicam AbortSignal.timeout e evitam travamento do cron em destino lento", async () => {
  const sinaisCapturados: Array<AbortSignal | null | undefined> = [];
  const fetchCapturandoSinal: typeof fetch = (_input, init) => {
    sinaisCapturados.push(init?.signal);
    return Promise.resolve(new Response(JSON.stringify({ id: "1", channel_id: "2", guild_id: "3", token: "tok" }), { status: 200 }));
  };

  const discord = new ClienteDiscordHttp(fetchCapturandoSinal, 2_000);
  await discord.enviarMensagemWebhook({ urlWebhook: "https://discord.com/api/webhooks/1/a", texto: "teste" });

  const ntfy = new ClienteNtfyHttp(fetchCapturandoSinal, 2_000);
  await ntfy.enviarNotificacaoPush({
    urlBase: "https://ntfy.arestaclimb.com",
    topico: "incidentes-prod",
    titulo: "t",
    mensagem: "m",
    prioridade: 4,
    tags: [],
    iconeUrl: "https://alertas.arestaclimb.com/icones/incidentes_prod.webp",
  });

  const waha = new ClienteWahaHttp(fetchCapturandoSinal, 2_000);
  await waha.enviarMensagemGrupo({
    urlBase: "https://waha.arestaclimb.com",
    chaveApi: "k",
    sessao: "default",
    chatId: "123@g.us",
    texto: "oi",
  });

  const resend = new ClienteResendHttp(fetchCapturandoSinal, 2_000);
  await resend.enviarEmailFallback({
    chaveApi: "re_1",
    remetente: "alerta@arestaclimb.com",
    destinatario: "dest@arestaclimb.com",
    assunto: "a",
    texto: "t",
    motivoFalhaWaha: "erro",
  });

  const sentry = new ClienteSentryHttp(fetchCapturandoSinal, 2_000);
  await sentry.atualizarStatusIssue({ tokenApi: "t", idIssueSentry: "1", novoStatus: "resolved" });
  await sentry.obterEventoMaisRecenteIssue({ tokenApi: "t", idIssueSentry: "1" });

  const parRsa = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const derRsa = new Uint8Array(await crypto.subtle.exportKey("pkcs8", parRsa.privateKey));
  const pemRsa = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...derRsa))}\n-----END PRIVATE KEY-----`;
  const github = new ClienteGithubAppHttp(fetchCapturandoSinal, () => 0, 2_000);
  await github.obterStepsFalhosWorkflowRun({
    clientId: "cid",
    privateKey: pemRsa,
    installationId: "1",
    repositorio: "aresta-climb/aresta_backend",
    runId: 99,
  });

  assertEquals(sinaisCapturados.length >= 8, true);
  for (const sinal of sinaisCapturados) {
    assertEquals(sinal instanceof AbortSignal, true);
  }

  // Simula ntfy travado (ex.: reinicio da VM): AbortSignal.timeout aborta rapido e cron emite ok sem travar
  const filaFake = new FilaRetentativasFake();
  await filaFake.enfileirar({
    id: "ntfy-lento",
    tipo: "enviar_notificacao_ntfy",
    criadoEmIso: "2026-12-25T00:00:00Z",
    tentativas: 1,
    dadosNtfy: {
      urlBase: "https://ntfy.arestaclimb.com",
      topico: "incidentes-prod",
      titulo: "Alerta",
      mensagem: "Corpo",
      prioridade: 4,
      tags: [],
      iconeUrl: "https://alertas.arestaclimb.com/icones/incidentes_prod.webp",
    },
  });
  const fetchTravado: typeof fetch = (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        reject(init.signal?.reason ?? new Error("AbortError"));
      });
    });
  const relatorCronsFake = new RelatorSentryCronsFake();
  const envCron: AmbienteAlertas = {
    ...criarAmbientePadrao(),
    SENTRY_DSN: "https://chave@o123.ingest.sentry.io/456",
    SENTRY_ENVIRONMENT: "producao",
    filaRetentativas: filaFake,
    clienteNtfy: new ClienteNtfyHttp(fetchTravado, 30),
    relatorSentryCrons: relatorCronsFake,
  };

  await executarCronAlertas(envCron, { cron: "*/5 * * * *" });

  assertEquals(relatorCronsFake.checkIns.map((c) => c.status), ["in_progress", "ok"]);
  assertEquals((await filaFake.listarPendentes()).length, 1);
});

Deno.test("alertas-worker: processarFilaRetentativas coordena retry Sentry via Durable Object, grava SQLite e rejeita acesso externo a rota interna", async () => {
  const tempoFakeMs = 8_000_000;
  const discordFake = new ClienteDiscordFake();
  const ntfyFake = new ClienteNtfyFake();
  const githubFake = new ClienteGithubAppFake(() => tempoFakeMs);
  const filaFake = new FilaRetentativasFake();

  const envBase: AmbienteAlertas = {
    ...criarAmbientePadrao(undefined, new ClienteResendFake(), discordFake),
    CANAL_ALERTAS_ATIVO: "discord",
    SENTRY_API_TOKEN: "sntrys_token",
    ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID: "app-id",
    ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY: "key",
    ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID: "123",
    clienteNtfy: ntfyFake,
    clienteGithubApp: githubFake,
    filaRetentativas: filaFake,
  };
  const nsDo = new NamespaceCoordenadorAlertasFake(
    (estado) => new CoordenadorAlertasDurableObject(estado, envBase),
  );
  const envComDo: AmbienteAlertas = { ...envBase, COORDENADOR_ALERTAS_DO: nsDo };

  // 1. Requisicao externa para a rota interna deve responder HTTP 404 sem acionar o Durable Object
  const respExterna = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/interno/reprocessar-issue-sentry", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ classificacao: { idIssueSentry: "7917202276" } }),
    }),
    envComDo,
  );
  assertEquals(respExterna.status, 404);
  assertEquals(nsDo.listarChavesInstanciadas().length, 0);
  assertEquals(githubFake.issuesCriadas.length, 0);

  // 2. Enfileira retry de issue Sentry e executa processarFilaRetentativas concorrentemente com event_alert
  const { classificarOcorrenciaSentry } = await import("../src/classificador_ambiente_sentry.ts");
  const cls = await classificarOcorrenciaSentry({
    issue: {
      id: "7917202276",
      title: "HttpException: Erro HTTP 404 ao consultar /rest/v1/estado_clima_picos",
      level: "fatal",
      project: { slug: "aresta-app" },
    },
    evento: {
      release: "app.escalada.croquis@0.7.4-dev+115",
      environment: "development",
      tags: [["git_sha", "636793c9"]],
    },
  });

  await filaFake.enfileirar({
    id: "retry-sentry-7917202276",
    tipo: "criar_issue_emergencia",
    criadoEmIso: "2026-12-25T09:00:00Z",
    tentativas: 1,
    dadosIssue: {
      repositorio: cls.repositorio,
      titulo: cls.tituloIssue,
      corpo: cls.corpoIssueMarkdown,
      labels: cls.labels,
      textoAlertaBase: cls.resumoAlertaTexto,
      classificacaoSentry: cls,
    },
  });

  const corpoWebhookConcorrente = JSON.stringify({
    action: "triggered",
    data: {
      event: {
        issue_id: "7917202276",
        project: 4512313345966080,
        title: "HttpException: Erro HTTP 404 ao consultar /rest/v1/estado_clima_picos",
        level: "fatal",
        release: "app.escalada.croquis@0.7.4-dev+115",
        environment: "development",
        tags: [["git_sha", "636793c9"]],
      },
    },
  });
  const sigConcorrente = await assinarHmacSha256Hex(
    envComDo.SENTRY_WEBHOOK_SECRET,
    corpoWebhookConcorrente,
  );

  await Promise.all([
    processarFilaRetentativas(envComDo),
    worker.fetch(
      new Request("https://alertas.arestaclimb.com/webhook/sentry", {
        method: "POST",
        headers: {
          "sentry-hook-signature": sigConcorrente,
          "sentry-hook-resource": "event_alert",
        },
        body: corpoWebhookConcorrente,
      }),
      envComDo,
    ),
  ]);

  // Apenas 1 issue criada, fila drenada, confirmacao enviada e ponteiro salvo no SQLite do DO
  assertEquals(githubFake.issuesCriadas.length, 1);
  assertEquals((await filaFake.listarPendentes()).length, 0);
  assertEquals(nsDo.listarChavesInstanciadas(), ["sentry:7917202276"]);

  const estadoDo = nsDo.obterEstadoInstancia("sentry:7917202276")!;
  const repoSql = new RepositorioIssuesCoordenadorSql(estadoDo.storage.sql);
  assertEquals(repoSql.obter("sentry:aresta-climb/aresta_app:7917202276")?.numeroIssue, 1);
  assertEquals(repoSql.obter("sentry:7917202276")?.numeroIssue, 1);
  assertEquals(
    discordFake.mensagensEnviadas.some((m) => m.texto.includes("ISSUE SINCRONIZADA")),
    true,
  );

  // 3. Falha do GitHub durante retry via DO preserva o item na fila sem descarte
  githubFake.deveFalhar = true;
  const clsFalha = await classificarOcorrenciaSentry({
    issue: {
      id: "7917209999",
      title: "Erro persistente GitHub",
      level: "error",
      project: { slug: "aresta-app" },
    },
    evento: {
      release: "app.escalada.croquis@0.7.4-dev+115",
      environment: "development",
    },
  });
  await filaFake.enfileirar({
    id: "retry-falha-gh",
    tipo: "criar_issue_emergencia",
    criadoEmIso: "2026-12-25T09:05:00Z",
    tentativas: 1,
    dadosIssue: {
      repositorio: clsFalha.repositorio,
      titulo: clsFalha.tituloIssue,
      corpo: clsFalha.corpoIssueMarkdown,
      labels: clsFalha.labels,
      textoAlertaBase: clsFalha.resumoAlertaTexto,
      classificacaoSentry: clsFalha,
    },
  });

  await processarFilaRetentativas(envComDo);
  assertEquals((await filaFake.listarPendentes()).length, 1);
});

Deno.test("alertas-worker: POST /api/v1/alertas exige ALERTAS_INTERNAL_TOKEN valido e encaminha alertas de seguranca do Fixalog para incidentes_prod", async () => {
  const discordFake = new ClienteDiscordFake();
  const ntfyFake = new ClienteNtfyFake();
  const env: AmbienteAlertas = {
    ...criarAmbientePadrao(undefined, new ClienteResendFake(), discordFake),
    CANAL_ALERTAS_ATIVO: "discord",
    ALERTAS_INTERNAL_TOKEN: "token-secreto-interno-alertas-32bytes",
    clienteNtfy: ntfyFake,
  };

  // 1. Sem token -> 401
  const resSemToken = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/api/v1/alertas", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        origem: "fixalog-worker",
        tipo_evento: "DENUNCIA_LAUDO",
        motivo: "Spam",
      }),
    }),
    env,
  );
  assertEquals(resSemToken.status, 401);

  // 2. Token incorreto -> 401
  const resTokenErrado = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/api/v1/alertas", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token-invalido-00000000000000000000",
      },
      body: JSON.stringify({
        origem: "fixalog-worker",
        tipo_evento: "DENUNCIA_LAUDO",
        motivo: "Spam",
      }),
    }),
    env,
  );
  assertEquals(resTokenErrado.status, 401);

  // 3. Payload invalido (sem campos obrigatorios) -> 400
  const resInvalido = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/api/v1/alertas", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${env.ALERTAS_INTERNAL_TOKEN}`,
      },
      body: JSON.stringify({ origem: "fixalog-worker" }),
    }),
    env,
  );
  assertEquals(resInvalido.status, 400);

  // 4. Alerta autenticado valido -> despacha para Discord + ntfy (incidentes_prod, prio 5 em CSAM/fatal)
  const resOk = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/api/v1/alertas", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${env.ALERTAS_INTERNAL_TOKEN}`,
      },
      body: JSON.stringify({
        origem: "fixalog-worker",
        tipo_evento: "BLOQUEIO_CSAM_NSFW",
        nivel: "error",
        id_sessao: "sessao_alerta_1",
        versao: 2,
        user_id: "usr_autor",
        motivo: "WORKERS_AI_S12_NSFW",
        detalhes: "Mídia bloqueada: foto_1.webp",
      }),
    }),
    env,
  );
  assertEquals(resOk.status, 200);
  assertEquals(discordFake.mensagensEnviadas.length, 1);
  assertStringIncludes(discordFake.mensagensEnviadas[0].texto, "BLOQUEIO_CSAM_NSFW");
  assertStringIncludes(discordFake.mensagensEnviadas[0].texto, "https://fixalog.app/v/sessao_alerta_1");
  assertEquals(ntfyFake.notificacoesEnviadas.length, 1);
  assertEquals(ntfyFake.notificacoesEnviadas[0].topico, "incidentes-prod");
  assertEquals(ntfyFake.notificacoesEnviadas[0].prioridade, 5);
});

Deno.test("alertas-worker: ClienteWahaHttp envia cabecalhos CF-Access-Client-Id e CF-Access-Client-Secret quando configurados", async () => {
  const cabecalhosCapturados: Headers[] = [];
  const fetchSpy: typeof fetch = (_input, init) => {
    cabecalhosCapturados.push(new Headers(init?.headers));
    return Promise.resolve(new Response(JSON.stringify({ id: "ok" }), { status: 201 }));
  };
  const cliente = new ClienteWahaHttp(fetchSpy);
  const res = await cliente.enviarMensagemGrupo({
    urlBase: "https://waha.arestaclimb.com",
    chaveApi: "waha-key",
    chatId: "123@g.us",
    texto: "Teste Zero Trust",
    cfAccessClientId: "client-id-abc.access",
    cfAccessClientSecret: "client-secret-xyz",
  });
  assertEquals(res.sucesso, true);
  assertEquals(cabecalhosCapturados[0].get("CF-Access-Client-Id"), "client-id-abc.access");
  assertEquals(cabecalhosCapturados[0].get("CF-Access-Client-Secret"), "client-secret-xyz");
  assertEquals(cabecalhosCapturados[0].get("X-Api-Key"), "waha-key");
});

Deno.test("alertas-worker: workflow_run inclui display_title e event no alerta e na GitHub Issue quando presentes", async () => {
  const discordFake = new ClienteDiscordFake();
  const ntfyFake = new ClienteNtfyFake();
  const githubFake = new ClienteGithubAppFake();
  const resendFake = new ClienteResendFake();
  const env = criarAmbientePadrao(undefined, resendFake, discordFake);
  env.CANAL_ALERTAS_ATIVO = "discord";
  env.ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID = "app-id";
  env.ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY = "key";
  env.ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID = "123";
  env.clienteNtfy = ntfyFake;
  env.clienteGithubApp = githubFake;
  githubFake.definirStepsFalhosWorkflowRun(51235844094, ["Obter Arquivos Alterados"]);

  const corpoComContexto = JSON.stringify({
    action: "completed",
    repository: { full_name: "aresta-climb/aresta_db" },
    workflow_run: {
      id: 51235844094,
      name: "Integrador de Pull Requests",
      path: ".github/workflows/pr-integrator.yml",
      head_branch: "main",
      event: "issue_comment",
      display_title: "feat(i18n): tradução piloto completa (PEA-0023 Fase 3)",
      conclusion: "failure",
      html_url: "https://github.com/aresta-climb/aresta_db/actions/runs/51235844094",
      head_commit: {
        message: "Merge pull request #151 from aresta-climb/feat/pea-0023",
        author: { name: "aresta-climb-bot[bot]" },
      },
    },
  });
  const sig1 = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, corpoComContexto);
  const res1 = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "workflow_run", "x-hub-signature-256": `sha256=${sig1}` },
      body: corpoComContexto,
    }),
    env,
  );
  assertEquals(res1.status, 200);
  const textoDiscord1 = discordFake.mensagensEnviadas[0].texto;
  assertStringIncludes(
    textoDiscord1,
    "• *Execução:* feat(i18n): tradução piloto completa (PEA-0023 Fase 3)",
  );
  assertStringIncludes(textoDiscord1, "• *Evento:* `issue_comment`");

  const issue1 = githubFake.issuesCriadas[0];
  assertStringIncludes(
    issue1.corpo,
    "- **Execução:** feat(i18n): tradução piloto completa (PEA-0023 Fase 3)",
  );
  assertStringIncludes(issue1.corpo, "- **Evento:** `issue_comment`");

  // Sem display_title nem event no payload, omite as linhas opcionais sem gerar campos vazios
  githubFake.definirStepsFalhosWorkflowRun(51235844095, ["Checkout do Repositório"]);
  const corpoSemContexto = JSON.stringify({
    action: "completed",
    repository: { full_name: "aresta-climb/aresta_db" },
    workflow_run: {
      id: 51235844095,
      name: "Deploy para Cloudflare R2 e D1",
      path: ".github/workflows/deploy.yml",
      head_branch: "main",
      conclusion: "failure",
      html_url: "https://github.com/aresta-climb/aresta_db/actions/runs/51235844095",
      head_commit: { message: "feat: atualiza catalogo", author: { name: "Renato" } },
    },
  });
  const sig2 = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, corpoSemContexto);
  const res2 = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "workflow_run", "x-hub-signature-256": `sha256=${sig2}` },
      body: corpoSemContexto,
    }),
    env,
  );
  assertEquals(res2.status, 200);
  const textoDiscord2 = discordFake.mensagensEnviadas[1].texto;
  assertEquals(textoDiscord2.includes("*Execução:*"), false);
  assertEquals(textoDiscord2.includes("*Evento:*"), false);
  const issue2 = githubFake.issuesCriadas[1];
  assertEquals(issue2.corpo.includes("**Execução:**"), false);
  assertEquals(issue2.corpo.includes("**Evento:**"), false);
});

Deno.test("alertas-worker: reporta ao Sentry quando acionamento do fallback Resend ocorre ou falha", async () => {
  const discordFake = new ClienteDiscordFake();
  discordFake.deveFalhar = true;
  const resendFake = new ClienteResendFake();
  const sentryFake = new RelatorSentryFake();

  const env: AmbienteAlertas = {
    DISCORD_WEBHOOK_EMERGENCIAS_URL: "https://discord.com/api/webhooks/1/emerg",
    SENTRY_WEBHOOK_SECRET: "seg-sentry",
    GITHUB_WEBHOOK_SECRET: "seg-github",
    SENTRY_DSN: "https://chave@o1.ingest.sentry.io/99",
    RESEND_API_KEY: "re_key",
    ALERTAS_INTERNAL_TOKEN: "token-interno-seguro-teste-32bytes",
    clienteDiscord: discordFake,
    clienteResend: resendFake,
    relatorSentry: sentryFake,
  };

  const payload = JSON.stringify({
    origem: "fixalog-worker",
    tipo_evento: "csam_detectado",
    nivel: "fatal",
    id_sessao: "sess_1",
    versao: 1,
    motivo: "Deteccao critica",
  });

  // 1. Resend entrega com sucesso -> reporta warning de contingencia no Sentry
  const resWarning = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/api/v1/alertas", {
      method: "POST",
      headers: { Authorization: "Bearer token-interno-seguro-teste-32bytes" },
      body: payload,
    }),
    env,
  );
  assertEquals(resWarning.status, 200);
  assertEquals(sentryFake.eventos.length, 1);
  assertEquals(sentryFake.eventos[0].nivel, "warning");
  assertEquals(sentryFake.eventos[0].tags.canal_contingencia, "resend");
  assertEquals(sentryFake.eventos[0].tags.sucesso_resend, "true");

  // 2. Resend tambem falha -> reporta error no Sentry
  resendFake.deveFalhar = true;
  const resErro = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/api/v1/alertas", {
      method: "POST",
      headers: { Authorization: "Bearer token-interno-seguro-teste-32bytes" },
      body: payload,
    }),
    env,
  );
  assertEquals(resErro.status, 200);
  assertEquals(sentryFake.eventos.length, 2);
  assertEquals(sentryFake.eventos[1].nivel, "error");
  assertEquals(sentryFake.eventos[1].tags.sucesso_resend, "false");
});

Deno.test("alertas-worker: processarFilaRetentativas falha explicitamente quando Durable Object retorna HTTP nao-2xx", async () => {
  const { classificarOcorrenciaSentry } = await import(
    "../src/classificador_ambiente_sentry.ts"
  );
  const filaFake = new FilaRetentativasFake();
  const githubFake = new ClienteGithubAppFake();
  const clsDo = await classificarOcorrenciaSentry({
    issue: {
      id: "999111",
      title: "Crash DO",
      level: "fatal",
      project: { slug: "aresta-app" },
    },
    evento: {
      release: "app.escalada.croquis@1.0.0+1",
      environment: "production",
    },
  });
  await filaFake.enfileirar({
    id: "retry-do-503",
    criadoEmIso: "2026-12-27T00:00:00.000Z",
    tentativas: 0,
    tipo: "criar_issue_emergencia",
    dadosIssue: {
      repositorio: clsDo.repositorio,
      titulo: clsDo.tituloIssue,
      corpo: clsDo.corpoIssueMarkdown,
      labels: clsDo.labels,
      textoAlertaBase: clsDo.resumoAlertaTexto,
      classificacaoSentry: clsDo,
    },
  });

  const envComDoFalho: AmbienteAlertas = {
    SENTRY_WEBHOOK_SECRET: "seg",
    GITHUB_WEBHOOK_SECRET: "gh",
    RESEND_API_KEY: "re",
    ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID: "cid",
    ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY: "pk",
    ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID: "1",
    filaRetentativas: filaFake,
    clienteGithubApp: githubFake,
    COORDENADOR_ALERTAS_DO: {
      idFromName: (nome: string) => nome,
      get: () => ({
        fetch: () => Promise.resolve(new Response("erro interno DO", { status: 503 })),
      }),
    },
  };

  await assertRejects(
    () => processarFilaRetentativas(envComDoFalho),
    Error,
    "HTTP 503",
  );
  assertEquals((await filaFake.listarPendentes()).length, 1);
});

Deno.test("alertas-worker: allowlist de producao inclui smoke-pos-deploy-borda e demais workflows/releases roteiam para bugs_pre_prod silencioso (prio 2) com auto-fechamento", async () => {
  const discordFake = new ClienteDiscordFake();
  const ntfyFake = new ClienteNtfyFake();
  const githubFake = new ClienteGithubAppFake();
  const env: AmbienteAlertas = {
    ...criarAmbientePadrao(undefined, undefined, discordFake),
    clienteNtfy: ntfyFake,
    clienteGithubApp: githubFake,
    ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID: "cid",
    ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY: "pk",
    ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID: "1",
  };

  // 1. Timeout em workflow recorrente de Robô Caótico na main -> bugs_pre_prod silencioso (prio 2)
  const corpoCaosTimeout = JSON.stringify({
    action: "completed",
    repository: { full_name: "aresta-climb/aresta_app" },
    workflow_run: {
      id: 90101,
      name: "Robô Caótico Diário (15 min)",
      path: ".github/workflows/robo-caotico-diario.yml",
      conclusion: "timed_out",
      head_branch: "main",
      event: "schedule",
      html_url: "https://github.com/aresta-climb/aresta_app/actions/runs/90101",
      head_commit: { message: "chore: ci", author: { name: "Renato" } },
    },
  });
  const sig1 = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, corpoCaosTimeout);
  const res1 = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "workflow_run", "x-hub-signature-256": `sha256=${sig1}` },
      body: corpoCaosTimeout,
    }),
    env,
  );
  assertEquals(res1.status, 200);
  assertEquals(discordFake.mensagensEnviadas[0].urlWebhook, env.DISCORD_WEBHOOK_BUGS_URL);
  assertEquals(ntfyFake.notificacoesEnviadas[0].topico, "bugs-pre-prod");
  assertEquals(ntfyFake.notificacoesEnviadas[0].prioridade, 2);
  assertEquals(
    githubFake.issuesCriadas[0].titulo,
    "🧪 [FALHA DE CI PRÉ-PROD] Robô Caótico Diário (15 min) (main)",
  );
  assertEquals(githubFake.issuesCriadas[0].labels, ["origem:teste", "bug", "prioridade:p2-media"]);

  // 2. Retorno ao verde fecha automaticamente a issue pré-prod
  const corpoCaosVerde = JSON.stringify({
    action: "completed",
    repository: { full_name: "aresta-climb/aresta_app" },
    workflow_run: {
      id: 90102,
      name: "Robô Caótico Diário (15 min)",
      path: ".github/workflows/robo-caotico-diario.yml",
      conclusion: "success",
      head_branch: "main",
      html_url: "https://github.com/aresta-climb/aresta_app/actions/runs/90102",
    },
  });
  const sig2 = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, corpoCaosVerde);
  const res2 = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "workflow_run", "x-hub-signature-256": `sha256=${sig2}` },
      body: corpoCaosVerde,
    }),
    env,
  );
  assertEquals(res2.status, 200);
  assertEquals(githubFake.issuesCriadas[0].estado, "closed");

  // 3. Falha em qualquer etapa de release_new_app_version.yml (inclusive publicação Android) -> bugs_pre_prod silencioso (prio 2)
  githubFake.definirStepsFalhosWorkflowRun(90104, ["Upload para Google Play Console"]);
  const corpoReleasePub = JSON.stringify({
    action: "completed",
    repository: { full_name: "aresta-climb/aresta_app" },
    workflow_run: {
      id: 90104,
      name: "Unified App Release",
      path: ".github/workflows/release_new_app_version.yml",
      conclusion: "failure",
      head_branch: "main",
      html_url: "https://github.com/aresta-climb/aresta_app/actions/runs/90104",
      head_commit: { message: "Lançar versão", author: { name: "Renato" } },
    },
  });
  const sig4 = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, corpoReleasePub);
  const res4 = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "workflow_run", "x-hub-signature-256": `sha256=${sig4}` },
      body: corpoReleasePub,
    }),
    env,
  );
  assertEquals(res4.status, 200);
  assertEquals(discordFake.mensagensEnviadas[1].urlWebhook, env.DISCORD_WEBHOOK_BUGS_URL);
  assertEquals(ntfyFake.notificacoesEnviadas[1].topico, "bugs-pre-prod");
  assertEquals(ntfyFake.notificacoesEnviadas[1].prioridade, 2);
  assertEquals(
    githubFake.issuesCriadas[1].titulo,
    "🧪 [FALHA DE CI PRÉ-PROD] Unified App Release (main)",
  );
  assertEquals(githubFake.issuesCriadas[1].labels, ["origem:teste", "bug", "prioridade:p2-media"]);

  // 4. smoke-pos-deploy-borda.yml na main (inclusive timed_out) -> incidentes_prod P0 (prio 5) e auto-fecha no verde
  githubFake.definirStepsFalhosWorkflowRun(90105, ["Executar Smoke Sintético Read-Only"]);
  const corpoSmokeBorda = JSON.stringify({
    action: "completed",
    repository: { full_name: "aresta-climb/aresta_backend" },
    workflow_run: {
      id: 90105,
      name: "Smoke Sintético Pós-Deploy na Borda (Read-Only)",
      path: ".github/workflows/smoke-pos-deploy-borda.yml",
      conclusion: "timed_out",
      head_branch: "main",
      event: "schedule",
      html_url: "https://github.com/aresta-climb/aresta_backend/actions/runs/90105",
      head_commit: { message: "chore: smoke", author: { name: "Renato" } },
    },
  });
  const sig5 = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, corpoSmokeBorda);
  const res5 = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "workflow_run", "x-hub-signature-256": `sha256=${sig5}` },
      body: corpoSmokeBorda,
    }),
    env,
  );
  assertEquals(res5.status, 200);
  assertEquals(discordFake.mensagensEnviadas[2].urlWebhook, env.DISCORD_WEBHOOK_EMERGENCIAS_URL);
  assertEquals(ntfyFake.notificacoesEnviadas[2].topico, "incidentes-prod");
  assertEquals(ntfyFake.notificacoesEnviadas[2].prioridade, 5);
  assertEquals(
    githubFake.issuesCriadas[2].titulo,
    "🚨 [FALHA DE DEPLOY/CI] Smoke Sintético Pós-Deploy na Borda (Read-Only) (main)",
  );
  assertEquals(githubFake.issuesCriadas[2].labels, [
    "origem:producao",
    "emergencia",
    "prioridade:p0-critica",
  ]);

  const corpoSmokeBordaVerde = JSON.stringify({
    action: "completed",
    repository: { full_name: "aresta-climb/aresta_backend" },
    workflow_run: {
      id: 90106,
      name: "Smoke Sintético Pós-Deploy na Borda (Read-Only)",
      path: ".github/workflows/smoke-pos-deploy-borda.yml",
      conclusion: "success",
      head_branch: "main",
      html_url: "https://github.com/aresta-climb/aresta_backend/actions/runs/90106",
    },
  });
  const sig6 = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, corpoSmokeBordaVerde);
  const res6 = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "workflow_run", "x-hub-signature-256": `sha256=${sig6}` },
      body: corpoSmokeBordaVerde,
    }),
    env,
  );
  assertEquals(res6.status, 200);
  assertEquals(githubFake.issuesCriadas[2].estado, "closed");

  // 5. smoke-pos-deploy-borda.yml em branch de feature -> ignorado
  const corpoSmokeBordaFeat = JSON.stringify({
    action: "completed",
    repository: { full_name: "aresta-climb/aresta_backend" },
    workflow_run: {
      id: 90107,
      name: "Smoke Sintético Pós-Deploy na Borda (Read-Only)",
      path: ".github/workflows/smoke-pos-deploy-borda.yml",
      conclusion: "failure",
      head_branch: "feat/teste-smoke",
      html_url: "https://github.com/aresta-climb/aresta_backend/actions/runs/90107",
    },
  });
  const sig7 = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, corpoSmokeBordaFeat);
  const res7 = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "workflow_run", "x-hub-signature-256": `sha256=${sig7}` },
      body: corpoSmokeBordaFeat,
    }),
    env,
  );
  assertEquals((await res7.json()).ignorado, true);
});

Deno.test("GitHub webhook workflow_run: cancelled em schedule exige 2 falhas seguidas antes de abrir issue", async () => {
  const discordFake = new ClienteDiscordFake();
  const ntfyFake = new ClienteNtfyFake();
  const githubFake = new ClienteGithubAppFake();
  const relatorSentryFake = new RelatorSentryFake();
  const env: AmbienteAlertas = {
    ...criarAmbientePadrao(undefined, undefined, discordFake),
    clienteNtfy: ntfyFake,
    clienteGithubApp: githubFake,
    relatorSentry: relatorSentryFake,
    SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
    ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID: "cid",
    ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY: "pk",
    ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID: "1",
  };

  // 1. Primeiro cancelamento isolado após sucesso -> ignorado (sem issue nem alerta)
  githubFake.definirStatusWorkflowRecorrente(
    "aresta-climb/aresta_app",
    "auditoria-mutacao-recorrente.yml",
    "active",
    [
      { id: 8801, conclusao: "cancelled", evento: "schedule", criadoEmIso: "2026-12-28T08:00:00Z" },
      { id: 8800, conclusao: "success", evento: "schedule", criadoEmIso: "2026-12-27T08:00:00Z" },
    ],
  );
  const corpoPrimeiroCancel = JSON.stringify({
    action: "completed",
    repository: { full_name: "aresta-climb/aresta_app" },
    workflow_run: {
      id: 8801,
      name: "Auditoria de Mutation Testing (App)",
      path: ".github/workflows/auditoria-mutacao-recorrente.yml",
      conclusion: "cancelled",
      head_branch: "main",
      event: "schedule",
      html_url: "https://github.com/aresta-climb/aresta_app/actions/runs/8801",
      head_commit: { message: "chore: ci", author: { name: "Renato" } },
    },
  });
  const sig1 = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, corpoPrimeiroCancel);
  const res1 = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "workflow_run", "x-hub-signature-256": `sha256=${sig1}` },
      body: corpoPrimeiroCancel,
    }),
    env,
  );
  assertEquals(res1.status, 200);
  assertEquals((await res1.json()).ignorado, true);
  assertEquals(githubFake.issuesCriadas.length, 0);
  assertEquals(discordFake.mensagensEnviadas.length, 0);

  // 2. Segundo cancelamento seguido -> abre issue pré-prod e notifica bugs_pre_prod
  githubFake.definirStatusWorkflowRecorrente(
    "aresta-climb/aresta_app",
    "auditoria-mutacao-recorrente.yml",
    "active",
    [
      { id: 8802, conclusao: "cancelled", evento: "schedule", criadoEmIso: "2026-12-29T08:00:00Z" },
      { id: 8801, conclusao: "cancelled", evento: "schedule", criadoEmIso: "2026-12-28T08:00:00Z" },
    ],
  );
  const corpoSegundoCancel = JSON.stringify({
    action: "completed",
    repository: { full_name: "aresta-climb/aresta_app" },
    workflow_run: {
      id: 8802,
      name: "Auditoria de Mutation Testing (App)",
      path: ".github/workflows/auditoria-mutacao-recorrente.yml",
      conclusion: "cancelled",
      head_branch: "main",
      event: "schedule",
      html_url: "https://github.com/aresta-climb/aresta_app/actions/runs/8802",
      head_commit: { message: "chore: ci", author: { name: "Renato" } },
    },
  });
  const sig2 = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, corpoSegundoCancel);
  const res2 = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "workflow_run", "x-hub-signature-256": `sha256=${sig2}` },
      body: corpoSegundoCancel,
    }),
    env,
  );
  assertEquals(res2.status, 200);
  assertEquals(githubFake.issuesCriadas.length, 1);
  assertEquals(
    githubFake.issuesCriadas[0].titulo,
    "🧪 [FALHA DE CI PRÉ-PROD] Auditoria de Mutation Testing (App) (main)",
  );
  assertEquals(ntfyFake.notificacoesEnviadas[0].topico, "bugs-pre-prod");

  // 3. Cancelamento em evento push/pull_request continua sempre ignorado
  const corpoCancelPush = JSON.stringify({
    action: "completed",
    repository: { full_name: "aresta-climb/aresta_app" },
    workflow_run: {
      id: 8803,
      name: "Auditoria de Mutation Testing (App)",
      path: ".github/workflows/auditoria-mutacao-recorrente.yml",
      conclusion: "cancelled",
      head_branch: "main",
      event: "push",
      html_url: "https://github.com/aresta-climb/aresta_app/actions/runs/8803",
    },
  });
  const sig3 = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, corpoCancelPush);
  const res3 = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "workflow_run", "x-hub-signature-256": `sha256=${sig3}` },
      body: corpoCancelPush,
    }),
    env,
  );
  assertEquals((await res3.json()).ignorado, true);

  // 4. Falha HTTP ao consultar histórico reporta ao Sentry e não abre falso alerta
  githubFake.definirFalhaStatusWorkflowRecorrente("GitHub 502", 502);
  const sig4 = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, corpoSegundoCancel);
  const res4 = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "workflow_run", "x-hub-signature-256": `sha256=${sig4}` },
      body: corpoSegundoCancel,
    }),
    env,
  );
  assertEquals((await res4.json()).ignorado, true);
  assertEquals(relatorSentryFake.eventos.length, 1);
});

Deno.test("Cron diário (0 13 * * *): vigia dead-man's switch audita os 16 workflows recorrentes, abre issues e permite auto-close", async () => {
  const agoraMs = Date.parse("2026-12-28T13:00:00Z");
  const discordFake = new ClienteDiscordFake();
  const ntfyFake = new ClienteNtfyFake();
  const githubFake = new ClienteGithubAppFake(() => agoraMs);
  const relatorSentryFake = new RelatorSentryFake();
  const relatorCronsFake = new RelatorSentryCronsFake();
  const env: AmbienteAlertas = {
    ...criarAmbientePadrao(undefined, undefined, discordFake),
    clienteNtfy: ntfyFake,
    clienteGithubApp: githubFake,
    relatorSentry: relatorSentryFake,
    relatorSentryCrons: relatorCronsFake,
    SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
    ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID: "cid",
    ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY: "pk",
    ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID: "1",
    agoraMsFn: () => agoraMs,
  };

  // Cron de 5 min NÃO dispara vigia de workflows
  await executarCronAlertas(env, { cron: "*/5 * * * *" });
  assertEquals(githubFake.consultasStatusWorkflow.length, 0);

  // Configura 2 anomalias: 1 pré-prod desativado e 1 borda prod atrasado (> 36h)
  githubFake.definirStatusWorkflowRecorrente(
    "aresta-climb/fixalog",
    "robo-caotico-diario.yml",
    "disabled_inactivity",
    [],
  );
  githubFake.definirStatusWorkflowRecorrente(
    "aresta-climb/aresta_backend",
    "smoke-pos-deploy-borda.yml",
    "active",
    [
      {
        id: 7701,
        conclusao: "success",
        evento: "schedule",
        criadoEmIso: "2026-12-26T11:00:00Z",
        htmlUrl: "https://github.com/aresta-climb/aresta_backend/actions/runs/7701",
      },
    ],
  );

  await executarCronAlertas(env, { cron: "0 13 * * *" });

  assertEquals(githubFake.consultasStatusWorkflow.length, 16);
  assertEquals(githubFake.issuesCriadas.length, 2);

  const issueBorda = githubFake.issuesCriadas.find(
    (i) => i.repositorio === "aresta-climb/aresta_backend",
  )!;
  assertEquals(
    issueBorda.titulo,
    "🚨 [FALHA DE DEPLOY/CI] Smoke Sintético Pós-Deploy na Borda (Read-Only) (main)",
  );
  assertEquals(issueBorda.labels, ["origem:producao", "emergencia", "prioridade:p0-critica"]);

  const issueFixalog = githubFake.issuesCriadas.find(
    (i) => i.repositorio === "aresta-climb/fixalog",
  )!;
  assertEquals(
    issueFixalog.titulo,
    "🧪 [FALHA DE CI PRÉ-PROD] Robô Caótico Diário (15 min) (main)",
  );
  assertEquals(issueFixalog.labels, ["origem:teste", "bug", "prioridade:p2-media"]);
  assertEquals(discordFake.mensagensEnviadas.length, 2);
  assertEquals(ntfyFake.notificacoesEnviadas.length, 2);

  // Quando o workflow voltar a concluir com sucesso, o webhook workflow_run fecha automaticamente a issue aberta pelo vigia
  const corpoRetornoVerde = JSON.stringify({
    action: "completed",
    repository: { full_name: "aresta-climb/fixalog" },
    workflow_run: {
      id: 7702,
      name: "Robô Caótico Diário (15 min)",
      path: ".github/workflows/robo-caotico-diario.yml",
      conclusion: "success",
      head_branch: "main",
      html_url: "https://github.com/aresta-climb/fixalog/actions/runs/7702",
    },
  });
  const sig = await assinarHmacSha256Hex(env.GITHUB_WEBHOOK_SECRET, corpoRetornoVerde);
  const res = await worker.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/github", {
      method: "POST",
      headers: { "x-github-event": "workflow_run", "x-hub-signature-256": `sha256=${sig}` },
      body: corpoRetornoVerde,
    }),
    env,
  );
  assertEquals(res.status, 200);
  assertEquals(issueFixalog.estado, "closed");
  assertEquals(relatorSentryFake.eventos.length, 0);

  // Falha HTTP na consulta de saúde durante o cron é reportada ao Sentry sem derrubar os demais workflows
  githubFake.definirFalhaStatusWorkflowRecorrente("HTTP 503", 503);
  await executarCronAlertas(env, { cron: "0 13 * * *" });
  assertEquals(relatorSentryFake.eventos.length, 16);
});

Deno.test("ClienteGithubAppHttp: obterStatusWorkflowRecorrente consulta estado e execuções e trata erros HTTP/rede", async () => {
  const parRsa = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const pkcs8Bytes = new Uint8Array(await crypto.subtle.exportKey("pkcs8", parRsa.privateKey));
  const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...pkcs8Bytes))}\n-----END PRIVATE KEY-----`;

  const ghOk = new ClienteGithubAppHttp((input) => {
    const url = String(input);
    if (url.endsWith("/access_tokens")) {
      return Promise.resolve(new Response(JSON.stringify({ token: "ghs_ok" }), { status: 201 }));
    }
    if (url.includes("/runs?")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            workflow_runs: [
              {
                id: 501,
                conclusion: "cancelled",
                event: "schedule",
                created_at: "2026-12-28T05:00:00Z",
                html_url: "https://github.com/aresta-climb/aresta_app/actions/runs/501",
              },
            ],
          }),
          { status: 200 },
        ),
      );
    }
    return Promise.resolve(new Response(JSON.stringify({ state: "active" }), { status: 200 }));
  });

  const resOk = await ghOk.obterStatusWorkflowRecorrente({
    clientId: "cid",
    privateKey: pem,
    installationId: "1",
    repositorio: "aresta-climb/aresta_app",
    arquivoWorkflow: "robo-caotico-diario.yml",
    branch: "main",
    evento: "schedule",
    limite: 3,
  });
  assertEquals(resOk.sucesso, true);
  assertEquals(resOk.estadoWorkflow, "active");
  assertEquals(resOk.execucoesRecentes.length, 1);
  assertEquals(resOk.execucoesRecentes[0].conclusao, "cancelled");

  const ghErroWf = new ClienteGithubAppHttp((input) => {
    if (String(input).endsWith("/access_tokens")) {
      return Promise.resolve(new Response(JSON.stringify({ token: "ghs_ok" }), { status: 201 }));
    }
    return Promise.resolve(new Response("Not Found", { status: 404 }));
  });
  const resErroWf = await ghErroWf.obterStatusWorkflowRecorrente({
    clientId: "cid",
    privateKey: pem,
    installationId: "1",
    repositorio: "aresta-climb/aresta_app",
    arquivoWorkflow: "inexistente.yml",
  });
  assertEquals(resErroWf.sucesso, false);
  assertEquals(resErroWf.statusHttp, 404);

  const ghErroRuns = new ClienteGithubAppHttp((input) => {
    const url = String(input);
    if (url.endsWith("/access_tokens")) {
      return Promise.resolve(new Response(JSON.stringify({ token: "ghs_ok" }), { status: 201 }));
    }
    if (url.includes("/runs?")) {
      return Promise.resolve(new Response("Erro 502", { status: 502 }));
    }
    return Promise.resolve(new Response(JSON.stringify({ state: "active" }), { status: 200 }));
  });
  const resErroRuns = await ghErroRuns.obterStatusWorkflowRecorrente({
    clientId: "cid",
    privateKey: pem,
    installationId: "1",
    repositorio: "aresta-climb/aresta_app",
    arquivoWorkflow: "robo-caotico-diario.yml",
  });
  assertEquals(resErroRuns.sucesso, false);
  assertEquals(resErroRuns.statusHttp, 502);

  const ghRede = new ClienteGithubAppHttp(() => Promise.reject(new Error("Falha TLS")));
  const resRede = await ghRede.obterStatusWorkflowRecorrente({
    clientId: "cid",
    privateKey: pem,
    installationId: "1",
    repositorio: "aresta-climb/aresta_app",
    arquivoWorkflow: "robo-caotico-diario.yml",
  });
  assertEquals(resRede.sucesso, false);
  assertEquals(resRede.statusHttp, 0);
});

Deno.test("Cron 30 min (7,37 * * * *): orquestra os 5 ramos de failover Cloud Run, smoke semanal e alerta fatal em falha dupla", async () => {
  const hashValido = "b".repeat(64);
  const criarBytesEstado = (
    geradoEm: string,
    overrides: Partial<EstadoConsensoClima> = {},
  ): Uint8Array =>
    codificarEstadoConsensoClima({
      gerado_em: geradoEm,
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

  // Quinta-feira 2026-12-31 14:37:00Z (fora da janela de smoke semanal de terça 09:07 UTC)
  let agoraSimuladoMs = Date.parse("2026-12-31T14:37:00Z");
  const githubFake = new ClienteGithubAppFake(() => agoraSimuladoMs);
  const cloudRunFake = new ClienteCloudRunJobsFake();
  const bucketDinamicoFake = new BucketR2LeituraFake();
  const relatorSentryFake = new RelatorSentryFake();
  const relatorCronsFake = new RelatorSentryCronsFake();
  const discordFake = new ClienteDiscordFake();
  const ntfyFake = new ClienteNtfyFake();
  const filaFake = new FilaRetentativasFake();

  const env: AmbienteAlertas = {
    ...criarAmbientePadrao(undefined, new ClienteResendFake(), discordFake),
    CANAL_ALERTAS_ATIVO: "discord",
    SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
    ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID: "cid",
    ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY: "pk",
    ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID: "1",
    GCP_CLOUD_RUN_PROJECT_ID: "app-escalada-croquis",
    GCP_CLOUD_RUN_REGION: "us-central1",
    GCP_CLOUD_RUN_JOB_PIPELINES: "aresta-pipelines-producao",
    GCP_ALERTAS_CLOUD_RUN_SA_JSON: '{"client_email":"sa@proj.iam.gserviceaccount.com","private_key":"pk"}',
    DINAMICO_BUCKET: bucketDinamicoFake,
    filaRetentativas: filaFake,
    clienteGithubApp: githubFake,
    clienteCloudRunJobs: cloudRunFake,
    clienteDiscord: discordFake,
    clienteNtfy: ntfyFake,
    relatorSentry: relatorSentryFake,
    relatorSentryCrons: relatorCronsFake,
    agoraMsFn: () => agoraSimuladoMs,
  };

  // Estado fresco (30 min <= 45 min)
  bucketDinamicoFake.definirObjeto(
    CHAVE_ESTADO_CONSENSO_R2,
    criarBytesEstado("2026-12-31T14:07:00Z"),
  );

  // 0. Cron de 5 min NÃO dispara workflow_dispatch nem Cloud Run e usa o slug base
  await executarCronAlertas(env, { cron: "*/5 * * * *" });
  assertEquals(githubFake.disparosWorkflow.length, 0);
  assertEquals(cloudRunFake.execucoesSolicitadas.length, 0);
  assertEquals(relatorCronsFake.checkIns[0].monitorSlug, "aresta-alertas-worker");
  assertEquals(relatorCronsFake.checkIns[0].expressaoCron, "*/5 * * * *");

  // 1. RAMO SAUDÁVEL (<= 45 min): dispara GitHub Actions (204) sem acionar Cloud Run nem Sentry
  await (worker as any).scheduled(
    { cron: "7,37 * * * *", scheduledTime: agoraSimuladoMs },
    env,
    { waitUntil: () => {} },
  );
  assertEquals(githubFake.disparosWorkflow.length, 1);
  assertEquals(githubFake.disparosWorkflow[0].repositorio, "aresta-climb/aresta_pipelines");
  assertEquals(githubFake.disparosWorkflow[0].arquivoWorkflow, "coletar-datalake-estendido.yml");
  assertEquals(githubFake.disparosWorkflow[0].ref, "main");
  assertEquals(cloudRunFake.execucoesSolicitadas.length, 0);
  assertEquals(relatorSentryFake.eventos.length, 0);
  const checkIn30m = relatorCronsFake.checkIns.find((c) => c.expressaoCron === "7,37 * * * *");
  assertEquals(checkIn30m?.monitorSlug, "aresta-alertas-worker-disparo-datalake-30m");

  // Cron diário do vigia usa slug dedicado sem sobrescrever o schedule */5 no Sentry Crons
  await executarCronAlertas(env, { cron: "0 13 * * *" });
  const checkInVigia = relatorCronsFake.checkIns.find((c) => c.expressaoCron === "0 13 * * *");
  assertEquals(checkInVigia?.monitorSlug, "aresta-alertas-worker-vigia-workflows");

  // 2. RAMO FALHA NO DISPATCH GITHUB (<= 45 min + HTTP 403/500): aciona failover Cloud Run + erro no Sentry
  githubFake.definirFalhaDisparoWorkflow("HTTP 503: GitHub indisponível", 503);
  await (worker as any).scheduled(
    { cron: "7,37 * * * *", scheduledTime: agoraSimuladoMs },
    env,
    { waitUntil: () => {} },
  );
  assertEquals(githubFake.disparosWorkflow.length, 2);
  assertEquals(cloudRunFake.execucoesSolicitadas.length, 1);
  assertEquals(cloudRunFake.execucoesSolicitadas[0].motivo, "github_dispatch_falhou");
  assertEquals(relatorSentryFake.eventos.length, 1);
  assertEquals(relatorSentryFake.eventos[0].nivel, "error");
  assertEquals(relatorSentryFake.eventos[0].fingerprint, [
    "failover-cloud-run-pipelines",
    "github_dispatch_falhou",
  ]);
  assertEquals(relatorSentryFake.eventos[0].tags?.motivo, "github_dispatch_falhou");
  assertEquals(relatorSentryFake.eventos[0].tags?.idade_consenso_min, "30");
  assertEquals(relatorSentryFake.eventos[0].tags?.executor, "gcp_cloud_run");
  assertEquals(discordFake.mensagensEnviadas.length, 0);

  // 2b. Sem credencial GitHub configurada no ramo <= 45 min: NÃO retorna silenciosamente -> aciona failover Cloud Run!
  githubFake.definirFalhaDisparoWorkflow(null);
  const envSemGithub: AmbienteAlertas = {
    ...env,
    ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID: undefined,
    ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY: undefined,
    ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID: undefined,
    clienteGithubApp: undefined,
  };
  await executarCronAlertas(envSemGithub, { cron: "7,37 * * * *", scheduledTime: agoraSimuladoMs });
  assertEquals(cloudRunFake.execucoesSolicitadas.length, 2);
  assertEquals(cloudRunFake.execucoesSolicitadas[1].motivo, "github_dispatch_falhou");
  assertEquals(relatorSentryFake.eventos.length, 2);

  // 3. RAMO ATRASADO (> 45 min): pula GitHub Actions e aciona Cloud Run diretamente + erro no Sentry
  bucketDinamicoFake.definirObjeto(
    CHAVE_ESTADO_CONSENSO_R2,
    criarBytesEstado("2026-12-31T13:45:00Z"), // 52 min atrás
  );
  const disparosAntesAtrasado = githubFake.disparosWorkflow.length;
  await executarCronAlertas(env, { cron: "7,37 * * * *", scheduledTime: agoraSimuladoMs });
  assertEquals(githubFake.disparosWorkflow.length, disparosAntesAtrasado); // pulou GitHub!
  assertEquals(cloudRunFake.execucoesSolicitadas.length, 3);
  assertEquals(cloudRunFake.execucoesSolicitadas[2].motivo, "github_atrasado_ou_falhou");
  assertEquals(relatorSentryFake.eventos.length, 3);
  assertEquals(relatorSentryFake.eventos[2].fingerprint, [
    "failover-cloud-run-pipelines",
    "github_atrasado_ou_falhou",
  ]);
  assertEquals(relatorSentryFake.eventos[2].tags?.idade_consenso_min, "52");

  // 3b. Estado ausente (404) ou erro R2 ou binding ausente -> pula GitHub e aciona Cloud Run direto
  bucketDinamicoFake.removerObjeto(CHAVE_ESTADO_CONSENSO_R2);
  await executarCronAlertas(env, { cron: "7,37 * * * *", scheduledTime: agoraSimuladoMs });
  assertEquals(githubFake.disparosWorkflow.length, disparosAntesAtrasado);
  assertEquals(cloudRunFake.execucoesSolicitadas.length, 4);
  assertEquals(relatorSentryFake.eventos[3].tags?.idade_consenso_min, "ausente");

  bucketDinamicoFake.erroLeitura = new Error("R2 503");
  await executarCronAlertas(env, { cron: "7,37 * * * *", scheduledTime: agoraSimuladoMs });
  assertEquals(cloudRunFake.execucoesSolicitadas.length, 5);
  bucketDinamicoFake.erroLeitura = null;

  // 4. RAMO SMOKE SEMANAL (terça-feira 2026-12-29 09:07 UTC): aciona Cloud Run direto sem erro Sentry + check-in ok
  // Separação de relógios: scheduledTime identifica terça 09:07 UTC mesmo sem agoraMsFn (ou com agoraMsFn na terça)
  const tercaSmokeMs = Date.parse("2026-12-29T09:07:00Z");
  agoraSimuladoMs = tercaSmokeMs;
  const eventosAntesSmoke = relatorSentryFake.eventos.length;
  await (worker as any).scheduled(
    { cron: "7,37 * * * *", scheduledTime: tercaSmokeMs },
    env,
    { waitUntil: () => {} },
  );
  assertEquals(githubFake.disparosWorkflow.length, disparosAntesAtrasado); // pulou GitHub!
  assertEquals(cloudRunFake.execucoesSolicitadas.length, 6);
  assertEquals(cloudRunFake.execucoesSolicitadas[5].motivo, "smoke_semanal");
  assertEquals(relatorSentryFake.eventos.length, eventosAntesSmoke); // 0 erros em smoke OK!
  const checkInsSmokeOk = relatorCronsFake.checkIns.filter(
    (c) => c.monitorSlug === SLUG_MONITOR_SMOKE_SEMANAL_CLOUD_RUN,
  );
  assertEquals(checkInsSmokeOk.map((c) => c.status), ["in_progress", "ok"]);
  assertEquals(checkInsSmokeOk[0].expressaoCron, CRON_SMOKE_SEMANAL_CLOUD_RUN);

  // 4b. Falha no smoke semanal -> check-in error + evento Sentry fingerprint ["smoke-semanal-cloud-run-falha"]
  cloudRunFake.deveFalhar = true;
  cloudRunFake.statusFalha = 500;
  cloudRunFake.mensagemFalha = "Cloud Run timeout";
  await executarCronAlertas(env, { cron: "7,37 * * * *", scheduledTime: tercaSmokeMs });
  assertEquals(relatorSentryFake.eventos.length, eventosAntesSmoke + 1);
  assertEquals(relatorSentryFake.eventos.at(-1)?.nivel, "error");
  assertEquals(relatorSentryFake.eventos.at(-1)?.fingerprint, ["smoke-semanal-cloud-run-falha"]);
  const checkInsSmokePosFalha = relatorCronsFake.checkIns.filter(
    (c) => c.monitorSlug === SLUG_MONITOR_SMOKE_SEMANAL_CLOUD_RUN,
  );
  assertEquals(checkInsSmokePosFalha.at(-1)?.status, "error");

  // 5. RAMO FALHA DUPLA (fora do smoke + estado atrasado/GitHub falho + Cloud Run falho) -> Sentry fatal + incidentes_prod prioridade 5
  agoraSimuladoMs = Date.parse("2026-12-31T14:37:00Z");
  bucketDinamicoFake.definirObjeto(
    CHAVE_ESTADO_CONSENSO_R2,
    criarBytesEstado("2026-12-31T13:00:00Z"), // 97 min atrás
  );
  await executarCronAlertas(env, { cron: "7,37 * * * *", scheduledTime: agoraSimuladoMs });
  assertEquals(relatorSentryFake.eventos.at(-1)?.nivel, "fatal");
  assertEquals(relatorSentryFake.eventos.at(-1)?.fingerprint, [
    "failover-cloud-run-pipelines-falha-dupla",
    "github_atrasado_ou_falhou",
  ]);
  assertEquals(relatorSentryFake.eventos.at(-1)?.tags?.falha_dupla, "true");
  assertEquals(discordFake.mensagensEnviadas.length, 1);
  assertEquals(ntfyFake.notificacoesEnviadas.length, 1);
  assertEquals(ntfyFake.notificacoesEnviadas[0].topico, "incidentes-prod");
  assertEquals(ntfyFake.notificacoesEnviadas[0].prioridade, 5);

  // 5b. Separação de relógios: scheduledTime (14:37Z = 30 min) vs agoraMsFn (14:55Z = 48 min > 45 min) -> usa agoraMsFn para idade!
  cloudRunFake.deveFalhar = false;
  bucketDinamicoFake.definirObjeto(
    CHAVE_ESTADO_CONSENSO_R2,
    criarBytesEstado("2026-12-31T14:07:00Z"),
  );
  const disparosAntesSkew = githubFake.disparosWorkflow.length;
  agoraSimuladoMs = Date.parse("2026-12-31T14:55:00Z"); // 48 min real > 45 min
  await executarCronAlertas(env, {
    cron: "7,37 * * * *",
    scheduledTime: Date.parse("2026-12-31T14:37:00Z"), // slot agendado há 18 min (30 min do consenso)
  });
  assertEquals(githubFake.disparosWorkflow.length, disparosAntesSkew); // pulou GitHub pois idade real é 48 min!
  assertEquals(relatorSentryFake.eventos.at(-1)?.tags?.idade_consenso_min, "48");

  // 5c. Falha dupla também quando DINAMICO_BUCKET está ausente sem credenciais Cloud Run (sem fallback silencioso)
  const envSemBucketNemSa: AmbienteAlertas = {
    ...env,
    DINAMICO_BUCKET: undefined,
    GCP_ALERTAS_CLOUD_RUN_SA_JSON: undefined,
    clienteCloudRunJobs: undefined,
  };
  await executarCronAlertas(envSemBucketNemSa, {
    cron: "7,37 * * * *",
    scheduledTime: agoraSimuladoMs,
  });
  assertEquals(relatorSentryFake.eventos.at(-1)?.nivel, "fatal");
  assertEquals(ntfyFake.notificacoesEnviadas.length, 2);
});

Deno.test("ClienteGithubAppHttp: dispararWorkflowDispatch envia POST /dispatches (204) e trata erros HTTP/rede", async () => {
  const parRsa = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const pkcs8Bytes = new Uint8Array(await crypto.subtle.exportKey("pkcs8", parRsa.privateKey));
  const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...pkcs8Bytes))}\n-----END PRIVATE KEY-----`;

  let urlChamada = "";
  let corpoChamado = "";
  const ghOk = new ClienteGithubAppHttp((input, init) => {
    const url = String(input);
    if (url.endsWith("/access_tokens")) {
      return Promise.resolve(new Response(JSON.stringify({ token: "ghs_ok" }), { status: 201 }));
    }
    urlChamada = url;
    corpoChamado = String(init?.body ?? "");
    return Promise.resolve(new Response(null, { status: 204 }));
  });

  const resOk = await ghOk.dispararWorkflowDispatch({
    clientId: "cid",
    privateKey: pem,
    installationId: "1",
    repositorio: "aresta-climb/aresta_pipelines",
    arquivoWorkflow: "coletar-datalake-estendido.yml",
    ref: "main",
  });
  assertEquals(resOk.sucesso, true);
  assertEquals(resOk.statusHttp, 204);
  assertEquals(
    urlChamada,
    "https://api.github.com/repos/aresta-climb/aresta_pipelines/actions/workflows/coletar-datalake-estendido.yml/dispatches",
  );
  assertEquals(JSON.parse(corpoChamado), { ref: "main" });

  const ghErro = new ClienteGithubAppHttp((input) => {
    if (String(input).endsWith("/access_tokens")) {
      return Promise.resolve(new Response(JSON.stringify({ token: "ghs_ok" }), { status: 201 }));
    }
    return Promise.resolve(new Response("Forbidden", { status: 403 }));
  });
  const resErro = await ghErro.dispararWorkflowDispatch({
    clientId: "cid",
    privateKey: pem,
    installationId: "1",
    repositorio: "aresta-climb/aresta_pipelines",
    arquivoWorkflow: "coletar-datalake-estendido.yml",
    ref: "main",
  });
  assertEquals(resErro.sucesso, false);
  assertEquals(resErro.statusHttp, 403);

  const ghRede = new ClienteGithubAppHttp(() => Promise.reject(new Error("Falha rede")));
  const resRede = await ghRede.dispararWorkflowDispatch({
    clientId: "cid",
    privateKey: pem,
    installationId: "1",
    repositorio: "aresta-climb/aresta_pipelines",
    arquivoWorkflow: "coletar-datalake-estendido.yml",
    ref: "main",
  });
  assertEquals(resRede.sucesso, false);
  assertEquals(resRede.statusHttp, 0);
});

Deno.test("alertas-worker: retenta uma vez encaminhamento ao Durable Object em Network connection lost e enriquece contexto em falha definitiva (Issue #143)", async () => {
  const discordFake = new ClienteDiscordFake();
  const ntfyFake = new ClienteNtfyFake();
  const githubFake = new ClienteGithubAppFake();
  const sentryFake = new ClienteSentryFake();
  sentryFake.registrarEventoMaisRecenteIssue("88001122", {
    release: "aresta-backend@1.0.0",
    level: "error",
    environment: "producao",
    tags: [["canal", "producao"]],
  });

  const envBase: AmbienteAlertas = {
    ...criarAmbientePadrao(undefined, new ClienteResendFake(), discordFake),
    CANAL_ALERTAS_ATIVO: "discord",
    SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
    SENTRY_API_TOKEN: "sntrys_token",
    ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID: "app-id",
    ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY: "key",
    ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID: "123",
    clienteNtfy: ntfyFake,
    clienteGithubApp: githubFake,
    clienteSentry: sentryFake,
  };

  const corpoWebhook = JSON.stringify({
    action: "created",
    data: {
      issue: {
        id: "88001122",
        title: "Erro teste DO",
        level: "error",
        web_url: "https://aresta-climb.sentry.io/issues/88001122/",
        project: { slug: "aresta-backend" },
      },
    },
  });
  const sig = await assinarHmacSha256Hex(envBase.SENTRY_WEBHOOK_SECRET, corpoWebhook);

  const criarReqWebhook = () =>
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      headers: { "sentry-hook-signature": sig, "sentry-hook-resource": "issue" },
      body: corpoWebhook,
    });

  // 1. Primeira chamada ao stub falha com "Network connection lost." e segunda obtém novo stub e conclui com HTTP 200
  const nsReal = new NamespaceCoordenadorAlertasFake(
    (estado) => new CoordenadorAlertasDurableObject(estado, envBase),
  );
  let chamadasGet1 = 0;
  const corposRecebidosDo: string[] = [];
  const envRetrySucesso: AmbienteAlertas = {
    ...envBase,
    COORDENADOR_ALERTAS_DO: {
      idFromName: (nome: string) => nsReal.idFromName(nome),
      get: (id: unknown) => {
        chamadasGet1++;
        const tentativaAtual = chamadasGet1;
        return {
          fetch: async (req: Request) => {
            corposRecebidosDo.push(await req.clone().text());
            if (tentativaAtual === 1) {
              throw new Error("Network connection lost.");
            }
            return await nsReal.get(id).fetch(req);
          },
        };
      },
    },
  };
  const resRecuperada = await worker.fetch(criarReqWebhook(), envRetrySucesso);
  assertEquals(resRecuperada.status, 200);
  assertEquals(chamadasGet1, 2);
  assertEquals(corposRecebidosDo.length, 2);
  assertEquals(corposRecebidosDo[1], corpoWebhook);
  assertEquals(githubFake.issuesCriadas.length, 1);

  // 2. Erro marcado como retryable=true também aciona a 2ª tentativa limpa
  let chamadasRetryable = 0;
  const envRetryable: AmbienteAlertas = {
    ...envBase,
    COORDENADOR_ALERTAS_DO: {
      idFromName: (nome: string) => nome,
      get: () => ({
        fetch: () => {
          chamadasRetryable++;
          if (chamadasRetryable === 1) {
            const erro = Object.assign(new Error("Durable Object reset"), { retryable: true });
            return Promise.reject(erro);
          }
          return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
        },
      }),
    },
  };
  const resRetryable = await worker.fetch(criarReqWebhook(), envRetryable);
  assertEquals(resRetryable.status, 200);
  assertEquals(chamadasRetryable, 2);

  // 3. Falha persistente nas 2 tentativas propaga erro enriquecido com caminho e chaveCoordenacao
  let chamadasPersistente = 0;
  const envFalhaPersistente: AmbienteAlertas = {
    ...envBase,
    COORDENADOR_ALERTAS_DO: {
      idFromName: (nome: string) => nome,
      get: () => ({
        fetch: () => {
          chamadasPersistente++;
          return Promise.reject(new Error("Network connection lost."));
        },
      }),
    },
  };
  await assertRejects(
    () => worker.fetch(criarReqWebhook(), envFalhaPersistente),
    Error,
    "Falha ao encaminhar webhook '/webhook/sentry' ao Durable Object 'sentry:88001122' após 2 tentativas: Network connection lost.",
  );
  assertEquals(chamadasPersistente, 2);

  // 4. Erro não transitório falha imediatamente na 1ª tentativa (sem retry indevido)
  let chamadasNaoTransitorio = 0;
  const envErroLogico: AmbienteAlertas = {
    ...envBase,
    COORDENADOR_ALERTAS_DO: {
      idFromName: (nome: string) => nome,
      get: () => ({
        fetch: () => {
          chamadasNaoTransitorio++;
          return Promise.reject(new Error("Erro deterministico de schema"));
        },
      }),
    },
  };
  await assertRejects(
    () => worker.fetch(criarReqWebhook(), envErroLogico),
    Error,
    "Erro deterministico de schema",
  );
  assertEquals(chamadasNaoTransitorio, 1);

  // 5. Erro de leitura do corpo da requisição webhook identifica explicitamente a etapa de leitura
  const reqCorpoQuebrado = new Request("https://alertas.arestaclimb.com/webhook/sentry", {
    method: "POST",
    body: new ReadableStream({
      start(controller) {
        controller.error(new Error("Network connection lost."));
      },
    }),
  });
  await assertRejects(
    () => worker.fetch(reqCorpoQuebrado, envErroLogico),
    Error,
    "Falha ao ler corpo do webhook '/webhook/sentry': Network connection lost.",
  );
});
