// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { PurgadorCacheFake } from "./purgador_cache_fake.ts";

Deno.test("PurgadorCacheFake registra lotes de tags purgadas em ordem", async () => {
  const purgador = new PurgadorCacheFake();
  await purgador.purge({ tags: ["vitrine-indice", "croqui-br_mg_cipo"] });
  assertEquals(purgador.chamadasPurga, [["vitrine-indice", "croqui-br_mg_cipo"]]);
});

Deno.test("PurgadorCacheFake propaga erro determinístico quando configurado", async () => {
  const purgador = new PurgadorCacheFake();
  purgador.configurarFalha("Timeout no Workers Cache");
  await assertRejects(
    () => purgador.purge({ tags: ["vitrine-indice"] }),
    Error,
    "Timeout no Workers Cache"
  );
  purgador.configurarFalha(null);
  await purgador.purge({ tags: ["vitrine-indice"] });
  assertEquals(purgador.chamadasPurga.length, 2);
});
