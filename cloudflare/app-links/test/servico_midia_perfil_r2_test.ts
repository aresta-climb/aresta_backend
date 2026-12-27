// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  assertEquals,
  assertMatch,
  assertRejects,
} from "@std/assert";
import {
  CODIGO_ERRO_CONTA_EXCLUSAO_AGENDADA,
  LIMITE_BYTES_AVATAR_WEBP,
} from "../../../aresta_api/openapi/generated/ts/identidade_perfil.ts";
import {
  ROTA_ENVIAR_AVATAR_MIDIA_PERFIL,
  ROTA_REMOVER_MIDIA_PERFIL,
} from "../../../aresta_api/openapi/generated/ts/midia_perfil.ts";
import { RelatorSentryFake } from "../../../supabase/functions/compartilhado/relator_sentry_fake.ts";
import {
  VerificadorPerfilSupabaseHttp,
  ehRotaMidiaPerfil,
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

Deno.test("servico_midia_perfil_r2: ehRotaMidiaPerfil reconhece apenas rotas autenticadas do titular e rejeita caminhos admin", () => {
  assertEquals(ehRotaMidiaPerfil(ROTA_ENVIAR_AVATAR_MIDIA_PERFIL), true);
  assertEquals(ehRotaMidiaPerfil(ROTA_REMOVER_MIDIA_PERFIL), true);
  assertEquals(ehRotaMidiaPerfil("/api/v1/admin/perfil/saude"), false);
  assertEquals(ehRotaMidiaPerfil("/api/v1/admin/perfil/hv7YWgTBQGyWOX/midia"), false);
  assertEquals(ehRotaMidiaPerfil("/health"), false);
});

Deno.test("servico_midia_perfil_r2: responde preflight OPTIONS com 204 e cabeçalhos CORS", async () => {
  const res = await processarRequisicaoMidiaPerfil(
    new Request(`https://serving.arestaclimb.com${ROTA_ENVIAR_AVATAR_MIDIA_PERFIL}`, {
      method: "OPTIONS",
    }),
    {},
  );
  assertEquals(res.status, 204);
  assertEquals(res.headers.get("Access-Control-Allow-Methods"), "PUT, DELETE, OPTIONS");
});

Deno.test("servico_midia_perfil_r2: rejeita métodos HTTP inválidos com 405 e Allow apropriado", async () => {
  const resUpload = await processarRequisicaoMidiaPerfil(
    new Request(`https://serving.arestaclimb.com${ROTA_ENVIAR_AVATAR_MIDIA_PERFIL}`, {
      method: "POST",
    }),
    {},
  );
  assertEquals(resUpload.status, 405);
  assertEquals(resUpload.headers.get("Allow"), "PUT, OPTIONS");

  const resRemover = await processarRequisicaoMidiaPerfil(
    new Request(`https://serving.arestaclimb.com${ROTA_REMOVER_MIDIA_PERFIL}`, {
      method: "PUT",
    }),
    {},
  );
  assertEquals(resRemover.status, 405);
  assertEquals(resRemover.headers.get("Allow"), "DELETE, OPTIONS");
});

Deno.test("servico_midia_perfil_r2: retorna 503 e reporta ao Sentry quando binding SERVING_BUCKET não está configurado na rota do usuário", async () => {
  const verificador = new VerificadorPerfilSupabaseFake();
  verificador.registrarSessao("jwt-valido", "hv7YWgTBQGyWOX");
  const relatorSentry = new RelatorSentryFake();

  const res = await processarRequisicaoMidiaPerfil(
    new Request(`https://serving.arestaclimb.com${ROTA_ENVIAR_AVATAR_MIDIA_PERFIL}`, {
      method: "PUT",
      headers: { Authorization: "Bearer jwt-valido" },
      body: criarBytesWebpTeste(),
    }),
    {
      verificadorPerfil: verificador,
      SENTRY_DSN: "https://public@sentry.example.com/1",
      relatorSentry,
    },
  );

  assertEquals(res.status, 503);
  assertEquals(relatorSentry.eventos.length, 1);
  assertEquals(relatorSentry.eventos[0].nivel, "fatal");
  assertEquals(relatorSentry.eventos[0].tags.etapa, "binding_r2_ausente");
});

Deno.test("servico_midia_perfil_r2: retorna 401 quando JWT está ausente ou sessão não autorizada", async () => {
  const bucket = new BucketR2MidiaFake();
  const verificador = new VerificadorPerfilSupabaseFake();

  const resSemAuth = await processarRequisicaoMidiaPerfil(
    new Request(`https://serving.arestaclimb.com${ROTA_ENVIAR_AVATAR_MIDIA_PERFIL}`, {
      method: "PUT",
      body: criarBytesWebpTeste(),
    }),
    { SERVING_BUCKET: bucket, verificadorPerfil: verificador },
  );
  assertEquals(resSemAuth.status, 401);

  const resTokenDesconhecido = await processarRequisicaoMidiaPerfil(
    new Request(`https://serving.arestaclimb.com${ROTA_ENVIAR_AVATAR_MIDIA_PERFIL}`, {
      method: "PUT",
      headers: { Authorization: "Bearer jwt-desconhecido" },
      body: criarBytesWebpTeste(),
    }),
    { SERVING_BUCKET: bucket, verificadorPerfil: verificador },
  );
  assertEquals(resTokenDesconhecido.status, 401);
});

Deno.test("servico_midia_perfil_r2: bloqueia PUT e DELETE do usuário em carência com 403 CONTA_EXCLUSAO_AGENDADA", async () => {
  const bucket = new BucketR2MidiaFake();
  const verificador = new VerificadorPerfilSupabaseFake();
  verificador.registrarSessao(
    "jwt-carencia",
    "CARENCIA123456",
    "2026-12-31T00:00:00.000Z",
  );

  const resPut = await processarRequisicaoMidiaPerfil(
    new Request(`https://serving.arestaclimb.com${ROTA_ENVIAR_AVATAR_MIDIA_PERFIL}`, {
      method: "PUT",
      headers: { Authorization: "Bearer jwt-carencia" },
      body: criarBytesWebpTeste(),
    }),
    { SERVING_BUCKET: bucket, verificadorPerfil: verificador },
  );
  assertEquals(resPut.status, 403);
  assertEquals((await resPut.json()).erro, CODIGO_ERRO_CONTA_EXCLUSAO_AGENDADA);

  const resDel = await processarRequisicaoMidiaPerfil(
    new Request(`https://serving.arestaclimb.com${ROTA_REMOVER_MIDIA_PERFIL}`, {
      method: "DELETE",
      headers: { Authorization: "Bearer jwt-carencia" },
    }),
    { SERVING_BUCKET: bucket, verificadorPerfil: verificador },
  );
  assertEquals(resDel.status, 403);
  assertEquals((await resDel.json()).erro, CODIGO_ERRO_CONTA_EXCLUSAO_AGENDADA);
});

Deno.test("servico_midia_perfil_r2: rejeita payload vazio, formato não-WebP e arquivos acima de 512 KB no PUT", async () => {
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
});

Deno.test("servico_midia_perfil_r2: grava avatar WebP válido no R2 e retorna URL pública com digest SHA-256", async () => {
  const bucket = new BucketR2MidiaFake();
  const verificador = new VerificadorPerfilSupabaseFake();
  verificador.registrarSessao("jwt-tonico", "hv7YWgTBQGyWOX");

  const webpValido = criarBytesWebpTeste(32);
  const res = await processarRequisicaoMidiaPerfil(
    new Request(`https://serving.arestaclimb.com${ROTA_ENVIAR_AVATAR_MIDIA_PERFIL}`, {
      method: "PUT",
      headers: { Authorization: "Bearer jwt-tonico" },
      body: webpValido,
    }),
    { SERVING_BUCKET: bucket, verificadorPerfil: verificador },
  );

  assertEquals(res.status, 200);
  assertEquals(res.headers.get("X-Robots-Tag"), "noindex, nofollow");
  const corpo = await res.json();
  assertEquals(corpo.autor_id_publico, "hv7YWgTBQGyWOX");
  assertEquals(corpo.tamanho_bytes, webpValido.byteLength);
  assertMatch(corpo.sha256, /^[0-9a-f]{64}$/);
  assertEquals(
    corpo.avatar_url,
    `https://serving.arestaclimb.com/perfil/hv7YWgTBQGyWOX/avatar.webp?v=${corpo.sha256}`,
  );
  assertEquals(
    bucket.obterRegistro("perfil/hv7YWgTBQGyWOX/avatar.webp")?.httpMetadata?.contentType,
    "image/webp",
  );
});

Deno.test("servico_midia_perfil_r2: DELETE do usuário pagina R2 removendo pasta inteira e preservando outros perfis", async () => {
  const bucket = new BucketR2MidiaFake();
  bucket.tamanhoPaginaListagem = 2;
  await bucket.put("perfil/hv7YWgTBQGyWOX/a.webp", criarBytesWebpTeste());
  await bucket.put("perfil/hv7YWgTBQGyWOX/b.webp", criarBytesWebpTeste());
  await bucket.put("perfil/hv7YWgTBQGyWOX/c.webp", criarBytesWebpTeste());
  await bucket.put("perfil/OUTRO123456789/avatar.webp", criarBytesWebpTeste());

  const verificador = new VerificadorPerfilSupabaseFake();
  verificador.registrarSessao("jwt-tonico", "hv7YWgTBQGyWOX");

  const res = await processarRequisicaoMidiaPerfil(
    new Request(`https://serving.arestaclimb.com${ROTA_REMOVER_MIDIA_PERFIL}`, {
      method: "DELETE",
      headers: { Authorization: "Bearer jwt-tonico" },
    }),
    { SERVING_BUCKET: bucket, verificadorPerfil: verificador },
  );

  assertEquals(res.status, 200);
  assertEquals(await res.json(), {
    autor_id_publico: "hv7YWgTBQGyWOX",
    arquivos_removidos: 3,
  });
  assertEquals((await bucket.list({ prefix: "perfil/hv7YWgTBQGyWOX/" })).objects.length, 0);
  assertEquals((await bucket.list({ prefix: "perfil/OUTRO123456789/" })).objects.length, 1);

  const resVazio = await processarRequisicaoMidiaPerfil(
    new Request(`https://serving.arestaclimb.com${ROTA_REMOVER_MIDIA_PERFIL}`, {
      method: "DELETE",
      headers: { Authorization: "Bearer jwt-tonico" },
    }),
    { SERVING_BUCKET: bucket, verificadorPerfil: verificador },
  );
  assertEquals((await resVazio.json()).arquivos_removidos, 0);
});

Deno.test("servico_midia_perfil_r2: retorna 502 e relata ao Sentry quando bucket R2 falha na rota do usuário", async () => {
  const bucket = new BucketR2MidiaFake();
  bucket.erroSimulado = new Error("Falha catastrófica R2");
  const verificador = new VerificadorPerfilSupabaseFake();
  verificador.registrarSessao("jwt-tonico", "hv7YWgTBQGyWOX");
  const relatorSentry = new RelatorSentryFake();

  const res = await processarRequisicaoMidiaPerfil(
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

  assertEquals(res.status, 502);
  assertEquals(relatorSentry.eventos.length, 1);
});

Deno.test("VerificadorPerfilSupabaseHttp: distingue ativo, exclusao_agendada e nao_autorizado via PostgREST real", async () => {
  const ac = new AbortController();
  const servidor = Deno.serve(
    { port: 0, hostname: "127.0.0.1", signal: ac.signal, onListen: () => {} },
    (req) => {
      const auth = req.headers.get("Authorization");
      const apikey = req.headers.get("apikey");
      const url = new URL(req.url);
      if (apikey !== "sb_publishable_teste") {
        return new Response("apikey invalida", { status: 401 });
      }
      if (url.searchParams.get("select") !== "autor_id_publico,exclusao_agendada_em") {
        return new Response("select inesperado", { status: 400 });
      }
      if (auth === "Bearer jwt-ok") {
        return new Response(
          JSON.stringify([{ autor_id_publico: "hv7YWgTBQGyWOX", exclusao_agendada_em: null }]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (auth === "Bearer jwt-carencia") {
        return new Response(
          JSON.stringify([{
            autor_id_publico: "CARENCIA123456",
            exclusao_agendada_em: "2026-12-31T04:15:00+00:00",
          }]),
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
          JSON.stringify([{ autor_id_publico: "invalido", exclusao_agendada_em: null }]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("nao autorizado", { status: 401 });
    },
  );

  try {
    const baseUrl = `http://127.0.0.1:${servidor.addr.port}`;
    const verificador = new VerificadorPerfilSupabaseHttp(baseUrl, "sb_publishable_teste");

    assertEquals(await verificador.verificarPerfilAutenticado("jwt-ok"), {
      status: "ativo",
      autorIdPublico: "hv7YWgTBQGyWOX",
    });
    assertEquals(await verificador.verificarPerfilAutenticado("jwt-carencia"), {
      status: "exclusao_agendada",
      autorIdPublico: "CARENCIA123456",
      exclusaoAgendadaEm: "2026-12-31T04:15:00+00:00",
    });
    assertEquals(await verificador.verificarPerfilAutenticado("jwt-sem-perfil"), {
      status: "nao_autorizado",
    });
    assertEquals(await verificador.verificarPerfilAutenticado("jwt-uid-corrompido"), {
      status: "nao_autorizado",
    });
    assertEquals(await verificador.verificarPerfilAutenticado("jwt-expirado"), {
      status: "nao_autorizado",
    });

    const resViaHttp = await processarRequisicaoMidiaPerfil(
      new Request(`https://serving.arestaclimb.com${ROTA_REMOVER_MIDIA_PERFIL}`, {
        method: "DELETE",
        headers: { Authorization: "Bearer jwt-ok" },
      }),
      {
        SERVING_BUCKET: new BucketR2MidiaFake(),
        SUPABASE_URL: baseUrl,
        SUPABASE_PUBLISHABLE_KEY: "sb_publishable_teste",
      },
    );
    assertEquals(resViaHttp.status, 200);
  } finally {
    ac.abort();
    await servidor.finished;
  }
});

Deno.test("VerificadorPerfilSupabaseHttp: propaga 5xx do PostgREST como 502 com relato Sentry e nunca 401", async () => {
  const ac = new AbortController();
  const servidor = Deno.serve(
    { port: 0, hostname: "127.0.0.1", signal: ac.signal, onListen: () => {} },
    () => new Response("indisponivel", { status: 503 }),
  );

  try {
    const baseUrl = `http://127.0.0.1:${servidor.addr.port}`;
    const verificador = new VerificadorPerfilSupabaseHttp(baseUrl, "sb_publishable_teste");
    await assertRejects(
      () => verificador.verificarPerfilAutenticado("jwt-503"),
      Error,
      "503",
    );

    const relatorSentry = new RelatorSentryFake();
    const res = await processarRequisicaoMidiaPerfil(
      new Request(`https://serving.arestaclimb.com${ROTA_ENVIAR_AVATAR_MIDIA_PERFIL}`, {
        method: "PUT",
        headers: { Authorization: "Bearer jwt-503" },
        body: criarBytesWebpTeste(),
      }),
      {
        SERVING_BUCKET: new BucketR2MidiaFake(),
        SUPABASE_URL: baseUrl,
        SUPABASE_PUBLISHABLE_KEY: "sb_publishable_teste",
        SENTRY_DSN: "https://public@sentry.example.com/1",
        relatorSentry,
      },
    );
    assertEquals(res.status, 502);
    assertEquals(relatorSentry.eventos.length, 1);
  } finally {
    ac.abort();
    await servidor.finished;
  }
});
