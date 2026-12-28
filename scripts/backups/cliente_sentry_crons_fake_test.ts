// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals } from "@std/assert";
import { ClienteSentryCronsFake } from "./cliente_sentry_crons_fake.ts";

Deno.test("cliente_sentry_crons_fake: registra check-ins em ordem e simula falha pontual determinística", async () => {
  const fake = new ClienteSentryCronsFake();
  assertEquals(
    await fake.enviarCheckIn({
      monitorSlug: "aresta-backend-backup-diario-drive",
      checkInId: "c1",
      status: "in_progress",
    }),
    true,
  );
  assertEquals(fake.checkIns.length, 1);
  assertEquals(fake.checkIns[0].status, "in_progress");

  fake.falharProximoEnvio = true;
  assertEquals(
    await fake.enviarCheckIn({
      monitorSlug: "aresta-backend-backup-diario-drive",
      checkInId: "c1",
      status: "ok",
    }),
    false,
  );
  assertEquals(fake.checkIns.length, 1);

  assertEquals(
    await fake.enviarCheckIn({
      monitorSlug: "aresta-backend-backup-diario-drive",
      checkInId: "c1",
      status: "error",
    }),
    true,
  );
  assertEquals(fake.checkIns.length, 2);
  assertEquals(fake.checkIns[1].status, "error");
});
