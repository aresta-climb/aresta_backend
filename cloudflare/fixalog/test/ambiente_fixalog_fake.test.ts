// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  assertEquals,
  assertRejects,
} from "@std/assert";
import {
  AmbienteFixalogFake,
  construirMp4ComAtomosStssTeste,
  construirTokensAssinadosTeste,
  converterP1363ParaAsn1DerTeste,
} from "./ambiente_fixalog_fake.ts";

Deno.test("AmbienteFixalogFake: persiste e consulta chaves, laudos e versões no D1 em memória", async () => {
  const env = new AmbienteFixalogFake();

  await env.DB.prepare(
    "INSERT INTO chaves_usuario_fixalog VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      "fp_123",
      "usr_1",
      "PEM_PUB",
      "PEM_X509",
      "jwt_oidc",
      "google",
      "Renato",
      "FEMERJ",
      "2026-11-08T00:00:00Z",
    )
    .run();

  const chave = await env.DB.prepare(
    "SELECT * FROM chaves_usuario_fixalog WHERE fingerprint_sha256 = ?",
  )
    .bind("fp_123")
    .first<{ nome_declarado: string }>();
  assertEquals(chave?.nome_declarado, "Renato");

  await env.DB.prepare(
    "INSERT INTO laudos_fixalog VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      "laudo_1",
      "usr_1",
      "MANUTENCAO",
      "manutencao_ferragens",
      "Via Aresta",
      null,
      -22.9,
      -43.1,
      1,
      "2026-11-08T00:00:00Z",
      "2026-11-08T00:00:00Z",
    )
    .run();

  await env.DB.prepare(
    "UPDATE laudos_fixalog SET titulo = ?, escalada_uid = ?, latitude = ?, longitude = ?, versao_atual = ?, atualizado_em = ? WHERE id_sessao = ?",
  )
    .bind(
      "Via Aresta v2",
      "esc_1",
      -22.95,
      -43.15,
      2,
      "2026-11-08T01:00:00Z",
      "laudo_1",
    )
    .run();

  const laudo = await env.DB.prepare(
    "SELECT * FROM laudos_fixalog WHERE id_sessao = ?",
  )
    .bind("laudo_1")
    .first<{ titulo: string; versao_atual: number }>();
  assertEquals(laudo?.titulo, "Via Aresta v2");
  assertEquals(laudo?.versao_atual, 2);

  const laudosUsuario = await env.DB.prepare(
    "SELECT * FROM laudos_fixalog WHERE user_id = ?",
  )
    .bind("usr_1")
    .all();
  assertEquals(laudosUsuario.results.length, 1);

  await env.DB.prepare(
    "INSERT INTO versoes_laudo_fixalog VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      "laudo_1",
      1,
      "laudos/laudo_1/v1.epub",
      1024,
      "hash_1",
      "fp_123",
      "Renato",
      "FEMERJ",
      "{}",
      "[]",
      "em_analise",
      null,
      "2026-11-08T00:00:00Z",
    )
    .run();

  await env.DB.prepare(
    "UPDATE versoes_laudo_fixalog SET verificacao_concluida = ?, verificacao_total = ? WHERE id_sessao = ? AND versao = ?",
  )
    .bind(2, 4, "laudo_1", 1)
    .run();

  await env.DB.prepare(
    "UPDATE versoes_laudo_fixalog SET status_moderacao = ?, motivo_moderacao = ?, verificacao_concluida = ?, verificacao_total = ? WHERE id_sessao = ? AND versao = ?",
  )
    .bind("ativo", null, 4, 4, "laudo_1", 1)
    .run();

  const versao = await env.DB.prepare(
    "SELECT * FROM versoes_laudo_fixalog WHERE id_sessao = ? AND versao = ?",
  )
    .bind("laudo_1", 1)
    .first<{
      status_moderacao: string;
      verificacao_concluida: number;
      verificacao_total: number;
    }>();
  assertEquals(versao?.status_moderacao, "ativo");
  assertEquals(versao?.verificacao_concluida, 4);
  assertEquals(versao?.verificacao_total, 4);

  const versaoPorHash = await env.DB.prepare(
    "SELECT * FROM versoes_laudo_fixalog WHERE id_sessao = ? AND hash_epub_sha256 = ?",
  )
    .bind("laudo_1", "HASH_1")
    .first<{ versao: number }>();
  assertEquals(versaoPorHash?.versao, 1);

  const todasVersoes = await env.DB.prepare(
    "SELECT * FROM versoes_laudo_fixalog WHERE id_sessao = ?",
  )
    .bind("laudo_1")
    .all();
  assertEquals(todasVersoes.results.length, 1);

  const versoesEmAnalise = await env.DB.prepare(
    "SELECT * FROM versoes_laudo_fixalog WHERE status_moderacao = 'em_analise'",
  ).all();
  assertEquals(versoesEmAnalise.results.length, 0);

  const contagem = await env.DB.prepare(
    "SELECT COUNT(DISTINCT id_sessao) AS total FROM versoes_laudo_fixalog WHERE fingerprint_chave = ?",
  )
    .bind("fp_123")
    .first<{ total: number }>();
  assertEquals(contagem?.total, 1);

  env.DB.deveFalhar = true;
  await assertRejects(() =>
    env.DB.prepare("SELECT * FROM laudos_fixalog WHERE id_sessao = ?")
      .bind("laudo_1")
      .all()
  );
  await assertRejects(() =>
    env.DB.prepare("UPDATE laudos_fixalog SET titulo = ? WHERE id_sessao = ?")
      .bind("x", "laudo_1")
      .run()
  );
});

