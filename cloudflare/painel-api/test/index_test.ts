// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals } from "@std/assert";
import { ROTA_OBTER_SAUDE_PAINEL_API } from "../../../aresta_api/openapi/generated/ts/painel.ts";
import { criarOpcoesSentry, manipuladorWorkerPainel } from "../src/index.ts";
import { ClienteSupabasePainelFake } from "./cliente_supabase_painel_fake.ts";
import { BucketR2PainelFake } from "./repositorio_logs_r2_fake.ts";
import { RelatorSentryCronsFake } from "../../../supabase/functions/compartilhado/sentry_crons_fake.ts";

Deno.test("index: criarOpcoesSentry sanitiza cabecalhos sensiveis no beforeSend e manipulador delega fetch/scheduled", async () => {
  const opcoes = criarOpcoesSentry({ SENTRY_DSN: "https://pub@o1.ingest.sentry.io/42" });
  assertEquals(opcoes.dsn, "https://pub@o1.ingest.sentry.io/42");

  const evento = {
    request: {
      headers: {
        authorization: "Bearer segredo",
        cookie: "sid=123",
        "x-api-key": "chave",
        "cf-access-client-id": "cid",
        "cf-access-client-secret": "csec",
        "cf-access-jwt-assertion": "jwt",
        accept: "application/json",
      },
    },
  };
  const sanitizado = opcoes.beforeSend(evento as never);
  assertEquals("authorization" in sanitizado.request!.headers!, false);
  assertEquals("cookie" in sanitizado.request!.headers!, false);
  assertEquals("x-api-key" in sanitizado.request!.headers!, false);
  assertEquals("cf-access-client-id" in sanitizado.request!.headers!, false);
  assertEquals("cf-access-client-secret" in sanitizado.request!.headers!, false);
  assertEquals("cf-access-jwt-assertion" in sanitizado.request!.headers!, false);
  assertEquals(sanitizado.request!.headers!["accept"], "application/json");

  const tarefasBg: Promise<unknown>[] = [];
  const ctx = {
    waitUntil(p: Promise<unknown>) {
      tarefasBg.push(p);
    },
    passThroughOnException() {},
  };

  const res = await manipuladorWorkerPainel.fetch(
    new Request(`https://painel.arestaclimb.com${ROTA_OBTER_SAUDE_PAINEL_API}`),
    {},
    ctx,
  );
  assertEquals(res.status, 200);

  const cronsFake = new RelatorSentryCronsFake();
  await manipuladorWorkerPainel.scheduled(
    { scheduledTime: Date.parse("2026-12-26T00:10:00Z"), cron: "*/5 * * * *" },
    {
      SENTRY_DSN: "https://pub@o1.ingest.sentry.io/42",
      CLIMA_HISTORICO_BUCKET: new BucketR2PainelFake(),
      clienteSupabase: new ClienteSupabasePainelFake(),
      relatorSentryCrons: cronsFake,
      fetchSondas: () => Promise.resolve(new Response("ok", { status: 200 })),
    },
    ctx,
  );
  await Promise.allSettled(tarefasBg);
  assertEquals(cronsFake.checkIns.map((c) => c.status), ["in_progress", "ok"]);
});
