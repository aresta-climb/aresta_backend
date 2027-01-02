// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { generateKeyPairSync } from "node:crypto";
import { assertEquals, assertRejects } from "@std/assert";
import {
  ROTA_INGERIR_METRICAS_VM_GCP,
  ROTA_INGERIR_SAUDE_CLIMA,
  ROTA_LISTAR_CONTAS_PAINEL,
  ROTA_LISTAR_DADOS_ABERTOS,
  ROTA_LISTAR_EPOCHS_CLIMA,
  ROTA_OBTER_ANALYTICS_PANORAMA,
  ROTA_OBTER_CONTEUDO_EPOCH_CLIMA,
  ROTA_OBTER_ERROS_SENTRY,
  ROTA_OBTER_OBJETO_DADOS_ABERTOS,
  ROTA_OBTER_ROBOTS_TXT_PAINEL,
  ROTA_OBTER_SAUDE_BACKENDS,
  ROTA_OBTER_SAUDE_CLIMA_PAINEL,
  ROTA_OBTER_SAUDE_PAINEL_API,
  ROTA_OBTER_SESSAO_PAINEL,
  ROTA_SALVAR_CONTA_PAINEL,
} from "../../../aresta_api/openapi/generated/ts/painel.ts";
import { RelatorSentryFake } from "../../../supabase/functions/compartilhado/relator_sentry_fake.ts";
import { RelatorSentryCronsFake } from "../../../supabase/functions/compartilhado/sentry_crons_fake.ts";
import { ClienteAnalyticsPainelFake } from "./cliente_ga4_umami_fake.ts";
import { ClienteGithubFeedbacksFake } from "./cliente_github_feedbacks_fake.ts";
import { ClienteGoogleDriveFake } from "./cliente_google_drive_fake.ts";
import { ClienteSentryApiFake } from "./cliente_sentry_api_fake.ts";
import { ClienteSupabasePainelFake } from "./cliente_supabase_painel_fake.ts";
import { BucketR2PainelFake } from "./repositorio_logs_r2_fake.ts";
import {
  type AmbientePainelApi,
  executarCronUptimePainel,
  processarRequisicaoPainel,
} from "../src/roteador_painel.ts";

function criarAmbienteTeste(): {
  env: AmbientePainelApi;
  supabase: ClienteSupabasePainelFake;
  r2: BucketR2PainelFake;
  sentryApi: ClienteSentryApiFake;
  relatorSentry: RelatorSentryFake;
  relatorCrons: RelatorSentryCronsFake;
} {
  const supabase = new ClienteSupabasePainelFake();
  const r2 = new BucketR2PainelFake();
  const sentryApi = new ClienteSentryApiFake();
  const relatorSentry = new RelatorSentryFake();
  const relatorCrons = new RelatorSentryCronsFake();

  const env: AmbientePainelApi = {
    SENTRY_DSN: "https://chave@o1.ingest.sentry.io/999",
    SENTRY_ORG_SLUG: "aresta-climb",
    SENTRY_ENVIRONMENT: "producao",
    PAINEL_INGESTAO_VM_TOKEN: "token-vm-super-secreto",
    CLIMA_HISTORICO_BUCKET: r2,
    clienteSupabase: supabase,
    clienteSentryApi: sentryApi,
    relatorSentry,
    relatorSentryCrons: relatorCrons,
    fetchSondas: () => Promise.resolve(new Response("ok", { status: 200 })),
    agora: () => new Date("2026-12-26T00:10:00Z"),
  };

  return { env, supabase, r2, sentryApi, relatorSentry, relatorCrons };
}

