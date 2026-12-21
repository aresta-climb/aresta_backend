// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertMatch } from "@std/assert";
import {
  ClienteSentryVmHttp,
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

Deno.test("cliente_sentry_vm: envia envelopes HTTP de evento e check-in e trata falhas de rede/HTTP", async () => {
  const cliente = new ClienteSentryVmHttp();
  const chamadas: Array<{ url: string; corpo: string }> = [];
  const fetchFake: typeof fetch = (url, init) => {
    chamadas.push({ url: String(url), corpo: String(init?.body ?? "") });
    return Promise.resolve(new Response("{}", { status: 200 }));
  };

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

  // DSN inválido, HTTP 500 e erro de rede retornam false sem lançar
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
    }),
    false,
  );
  const fetchExcecao: typeof fetch = () => Promise.reject(new Error("sem rede"));
  assertEquals(
    await cliente.enviarEvento(new Error("x"), {
      dsn,
      servico: "gcp-vm-servicos-monitor",
      fetchFn: fetchExcecao,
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
    }),
    false,
  );
});
