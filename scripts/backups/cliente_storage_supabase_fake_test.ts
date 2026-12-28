// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertNotEquals, assertRejects } from "@std/assert";
import { ClienteStorageSupabaseFake } from "./cliente_storage_supabase_fake.ts";

Deno.test("cliente_storage_supabase_fake: envia validando MIME, lista ordenado com etag determinístico, baixa (404->null), remove e injeta falhas", async () => {
  const fake = new ClienteStorageSupabaseFake();
  await fake.enviarObjeto(
    "feedback_anexos",
    "2026/b.png",
    new Uint8Array([1, 2]),
    "image/png",
  );
  await fake.enviarObjeto(
    "feedback_anexos",
    "2026/a.webp",
    new Uint8Array([3]),
    "image/webp",
  );
  assertEquals(fake.chavesEnviadas, ["2026/b.png", "2026/a.webp"]);

  // Rejeita MIME fora da lista permitida de feedback_anexos
  await assertRejects(
    () =>
      fake.enviarObjeto(
        "feedback_anexos",
        "2026/script.html",
        new Uint8Array([1]),
        "text/html",
      ),
    Error,
    "MIME",
  );

  const listados = await fake.listarObjetos("feedback_anexos", "2026/");
  assertEquals(listados.map((o) => o.chave), ["2026/a.webp", "2026/b.png"]);
  assertEquals(listados[0].tamanhoBytes, 1);

  const etagAntes = listados[0].etag;
  await fake.enviarObjeto(
    "feedback_anexos",
    "2026/a.webp",
    new Uint8Array([3, 4]),
    "image/webp",
  );
  const etagDepois = (await fake.listarObjetos("feedback_anexos", "2026/"))[0].etag;
  assertNotEquals(etagAntes, etagDepois);

  assertEquals(
    await fake.baixarObjeto("feedback_anexos", "2026/b.png"),
    new Uint8Array([1, 2]),
  );
  assertEquals(await fake.baixarObjeto("feedback_anexos", "ausente.png"), null);

  fake.removerObjeto("feedback_anexos", "2026/b.png");
  assertEquals(await fake.baixarObjeto("feedback_anexos", "2026/b.png"), null);

  // Injeção de falhas determinísticas
  fake.falharAoListar("feedback_anexos", "storage list 503");
  await assertRejects(
    () => fake.listarObjetos("feedback_anexos"),
    Error,
    "storage list 503",
  );

  fake.falharAoBaixar("2026/a.webp", "storage get 503");
  await assertRejects(
    () => fake.baixarObjeto("feedback_anexos", "2026/a.webp"),
    Error,
    "storage get 503",
  );

  fake.falharAoEnviar("2026/erro.png", "storage put 503");
  await assertRejects(
    () =>
      fake.enviarObjeto(
        "feedback_anexos",
        "2026/erro.png",
        new Uint8Array([1]),
        "image/png",
      ),
    Error,
    "storage put 503",
  );
});
