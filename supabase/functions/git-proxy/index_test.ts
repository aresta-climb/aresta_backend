// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertStringIncludes } from "@std/assert";
import { criarLinhaPktLine } from "../compartilhado/analisador_pkt_line.ts";
import { ClienteGithubBotFake } from "../compartilhado/cliente_github_bot_fake.ts";
import { ClienteSupabaseControleFake } from "../compartilhado/cliente_supabase_controle_fake.ts";
import { RelatorSentryFake } from "../compartilhado/relator_sentry_fake.ts";
import { processarRequisicaoGitProxy } from "./index.ts";

function criarPayloadPktLine(comando: string): Uint8Array {
  const tamanhoHex = (comando.length + 4).toString(16).padStart(4, "0");
  return new TextEncoder().encode(`${tamanhoHex}${comando}0000`);
}

function criarAmbienteGitProxy() {
  const supabaseFake = new ClienteSupabaseControleFake();
  const githubFake = new ClienteGithubBotFake();
  const relatorFake = new RelatorSentryFake();

  supabaseFake.registrarTokenUsuario("token-jwt-valido", {
    id: "user-123",
    email: "autor@teste.com",
    user_metadata: { full_name: "Autor Teste" },
  });
  supabaseFake.registrarTokenUsuario("token-invasor", {
    id: "user-999",
    email: "invasor@teste.com",
    user_metadata: { full_name: "Invasor Teste" },
  });

  return {
    supabaseFake,
    githubFake,
    relatorFake,
    contextoBase: {
      clienteSupabase: supabaseFake.comoSupabaseClient(),
      octokitGithub: githubFake.comoOctokit(),
      tokenBot: "bot-token-secreto",
      sentryDsn: "https://pub@o1.ingest.sentry.io/1",
      relatorSentry: relatorFake,
    },
  };
}

Deno.test("git-proxy: responde OPTIONS com CORS, rejeita métodos inválidos (405) e token ausente/inválido (401)", async () => {
  const { contextoBase } = criarAmbienteGitProxy();

  const resOpt = await processarRequisicaoGitProxy(
    new Request("http://localhost/git-proxy", { method: "OPTIONS" }),
  );
  assertEquals(resOpt.status, 204);
  assertEquals(resOpt.headers.get("Access-Control-Allow-Origin"), "*");

  const resSemAuth = await processarRequisicaoGitProxy(
    new Request("http://localhost/git-proxy/info/refs?service=git-receive-pack", {
      method: "GET",
    }),
    contextoBase,
  );
  assertEquals(resSemAuth.status, 401);
  assertEquals(resSemAuth.headers.get("WWW-Authenticate"), 'Basic realm="git-proxy"');

  const resInvalido = await processarRequisicaoGitProxy(
    new Request("http://localhost/git-proxy/info/refs?service=git-receive-pack", {
      method: "GET",
      headers: { Authorization: "Bearer token-invalido" },
    }),
    contextoBase,
  );
  assertEquals(resInvalido.status, 401);

  const resPut = await processarRequisicaoGitProxy(
    new Request("http://localhost/git-proxy", {
      method: "PUT",
      headers: { Authorization: "Bearer token-jwt-valido" },
    }),
    contextoBase,
  );
  assertEquals(resPut.status, 405);
});

