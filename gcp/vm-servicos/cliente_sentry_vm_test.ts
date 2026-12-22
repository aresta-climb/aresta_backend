// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertMatch } from "@std/assert";
import {
  ClienteSentryVmHttp,
  deveRetentarStatusHttpSentry,
  extrairConfiguracaoDsnVm,
  gerarIdCheckInSentryVm,
} from "./cliente_sentry_vm.ts";

Deno.test("cliente_sentry_vm: extrairConfiguracaoDsnVm valida DSN com e sem prefixo e rejeita invalidos", () => {
  const simples = extrairConfiguracaoDsnVm(
    "https://pub123@o456.ingest.sentry.io/789",
  );
  assertEquals(simples, {
    dsn: "https://pub123@o456.ingest.sentry.io/789",
    chavePublica: "pub123",
    idProjeto: "789",
    urlEnvelope: "https://o456.ingest.sentry.io/api/789/envelope/",
  });

  const comPrefixo = extrairConfiguracaoDsnVm(
    "https://pub123@sentry.exemplo.com/sub/999",
  );
  assertEquals(
    comPrefixo?.urlEnvelope,
    "https://sentry.exemplo.com/sub/api/999/envelope/",
  );

  assertEquals(extrairConfiguracaoDsnVm(""), null);
  assertEquals(extrairConfiguracaoDsnVm("nao-e-url"), null);
  assertEquals(extrairConfiguracaoDsnVm("https://o456.ingest.sentry.io/789"), null);
  assertEquals(extrairConfiguracaoDsnVm("https://pub123@o456.ingest.sentry.io/"), null);
});

Deno.test("cliente_sentry_vm: gerarIdCheckInSentryVm retorna 32 caracteres hexadecimais", () => {
  const id = gerarIdCheckInSentryVm();
  assertMatch(id, /^[0-9a-f]{32}$/);
});

Deno.test("cliente_sentry_vm: deveRetentarStatusHttpSentry retenta apenas 429 e 5xx", () => {
  assertEquals(deveRetentarStatusHttpSentry(429), true);
  assertEquals(deveRetentarStatusHttpSentry(500), true);
  assertEquals(deveRetentarStatusHttpSentry(502), true);
  assertEquals(deveRetentarStatusHttpSentry(503), true);
  assertEquals(deveRetentarStatusHttpSentry(400), false);
  assertEquals(deveRetentarStatusHttpSentry(401), false);
  assertEquals(deveRetentarStatusHttpSentry(403), false);
  assertEquals(deveRetentarStatusHttpSentry(404), false);
});

Deno.test("cliente_sentry_vm: envia envelopes HTTP de evento e check-in e trata falhas de rede/HTTP", async () => {
  const cliente = new ClienteSentryVmHttp();
  const chamadas: Array<{ url: string; corpo: string }> = [];
  const fetchFake: typeof fetch = (url, init) => {
    chamadas.push({ url: String(url), corpo: String(init?.body ?? "") });
    return Promise.resolve(new Response("{}", { status: 200 }));
  };
  const esperarSemAtraso = () => Promise.resolve();
  const diagnosticos: string[] = [];

  const dsn = "https://pub123@o456.ingest.sentry.io/789";

  // Evento com Error e fingerprint
  const okEvento = await cliente.enviarEvento(new Error("Disco em 91%"), {
    dsn,
    servico: "gcp-vm-servicos-monitor",
    ambiente: "producao",
    nivel: "warning",
    fingerprint: ["vm-servicos-saude", "disco_cheio"],
    tags: { recurso: "disco" },
    extras: { percentual_uso: 91 },
    fetchFn: fetchFake,
  });
  assertEquals(okEvento, true);

  // Evento com erro não-Error e defaults
  const okEventoStr = await cliente.enviarEvento("erro simples", {
    dsn,
    servico: "gcp-vm-servicos-monitor",
    fetchFn: fetchFake,
  });
  assertEquals(okEventoStr, true);

  // Check-in com expressaoCron e duracaoSegundos
  const okCheckIn = await cliente.enviarCheckIn({
    dsn,
    monitorSlug: "vm-servicos-saude",
    checkInId: "a".repeat(32),
    status: "ok",
    duracaoSegundos: 0.25,
    expressaoCron: "*/5 * * * *",
    fetchFn: fetchFake,
  });
  assertEquals(okCheckIn, true);

  assertEquals(chamadas.length, 3);
  assertEquals(chamadas[0].url, "https://o456.ingest.sentry.io/api/789/envelope/");
  const linhasEvento = chamadas[0].corpo.trim().split("\n");
  assertEquals(JSON.parse(linhasEvento[1]).type, "event");
  const payloadEvento = JSON.parse(linhasEvento[2]);
  assertEquals(payloadEvento.level, "warning");
  assertEquals(payloadEvento.fingerprint, ["vm-servicos-saude", "disco_cheio"]);
  assertEquals(payloadEvento.exception.values[0].value, "Disco em 91%");

  const linhasCheckIn = chamadas[2].corpo.trim().split("\n");
  assertEquals(JSON.parse(linhasCheckIn[1]).type, "check_in");
  const payloadCheckIn = JSON.parse(linhasCheckIn[2]);
  assertEquals(payloadCheckIn.monitor_slug, "vm-servicos-saude");
  assertEquals(payloadCheckIn.status, "ok");
  assertEquals(payloadCheckIn.duration, 0.25);
  assertEquals(payloadCheckIn.monitor_config.schedule.value, "*/5 * * * *");

  // DSN inválido, HTTP 503 e erro de rede retornam false sem lançar
  assertEquals(
    await cliente.enviarEvento(new Error("x"), {
      dsn: "invalido",
      servico: "gcp-vm-servicos-monitor",
      fetchFn: fetchFake,
    }),
    false,
  );
  assertEquals(
    await cliente.enviarCheckIn({
      dsn: "",
      monitorSlug: "vm-servicos-saude",
      checkInId: "a".repeat(32),
      status: "ok",
      fetchFn: fetchFake,
    }),
    false,
  );
  const fetchErroHttp: typeof fetch = () =>
    Promise.resolve(new Response("erro", { status: 503 }));
  assertEquals(
    await cliente.enviarEvento(new Error("x"), {
      dsn,
      servico: "gcp-vm-servicos-monitor",
      fetchFn: fetchErroHttp,
      esperarMs: esperarSemAtraso,
      registrarDiagnostico: (m) => diagnosticos.push(m),
    }),
    false,
  );
  const fetchExcecao: typeof fetch = () => Promise.reject(new Error("sem rede"));
  assertEquals(
    await cliente.enviarEvento(new Error("x"), {
      dsn,
      servico: "gcp-vm-servicos-monitor",
      fetchFn: fetchExcecao,
      esperarMs: esperarSemAtraso,
      registrarDiagnostico: (m) => diagnosticos.push(m),
    }),
    false,
  );
  assertEquals(
    await cliente.enviarCheckIn({
      dsn,
      monitorSlug: "vm-servicos-saude",
      checkInId: "a".repeat(32),
      status: "error",
      fetchFn: fetchExcecao,
      esperarMs: esperarSemAtraso,
      registrarDiagnostico: (m) => diagnosticos.push(m),
    }),
    false,
  );
  assertEquals(diagnosticos.length, 9);
});

