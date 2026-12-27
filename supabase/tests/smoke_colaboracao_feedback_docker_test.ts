// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0
//
// Smoke Test Docker de Colaboração (`git-proxy` + `create-pr`) e Feedback (`app-feedback`)
// Executa contra a instância real do Supabase CLI (PostgreSQL + PostgREST + GoTrue + Storage
// com 100% das migrations aplicadas), interceptando apenas a fronteira externa do GitHub.

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { createClient } from "@supabase/supabase-js";
import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  SignJWT,
} from "jose";
import { ROTA_TROCAR_TOKEN_AUTH } from "../../aresta_api/openapi/generated/ts/perfil.ts";
import {
  ControladorRateLimit,
  handleRequest,
} from "../functions/app-feedback/handler.ts";
import { RelatorSentryFake } from "../functions/compartilhado/relator_sentry_fake.ts";
import { processarRequisicaoCreatePr } from "../functions/create-pr/index.ts";
import { processarRequisicaoGitProxy } from "../functions/git-proxy/index.ts";

const ROTA_ADMIN_CRIAR_USUARIO = "/auth/v1/admin/users";

// PNG mínimo válido (assinatura 89 50 4E 47 0D 0A 1A 0A + IHDR/IDAT/IEND 1x1)
const PNG_VALIDO_MINIMO = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

interface UsuarioSmokeDocker {
  id: string;
  email: string;
  accessToken: string;
}

function exigirEnv(nome: string): string {
  const valor = (Deno.env.get(nome) ?? "").trim();
  if (!valor) {
    throw new Error(`Variável de ambiente obrigatória ausente: ${nome}`);
  }
  return valor;
}

function criarPktLine(linhas: string[]): Uint8Array<ArrayBuffer> {
  const partes: string[] = [];
  for (const linha of linhas) {
    const tamanho = new TextEncoder().encode(linha).byteLength + 4;
    partes.push(`${tamanho.toString(16).padStart(4, "0")}${linha}`);
  }
  partes.push("0000");
  return new Uint8Array(new TextEncoder().encode(partes.join("")));
}

