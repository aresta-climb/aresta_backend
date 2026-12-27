// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals } from "@std/assert";
import { UFS_BRASIL } from "../../../aresta_api/openapi/generated/ts/ufs_brasil.ts";
import {
  analisarListaUfs,
  MAX_UFS_POR_LOTE_PROXY,
  montarEnvelopeLoteBytes,
  UFS_BRASIL_VALIDAS,
  validarPayloadArrayJsonBruto,
} from "../src/montador_envelope_lote.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

Deno.test("montador_envelope_lote: UFS_BRASIL_VALIDAS espelha exatamente as 27 UFs canonicas do aresta_api", () => {
  assertEquals(UFS_BRASIL_VALIDAS.size, UFS_BRASIL.length);
  assertEquals(Array.from(UFS_BRASIL_VALIDAS).sort(), [...UFS_BRASIL]);
});

Deno.test("montador_envelope_lote: analisarListaUfs normaliza caixa, espacos e deduplica preservando ordem", () => {
  const res = analisarListaUfs(" mg , sp, RJ, mg, ba ");
  assertEquals(res, { ok: true, ufs: ["MG", "SP", "RJ", "BA"] });
});

Deno.test("montador_envelope_lote: analisarListaUfs rejeita parametro ausente, sigla invalida ou excesso de UFs", () => {
  const ausente = analisarListaUfs(null);
  assertEquals(ausente.ok, false);

  const vazio = analisarListaUfs(" , , ");
  assertEquals(vazio.ok, false);

  const invalida = analisarListaUfs("MG,XX");
  assertEquals(invalida.ok, false);

  const excesso = analisarListaUfs(
    "AC,AL,AM,AP,BA,CE,DF,ES,GO,MA,MG,MS,MT,PA,PB,PE",
  );
  assertEquals(excesso.ok, false);
  assertEquals(MAX_UFS_POR_LOTE_PROXY, 15);
});

Deno.test("montador_envelope_lote: validarPayloadArrayJsonBruto aceita array JSON com espacos/BOM e rejeita HTML ou null", () => {
  const bom = new Uint8Array([0xef, 0xbb, 0xbf]);
  const corpo = encoder.encode('  [{"idestacao":1,"cidade":"Ouro Preto"}] \r\n');
  const comBom = new Uint8Array(bom.length + corpo.length);
  comBom.set(bom, 0);
  comBom.set(corpo, bom.length);

  const valido = validarPayloadArrayJsonBruto(comBom);
  assertEquals(valido.valido, true);
  if (valido.valido) {
    const fatiado = decoder.decode(comBom.subarray(valido.inicio, valido.fim));
    assertEquals(fatiado, '[{"idestacao":1,"cidade":"Ouro Preto"}]');
  }

  const htmlErro = validarPayloadArrayJsonBruto(encoder.encode("<html>502 Bad Gateway</html>"));
  assertEquals(htmlErro.valido, false);

  const nulo = validarPayloadArrayJsonBruto(encoder.encode("null"));
  assertEquals(nulo.valido, false);

  const vazio = validarPayloadArrayJsonBruto(encoder.encode("   "));
  assertEquals(vazio.valido, false);

  const truncado = validarPayloadArrayJsonBruto(encoder.encode('[{"idestacao":1'));
  assertEquals(truncado.valido, false);

  const zeroBytes = validarPayloadArrayJsonBruto(new Uint8Array(0));
  assertEquals(zeroBytes.valido, false);

  const gigante = new Uint8Array(4 * 1024 * 1024 + 1);
  gigante[0] = 0x5b;
  gigante[gigante.length - 1] = 0x5d;
  const excedeTeto = validarPayloadArrayJsonBruto(gigante);
  assertEquals(excedeTeto.valido, false);
});

Deno.test("montador_envelope_lote: montarEnvelopeLoteBytes produz JSON valido preservando UTF-8 e escapando mensagens de erro sem JSON.parse", () => {
  const bytesMg = encoder.encode('[{"idestacao":9410,"cidade":"Santa Luzia — Ação","ultimovalor":0.4}]');
  const bytesAc = encoder.encode("[]");

  const envelopeBytes = montarEnvelopeLoteBytes(
    [
      { uf: "MG", bytesArrayJson: bytesMg },
      { uf: "AC", bytesArrayJson: bytesAc },
    ],
    [
      { uf: "AM", motivo: 'Falha "upstream" linha1\nlinha2' },
    ],
  );

  const parsed = JSON.parse(decoder.decode(envelopeBytes));
  assertEquals(parsed, {
    ok: {
      MG: [{ idestacao: 9410, cidade: "Santa Luzia — Ação", ultimovalor: 0.4 }],
      AC: [],
    },
    erros: {
      AM: 'Falha "upstream" linha1\nlinha2',
    },
  });
});

Deno.test("montador_envelope_lote: montarEnvelopeLoteBytes gera objeto valido quando todas as UFs falham", () => {
  const envelopeBytes = montarEnvelopeLoteBytes(
    [],
    [
      { uf: "AC", motivo: "Signal timed out." },
      { uf: "AL", motivo: "HTTP 503" },
    ],
  );
  assertEquals(JSON.parse(decoder.decode(envelopeBytes)), {
    ok: {},
    erros: {
      AC: "Signal timed out.",
      AL: "HTTP 503",
    },
  });
});