Deno.test("cliente_sentry_vm: retenta falhas transitorias com backoff exponencial e recupera check-in", async () => {
  const cliente = new ClienteSentryVmHttp();
  const dsn = "https://pub123@o456.ingest.sentry.io/789";
  let tentativas = 0;
  const atrasosMs: number[] = [];
  const diagnosticos: string[] = [];

  const fetchFlaky: typeof fetch = () => {
    tentativas++;
    if (tentativas === 1) {
      return Promise.resolve(new Response("indisponivel", { status: 503 }));
    }
    if (tentativas === 2) {
      return Promise.reject(new Error("timeout transitorio"));
    }
    return Promise.resolve(new Response("{}", { status: 200 }));
  };

  const ok = await cliente.enviarCheckIn({
    dsn,
    monitorSlug: "vm-servicos-saude",
    checkInId: "b".repeat(32),
    status: "ok",
    fetchFn: fetchFlaky,
    esperarMs: (ms) => {
      atrasosMs.push(ms);
      return Promise.resolve();
    },
    registrarDiagnostico: (m) => diagnosticos.push(m),
  });

  assertEquals(ok, true);
  assertEquals(tentativas, 3);
  assertEquals(atrasosMs, [1000, 2000]);
  assertEquals(diagnosticos.length, 2);
});

Deno.test("cliente_sentry_vm: falha rapido sem retry em erro HTTP definitivo 400 e esgota retries em 429", async () => {
  const cliente = new ClienteSentryVmHttp();
  const dsn = "https://pub123@o456.ingest.sentry.io/789";

  let tentativas400 = 0;
  const atrasos400: number[] = [];
  const diag400: string[] = [];
  const ok400 = await cliente.enviarCheckIn({
    dsn,
    monitorSlug: "vm-servicos-saude",
    checkInId: "c".repeat(32),
    status: "ok",
    fetchFn: () => {
      tentativas400++;
      return Promise.resolve(new Response("bad request", { status: 400 }));
    },
    esperarMs: (ms) => {
      atrasos400.push(ms);
      return Promise.resolve();
    },
    registrarDiagnostico: (m) => diag400.push(m),
  });
  assertEquals(ok400, false);
  assertEquals(tentativas400, 1);
  assertEquals(atrasos400, []);
  assertEquals(diag400.length, 1);

  let tentativas429 = 0;
  const atrasos429: number[] = [];
  const diag429: string[] = [];
  const ok429 = await cliente.enviarCheckIn({
    dsn,
    monitorSlug: "vm-servicos-saude",
    checkInId: "d".repeat(32),
    status: "ok",
    maxTentativas: 3,
    fetchFn: () => {
      tentativas429++;
      return Promise.resolve(new Response("rate limit", { status: 429 }));
    },
    esperarMs: (ms) => {
      atrasos429.push(ms);
      return Promise.resolve();
    },
    registrarDiagnostico: (m) => diag429.push(m),
  });
  assertEquals(ok429, false);
  assertEquals(tentativas429, 3);
  assertEquals(atrasos429, [1000, 2000]);
  assertEquals(diag429.length, 3);
});

Deno.test("cliente_sentry_vm: trata excecao nao-Error na tentativa de rede e usa timer padrao quando configurado", async () => {
  const cliente = new ClienteSentryVmHttp();
  const dsn = "https://pub123@o456.ingest.sentry.io/789";
  const diagnosticos: string[] = [];
  let chamadas = 0;

  const ok = await cliente.enviarCheckIn({
    dsn,
    monitorSlug: "vm-servicos-saude",
    checkInId: "e".repeat(32),
    status: "ok",
    maxTentativas: 1,
    fetchFn: () => {
      chamadas++;
      return Promise.reject("queda abrupta");
    },
    registrarDiagnostico: (m) => diagnosticos.push(m),
  });
  assertEquals(ok, false);
  assertEquals(chamadas, 1);
  assertEquals(diagnosticos.length, 1);
  assertEquals(diagnosticos[0].includes("queda abrupta"), true);
});