Deno.test("roteador_painel: /robots.txt, /health, 404, 405 e cabecalhos anti-indexacao", async () => {
  const { env } = criarAmbienteTeste();

  const resRobots = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_OBTER_ROBOTS_TXT_PAINEL}`),
    env,
  );
  assertEquals(resRobots.status, 200);
  assertEquals(await resRobots.text(), "User-agent: *\nDisallow: /\n");
  assertEquals(resRobots.headers.get("X-Robots-Tag"), "noindex, nofollow, noarchive");

  const resHealth = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_OBTER_SAUDE_PAINEL_API}`),
    env,
  );
  assertEquals(resHealth.status, 200);
  assertEquals(resHealth.headers.get("Cache-Control"), "no-store");
  assertEquals((await resHealth.json()).ok, true);

  const res404 = await processarRequisicaoPainel(
    new Request("https://painel.arestaclimb.com/rota-desconhecida"),
    env,
  );
  assertEquals(res404.status, 404);

  const res405 = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_OBTER_SESSAO_PAINEL}`, {
      method: "POST",
    }),
    env,
  );
  assertEquals(res405.status, 405);
});

Deno.test("roteador_painel: aplica fail-closed em /sessao, RBAC estrito (admin/dev/autor_croqui) e reporta erros 502 ao Sentry", async () => {
  const { env, supabase, sentryApi, relatorSentry } = criarAmbienteTeste();

  // Sem token -> 401
  const semAuth = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_OBTER_SESSAO_PAINEL}`),
    env,
  );
  assertEquals(semAuth.status, 401);

  // Usuário autenticado sem papel -> sessao autorizado=false e 403 nas demais rotas
  supabase.registrarUsuarioAuth("jwt-sem-papel", {
    userId: "u-sem-papel",
    email: "visitante@arestaclimb.com",
    emailConfirmado: true,
  });
  const resSessaoNegada = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_OBTER_SESSAO_PAINEL}`, {
      headers: { Authorization: "Bearer jwt-sem-papel" },
    }),
    env,
  );
  assertEquals(resSessaoNegada.status, 200);
  assertEquals(await resSessaoNegada.json(), {
    autenticado: true,
    autorizado: false,
    papel: null,
    croquis_permitidos: [],
    email: "visitante@arestaclimb.com",
  });

  const res403SemPapel = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_OBTER_SAUDE_BACKENDS}`, {
      headers: { Authorization: "Bearer jwt-sem-papel" },
    }),
    env,
  );
  assertEquals(res403SemPapel.status, 403);

  // Conta dev pode ler /saude/backends e /erros/sentry, mas recebe 403 em /admin/contas
  await supabase.salvarContaPainel("u-boot", {
    email: "dev@arestaclimb.com",
    papel: "dev",
    croquis_permitidos: [],
  });
  supabase.registrarUsuarioAuth("jwt-dev", {
    userId: "u-dev",
    email: "dev@arestaclimb.com",
    emailConfirmado: true,
  });

  const resDevAdmin = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_LISTAR_CONTAS_PAINEL}`, {
      headers: { Authorization: "Bearer jwt-dev" },
    }),
    env,
  );
  assertEquals(resDevAdmin.status, 403);

  // Intervalo > 90 dias -> 400
  const res400Periodo = await processarRequisicaoPainel(
    new Request(
      `https://painel.arestaclimb.com${ROTA_OBTER_SAUDE_BACKENDS}?inicio=2026-01-01&fim=2026-12-26`,
      { headers: { Authorization: "Bearer jwt-dev" } },
    ),
    env,
  );
  assertEquals(res400Periodo.status, 400);

  // Falha na Sentry API -> 502 + reporte obrigatório no Sentry
  sentryApi.erroForcado = "Sentry indisponivel 503";
  const res502Sentry = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_OBTER_ERROS_SENTRY}?ambiente=producao`, {
      headers: { Authorization: "Bearer jwt-dev" },
    }),
    env,
  );
  assertEquals(res502Sentry.status, 502);
  assertEquals(relatorSentry.eventos.length, 1);

  // Ambiente inválido -> 400
  sentryApi.erroForcado = null;
  const res400Amb = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_OBTER_ERROS_SENTRY}?ambiente=invalido`, {
      headers: { Authorization: "Bearer jwt-dev" },
    }),
    env,
  );
  assertEquals(res400Amb.status, 400);
});

Deno.test("roteador_painel: ingestao VM GCP exige token valido, valida payload e aceita HTTP 202", async () => {
  const { env } = criarAmbienteTeste();

  const resSemToken = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_INGERIR_METRICAS_VM_GCP}`, {
      method: "POST",
      body: "{}",
    }),
    env,
  );
  assertEquals(resSemToken.status, 401);

  const resPayloadInvalido = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_INGERIR_METRICAS_VM_GCP}`, {
      method: "POST",
      headers: {
        Authorization: "Bearer token-vm-super-secreto",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ram_pct: "invalido" }),
    }),
    env,
  );
  assertEquals(resPayloadInvalido.status, 400);

  const res202 = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_INGERIR_METRICAS_VM_GCP}`, {
      method: "POST",
      headers: {
        Authorization: "Bearer token-vm-super-secreto",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ram_pct: 51.2,
        disco_pct: 48.0,
        load_1m: 0.4,
        load_5m: 0.35,
        load_15m: 0.3,
        containers_saudaveis: 5,
        containers_degradados: [],
      }),
    }),
    env,
  );
  assertEquals(res202.status, 202);
  const corpo202 = await res202.json();
  assertEquals(corpo202.aceito, true);
  assertEquals(corpo202.chave_r2, "logs_saude/vm_gcp/ano=2026/mes=12/vm_gcp_2026-12-26.ndjson");
});

Deno.test("roteador_painel: PUT /admin/contas rejeita payload malformado com HTTP 400", async () => {
  const { env, supabase } = criarAmbienteTeste();
  await supabase.salvarContaPainel("u-boot", {
    email: "admin@arestaclimb.com",
    papel: "admin",
    croquis_permitidos: [],
  });
  supabase.registrarUsuarioAuth("jwt-admin", {
    userId: "u-admin",
    email: "admin@arestaclimb.com",
    emailConfirmado: true,
  });

  const res400 = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_SALVAR_CONTA_PAINEL}`, {
      method: "PUT",
      headers: {
        Authorization: "Bearer jwt-admin",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email: "x@y.com", papel: "superadmin", croquis_permitidos: [] }),
    }),
    env,
  );
  assertEquals(res400.status, 400);

  // Conta admin protegida retorna HTTP 409 ADMIN_PROTEGIDO em PUT (rebaixar) e DELETE (revogar)
  const contaFundador = await supabase.salvarContaPainel("u-admin", {
    email: "fundador@arestaclimb.com",
    papel: "admin",
    croquis_permitidos: [],
  });
  supabase.marcarContaProtegida("fundador@arestaclimb.com", true);

  const resRebaixarProtegido = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_SALVAR_CONTA_PAINEL}`, {
      method: "PUT",
      headers: {
        Authorization: "Bearer jwt-admin",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: "fundador@arestaclimb.com",
        papel: "dev",
        croquis_permitidos: [],
      }),
    }),
    env,
  );
  assertEquals(resRebaixarProtegido.status, 409);
  assertEquals((await resRebaixarProtegido.json()).codigo, "ADMIN_PROTEGIDO");

  const resRevogarProtegido = await processarRequisicaoPainel(
    new Request(
      `https://painel.arestaclimb.com/api/v1/painel/admin/contas/${contaFundador.id}`,
      {
        method: "DELETE",
        headers: { Authorization: "Bearer jwt-admin" },
      },
    ),
    env,
  );
  assertEquals(resRevogarProtegido.status, 409);
  assertEquals((await resRevogarProtegido.json()).codigo, "ADMIN_PROTEGIDO");
});

