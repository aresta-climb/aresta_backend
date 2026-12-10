// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  assertEquals,
  assertMatch,
} from "https://deno.land/std@0.192.0/testing/asserts.ts";
import { LIMITE_BYTES_AVATAR_WEBP } from "../../../aresta_api/openapi/generated/ts/identidade_perfil.ts";
import {
  ROTA_ENVIAR_AVATAR_MIDIA_PERFIL,
  ROTA_REMOVER_MIDIA_PERFIL,
} from "../../../aresta_api/openapi/generated/ts/midia_perfil.ts";
import { RelatorSentryFake } from "../../../supabase/functions/compartilhado/relator_sentry_fake.ts";
import {
  VerificadorPerfilSupabaseHttp,
  processarRequisicaoMidiaPerfil,
} from "../src/servico_midia_perfil_r2.ts";
import { BucketR2MidiaFake } from "./bucket_r2_midia_fake.ts";
import { VerificadorPerfilSupabaseFake } from "./verificador_perfil_supabase_fake.ts";

function criarBytesWebpTeste(tamanhoExtra = 0): Uint8Array<ArrayBuffer> {
  const cabecalho = new Uint8Array([
    0x52, 0x49, 0x46, 0x46, // RIFF
    0x10, 0x00, 0x00, 0x00,
    0x57, 0x45, 0x42, 0x50, // WEBP
    0x56, 0x50, 0x38, 0x20,
  ]);
  const total = new Uint8Array(cabecalho.byteLength + tamanhoExtra);
  total.set(cabecalho, 0);
  return total;
}

Deno.test("servico_midia_perfil_r2: responde OPTIONS 204 e valida métodos HTTP (405)", async () => {
  const resOptions = await processarRequisicaoMidiaPerfil(
    new Request(`https://serving.arestaclimb.com${ROTA_ENVIAR_AVATAR_MIDIA_PERFIL}`, {
      method: "OPTIONS",
    }),
    {},
  );
  assertEquals(resOptions.status, 204);
  assertEquals(
    resOptions.headers.get("Access-Control-Allow-Methods"),
    "PUT, DELETE, OPTIONS",
  );

  const resPostUpload = await processarRequisicaoMidiaPerfil(
    new Request(`https://serving.arestaclimb.com${ROTA_ENVIAR_AVATAR_MIDIA_PERFIL}`, {
      method: "POST",
    }),
    {},
  );
  assertEquals(resPostUpload.status, 405);
  assertEquals(resPostUpload.headers.get("Allow"), "PUT, OPTIONS");

  const resPutDelete = await processarRequisicaoMidiaPerfil(
    new Request(`https://serving.arestaclimb.com${ROTA_REMOVER_MIDIA_PERFIL}`, {
      method: "PUT",
    }),
    {},
  );
  assertEquals(resPutDelete.status, 405);
  assertEquals(resPutDelete.headers.get("Allow"), "DELETE, OPTIONS");
});

Deno.test("servico_midia_perfil_r2: falha com 503 sem bucket R2 e 401 sem JWT ou perfil RLS", async () => {
  const verificador = new VerificadorPerfilSupabaseFake();
  verificador.registrarSessao("jwt-valido", "hv7YWgTBQGyWOX");

  const resSemBucket = await processarRequisicaoMidiaPerfil(
    new Request(`https://serving.arestaclimb.com${ROTA_ENVIAR_AVATAR_MIDIA_PERFIL}`, {
      method: "PUT",
      headers: { Authorization: "Bearer jwt-valido" },
      body: criarBytesWebpTeste(),
    }),
    { verificadorPerfil: verificador },
  );
  assertEquals(resSemBucket.status, 503);

  const bucket = new BucketR2MidiaFake();
  const resSemAuth = await processarRequisicaoMidiaPerfil(
    new Request(`https://serving.arestaclimb.com${ROTA_ENVIAR_AVATAR_MIDIA_PERFIL}`, {
      method: "PUT",
      body: criarBytesWebpTeste(),
    }),
    { SERVING_BUCKET: bucket, verificadorPerfil: verificador },
  );
  assertEquals(resSemAuth.status, 401);

  const resTokenInvalido = await processarRequisicaoMidiaPerfil(
    new Request(`https://serving.arestaclimb.com${ROTA_ENVIAR_AVATAR_MIDIA_PERFIL}`, {
      method: "PUT",
      headers: { Authorization: "Bearer jwt-desconhecido" },
      body: criarBytesWebpTeste(),
    }),
    { SERVING_BUCKET: bucket, verificadorPerfil: verificador },
  );
  assertEquals(resTokenInvalido.status, 401);
});

