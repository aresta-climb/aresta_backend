// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals } from "@std/assert";
import http from "node:http";
import {
  ATRASO_BASE_RETRY_SENTRY_CRONS_MS,
  deveRetentarStatusHttpSentryCrons,
  enviarCheckInSentryCrons,
  gerarIdCheckInSentry,
  RelatorSentryCrons,
} from "./sentry_crons.ts";
import { RelatorSentryCronsFake } from "./sentry_crons_fake.ts";

Deno.test("sentry_crons: envia envelope HTTP type=check_in com monitor_config e duração para servidor Sentry local", async () => {
  const envelopesRecebidos: Array<{
    caminho: string;
    contentType: string;
    corpo: string;
  }> = [];
  let statusResposta = 200;

  const servidor = http.createServer(async (req, res) => {
    const pedacos: Uint8Array[] = [];
    for await (const c of req) pedacos.push(c as Uint8Array);
    envelopesRecebidos.push({
      caminho: req.url ?? "",
      contentType: String(req.headers["content-type"] ?? ""),
      corpo: Buffer.concat(pedacos).toString("utf-8"),
    });
    res.writeHead(statusResposta).end();
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const porta = (servidor.address() as { port: number }).port;
  const dsnLocal = `http://chavepub@127.0.0.1:${porta}/99`;

  try {
    const relator = new RelatorSentryCrons();
    const id = gerarIdCheckInSentry();
    assertEquals(id.length, 32);

    const semDsn = await relator.enviarCheckIn({
      dsn: "invalido",
      monitorSlug: "atualizar-dados-dinamicos",
      checkInId: id,
      status: "in_progress",
    });
    assertEquals(semDsn, false);

    const enviadoInicio = await relator.enviarCheckIn({
      dsn: dsnLocal,
      monitorSlug: "atualizar-dados-dinamicos",
      checkInId: id,
      status: "in_progress",
      ambiente: "producao",
      expressaoCron: "3-59/10 * * * *",
    });
    assertEquals(enviadoInicio, true);

    const enviadoFim = await relator.enviarCheckIn({
      dsn: dsnLocal,
      monitorSlug: "atualizar-dados-dinamicos",
      checkInId: id,
      status: "ok",
      duracaoSegundos: 2.35,
    });
    assertEquals(enviadoFim, true);

    assertEquals(envelopesRecebidos.length, 2);
    assertEquals(envelopesRecebidos[0].caminho, "/api/99/envelope/");
    assertEquals(
      envelopesRecebidos[0].contentType,
      "application/x-sentry-envelope",
    );

    const linhas0 = envelopesRecebidos[0].corpo.trim().split("\n");
    assertEquals(linhas0.length, 3);
    assertEquals(JSON.parse(linhas0[1]).type, "check_in");
    const payload0 = JSON.parse(linhas0[2]);
    assertEquals(payload0.check_in_id, id);
    assertEquals(payload0.monitor_slug, "atualizar-dados-dinamicos");
    assertEquals(payload0.status, "in_progress");
    assertEquals(payload0.environment, "producao");
    assertEquals(payload0.monitor_config.schedule.type, "crontab");
    assertEquals(payload0.monitor_config.schedule.value, "3-59/10 * * * *");

    const payload1 = JSON.parse(envelopesRecebidos[1].corpo.trim().split("\n")[2]);
    assertEquals(payload1.status, "ok");
    assertEquals(payload1.duration, 2.35);

    statusResposta = 500;
    const erroHttp = await relator.enviarCheckIn({
      dsn: dsnLocal,
      monitorSlug: "atualizar-dados-dinamicos",
      checkInId: id,
      status: "error",
      maxTentativas: 1,
      registrarDiagnostico: () => {},
    });
    assertEquals(erroHttp, false);

    let sinalRecebido: AbortSignal | null | undefined;
    const erroRede = await relator.enviarCheckIn({
      dsn: dsnLocal,
      monitorSlug: "atualizar-dados-dinamicos",
      checkInId: id,
      status: "error",
      maxTentativas: 1,
      registrarDiagnostico: () => {},
      fetchFn: (_input, init) => {
        sinalRecebido = init?.signal;
        return Promise.reject(new Error("sem rede"));
      },
    });
    assertEquals(erroRede, false);
    assert(sinalRecebido instanceof AbortSignal);

    const fake = new RelatorSentryCronsFake();
    const viaHelper = await enviarCheckInSentryCrons(
      {
        dsn: dsnLocal,
        monitorSlug: "atualizar-dados-dinamicos",
        checkInId: id,
        status: "ok",
      },
      fake,
    );
    assert(viaHelper);
    assertEquals(fake.checkIns.length, 1);
  } finally {
    servidor.close();
  }
});

Deno.test("sentry_crons: deveRetentarStatusHttpSentryCrons identifica apenas 429 e 5xx como transitórios", () => {
  assertEquals(deveRetentarStatusHttpSentryCrons(400), false);
  assertEquals(deveRetentarStatusHttpSentryCrons(401), false);
  assertEquals(deveRetentarStatusHttpSentryCrons(403), false);
  assertEquals(deveRetentarStatusHttpSentryCrons(404), false);
  assertEquals(deveRetentarStatusHttpSentryCrons(429), true);
  assertEquals(deveRetentarStatusHttpSentryCrons(500), true);
  assertEquals(deveRetentarStatusHttpSentryCrons(503), true);
});

Deno.test("sentry_crons: retenta falhas HTTP transitórias (429 e 5xx) com backoff exponencial até obter sucesso", async () => {
  const relator = new RelatorSentryCrons();
  const esperas: number[] = [];
  const logs: string[] = [];
  const statusSeq = [429, 503, 200];
  let chamadas = 0;

  const enviado = await relator.enviarCheckIn({
    dsn: "https://chavepub@o123.ingest.sentry.io/99",
    monitorSlug: "aresta-alertas-worker",
    checkInId: "a".repeat(32),
    status: "ok",
    esperarMs: (ms) => {
      esperas.push(ms);
      return Promise.resolve();
    },
    registrarDiagnostico: (m) => logs.push(m),
    fetchFn: () => {
      const status = statusSeq[chamadas++];
      return Promise.resolve(new Response(null, { status }));
    },
  });

  assertEquals(enviado, true);
  assertEquals(chamadas, 3);
  assertEquals(esperas, [
    ATRASO_BASE_RETRY_SENTRY_CRONS_MS,
    ATRASO_BASE_RETRY_SENTRY_CRONS_MS * 2,
  ]);
  assertEquals(logs.length, 2);
  assert(logs[0].includes("429"));
  assert(logs[1].includes("503"));
});

Deno.test("sentry_crons: falha rápido sem retentar em HTTP 4xx definitivo e registra diagnóstico sem vazar DSN", async () => {
  const relator = new RelatorSentryCrons();
  const esperas: number[] = [];
  const logs: string[] = [];
  let chamadas = 0;

  const enviado = await relator.enviarCheckIn({
    dsn: "https://segredochave@o123.ingest.sentry.io/99",
    monitorSlug: "aresta-alertas-worker",
    checkInId: "b".repeat(32),
    status: "in_progress",
    esperarMs: (ms) => {
      esperas.push(ms);
      return Promise.resolve();
    },
    registrarDiagnostico: (m) => logs.push(m),
    fetchFn: () => {
      chamadas++;
      return Promise.resolve(new Response(null, { status: 400 }));
    },
  });

  assertEquals(enviado, false);
  assertEquals(chamadas, 1);
  assertEquals(esperas, []);
  assertEquals(logs.length, 1);
  assert(logs[0].includes("400"));
  assert(!logs[0].includes("segredochave"));
});

Deno.test("sentry_crons: retenta erros de rede com backoff e retorna false após esgotar tentativas", async () => {
  const relator = new RelatorSentryCrons();
  const esperas: number[] = [];
  const logs: string[] = [];
  let chamadas = 0;

  const enviado = await relator.enviarCheckIn({
    dsn: "https://chavepub@o123.ingest.sentry.io/99",
    monitorSlug: "aresta-alertas-worker",
    checkInId: "c".repeat(32),
    status: "error",
    esperarMs: (ms) => {
      esperas.push(ms);
      return Promise.resolve();
    },
    registrarDiagnostico: (m) => logs.push(m),
    fetchFn: () => {
      chamadas++;
      return Promise.reject(
        chamadas === 1 ? new Error("timeout de rede") : "falha bruta",
      );
    },
  });

  assertEquals(enviado, false);
  assertEquals(chamadas, 3);
  assertEquals(esperas, [
    ATRASO_BASE_RETRY_SENTRY_CRONS_MS,
    ATRASO_BASE_RETRY_SENTRY_CRONS_MS * 2,
  ]);
  assertEquals(logs.length, 3);
  assert(logs[0].includes("tentativa 1/3"));
  assert(logs[0].includes("timeout de rede"));
  assert(logs[2].includes("falha bruta"));
});

Deno.test("sentry_crons: aguarda backoff real quando esperarMs não é informado em falha transitória", async () => {
  const relator = new RelatorSentryCrons();
  let chamadas = 0;

  const enviado = await relator.enviarCheckIn({
    dsn: "https://chavepub@o123.ingest.sentry.io/99",
    monitorSlug: "aresta-alertas-worker",
    checkInId: "d".repeat(32),
    status: "ok",
    maxTentativas: 2,
    registrarDiagnostico: () => {},
    fetchFn: () => {
      chamadas++;
      return Promise.resolve(
        new Response(null, { status: chamadas === 1 ? 500 : 200 }),
      );
    },
  });

  assertEquals(enviado, true);
  assertEquals(chamadas, 2);
});
