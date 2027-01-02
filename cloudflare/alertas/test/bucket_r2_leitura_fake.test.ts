// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import { BucketR2LeituraFake } from "./bucket_r2_leitura_fake.ts";

Deno.test("BucketR2LeituraFake: retorna bytes isolados, null para ausente, erro forçado e limpa estado", async () => {
  const bucket = new BucketR2LeituraFake();

  assertEquals(await bucket.get("v2/meta/estado_consenso.binarypb"), null);
  assertEquals(bucket.chavesConsultadas, ["v2/meta/estado_consenso.binarypb"]);

  const original = new Uint8Array([10, 20, 30]);
  const dataUpload = new Date("2026-12-31T14:00:00.000Z");
  bucket.definirObjeto("v2/meta/estado_consenso.binarypb", original, dataUpload);
  original[0] = 99;

  const obj = await bucket.get("v2/meta/estado_consenso.binarypb");
  assertEquals(obj !== null, true);
  assertEquals(obj?.uploaded?.toISOString(), "2026-12-31T14:00:00.000Z");
  assertEquals(new Uint8Array(await obj!.arrayBuffer()), new Uint8Array([10, 20, 30]));

  bucket.removerObjeto("v2/meta/estado_consenso.binarypb");
  assertEquals(await bucket.get("v2/meta/estado_consenso.binarypb"), null);

  bucket.erroLeitura = new Error("R2 temporariamente indisponível");
  await assertRejects(
    () => bucket.get("v2/meta/estado_consenso.binarypb"),
    Error,
    "R2 temporariamente indisponível",
  );

  bucket.limpar();
  assertEquals(bucket.chavesConsultadas.length, 0);
  assertEquals(bucket.erroLeitura, null);
  assertEquals(await bucket.get("v2/meta/estado_consenso.binarypb"), null);
});
