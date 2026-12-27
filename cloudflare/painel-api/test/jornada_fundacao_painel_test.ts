// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Teste de jornada ponta a ponta da Fatia 1 (`aresta-painel-api` / PEA-0044)
 * exercitando o caminho real completo pelo roteador HTTP e gatilho `scheduled`.
 */

import { assertEquals } from "@std/assert";
import {
  type RespostaErrosSentry,
  type RespostaListarContasPainel,
  type RespostaSaudeBackends,
  type RespostaSessaoPainel,
  ROTA_INGERIR_METRICAS_VM_GCP,
  ROTA_LISTAR_CONTAS_PAINEL,
  ROTA_OBTER_ERROS_SENTRY,
  ROTA_OBTER_SAUDE_BACKENDS,
  ROTA_OBTER_SESSAO_PAINEL,
  ROTA_REVOGAR_CONTA_PAINEL,
  ROTA_SALVAR_CONTA_PAINEL,
} from "../../../aresta_api/openapi/generated/ts/painel.ts";
import { RelatorSentryFake } from "../../../supabase/functions/compartilhado/relator_sentry_fake.ts";
import { RelatorSentryCronsFake } from "../../../supabase/functions/compartilhado/sentry_crons_fake.ts";
import { ClienteSentryApiFake } from "./cliente_sentry_api_fake.ts";
import { ClienteSupabasePainelFake } from "./cliente_supabase_painel_fake.ts";
import { anexarLinhaNdjsonR2, construirChaveLogSaude } from "../src/repositorio_logs_r2.ts";
import { BucketR2PainelFake } from "./repositorio_logs_r2_fake.ts";
import {
  type AmbientePainelApi,
  executarCronUptimePainel,
  processarRequisicaoPainel,
} from "../src/roteador_painel.ts";

