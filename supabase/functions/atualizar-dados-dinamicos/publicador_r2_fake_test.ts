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

  fake.falharNaChave("v1/picos/p1/previsao.binarypb", "HTTP 503 simulado");
  await assertRejects(
    () =>
      fake.publicarObjeto({
        bucket: "aresta-dinamico",
        chave: "v1/picos/p1/previsao.binarypb",
        corpo: payload,
        contentType: "application/x-protobuf",
      }),
    Error,
    "HTTP 503 simulado",
  );

  fake.limparFalhas();
  await fake.publicarObjeto({
    bucket: "aresta-dinamico",
    chave: "v1/picos/p1/previsao.binarypb",
    corpo: payload,
    contentType: "application/x-protobuf",
  });
  assertEquals(fake.publicacoes.length, 2);

  fake.limpar();
  assertEquals(fake.publicacoes.length, 0);
  assertEquals(fake.obterObjeto("aresta-dinamico", "v1/indice.binarypb"), undefined);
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