Deno.test("AmbienteFixalogFake: R2 suporta leitura integral e parcial (Byte-Range), listagem, exclusão, Workers AI e fila background", async () => {
  const env = new AmbienteFixalogFake();
  const bytes = new Uint8Array([10, 20, 30, 40, 50, 60]);
  await env.LAUDOS_BUCKET.put("laudos/id/v1.epub", bytes);
  await env.LAUDOS_BUCKET.put("staging/id/hash/chunk_0", new Uint8Array([1, 2]));
  await env.LAUDOS_BUCKET.put("staging/id/hash/chunk_1", new Uint8Array([3, 4]));

  assertEquals(await env.LAUDOS_BUCKET.get("inexistente"), null);

  env.LAUDOS_BUCKET.definirDataUpload(
    "staging/id/hash/chunk_0",
    new Date("2026-10-01T00:00:00Z"),
  );
  const listados = await env.LAUDOS_BUCKET.list({ prefix: "staging/id/hash/" });
  assertEquals(listados.objects.length, 2);
  assertEquals(
    listados.objects[0].uploaded?.toISOString(),
    "2026-10-01T00:00:00.000Z",
  );

  await env.LAUDOS_BUCKET.delete(["staging/id/hash/chunk_0", "staging/id/hash/chunk_1"]);
  const aposDelete = await env.LAUDOS_BUCKET.list({ prefix: "staging/id/hash/" });
  assertEquals(aposDelete.objects.length, 0);

  const parcial = await env.LAUDOS_BUCKET.get("laudos/id/v1.epub", {
    range: { offset: 2, length: 3 },
  });
  assertEquals(parcial?.size, 6);
  const fatia = new Uint8Array(await parcial!.arrayBuffer());
  assertEquals(Array.from(fatia), [30, 40, 50]);

  env.AI.respostasConfiguradas.push("UNSAFE\nS12");
  const r1 = await env.AI.run("@cf/meta/llama-3.2-11b-vision-instruct", {});
  const r2 = await env.AI.run("@cf/meta/llama-3.2-11b-vision-instruct", {});
  assertEquals(r1.response, "UNSAFE\nS12");
  assertEquals(r2.response, "SAFE");

  env.AI.deveFalhar = true;
  await assertRejects(() =>
    env.AI.run("@cf/meta/llama-3.2-11b-vision-instruct", {})
  );
  env.AI.deveFalhar = false;

  let concluido = false;
  env.contexto.waitUntil(
    Promise.resolve().then(() => {
      concluido = true;
    }),
  );
  await env.aguardarTarefasBackground();
  assertEquals(concluido, true);

  await env.cacheBorda.put(
    "https://fixalog.app/v/id",
    new Response("HTML", { status: 200, headers: { "X-Teste": "1" } }),
  );
  const hit = await env.cacheBorda.match("https://fixalog.app/v/id");
  assertEquals(await hit?.text(), "HTML");
  assertEquals(env.cacheBorda.leiturasHit, 1);
  assertEquals(await env.cacheBorda.delete("https://fixalog.app/v/id"), true);
  assertEquals(await env.cacheBorda.match("https://fixalog.app/v/id"), undefined);
});

