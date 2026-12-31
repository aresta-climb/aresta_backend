// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertStringIncludes } from "@std/assert";
import { ClienteGithubBotFake } from "../compartilhado/cliente_github_bot_fake.ts";
import { ClienteSupabaseControleFake } from "../compartilhado/cliente_supabase_controle_fake.ts";
import { RelatorSentryFake } from "../compartilhado/relator_sentry_fake.ts";
import { processarRequisicaoCreatePr } from "./index.ts";

function criarAmbienteColaboracao() {
  const supabaseFake = new ClienteSupabaseControleFake();
  const githubFake = new ClienteGithubBotFake();
  const relatorFake = new RelatorSentryFake();

  supabaseFake.registrarTokenUsuario("token-valido", {
    id: "user-123",
    email: "autor@teste.com",
    user_metadata: { full_name: "Autor Teste" },
  });
  supabaseFake.registrarTokenUsuario("token-invasor", {
    id: "user-invasor",
    email: "invasor@teste.com",
    user_metadata: { full_name: "Invasor" },
  });

  return {
    supabaseFake,
    githubFake,
    relatorFake,
    contexto: {
      clienteSupabase: supabaseFake.comoSupabaseClient(),
      octokitGithub: githubFake.comoOctokit(),
      fabricaOctokit: (token?: string) => githubFake.comoOctokit(token),
      sentryDsn: "https://pub@o1.ingest.sentry.io/1",
      relatorSentry: relatorFake,
    },
  };
}

Deno.test("create-pr: responde OPTIONS com CORS, rejeita métodos não-POST (405) e token ausente/inválido (401)", async () => {
  const { contexto } = criarAmbienteColaboracao();

  const resOpt = await processarRequisicaoCreatePr(
    new Request("http://localhost/create-pr", { method: "OPTIONS" }),
  );
  assertEquals(resOpt.status, 204);
  assertEquals(resOpt.headers.get("Access-Control-Allow-Origin"), "*");

  const resGet = await processarRequisicaoCreatePr(
    new Request("http://localhost/create-pr", {
      method: "GET",
      headers: { Authorization: "Bearer token-valido" },
    }),
    contexto,
  );
  assertEquals(resGet.status, 405);

  const resSemAuth = await processarRequisicaoCreatePr(
    new Request("http://localhost/create-pr", {
      method: "POST",
      body: JSON.stringify({ branch: "edicao-1", title: "Titulo" }),
    }),
    contexto,
  );
  assertEquals(resSemAuth.status, 401);
  assertEquals(resSemAuth.headers.get("WWW-Authenticate"), 'Bearer realm="create-pr"');

  const resInvalido = await processarRequisicaoCreatePr(
    new Request("http://localhost/create-pr", {
      method: "POST",
      headers: { Authorization: "Bearer token-invalido" },
      body: JSON.stringify({ branch: "edicao-1", title: "Titulo" }),
    }),
    contexto,
  );
  assertEquals(resInvalido.status, 401);
});

Deno.test("create-pr: bloqueia com HTTP 403 conta com app_metadata.editor_bloqueado === true sem acessar GitHub nem reportar ao Sentry", async () => {
  const { supabaseFake, relatorFake, contexto } = criarAmbienteColaboracao();
  supabaseFake.registrarTokenUsuario("token-editor-bloqueado", {
    id: "user-moderado",
    email: "moderado@teste.com",
    app_metadata: { editor_bloqueado: true },
  });
  let consultouBranch = false;

  const res = await processarRequisicaoCreatePr(
    new Request("http://localhost/create-pr", {
      method: "POST",
      headers: {
        Authorization: "Bearer token-editor-bloqueado",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        branch: "edicao-pico-1234",
        title: "Tentativa bloqueada",
        description: "Descrição",
      }),
    }),
    {
      ...contexto,
      obterRegistroBranch: () => {
        consultouBranch = true;
        return Promise.resolve(null);
      },
    },
  );
  assertEquals(res.status, 403);
  const corpo = await res.json();
  assertStringIncludes(corpo.erro, "não está habilitada para utilizar o Aresta Editor");
  assertEquals(consultouBranch, false);
  assertEquals(relatorFake.eventos.length, 0);
});