async function criarELogarUsuario(opcoes: {
  supabaseUrl: string;
  chavePublicavel: string;
  chaveSecreta: string;
  email: string;
  senha: string;
  appMetadata?: Record<string, unknown>;
}): Promise<UsuarioSmokeDocker> {
  const resCriar = await fetch(
    `${opcoes.supabaseUrl}${ROTA_ADMIN_CRIAR_USUARIO}`,
    {
      method: "POST",
      headers: {
        apikey: opcoes.chaveSecreta,
        Authorization: `Bearer ${opcoes.chaveSecreta}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: opcoes.email,
        password: opcoes.senha,
        email_confirm: true,
        ...(opcoes.appMetadata ? { app_metadata: opcoes.appMetadata } : {}),
      }),
    },
  );
  assertEquals(
    resCriar.status,
    200,
    `Falha ao criar usuário ${opcoes.email}: ${await resCriar.clone().text()}`,
  );
  const criado = (await resCriar.json()) as { id: string };

  const resLogin = await fetch(
    `${opcoes.supabaseUrl}${ROTA_TROCAR_TOKEN_AUTH}?grant_type=password`,
    {
      method: "POST",
      headers: {
        apikey: opcoes.chavePublicavel,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email: opcoes.email, password: opcoes.senha }),
    },
  );
  assertEquals(
    resLogin.status,
    200,
    `Falha ao autenticar usuário ${opcoes.email}: ${await resLogin.clone().text()}`,
  );
  const sessao = (await resLogin.json()) as { access_token: string };

  return {
    id: criado.id,
    email: opcoes.email,
    accessToken: sessao.access_token,
  };
}

async function removerUsuarioAdmin(
  supabaseUrl: string,
  chaveSecreta: string,
  userId: string,
): Promise<void> {
  const res = await fetch(
    `${supabaseUrl}${ROTA_ADMIN_CRIAR_USUARIO}/${userId}`,
    {
      method: "DELETE",
      headers: {
        apikey: chaveSecreta,
        Authorization: `Bearer ${chaveSecreta}`,
      },
    },
  );
  await res.body?.cancel();
}

Deno.test("smoke_colaboracao_feedback_docker: app-feedback valida idempotencia 23505, diagnosticos RLS, Storage feedback_anexos e assinatura PNG", async () => {
  const supabaseUrl = exigirEnv("SUPABASE_URL");
  const chavePublicavel = exigirEnv("SUPABASE_PUBLISHABLE_KEY");
  const chaveSecreta = exigirEnv("SUPABASE_SECRET_KEY");

  const supabaseAdmin = createClient(supabaseUrl, chaveSecreta, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwkPublica = await exportJWK(publicKey);
  jwkPublica.kid = "kid-smoke-docker-feedback";
  jwkPublica.alg = "RS256";
  jwkPublica.use = "sig";
  const jwksLocal = createLocalJWKSet({ keys: [jwkPublica] });

  const tokenAppCheck = await new SignJWT({ sub: "app-smoke-docker" })
    .setProtectedHeader({ alg: "RS256", kid: "kid-smoke-docker-feedback" })
    .setIssuer("https://firebaseappcheck.googleapis.com/737982062809")
    .setAudience(["projects/737982062809", "projects/app-escalada-croquis"])
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);

  const sufixo = crypto.randomUUID().slice(0, 8);
  const feedbackId = crypto.randomUUID();
  const feedbackIdInvalido = crypto.randomUUID();
  const issuesCriadas: Array<{ url: string; titulo: string }> = [];
  const relatorSentry = new RelatorSentryFake();

  const fetchBorda: typeof fetch = (input, init) => {
    const url = typeof input === "string"
      ? input
      : (input instanceof URL ? input.toString() : input.url);
    if (url.startsWith("https://api.github.com/")) {
      const corpo = typeof init?.body === "string"
        ? JSON.parse(init.body) as { title?: string }
        : {};
      issuesCriadas.push({ url, titulo: corpo.title ?? "" });
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: 700 + issuesCriadas.length,
            number: 700 + issuesCriadas.length,
            html_url: `https://github.com/aresta-climb/aresta_app/issues/${700 + issuesCriadas.length}`,
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        ),
      );
    }
    return fetch(input, init);
  };

  let usuarioComum: UsuarioSmokeDocker | null = null;
  let membroEquipe: UsuarioSmokeDocker | null = null;

  try {
    usuarioComum = await criarELogarUsuario({
      supabaseUrl,
      chavePublicavel,
      chaveSecreta,
      email: `smoke-fb-comum-${sufixo}@teste.invalid`,
      senha: `SenhaSmoke!${sufixo}A1`,
    });
    membroEquipe = await criarELogarUsuario({
      supabaseUrl,
      chavePublicavel,
      chaveSecreta,
      email: `smoke-fb-equipe-${sufixo}@teste.invalid`,
      senha: `SenhaSmoke!${sufixo}B2`,
      appMetadata: { equipe_aresta: true },
    });

    const montarRequisicaoFeedback = (
      id: string,
      anexoBytes: Uint8Array<ArrayBuffer>,
      ipOrigem: string,
    ): Request => {
      const form = new FormData();
      form.append("description", "Relato real de smoke Docker");
      form.append(
        "metadata",
        JSON.stringify({
          feedbackId: id,
          tipo_feedback: "app",
          appVersion: "1.9.0-smoke",
          os: "Android",
          osVersion: "15",
          deviceModel: "Pixel 9 Smoke",
        }),
      );
      form.append(
        "screenshot",
        new File([anexoBytes], "screenshot.png", { type: "image/png" }),
      );
      return new Request("https://edge.local/functions/v1/app-feedback", {
        method: "POST",
        headers: {
          "X-Firebase-AppCheck": tokenAppCheck,
          "x-forwarded-for": ipOrigem,
        },
        body: form,
      });
    };

    const opcoesBase = {
      fetchFn: fetchBorda,
      jwksSet: jwksLocal,
      obterTokenGithub: () => Promise.resolve("ghs_smoke_docker_token"),
      rateLimiter: new ControladorRateLimit(),
      relatorSentry,
      supabaseKey: chaveSecreta,
      env: {
        SUPABASE_URL: supabaseUrl,
        FEEDBACK_PUBLIC_BASE_URL: "https://feedback.arestaclimb.com",
      },
    };

    // 1. Primeira submissão: grava processed_feedbacks, feedback_diagnosticos e Storage feedback_anexos
    const res1 = await handleRequest(
      montarRequisicaoFeedback(feedbackId, PNG_VALIDO_MINIMO, "10.0.0.10"),
      opcoesBase,
    );
    assertEquals(res1.status, 200, `Esperado 200 na 1ª submissão: ${await res1.clone().text()}`);
    assertEquals(issuesCriadas.length, 1);
    assertEquals(relatorSentry.eventos.length, 0);

    // Verifica linha real em processed_feedbacks
    const { data: linhaProc } = await supabaseAdmin
      .from("processed_feedbacks")
      .select("id")
      .eq("id", feedbackId)
      .maybeSingle();
    assertEquals(linhaProc?.id, feedbackId);

    // Verifica objeto real no bucket público feedback_anexos
    const resAnexo = await fetch(
      `${supabaseUrl}/storage/v1/object/public/feedback_anexos/${feedbackId}/screenshot.png`,
    );
    assertEquals(resAnexo.status, 200);
    const bytesBaixados = new Uint8Array(await resAnexo.arrayBuffer());
    assertEquals(bytesBaixados, PNG_VALIDO_MINIMO);

    // Verifica isolamento RLS em feedback_diagnosticos (usuário comum vê [], equipe vê 1 linha)
    const resRlsComum = await fetch(
      `${supabaseUrl}/rest/v1/feedback_diagnosticos?id=eq.${feedbackId}&select=id,device_model`,
      {
        headers: {
          apikey: chavePublicavel,
          Authorization: `Bearer ${usuarioComum.accessToken}`,
        },
      },
    );
    assertEquals(resRlsComum.status, 200);
    assertEquals(await resRlsComum.json(), []);

    const resRlsEquipe = await fetch(
      `${supabaseUrl}/rest/v1/feedback_diagnosticos?id=eq.${feedbackId}&select=id,device_model`,
      {
        headers: {
          apikey: chavePublicavel,
          Authorization: `Bearer ${membroEquipe.accessToken}`,
        },
      },
    );
    assertEquals(resRlsEquipe.status, 200);
    const linhasEquipe = (await resRlsEquipe.json()) as Array<{
      id: string;
      device_model: string;
    }>;
    assertEquals(linhasEquipe.length, 1);
    assertEquals(linhasEquipe[0].device_model, "Pixel 9 Smoke");

    // 2. Reenvio com o MESMO feedback_id: colisão PK 23505 real -> 200 idempotente sem duplicar issue
    const res2 = await handleRequest(
      montarRequisicaoFeedback(feedbackId, PNG_VALIDO_MINIMO, "10.0.0.11"),
      opcoesBase,
    );
    assertEquals(res2.status, 200);
    const corpo2 = (await res2.json()) as { success: boolean; message: string };
    assertEquals(corpo2.success, true);
    assertStringIncludes(corpo2.message, "Já processado");
    assertEquals(issuesCriadas.length, 1);

    // 3. Anexo com magic bytes inválidos -> rejeitado 400 antes de gravar processed_feedbacks ou Storage
    const resInvalido = await handleRequest(
      montarRequisicaoFeedback(
        feedbackIdInvalido,
        new Uint8Array(new TextEncoder().encode("<script>alert(1)</script>")),
        "10.0.0.12",
      ),
      opcoesBase,
    );
    assertEquals(resInvalido.status, 400);
    const { data: linhaNaoGravada } = await supabaseAdmin
      .from("processed_feedbacks")
      .select("id")
      .eq("id", feedbackIdInvalido)
      .maybeSingle();
    assertEquals(linhaNaoGravada, null);
  } finally {
    await supabaseAdmin.storage
      .from("feedback_anexos")
      .remove([`${feedbackId}/screenshot.png`]);
    await supabaseAdmin.from("feedback_diagnosticos").delete().eq("id", feedbackId);
    await supabaseAdmin.from("processed_feedbacks").delete().eq("id", feedbackId);
    if (usuarioComum) await removerUsuarioAdmin(supabaseUrl, chaveSecreta, usuarioComum.id);
    if (membroEquipe) await removerUsuarioAdmin(supabaseUrl, chaveSecreta, membroEquipe.id);
  }
});

