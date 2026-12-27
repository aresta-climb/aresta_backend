// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals } from "@std/assert";
import { ClienteSentryVmFake } from "./cliente_sentry_vm_fake.ts";

Deno.test("cliente_sentry_vm_fake: registra eventos e check-ins deterministicamente e suporta simulacao de falha e limpeza", async () => {
  const fake = new ClienteSentryVmFake();

  // Sem DSN não registra nem envia
  assertEquals(
    await fake.enviarEvento(new Error("sem dsn"), {
      dsn: "",
      servico: "gcp-vm-servicos-monitor",
    }),
    false,
  );
  assertEquals(
    await fake.enviarCheckIn({
      dsn: "   ",
      monitorSlug: "vm-servicos-saude",
      checkInId: "a".repeat(32),
      status: "in_progress",
    }),
    false,
  );
  assertEquals(
    await fake.enviarEvento(new Error("dsn malformado"), {
      dsn: "https://o123.ingest.sentry.io/456",
      servico: "gcp-vm-servicos-monitor",
    }),
    false,
  );
  assertEquals(
    await fake.enviarCheckIn({
      dsn: "nao-e-url",
      monitorSlug: "vm-servicos-saude",
      checkInId: "a".repeat(32),
      status: "in_progress",
    }),
    false,
  );
  assertEquals(fake.eventos.length, 0);
  assertEquals(fake.checkIns.length, 0);

  // Com DSN registra evento e check-in completos
  assertEquals(
    await fake.enviarEvento(new Error("RAM em 92%"), {
      dsn: "https://chave@o123.ingest.sentry.io/456",
      servico: "gcp-vm-servicos-monitor",
      ambiente: "producao",
      nivel: "warning",
      fingerprint: ["vm-servicos-saude", "ram_alta"],
      tags: { recurso: "ram" },
      extras: { percentual_uso: 92 },
    }),
    true,
  );
  assertEquals(
    await fake.enviarEvento("falha textual", {
      dsn: "https://chave@o123.ingest.sentry.io/456",
      servico: "gcp-vm-servicos-monitor",
    }),
    true,
  );
  assertEquals(
    await fake.enviarCheckIn({
      dsn: "https://chave@o123.ingest.sentry.io/456",
      monitorSlug: "vm-servicos-saude",
      checkInId: "b".repeat(32),
      status: "ok",
      duracaoSegundos: 0.42,
      expressaoCron: "*/5 * * * *",
    }),
    true,
  );

  assertEquals(fake.eventos.length, 2);
  assertEquals(fake.eventos[0].mensagem, "RAM em 92%");
  assertEquals(fake.eventos[0].nivel, "warning");
  assertEquals(fake.eventos[0].fingerprint, ["vm-servicos-saude", "ram_alta"]);
  assertEquals(fake.eventos[0].tags, {
    servico: "gcp-vm-servicos-monitor",
    recurso: "ram",
  });
  assertEquals(fake.eventos[1].mensagem, "falha textual");
  assertEquals(fake.eventos[1].tags, { servico: "gcp-vm-servicos-monitor" });
  assertEquals(fake.eventos[1].nivel, "error");
  assertEquals(fake.eventos[1].ambiente, "producao");

  assertEquals(fake.checkIns.length, 1);
  assertEquals(fake.checkIns[0].monitorSlug, "vm-servicos-saude");
  assertEquals(fake.checkIns[0].status, "ok");
  assertEquals(fake.checkIns[0].duracaoSegundos, 0.42);
  assertEquals(fake.checkIns[0].expressaoCron, "*/5 * * * *");

  // Simulação de falha de rede
  fake.simularFalhaRede = true;
  assertEquals(
    await fake.enviarEvento(new Error("falha"), {
      dsn: "https://chave@o123.ingest.sentry.io/456",
      servico: "gcp-vm-servicos-monitor",
    }),
    false,
  );
  assertEquals(
    await fake.enviarCheckIn({
      dsn: "https://chave@o123.ingest.sentry.io/456",
      monitorSlug: "vm-servicos-saude",
      checkInId: "c".repeat(32),
      status: "error",
    }),
    false,
  );

  // Simulação de falha seletiva de check-in por status (sem afetar eventos nem outros status)
  fake.limpar();
  fake.statusCheckInComFalha.add("in_progress");
  assertEquals(
    await fake.enviarCheckIn({
      dsn: "https://chave@o123.ingest.sentry.io/456",
      monitorSlug: "vm-servicos-saude",
      checkInId: "d".repeat(32),
      status: "in_progress",
    }),
    false,
  );
  assertEquals(
    await fake.enviarCheckIn({
      dsn: "https://chave@o123.ingest.sentry.io/456",
      monitorSlug: "vm-servicos-saude",
      checkInId: "d".repeat(32),
      status: "ok",
    }),
    true,
  );
  assertEquals(
    await fake.enviarEvento(new Error("alerta ativo"), {
      dsn: "https://chave@o123.ingest.sentry.io/456",
      servico: "gcp-vm-servicos-monitor",
    }),
    true,
  );
  assertEquals(fake.checkIns.length, 1);
  assertEquals(fake.checkIns[0].status, "ok");
  assertEquals(fake.eventos.length, 1);

  // Limpeza reinicia todo o estado
  fake.limpar();
  assertEquals(
    await fake.enviarEvento(new Error("dsn malformado"), {
      dsn: "https://o123.ingest.sentry.io/456",
      servico: "gcp-vm-servicos-monitor",
    }),
    false,
  );
  assertEquals(
    await fake.enviarCheckIn({
      dsn: "nao-e-url",
      monitorSlug: "vm-servicos-saude",
      checkInId: "a".repeat(32),
      status: "in_progress",
    }),
    false,
  );
  assertEquals(fake.eventos.length, 0);
  assertEquals(fake.checkIns.length, 0);
  assertEquals(fake.simularFalhaRede, false);
  assertEquals(fake.statusCheckInComFalha.size, 0);
});