Deno.test("create-pr: valida JSON, campos obrigatórios e nomenclatura da branch com 400", async () => {
  const { contexto } = criarAmbienteColaboracao();

  assertEquals(
    (
      await processarRequisicaoCreatePr(
        new Request("http://localhost/create-pr", {
          method: "POST",
          headers: { Authorization: "Bearer token-valido", "Content-Type": "application/json" },
          body: "corpo-nao-json",
        }),
        contexto,
      )
    ).status,
    400,
  );

  assertEquals(
    (
      await processarRequisicaoCreatePr(
        new Request("http://localhost/create-pr", {
          method: "POST",
          headers: { Authorization: "Bearer token-valido", "Content-Type": "application/json" },
          body: JSON.stringify({ title: "Sem branch" }),
        }),
        contexto,
      )
    ).status,
    400,
  );

  assertEquals(
    (
      await processarRequisicaoCreatePr(
        new Request("http://localhost/create-pr", {
          method: "POST",
          headers: { Authorization: "Bearer token-valido", "Content-Type": "application/json" },
          body: JSON.stringify({ branch: "branch-fora-do-padrao", title: "Titulo" }),
        }),
        contexto,
      )
    ).status,
    400,
  );
});

Deno.test("create-pr: exige posse da branch ANTES de chamar GitHub (fail-closed 403) e exclui branch que altera fora de database/", async () => {
  const { supabaseFake, githubFake, contexto } = criarAmbienteColaboracao();

  // 1. Branch sem registro -> 403 fail-closed
  assertEquals(
    (
      await processarRequisicaoCreatePr(
        new Request("http://localhost/create-pr", {
          method: "POST",
          headers: { Authorization: "Bearer token-valido", "Content-Type": "application/json" },
          body: JSON.stringify({ branch: "sugestao-sem-registro", title: "PR Órfão" }),
        }),
        contexto,
      )
    ).status,
    403,
  );

  // 2. Outro autor tenta abrir PR ou acionar exclusão -> 403 antes de tocar no GitHub
  supabaseFake.salvarBranch({
    id: "reg-vitima",
    branch_name: "sugestao-vitima-1",
    author_id: "user-123",
    author_email: "autor@teste.com",
    author_name: "Autor Teste",
    pr_number: null,
    pr_url: null,
    status: "open",
  });
  githubFake.registrarBranch("sugestao-vitima-1", ["src/evil.ts"]);
  const resInvasor = await processarRequisicaoCreatePr(
    new Request("http://localhost/create-pr", {
      method: "POST",
      headers: { Authorization: "Bearer token-invasor", "Content-Type": "application/json" },
      body: JSON.stringify({ branch: "sugestao-vitima-1", title: "PR Sequestrado" }),
    }),
    contexto,
  );
  assertEquals(resInvasor.status, 403);
  assertEquals(githubFake.branchesExcluidas, []);

  // 3. Próprio autor com arquivo fora de database/ -> 400 e exclui branch no GitHub
  const resEscopo = await processarRequisicaoCreatePr(
    new Request("http://localhost/create-pr", {
      method: "POST",
      headers: { Authorization: "Bearer token-valido", "Content-Type": "application/json" },
      body: JSON.stringify({ branch: "sugestao-vitima-1", title: "Violação" }),
    }),
    contexto,
  );
  assertEquals(resEscopo.status, 400);
  assertEquals(githubFake.branchesExcluidas, ["sugestao-vitima-1"]);
  const corpoEscopo = await resEscopo.json();
  assertStringIncludes(corpoEscopo.erro, "database");
  assertEquals(corpoEscopo.arquivos_invalidos, ["src/evil.ts"]);
});

