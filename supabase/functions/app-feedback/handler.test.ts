// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals } from "@std/assert";
import { RelatorSentryFake } from "../compartilhado/relator_sentry_fake.ts";
import {
  checkRateLimit,
  ControladorRateLimit,
  extrairProjectRef,
  formatarBreadcrumbs,
  handleRequest,
  type OpcoesAppFeedback,
  sanitizarLabel,
} from "./handler.ts";

function criarOpcoesBase(
  extras: Partial<OpcoesAppFeedback> = {},
): OpcoesAppFeedback {
  return {
    rateLimiter: new ControladorRateLimit(),
    obterTokenGithub: () => Promise.resolve("gh-secret-token"),
    env: {
      SKIP_APP_CHECK_VERIFICATION: "true",
      SUPABASE_URL: "",
      FEEDBACK_PUBLIC_BASE_URL: "https://feedback.arestaclimb.com",
      ...(extras.env ?? {}),
    },
    ...extras,
    ...(extras.env
      ? {
        env: {
          SKIP_APP_CHECK_VERIFICATION: "true",
          SUPABASE_URL: "",
          FEEDBACK_PUBLIC_BASE_URL: "https://feedback.arestaclimb.com",
          ...extras.env,
        },
      }
      : {}),
  };
}

Deno.test("app-feedback: extrairProjectRef extrai a referência do projeto estritamente a partir da SUPABASE_URL", () => {
  assertEquals(extrairProjectRef("https://abcdefghijkl.supabase.co"), "abcdefghijkl");
  assertEquals(extrairProjectRef("https://aresta-prod-xyz.supabase.co"), "aresta-prod-xyz");
  assertEquals(extrairProjectRef(""), "default");
});

Deno.test("app-feedback: retorna cabeçalhos CORS para requisição OPTIONS e aplica ControladorRateLimit com HTTP 429", async () => {
  const reqOpt = new Request("http://localhost", { method: "OPTIONS" });
  const resOpt = await handleRequest(reqOpt);
  assertEquals(resOpt.status, 200);
  assertEquals(resOpt.headers.get("Access-Control-Allow-Origin"), "*");

  const controlador = new ControladorRateLimit();
  const agora = Date.now();
  assertEquals(checkRateLimit("10.0.0.1", 2, 60_000, agora, controlador).allowed, true);
  assertEquals(checkRateLimit("10.0.0.1", 2, 60_000, agora + 100, controlador).allowed, true);
  const bloqueado = checkRateLimit("10.0.0.1", 2, 60_000, agora + 200, controlador);
  assertEquals(bloqueado.allowed, false);
  assertEquals(bloqueado.retryAfterSeconds > 0, true);

  const res429 = await handleRequest(
    new Request("http://localhost", {
      method: "POST",
      headers: { "cf-connecting-ip": "10.0.0.1" },
      body: new FormData(),
    }),
    criarOpcoesBase({
      rateLimiter: controlador,
      env: { RATE_LIMIT_PER_MINUTE: "2" },
    }),
  );
  assertEquals(res429.status, 429);
  assertEquals(res429.headers.has("Retry-After"), true);
});

Deno.test("app-feedback: retorna 403 se o token do App Check estiver ausente ou inválido", async () => {
  const fd1 = new FormData();
  fd1.append("description", "Teste sem App Check");
  const resAusente = await handleRequest(
    new Request("http://localhost", { method: "POST", body: fd1 }),
    criarOpcoesBase({ env: { SKIP_APP_CHECK_VERIFICATION: "false" } }),
  );
  assertEquals(resAusente.status, 403);
  assertEquals((await resAusente.json()).error.includes("App Check"), true);

  const fd2 = new FormData();
  fd2.append("description", "Teste com App Check forjado");
  const resInvalido = await handleRequest(
    new Request("http://localhost", {
      method: "POST",
      headers: { "X-Firebase-AppCheck": "token-invalido-forjado" },
      body: fd2,
    }),
    criarOpcoesBase({
      env: { SKIP_APP_CHECK_VERIFICATION: "false" },
      jwksSet: () => Promise.reject(new Error("assinatura invalida")),
    }),
  );
  assertEquals(resInvalido.status, 403);
});

