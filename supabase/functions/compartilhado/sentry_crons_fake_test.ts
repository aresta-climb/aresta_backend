// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals } from "@std/assert";
import { RelatorSentryCronsFake } from "./sentry_crons_fake.ts";

Deno.test("sentry_crons_fake: registra check-ins in_progress, ok e error com contrato determinístico", async () => {
  const fake = new RelatorSentryCronsFake();
  const dsn = "https://pub@o1.ingest.sentry.io/42";

  const semDsn = await fake.enviarCheckIn({
    dsn: "",
    monitorSlug: "atualizar-dados-dinamicos",
    checkInId: "abc123",
    status: "in_progress",
  });
  assertEquals(semDsn, false);
  const dsnIndefinido = await fake.enviarCheckIn({
    monitorSlug: "atualizar-dados-dinamicos",
    checkInId: "abc123",
    status: "in_progress",
  });
  assertEquals(dsnIndefinido, false);
  const dsnMalformado = await fake.enviarCheckIn({
    dsn: "https://o1.ingest.sentry.io/42",
    monitorSlug: "atualizar-dados-dinamicos",
    checkInId: "abc123",
    status: "in_progress",
  });
  assertEquals(dsnMalformado, false);
  assertEquals(fake.checkIns.length, 0);

  const okInicio = await fake.enviarCheckIn({
    dsn,
    monitorSlug: "atualizar-dados-dinamicos",
    checkInId: "abc123",
    status: "in_progress",
    ambiente: "producao",
    expressaoCron: "3-59/10 * * * *",
  });
  assertEquals(okInicio, true);

  const okFim = await fake.enviarCheckIn({
    dsn,
    monitorSlug: "atualizar-dados-dinamicos",
    checkInId: "abc123",
    status: "ok",
    duracaoSegundos: 1.42,
  });
  assertEquals(okFim, true);
  assertEquals(fake.checkIns.length, 2);
  assertEquals(fake.checkIns[0].status, "in_progress");
  assertEquals(fake.checkIns[0].ambiente, "producao");
  assertEquals(fake.checkIns[0].expressaoCron, "3-59/10 * * * *");
  assertEquals(fake.checkIns[1].status, "ok");
  assertEquals(fake.checkIns[1].duracaoSegundos, 1.42);

  fake.simularFalhaRede = true;
  const falhou = await fake.enviarCheckIn({
    dsn,
    monitorSlug: "atualizar-dados-dinamicos",
    checkInId: "abc123",
    status: "error",
  });
  assertEquals(falhou, false);
  assertEquals(fake.checkIns.length, 2);

  fake.limpar();
  assertEquals(fake.checkIns.length, 0);
  assertEquals(fake.simularFalhaRede, false);
});