Deno.test("create-pr: cria PR com sucesso para sugestao- e edicao-, repassa token OAuth/alias e retorna PR já registrado sem duplicar", async () => {
  const { supabaseFake, githubFake, contexto } = criarAmbienteColaboracao();

  // 1. Criação padrão (sugestao-*)
  supabaseFake.salvarBranch({
    id: "reg-1",
    branch_name: "sugestao-lapinha-123",
    author_id: "user-123",
    author_email: "autor@teste.com",
    author_name: "Autor Teste",
    pr_number: null,
    pr_url: null,
    status: "open",
  });
  githubFake.registrarBranch("sugestao-lapinha-123", ["database/lapinha/croqui.yaml"]);

  const res1 = await processarRequisicaoCreatePr(
    new Request("http://localhost/create-pr", {
      method: "POST",
      headers: { Authorization: "Bearer token-valido", "Content-Type": "application/json" },
      body: JSON.stringify({
        branch: "sugestao-lapinha-123",
        title: "Sugestão: Lapinha",
        description: "Nova via",
      }),
    }),
    contexto,
  );
  assertEquals(res1.status, 200);
  const corpo1 = await res1.json();
  assertEquals(corpo1.numero_pr, 42);
  assertEquals(corpo1.pr_number, 42);

  // 2. Segunda chamada na mesma branch retorna o PR já salvo no Supabase sem criar outro
  const resDup = await processarRequisicaoCreatePr(
    new Request("http://localhost/create-pr", {
      method: "POST",
      headers: { Authorization: "Bearer token-valido", "Content-Type": "application/json" },
      body: JSON.stringify({ branch: "sugestao-lapinha-123", title: "Atualização" }),
    }),
    contexto,
  );
  assertEquals(resDup.status, 200);
  const corpoDup = await resDup.json();
  assertEquals(corpoDup.numero_pr, 42);
  assertEquals(corpoDup.atualizado, true);

  // 3. Branch edicao-* com token_usuario_github e alias github_user_token
  supabaseFake.salvarBranch({
    id: "reg-2",
    branch_name: "edicao-lapinha-456",
    author_id: "user-123",
    author_email: "autor@teste.com",
    author_name: "Autor Teste",
    pr_number: null,
    pr_url: null,
    status: "open",
  });
  githubFake.registrarBranch("edicao-lapinha-456", ["database/lapinha/croqui.yaml"]);

  const resToken = await processarRequisicaoCreatePr(
    new Request("http://localhost/create-pr", {
      method: "POST",
      headers: { Authorization: "Bearer token-valido", "Content-Type": "application/json" },
      body: JSON.stringify({
        branch: "edicao-lapinha-456",
        title: "Edição com Token",
        token_usuario_github: "gho_token_123",
      }),
    }),
    contexto,
  );
  assertEquals(resToken.status, 200);
  assertEquals(
    githubFake.pullRequests.get("aresta-climb:edicao-lapinha-456")?.tokenUsado,
    "gho_token_123",
  );

  supabaseFake.salvarBranch({
    id: "reg-3",
    branch_name: "edicao-lapinha-789",
    author_id: "user-123",
    author_email: "autor@teste.com",
    author_name: "Autor Teste",
    pr_number: null,
    pr_url: null,
    status: "open",
  });
  githubFake.registrarBranch("edicao-lapinha-789", ["database/lapinha/croqui.yaml"]);

  const resAlias = await processarRequisicaoCreatePr(
    new Request("http://localhost/create-pr", {
      method: "POST",
      headers: { Authorization: "Bearer token-valido", "Content-Type": "application/json" },
      body: JSON.stringify({
        branch: "edicao-lapinha-789",
        title: "Edição com Alias",
        github_user_token: "gho_alias_789",
      }),
    }),
    contexto,
  );
  assertEquals(resAlias.status, 200);
  assertEquals(
    githubFake.pullRequests.get("aresta-climb:edicao-lapinha-789")?.tokenUsado,
    "gho_alias_789",
  );
});

