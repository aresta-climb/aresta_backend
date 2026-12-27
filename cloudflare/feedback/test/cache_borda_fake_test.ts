// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import { CacheBordaFeedbackFake } from "./cache_borda_fake.ts";

Deno.test("CacheBordaFeedbackFake: armazena, retorna cópias independentes (HIT/MISS), simula erro de leitura e limpa estado", async () => {
  const cache = new CacheBordaFeedbackFake();
  const req = new Request(
    "https://feedback.arestaclimb.com/anexos/e70d7e05-c998-4100-9091-cb5275a34833/screenshot.png",
  );

  assertEquals(await cache.match(req), undefined);
  assertEquals(cache.leiturasMiss, 1);

  await cache.put(
    req,
    new Response("dados-png", {
      status: 200,
      headers: { "Content-Type": "image/png", "CF-Cache-Status": "HIT" },
    }),
  );
  assertEquals(cache.gravacoes, 1);

  const hit1 = await cache.match(req);
  const hit2 = await cache.match(req);
  assertEquals(await hit1?.text(), "dados-png");
  assertEquals(await hit2?.text(), "dados-png");
  assertEquals(hit1?.headers.get("CF-Cache-Status"), "HIT");
  assertEquals(cache.leiturasHit, 2);

  cache.erroSimuladoMatch = new Error("Cache indisponível");
  await assertRejects(() => cache.match(req), Error, "Cache indisponível");

  cache.limpar();
  assertEquals(cache.leiturasHit, 0);
  assertEquals(cache.leiturasMiss, 0);
  assertEquals(cache.gravacoes, 0);
  assertEquals(await cache.match(req), undefined);
});
