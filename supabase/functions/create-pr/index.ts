// SPDX-License-Identifier: MPL-2.0
// Copyright (C) 2026 Aresta Contributors

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  ErroColaboracao,
  RequisicaoCriarPullRequest,
  RespostaCriarPullRequest,
} from "../../../aresta_api/openapi/generated/ts/colaboracao.ts";
import { validarNomeBranch } from "../compartilhado/validador_regras_branch.ts";
import { validarEscopoArquivos } from "../compartilhado/validador_escopo_arquivos.ts";
import {
  validarTokenJwt,
  atualizarMetadadosPr,
  obterRegistroBranch,
  DadosUsuarioAutenticado,
  MENSAGEM_CONTA_BLOQUEADA_EDITOR,
  RegistroBranchSugestao,
} from "../compartilhado/cliente_supabase_controle.ts";
import {
  obterArquivosModificadosBranch,
  excluirBranchRemota,
  criarPullRequestGithub,
} from "../compartilhado/cliente_github_bot.ts";
import {
  InterfaceRelatorSentry,
  obterDsnSentryPadrao,
  relatarErroSentry,
} from "../compartilhado/relator_sentry.ts";

export interface ContextoCreatePr {
  clienteSupabase?: SupabaseClient;
  octokitGithub?: any;
  fabricaOctokit?: (token?: string) => any;
  validarJwt?: (token: string) => Promise<DadosUsuarioAutenticado | null>;
  obterArquivosModificadosBranch?: (branch: string) => Promise<string[]>;
  excluirBranchRemota?: (branch: string) => Promise<boolean>;
  obterRegistroBranch?: (branch: string) => Promise<RegistroBranchSugestao | null>;
  criarPullRequestGithub?: (
    dados: {
      branch: string;
      titulo: string;
      descricao: string;
      nomeAutor: string;
      emailAutor: string;
    },
    octokitPersonalizado?: any,
    dono?: string,
    repositorio?: string,
    tokenUsuarioGithub?: string,
    fabricaOctokit?: (token?: string) => any,
  ) => Promise<{ numeroPr: number; urlPr: string }>;
  atualizarMetadadosPr?: (
    branch: string,
    dadosPr: { prNumber: number; prUrl: string },
  ) => Promise<boolean>;
  sentryDsn?: string;
  relatorSentry?: InterfaceRelatorSentry;
}

const CABECALHOS_CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept",
};

export async function processarRequisicaoCreatePr(
  requisicao: Request,
  contexto?: ContextoCreatePr,
): Promise<Response> {
  try {
    return await executarFluxoCreatePr(requisicao, contexto);
  } catch (erro: any) {
    console.error("Erro interno no create-pr:", erro);
    await relatarErroSentry(
      erro,
      {
        dsn: obterDsnSentryPadrao(contexto?.sentryDsn),
        servico: "supabase-create-pr",
        requisicao,
      },
      contexto?.relatorSentry,
    );
    return new Response(
      JSON.stringify({ erro: "Erro interno ao processar abertura de Pull Request." }),
      {
        status: 500,
        headers: {
          ...CABECALHOS_CORS,
          "Content-Type": "application/json",
        },
      },
    );
  }
}

