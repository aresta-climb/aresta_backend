// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  assertEquals,
  assertRejects,
} from "https://deno.land/std@0.192.0/testing/asserts.ts";
import { BucketR2MidiaFake } from "./bucket_r2_midia_fake.ts";

Deno.test("BucketR2MidiaFake: armazena, lista por prefixo, exclui chaves e simula falha determinística", async () => {
  const bucket = new BucketR2MidiaFake();
  const bytes = new Uint8Array([1, 2, 3, 4]);

  await bucket.put("perfil/hv7YWgTBQGyWOX/avatar.webp", bytes, {
    httpMetadata: { contentType: "image/webp", cacheControl: "immutable" },
  });
  await bucket.put("perfil/OUTRO123456789/avatar.webp", bytes);

  const registro = bucket.obterRegistro("perfil/hv7YWgTBQGyWOX/avatar.webp");
  assertEquals(registro?.bytes.byteLength, 4);
  assertEquals(registro?.httpMetadata?.contentType, "image/webp");

  const listagem = await bucket.list({ prefix: "perfil/hv7YWgTBQGyWOX/" });
  assertEquals(listagem.objects.length, 1);
  assertEquals(listagem.objects[0].key, "perfil/hv7YWgTBQGyWOX/avatar.webp");

  await bucket.delete(["perfil/hv7YWgTBQGyWOX/avatar.webp"]);
  assertEquals((await bucket.list({ prefix: "perfil/hv7YWgTBQGyWOX/" })).objects.length, 0);

  await bucket.delete("perfil/OUTRO123456789/avatar.webp");
  assertEquals((await bucket.list({ prefix: "perfil/" })).objects.length, 0);

  bucket.erroSimulado = new Error("R2 indisponivel");
  await assertRejects(() => bucket.put("a", bytes), Error, "R2 indisponivel");
  await assertRejects(() => bucket.list({ prefix: "" }), Error, "R2 indisponivel");
  await assertRejects(() => bucket.delete("a"), Error, "R2 indisponivel");
});