Deno.test("app-feedback: falha com 500 se o token do Aresta Climb Bot estiver ausente e reporta ao Sentry", async () => {
  const relatorFake = new RelatorSentryFake();
  const formData = new FormData();
  formData.append("description", "Teste sem token");

  const res = await handleRequest(
    new Request("http://localhost/app-feedback", { method: "POST", body: formData }),
    criarOpcoesBase({
      obterTokenGithub: () => Promise.resolve(""),
      relatorSentry: relatorFake,
      env: { SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1" },
    }),
  );

  assertEquals(res.status, 500);
  const body = await res.json();
  assertEquals(body.error.includes("Aresta Climb Bot"), true);
  assertEquals(relatorFake.eventos.length, 1);
  assertEquals(relatorFake.eventos[0].servico, "supabase-app-feedback");
});

Deno.test("app-feedback: despacha issue para a API do GitHub com labels e título corretos para Croqui e salva diagnóstico segregado", async () => {
  let githubPayload: { title: string; body: string; labels: string[] } | undefined;
  let supabaseDiagnosticosPayload: Record<string, unknown> | undefined;

  const fetchFronteira: typeof fetch = (url, options) => {
    const urlStr = String(url);
    if (urlStr.includes("api.github.com/repos/aresta-climb/aresta_db/issues")) {
      githubPayload = JSON.parse(String(options?.body));
      return Promise.resolve(
        new Response(
          JSON.stringify({ html_url: "https://github.com/aresta-climb/aresta_db/issues/42" }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        ),
      );
    }
    if (urlStr.includes("feedback_diagnosticos")) {
      supabaseDiagnosticosPayload = JSON.parse(String(options?.body));
      return Promise.resolve(
        new Response(JSON.stringify([{}]), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }
    return Promise.resolve(
      new Response(JSON.stringify([{}]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
  };

  const formData = new FormData();
  formData.append("description", "Via 3 com chapeleta frouxa");
  formData.append(
    "metadata",
    JSON.stringify({
      feedbackId: "11111111-1111-4111-8111-111111111111",
      tipo_feedback: "croqui",
      croqui_id: "br_mg_igarape_pedra_grande",
      modo_acesso_croqui: "online",
      submittedAt: "05 de outubro de 2026 às 00:00:00 (GMT-3)",
      submittedAtTimestamp: "2026-10-05T00:00:00.000-03:00",
      navigationTree: "Início -> Pico (br_mg_igarape_pedra_grande) -> Setor (Setor Central)",
      os: "android",
      osVersion: "13",
      appVersion: "1.2.0",
      deviceModel: "Samsung Galaxy S22",
      screenSize: "392x825",
      deviceOrientation: "portrait",
      isDarkMode: "true",
      connectivity: "mobile",
      appInstanceId: "firebase-secret-id",
      breadcrumbs: [
        {
          timestamp: "2026-10-05T00:00:00.000-03:00",
          evento: "acao_croqui",
          parametros: { id_croqui: "br_mg_igarape_pedra_grande", acao: "abrir_croqui" },
        },
      ],
    }),
  );

  const res = await handleRequest(
    new Request("http://localhost", { method: "POST", body: formData }),
    criarOpcoesBase({
      fetchFn: fetchFronteira,
      supabaseKey: "sb_secret_teste",
      env: { SUPABASE_URL: "https://aresta-prod-xyz.supabase.co" },
    }),
  );

  assertEquals(res.status, 200);
  const responseBody = await res.json();
  assertEquals(responseBody.success, true);
  assertEquals(responseBody.issue_url, "https://github.com/aresta-climb/aresta_db/issues/42");

  const gh = githubPayload!;
  assertEquals(gh.title.startsWith("[Croqui | br_mg_igarape_pedra_grande]"), true);
  assertEquals(gh.labels.includes("feedback:croqui"), true);
  assertEquals(gh.labels.includes("so:android"), true);
  assertEquals(gh.labels.includes("pico:br_mg_igarape_pedra_grande"), true);
  assertEquals(gh.labels.includes("modo:online"), true);
  assertEquals(
    gh.body.includes("- **Data de Envio:** 05 de outubro de 2026 às 00:00:00 (GMT-3) (`2026-10-05T00:00:00.000-03:00`)"),
    true,
  );
  assertEquals(gh.body.includes("- **Modo de Acesso:** 🌐 Online (Sob Demanda)"), true);
  assertEquals(
    gh.body.includes("- **Árvore de Navegação:** `Início -> Pico (br_mg_igarape_pedra_grande) -> Setor (Setor Central)`"),
    true,
  );
  assertEquals(gh.body.includes("- **Plataforma:** `android (Versão 13)`"), true);
  assertEquals(
    gh.body.includes("- **Interface:** Resolução: `392x825` | Orientação: `portrait` | Modo Escuro: Sim"),
    true,
  );
  assertEquals(gh.body.includes("- **Conectividade:** `mobile`"), true);
  assertEquals(gh.body.includes("firebase-secret-id"), false);
  assertEquals(gh.body.includes("Samsung Galaxy S22"), false);
  assertEquals(gh.body.includes("breadcrumbs"), false);
  assertEquals(
    gh.body.includes("https://feedback.arestaclimb.com/diagnostico/11111111-1111-4111-8111-111111111111"),
    true,
  );

  const diag = supabaseDiagnosticosPayload!;
  assertEquals(diag.id, "11111111-1111-4111-8111-111111111111");
  assertEquals(diag.tipo_feedback, "croqui");
  assertEquals(diag.croqui_id, "br_mg_igarape_pedra_grande");
  assertEquals(diag.modo_acesso_croqui, "online");
  assertEquals(diag.device_model, "Samsung Galaxy S22");
  assertEquals(
    String(diag.breadcrumbs).includes(
      "[00:00:00] acao_croqui (id_croqui: br_mg_igarape_pedra_grande, acao: abrir_croqui)",
    ),
    true,
  );
});

Deno.test("app-feedback: roteia para aresta_app e aresta-climb/fixalog conforme origem do aplicativo", async () => {
  let githubPayload: { title: string; body: string; labels: string[] } | null = null;
  let urlGithubChamada = "";

  const fetchFronteira: typeof fetch = (url, options) => {
    const urlStr = String(url);
    if (urlStr.includes("api.github.com")) {
      urlGithubChamada = urlStr;
      githubPayload = JSON.parse(String(options?.body));
      return Promise.resolve(
        new Response(
          JSON.stringify({ html_url: "https://github.com/aresta-climb/aresta_app/issues/43" }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        ),
      );
    }
    return Promise.resolve(
      new Response(JSON.stringify([{}]), { status: 200, headers: { "Content-Type": "application/json" } }),
    );
  };

  const fdApp = new FormData();
  fdApp.append("description", "Travamento na tela de Ajustes");
  fdApp.append(
    "metadata",
    JSON.stringify({
      feedbackId: "22222222-2222-4222-8222-222222222222",
      tipo_feedback: "app",
      os: "ios",
      appVersion: "1.2.0",
    }),
  );

  const resApp = await handleRequest(
    new Request("http://localhost", { method: "POST", body: fdApp }),
    criarOpcoesBase({ fetchFn: fetchFronteira }),
  );
  assertEquals(resApp.status, 200);
  assertEquals(urlGithubChamada, "https://api.github.com/repos/aresta-climb/aresta_app/issues");
  assertEquals(githubPayload!.title.startsWith("[App]"), true);
  assertEquals(githubPayload!.labels.includes("feedback:app"), true);
  assertEquals(githubPayload!.labels.includes("so:ios"), true);
  assertEquals(githubPayload!.labels.some((l) => l.startsWith("pico:")), false);

  const fdFixalog = new FormData();
  fdFixalog.append("description", "Passo 3 do protocolo de manutenção precisa de campo de torque");
  fdFixalog.append(
    "metadata",
    JSON.stringify({
      app: "fixalog",
      feedbackId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      categoria: "protocolo",
      tier_dispositivo: "intermediario",
      ram_gb: 8,
      clube: "FEMERJ",
      os: "android",
      appVersion: "1.0.0",
    }),
  );
  const resFixalog = await handleRequest(
    new Request("http://localhost", { method: "POST", body: fdFixalog }),
    criarOpcoesBase({ fetchFn: fetchFronteira }),
  );
  assertEquals(resFixalog.status, 200);
  assertEquals(urlGithubChamada, "https://api.github.com/repos/aresta-climb/fixalog/issues");
  assertEquals(githubPayload!.title.startsWith("[Fixalog | Protocolo]"), true);
  assertEquals(githubPayload!.labels.includes("feedback:protocolo"), true);
  assertEquals(githubPayload!.labels.includes("app:fixalog"), true);
  assertEquals(githubPayload!.body.includes("- **Clube / Associação:** `FEMERJ`"), true);
});

Deno.test("app-feedback: retenta 429 e 422 sem labels no GitHub, faz rollback de idempotência em 500 e suporta feedback duplicado 23505", async () => {
  // 1. Retry em 429
  let tentativas429 = 0;
  const res429 = await handleRequest(
    (() => {
      const fd = new FormData();
      fd.append("description", "Teste de retry 429");
      return new Request("http://localhost", { method: "POST", body: fd });
    })(),
    criarOpcoesBase({
      fetchFn: (url) => {
        if (String(url).includes("api.github.com")) {
          tentativas429++;
          if (tentativas429 === 1) {
            return Promise.resolve(
              new Response(JSON.stringify({ message: "rate limit" }), {
                status: 429,
                headers: { "Retry-After": "0.05", "Content-Type": "application/json" },
              }),
            );
          }
          return Promise.resolve(
            new Response(JSON.stringify({ html_url: "https://github.com/issue/1" }), { status: 201 }),
          );
        }
        return Promise.resolve(new Response("[]", { status: 200 }));
      },
    }),
  );
  assertEquals(res429.status, 200);
  assertEquals(tentativas429, 2);

  // 2. Retry sem labels em 422
  let tentativas422 = 0;
  let ultimoPayload: { labels: string[] } | null = null;
  const res422 = await handleRequest(
    (() => {
      const fd = new FormData();
      fd.append("description", "Teste 422 fallback");
      fd.append("metadata", JSON.stringify({ feedbackId: "88888888-8888-4888-8888-888888888888", tipo_feedback: "app" }));
      return new Request("http://localhost", { method: "POST", body: fd });
    })(),
    criarOpcoesBase({
      fetchFn: (url, options) => {
        if (String(url).includes("api.github.com")) {
          tentativas422++;
          ultimoPayload = JSON.parse(String(options?.body));
          if (tentativas422 === 1) {
            return Promise.resolve(
              new Response(JSON.stringify({ message: "Validation Failed" }), {
                status: 422,
                headers: { "Content-Type": "application/json" },
              }),
            );
          }
          return Promise.resolve(
            new Response(JSON.stringify({ html_url: "https://github.com/issue/fallback-422" }), { status: 201 }),
          );
        }
        return Promise.resolve(new Response("[]", { status: 200 }));
      },
    }),
  );
  assertEquals(res422.status, 200);
  assertEquals(tentativas422, 2);
  assertEquals(ultimoPayload!.labels, []);

  // 3. Rollback de idempotência quando GitHub retorna 500
  let rollbackExecutado = false;
  const fd500 = new FormData();
  fd500.append("description", "Teste falha github");
  fd500.append("metadata", JSON.stringify({ feedbackId: "33333333-3333-4333-8333-333333333333" }));
  const res503 = await handleRequest(
    new Request("http://localhost", { method: "POST", body: fd500 }),
    criarOpcoesBase({
      supabaseKey: "sb_secret_teste",
      env: { SUPABASE_URL: "https://test-supabase.supabase.co" },
      fetchFn: (url, options) => {
        const urlStr = String(url);
        if (urlStr.includes("api.github.com")) {
          return Promise.resolve(new Response("GitHub server error", { status: 500 }));
        }
        if (urlStr.includes("processed_feedbacks") && options?.method === "DELETE") {
          rollbackExecutado = true;
          return Promise.resolve(new Response("[]", { status: 200 }));
        }
        return Promise.resolve(new Response(JSON.stringify([{}]), { status: 200 }));
      },
    }),
  );
  assertEquals(res503.status, 503);
  assertEquals(rollbackExecutado, true);

  // 4. Duplicata 23505 retorna 200 sem acionar GitHub
  let githubChamadoDuplicado = false;
  const fdDup = new FormData();
  fdDup.append("description", "Duplicado");
  fdDup.append("metadata", JSON.stringify({ feedbackId: "12345678-1234-4123-8123-123456789012" }));
  const resDup = await handleRequest(
    new Request("http://localhost", { method: "POST", body: fdDup }),
    criarOpcoesBase({
      supabaseKey: "sb_secret_teste",
      env: { SUPABASE_URL: "https://test-supabase.supabase.co" },
      fetchFn: (url) => {
        const urlStr = String(url);
        if (urlStr.includes("processed_feedbacks")) {
          return Promise.resolve(
            new Response(JSON.stringify({ code: "23505", message: "duplicate key" }), {
              status: 409,
              headers: { "Content-Type": "application/json" },
            }),
          );
        }
        if (urlStr.includes("api.github.com")) {
          githubChamadoDuplicado = true;
        }
        return Promise.resolve(new Response("[]", { status: 200 }));
      },
    }),
  );
  assertEquals(resDup.status, 200);
  assertEquals(githubChamadoDuplicado, false);
});

Deno.test("app-feedback: faz upload de PNG, WebP, indice_file e croqui_file para Supabase Storage e usa link direto quando FEEDBACK_PUBLIC_BASE_URL vazio", async () => {
  const storageUploads: string[] = [];
  const storageContentTypes: Record<string, string> = {};
  let githubPayload: { body: string } | null = null;
  let diagPayload: Record<string, unknown> | null = null;

  const fetchFronteira: typeof fetch = (url, options) => {
    const urlStr = String(url);
    if (urlStr.includes("api.github.com/repos/")) {
      githubPayload = JSON.parse(String(options?.body));
      return Promise.resolve(
        new Response(JSON.stringify({ html_url: "https://github.com/aresta-climb/aresta_db/issues/45" }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }
    if (urlStr.includes("/storage/v1/object/feedback_anexos/")) {
      storageUploads.push(urlStr);
      const ct = new Headers(options?.headers).get("content-type");
      if (ct) storageContentTypes[urlStr] = ct;
      return Promise.resolve(
        new Response(JSON.stringify({ Key: "feedback_anexos/uploaded" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }
    if (urlStr.includes("feedback_diagnosticos")) {
      diagPayload = JSON.parse(String(options?.body));
      return Promise.resolve(new Response(JSON.stringify([{}]), { status: 201 }));
    }
    return Promise.resolve(new Response(JSON.stringify([{}]), { status: 200 }));
  };

  // 1. PNG + indice + croqui via gateway canônico
  const fdPng = new FormData();
  fdPng.append("description", "Croqui com agarras marcadas incorretamente");
  fdPng.append(
    "metadata",
    JSON.stringify({
      feedbackId: "44444444-4444-4444-8444-444444444444",
      tipo_feedback: "croqui",
      croqui_id: "br_mg_sabara_pedra_rachada",
      os: "android",
      appVersion: "0.5.2-dev",
      croqui_status: "INTEGRO",
      thumbnail_status: "INTEGRO",
      indice_sha256: "hash-8e7ec9",
    }),
  );
  fdPng.append(
    "screenshot",
    new File([new Uint8Array([137, 80, 78, 71])], "screenshot.png", { type: "application/octet-stream" }),
  );
  fdPng.append("indice_file", new File([new Uint8Array([1, 2, 3])], "indice.binarypb"));
  fdPng.append("croqui_file", new File([new Uint8Array([4, 5, 6])], "compilado.binarypb"));

  const resPng = await handleRequest(
    new Request("http://localhost", { method: "POST", body: fdPng }),
    criarOpcoesBase({
      fetchFn: fetchFronteira,
      supabaseKey: "sb_secret_teste",
      env: { SUPABASE_URL: "https://aresta-prod-xyz.supabase.co" },
    }),
  );
  assertEquals(resPng.status, 200);
  assertEquals(storageUploads.length, 3);
  const keyPng = storageUploads.find((u) => u.includes("44444444-4444-4444-8444-444444444444/screenshot.png"))!;
  assertEquals(storageContentTypes[keyPng], "image/png");
  assertEquals(
    githubPayload!.body.includes("https://feedback.arestaclimb.com/anexos/44444444-4444-4444-8444-444444444444/screenshot.png"),
    true,
  );
  assertEquals(
    diagPayload!.indice_url,
    "https://feedback.arestaclimb.com/anexos/44444444-4444-4444-8444-444444444444/indice.binarypb",
  );

  // 2. WebP
  storageUploads.length = 0;
  const fdWebp = new FormData();
  fdWebp.append("description", "Teste com imagem WebP");
  fdWebp.append("metadata", JSON.stringify({ feedbackId: "66666666-6666-4666-8666-666666666666", tipo_feedback: "app" }));
  fdWebp.append("screenshot", new File([new Uint8Array([82, 73, 70, 70])], "screenshot.webp", { type: "image/webp" }));
  const resWebp = await handleRequest(
    new Request("http://localhost", { method: "POST", body: fdWebp }),
    criarOpcoesBase({
      fetchFn: fetchFronteira,
      supabaseKey: "sb_secret_teste",
      env: { SUPABASE_URL: "https://aresta-prod-xyz.supabase.co" },
    }),
  );
  assertEquals(resWebp.status, 200);
  const keyWebp = storageUploads.find((u) => u.includes("66666666-6666-4666-8666-666666666666/screenshot.webp"))!;
  assertEquals(storageContentTypes[keyWebp], "image/webp");

  // 3. FEEDBACK_PUBLIC_BASE_URL vazio usa dashboard direto 42715 em produção
  const fdDireto = new FormData();
  fdDireto.append("description", "Teste sem gateway");
  fdDireto.append("metadata", JSON.stringify({ feedbackId: "55555555-5555-4555-8555-555555555555" }));
  const resDireto = await handleRequest(
    new Request("http://localhost", { method: "POST", body: fdDireto }),
    criarOpcoesBase({
      fetchFn: fetchFronteira,
      supabaseKey: "sb_secret_teste",
      env: {
        SUPABASE_URL: "https://yzkhiaoqtxvvcyyuwmqg.supabase.co",
        FEEDBACK_PUBLIC_BASE_URL: "",
      },
    }),
  );
  assertEquals(resDireto.status, 200);
  assertEquals(
    githubPayload!.body.includes(
      "https://supabase.com/dashboard/project/yzkhiaoqtxvvcyyuwmqg/editor/42715?filter=id%3Aeq%3A55555555-5555-4555-8555-555555555555",
    ),
    true,
  );
});

Deno.test("app-feedback: sanitizarLabel, formatarBreadcrumbs e truncamento de label longa para 50 caracteres", async () => {
  assertEquals(
    sanitizarLabel("pico:br_mg_santa_luzia_morro_do_carrapato_setor_covide"),
    "pico:br_mg_santa_luzia_morro_do_carrapato_setor_co",
  );
  assertEquals(sanitizarLabel("label,com,virgula"), "labelcomvirgula");
  assertEquals(sanitizarLabel(""), null);
  assertEquals(sanitizarLabel("   "), null);

  assertEquals(formatarBreadcrumbs(null), null);
  assertEquals(formatarBreadcrumbs([]), null);
  assertEquals(formatarBreadcrumbs("evento_existente"), "evento_existente");
  assertEquals(
    formatarBreadcrumbs([
      {
        timestamp: "2026-10-05T12:00:00.123-03:00",
        evento: "acao_croqui",
        parametros: { id_croqui: "pico_1", acao: "abrir_croqui" },
      },
      { evento: "abrir_modal" },
    ]),
    "[12:00:00] acao_croqui (id_croqui: pico_1, acao: abrir_croqui)\n[#2] abrir_modal",
  );

  let labelsEnviadas: string[] = [];
  const fd = new FormData();
  fd.append("description", "Problema no croqui com id longo");
  fd.append(
    "metadata",
    JSON.stringify({
      feedbackId: "77777777-7777-4777-8777-777777777777",
      tipo_feedback: "croqui",
      croqui_id: "br_mg_santa_luzia_morro_do_carrapato_setor_covide",
      os: "android",
    }),
  );
  const res = await handleRequest(
    new Request("http://localhost", { method: "POST", body: fd }),
    criarOpcoesBase({
      fetchFn: (url, options) => {
        if (String(url).includes("api.github.com")) {
          labelsEnviadas = JSON.parse(String(options?.body)).labels;
          return Promise.resolve(
            new Response(JSON.stringify({ html_url: "https://github.com/issue/long" }), { status: 201 }),
          );
        }
        return Promise.resolve(new Response("[]", { status: 200 }));
      },
    }),
  );
  assertEquals(res.status, 200);
  assertEquals(labelsEnviadas.every((l) => l.length <= 50), true);
  assertEquals(labelsEnviadas.find((l) => l.startsWith("pico:"))?.length, 50);
});

Deno.test("app-feedback: falha fechado em erro de processed_feedbacks e reporta erro em feedback_diagnosticos sem fallback legado de colunas", async () => {
  const relatorFake = new RelatorSentryFake();

  // 1. Erro não-23505 em processed_feedbacks -> 503 + Sentry sem acionar GitHub
  let githubChamado = false;
  const fdDb = new FormData();
  fdDb.append("description", "Teste falha banco supabase");
  fdDb.append("metadata", JSON.stringify({ feedbackId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", tipo_feedback: "app" }));
  const resDb = await handleRequest(
    new Request("http://localhost/app-feedback", { method: "POST", body: fdDb }),
    criarOpcoesBase({
      relatorSentry: relatorFake,
      supabaseKey: "sb_secret_teste",
      env: {
        SUPABASE_URL: "https://test-supabase.supabase.co",
        SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
      },
      fetchFn: (url) => {
        const urlStr = String(url);
        if (urlStr.includes("processed_feedbacks")) {
          return Promise.resolve(
            new Response(JSON.stringify({ code: "42P01", message: "relation does not exist" }), {
              status: 400,
              headers: { "Content-Type": "application/json" },
            }),
          );
        }
        if (urlStr.includes("api.github.com")) githubChamado = true;
        return Promise.resolve(new Response("[]", { status: 200 }));
      },
    }),
  );
  assertEquals(resDb.status, 503);
  assertEquals(githubChamado, false);
  assertEquals(relatorFake.eventos.length, 1);
  assertEquals(relatorFake.eventos[0].tags.etapa, "processed_feedbacks");

  // 2. Erro em feedback_diagnosticos (mesmo erro de coluna) -> exatamente 1 tentativa (sem fallback legado) + Sentry
  relatorFake.limpar();
  let tentativasDiag = 0;
  const fdDiag = new FormData();
  fdDiag.append("description", "Teste falha diagnostico");
  fdDiag.append("metadata", JSON.stringify({ feedbackId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", tipo_feedback: "app" }));
  const resDiag = await handleRequest(
    new Request("http://localhost/app-feedback", { method: "POST", body: fdDiag }),
    criarOpcoesBase({
      relatorSentry: relatorFake,
      supabaseKey: "sb_secret_teste",
      env: {
        SUPABASE_URL: "https://test-supabase.supabase.co",
        SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
      },
      fetchFn: (url) => {
        const urlStr = String(url);
        if (urlStr.includes("feedback_diagnosticos")) {
          tentativasDiag++;
          return Promise.resolve(
            new Response(
              JSON.stringify({ code: "42703", message: 'column "submitted_at" does not exist' }),
              { status: 400, headers: { "Content-Type": "application/json" } },
            ),
          );
        }
        if (urlStr.includes("api.github.com")) {
          return Promise.resolve(
            new Response(JSON.stringify({ html_url: "https://github.com/aresta-climb/aresta_app/issues/99" }), {
              status: 201,
              headers: { "Content-Type": "application/json" },
            }),
          );
        }
        return Promise.resolve(new Response("[]", { status: 200 }));
      },
    }),
  );
  assertEquals(resDiag.status, 200);
  assertEquals(tentativasDiag, 1);
  assertEquals(relatorFake.eventos.length, 1);
  assertEquals(relatorFake.eventos[0].tags.etapa, "feedback_diagnosticos");
});

Deno.test("app-feedback: rejeita feedbackId não-UUID (path traversal), MIME HTML/SVG malicioso e anexo acima do limite", async () => {
  const opcoes = criarOpcoesBase({
    supabaseKey: "sb_secret_teste",
    env: { SUPABASE_URL: "https://test-supabase.supabase.co" },
  });

  const fdTraversal = new FormData();
  fdTraversal.append("description", "Ataque traversal");
  fdTraversal.append("metadata", JSON.stringify({ feedbackId: "../../avatars/hack" }));
  assertEquals(
    (await handleRequest(new Request("http://localhost", { method: "POST", body: fdTraversal }), opcoes)).status,
    400,
  );

  const fdHtml = new FormData();
  fdHtml.append("description", "Ataque XSS upload");
  fdHtml.append("metadata", JSON.stringify({ feedbackId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd" }));
  fdHtml.append(
    "screenshot",
    new File([new TextEncoder().encode("<svg onload=alert(1)>")], "screenshot.png", { type: "text/html" }),
  );
  assertEquals(
    (await handleRequest(new Request("http://localhost", { method: "POST", body: fdHtml }), opcoes)).status,
    400,
  );

  const fdGrande = new FormData();
  fdGrande.append("description", "Arquivo gigante");
  fdGrande.append("metadata", JSON.stringify({ feedbackId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" }));
  const bytesGigantes = new Uint8Array(10 * 1024 * 1024 + 16);
  bytesGigantes.set([137, 80, 78, 71], 0);
  fdGrande.append("screenshot", new File([bytesGigantes], "screenshot.png", { type: "image/png" }));
  assertEquals(
    (await handleRequest(new Request("http://localhost", { method: "POST", body: fdGrande }), opcoes)).status,
    413,
  );
});