Deno.test("create-pr: reporta ao Sentry em branch ausente (404), falha 502 ao inspecionar, erro 500 ao criar PR e falha ao salvar metadados", async () => {
  const { supabaseFake, githubFake, relatorFake, contexto } = criarAmbienteColaboracao();

  supabaseFake.salvarBranch({
    id: "reg-ausente",
    branch_name: "edicao-ausente-1",
    author_id: "user-123",
    author_email: "autor@teste.com",
    author_name: "Autor Teste",
    pr_number: null,
    pr_url: null,
    status: "open",
  });

  // 1. Branch não existe no GitHub (404) -> 400 com mensagem clara de git push + Sentry
  const resAusente = await processarRequisicaoCreatePr(
    new Request("http://localhost/create-pr", {
      method: "POST",
      headers: { Authorization: "Bearer token-valido", "Content-Type": "application/json" },
      body: JSON.stringify({ branch: "edicao-ausente-1", title: "Título" }),
    }),
    contexto,
  );
  assertEquals(resAusente.status, 400);
  const corpoAusente = await resAusente.json();
  assertStringIncludes(corpoAusente.erro, "não foi encontrada no GitHub");
  assertStringIncludes(corpoAusente.erro, "git push");
  assertEquals(relatorFake.eventos.length, 1);
  assertEquals(relatorFake.eventos[0].tags.etapa, "inspecionar_branch_github");

  // 2. Erro 502 no compareCommits
  relatorFake.limpar();
  githubFake.forcarErroCompare = new Error("GitHub API 502 Bad Gateway");
  const res502 = await processarRequisicaoCreatePr(
    new Request("http://localhost/create-pr", {
      method: "POST",
      headers: { Authorization: "Bearer token-valido", "Content-Type": "application/json" },
      body: JSON.stringify({ branch: "edicao-ausente-1", title: "Título" }),
    }),
    contexto,
  );
  assertEquals(res502.status, 400);
  assertEquals(relatorFake.eventos.length, 1);
  githubFake.forcarErroCompare = null;

  // 3. Exceção inesperada ao criar PR -> 500 sanitizado (sem vazar detalhe interno) + Sentry
  relatorFake.limpar();
  githubFake.registrarBranch("edicao-ausente-1", ["database/croqui/croqui.yaml"]);
  githubFake.forcarErroCreatePr = new Error("DETALHE_INTERNO_GITHUB_TOKEN");
  const res500 = await processarRequisicaoCreatePr(
    new Request("http://localhost/create-pr", {
      method: "POST",
      headers: { Authorization: "Bearer token-valido", "Content-Type": "application/json" },
      body: JSON.stringify({ branch: "edicao-ausente-1", title: "Título" }),
    }),
    contexto,
  );
  assertEquals(res500.status, 500);
  const corpo500 = await res500.json();
  assertEquals(String(corpo500.erro).includes("DETALHE_INTERNO_GITHUB_TOKEN"), false);
  assertEquals(relatorFake.eventos.length, 1);
  assertEquals(relatorFake.eventos[0].servico, "supabase-create-pr");
  githubFake.forcarErroCreatePr = null;

  // 4. Falha ao atualizar metadados no Supabase após PR criado -> 200 + Sentry
  relatorFake.limpar();
  const resMetaFalha = await processarRequisicaoCreatePr(
    new Request("http://localhost/create-pr", {
      method: "POST",
      headers: { Authorization: "Bearer token-valido", "Content-Type": "application/json" },
      body: JSON.stringify({ branch: "edicao-ausente-1", title: "Título" }),
    }),
    {
      ...contexto,
      atualizarMetadadosPr: () => Promise.resolve(false),
    },
  );
  assertEquals(resMetaFalha.status, 200);
  assertEquals(relatorFake.eventos.length, 1);
  assertEquals(relatorFake.eventos[0].tags.etapa, "atualizar_metadados_pr");
});
