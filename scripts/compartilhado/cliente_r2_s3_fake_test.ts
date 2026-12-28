// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertNotEquals, assertRejects } from "@std/assert";
import { ClienteR2S3Fake } from "./cliente_r2_s3_fake.ts";

Deno.test("cliente_r2_s3_fake: publica com etag determinístico, lista ordenado com prefixo, baixa (404 -> null) e remove idempotentemente", async () => {
  const fake = new ClienteR2S3Fake();
  const pubB = await fake.publicarObjeto({
    bucket: "aresta-clima-historico",
    chave: "v2/previsoes/b.json.gz",
    corpo: new Uint8Array([2, 3]),
    contentType: "application/gzip",
  });
  const pubA = await fake.publicarObjeto({
    bucket: "aresta-clima-historico",
    chave: "v2/previsoes/a.json.gz",
    corpo: new Uint8Array([1]),
    contentType: "application/gzip",
  });
  assert(pubA.etag && pubA.etag.startsWith('"') && pubA.etag.endsWith('"'));
  assertNotEquals(pubA.etag, pubB.etag);
  await fake.publicarObjeto({
    bucket: "aresta-clima-historico",
    chave: "v2/meta/estado.json",
    corpo: new Uint8Array([9]),
    contentType: "application/json",
  });

  const listados = await fake.listarObjetos(
    "aresta-clima-historico",
    "v2/previsoes/",
  );
  assertEquals(listados.map((o) => o.chave), [
    "v2/previsoes/a.json.gz",
    "v2/previsoes/b.json.gz",
  ]);
  assertEquals(listados[0].tamanhoBytes, 1);
  assertEquals(listados[0].etag, pubA.etag);

  // Sobrescrever bytes altera o etag determinístico
  const pubA2 = await fake.publicarObjeto({
    bucket: "aresta-clima-historico",
    chave: "v2/previsoes/a.json.gz",
    corpo: new Uint8Array([1, 9]),
    contentType: "application/gzip",
  });
  assertNotEquals(pubA2.etag, pubA.etag);
  const listados2 = await fake.listarObjetos(
    "aresta-clima-historico",
    "v2/previsoes/",
  );
  assertEquals(listados2[0].etag, pubA2.etag);

  // Restaura conteúdo original para as asserções abaixo
  await fake.publicarObjeto({
    bucket: "aresta-clima-historico",
    chave: "v2/previsoes/a.json.gz",
    corpo: new Uint8Array([1]),
    contentType: "application/gzip",
  });

  assertEquals(
    await fake.baixarObjeto("aresta-clima-historico", "v2/previsoes/a.json.gz"),
    new Uint8Array([1]),
  );
  assertEquals(
    await fake.baixarObjeto("aresta-clima-historico", "v2/inexistente.json.gz"),
    null,
  );

  const rem1 = await fake.removerObjeto({
    bucket: "aresta-clima-historico",
    chave: "v2/previsoes/a.json.gz",
  });
  assertEquals(rem1.statusHttp, 204);
  const rem2 = await fake.removerObjeto({
    bucket: "aresta-clima-historico",
    chave: "v2/previsoes/a.json.gz",
  });
  assertEquals(rem2.statusHttp, 404);
  assertEquals(fake.chavesRemovidas, [
    "v2/previsoes/a.json.gz",
    "v2/previsoes/a.json.gz",
  ]);
});

Deno.test("cliente_r2_s3_fake: injeta falhas determinísticas por operação e chave", async () => {
  const fake = new ClienteR2S3Fake();
  fake.falharAoListar("v2/", "S3 list 503");
  await assertRejects(
    () => fake.listarObjetos("aresta-clima-historico", "v2/"),
    Error,
    "S3 list 503",
  );

  fake.falharAoPublicar("v2/erro.json", "S3 put 503");
  await assertRejects(
    () =>
      fake.publicarObjeto({
        bucket: "aresta-clima-historico",
        chave: "v2/erro.json",
        corpo: new Uint8Array([1]),
        contentType: "application/json",
      }),
    Error,
    "S3 put 503",
  );

  fake.falharAoBaixar("v2/erro.json", "S3 get 500");
  await assertRejects(
    () => fake.baixarObjeto("aresta-clima-historico", "v2/erro.json"),
    Error,
    "S3 get 500",
  );

  fake.falharAoRemover("v2/erro.json", "S3 delete 503");
  await assertRejects(
    () =>
      fake.removerObjeto({
        bucket: "aresta-clima-historico",
        chave: "v2/erro.json",
      }),
    Error,
    "S3 delete 503",
  );

  assert(fake.obterObjeto("aresta-clima-historico", "v2/erro.json") === undefined);

  // ocultarNoDownload mantém objeto listado mas devolve null em baixarObjeto até limparFalhas
  fake.limparFalhas();
  await fake.publicarObjeto({
    bucket: "aresta-clima-historico",
    chave: "v2/oculto.json",
    corpo: new Uint8Array([7]),
    contentType: "application/json",
  });
  fake.ocultarNoDownload("v2/oculto.json");
  assertEquals(
    (await fake.listarObjetos("aresta-clima-historico", "v2/")).length,
    1,
  );
  assertEquals(
    await fake.baixarObjeto("aresta-clima-historico", "v2/oculto.json"),
    null,
  );
  fake.limparFalhas();
  assertEquals(
    await fake.baixarObjeto("aresta-clima-historico", "v2/oculto.json"),
    new Uint8Array([7]),
  );
});
