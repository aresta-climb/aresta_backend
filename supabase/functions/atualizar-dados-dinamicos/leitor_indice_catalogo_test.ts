// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import http from "node:http";
import {
  buscarPicosDoIndiceProtobuf,
  extrairPicosDoIndiceBinaryPb,
} from "./leitor_indice_catalogo.ts";

function codificarVarint(valor: bigint): number[] {
  const bytes: number[] = [];
  let v = valor;
  while (v >= 0x80n) {
    bytes.push(Number(v & 0x7fn) | 0x80);
    v >>= 7n;
  }
  bytes.push(Number(v));
  return bytes;
}

function codificarZigZag32(n: number): bigint {
  return BigInt(((n << 1) ^ (n >> 31)) >>> 0);
}

function construirIndiceBinaryPbTeste(): Uint8Array {
  const enc = new TextEncoder();
  const idBytes = enc.encode("br_mg_serra_do_cipo");
  // Coordenada: tag 1 (sint32 latitude = -193456780), tag 2 (sint32 longitude = -436123450)
  const coord = [
    (1 << 3) | 0,
    ...codificarVarint(codificarZigZag32(-193456780)),
    (2 << 3) | 0,
    ...codificarVarint(codificarZigZag32(-436123450)),
  ];
  // ResumoCroqui válido: tag 1 (id), tag 10 (localizacao)
  const resumoValido = [
    (1 << 3) | 2,
    ...codificarVarint(BigInt(idBytes.length)),
    ...idBytes,
    (10 << 3) | 2,
    ...codificarVarint(BigInt(coord.length)),
    ...coord,
  ];
  // ResumoCroqui sem coordenadas (deve ser ignorado)
  const idSemCoord = enc.encode("croqui_sem_gps");
  const resumoSemCoord = [
    (1 << 3) | 2,
    ...codificarVarint(BigInt(idSemCoord.length)),
    ...idSemCoord,
  ];
  // Indice: tag 2 repetida (croquis)
  return new Uint8Array([
    (2 << 3) | 2,
    ...codificarVarint(BigInt(resumoValido.length)),
    ...resumoValido,
    (2 << 3) | 2,
    ...codificarVarint(BigInt(resumoSemCoord.length)),
    ...resumoSemCoord,
  ]);
}

Deno.test("extrairPicosDoIndiceBinaryPb decodifica coordenadas ZigZag via stub gerado do aresta_api", () => {
  const picos = extrairPicosDoIndiceBinaryPb(construirIndiceBinaryPbTeste());
  assertEquals(picos, [
    {
      id: "br_mg_serra_do_cipo",
      latitude: -19.345678,
      longitude: -43.612345,
    },
  ]);
});

Deno.test("buscarPicosDoIndiceProtobuf baixa indice de servidor HTTP local e propaga erro HTTP", async () => {
  const payload = construirIndiceBinaryPbTeste();
  let responderErro = false;
  const servidor = http.createServer((_req, res) => {
    if (responderErro) {
      res.writeHead(503);
      res.end("indisponivel");
      return;
    }
    res.writeHead(200, { "content-type": "application/octet-stream" });
    res.end(payload);
  });
  await new Promise<void>((resolve) => servidor.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(servidor.address() as { port: number }).port}/indice.binarypb`;

  try {
    const picos = await buscarPicosDoIndiceProtobuf(url);
    assertEquals(picos.length, 1);
    assertEquals(picos[0].id, "br_mg_serra_do_cipo");

    responderErro = true;
    await assertRejects(
      () => buscarPicosDoIndiceProtobuf(url),
      Error,
      "503",
    );
  } finally {
    await new Promise<void>((resolve) => servidor.close(() => resolve()));
  }
});