Deno.test("jornada_fundacao_painel: fluxo E2E completo de primeiro login, gestao RBAC, cron+compactacao D-1, ingestao VM, saude e Sentry", async () => {
  const supabase = new ClienteSupabasePainelFake();
  const r2 = new BucketR2PainelFake();
  const sentryApi = new ClienteSentryApiFake();
  const relatorSentry = new RelatorSentryFake();
  const relatorCrons = new RelatorSentryCronsFake();

  // Bootstrap inicial do 1º admin (equivalente ao SQL único inicial)
  const contaAdmin = await supabase.salvarContaPainel("u-bootstrap", {
    email: "renato@arestaclimb.com",
    papel: "admin",
    croquis_permitidos: [],
  });
  supabase.registrarUsuarioAuth("jwt-admin", {
    userId: "u-renato",
    email: "renato@arestaclimb.com",
    emailConfirmado: true,
  });
  supabase.registrarUsuarioAuth("jwt-dev", {
    userId: "u-dev",
    email: "dev@arestaclimb.com",
    emailConfirmado: true,
  });
  supabase.registrarUsuarioAuth("jwt-autor", {
    userId: "u-autor",
    email: "autor@arestaclimb.com",
    emailConfirmado: true,
  });

  // Popula um log bruto de D-1 (2026-12-25) para validar compactação não-destrutiva no cron às 00:10 UTC
  await anexarLinhaNdjsonR2(r2, "vm_gcp", {
    ts: "2026-12-25T23:55:00Z",
    ram_pct: 40.0,
    disco_pct: 50.0,
    load_1m: 0.2,
    load_5m: 0.25,
    load_15m: 0.2,
    containers_saudaveis: 5,
    containers_degradados: [],
  });

  const env: AmbientePainelApi = {
    SENTRY_DSN: "https://pub@o1.ingest.sentry.io/42",
    SENTRY_ORG_SLUG: "aresta-climb",
    PAINEL_INGESTAO_VM_TOKEN: "segredo-vm-64hex",
    CLIMA_HISTORICO_BUCKET: r2,
    clienteSupabase: supabase,
    clienteSentryApi: sentryApi,
    relatorSentry,
    relatorSentryCrons: relatorCrons,
    fetchSondas: (url) => {
      if (new URL(String(url)).hostname === "ntfy.arestaclimb.com") {
        return Promise.reject(new DOMException("timeout", "TimeoutError"));
      }
      return Promise.resolve(new Response("ok", { status: 200 }));
    },
    agora: () => new Date("2026-12-26T00:10:00Z"),
  };

  // 1. Primeiro login confirmado do admin vincula user_id
  const resSessaoAdmin = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_OBTER_SESSAO_PAINEL}`, {
      headers: { Authorization: "Bearer jwt-admin" },
    }),
    env,
  );
  assertEquals(resSessaoAdmin.status, 200);
  const sessaoAdmin = (await resSessaoAdmin.json()) as RespostaSessaoPainel;
  assertEquals(sessaoAdmin.autorizado, true);
  assertEquals(sessaoAdmin.papel, "admin");

  // 2. Admin cria conta dev e conta autor_croqui
  const resCriarDev = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_SALVAR_CONTA_PAINEL}`, {
      method: "PUT",
      headers: {
        Authorization: "Bearer jwt-admin",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: "dev@arestaclimb.com",
        papel: "dev",
        croquis_permitidos: [],
      }),
    }),
    env,
  );
  assertEquals(resCriarDev.status, 200);

  const resCriarAutor = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_SALVAR_CONTA_PAINEL}`, {
      method: "PUT",
      headers: {
        Authorization: "Bearer jwt-admin",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: "autor@arestaclimb.com",
        papel: "autor_croqui",
        croquis_permitidos: ["br_mg_cipo"],
      }),
    }),
    env,
  );
  assertEquals(resCriarAutor.status, 200);
  const contaAutor = await resCriarAutor.json();

  // Tentativa de revogar o último admin vinculado -> HTTP 409
  const resLockout = await processarRequisicaoPainel(
    new Request(
      `https://painel.arestaclimb.com${ROTA_REVOGAR_CONTA_PAINEL.replace("{conta_id}", contaAdmin.id)}`,
      {
        method: "DELETE",
        headers: { Authorization: "Bearer jwt-admin" },
      },
    ),
    env,
  );
  assertEquals(resLockout.status, 409);

  // 3. Cron de 5 min sonda 13 alvos (incluindo aresta-cemaden-proxy e timeout com status: null), grava NDJSON e compacta D-1
  await executarCronUptimePainel(env);
  assertEquals(
    await r2.get(construirChaveLogSaude("vm_gcp", "2026-12-25", false)),
    null,
  );
  assertEquals(
    (await r2.get(construirChaveLogSaude("vm_gcp", "2026-12-25", true))) !== null,
    true,
  );
  assertEquals(relatorCrons.checkIns.map((c) => c.status), ["in_progress", "ok"]);

  // 4. VM GCP envia snapshot autenticado de hoje (2026-12-26)
  const resVm = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_INGERIR_METRICAS_VM_GCP}`, {
      method: "POST",
      headers: {
        Authorization: "Bearer segredo-vm-64hex",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ts: "2026-12-26T00:10:00Z",
        ram_pct: 48.3,
        disco_pct: 52.1,
        load_1m: 0.3,
        load_5m: 0.35,
        load_15m: 0.28,
        containers_saudaveis: 5,
        containers_degradados: [],
      }),
    }),
    env,
  );
  assertEquals(resVm.status, 202);

  // 5. Dev consulta /saude/backends (unificando D-1 .gz + D0 .ndjson + banco_supabase) e /erros/sentry
  const resSaude = await processarRequisicaoPainel(
    new Request(
      `https://painel.arestaclimb.com${ROTA_OBTER_SAUDE_BACKENDS}?inicio=2026-12-25&fim=2026-12-26`,
      { headers: { Authorization: "Bearer jwt-dev" } },
    ),
    env,
  );
  assertEquals(resSaude.status, 200);
  const saude = (await resSaude.json()) as RespostaSaudeBackends;
  assertEquals(saude.logs_uptime.length, 1);
  assertEquals(saude.logs_uptime[0].alvos["aresta-cemaden-proxy"].ok, true);
  assertEquals(saude.logs_uptime[0].alvos["ntfy-vm"].status, null);
  assertEquals(saude.logs_vm_gcp.length, 2);
  assertEquals(saude.banco_supabase?.tamanho_banco_bytes, 52_428_800);

  const resSentry = await processarRequisicaoPainel(
    new Request(
      `https://painel.arestaclimb.com${ROTA_OBTER_ERROS_SENTRY}?projeto=aresta-backend&servico=painel-api&ambiente=producao`,
      { headers: { Authorization: "Bearer jwt-dev" } },
    ),
    env,
  );
  assertEquals(resSentry.status, 200);
  assertEquals(resSentry.headers.get("Cache-Control"), "no-store");
  const errosSentry = (await resSentry.json()) as RespostaErrosSentry;
  assertEquals(errosSentry.total_eventos, 12);

  // 6. autor_croqui recebe 403 nas rotas operacionais e administrativas
  for (const rota of [ROTA_LISTAR_CONTAS_PAINEL, ROTA_OBTER_SAUDE_BACKENDS, ROTA_OBTER_ERROS_SENTRY]) {
    const res403 = await processarRequisicaoPainel(
      new Request(`https://painel.arestaclimb.com${rota}`, {
        headers: { Authorization: "Bearer jwt-autor" },
      }),
      env,
    );
    assertEquals(res403.status, 403);
  }

  // 7. Admin revoga autor_croqui e verifica auditoria completa
  const resRevogarAutor = await processarRequisicaoPainel(
    new Request(
      `https://painel.arestaclimb.com${ROTA_REVOGAR_CONTA_PAINEL.replace("{conta_id}", contaAutor.id)}`,
      {
        method: "DELETE",
        headers: { Authorization: "Bearer jwt-admin" },
      },
    ),
    env,
  );
  assertEquals(resRevogarAutor.status, 200);

  const resContas = await processarRequisicaoPainel(
    new Request(`https://painel.arestaclimb.com${ROTA_LISTAR_CONTAS_PAINEL}`, {
      headers: { Authorization: "Bearer jwt-admin" },
    }),
    env,
  );
  assertEquals(resContas.status, 200);
  const listaContas = (await resContas.json()) as RespostaListarContasPainel;
  assertEquals(listaContas.contas.length, 3);
  assertEquals(
    listaContas.auditoria_recente.some((a) => a.acao === "ACESSO_REVOGADO"),
    true,
  );
  assertEquals(relatorSentry.eventos.length, 0);
});