Deno.test("servico_midia_perfil_r2: PUT valida WebP, limite de 512 KB, grava no R2 e retorna URL SHA-256", async () => {
  const bucket = new BucketR2MidiaFake();
  const verificador = new VerificadorPerfilSupabaseFake();
  verificador.registrarSessao("jwt-tonico", "hv7YWgTBQGyWOX");
  const env = { SERVING_BUCKET: bucket, verificadorPerfil: verificador };

  const resVazio = await processarRequisicaoMidiaPerfil(
    new Request(`https://serving.arestaclimb.com${ROTA_ENVIAR_AVATAR_MIDIA_PERFIL}`, {
      method: "PUT",
      headers: { Authorization: "Bearer jwt-tonico" },
      body: new Uint8Array(0),
    }),
    env,
  );
  assertEquals(resVazio.status, 400);

  const resNaoWebp = await processarRequisicaoMidiaPerfil(
    new Request(`https://serving.arestaclimb.com${ROTA_ENVIAR_AVATAR_MIDIA_PERFIL}`, {
      method: "PUT",
      headers: { Authorization: "Bearer jwt-tonico" },
      body: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0]),
    }),
    env,
  );
  assertEquals(resNaoWebp.status, 400);

  const resHeaderGrande = await processarRequisicaoMidiaPerfil(
    new Request(`https://serving.arestaclimb.com${ROTA_ENVIAR_AVATAR_MIDIA_PERFIL}`, {
      method: "PUT",
      headers: {
        Authorization: "Bearer jwt-tonico",
        "Content-Length": String(LIMITE_BYTES_AVATAR_WEBP + 100),
      },
      body: criarBytesWebpTeste(),
    }),
    env,
  );
  assertEquals(resHeaderGrande.status, 413);

  const resCorpoGrande = await processarRequisicaoMidiaPerfil(
    new Request(`https://serving.arestaclimb.com${ROTA_ENVIAR_AVATAR_MIDIA_PERFIL}`, {
      method: "PUT",
      headers: { Authorization: "Bearer jwt-tonico" },
      body: criarBytesWebpTeste(LIMITE_BYTES_AVATAR_WEBP),
    }),
    env,
  );
  assertEquals(resCorpoGrande.status, 413);

  const webpValido = criarBytesWebpTeste(32);
  const resOk = await processarRequisicaoMidiaPerfil(
    new Request(`https://serving.arestaclimb.com${ROTA_ENVIAR_AVATAR_MIDIA_PERFIL}`, {
      method: "PUT",
      headers: { Authorization: "Bearer jwt-tonico" },
      body: webpValido,
    }),
    env,
  );
  assertEquals(resOk.status, 200);
  assertEquals(resOk.headers.get("X-Robots-Tag"), "noindex, nofollow");
  const corpo = await resOk.json();
  assertEquals(corpo.autor_id_publico, "hv7YWgTBQGyWOX");
  assertEquals(corpo.tamanho_bytes, webpValido.byteLength);
  assertMatch(corpo.sha256, /^[0-9a-f]{64}$/);
  assertEquals(
    corpo.avatar_url,
    `https://serving.arestaclimb.com/perfil/hv7YWgTBQGyWOX/avatar.webp?v=${corpo.sha256}`,
  );

  const salvo = bucket.obterRegistro("perfil/hv7YWgTBQGyWOX/avatar.webp");
  assertEquals(salvo?.bytes.byteLength, webpValido.byteLength);
  assertEquals(salvo?.httpMetadata?.contentType, "image/webp");
});

