// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  assertEquals,
  assertRejects,
  assertThrows,
} from "@std/assert";
import {
  CABECALHO_CACHE_MIDIA_IMUTAVEL,
  construirZipEpubEmMemoria,
  extrairArquivoDoEpub,
  extrairIndiceZipEpub,
  inferirMimeTypeCaminho,
  lerBytesEntradaDoR2,
  servirMidiaByteRangeDoR2,
} from "../src/extrator_indice_epub.ts";
import { BucketR2FixalogFake } from "./ambiente_fixalog_fake.ts";

Deno.test("extrator_indice_epub: extrai Diretório Central ZIP e serve fatias 200 OK e 206 Partial Content do R2", async () => {
  const encoder = new TextEncoder();
  const videoBytes = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const fotoBytes = new Uint8Array([100, 101, 102, 103]);
  const xhtmlBytes = encoder.encode("<html><body>Laudo</body></html>");

  const epub = construirZipEpubEmMemoria([
    { nome: "mimetype", dados: encoder.encode("application/epub+zip") },
    { nome: "OEBPS/relatorio.xhtml", dados: xhtmlBytes },
    { nome: "OEBPS/midia/video_1.mp4", dados: videoBytes },
    { nome: "OEBPS/midia/foto_1.webp", dados: fotoBytes },
  ]);

  const indice = extrairIndiceZipEpub(epub);
  assertEquals(indice["OEBPS/midia/video_1.mp4"].length, 10);
  assertEquals(indice["OEBPS/midia/video_1.mp4"].mimeType, "video/mp4");
  assertEquals(indice["OEBPS/midia/foto_1.webp"].mimeType, "image/webp");

  const extraidoXhtml = await extrairArquivoDoEpub(
    epub,
    "OEBPS/relatorio.xhtml",
    indice,
  );
  assertEquals(
    new TextDecoder().decode(extraidoXhtml!),
    "<html><body>Laudo</body></html>",
  );
  assertEquals(await extrairArquivoDoEpub(epub, "nao_existe", indice), null);

  const bucket = new BucketR2FixalogFake();
  await bucket.put("laudos/sessao_1/v1.epub", epub);

  // Leitura integral 200 OK sem cabeçalho Range
  const res200 = await servirMidiaByteRangeDoR2({
    bucket,
    r2Key: "laudos/sessao_1/v1.epub",
    entrada: indice["OEBPS/midia/foto_1.webp"],
  });
  assertEquals(res200.status, 200);
  assertEquals(
    res200.headers.get("Cache-Control"),
    CABECALHO_CACHE_MIDIA_IMUTAVEL,
  );
  assertEquals(
    Array.from(new Uint8Array(await res200.arrayBuffer())),
    [100, 101, 102, 103],
  );

  // Leitura parcial 206 Partial Content com cabeçalho Range: bytes=2-6
  const res206 = await servirMidiaByteRangeDoR2({
    bucket,
    r2Key: "laudos/sessao_1/v1.epub",
    entrada: indice["OEBPS/midia/video_1.mp4"],
    cabecalhoRange: "bytes=2-6",
  });
  assertEquals(res206.status, 206);
  assertEquals(res206.headers.get("Content-Range"), "bytes 2-6/10");
  assertEquals(res206.headers.get("Content-Length"), "5");
  assertEquals(
    Array.from(new Uint8Array(await res206.arrayBuffer())),
    [2, 3, 4, 5, 6],
  );

  // Range aberto no fim (bytes=7-)
  const res206Fim = await servirMidiaByteRangeDoR2({
    bucket,
    r2Key: "laudos/sessao_1/v1.epub",
    entrada: indice["OEBPS/midia/video_1.mp4"],
    cabecalhoRange: "bytes=7-99",
  });
  assertEquals(res206Fim.status, 206);
  assertEquals(res206Fim.headers.get("Content-Range"), "bytes 7-9/10");
  assertEquals(
    Array.from(new Uint8Array(await res206Fim.arrayBuffer())),
    [7, 8, 9],
  );

  // Range inválido -> 416
  const res416 = await servirMidiaByteRangeDoR2({
    bucket,
    r2Key: "laudos/sessao_1/v1.epub",
    entrada: indice["OEBPS/midia/video_1.mp4"],
    cabecalhoRange: "bytes=50-60",
  });
  assertEquals(res416.status, 416);

  // Chave ausente no R2 -> 404
  const res404 = await servirMidiaByteRangeDoR2({
    bucket,
    r2Key: "inexistente",
    entrada: indice["OEBPS/midia/video_1.mp4"],
  });
  assertEquals(res404.status, 404);
});

