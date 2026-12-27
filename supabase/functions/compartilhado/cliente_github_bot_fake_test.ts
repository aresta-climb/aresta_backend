// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import { ClienteGithubBotFake } from "./cliente_github_bot_fake.ts";

Deno.test("ClienteGithubBotFake: gerencia branches, compareCommits, deleteRef e criação/listagem de PRs", async () => {
  const fake = new ClienteGithubBotFake();
  fake.registrarBranch("refs/heads/sugestao-cipo", [
    "database/cipo/croqui.yaml",
    "database/cipo/foto.webp",
  ]);
  const octokit = fake.comoOctokit("token-bot");

  const branchOk = await octokit.rest.repos.getBranch({
    owner: "aresta-climb",
    repo: "aresta_db",
    branch: "sugestao-cipo",
  });
  assertEquals(branchOk.status, 200);
  assertEquals(branchOk.data.name, "sugestao-cipo");

  await assertRejects(
    () =>
      octokit.rest.repos.getBranch({
        owner: "aresta-climb",
        repo: "aresta_db",
        branch: "inexistente",
      }),
    Error,
    "Not Found",
  );

  const diff = await octokit.rest.repos.compareCommits({
    owner: "aresta-climb",
    repo: "aresta_db",
    base: "main",
    head: "sugestao-cipo",
  });
  assertEquals(diff.data.files.map((f) => f.filename), [
    "database/cipo/croqui.yaml",
    "database/cipo/foto.webp",
  ]);

  const pr = await octokit.rest.pulls.create({
    owner: "aresta-climb",
    repo: "aresta_db",
    title: "Sugestão Cipó",
    head: "sugestao-cipo",
    base: "main",
    body: "Corpo PR",
  });
  assertEquals(pr.status, 201);
  assertEquals(pr.data.number, 42);

  // Segunda criação para a mesma branch falha com 422 e list retorna o existente
  await assertRejects(
    () =>
      octokit.rest.pulls.create({
        owner: "aresta-climb",
        repo: "aresta_db",
        title: "Duplicado",
        head: "sugestao-cipo",
        base: "main",
        body: "Corpo",
      }),
    Error,
    "already exists",
  );

  const lista = await octokit.rest.pulls.list({
    owner: "aresta-climb",
    repo: "aresta_db",
    head: "aresta-climb:sugestao-cipo",
    state: "all",
  });
  assertEquals(lista.data.length, 1);
  assertEquals(lista.data[0].number, 42);

  const listaVazia = await octokit.rest.pulls.list({
    owner: "aresta-climb",
    repo: "aresta_db",
    head: "aresta-climb:outra",
    state: "all",
  });
  assertEquals(listaVazia.data, []);

  const del = await octokit.rest.git.deleteRef({
    owner: "aresta-climb",
    repo: "aresta_db",
    ref: "heads/sugestao-cipo",
  });
  assertEquals(del.status, 204);
  assertEquals(fake.branchesExcluidas, ["sugestao-cipo"]);
  assertEquals(fake.branches.has("sugestao-cipo"), false);
});

Deno.test("ClienteGithubBotFake: simula falhas determinísticas de credenciais, getBranch 500, compareCommits, deleteRef e pulls.create", async () => {
  const fake = new ClienteGithubBotFake();
  fake.tokensRejeitados.add("gho_invalido");
  const octokitInvalido = fake.comoOctokit("gho_invalido");

  await assertRejects(
    () =>
      octokitInvalido.rest.pulls.create({
        owner: "aresta-climb",
        repo: "aresta_db",
        title: "Teste",
        head: "sugestao-1",
        base: "main",
        body: "",
      }),
    Error,
    "Bad credentials",
  );

  fake.forcarErroGetBranch500 = true;
  await assertRejects(
    () =>
      octokitInvalido.rest.repos.getBranch({
        owner: "aresta-climb",
        repo: "aresta_db",
        branch: "sugestao-1",
      }),
    Error,
    "500",
  );
  fake.forcarErroGetBranch500 = false;

  await assertRejects(
    () =>
      octokitInvalido.rest.repos.compareCommits({
        owner: "aresta-climb",
        repo: "aresta_db",
        base: "main",
        head: "branch-ausente",
      }),
    Error,
    "Not Found",
  );

  fake.forcarErroCompare = new Error("Compare indisponível");
  await assertRejects(
    () =>
      octokitInvalido.rest.repos.compareCommits({
        owner: "aresta-climb",
        repo: "aresta_db",
        base: "main",
        head: "sugestao-1",
      }),
    Error,
    "Compare indisponível",
  );
  fake.forcarErroCompare = null;

  fake.forcarErroDeleteRef = true;
  await assertRejects(
    () =>
      octokitInvalido.rest.git.deleteRef({
        owner: "aresta-climb",
        repo: "aresta_db",
        ref: "heads/sugestao-1",
      }),
    Error,
    "excluir ref",
  );
  fake.forcarErroDeleteRef = false;

  fake.forcarErroCreatePr = new Error("Erro interno GitHub");
  const octokitBot = fake.comoOctokit("token-bot");
  await assertRejects(
    () =>
      octokitBot.rest.pulls.create({
        owner: "aresta-climb",
        repo: "aresta_db",
        title: "Teste",
        head: "sugestao-1",
        base: "main",
        body: "",
      }),
    Error,
    "Erro interno GitHub",
  );

  fake.forcarErroCreatePr = null;
  fake.registrarPullRequestExistente({
    numeroPr: 99,
    urlPr: "https://github.com/aresta-climb/aresta_db/pull/99",
    owner: "aresta-climb",
    repo: "aresta_db",
    titulo: "Preexistente",
    corpo: "",
    head: "sugestao-pre",
    base: "main",
  });
  const listPre = await octokitBot.rest.pulls.list({
    owner: "aresta-climb",
    repo: "aresta_db",
    head: "aresta-climb:sugestao-pre",
    state: "all",
  });
  assertEquals(listPre.data[0].number, 99);
});