async function executarFluxoCreatePr(
  requisicao: Request,
  contexto?: ContextoCreatePr,
): Promise<Response> {
  if (requisicao.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CABECALHOS_CORS });
  }

  if (requisicao.method !== "POST") {
    return new Response("Método não suportado.", {
      status: 405,
      headers: CABECALHOS_CORS,
    });
  }

  const cabecalhoAuth = requisicao.headers.get("Authorization");
  if (!cabecalhoAuth) {
    return new Response(
      JSON.stringify({ erro: "Não autorizado: token ausente." }),
      {
        status: 401,
        headers: {
          ...CABECALHOS_CORS,
          "Content-Type": "application/json",
          "WWW-Authenticate": 'Bearer realm="create-pr"',
        },
      },
    );
  }

  const funcaoValidarJwt =
    contexto?.validarJwt ||
    ((token: string) => validarTokenJwt(token, contexto?.clienteSupabase));
  const usuario = await funcaoValidarJwt(cabecalhoAuth);
  if (!usuario) {
    return new Response(
      JSON.stringify({ erro: "Não autorizado: token inválido ou expirado." }),
      {
        status: 401,
        headers: {
          ...CABECALHOS_CORS,
          "Content-Type": "application/json",
          "WWW-Authenticate": 'Bearer realm="create-pr"',
        },
      },
    );
  }

  if (usuario.editorBloqueado) {
    return new Response(
      JSON.stringify({ erro: MENSAGEM_CONTA_BLOQUEADA_EDITOR }),
      {
        status: 403,
        headers: {
          ...CABECALHOS_CORS,
          "Content-Type": "application/json",
        },
      },
    );
  }

  let corpoJson: Partial<RequisicaoCriarPullRequest>;
  try {
    corpoJson = await requisicao.json();
  } catch (_e) {
    return new Response(
      JSON.stringify({ erro: "Corpo da requisição inválido (JSON esperado)." }),
      {
        status: 400,
        headers: { ...CABECALHOS_CORS, "Content-Type": "application/json" },
      },
    );
  }

  const { branch, title, description, token_usuario_github, github_user_token } = corpoJson || {};
  const tokenUsuarioFinal = token_usuario_github || github_user_token;

  if (!branch || !title) {
    return new Response(
      JSON.stringify({
        erro: "Parâmetros obrigatórios ausentes: branch e title são necessários.",
      }),
      {
        status: 400,
        headers: { ...CABECALHOS_CORS, "Content-Type": "application/json" },
      },
    );
  }

  const validacaoBranch = validarNomeBranch(branch);
  if (!validacaoBranch.valida || !validacaoBranch.nomeBranch) {
    return new Response(
      JSON.stringify({ erro: `Nome de branch inválido: ${validacaoBranch.motivo}` }),
      {
        status: 400,
        headers: { ...CABECALHOS_CORS, "Content-Type": "application/json" },
      },
    );
  }

  const nomeSimplesBranch = validacaoBranch.nomeBranch;

  // Verifica posse da branch em sugestoes_branches ANTES de qualquer operação no GitHub (fail-closed)
  const funcaoObterRegistro =
    contexto?.obterRegistroBranch ||
    ((b: string) => obterRegistroBranch(b, contexto?.clienteSupabase));
  const registroExistente = await funcaoObterRegistro(nomeSimplesBranch);

  if (!registroExistente) {
    return new Response(
      JSON.stringify({
        erro: "Acesso negado: branch de sugestão não registrada ou sem vínculo de autoria.",
      }),
      {
        status: 403,
        headers: { ...CABECALHOS_CORS, "Content-Type": "application/json" },
      },
    );
  }

  const pertenceAoAutor =
    (Boolean(registroExistente.author_id) &&
      registroExistente.author_id === usuario.idUsuario) ||
    (Boolean(registroExistente.author_email) &&
      registroExistente.author_email.toLowerCase() === usuario.email.toLowerCase());
  if (!pertenceAoAutor) {
    return new Response(
      JSON.stringify({
        erro: "Acesso negado: apenas o autor original da branch pode abrir ou atualizar este Pull Request.",
      }),
      {
        status: 403,
        headers: { ...CABECALHOS_CORS, "Content-Type": "application/json" },
      },
    );
  }

  const funcaoObterArquivos =
    contexto?.obterArquivosModificadosBranch ||
    ((b: string) => obterArquivosModificadosBranch(b, "main", contexto?.octokitGithub));
  const funcaoExcluirBranch =
    contexto?.excluirBranchRemota ||
    ((b: string) => excluirBranchRemota(b, contexto?.octokitGithub));

  let arquivosModificados: string[];
  try {
    arquivosModificados = await funcaoObterArquivos(nomeSimplesBranch);
  } catch (erro: any) {
    await relatarErroSentry(
      erro,
      {
        dsn: obterDsnSentryPadrao(contexto?.sentryDsn),
        servico: "supabase-create-pr",
        requisicao,
        tags: { etapa: "inspecionar_branch_github" },
        extras: { branch: nomeSimplesBranch },
      },
      contexto?.relatorSentry,
    );
    const ehNaoEncontrada =
      erro?.status === 404 || String(erro?.message || "").includes("Not Found");
    const mensagemErro = ehNaoEncontrada
      ? `A branch '${nomeSimplesBranch}' não foi encontrada no GitHub; o envio dos commits (git push) não foi efetivado.`
      : `Falha ao inspecionar branch no GitHub: ${erro.message}`;
    return new Response(
      JSON.stringify({ erro: mensagemErro }),
      {
        status: 400,
        headers: { ...CABECALHOS_CORS, "Content-Type": "application/json" },
      },
    );
  }

  const validacaoEscopo = validarEscopoArquivos(arquivosModificados);
  if (!validacaoEscopo.valido) {
    // Violação de segurança: deleta a branch remota imediatamente
    await funcaoExcluirBranch(nomeSimplesBranch);
    const erroEscopo: ErroColaboracao = {
      erro: "Violação de segurança: apenas alterações dentro da pasta 'database/' são permitidas. A branch foi removida.",
      arquivos_invalidos: validacaoEscopo.arquivosForaDoEscopo,
    };
    return new Response(
      JSON.stringify(erroEscopo),
      {
        status: 400,
        headers: { ...CABECALHOS_CORS, "Content-Type": "application/json" },
      },
    );
  }

  if (registroExistente.pr_number && registroExistente.pr_url) {
    const respostaExistente: RespostaCriarPullRequest = {
      numero_pr: registroExistente.pr_number,
      url_pr: registroExistente.pr_url,
      pr_number: registroExistente.pr_number,
      pr_url: registroExistente.pr_url,
      atualizado: true,
    };
    return new Response(
      JSON.stringify(respostaExistente),
      {
        status: 200,
        headers: { ...CABECALHOS_CORS, "Content-Type": "application/json" },
      },
    );
  }

  const funcaoCriarPr = contexto?.criarPullRequestGithub || criarPullRequestGithub;
  const funcaoAtualizarMetadados =
    contexto?.atualizarMetadadosPr ||
    ((b: string, d: { prNumber: number; prUrl: string }) =>
      atualizarMetadadosPr(b, d, contexto?.clienteSupabase));

  const resultadoPr = await funcaoCriarPr(
    {
      branch: nomeSimplesBranch,
      titulo: title,
      descricao: description || "",
      nomeAutor: usuario.nomeCompleto,
      emailAutor: usuario.email,
    },
    contexto?.fabricaOctokit ? undefined : contexto?.octokitGithub,
    undefined,
    undefined,
    tokenUsuarioFinal,
    contexto?.fabricaOctokit,
  );

  const metadadosAtualizados = await funcaoAtualizarMetadados(nomeSimplesBranch, {
    prNumber: resultadoPr.numeroPr,
    prUrl: resultadoPr.urlPr,
  });

  if (!metadadosAtualizados) {
    await relatarErroSentry(
      new Error(`Falha ao atualizar metadados do PR #${resultadoPr.numeroPr} na branch '${nomeSimplesBranch}' em sugestoes_branches`),
      {
        dsn: obterDsnSentryPadrao(contexto?.sentryDsn),
        servico: "supabase-create-pr",
        requisicao,
        tags: { etapa: "atualizar_metadados_pr" },
        extras: { branch: nomeSimplesBranch, numeroPr: resultadoPr.numeroPr },
      },
      contexto?.relatorSentry,
    );
  }

  const respostaCriada: RespostaCriarPullRequest = {
    numero_pr: resultadoPr.numeroPr,
    url_pr: resultadoPr.urlPr,
    pr_number: resultadoPr.numeroPr,
    pr_url: resultadoPr.urlPr,
  };
  return new Response(
    JSON.stringify(respostaCriada),
    {
      status: 200,
      headers: { ...CABECALHOS_CORS, "Content-Type": "application/json" },
    },
  );
}

if (import.meta.main) {
  Deno.serve((req) => processarRequisicaoCreatePr(req));
}