Deno.test("AmbienteFixalogFake: serve JWKS reais, autentica /auth/v1/user e gera tokens ECDSA/RS256 determinísticos", async () => {
  const env = new AmbienteFixalogFake();
  const tokens = await construirTokensAssinadosTeste({
    userId: "usr_fake_crypto",
    email: "fake@arestaclimb.com",
    provedor: "google",
    env,
  });

  const resJwksGoogle = await env.fetchExterno(
    "https://www.googleapis.com/oauth2/v3/certs",
  );
  assertEquals(resJwksGoogle.status, 200);
  const jsonGoogle = await resJwksGoogle.json();
  assertEquals(jsonGoogle.keys.length, 1);

  const resJwksApple = await env.fetchExterno(
    "https://appleid.apple.com/auth/keys",
  );
  assertEquals(resJwksApple.status, 200);

  const resJwksAppCheck = await env.fetchExterno(
    "https://firebaseappcheck.googleapis.com/v1/jwks",
  );
  assertEquals(resJwksAppCheck.status, 200);

  const resUserOk = await env.fetchExterno(
    `${env.SUPABASE_URL}/auth/v1/user`,
    {
      headers: {
        apikey: env.SUPABASE_PUBLISHABLE_KEY!,
        Authorization: `Bearer ${tokens.jwtSupabase}`,
      },
    },
  );
  assertEquals(resUserOk.status, 200);
  assertEquals((await resUserOk.json()).id, "usr_fake_crypto");

  const resUser401 = await env.fetchExterno(
    `${env.SUPABASE_URL}/auth/v1/user`,
    {
      headers: {
        apikey: env.SUPABASE_PUBLISHABLE_KEY!,
        Authorization: "Bearer token_forjado",
      },
    },
  );
  assertEquals(resUser401.status, 401);

  const der = converterP1363ParaAsn1DerTeste(new Uint8Array(64).fill(0x80));
  assertEquals(der[0], 0x30);
  const sigB64 = await tokens.assinarSignedInfoXml("<SignedInfo/>", "der");
  assertEquals(sigB64.length > 20, true);

  const resAlerta = await env.fetchExterno(env.ALERTA_URL, { method: "POST" });
  assertEquals(resAlerta.status, 200);
  env.statusWebhookAlerta = 502;
  const resAlertaFalha = await env.fetchExterno(env.ALERTA_URL, { method: "POST" });
  assertEquals(resAlertaFalha.status, 502);
  env.erroRedeWebhookAlerta = true;
  await assertRejects(
    () => env.fetchExterno(env.ALERTA_URL, { method: "POST" }),
    Error,
    "Falha de rede simulada",
  );
  env.erroRedeWebhookAlerta = false;
  env.statusWebhookAlerta = 200;

  const resSentry = await env.fetchExterno(
    "https://o1.ingest.us.sentry.io/api/4512313384239104/envelope/",
    { method: "POST" },
  );
  assertEquals(resSentry.status, 200);

  await assertRejects(
    () => env.fetchExterno("https://desconhecido.invalido/rota"),
    Error,
    "URL não registrada no fake",
  );

  const mp4 = construirMp4ComAtomosStssTeste([1, 301]);
  assertEquals(mp4.byteLength > 256, true);
});
