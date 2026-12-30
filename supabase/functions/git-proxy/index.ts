// SPDX-License-Identifier: MPL-2.0
// Copyright (C) 2026 Aresta Contributors

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  ROTA_GIT_PROXY_BASE,
  ROTA_GIT_PROXY_INFO_REFS,
  ROTA_GIT_PROXY_RECEIVE_PACK,
} from "../../../aresta_api/openapi/generated/ts/colaboracao.ts";
import {
  extrairComandosGit,
  extrairErrosResultadoReceivePack,
} from "../compartilhado/analisador_pkt_line.ts";
import { validarNomeBranch } from "../compartilhado/validador_regras_branch.ts";
import {
  validarTokenJwt,
  obterRegistroBranch,
  registrarNovaBranch,
  DadosUsuarioAutenticado,
  MENSAGEM_CONTA_BLOQUEADA_EDITOR,
  RegistroBranchSugestao,
} from "../compartilhado/cliente_supabase_controle.ts";
import {
  verificarBranchExisteNoGithub,
  obterTokenAutenticacaoGithub,
} from "../compartilhado/cliente_github_bot.ts";
import {
  InterfaceRelatorSentry,
  obterDsnSentryPadrao,
  relatarErroSentry,
} from "../compartilhado/relator_sentry.ts";

const URL_REPOSITORIO_GITHUB = "https://github.com/aresta-climb/aresta_db.git";
const SUFIXO_INFO_REFS = ROTA_GIT_PROXY_INFO_REFS.slice(ROTA_GIT_PROXY_BASE.length);
const SUFIXO_RECEIVE_PACK = ROTA_GIT_PROXY_RECEIVE_PACK.slice(ROTA_GIT_PROXY_BASE.length);
const SERVICO_GIT_PERMITIDO = "git-receive-pack";
export const LIMITE_BYTES_RECEIVE_PACK_PADRAO = 50 * 1024 * 1024;

export interface ContextoGitProxy {
  clienteSupabase?: SupabaseClient;
  octokitGithub?: any;
  validarJwt?: (token: string) => Promise<DadosUsuarioAutenticado | null>;
  verificarBranchExisteNoGithub?: (branch: string) => Promise<boolean>;
  obterRegistroBranch?: (branch: string) => Promise<RegistroBranchSugestao | null>;
  registrarNovaBranch?: (dados: {
    branchName: string;
    authorId: string | null;
    authorEmail: string;
    authorName: string;
  }) => Promise<RegistroBranchSugestao | null>;
  executarFetchGithub?: (url: string, init?: RequestInit) => Promise<Response>;
  limiteBytesReceivePack?: number;
  tokenBot?: string;
  sentryDsn?: string;
  relatorSentry?: InterfaceRelatorSentry;
}

const CABECALHOS_CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept",
};

export async function processarRequisicaoGitProxy(
  requisicao: Request,
  contexto?: ContextoGitProxy,
): Promise<Response> {
  try {
    return await executarFluxoGitProxy(requisicao, contexto);
  } catch (erro: any) {
    console.error("Erro interno no git-proxy:", erro);
    await relatarErroSentry(
      erro,
      {
        dsn: obterDsnSentryPadrao(contexto?.sentryDsn),
        servico: "supabase-git-proxy",
        requisicao,
      },
      contexto?.relatorSentry,
    );
    return new Response(
      "Erro interno no git-proxy.",
      {
        status: 500,
        headers: CABECALHOS_CORS,
      },
    );
  }
}