Deno.test("git-proxy: bloqueia com HTTP 403 conta com app_metadata.editor_bloqueado === true sem chamar GitHub nem reportar ao Sentry", async () => {
  const { supabaseFake, relatorFake, contextoBase } = criarAmbienteGitProxy();
  supabaseFake.registrarTokenUsuario("token-editor-bloqueado", {
    id: "user-moderado",
    email: "moderado@teste.com",
    app_metadata: { editor_bloqueado: true },
  });
  let chamouGithub = false;

  const resInfo = await processarRequisicaoGitProxy(
    new Request("http://localhost/git-proxy/info/refs?service=git-receive-pack", {
      method: "GET",
      headers: { Authorization: "Bearer token-editor-bloqueado" },
    }),
    {
      ...contextoBase,
      executarFetchGithub: () => {
        chamouGithub = true;
        return Promise.resolve(new Response("ok", { status: 200 }));
      },
    },
  );
  assertEquals(resInfo.status, 403);
  assertStringIncludes(await resInfo.text(), "não está habilitada para utilizar o Aresta Editor");

  const payload = criarPayloadPktLine(
    `${"0".repeat(40)} ${"a".repeat(40)} refs/heads/edicao-teste-123\0report-status\n`,
  );
  const resPush = await processarRequisicaoGitProxy(
    new Request("http://localhost/git-proxy/git-receive-pack", {
      method: "POST",
      headers: { Authorization: "Bearer token-editor-bloqueado" },
      body: payload as unknown as BodyInit,
    }),
    {
      ...contextoBase,
      executarFetchGithub: () => {
        chamouGithub = true;
        return Promise.resolve(new Response("ok", { status: 200 }));
      },
    },
  );
  assertEquals(resPush.status, 403);
  assertEquals(chamouGithub, false);
  assertEquals(relatorFake.eventos.length, 0);
});

Deno.test("git-proxy: GET /info/refs encaminha para GitHub com AbortSignal e reporta 502 ao Sentry", async () => {
  const { relatorFake, contextoBase } = criarAmbienteGitProxy();
  let urlEncaminhada = "";
  let authEncaminhada = "";
  let sinalEnviado: unknown;

  const resOk = await processarRequisicaoGitProxy(
    new Request("http://localhost/git-proxy/info/refs?service=git-receive-pack", {
      method: "GET",
      headers: { Authorization: "Bearer token-jwt-valido" },
    }),
    {
      ...contextoBase,
      executarFetchGithub: (url, init) => {
        urlEncaminhada = url;
        authEncaminhada = (init?.headers as Record<string, string>)?.["Authorization"] || "";
        sinalEnviado = init?.signal;
        return Promise.resolve(
          new Response("001e# service=git-receive-pack\n0000", {
            status: 200,
            headers: { "Content-Type": "application/x-git-receive-pack-advertisement" },
          }),
        );
      },
    },
  );
  assertEquals(resOk.status, 200);
  assertStringIncludes(urlEncaminhada, "/info/refs?service=git-receive-pack");
  assertStringIncludes(authEncaminhada, "Basic ");
  assertEquals(sinalEnviado instanceof AbortSignal, true);

  const res502 = await processarRequisicaoGitProxy(
    new Request("http://localhost/git-proxy/info/refs?service=git-receive-pack", {
      method: "GET",
      headers: { Authorization: "Bearer token-jwt-valido" },
    }),
    {
      ...contextoBase,
      executarFetchGithub: () => Promise.resolve(new Response("Bad Gateway", { status: 502 })),
    },
  );
  assertEquals(res502.status, 502);
  assertEquals(relatorFake.eventos.length, 1);
  assertEquals(relatorFake.eventos[0].tags.etapa, "info_refs");
});