Deno.test("roteador_painel: executarCronUptimePainel envia Sentry Crons in_progress->ok, propaga CF Access nos proxies e reporta erro com check-in error em falha R2", async () => {
  const { env, r2, relatorSentry, relatorCrons } = criarAmbienteTeste();
  const cabecalhosPorUrl = new Map<string, Record<string, string>>();
  env.CEMADEN_PROXY_CF_ACCESS_CLIENT_ID = "cid-cemaden";
  env.CEMADEN_PROXY_CF_ACCESS_CLIENT_SECRET = "csec-cemaden";
  env.OPEN_METEO_PROXY_CF_ACCESS_CLIENT_ID = "cid-om";
  env.OPEN_METEO_PROXY_CF_ACCESS_CLIENT_SECRET = "csec-om";
  env.fetchSondas = (entrada, init) => {
    const h: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      h[k.toLowerCase()] = v;
    });
    cabecalhosPorUrl.set(String(entrada), h);
    return Promise.resolve(new Response("ok", { status: 200 }));
  };

  await executarCronUptimePainel(env);
  assertEquals(relatorCrons.checkIns.map((c) => c.status), ["in_progress", "ok"]);
  assertEquals(relatorCrons.checkIns[0].monitorSlug, "aresta-painel-uptime-cron");
  assertEquals(
    cabecalhosPorUrl.get("https://cemaden-proxy.arestaclimb.com/health")?.[
      "cf-access-client-id"
    ],
    "cid-cemaden",
  );
  assertEquals(
    cabecalhosPorUrl.get("https://open-meteo-proxy.arestaclimb.com/health")?.[
      "cf-access-client-secret"
    ],
    "csec-om",
  );

  // Falha no R2 -> reporta ao Sentry, envia check-in error e relança exceção (Fail-Fast)
  r2.falharProximaOperacao = "Falha R2 simulada";
  await assertRejects(
    () => executarCronUptimePainel(env),
    Error,
    "Falha R2 simulada",
  );
  assertEquals(relatorSentry.eventos.length, 1);
  assertEquals(
    relatorCrons.checkIns[relatorCrons.checkIns.length - 1].status,
    "error",
  );
});

