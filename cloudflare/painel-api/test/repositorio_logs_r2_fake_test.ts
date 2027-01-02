// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import { BucketR2PainelFake } from "./repositorio_logs_r2_fake.ts";

Deno.test("repositorio_logs_r2_fake: put, get, list com delimiter/paginacao e delete preservam contrato R2", async () => {
  const bucket = new BucketR2PainelFake();
  await bucket.put("v1/indice.binarypb", new Uint8Array([1, 2, 3]));
  await bucket.put("v1/picos/cipo/comunidade.binarypb", "conteudo");
  await bucket.put("v1/picos/ouro/comunidade.binarypb", "conteudo-2");

  const obj = await bucket.get("v1/indice.binarypb");
  assertEquals(obj?.size, 3);
  assertEquals(new Uint8Array(await obj!.arrayBuffer()), new Uint8Array([1, 2, 3]));

  const raiz = await bucket.list({ prefix: "v1/", delimiter: "/" });
  assertEquals(raiz.objects.map((o) => o.key), ["v1/indice.binarypb"]);
  assertEquals(raiz.delimitedPrefixes, ["v1/picos/"]);

  const pag1 = await bucket.list({ prefix: "v1/picos/", limit: 1 });
  assertEquals(pag1.objects.length, 1);
  assertEquals(pag1.truncated, true);

  const pag2 = await bucket.list({ prefix: "v1/picos/", limit: 1, cursor: pag1.cursor });
  assertEquals(pag2.objects.length, 1);
  assertEquals(pag2.truncated, false);

  await bucket.delete("v1/indice.binarypb");
  assertEquals(await bucket.get("v1/indice.binarypb"), null);

  bucket.falharProximaOperacao = "Erro simulado R2";
  await assertRejects(() => bucket.get("v1/picos/cipo/comunidade.binarypb"), Error, "Erro simulado R2");
});
