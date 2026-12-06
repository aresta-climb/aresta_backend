// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import {
  CHAVE_INDICE_SERVING_R2,
  carregarMapaLastmodIndiceR2,
  carregarPacoteCroquiR2,
  construirChavePacoteCroquiR2,
} from "../src/cliente_pacote_r2.ts";
import {
  BucketR2Fake,
  construirBytesCroquiTeste,
  construirBytesIndiceTeste,
} from "./bucket_r2_fake.ts";

Deno.test("carregarPacoteCroquiR2 decodifica compilado.binarypb presente no bucket R2", async () => {
  const bucket = new BucketR2Fake();
  bucket.inserirObjeto(
    construirChavePacoteCroquiR2("br_mg_serra_do_cipo"),
    construirBytesCroquiTeste({
      idSlug: "br_mg_serra_do_cipo",
      croquiUid: "CROQUI12345678",
      nomeCroqui: "Serra do Cipó",
      descricaoCroqui: "Calcário clássico",
    })
  );

  const croqui = await carregarPacoteCroquiR2(bucket, "br_mg_serra_do_cipo");
  assertEquals(croqui?.uid, "CROQUI12345678");
  assertEquals(croqui?.descricao, "Calcário clássico");
});

Deno.test("carregarPacoteCroquiR2 retorna null quando chave ou idSlug estão ausentes", async () => {
  const bucket = new BucketR2Fake();
  assertEquals(await carregarPacoteCroquiR2(bucket, ""), null);
  assertEquals(await carregarPacoteCroquiR2(bucket, "inexistente"), null);
});

Deno.test("carregarMapaLastmodIndiceR2 extrai datas ISO YYYY-MM-DD por croqui_uid a partir de indice.binarypb", async () => {
  const bucket = new BucketR2Fake();
  // 1764288000 = 2025-11-28T00:00:00Z
  bucket.inserirObjeto(
    CHAVE_INDICE_SERVING_R2,
    construirBytesIndiceTeste([
      { id: "br_mg_cipo", croquiUid: "CROQUI12345678", segundosUnix: 1764288000 },
      { id: "br_rj_urca", croquiUid: "CROQUI87654321", segundosUnix: 0 },
      { id: "br_sp_bau", croquiUid: "CROQUI11112222" },
      { id: "sem_uid", croquiUid: "", segundosUnix: 1764288000 },
    ])
  );

  const mapa = await carregarMapaLastmodIndiceR2(bucket);
  assertEquals(mapa.get("CROQUI12345678"), "2025-11-28");
  assertEquals(mapa.has("CROQUI87654321"), false);
  assertEquals(mapa.size, 1);
});

Deno.test("carregarMapaLastmodIndiceR2 retorna mapa vazio quando indice.binarypb não existe e propaga falha de I/O", async () => {
  const bucket = new BucketR2Fake();
  const vazio = await carregarMapaLastmodIndiceR2(bucket);
  assertEquals(vazio.size, 0);

  bucket.configurarFalha("Erro de leitura R2");
  await assertRejects(
    () => carregarMapaLastmodIndiceR2(bucket),
    Error,
    "Erro de leitura R2"
  );
});