Deno.test("git-proxy: POST /git-receive-pack rejeita payload sem comandos (400), branch main (403), conflito (409) e atualização não autorizada/sem registro (403)", async () => {
  const { supabaseFake, githubFake, contextoBase } = criarAmbienteGitProxy();

  // Sem comandos -> 400
  assertEquals(
    (
      await processarRequisicaoGitProxy(
        new Request("http://localhost/git-proxy/git-receive-pack", {
          method: "POST",
          headers: { Authorization: "Bearer token-jwt-valido" },
          body: new Uint8Array([0x30, 0x30, 0x30, 0x30]) as unknown as BodyInit,
        }),
        contextoBase,
      )
    ).status,
    400,
  );

  // Branch main -> 403
  const resMain = await processarRequisicaoGitProxy(
    new Request("http://localhost/git-proxy/git-receive-pack", {
      method: "POST",
      headers: {
        Authorization: "Bearer token-jwt-valido",
        "Content-Type": "application/x-git-receive-pack-request",
      },
      body: criarPayloadPktLine(
        "0000000000000000000000000000000000000000 8a3f5b0000000000000000000000000000000000 refs/heads/main\0report-status\n",
      ) as unknown as BodyInit,
    }),
    contextoBase,
  );
  assertEquals(resMain.status, 403);

  // Criação de branch já existente no GitHub -> 409
  githubFake.registrarBranch("sugestao-ja-existe");
  assertEquals(
    (
      await processarRequisicaoGitProxy(
        new Request("http://localhost/git-proxy/git-receive-pack", {
          method: "POST",
          headers: {
            Authorization: "Bearer token-jwt-valido",
            "Content-Type": "application/x-git-receive-pack-request",
          },
          body: criarPayloadPktLine(
            "0000000000000000000000000000000000000000 8a3f5b0000000000000000000000000000000000 refs/heads/sugestao-ja-existe\0report-status\n",
          ) as unknown as BodyInit,
        }),
        contextoBase,
      )
    ).status,
    409,
  );

  // Atualização de branch sem registro -> fail-closed 403
  assertEquals(
    (
      await processarRequisicaoGitProxy(
        new Request("http://localhost/git-proxy/git-receive-pack", {
          method: "POST",
          headers: {
            Authorization: "Bearer token-jwt-valido",
            "Content-Type": "application/x-git-receive-pack-request",
          },
          body: criarPayloadPktLine(
            "7c2d1e0000000000000000000000000000000000 8a3f5b0000000000000000000000000000000000 refs/heads/sugestao-sem-registro\0report-status\n",
          ) as unknown as BodyInit,
        }),
        contextoBase,
      )
    ).status,
    403,
  );

  // Atualização por outro autor -> 403
  supabaseFake.salvarBranch({
    id: "1",
    branch_name: "sugestao-outro-autor",
    author_id: "user-123",
    author_email: "autor@teste.com",
    author_name: "Autor Teste",
    pr_number: null,
    pr_url: null,
    status: "aberta",
  });
  assertEquals(
    (
      await processarRequisicaoGitProxy(
        new Request("http://localhost/git-proxy/git-receive-pack", {
          method: "POST",
          headers: {
            Authorization: "Bearer token-invasor",
            "Content-Type": "application/x-git-receive-pack-request",
          },
          body: criarPayloadPktLine(
            "7c2d1e0000000000000000000000000000000000 8a3f5b0000000000000000000000000000000000 refs/heads/sugestao-outro-autor\0report-status\n",
          ) as unknown as BodyInit,
        }),
        contextoBase,
      )
    ).status,
    403,
  );
});