async function executarFluxoGitProxy(
  requisicao: Request,
  contexto?: ContextoGitProxy,
): Promise<Response> {
  if (requisicao.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CABECALHOS_CORS });
  }

  const cabecalhoAuth = requisicao.headers.get("Authorization");
  if (!cabecalhoAuth) {
    return new Response("Não autorizado: token ausente.", {
      status: 401,
      headers: {
        ...CABECALHOS_CORS,
        "WWW-Authenticate": 'Basic realm="git-proxy"',
      },
    });
  }

  const funcaoValidarJwt =
    contexto?.validarJwt ||
    ((token: string) => validarTokenJwt(token, contexto?.clienteSupabase));
  const usuario = await funcaoValidarJwt(cabecalhoAuth);
  if (!usuario) {
    return new Response("Não autorizado: token inválido ou expirado.", {
      status: 401,
      headers: {
        ...CABECALHOS_CORS,
        "WWW-Authenticate": 'Basic realm="git-proxy"',
      },
    });
  }

  if (usuario.editorBloqueado) {
    return new Response(MENSAGEM_CONTA_BLOQUEADA_EDITOR, {
      status: 403,
      headers: CABECALHOS_CORS,
    });
  }

  const urlRequisicao = new URL(requisicao.url);
  const funcaoFetchGithub = contexto?.executarFetchGithub || fetch;

  // 1. Rota GET /info/refs?service=git-receive-pack (estritamente push)
  if (requisicao.method === "GET") {
    const parametros = Array.from(urlRequisicao.searchParams.entries());
    const servicoSolicitado = urlRequisicao.searchParams.get("service");
    if (
      parametros.length !== 1 ||
      servicoSolicitado !== SERVICO_GIT_PERMITIDO
    ) {
      return new Response(
        "Requisição inválida: apenas o serviço git-receive-pack é permitido.",
        {
          status: 400,
          headers: CABECALHOS_CORS,
        },
      );
    }

    const tokenBot = contexto?.tokenBot || (await obterTokenAutenticacaoGithub());
    const credencialGithub = `Basic ${btoa(`x-access-token:${tokenBot}`)}`;
    const urlGithub = `${URL_REPOSITORIO_GITHUB}${SUFIXO_INFO_REFS}?service=${SERVICO_GIT_PERMITIDO}`;
    const respostaGithub = await funcaoFetchGithub(urlGithub, {
      method: "GET",
      headers: {
        "Authorization": credencialGithub,
        "Accept": "*/*",
      },
      signal: AbortSignal.timeout(15_000),
    });

    if (
      respostaGithub.status >= 500 ||
      respostaGithub.status === 401 ||
      respostaGithub.status === 403
    ) {
      await relatarErroSentry(
        new Error(`Falha no GitHub ao consultar info/refs (Status HTTP ${respostaGithub.status})`),
        {
          dsn: obterDsnSentryPadrao(contexto?.sentryDsn),
          servico: "supabase-git-proxy",
          requisicao,
          tags: { etapa: "info_refs", github_status: String(respostaGithub.status) },
        },
        contexto?.relatorSentry,
      );
    }

    const cabecalhosResposta = new Headers(respostaGithub.headers);
    Object.entries(CABECALHOS_CORS).forEach(([c, v]) => cabecalhosResposta.set(c, v));

    return new Response(respostaGithub.body, {
      status: respostaGithub.status,
      headers: cabecalhosResposta,
    });
  }

  // 2. Rota POST /git-receive-pack
  if (requisicao.method === "POST") {
    const limiteBytes =
      contexto?.limiteBytesReceivePack ?? LIMITE_BYTES_RECEIVE_PACK_PADRAO;
    const contentLengthHeader = requisicao.headers.get("Content-Length");
    if (contentLengthHeader) {
      const tamanhoDeclarado = Number(contentLengthHeader);
      if (Number.isFinite(tamanhoDeclarado) && tamanhoDeclarado > limiteBytes) {
        return new Response(
          "Payload excede o limite máximo permitido pelo git-proxy.",
          {
            status: 413,
            headers: CABECALHOS_CORS,
          },
        );
      }
    }

    const corpoArrayBuffer = await requisicao.arrayBuffer();
    if (corpoArrayBuffer.byteLength > limiteBytes) {
      return new Response(
        "Payload excede o limite máximo permitido pelo git-proxy.",
        {
          status: 413,
          headers: CABECALHOS_CORS,
        },
      );
    }
    const bufferCompleto = new Uint8Array(corpoArrayBuffer);

    const comandos = extrairComandosGit(bufferCompleto);
    if (comandos.length === 0) {
      return new Response("Requisição inválida: nenhum comando Git detectado.", {
        status: 400,
        headers: CABECALHOS_CORS,
      });
    }

    const funcaoVerificarExiste =
      contexto?.verificarBranchExisteNoGithub ||
      ((b: string) => verificarBranchExisteNoGithub(b, contexto?.octokitGithub));
    const funcaoObterRegistro =
      contexto?.obterRegistroBranch ||
      ((b: string) => obterRegistroBranch(b, contexto?.clienteSupabase));
    const funcaoRegistrarNova =
      contexto?.registrarNovaBranch ||
      ((dados: {
        branchName: string;
        authorId: string | null;
        authorEmail: string;
        authorName: string;
      }) => registrarNovaBranch(dados, contexto?.clienteSupabase));
    const branchesParaRegistrar: string[] = [];

    for (const cmd of comandos) {
      const validacao = validarNomeBranch(cmd.nomeReferencia);
      if (!validacao.valida || !validacao.nomeBranch) {
        return new Response(`Acesso negado: ${validacao.motivo}`, {
          status: 403,
          headers: CABECALHOS_CORS,
        });
      }

      const nomeSimplesBranch = validacao.nomeBranch;

      if (cmd.ehCriacao) {
        const jaExisteNoGithub = await funcaoVerificarExiste(nomeSimplesBranch);
        const jaExisteNoBanco = await funcaoObterRegistro(nomeSimplesBranch);

        if (jaExisteNoGithub || jaExisteNoBanco) {
          return new Response("Conflito: a branch de sugestão já existe.", {
            status: 409,
            headers: CABECALHOS_CORS,
          });
        }

        branchesParaRegistrar.push(nomeSimplesBranch);
      } else {
        // Atualização de branch existente: exige registro de autoria (fail-closed)
        const registro = await funcaoObterRegistro(nomeSimplesBranch);
        if (!registro) {
          return new Response(
            "Acesso negado: branch não registrada ou sem vínculo de autoria.",
            {
              status: 403,
              headers: CABECALHOS_CORS,
            },
          );
        }
        const pertenceAoAutor =
          (Boolean(registro.author_id) &&
            registro.author_id === usuario.idUsuario) ||
          (Boolean(registro.author_email) &&
            registro.author_email.toLowerCase() === usuario.email.toLowerCase());
        if (!pertenceAoAutor) {
          return new Response("Acesso negado: esta sugestão pertence a outro autor.", {
            status: 403,
            headers: CABECALHOS_CORS,
          });
        }
      }
    }

    const tokenBot = contexto?.tokenBot || (await obterTokenAutenticacaoGithub());
    const credencialGithub = `Basic ${btoa(`x-access-token:${tokenBot}`)}`;

    // Encaminha o tráfego para o GitHub com credenciais do Bot
    const urlGithub = `${URL_REPOSITORIO_GITHUB}${SUFIXO_RECEIVE_PACK}`;
    const respostaGithub = await funcaoFetchGithub(urlGithub, {
      method: "POST",
      headers: {
        "Authorization": credencialGithub,
        "Content-Type": "application/x-git-receive-pack-request",
        "Accept": "application/x-git-receive-pack-result",
      },
      body: bufferCompleto,
      signal: AbortSignal.timeout(15_000),
    });

    const bytesResposta = new Uint8Array(await respostaGithub.arrayBuffer());

    if (
      respostaGithub.status >= 500 ||
      respostaGithub.status === 401 ||
      respostaGithub.status === 403
    ) {
      await relatarErroSentry(
        new Error(`Falha no GitHub ao executar git-receive-pack (Status HTTP ${respostaGithub.status})`),
        {
          dsn: obterDsnSentryPadrao(contexto?.sentryDsn),
          servico: "supabase-git-proxy",
          requisicao,
          tags: { etapa: "git_receive_pack", github_status: String(respostaGithub.status) },
        },
        contexto?.relatorSentry,
      );
    }

    const errosReceivePack = extrairErrosResultadoReceivePack(bytesResposta);
    if (errosReceivePack.length > 0) {
      await relatarErroSentry(
        new Error(`Rejeição no git-receive-pack do GitHub: ${errosReceivePack.join("; ")}`),
        {
          dsn: obterDsnSentryPadrao(contexto?.sentryDsn),
          servico: "supabase-git-proxy",
          requisicao,
          tags: { etapa: "git_receive_pack_ref" },
          extras: { branches: branchesParaRegistrar, erros: errosReceivePack },
        },
        contexto?.relatorSentry,
      );
    } else if (respostaGithub.ok) {
      for (const nomeSimplesBranch of branchesParaRegistrar) {
        const registroCriado = await funcaoRegistrarNova({
          branchName: nomeSimplesBranch,
          authorId: usuario.idUsuario,
          authorEmail: usuario.email,
          authorName: usuario.nomeCompleto,
        });
        if (!registroCriado) {
          await relatarErroSentry(
            new Error(
              `Falha ao registrar nova branch '${nomeSimplesBranch}' em sugestoes_branches no Supabase`,
            ),
            {
              dsn: obterDsnSentryPadrao(contexto?.sentryDsn),
              servico: "supabase-git-proxy",
              requisicao,
              tags: { etapa: "registrar_nova_branch" },
              extras: { branch: nomeSimplesBranch },
            },
            contexto?.relatorSentry,
          );
        }
      }
    }

    const cabecalhosResposta = new Headers(respostaGithub.headers);
    Object.entries(CABECALHOS_CORS).forEach(([c, v]) => cabecalhosResposta.set(c, v));

    return new Response(bytesResposta, {
      status: respostaGithub.status,
      headers: cabecalhosResposta,
    });
  }

  return new Response("Método não suportado.", { status: 405, headers: CABECALHOS_CORS });
}

if (import.meta.main) {
  Deno.serve((req) => processarRequisicaoGitProxy(req));
}