Deno.test("extrator_indice_epub: suporta descompressão DEFLATE, MIME types e rejeita ZIP corrompido", async () => {
  assertEquals(inferirMimeTypeCaminho("a.jpg"), "image/jpeg");
  assertEquals(inferirMimeTypeCaminho("a.png"), "image/png");
  assertEquals(inferirMimeTypeCaminho("a.pdf"), "application/pdf");
  assertEquals(
    inferirMimeTypeCaminho("a.css"),
    "text/css; charset=utf-8",
  );
  assertEquals(
    inferirMimeTypeCaminho("a.xml"),
    "application/xml; charset=utf-8",
  );
  assertEquals(
    inferirMimeTypeCaminho("a.bin"),
    "application/octet-stream",
  );

  const textoOriginal = new TextEncoder().encode(" Conteúdo comprimido DEFLATE ");
  const streamComp = new Blob([textoOriginal])
    .stream()
    .pipeThrough(new CompressionStream("deflate-raw"));
  const comprimido = new Uint8Array(await new Response(streamComp).arrayBuffer());

  const epubDeflate = construirZipEpubEmMemoria([
    { nome: "OEBPS/estilo.css", dados: comprimido, metodo: 8 },
  ]);
  const descomprimido = await extrairArquivoDoEpub(
    epubDeflate,
    "OEBPS/estilo.css",
  );
  assertEquals(
    new TextDecoder().decode(descomprimido!),
    " Conteúdo comprimido DEFLATE ",
  );

  const bucketDeflate = new BucketR2FixalogFake();
  await bucketDeflate.put("laudos/sessao_deflate/v1.epub", epubDeflate);
  const indiceDeflate = extrairIndiceZipEpub(epubDeflate);
  const lidoDoR2 = await lerBytesEntradaDoR2({
    bucket: bucketDeflate,
    r2Key: "laudos/sessao_deflate/v1.epub",
    entrada: indiceDeflate["OEBPS/estilo.css"],
  });
  assertEquals(
    new TextDecoder().decode(lidoDoR2!),
    " Conteúdo comprimido DEFLATE ",
  );
  assertEquals(
    await lerBytesEntradaDoR2({
      bucket: bucketDeflate,
      r2Key: "inexistente",
      entrada: indiceDeflate["OEBPS/estilo.css"],
    }),
    null,
  );

  const resIntegralDeflate = await servirMidiaByteRangeDoR2({
    bucket: bucketDeflate,
    r2Key: "laudos/sessao_deflate/v1.epub",
    entrada: indiceDeflate["OEBPS/estilo.css"],
  });
  assertEquals(resIntegralDeflate.status, 200);
  assertEquals(
    await resIntegralDeflate.text(),
    " Conteúdo comprimido DEFLATE ",
  );

  assertThrows(() => extrairIndiceZipEpub(new Uint8Array([1, 2, 3])));
});