Deno.test("git-proxy: cria e atualiza branches sugestao-* e edicao-* com registro real no ClienteSupabaseControleFake e AbortSignal", async () => {
  const { supabaseFake, contextoBase } = criarAmbienteGitProxy();
  const sinais: unknown[] = [];

  const fetchGitOk = (_url: string, init?: RequestInit) => {
    sinais.push(init?.signal);
    return Promise.resolve(
      new Response("000eunpack ok\n0023ok refs/heads/sugestao-lapinha-nova\n0000", { status: 200 }),
    );
  };

  // 1. Cria sugestao-*
  const resNova = await processarRequisicaoGitProxy(
    new Request("http://localhost/git-proxy/git-receive-pack", {
      method: "POST",
      headers: {
        Authorization: "Bearer token-jwt-valido",
        "Content-Type": "application/x-git-receive-pack-request",
      },
      body: criarPayloadPktLine(
        "0000000000000000000000000000000000000000 8a3f5b0000000000000000000000000000000000 refs/heads/sugestao-lapinha-nova\0report-status\n",
      ) as unknown as BodyInit,
    }),
    { ...contextoBase, executarFetchGithub: fetchGitOk },
  );
  assertEquals(resNova.status, 200);

  // 2. Atualiza a branch recém-criada pelo mesmo autor (exercita o registro salvo no Fake!)
  const resAtualiza = await processarRequisicaoGitProxy(
    new Request("http://localhost/git-proxy/git-receive-pack", {
      method: "POST",
      headers: {
        Authorization: "Bearer token-jwt-valido",
        "Content-Type": "application/x-git-receive-pack-request",
      },
      body: criarPayloadPktLine(
        "8a3f5b0000000000000000000000000000000000 9b4c6d0000000000000000000000000000000000 refs/heads/sugestao-lapinha-nova\0report-status\n",
      ) as unknown as BodyInit,
    }),
    { ...contextoBase, executarFetchGithub: fetchGitOk },
  );
  assertEquals(resAtualiza.status, 200);

  // 3. Cria edicao-*
  const resEdicao = await processarRequisicaoGitProxy(
    new Request("http://localhost/git-proxy/git-receive-pack", {
      method: "POST",
      headers: {
        Authorization: "Bearer token-jwt-valido",
        "Content-Type": "application/x-git-receive-pack-request",
      },
      body: criarPayloadPktLine(
        "0000000000000000000000000000000000000000 8a3f5b0000000000000000000000000000000000 refs/heads/edicao-lapinha-nova\0report-status\n",
      ) as unknown as BodyInit,
    }),
    { ...contextoBase, executarFetchGithub: fetchGitOk },
  );
  assertEquals(resEdicao.status, 200);
  assertEquals(sinais.length, 3);
  assertEquals(sinais.every((s) => s instanceof AbortSignal), true);

  // Confirma que ambas ficaram persistidas no ClienteSupabaseControleFake (nova criação dá 409)
  assertEquals(
    (
      await processarRequisicaoGitProxy(
        new Request("http://localhost/git-proxy/git-receive-pack", {
          method: "POST",
          headers: {
            Authorization: "Bearer token-jwt-valido",
            "Content-Type": "application/x-git-receive-pack-request",
          },
          body: criarPayloadPktLine(
            "0000000000000000000000000000000000000000 8a3f5b0000000000000000000000000000000000 refs/heads/edicao-lapinha-nova\0report-status\n",
          ) as unknown as BodyInit,
        }),
        { ...contextoBase, executarFetchGithub: fetchGitOk },
      )
    ).status,
    409,
  );
  assertEquals(supabaseFake.forcarErroBanco, false);
});

