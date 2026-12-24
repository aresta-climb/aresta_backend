// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  assertEquals,
  assertRejects,
} from "https://deno.land/std@0.192.0/testing/asserts.ts";
import { BucketR2MidiaFake } from "./bucket_r2_midia_fake.ts";

Deno.test("BucketR2MidiaFake: armazena objeto com metadados HTTP e recupera por chave", async () => {
  const bucket = new BucketR2MidiaFake();
  const bytes = new Uint8Array([1, 2, 3, 4]);

  await bucket.put("perfil/hv7YWgTBQGyWOX/a.webp", bytes, {
    httpMetadata: { contentType: "image/webp", cacheControl: "immutable" },
  });

  const registro = bucket.obterRegistro("perfil/hv7YWgTBQGyWOX/a.webp");
  assertEquals(registro?.bytes.byteLength, 4);
  assertEquals(registro?.httpMetadata?.contentType, "image/webp");
});

Deno.test("BucketR2MidiaFake: lista por prefixo em ordem lexicográfica independente da ordem de inserção", async () => {
  const bucket = new BucketR2MidiaFake();
  const bytes = new Uint8Array([1]);

  await bucket.put("perfil/hv7YWgTBQGyWOX/c.webp", bytes);
  await bucket.put("perfil/hv7YWgTBQGyWOX/a.webp", bytes);
  await bucket.put("perfil/hv7YWgTBQGyWOX/b.webp", bytes);
  await bucket.put("perfil/OUTRO123456789/avatar.webp", bytes);

  const listagem = await bucket.list({ prefix: "perfil/hv7YWgTBQGyWOX/" });
  assertEquals(listagem.objects.map((o) => o.key), [
    "perfil/hv7YWgTBQGyWOX/a.webp",
    "perfil/hv7YWgTBQGyWOX/b.webp",
    "perfil/hv7YWgTBQGyWOX/c.webp",
  ]);
  assertEquals(listagem.truncated, false);
  assertEquals(listagem.cursor, undefined);
});

Deno.test("BucketR2MidiaFake: pagina listagem com truncated e cursor lexicográfico", async () => {
  const bucket = new BucketR2MidiaFake();
  bucket.tamanhoPaginaListagem = 2;
  const bytes = new Uint8Array([1]);

  await bucket.put("perfil/hv7YWgTBQGyWOX/a.webp", bytes);
  await bucket.put("perfil/hv7YWgTBQGyWOX/b.webp", bytes);
  await bucket.put("perfil/hv7YWgTBQGyWOX/c.webp", bytes);

  const pagina1 = await bucket.list({ prefix: "perfil/hv7YWgTBQGyWOX/" });
  assertEquals(pagina1.objects.map((o) => o.key), [
    "perfil/hv7YWgTBQGyWOX/a.webp",
    "perfil/hv7YWgTBQGyWOX/b.webp",
  ]);
  assertEquals(pagina1.truncated, true);
  assertEquals(pagina1.cursor, "perfil/hv7YWgTBQGyWOX/b.webp");

  const pagina2 = await bucket.list({
    prefix: "perfil/hv7YWgTBQGyWOX/",
    cursor: pagina1.cursor,
  });
  assertEquals(pagina2.objects.map((o) => o.key), [
    "perfil/hv7YWgTBQGyWOX/c.webp",
  ]);
  assertEquals(pagina2.truncated, false);
  assertEquals(pagina2.cursor, undefined);
});

Deno.test("BucketR2MidiaFake: exclui chave única ou lote de chaves", async () => {
  const bucket = new BucketR2MidiaFake();
  const bytes = new Uint8Array([1]);
  await bucket.put("perfil/A/1.webp", bytes);
  await bucket.put("perfil/A/2.webp", bytes);
  await bucket.put("perfil/B/1.webp", bytes);

  await bucket.delete(["perfil/A/1.webp", "perfil/A/2.webp"]);
  assertEquals((await bucket.list({ prefix: "perfil/A/" })).objects.length, 0);

  await bucket.delete("perfil/B/1.webp");
  assertEquals((await bucket.list({ prefix: "perfil/" })).objects.length, 0);
});

Deno.test("BucketR2MidiaFake: propaga erroSimulado em put, list e delete", async () => {
  const bucket = new BucketR2MidiaFake();
  bucket.erroSimulado = new Error("R2 indisponivel");
  const bytes = new Uint8Array([1]);

  await assertRejects(() => bucket.put("a", bytes), Error, "R2 indisponivel");
  await assertRejects(() => bucket.list({ prefix: "" }), Error, "R2 indisponivel");
  await assertRejects(() => bucket.delete("a"), Error, "R2 indisponivel");
});
