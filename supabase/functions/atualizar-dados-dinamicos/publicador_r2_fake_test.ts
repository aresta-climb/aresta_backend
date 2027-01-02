// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import { PublicadorR2Fake } from "./publicador_r2_fake.ts";

Deno.test("publicador_r2_fake: grava objetos em memória, expõe histórico e simula falhas seletivas por chave", async () => {
  const fake = new PublicadorR2Fake();
  const payload = new Uint8Array([1, 2, 3, 4]);

  const res = await fake.publicarObjeto({
    bucket: "aresta-dinamico",
    chave: "v1/indice.binarypb",
    corpo: payload,
    contentType: "application/x-protobuf",
    cacheControl: "public, max-age=300",
  });
  assertEquals(res.statusHttp, 200);
  assertEquals(fake.publicacoes.length, 1);
  assertEquals(
    fake.obterObjeto("aresta-dinamico", "v1/indice.binarypb")?.corpo,
    payload,
  );
  assertEquals(
    fake.obterObjeto("aresta-dinamico", "v1/indice.binarypb")?.cacheControl,
    "public, max-age=300",
  );
  assertEquals(fake.obterObjeto("aresta-dinamico", "inexistente"), undefined);

  fake.falharNaChave("v2/consenso/shards/s00.binarypb", "HTTP 503 simulado");
  await assertRejects(
    () =>
      fake.publicarObjeto({
        bucket: "aresta-dinamico",
        chave: "v2/consenso/shards/s00.binarypb",
        corpo: payload,
        contentType: "application/x-protobuf",
      }),
    Error,
    "HTTP 503 simulado",
  );

  fake.limparFalhas();
  await fake.publicarObjeto({
    bucket: "aresta-dinamico",
    chave: "v2/consenso/shards/s00.binarypb",
    corpo: payload,
    contentType: "application/x-protobuf",
  });
  assertEquals(fake.publicacoes.length, 2);

  fake.limpar();
  assertEquals(fake.publicacoes.length, 0);
  assertEquals(fake.obterObjeto("aresta-dinamico", "v1/indice.binarypb"), undefined);
});

Deno.test("publicador_r2_fake: baixarObjeto retorna cópia imutável em 200, null em 404 e respeita falhas seletivas", async () => {
  const fake = new PublicadorR2Fake();
  const original = new Uint8Array([4, 5, 6]);
  await fake.publicarObjeto({
    bucket: "aresta-dinamico",
    chave: "v2/meta/estado_consenso.binarypb",
    corpo: original,
    contentType: "application/x-protobuf",
  });

  const lido = await fake.baixarObjeto({
    bucket: "aresta-dinamico",
    chave: "v2/meta/estado_consenso.binarypb",
  });
  assertEquals(lido?.statusHttp, 200);
  assertEquals(lido?.corpo, original);
  assertEquals(fake.leituras.length, 1);

  // Mutação no buffer retornado não corrompe o estado em memória
  lido!.corpo[0] = 99;
  const relido = await fake.baixarObjeto({
    bucket: "aresta-dinamico",
    chave: "v2/meta/estado_consenso.binarypb",
  });
  assertEquals(relido?.corpo, new Uint8Array([4, 5, 6]));

  assertEquals(
    await fake.baixarObjeto({
      bucket: "aresta-dinamico",
      chave: "v2/meta/inexistente.binarypb",
    }),
    null,
  );

  fake.falharNaChave("v2/meta/estado_consenso.binarypb", "Erro GET simulado");
  await assertRejects(
    () =>
      fake.baixarObjeto({
        bucket: "aresta-dinamico",
        chave: "v2/meta/estado_consenso.binarypb",
      }),
    Error,
    "Erro GET simulado",
  );

  fake.limpar();
  assertEquals(fake.leituras.length, 0);
});

Deno.test("publicador_r2_fake: removerObjeto exclui chave existente (204), é idempotente em chave ausente (404) e respeita falhas seletivas", async () => {
  const fake = new PublicadorR2Fake();
  await fake.publicarObjeto({
    bucket: "aresta-dinamico",
    chave: "v1/picos/p1/comunidade.binarypb",
    corpo: new Uint8Array([9, 8, 7]),
    contentType: "application/x-protobuf",
  });

  const res204 = await fake.removerObjeto({
    bucket: "aresta-dinamico",
    chave: "v1/picos/p1/comunidade.binarypb",
  });
  assertEquals(res204.statusHttp, 204);
  assertEquals(fake.obterObjeto("aresta-dinamico", "v1/picos/p1/comunidade.binarypb"), undefined);
  assertEquals(fake.remocoes.length, 1);

  const res404 = await fake.removerObjeto({
    bucket: "aresta-dinamico",
    chave: "v1/picos/p1/comunidade.binarypb",
  });
  assertEquals(res404.statusHttp, 404);
  assertEquals(fake.remocoes.length, 2);

  fake.falharNaChave("v1/picos/p1/comunidade.yaml", "Erro DELETE simulado");
  await assertRejects(
    () =>
      fake.removerObjeto({
        bucket: "aresta-dinamico",
        chave: "v1/picos/p1/comunidade.yaml",
      }),
    Error,
    "Erro DELETE simulado",
  );

  fake.limpar();
  assertEquals(fake.remocoes.length, 0);
});
