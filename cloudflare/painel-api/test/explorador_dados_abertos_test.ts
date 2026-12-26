// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import { ErroDominioPainel } from "../src/cliente_supabase_painel_fake.ts";
import {
  listarObjetosDadosAbertos,
  obterObjetoDadosAbertos,
  validarBucketDadosAbertos,
  validarChaveObjetoDadosAbertos,
  validarPrefixoDadosAbertos,
} from "../src/explorador_dados_abertos.ts";
import { BucketR2PainelFake } from "../src/repositorio_logs_r2_fake.ts";

Deno.test("explorador_dados_abertos: valida bucket, prefixo e chave rejeitando path traversal e pasta em /objeto", async () => {
  assertEquals(validarBucketDadosAbertos("serving"), "serving");
  assertEquals(validarBucketDadosAbertos("dinamico"), "dinamico");
  await assertRejects(
    () => Promise.resolve().then(() => validarBucketDadosAbertos("privado")),
    ErroDominioPainel,
  );

  assertEquals(validarPrefixoDadosAbertos(null), "");
  assertEquals(validarPrefixoDadosAbertos("v4/picos/"), "v4/picos/");
  for (const invalido of ["../segredo", "v4/../etc", "/absoluto", "a\\b", "v4//a", "a\x00b"]) {
    await assertRejects(
      () => Promise.resolve().then(() => validarPrefixoDadosAbertos(invalido)),
      ErroDominioPainel,
    );
  }

  assertEquals(validarChaveObjetoDadosAbertos("v4/indice.binarypb"), "v4/indice.binarypb");
  for (const invalido of ["", "   ", "v4/picos/", "../x", "/v4/a", "a\\b", "a//b", "a\nb"]) {
    await assertRejects(
      () => Promise.resolve().then(() => validarChaveObjetoDadosAbertos(invalido)),
      ErroDominioPainel,
    );
  }
});

Deno.test("explorador_dados_abertos: lista pastas e arquivos por delimiter '/' com paginacao e faz streaming bruto de objeto", async () => {
  const r2 = new BucketR2PainelFake();
  await r2.put("v4/indice.binarypb", new Uint8Array([1, 2, 3, 4]));
  await r2.put("v4/picos/br_mg_cipo/compilado.binarypb", new Uint8Array([9, 8, 7]));
  await r2.put("v4/picos/br_rj_urca/compilado.binarypb", new Uint8Array([6, 5]));
  await r2.put("LICENCA.txt", "CC-BY-SA");

  const raiz = await listarObjetosDadosAbertos(r2, "serving", null, null);
  assertEquals(raiz.bucket, "serving");
  assertEquals(raiz.prefixo, "");
  assertEquals(raiz.proximo_cursor, null);
  assertEquals(raiz.itens.length, 2);
  assertEquals(raiz.itens[0].eh_pasta, true);
  assertEquals(raiz.itens[0].chave, "v4/");
  assertEquals(raiz.itens[0].nome, "v4");
  assertEquals(raiz.itens[1].eh_pasta, false);
  assertEquals(raiz.itens[1].chave, "LICENCA.txt");

  const sub = await listarObjetosDadosAbertos(r2, "serving", "v4/", null, 1);
  assertEquals(sub.itens.some((i) => i.eh_pasta && i.chave === "v4/picos/"), true);
  assertEquals(sub.itens.some((i) => !i.eh_pasta && i.chave === "v4/indice.binarypb"), true);

  const resp = await obterObjetoDadosAbertos(r2, "v4/indice.binarypb");
  assertEquals(resp.status, 200);
  assertEquals(resp.headers.get("Content-Type"), "application/octet-stream");
  assertEquals(resp.headers.get("Cache-Control"), "no-store");
  assertEquals(resp.headers.get("X-Robots-Tag"), "noindex, nofollow, noarchive");
  assertEquals(new Uint8Array(await resp.arrayBuffer()), new Uint8Array([1, 2, 3, 4]));

  await assertRejects(
    () => listarObjetosDadosAbertos(r2, "serving", null, "cursor\x00invalido"),
    ErroDominioPainel,
  );
  await assertRejects(
    () => listarObjetosDadosAbertos(r2, "serving", null, "a".repeat(1025)),
    ErroDominioPainel,
  );
  const comCursorValido = await listarObjetosDadosAbertos(r2, "serving", null, "0");
  assertEquals(comCursorValido.itens.length, 2);

  await assertRejects(
    () => obterObjetoDadosAbertos(r2, "v4/inexistente.binarypb"),
    ErroDominioPainel,
  );
});
