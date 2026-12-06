// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import {
  decodificarCroqui,
  GrauVia_GrauVia,
  TipoParede_TipoParede,
} from "../../../aresta_api/proto/generated/ts/croqui.ts";
import { decodificarIndice } from "../../../aresta_api/proto/generated/ts/indice.ts";
import {
  BucketR2Fake,
  construirBytesCroquiTeste,
  construirBytesIndiceTeste,
} from "./bucket_r2_fake.ts";

Deno.test("BucketR2Fake retorna null para chave inexistente e registra consulta", async () => {
  const bucket = new BucketR2Fake();
  const obj = await bucket.get("v4/inexistente/compilado.binarypb");
  assertEquals(obj, null);
  assertEquals(bucket.chavesConsultadas, ["v4/inexistente/compilado.binarypb"]);
});

Deno.test("BucketR2Fake armazena cópia isolada de bytes e permite remoção", async () => {
  const bucket = new BucketR2Fake();
  const original = new Uint8Array([10, 20, 30]);
  bucket.inserirObjeto("v4/teste/compilado.binarypb", original);
  original[0] = 99;

  const obj = await bucket.get("v4/teste/compilado.binarypb");
  assertEquals(new Uint8Array(await obj!.arrayBuffer()), new Uint8Array([10, 20, 30]));

  bucket.removerObjeto("v4/teste/compilado.binarypb");
  assertEquals(await bucket.get("v4/teste/compilado.binarypb"), null);
});

Deno.test("BucketR2Fake simula falha determinística quando configurada", async () => {
  const bucket = new BucketR2Fake();
  bucket.configurarFalha("Falha simulada no R2");
  await assertRejects(
    () => bucket.get("v4/indice.binarypb"),
    Error,
    "Falha simulada no R2"
  );
  bucket.configurarFalha(null);
  assertEquals(await bucket.get("v4/indice.binarypb"), null);
});

Deno.test("construtores wire de teste geram Croqui e Indice válidos para decodificadores Protobuf", () => {
  const bytesCroqui = construirBytesCroquiTeste({
    idSlug: "br_mg_cipo",
    croquiUid: "CROQUI12345678",
    nomeCroqui: "Serra do Cipó",
    descricaoCroqui: "Calcário clássico",
    descricaoPico: "Acesso pela MG-010",
    creditos: ["Autor 1"],
    nomeAssociacao: "ACECMG",
    urlFiliacaoAssociacao: "https://acecmg.org",
    setor: {
      uid: "SETOR123456789",
      nome: "Setor Grande",
      descricao: "Sombra à tarde",
      tempoAproximacao: "20 min",
      sinalCelular: true,
      amigavelCriancas: true,
      vias: [
        {
          uid: "ESCALA12345678",
          nome: "Rapa Nui",
          grauEnum: GrauVia_GrauVia.BR_7B,
          paredeEnum: TipoParede_TipoParede.NEGATIVO,
          extensao: 25,
          protecoesIntermediarias: 10,
          protecoesParada: 2,
          tipoAncoragem: "Argola dupla",
          conquistadores: ["Fulano"],
          dataAbertura: "2004",
          descricao: "Via clássica",
          destaque: true,
        },
      ],
    },
  });
  const croqui = decodificarCroqui(bytesCroqui);
  assertEquals(croqui.id, "br_mg_cipo");
  assertEquals(croqui.uid, "CROQUI12345678");
  assertEquals(
    croqui.picos[0].setores_ou_grupos[0].setor?.conteudo?.escaladas[0].via_esportiva?.nome,
    "Rapa Nui"
  );

  const bytesIndice = construirBytesIndiceTeste([
    { id: "br_mg_cipo", croquiUid: "CROQUI12345678", segundosUnix: 1764288000 },
    { id: "br_rj_urca", croquiUid: "CROQUI87654321" },
  ]);
  const indice = decodificarIndice(bytesIndice);
  assertEquals(indice.croquis.length, 2);
  assertEquals(indice.croquis[0].timestamp_update?.seconds, 1764288000);
});