Deno.test("servico_midia_perfil_r2: DELETE limpa todos os arquivos da pasta do titular e relata falhas R2 ao Sentry", async () => {
  const bucket = new BucketR2MidiaFake();
  await bucket.put("perfil/hv7YWgTBQGyWOX/avatar.webp", criarBytesWebpTeste());
  await bucket.put("perfil/hv7YWgTBQGyWOX/extra.webp", criarBytesWebpTeste());
  await bucket.put("perfil/OUTRO123456789/avatar.webp", criarBytesWebpTeste());

  const verificador = new VerificadorPerfilSupabaseFake();
  verificador.registrarSessao("jwt-tonico", "hv7YWgTBQGyWOX");
  const relatorSentry = new RelatorSentryFake();

  const resDelete = await processarRequisicaoMidiaPerfil(
    new Request(`https://serving.arestaclimb.com${ROTA_REMOVER_MIDIA_PERFIL}`, {
      method: "DELETE",
      headers: { Authorization: "Bearer jwt-tonico" },
    }),
    { SERVING_BUCKET: bucket, verificadorPerfil: verificador, relatorSentry },
  );
  assertEquals(resDelete.status, 200);
  const corpoDel = await resDelete.json();
  assertEquals(corpoDel.autor_id_publico, "hv7YWgTBQGyWOX");
  assertEquals(corpoDel.arquivos_removidos, 2);
  assertEquals((await bucket.list({ prefix: "perfil/hv7YWgTBQGyWOX/" })).objects.length, 0);
  assertEquals((await bucket.list({ prefix: "perfil/OUTRO123456789/" })).objects.length, 1);

  const resDeleteVazio = await processarRequisicaoMidiaPerfil(
    new Request(`https://serving.arestaclimb.com${ROTA_REMOVER_MIDIA_PERFIL}`, {
      method: "DELETE",
      headers: { Authorization: "Bearer jwt-tonico" },
    }),
    { SERVING_BUCKET: bucket, verificadorPerfil: verificador, relatorSentry },
  );
  assertEquals((await resDeleteVazio.json()).arquivos_removidos, 0);

  bucket.erroSimulado = new Error("Falha catastrófica R2");
  const resErro = await processarRequisicaoMidiaPerfil(
    new Request(`https://serving.arestaclimb.com${ROTA_REMOVER_MIDIA_PERFIL}`, {
      method: "DELETE",
      headers: { Authorization: "Bearer jwt-tonico" },
    }),
    {
      SERVING_BUCKET: bucket,
      verificadorPerfil: verificador,
      SENTRY_DSN: "https://public@sentry.example.com/1",
      relatorSentry,
    },
  );
  assertEquals(resErro.status, 502);
  assertEquals(relatorSentry.eventos.length, 1);
});

Deno.test("VerificadorPerfilSupabaseHttp: consulta PostgREST real em micro-servidor local sob RLS", async () => {
  const ac = new AbortController();
  const servidor = Deno.serve(
    { port: 0, hostname: "127.0.0.1", signal: ac.signal, onListen: () => {} },
    (req) => {
      const auth = req.headers.get("Authorization");
      const apikey = req.headers.get("apikey");
      if (apikey !== "sb_publishable_teste") {
        return new Response("apikey invalida", { status: 401 });
      }
      if (auth === "Bearer jwt-ok") {
        return new Response(
          JSON.stringify([{ autor_id_publico: "hv7YWgTBQGyWOX" }]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (auth === "Bearer jwt-sem-perfil") {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (auth === "Bearer jwt-uid-corrompido") {
        return new Response(
          JSON.stringify([{ autor_id_publico: "invalido" }]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("nao autorizado", { status: 401 });
    },
  );

  try {
    const baseUrl = `http://127.0.0.1:${servidor.addr.port}`;
    const verificador = new VerificadorPerfilSupabaseHttp(baseUrl, "sb_publishable_teste");

    assertEquals(
      await verificador.resolverAutorIdPublicoAutenticado("jwt-ok"),
      "hv7YWgTBQGyWOX",
    );
    assertEquals(await verificador.resolverAutorIdPublicoAutenticado("jwt-sem-perfil"), null);
    assertEquals(await verificador.resolverAutorIdPublicoAutenticado("jwt-uid-corrompido"), null);
    assertEquals(await verificador.resolverAutorIdPublicoAutenticado("jwt-expirado"), null);

    const bucket = new BucketR2MidiaFake();
    const resViaHttpPadrao = await processarRequisicaoMidiaPerfil(
      new Request(`https://serving.arestaclimb.com${ROTA_REMOVER_MIDIA_PERFIL}`, {
        method: "DELETE",
        headers: { Authorization: "Bearer jwt-ok" },
      }),
      {
        SERVING_BUCKET: bucket,
        SUPABASE_URL: baseUrl,
        SUPABASE_PUBLISHABLE_KEY: "sb_publishable_teste",
      },
    );
    assertEquals(resViaHttpPadrao.status, 200);
  } finally {
    ac.abort();
    await servidor.finished;
  }
});
