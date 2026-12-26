// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertRejects } from "@std/assert";
import http from "node:http";
import {
  comprimirJsonGzip,
} from "../../supabase/functions/atualizar-dados-dinamicos/arquivador_datalake_r2.ts";
import {
  desempacotarTarUstar,
  empacotarTarUstar,
  type EntradaArquivoTar,
} from "./empacotador_tar_ustar.ts";

async function descomprimirGzipTexto(bytes: Uint8Array): Promise<string> {
  const buf = await new Response(
    new Blob([new Uint8Array(bytes)]).stream().pipeThrough(
      new DecompressionStream("gzip"),
    ),
  ).arrayBuffer();
  return new TextDecoder().decode(buf);
}

Deno.test("empacotador_tar_ustar: gera .tar POSIX ustar determinístico, suporta caminhos >100 B via prefix e lê membros via HTTP Range 206", async () => {
  const gzCurto = await comprimirJsonGzip({ tipo: "tempo_real", ok: true });
  const gzLongo = await comprimirJsonGzip({
    tipo: "previsao_calibracao",
    valor: 42.5,
  });
  const gzVazio = new Uint8Array(0);

  const caminhoCurto =
    "v2/observacoes/tempo_real/ano=2026/mes=12/dia=10/tempo_real_20261210T000300Z.json.gz";
  // Caminho > 100 bytes UTF-8 para exercitar divisão POSIX ustar prefix + name
  const caminhoLongo =
    "v2/calibracao/previsoes/ano=2026/mes=12/dia=10/open_meteo_ecmwf_aifs_estacao_referencia_longa_20261210T060300Z.json.gz";
  assert(new TextEncoder().encode(caminhoLongo).length > 100);
  const caminhoVazio = "v2/observacoes/vazio/ano=2026/mes=12/dia=10/vazio.bin";

  // Ordem propositalmente invertida para comprovar ordenação determinística e SHA-256 idêntico
  const resA = await empacotarTarUstar(
    [
      { caminho: caminhoVazio, conteudo: gzVazio },
      { caminho: caminhoLongo, conteudo: gzLongo },
      { caminho: caminhoCurto, conteudo: gzCurto },
    ],
    { mtimeSegundos: 1796860800 },
  );
  const resB = await empacotarTarUstar(
    [
      { caminho: caminhoCurto, conteudo: gzCurto },
      { caminho: caminhoVazio, conteudo: gzVazio },
      { caminho: caminhoLongo, conteudo: gzLongo },
    ],
    { mtimeSegundos: 1796860800 },
  );

  assertEquals(resA.sha256, resB.sha256);
  assertEquals(resA.tamanhoBytes, resA.bytesTar.byteLength);
  assertEquals(resA.bytesTar.byteLength % 512, 0);
  assertEquals(
    resA.entradas.map((e) => e.caminho),
    [caminhoLongo, caminhoCurto, caminhoVazio],
  );

  // Valida leitura completa POSIX ustar (checksum octal + prefix + conteúdo)
  const extraidos = desempacotarTarUstar(resA.bytesTar);
  assertEquals(extraidos.length, 3);
  assertEquals(extraidos[0].caminho, caminhoLongo);
  assertEquals(extraidos[0].conteudo, gzLongo);
  assertEquals(extraidos[1].caminho, caminhoCurto);
  assertEquals(extraidos[1].conteudo, gzCurto);
  assertEquals(extraidos[2].caminho, caminhoVazio);
  assertEquals(extraidos[2].conteudo, gzVazio);

  // Valida leitura parcial real via servidor HTTP Range 206 usando apenas offset_dados/tamanho_bytes (PEA-0044)
  const servidor = http.createServer((req, res) => {
    res.setHeader("connection", "close");
    const range = req.headers.range;
    const m = /^bytes=(\d+)-(\d+)$/.exec(String(range ?? ""));
    if (!m) {
      res.writeHead(400).end();
      return;
    }
    const ini = Number(m[1]);
    const fim = Number(m[2]);
    const fatia = resA.bytesTar.subarray(ini, fim + 1);
    res.writeHead(206, {
      "content-type": "application/octet-stream",
      "content-range": `bytes ${ini}-${fim}/${resA.bytesTar.byteLength}`,
      "content-length": String(fatia.byteLength),
    });
    res.end(fatia);
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${
    (servidor.address() as { port: number }).port
  }`;

  try {
    const metaLongo = resA.entradas.find((e) => e.caminho === caminhoLongo)!;
    const resp = await fetch(`${base}/pacote.tar`, {
      headers: {
        Range: `bytes=${metaLongo.offset_dados}-${
          metaLongo.offset_dados + metaLongo.tamanho_bytes - 1
        }`,
      },
    });
    assertEquals(resp.status, 206);
    const bytesParciais = new Uint8Array(await resp.arrayBuffer());
    assertEquals(
      JSON.parse(await descomprimirGzipTexto(bytesParciais)),
      { tipo: "previsao_calibracao", valor: 42.5 },
    );
  } finally {
    servidor.closeAllConnections?.();
    servidor.close();
  }
});

Deno.test("empacotador_tar_ustar: rejeita lista vazia, caminhos duplicados, inseguros, muito longos e TAR corrompido sob Fail-Fast", async () => {
  await assertRejects(
    () => empacotarTarUstar([]),
    Error,
    "pelo menos uma entrada",
  );
  await assertRejects(
    () =>
      empacotarTarUstar([
        { caminho: "v2/a.json.gz", conteudo: new Uint8Array([1]) },
        { caminho: "v2/a.json.gz", conteudo: new Uint8Array([2]) },
      ]),
    Error,
    "duplicado",
  );
  for (
    const caminhoInvalido of [
      "",
      "/v2/absoluto.json.gz",
      "v2/../escape.json.gz",
      "v2/com\0nul.json.gz",
      "v2/com\\barra.json.gz",
      "a".repeat(101), // > 100 bytes sem '/' para dividir em prefix
      `${"a".repeat(160)}/${"b".repeat(50)}`, // prefix > 155 bytes
      `v2/${"x".repeat(101)}`, // segmento final > 100 bytes
    ]
  ) {
    await assertRejects(
      () =>
        empacotarTarUstar([
          { caminho: caminhoInvalido, conteudo: new Uint8Array([1]) },
        ]),
      Error,
    );
  }

  // TAR corrompido: tamanho inválido, checksum inválido e dados truncados
  const valido = await empacotarTarUstar([
    { caminho: "v2/ok.bin", conteudo: new Uint8Array([10, 20, 30]) },
  ]);
  const corrompidoChecksum = new Uint8Array(valido.bytesTar);
  corrompidoChecksum[0] ^= 0x01;
  let falhouChecksum = false;
  try {
    desempacotarTarUstar(corrompidoChecksum);
  } catch {
    falhouChecksum = true;
  }
  assert(falhouChecksum);

  let falhouNaoMultiplo = false;
  try {
    desempacotarTarUstar(new Uint8Array(100));
  } catch {
    falhouNaoMultiplo = true;
  }
  assert(falhouNaoMultiplo);

  let falhouTruncado = false;
  try {
    desempacotarTarUstar(valido.bytesTar.subarray(0, 512));
  } catch {
    falhouTruncado = true;
  }
  assert(falhouTruncado);
});

Deno.test("empacotador_tar_ustar (Escala anti-flaky): empacota 220 micro-arquivos simulando 1 dia completo v2 com offsets exatos", async () => {
  const entradas: EntradaArquivoTar[] = Array.from({ length: 220 }, (_, i) => ({
    caminho: `v2/observacoes/tempo_real/ano=2026/mes=12/dia=10/item_${
      String(i).padStart(4, "0")
    }.json.gz`,
    conteudo: new Uint8Array([(i & 0xff), ((i * 7) & 0xff), 0x1f, 0x8b]),
  }));
  const pacote = await empacotarTarUstar(entradas);
  assertEquals(pacote.entradas.length, 220);
  for (const idx of [0, 73, 144, 219]) {
    const meta = pacote.entradas[idx];
    const fatia = pacote.bytesTar.subarray(
      meta.offset_dados,
      meta.offset_dados + meta.tamanho_bytes,
    );
    assertEquals(fatia, entradas[idx].conteudo);
  }
});
