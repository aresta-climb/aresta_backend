// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import { ClienteR2MigracaoFake } from "./cliente_r2_migracao_fake.ts";

Deno.test("ClienteR2MigracaoFake: armazena, lista por prefixo ordenado, baixa com metadados e remove objetos", async () => {
  const fake = new ClienteR2MigracaoFake();
  const bytesA = new Uint8Array([1, 2, 3]);
  const bytesB = new Uint8Array([4, 5, 6, 7]);

  await fake.gravarObjeto({
    bucket: "aresta-serving",
    chave: "perfil/AUTOR222222222/avatar.webp",
    corpo: bytesB,
    contentType: "image/webp",
    cacheControl: "public, max-age=31536000, immutable",
  });
  await fake.gravarObjeto({
    bucket: "aresta-serving",
    chave: "perfil/AUTOR111111111/avatar.webp",
    corpo: bytesA,
    contentType: "image/webp",
  });
  await fake.gravarObjeto({
    bucket: "aresta-serving",
    chave: "v4/indice.binarypb",
    corpo: new Uint8Array([9]),
    contentType: "application/octet-stream",
  });
  await fake.gravarObjeto({
    bucket: "aresta-perfil",
    chave: "AUTOR111111111/avatar.webp",
    corpo: bytesA,
    contentType: "image/webp",
  });

  const listados = await fake.listarObjetos("aresta-serving", "perfil/");
  assertEquals(listados.map((o) => o.chave), [
    "perfil/AUTOR111111111/avatar.webp",
    "perfil/AUTOR222222222/avatar.webp",
  ]);
  assertEquals(listados[0].tamanhoBytes, 3);
  assertEquals(listados[1].tamanhoBytes, 4);

  const baixado = await fake.baixarObjeto(
    "aresta-serving",
    "perfil/AUTOR222222222/avatar.webp",
  );
  assertEquals(baixado?.corpo, bytesB);
  assertEquals(baixado?.contentType, "image/webp");
  assertEquals(baixado?.cacheControl, "public, max-age=31536000, immutable");

  const semCache = await fake.baixarObjeto(
    "aresta-serving",
    "perfil/AUTOR111111111/avatar.webp",
  );
  assertEquals(semCache?.cacheControl, null);
  assertEquals(await fake.baixarObjeto("aresta-serving", "inexistente"), null);

  await fake.removerObjeto("aresta-serving", "perfil/AUTOR111111111/avatar.webp");
  assertEquals(
    await fake.baixarObjeto("aresta-serving", "perfil/AUTOR111111111/avatar.webp"),
    null,
  );
  assertEquals(fake.remocoes, [
    { bucket: "aresta-serving", chave: "perfil/AUTOR111111111/avatar.webp" },
  ]);
});

Deno.test("ClienteR2MigracaoFake: simula falhas, corrupção de bytes na releitura e alteração de metadados", async () => {
  const fake = new ClienteR2MigracaoFake();
  fake.registrarObjetoBruto("aresta-serving", "perfil/AUTOR111111111/avatar.webp", {
    corpo: new Uint8Array([10, 20]),
    contentType: null,
    cacheControl: null,
  });
  const bruto = await fake.baixarObjeto(
    "aresta-serving",
    "perfil/AUTOR111111111/avatar.webp",
  );
  assertEquals(bruto?.contentType, null);

  fake.sobrescreverLeitura("aresta-perfil", "AUTOR111111111/avatar.webp", {
    corpo: new Uint8Array([99]),
    contentType: "image/png",
    cacheControl: "no-store",
  });
  await fake.gravarObjeto({
    bucket: "aresta-perfil",
    chave: "AUTOR111111111/avatar.webp",
    corpo: new Uint8Array([10, 20]),
    contentType: "image/webp",
  });
  const corrompido = await fake.baixarObjeto(
    "aresta-perfil",
    "AUTOR111111111/avatar.webp",
  );
  assertEquals(corrompido?.corpo, new Uint8Array([99]));
  assertEquals(corrompido?.contentType, "image/png");

  fake.erroSimulado = new Error("Falha determinística R2");
  await assertRejects(() => fake.listarObjetos("aresta-serving", "perfil/"), Error, "determinística");
  await assertRejects(() => fake.baixarObjeto("aresta-serving", "k"), Error, "determinística");
  await assertRejects(
    () =>
      fake.gravarObjeto({
        bucket: "aresta-perfil",
        chave: "k",
        corpo: new Uint8Array([1]),
        contentType: "image/webp",
      }),
    Error,
    "determinística",
  );
  await assertRejects(() => fake.removerObjeto("aresta-serving", "k"), Error, "determinística");
});