Deno.test("roteador_painel: valida erros de configuracao, metodos 405, payloads invalidos, containers degradados e fallback null de banco_supabase", async () => {
  const { env, supabase, relatorSentry } = criarAmbienteTeste();
  await supabase.salvarContaPainel("u-boot", {
    email: "admin@arestaclimb.com",
    papel: "admin",
    croquis_permitidos: [],
  });
  supabase.registrarUsuarioAuth("jwt-admin", {
    userId: "u-admin",
    email: "admin@arestaclimb.com",
    emailConfirmado: true,
  });

  // Métodos HTTP não permitidos (405) em todas as rotas
  for (const [rota, metodo] of [
    [ROTA_OBTER_ROBOTS_TXT_PAINEL, "POST"],
    [ROTA_OBTER_SAUDE_PAINEL_API, "POST"],
    [ROTA_INGERIR_METRICAS_VM_GCP, "GET"],
    [ROTA_LISTAR_CONTAS_PAINEL, "DELETE"],
    ["/api/v1/painel/admin/contas/c-1", "GET"],
    [ROTA_OBTER_SAUDE_BACKENDS, "POST"],
    [ROTA_OBTER_ERROS_SENTRY, "POST"],
  ]) {
    const r = await processarRequisicaoPainel(
      new Request(`https://painel.arestaclimb.com${rota}`, { method: metodo }),
      env,
    );
    assertEquals(r.status, 405);
  }

  // Token JWT inválido (401) e conta_id com barra extra (400)
  const rTokenInv = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_OBTER_SESSAO_PAINEL}`, {
      headers: { Authorization: "Bearer jwt-desconhecido" },
    }),
    env,
  );
  assertEquals(rTokenInv.status, 401);

  const rContaInv = await processarRequisicaoPainel(
    new Request("https://painel.arestaclimb.com/api/v1/painel/admin/contas/nao-eh-uuid", {
      method: "DELETE",
      headers: { Authorization: "Bearer jwt-admin" },
    }),
    env,
  );
  assertEquals(rContaInv.status, 400);

  const rUriMalformado = await processarRequisicaoPainel(
    new Request("https://painel.arestaclimb.com/api/v1/painel/admin/contas/%ZZ", {
      method: "DELETE",
      headers: { Authorization: "Bearer jwt-admin" },
    }),
    env,
  );
  assertEquals(rUriMalformado.status, 400);

  const rDeleteSemAuth = await processarRequisicaoPainel(
    new Request(
      "https://painel.arestaclimb.com/api/v1/painel/admin/contas/00000000-0000-4000-8000-000000000001",
      {
        method: "DELETE",
      },
    ),
    env,
  );
  assertEquals(rDeleteSemAuth.status, 401);

  // servico malformado em GET /erros/sentry -> HTTP 400 sem gerar alerta Sentry
  const rServicoInv = await processarRequisicaoPainel(
    new Request(
      `https://painel.arestaclimb.com${ROTA_OBTER_ERROS_SENTRY}?servico=bad%20query`,
      { headers: { Authorization: "Bearer jwt-admin" } },
    ),
    env,
  );
  assertEquals(rServicoInv.status, 400);

  // Payloads inválidos em PUT /admin/contas (JSON quebrado, email vazio, croquis não array, ativo não boolean)
  for (const corpo of ["{invalido", JSON.stringify({ email: "", papel: "dev", croquis_permitidos: [] }), JSON.stringify({ email: "a@b.com", papel: "dev", croquis_permitidos: "nao-array" }), JSON.stringify({ email: "a@b.com", papel: "dev", croquis_permitidos: [], ativo: "sim" })]) {
    const r = await processarRequisicaoPainel(
      new Request(`https://painel.arestaclimb.com${ROTA_SALVAR_CONTA_PAINEL}`, {
        method: "PUT",
        headers: { Authorization: "Bearer jwt-admin", "Content-Type": "application/json" },
        body: corpo,
      }),
      env,
    );
    assertEquals(r.status, 400);
  }

  // VM GCP com payload inválido (não-objeto, containers_degradados não array, item inválido) e válido com degradados
  for (const corpo of [
    "null",
    JSON.stringify({ ram_pct: 101, disco_pct: 10, load_1m: 0, load_5m: 0, load_15m: 0, containers_saudaveis: 1, containers_degradados: [] }),
    JSON.stringify({ ram_pct: 10, disco_pct: 10, ts: "2026-99-99T00:00:00Z", load_1m: 0, load_5m: 0, load_15m: 0, containers_saudaveis: 1, containers_degradados: [] }),
    JSON.stringify({ ram_pct: 10, disco_pct: 10, load_1m: 0, load_5m: 0, load_15m: 0, containers_saudaveis: 1, containers_degradados: "x" }),
    JSON.stringify({ ram_pct: 10, disco_pct: 10, load_1m: 0, load_5m: 0, load_15m: 0, containers_saudaveis: 1, containers_degradados: [null] }),
    JSON.stringify({ ram_pct: 10, disco_pct: 10, load_1m: 0, load_5m: 0, load_15m: 0, containers_saudaveis: 1, containers_degradados: [{ nome: 123, estado: "exited" }] }),
  ]) {
    const r = await processarRequisicaoPainel(
      new Request(`https://painel.arestaclimb.com${ROTA_INGERIR_METRICAS_VM_GCP}`, {
        method: "POST",
        headers: { Authorization: "Bearer token-vm-super-secreto", "Content-Type": "application/json" },
        body: corpo,
      }),
      env,
    );
    assertEquals(r.status, 400);
  }

  const rVmDegradado = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_INGERIR_METRICAS_VM_GCP}`, {
      method: "POST",
      headers: { Authorization: "Bearer token-vm-super-secreto", "Content-Type": "application/json" },
      body: JSON.stringify({
        ram_pct: 88,
        disco_pct: 70,
        load_1m: 1,
        load_5m: 1.5,
        load_15m: 1.2,
        containers_saudaveis: 4,
        containers_degradados: [
          { nome: "waha", estado: "exited", detalhe: "OOMKilled" },
          { nome: "ntfy", estado: "restarting" },
        ],
      }),
    }),
    env,
  );
  assertEquals(rVmDegradado.status, 202);

  // Falha no snapshot do banco durante GET /saude/backends -> banco_supabase: null + evento no Sentry
  supabase.erroForcadoSnapshot = "Snapshot timeout";
  const rSaudeSemBanco = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_OBTER_SAUDE_BACKENDS}`, {
      headers: { Authorization: "Bearer jwt-admin" },
    }),
    env,
  );
  assertEquals(rSaudeSemBanco.status, 200);
  assertEquals((await rSaudeSemBanco.json()).banco_supabase, null);
  assertEquals(relatorSentry.eventos.length, 1);

  // Snapshot do banco filtra falhas HTTP e cron históricas fora do intervalo [inicio, fim]
  supabase.erroForcadoSnapshot = null;
  supabase.snapshotBanco = {
    ...supabase.snapshotBanco,
    falhas_http: [
      {
        id: 1,
        status_code: 500,
        timed_out: false,
        error_msg: "Antiga fora da janela",
        content: null,
        created: "2026-12-10T03:00:00Z",
      },
      {
        id: 2,
        status_code: 502,
        timed_out: false,
        error_msg: "Recente dentro da janela",
        content: null,
        created: "2026-12-25T12:00:00Z",
      },
    ],
    falhas_cron: [
      {
        runid: 10,
        jobid: 1,
        jobname: "atualizar-dados-dinamicos-10m",
        status: "failed",
        return_message: "Falha antiga pre-Vault",
        start_time: "2026-12-10T03:53:00Z",
      },
      {
        runid: 11,
        jobid: 1,
        jobname: "atualizar-dados-dinamicos-10m",
        status: "failed",
        return_message: "Falha dentro do periodo",
        start_time: "2026-12-26T00:05:00Z",
      },
    ],
  };
  const rSaudeFiltrada = await processarRequisicaoPainel(
    new Request(
      `https://painel.arestaclimb.com${ROTA_OBTER_SAUDE_BACKENDS}?inicio=2026-12-25&fim=2026-12-26`,
      { headers: { Authorization: "Bearer jwt-admin" } },
    ),
    env,
  );
  assertEquals(rSaudeFiltrada.status, 200);
  const corpoSaudeFiltrada = await rSaudeFiltrada.json();
  assertEquals(corpoSaudeFiltrada.banco_supabase.falhas_http.map((f: { id: number }) => f.id), [2]);
  assertEquals(corpoSaudeFiltrada.banco_supabase.falhas_cron.map((c: { runid: number }) => c.runid), [11]);

  // Erros de configuração Fail-Fast (sem Supabase, sem R2, sem Sentry API token) -> 502
  const rSemSupa = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_OBTER_SESSAO_PAINEL}`, {
      headers: { Authorization: "Bearer qualquer" },
    }),
    { SENTRY_DSN: env.SENTRY_DSN, relatorSentry },
  );
  assertEquals(rSemSupa.status, 502);

  const rSemR2 = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_OBTER_SAUDE_BACKENDS}`, {
      headers: { Authorization: "Bearer jwt-admin" },
    }),
    { ...env, CLIMA_HISTORICO_BUCKET: undefined },
  );
  assertEquals(rSemR2.status, 502);

  const rSemSentryToken = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_OBTER_ERROS_SENTRY}`, {
      headers: { Authorization: "Bearer jwt-admin" },
    }),
    { ...env, clienteSentryApi: undefined, SENTRY_API_TOKEN: undefined },
  );
  assertEquals(rSemSentryToken.status, 502);

  // Instanciação default via env vars (sem injeções) exercita fábricas HTTP reais com fetch fail-fast
  const rFabricasHttp = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_OBTER_SESSAO_PAINEL}`, {
      headers: { Authorization: "Bearer jwt-invalido" },
    }),
    {
      SUPABASE_URL: "http://127.0.0.1:1",
      SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x",
      SUPABASE_SECRET_KEY: "sb_secret_x",
      SENTRY_DSN: env.SENTRY_DSN,
      relatorSentry,
    },
  );
  assertEquals(rFabricasHttp.status, 502);

  // Instanciação default do ClienteSentryApiHttp via SENTRY_API_TOKEN + fetchSentry local
  const rSentryHttp = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_OBTER_ERROS_SENTRY}`, {
      headers: { Authorization: "Bearer jwt-admin" },
    }),
    {
      ...env,
      clienteSentryApi: undefined,
      SENTRY_API_TOKEN: "token-sentry-teste",
      fetchSentry: (entrada) => {
        const u = String(entrada);
        if (u.endsWith("/projects/")) {
          return Promise.resolve(new Response(JSON.stringify([{ id: "1", slug: "aresta-backend" }]), { status: 200 }));
        }
        if (u.includes("/stats_v2/")) {
          return Promise.resolve(new Response(JSON.stringify({ intervals: [], groups: [] }), { status: 200 }));
        }
        return Promise.resolve(new Response(JSON.stringify([]), { status: 200 }));
      },
    },
  );
  assertEquals(rSentryHttp.status, 200);
});

Deno.test("roteador_painel: 9 rotas da Fatia 2 (Analytics, Feedbacks, Clima, Dados Abertos e Ingestao Saude Clima) com RBAC e validacoes 400", async () => {
  const { env, supabase, relatorSentry } = criarAmbienteTeste();
  const serving = new BucketR2PainelFake();
  const dinamico = new BucketR2PainelFake();
  const analytics = new ClienteAnalyticsPainelFake();
  const github = new ClienteGithubFeedbacksFake();
  const drive = new ClienteGoogleDriveFake();

  const envF2: AmbientePainelApi = {
    ...env,
    PAINEL_INGESTAO_CLIMA_TOKEN: "token-clima-secreto",
    SERVING_BUCKET: serving,
    DINAMICO_BUCKET: dinamico,
    clienteAnalytics: analytics,
    clienteGithubFeedbacks: github,
    clienteGoogleDrive: drive,
  };

  supabase.registrarUsuarioAuth("jwt-admin", {
    userId: "u-admin",
    email: "admin@arestaclimb.com",
    emailConfirmado: true,
  });
  supabase.registrarUsuarioAuth("jwt-autor", {
    userId: "u-autor",
    email: "autor@arestaclimb.com",
    emailConfirmado: true,
  });
  await supabase.salvarContaPainel("u-boot", {
    email: "admin@arestaclimb.com",
    papel: "admin",
    croquis_permitidos: [],
  });
  await supabase.salvarContaPainel("u-boot", {
    email: "autor@arestaclimb.com",
    papel: "autor_croqui",
    croquis_permitidos: ["br_mg_cipo"],
  });

  // 1) POST /ingestao/saude-clima: 405, 401, 400 (schema inválido), 202 (válido)
  assertEquals(
    (await processarRequisicaoPainel(
      new Request(`https://painel.arestaclimb.com${ROTA_INGERIR_SAUDE_CLIMA}`, { method: "GET" }),
      envF2,
    )).status,
    405,
  );
  assertEquals(
    (await processarRequisicaoPainel(
      new Request(`https://painel.arestaclimb.com${ROTA_INGERIR_SAUDE_CLIMA}`, {
        method: "POST",
        headers: { Authorization: "Bearer errado" },
        body: "{}",
      }),
      envF2,
    )).status,
    401,
  );
  assertEquals(
    (await processarRequisicaoPainel(
      new Request(`https://painel.arestaclimb.com${ROTA_INGERIR_SAUDE_CLIMA}`, {
        method: "POST",
        headers: { Authorization: "Bearer token-clima-secreto" },
        body: JSON.stringify({ duracao_ms: -5, fontes: {} }),
      }),
      envF2,
    )).status,
    400,
  );
  const resIngest = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_INGERIR_SAUDE_CLIMA}`, {
      method: "POST",
      headers: { Authorization: "Bearer token-clima-secreto" },
      body: JSON.stringify({
        ts: "2026-12-26T00:03:00Z",
        duracao_ms: 1200,
        cpu_ms: 250,
        fontes: {
          cemaden: { status: "ok", coletou: true, rodada_utc: "2026-12-26T00:00:00Z" },
        },
        ufs_falhas_cemaden: [],
      }),
    }),
    envF2,
  );
  assertEquals(resIngest.status, 202);

  // 2) GET /analytics/panorama: autor -> 403, normalizar_historico inválido -> 400, admin -> 200
  assertEquals(
    (await processarRequisicaoPainel(
      new Request(`https://painel.arestaclimb.com${ROTA_OBTER_ANALYTICS_PANORAMA}`, {
        headers: { Authorization: "Bearer jwt-autor" },
      }),
      envF2,
    )).status,
    403,
  );
  assertEquals(
    (await processarRequisicaoPainel(
      new Request(
        `https://painel.arestaclimb.com${ROTA_OBTER_ANALYTICS_PANORAMA}?normalizar_historico=talvez`,
        { headers: { Authorization: "Bearer jwt-admin" } },
      ),
      envF2,
    )).status,
    400,
  );
  const resPano = await processarRequisicaoPainel(
    new Request(
      `https://painel.arestaclimb.com${ROTA_OBTER_ANALYTICS_PANORAMA}?inicio=2026-01-01&fim=2026-12-26&normalizar_historico=false`,
      { headers: { Authorization: "Bearer jwt-admin" } },
    ),
    envF2,
  );
  assertEquals(resPano.status, 200);
  assertEquals((await resPano.json()).historico_normalizado, false);

  // 3) GET /analytics/croquis/{id} e /croquis/{id}/feedbacks: %ZZ -> 400, autor outro croqui -> 403 antes de chamar cliente, croqui permitido -> 200
  assertEquals(
    (await processarRequisicaoPainel(
      new Request("https://painel.arestaclimb.com/api/v1/painel/analytics/croquis/%ZZ", {
        headers: { Authorization: "Bearer jwt-admin" },
      }),
      envF2,
    )).status,
    400,
  );
  assertEquals(
    (await processarRequisicaoPainel(
      new Request("https://painel.arestaclimb.com/api/v1/painel/analytics/croquis/br_rj_urca", {
        headers: { Authorization: "Bearer jwt-autor" },
      }),
      envF2,
    )).status,
    403,
  );
  assertEquals(analytics.chamadasCroqui.length, 0);
  assertEquals(
    (await processarRequisicaoPainel(
      new Request("https://painel.arestaclimb.com/api/v1/painel/analytics/croquis/br_mg_cipo", {
        headers: { Authorization: "Bearer jwt-autor" },
      }),
      envF2,
    )).status,
    200,
  );
  assertEquals(
    (await processarRequisicaoPainel(
      new Request("https://painel.arestaclimb.com/api/v1/painel/croquis/br_rj_urca/feedbacks", {
        headers: { Authorization: "Bearer jwt-autor" },
      }),
      envF2,
    )).status,
    403,
  );
  assertEquals(github.chamadas.length, 0);
  assertEquals(
    (await processarRequisicaoPainel(
      new Request("https://painel.arestaclimb.com/api/v1/painel/croquis/br_mg_cipo/feedbacks", {
        headers: { Authorization: "Bearer jwt-autor" },
      }),
      envF2,
    )).status,
    200,
  );

  // 4) GET /clima/saude, /clima/epochs, /clima/epochs/conteudo
  const resClimaSaude = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_OBTER_SAUDE_CLIMA_PAINEL}`, {
      headers: { Authorization: "Bearer jwt-admin" },
    }),
    envF2,
  );
  assertEquals(resClimaSaude.status, 200);
  assertEquals((await resClimaSaude.json()).logs_saude_clima.length, 1);

  const resEpochs = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_LISTAR_EPOCHS_CLIMA}`, {
      headers: { Authorization: "Bearer jwt-admin" },
    }),
    envF2,
  );
  assertEquals(resEpochs.status, 200);

  // camada inválida -> 400 sem gerar alerta 502 no Sentry
  assertEquals(
    (await processarRequisicaoPainel(
      new Request(
        `https://painel.arestaclimb.com${ROTA_OBTER_CONTEUDO_EPOCH_CLIMA}?camada=invalida`,
        { headers: { Authorization: "Bearer jwt-admin" } },
      ),
      envF2,
    )).status,
    400,
  );
  assertEquals(relatorSentry.eventos.length, 0);

  // 5) GET /dados-abertos/listar e /dados-abertos/objeto
  await serving.put("v4/indice.binarypb", new Uint8Array([1, 2, 3]));
  assertEquals(
    (await processarRequisicaoPainel(
      new Request(
        `https://painel.arestaclimb.com${ROTA_LISTAR_DADOS_ABERTOS}?bucket=serving`,
        { headers: { Authorization: "Bearer jwt-admin" } },
      ),
      envF2,
    )).status,
    200,
  );
  const resObj = await processarRequisicaoPainel(
    new Request(
      `https://painel.arestaclimb.com${ROTA_OBTER_OBJETO_DADOS_ABERTOS}?bucket=serving&chave=v4/indice.binarypb`,
      { headers: { Authorization: "Bearer jwt-admin" } },
    ),
    envF2,
  );
  assertEquals(resObj.status, 200);
  assertEquals(new Uint8Array(await resObj.arrayBuffer()), new Uint8Array([1, 2, 3]));
  assertEquals(
    (await processarRequisicaoPainel(
      new Request(
        `https://painel.arestaclimb.com${ROTA_OBTER_OBJETO_DADOS_ABERTOS}?bucket=serving&chave=v4/`,
        { headers: { Authorization: "Bearer jwt-admin" } },
      ),
      envF2,
    )).status,
    400,
  );
  assertEquals(relatorSentry.eventos.length, 0);

  // Validações adicionais de 405, 401, 400 e fábricas HTTP reais da Fatia 2
  for (const rotaGet of [
    ROTA_OBTER_ANALYTICS_PANORAMA,
    "/api/v1/painel/analytics/croquis/br_mg_cipo",
    "/api/v1/painel/croquis/br_mg_cipo/feedbacks",
    ROTA_OBTER_SAUDE_CLIMA_PAINEL,
    ROTA_LISTAR_EPOCHS_CLIMA,
    `${ROTA_OBTER_CONTEUDO_EPOCH_CLIMA}?camada=atual`,
    `${ROTA_LISTAR_DADOS_ABERTOS}?bucket=serving`,
    `${ROTA_OBTER_OBJETO_DADOS_ABERTOS}?bucket=serving&chave=v4/indice.binarypb`,
  ]) {
    assertEquals(
      (await processarRequisicaoPainel(
        new Request(`https://painel.arestaclimb.com${rotaGet}`, { method: "POST" }),
        envF2,
      )).status,
      405,
    );
    assertEquals(
      (await processarRequisicaoPainel(
        new Request(`https://painel.arestaclimb.com${rotaGet}`),
        envF2,
      )).status,
      401,
    );
  }

  // croqui_id fora da regex, pacote/escopo_primario inválidos e payloads inválidos em saude-clima -> 400
  assertEquals(
    (await processarRequisicaoPainel(
      new Request("https://painel.arestaclimb.com/api/v1/painel/analytics/croquis/invalido!slug", {
        headers: { Authorization: "Bearer jwt-admin" },
      }),
      envF2,
    )).status,
    400,
  );
  assertEquals(
    (await processarRequisicaoPainel(
      new Request(
        `https://painel.arestaclimb.com${ROTA_OBTER_CONTEUDO_EPOCH_CLIMA}?camada=cold&pacote=errado`,
        { headers: { Authorization: "Bearer jwt-admin" } },
      ),
      envF2,
    )).status,
    400,
  );
  assertEquals(
    (await processarRequisicaoPainel(
      new Request(
        `https://painel.arestaclimb.com${ROTA_OBTER_CONTEUDO_EPOCH_CLIMA}?camada=hot&escopo_primario=errado`,
        { headers: { Authorization: "Bearer jwt-admin" } },
      ),
      envF2,
    )).status,
    400,
  );
  for (const corpoInvalido of [
    "[]",
    JSON.stringify({ duracao_ms: 100, fontes: { cemaden: "invalido" } }),
    JSON.stringify({ duracao_ms: 100, fontes: { cemaden: { status: "errado", coletou: true } } }),
  ]) {
    assertEquals(
      (await processarRequisicaoPainel(
        new Request(`https://painel.arestaclimb.com${ROTA_INGERIR_SAUDE_CLIMA}`, {
          method: "POST",
          headers: { Authorization: "Bearer token-clima-secreto" },
          body: corpoInvalido,
        }),
        envF2,
      )).status,
      400,
    );
  }
  // Payload válido mínimo sem cpu_ms e sem ufs_falhas_cemaden
  assertEquals(
    (await processarRequisicaoPainel(
      new Request(`https://painel.arestaclimb.com${ROTA_INGERIR_SAUDE_CLIMA}`, {
        method: "POST",
        headers: { Authorization: "Bearer token-clima-secreto" },
        body: JSON.stringify({
          duracao_ms: 500,
          fontes: { cemaden: { status: "ok", coletou: false } },
        }),
      }),
      envF2,
    )).status,
    202,
  );

  // Falta de bindings R2 públicos e credenciais Drive -> 502 Fail-Fast
  assertEquals(
    (await processarRequisicaoPainel(
      new Request(
        `https://painel.arestaclimb.com${ROTA_LISTAR_DADOS_ABERTOS}?bucket=dinamico`,
        { headers: { Authorization: "Bearer jwt-admin" } },
      ),
      { ...envF2, DINAMICO_BUCKET: undefined },
    )).status,
    502,
  );
  assertEquals(
    (await processarRequisicaoPainel(
      new Request(
        `https://painel.arestaclimb.com${ROTA_OBTER_CONTEUDO_EPOCH_CLIMA}?camada=cold&data=2026-12-01&pacote=previsoes&arquivo=previsoes/a.json.gz`,
        { headers: { Authorization: "Bearer jwt-admin" } },
      ),
      { ...envF2, clienteGoogleDrive: undefined },
    )).status,
    502,
  );
  assertEquals(
    (await processarRequisicaoPainel(
      new Request("https://painel.arestaclimb.com/api/v1/painel/croquis/br_mg_cipo/feedbacks", {
        headers: { Authorization: "Bearer jwt-admin" },
      }),
      { ...envF2, clienteGithubFeedbacks: undefined },
    )).status,
    502,
  );

  // Fábricas HTTP reais de Analytics (OAuth), GitHub e Google Drive
  const resPanoHttp = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_OBTER_ANALYTICS_PANORAMA}`, {
      headers: { Authorization: "Bearer jwt-admin" },
    }),
    {
      ...envF2,
      clienteAnalytics: undefined,
      GA4_OAUTH_CLIENT_ID: "cid",
      GA4_OAUTH_CLIENT_SECRET: "sec",
      GA4_OAUTH_REFRESH_TOKEN: "rtok",
      fetchAnalytics: (entrada) => {
        const u = String(entrada);
        if (u === "https://oauth2.googleapis.com/token") {
          return Promise.resolve(
            new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), { status: 200 }),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({ reports: [{}, {}, {}, {}, {}] }), { status: 200 }),
        );
      },
    },
  );
  assertEquals(resPanoHttp.status, 200);

  const { privateKey: chaveGithubTeste } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs1", format: "pem" },
  });
  const { privateKey: chaveDriveTeste } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  const resGithubHttp = await processarRequisicaoPainel(
    new Request("https://painel.arestaclimb.com/api/v1/painel/croquis/br_mg_cipo/feedbacks", {
      headers: { Authorization: "Bearer jwt-admin" },
    }),
    {
      ...envF2,
      clienteGithubFeedbacks: undefined,
      PAINEL_GITHUB_APP_CLIENT_ID: "Iv23liPainelBot",
      PAINEL_GITHUB_APP_PRIVATE_KEY: chaveGithubTeste,
      PAINEL_GITHUB_APP_INSTALLATION_ID: "424242",
      fetchGithub: (entrada) => {
        if (String(entrada).endsWith("/access_tokens")) {
          return Promise.resolve(
            new Response(JSON.stringify({ token: "ghs_ok" }), { status: 201 }),
          );
        }
        return Promise.resolve(new Response("[]", { status: 200 }));
      },
    },
  );
  assertEquals(resGithubHttp.status, 200);

  const resDriveHttp = await processarRequisicaoPainel(
    new Request(
      `https://painel.arestaclimb.com${ROTA_OBTER_CONTEUDO_EPOCH_CLIMA}?camada=cold&data=2026-11-11&pacote=previsoes&arquivo=previsoes/a.json.gz`,
      { headers: { Authorization: "Bearer jwt-admin" } },
    ),
    {
      ...envF2,
      clienteGoogleDrive: undefined,
      PAINEL_GOOGLE_DRIVE_SA_JSON: JSON.stringify({
        client_email: "painel-drive-readonly@app-escalada-croquis.iam.gserviceaccount.com",
        private_key: chaveDriveTeste,
      }),
    },
  );
  assertEquals(resDriveHttp.status, 404);
});