Deno.test("smoke_colaboracao_feedback_docker: git-proxy e create-pr validam GoTrue JWT real, sugestoes_branches RLS e posse fail-closed", async () => {
  const supabaseUrl = exigirEnv("SUPABASE_URL");
  const chavePublicavel = exigirEnv("SUPABASE_PUBLISHABLE_KEY");
  const chaveSecreta = exigirEnv("SUPABASE_SECRET_KEY");

  const supabaseAdmin = createClient(supabaseUrl, chaveSecreta, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const sufixo = crypto.randomUUID().slice(0, 8);
  const nomeBranch = `sugestao-smoke-docker-${sufixo}`;
  const relatorSentry = new RelatorSentryFake();

  let autorA: UsuarioSmokeDocker | null = null;
  let autorB: UsuarioSmokeDocker | null = null;

  try {
    autorA = await criarELogarUsuario({
      supabaseUrl,
      chavePublicavel,
      chaveSecreta,
      email: `smoke-git-a-${sufixo}@teste.invalid`,
      senha: `SenhaSmoke!${sufixo}A1`,
    });
    autorB = await criarELogarUsuario({
      supabaseUrl,
      chavePublicavel,
      chaveSecreta,
      email: `smoke-git-b-${sufixo}@teste.invalid`,
      senha: `SenhaSmoke!${sufixo}B2`,
    });

    const respostaReceivePackOk = criarPktLine([
      "unpack ok\n",
      `ok refs/heads/${nomeBranch}\n`,
    ]);

    const contextoGitProxy = {
      clienteSupabase: supabaseAdmin,
      tokenBot: "ghs_smoke_docker_bot",
      verificarBranchExisteNoGithub: () => Promise.resolve(false),
      executarFetchGithub: (url: string) => {
        if (url.includes("/info/refs")) {
          return Promise.resolve(
            new Response("001f# service=git-receive-pack\n0000", {
              status: 200,
              headers: {
                "Content-Type": "application/x-git-receive-pack-advertisement",
              },
            }),
          );
        }
        return Promise.resolve(
          new Response(respostaReceivePackOk, {
            status: 200,
            headers: {
              "Content-Type": "application/x-git-receive-pack-result",
            },
          }),
        );
      },
      relatorSentry,
    };

    // 1. GET /info/refs?service=git-upload-pack com JWT GoTrue real -> 400
    const resUploadPack = await processarRequisicaoGitProxy(
      new Request("https://edge.local/git-proxy/info/refs?service=git-upload-pack", {
        method: "GET",
        headers: { Authorization: `Bearer ${autorA.accessToken}` },
      }),
      contextoGitProxy,
    );
    assertEquals(resUploadPack.status, 400);

    // 2. GET /info/refs?service=git-receive-pack com JWT GoTrue real -> 200
    const resReceiveRefs = await processarRequisicaoGitProxy(
      new Request("https://edge.local/git-proxy/info/refs?service=git-receive-pack", {
        method: "GET",
        headers: { Authorization: `Bearer ${autorA.accessToken}` },
      }),
      contextoGitProxy,
    );
    assertEquals(resReceiveRefs.status, 200);
    await resReceiveRefs.body?.cancel();

    // 3. POST /git-receive-pack criando branch -> grava em public.sugestoes_branches real
    const payloadCriacao = criarPktLine([
      `0000000000000000000000000000000000000000 1111111111111111111111111111111111111111 refs/heads/${nomeBranch}\0report-status\n`,
    ]);
    const resPushCriar = await processarRequisicaoGitProxy(
      new Request("https://edge.local/git-proxy/git-receive-pack", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${autorA.accessToken}`,
          "Content-Type": "application/x-git-receive-pack-request",
        },
        body: payloadCriacao as unknown as BodyInit,
      }),
      contextoGitProxy,
    );
    assertEquals(resPushCriar.status, 200);
    await resPushCriar.body?.cancel();

    // 4. Isolamento RLS real em public.sugestoes_branches: autorA vê 1 linha, autorB vê []
    const resRlsAutorA = await fetch(
      `${supabaseUrl}/rest/v1/sugestoes_branches?branch_name=eq.${nomeBranch}&select=branch_name,author_id`,
      {
        headers: {
          apikey: chavePublicavel,
          Authorization: `Bearer ${autorA.accessToken}`,
        },
      },
    );
    assertEquals(resRlsAutorA.status, 200);
    const linhasAutorA = (await resRlsAutorA.json()) as Array<{
      branch_name: string;
      author_id: string;
    }>;
    assertEquals(linhasAutorA.length, 1);
    assertEquals(linhasAutorA[0].author_id, autorA.id);

    const resRlsAutorB = await fetch(
      `${supabaseUrl}/rest/v1/sugestoes_branches?branch_name=eq.${nomeBranch}&select=branch_name,author_id`,
      {
        headers: {
          apikey: chavePublicavel,
          Authorization: `Bearer ${autorB.accessToken}`,
        },
      },
    );
    assertEquals(resRlsAutorB.status, 200);
    assertEquals(await resRlsAutorB.json(), []);

    // 5. autorB tenta atualizar branch de autorA via git-proxy -> 403 fail-closed
    const payloadAtualizacao = criarPktLine([
      `1111111111111111111111111111111111111111 2222222222222222222222222222222222222222 refs/heads/${nomeBranch}\0report-status\n`,
    ]);
    const resPushInvasor = await processarRequisicaoGitProxy(
      new Request("https://edge.local/git-proxy/git-receive-pack", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${autorB.accessToken}`,
          "Content-Type": "application/x-git-receive-pack-request",
        },
        body: payloadAtualizacao as unknown as BodyInit,
      }),
      contextoGitProxy,
    );
    assertEquals(resPushInvasor.status, 403);

    // 6. create-pr: autorB tenta abrir PR para branch de autorA -> 403 fail-closed antes do GitHub
    let chamadasCriarPr = 0;
    const contextoCreatePr = {
      clienteSupabase: supabaseAdmin,
      obterArquivosModificadosBranch: () =>
        Promise.resolve(["database/br_mg_smoke/croqui.yaml"]),
      excluirBranchRemota: () => Promise.resolve(true),
      criarPullRequestGithub: () => {
        chamadasCriarPr++;
        return Promise.resolve({
          numeroPr: 888,
          urlPr: "https://github.com/aresta-climb/aresta_db/pull/888",
        });
      },
      relatorSentry,
    };

    const resPrInvasor = await processarRequisicaoCreatePr(
      new Request("https://edge.local/create-pr", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${autorB.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          branch: nomeBranch,
          title: "Tentativa indevida",
          description: "Deve ser bloqueada antes do GitHub",
        }),
      }),
      contextoCreatePr,
    );
    assertEquals(resPrInvasor.status, 403);
    assertEquals(chamadasCriarPr, 0);

    // 7. create-pr: autorA abre PR -> 200 e persiste pr_number/pr_url no Postgres real
    const resPrAutorA = await processarRequisicaoCreatePr(
      new Request("https://edge.local/create-pr", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${autorA.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          branch: nomeBranch,
          title: "Sugestão Smoke Docker",
          description: "Teste end-to-end contra Postgres real",
        }),
      }),
      contextoCreatePr,
    );
    assertEquals(resPrAutorA.status, 200);
    const prCriado = (await resPrAutorA.json()) as { numero_pr: number; url_pr: string };
    assertEquals(prCriado.numero_pr, 888);
    assertEquals(chamadasCriarPr, 1);

    // 8. Reenvio por autorA retorna PR já persistido no Postgres sem abrir duplicata
    const resPrIdempotente = await processarRequisicaoCreatePr(
      new Request("https://edge.local/create-pr", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${autorA.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          branch: nomeBranch,
          title: "Sugestão Smoke Docker",
          description: "Reenvio idempotente",
        }),
      }),
      contextoCreatePr,
    );
    assertEquals(resPrIdempotente.status, 200);
    const prExistente = (await resPrIdempotente.json()) as {
      numero_pr: number;
      atualizado?: boolean;
    };
    assertEquals(prExistente.numero_pr, 888);
    assertEquals(prExistente.atualizado, true);
    assertEquals(chamadasCriarPr, 1);
    assertEquals(relatorSentry.eventos.length, 0);
  } finally {
    await supabaseAdmin
      .from("sugestoes_branches")
      .delete()
      .eq("branch_name", nomeBranch);
    if (autorA) await removerUsuarioAdmin(supabaseUrl, chaveSecreta, autorA.id);
    if (autorB) await removerUsuarioAdmin(supabaseUrl, chaveSecreta, autorB.id);
  }
});