Deno.test("git-proxy: reporta ao Sentry em erro 500 do GitHub, erro ng no pkt-line, falha ao registrar branch e exceção inesperada", async () => {
  const { supabaseFake, relatorFake, contextoBase } = criarAmbienteGitProxy();
  const payload = criarPayloadPktLine(
    "0000000000000000000000000000000000000000 8a3f5b0000000000000000000000000000000000 refs/heads/edicao-lapinha-sentry\0report-status\n",
  );

  // 1. GitHub retorna 500 -> reporta git_receive_pack e não registra
  const res500 = await processarRequisicaoGitProxy(
    new Request("http://localhost/git-proxy/git-receive-pack", {
      method: "POST",
      headers: {
        Authorization: "Bearer token-jwt-valido",
        "Content-Type": "application/x-git-receive-pack-request",
      },
      body: payload as unknown as BodyInit,
    }),
    {
      ...contextoBase,
      executarFetchGithub: () => Promise.resolve(new Response("Internal Server Error", { status: 500 })),
    },
  );
  assertEquals(res500.status, 500);
  assertEquals(relatorFake.eventos.length, 1);
  assertEquals(relatorFake.eventos[0].tags.etapa, "git_receive_pack");

  // 2. GitHub retorna 200 mas com "ng" no side-band pkt-line -> não registra e reporta git_receive_pack_ref
  relatorFake.limpar();
  const pktUnpackOk = criarLinhaPktLine("unpack ok\n");
  const pktNg = criarLinhaPktLine("ng refs/heads/edicao-lapinha-sentry missing necessary objects\n");
  const flush = new TextEncoder().encode("0000");
  const reportInterno = new TextDecoder().decode(new Uint8Array([...pktUnpackOk, ...pktNg, ...flush]));
  const corpoSidebandNg = new Uint8Array([...criarLinhaPktLine(`\x01${reportInterno}`), ...flush]);

  const resNg = await processarRequisicaoGitProxy(
    new Request("http://localhost/git-proxy/git-receive-pack", {
      method: "POST",
      headers: {
        Authorization: "Bearer token-jwt-valido",
        "Content-Type": "application/x-git-receive-pack-request",
      },
      body: payload as unknown as BodyInit,
    }),
    {
      ...contextoBase,
      executarFetchGithub: () =>
        Promise.resolve(new Response(corpoSidebandNg as unknown as BodyInit, { status: 200 })),
    },
  );
  assertEquals(resNg.status, 200);
  assertEquals(relatorFake.eventos.length, 1);
  assertEquals(relatorFake.eventos[0].tags.etapa, "git_receive_pack_ref");

  // 3. Sucesso no GitHub mas falha no insert do Supabase -> reporta registrar_nova_branch
  relatorFake.limpar();
  const resFalhaInsert = await processarRequisicaoGitProxy(
    new Request("http://localhost/git-proxy/git-receive-pack", {
      method: "POST",
      headers: {
        Authorization: "Bearer token-jwt-valido",
        "Content-Type": "application/x-git-receive-pack-request",
      },
      body: payload as unknown as BodyInit,
    }),
    {
      ...contextoBase,
      registrarNovaBranch: () => Promise.resolve(null),
      executarFetchGithub: () =>
        Promise.resolve(
          new Response("000eunpack ok\n0023ok refs/heads/edicao-lapinha-sentry\n0000", { status: 200 }),
        ),
    },
  );
  assertEquals(resFalhaInsert.status, 200);
  assertEquals(relatorFake.eventos.length, 1);
  assertEquals(relatorFake.eventos[0].tags.etapa, "registrar_nova_branch");

  // 4. Exceção inesperada na fronteira -> 500 sanitizado (sem vazar erro interno) + Sentry com detalhe original
  relatorFake.limpar();
  const resExcecao = await processarRequisicaoGitProxy(
    new Request("http://localhost/git-proxy/info/refs?service=git-receive-pack", {
      method: "GET",
      headers: { Authorization: "Bearer token-jwt-valido" },
    }),
    {
      ...contextoBase,
      executarFetchGithub: () => Promise.reject(new Error("SEGREDO_INTERNO_GITHUB_STACK")),
    },
  );
  assertEquals(resExcecao.status, 500);
  const corpo500 = await resExcecao.text();
  assertEquals(corpo500.includes("SEGREDO_INTERNO_GITHUB_STACK"), false);
  assertEquals(relatorFake.eventos.length, 1);
  assertEquals(relatorFake.eventos[0].servico, "supabase-git-proxy");
  assertEquals(supabaseFake.forcarErroBanco, false);
});

Deno.test("git-proxy: bloqueia service diferente de git-receive-pack (400), query extra (400) e pack acima do limite (413)", async () => {
  const { contextoBase } = criarAmbienteGitProxy();
  let githubChamado = false;
  const ctxComSonda = {
    ...contextoBase,
    executarFetchGithub: () => {
      githubChamado = true;
      return Promise.resolve(new Response("ok", { status: 200 }));
    },
  };

  for (const urlProibida of [
    "http://localhost/git-proxy/info/refs?service=git-upload-pack",
    "http://localhost/git-proxy/info/refs",
    "http://localhost/git-proxy/info/refs?service=git-receive-pack&extra=1",
  ]) {
    const res = await processarRequisicaoGitProxy(
      new Request(urlProibida, {
        method: "GET",
        headers: { Authorization: "Bearer token-jwt-valido" },
      }),
      ctxComSonda,
    );
    assertEquals(res.status, 400, `Esperava 400 para ${urlProibida}`);
    await res.body?.cancel();
  }
  assertEquals(githubChamado, false);

  const corpoGrande = new Uint8Array(2048);
  const res413 = await processarRequisicaoGitProxy(
    new Request("http://localhost/git-proxy/git-receive-pack", {
      method: "POST",
      headers: {
        Authorization: "Bearer token-jwt-valido",
        "Content-Type": "application/x-git-receive-pack-request",
      },
      body: corpoGrande as unknown as BodyInit,
    }),
    { ...ctxComSonda, limiteBytesReceivePack: 1024 },
  );
  assertEquals(res413.status, 413);
  await res413.body?.cancel();
  assertEquals(githubChamado, false);
});
