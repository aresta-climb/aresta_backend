// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals } from "@std/assert";
import { ClienteIngestaoPainelFake } from "./cliente_ingestao_painel_fake.ts";

Deno.test("cliente_ingestao_painel_fake: registra snapshots enviados e simula falhas deterministicas", async () => {
  const fake = new ClienteIngestaoPainelFake();
  const resOk = await fake.enviarSnapshot({
    urlDestino: "https://painel.arestaclimb.com/api/v1/painel/ingestao/vm-gcp",
    token: "tok-123",
    snapshot: {
      ts: "2026-12-26T00:10:00Z",
      ram_pct: 45.2,
      disco_pct: 52.0,
      load_1m: 0.2,
      load_5m: 0.25,
      load_15m: 0.2,
      containers_saudaveis: 5,
      containers_degradados: [],
    },
  });
  assertEquals(resOk.enviado, true);
  assertEquals(fake.envios.length, 1);

  fake.falhaForcada = "HTTP 502";
  const resErro = await fake.enviarSnapshot({
    urlDestino: "https://painel.arestaclimb.com/api/v1/painel/ingestao/vm-gcp",
    token: "tok-123",
    snapshot: fake.envios[0].snapshot,
  });
  assertEquals(resErro.enviado, false);
  assertEquals(resErro.erro, "HTTP 502");
});
