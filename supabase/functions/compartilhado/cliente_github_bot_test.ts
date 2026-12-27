// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals } from "@std/assert";
import {
  criarPullRequestGithub,
  excluirBranchRemota,
  obterArquivosModificadosBranch,
  obterInstanciaOctokit,
  obterTokenArestaClimbBot,
  obterTokenAutenticacaoGithub,
  obterTokenEditorAresta,
  verificarBranchExisteNoGithub,
} from "./cliente_github_bot.ts";
import { ClienteGithubBotFake } from "./cliente_github_bot_fake.ts";

async function comVariaveisAmbiente<T>(
  alteracoes: Record<string, string | undefined>,
  fn: () => Promise<T> | T,
): Promise<T> {
  const anteriores = new Map<string, string | undefined>();
  for (const [chave, valor] of Object.entries(alteracoes)) {
    anteriores.set(chave, Deno.env.get(chave));
    if (valor === undefined) {
      Deno.env.delete(chave);
    } else {
      Deno.env.set(chave, valor);
    }
  }
  try {
    return await fn();
  } finally {
    for (const [chave, valorAnterior] of anteriores.entries()) {
      if (valorAnterior === undefined) {
        Deno.env.delete(chave);
      } else {
        Deno.env.set(chave, valorAnterior);
      }
    }
  }
}

Deno.test("cliente_github_bot: verificarBranchExisteNoGithub distingue existente, 404 e falha 500 via ClienteGithubBotFake", async () => {
  const fake = new ClienteGithubBotFake();
  fake.registrarBranch("sugestao-existente");

  assertEquals(
    await verificarBranchExisteNoGithub("sugestao-existente", fake.comoOctokit()),
    true,
  );
  assertEquals(
    await verificarBranchExisteNoGithub("sugestao-inexistente", fake.comoOctokit()),
    false,
  );

  fake.forcarErroGetBranch500 = true;
  assertEquals(
    await verificarBranchExisteNoGithub("sugestao-existente", fake.comoOctokit()),
    false,
  );
});

Deno.test("cliente_github_bot: obterArquivosModificadosBranch e excluirBranchRemota operam contra ClienteGithubBotFake", async () => {
  const fake = new ClienteGithubBotFake();
  fake.registrarBranch("sugestao-123", [
    "database/lapinha/croqui.yaml",
    "database/lapinha/foto.webp",
  ]);
  fake.registrarBranch("sugestao-maliciosa", ["README.md"]);

  const arquivos = await obterArquivosModificadosBranch(
    "sugestao-123",
    "main",
    fake.comoOctokit(),
  );
  assertEquals(arquivos, [
    "database/lapinha/croqui.yaml",
    "database/lapinha/foto.webp",
  ]);

  assertEquals(
    await excluirBranchRemota("sugestao-maliciosa", fake.comoOctokit()),
    true,
  );
  assertEquals(fake.branchesExcluidas, ["sugestao-maliciosa"]);

  fake.forcarErroDeleteRef = true;
  assertEquals(
    await excluirBranchRemota("sugestao-123", fake.comoOctokit()),
    false,
  );
});

Deno.test("cliente_github_bot: criarPullRequestGithub cria PR com DCO, recupera PR já existente em 422 e trata token do usuário com fallback para bot", async () => {
  const fake = new ClienteGithubBotFake();
  const res1 = await criarPullRequestGithub(
    {
      branch: "sugestao-lapinha-123",
      titulo: "Sugestão: Lapinha",
      descricao: "Nova via aberta",
      nomeAutor: "Renato Utsch",
      emailAutor: "renatoutsch@gmail.com",
    },
    fake.comoOctokit(),
  );
  assertEquals(res1.numeroPr, 42);
  assertEquals(res1.urlPr, "https://github.com/aresta-climb/aresta_db/pull/42");
  const prSalvo = fake.pullRequests.get("aresta-climb:sugestao-lapinha-123")!;
  assertEquals(prSalvo.titulo, "Sugestão: Lapinha");
  assertEquals(prSalvo.corpo.includes("Signed-off-by: Renato Utsch <renatoutsch@gmail.com>"), true);

  // Segunda tentativa na mesma branch dispara 422 no Fake -> recupera o PR #42 existente
  const resExistente = await criarPullRequestGithub(
    {
      branch: "sugestao-lapinha-123",
      titulo: "Sugestão: Lapinha",
      descricao: "Nova via",
      nomeAutor: "Renato",
      emailAutor: "renato@teste.com",
    },
    fake.comoOctokit(),
  );
  assertEquals(resExistente.numeroPr, 42);

  // Token OAuth válido do usuário
  const resUsuario = await criarPullRequestGithub(
    {
      branch: "edicao-teste-123",
      titulo: "Edição do Usuário",
      descricao: "Detalhes",
      nomeAutor: "Escalador",
      emailAutor: "escalador@teste.com",
    },
    undefined,
    undefined,
    undefined,
    "gho_token_usuario_oauth_abc",
    (token) => fake.comoOctokit(token),
  );
  assertEquals(resUsuario.numeroPr, 43);
  assertEquals(
    fake.pullRequests.get("aresta-climb:edicao-teste-123")?.tokenUsado,
    "gho_token_usuario_oauth_abc",
  );

  // Token do usuário inválido -> fallback automático para o Bot
  fake.tokensRejeitados.add("gho_token_invalido");
  const resFallbackBot = await criarPullRequestGithub(
    {
      branch: "edicao-fallback-123",
      titulo: "Edição com Fallback",
      descricao: "Detalhes",
      nomeAutor: "Escalador",
      emailAutor: "escalador@teste.com",
    },
    undefined,
    undefined,
    undefined,
    "gho_token_invalido",
    (token) => fake.comoOctokit(token),
  );
  assertEquals(resFallbackBot.numeroPr, 44);
  assertEquals(
    fake.pullRequests.get("aresta-climb:edicao-fallback-123")?.tokenUsado,
    undefined,
  );
});

Deno.test("cliente_github_bot: leitura de tokens e instanciação de Octokit com isolamento de Deno.env", async () => {
  await comVariaveisAmbiente({ GITHUB_BOT_TOKEN: "token-bot-teste" }, async () => {
    const octokit = await obterInstanciaOctokit();
    assertEquals(typeof octokit.rest.repos.getBranch, "function");
    assertEquals(await obterTokenAutenticacaoGithub(), "token-bot-teste");
  });

  await comVariaveisAmbiente(
    {
      GITHUB_BOT_TOKEN: undefined,
      EDITOR_ARESTA_GITHUB_APP_CLIENT_ID: undefined,
      EDITOR_ARESTA_GITHUB_APP_PRIVATE_KEY: undefined,
      EDITOR_ARESTA_GITHUB_APP_INSTALLATION_ID: undefined,
    },
    async () => {
      assertEquals(await obterTokenEditorAresta(), "");
    },
  );

  await comVariaveisAmbiente(
    {
      GITHUB_BOT_TOKEN: undefined,
      EDITOR_ARESTA_GITHUB_APP_CLIENT_ID: "Iv23fake",
      EDITOR_ARESTA_GITHUB_APP_PRIVATE_KEY: "chave_invalida",
      EDITOR_ARESTA_GITHUB_APP_INSTALLATION_ID: "12345",
    },
    async () => {
      assertEquals(await obterTokenEditorAresta(), "");
    },
  );

  await comVariaveisAmbiente(
    {
      ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID: "Iv23clienteAresta",
      ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY: "chave_rsa_teste",
      ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID: "88888",
    },
    async () => {
      assertEquals(await obterTokenArestaClimbBot(), "");
    },
  );
});