Deno.test("extrator_indice_epub: bloqueia prototype pollution (__proto__), path traversal e ZIP bomb na descompressão", async () => {
  const encoder = new TextEncoder();

  // 1. Mapa do índice não deve herdar Object.prototype
  const epubLimpo = construirZipEpubEmMemoria([
    { nome: "OEBPS/relatorio.xhtml", dados: encoder.encode("<html></html>") },
  ]);
  const indiceLimpo = extrairIndiceZipEpub(epubLimpo);
  assertEquals(Object.getPrototypeOf(indiceLimpo), null);

  // 2. Nomes maliciosos (prototype pollution, path traversal, caminho absoluto, controle) rejeitados
  for (const nomeProibido of [
    "__proto__",
    "OEBPS/__proto__/x",
    "constructor",
    "prototype",
    "../segredo.txt",
    "OEBPS/../../etc/passwd",
    "/etc/passwd",
    "OEBPS/arq\x00.txt",
  ]) {
    const epubMalicioso = construirZipEpubEmMemoria([
      { nome: nomeProibido, dados: encoder.encode("x") },
    ]);
    assertThrows(
      () => extrairIndiceZipEpub(epubMalicioso),
      Error,
      "inválido",
      `Esperava rejeição para entrada ZIP '${nomeProibido}'`,
    );
  }

  // 3. ZIP bomb: payload altamente repetitivo (256 KiB de zeros) comprimido em poucos bytes
  const zeros = new Uint8Array(256 * 1024);
  const streamBomb = new Blob([zeros])
    .stream()
    .pipeThrough(new CompressionStream("deflate-raw"));
  const bombComprimida = new Uint8Array(await new Response(streamBomb).arrayBuffer());
  const epubBomb = construirZipEpubEmMemoria([
    { nome: "OEBPS/bomba.xhtml", dados: bombComprimida, metodo: 8 },
  ]);

  await assertRejects(
    () =>
      extrairArquivoDoEpub(epubBomb, "OEBPS/bomba.xhtml", undefined, {
        limiteBytesDescomprimidos: 64 * 1024,
      }),
    Error,
    "limite",
  );

  // Também rejeita via razão máxima de descompressão (ZIP bomb com >100x expansão acima de 64 KiB)
  await assertRejects(
    () =>
      extrairArquivoDoEpub(epubBomb, "OEBPS/bomba.xhtml", undefined, {
        limiteBytesDescomprimidos: 10 * 1024 * 1024,
        razaoMaximaDescompressao: 20,
      }),
    Error,
    "razão",
  );

  // Proteção idêntica no fluxo lerBytesEntradaDoR2
  const bucketBomb = new BucketR2FixalogFake();
  await bucketBomb.put("laudos/bomb/v1.epub", epubBomb);
  const indiceBomb = extrairIndiceZipEpub(epubBomb);
  await assertRejects(
    () =>
      lerBytesEntradaDoR2({
        bucket: bucketBomb,
        r2Key: "laudos/bomb/v1.epub",
        entrada: indiceBomb["OEBPS/bomba.xhtml"],
        limiteBytesDescomprimidos: 64 * 1024,
      }),
    Error,
    "limite",
  );

  // 4. Método ZIP não suportado (99), objeto ausente no R2 (404) e tamanho declarado excedente
  const entradaMetodoInvalido = {
    ...indiceBomb["OEBPS/bomba.xhtml"],
    metodo: 99,
  };
  await assertRejects(
    () =>
      extrairArquivoDoEpub(epubBomb, "OEBPS/bomba.xhtml", {
        "OEBPS/bomba.xhtml": entradaMetodoInvalido,
      }),
    Error,
    "não suportado",
  );
  await assertRejects(
    () =>
      lerBytesEntradaDoR2({
        bucket: bucketBomb,
        r2Key: "laudos/bomb/v1.epub",
        entrada: entradaMetodoInvalido,
      }),
    Error,
    "não suportado",
  );
  await assertRejects(
    () =>
      lerBytesEntradaDoR2({
        bucket: bucketBomb,
        r2Key: "laudos/bomb/v1.epub",
        entrada: {
          ...indiceBomb["OEBPS/bomba.xhtml"],
          tamanhoDescomprimido: 100 * 1024 * 1024,
        },
        limiteBytesDescomprimidos: 64 * 1024,
      }),
    Error,
    "limite",
  );
  const resR2Ausente = await servirMidiaByteRangeDoR2({
    bucket: bucketBomb,
    r2Key: "laudos/inexistente/v1.epub",
    entrada: indiceBomb["OEBPS/bomba.xhtml"],
  });
  assertEquals(resR2Ausente.status, 404);
});
