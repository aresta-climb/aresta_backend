// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

export interface PullRequestRegistradoFake {
  numeroPr: number;
  urlPr: string;
  owner: string;
  repo: string;
  titulo: string;
  corpo: string;
  head: string;
  base: string;
  tokenUsado?: string;
}

/**
 * Biblioteca Fake determinística em memória para a fronteira da API GitHub (Octokit)
 * consumida por `cliente_github_bot.ts`, `create-pr` e `git-proxy`.
 */
export class ClienteGithubBotFake {
  public readonly branches = new Map<string, string[]>();
  public readonly pullRequests = new Map<string, PullRequestRegistradoFake>();
  public readonly branchesExcluidas: string[] = [];
  public readonly tokensRejeitados = new Set<string>();
  public proximoNumeroPr = 42;
  public forcarErroGetBranch500 = false;
  public forcarErroCompare: Error | null = null;
  public forcarErroDeleteRef = false;
  public forcarErroCreatePr: Error | null = null;

  registrarBranch(nomeBranch: string, arquivosModificados: string[] = []): void {
    const limpa = nomeBranch.replace(/^refs\/heads\//, "");
    this.branches.set(limpa, [...arquivosModificados]);
  }

  registrarPullRequestExistente(pr: PullRequestRegistradoFake): void {
    this.pullRequests.set(`${pr.owner}:${pr.head}`, { ...pr });
  }

  comoOctokit(tokenUsado?: string): {
    rest: {
      repos: {
        getBranch: (params: {
          owner: string;
          repo: string;
          branch: string;
        }) => Promise<{ status: number; data: { name: string } }>;
        compareCommits: (params: {
          owner: string;
          repo: string;
          base: string;
          head: string;
        }) => Promise<{ status: number; data: { files: Array<{ filename: string }> } }>;
      };
      git: {
        deleteRef: (params: {
          owner: string;
          repo: string;
          ref: string;
        }) => Promise<{ status: number }>;
      };
      pulls: {
        create: (params: {
          owner: string;
          repo: string;
          title: string;
          head: string;
          base: string;
          body: string;
        }) => Promise<{ status: number; data: { number: number; html_url: string } }>;
        list: (params: {
          owner: string;
          repo: string;
          head: string;
          state: string;
        }) => Promise<{ data: Array<{ number: number; html_url: string }> }>;
      };
    };
  } {
    return {
      rest: {
        repos: {
          getBranch: async ({ branch }) => {
            if (this.forcarErroGetBranch500) {
              const erro = new Error("GitHub API Network Failure / 500") as Error & {
                status?: number;
              };
              erro.status = 500;
              throw erro;
            }
            if (!this.branches.has(branch)) {
              const erro = new Error("Not Found") as Error & { status?: number };
              erro.status = 404;
              throw erro;
            }
            return { status: 200, data: { name: branch } };
          },
          compareCommits: async ({ head }) => {
            if (this.forcarErroCompare) {
              throw this.forcarErroCompare;
            }
            const arquivos = this.branches.get(head);
            if (!arquivos) {
              const erro = new Error("Not Found") as Error & { status?: number };
              erro.status = 404;
              throw erro;
            }
            return {
              status: 200,
              data: { files: arquivos.map((filename) => ({ filename })) },
            };
          },
        },
        git: {
          deleteRef: async ({ ref }) => {
            if (this.forcarErroDeleteRef) {
              throw new Error("Falha simulada ao excluir ref");
            }
            const limpa = ref.replace(/^heads\//, "");
            this.branches.delete(limpa);
            this.branchesExcluidas.push(limpa);
            return { status: 204 };
          },
        },
        pulls: {
          create: async ({ owner, repo, title, head, base, body }) => {
            if (tokenUsado && this.tokensRejeitados.has(tokenUsado)) {
              const erro = new Error("Bad credentials") as Error & { status?: number };
              erro.status = 401;
              throw erro;
            }
            if (this.forcarErroCreatePr) {
              throw this.forcarErroCreatePr;
            }
            const chave = `${owner}:${head}`;
            if (this.pullRequests.has(chave)) {
              const erro = new Error(
                `A pull request already exists for ${chave}`,
              ) as Error & { status?: number };
              erro.status = 422;
              throw erro;
            }
            const numeroPr = this.proximoNumeroPr++;
            const urlPr = `https://github.com/${owner}/${repo}/pull/${numeroPr}`;
            this.pullRequests.set(chave, {
              numeroPr,
              urlPr,
              owner,
              repo,
              titulo: title,
              corpo: body,
              head,
              base,
              tokenUsado,
            });
            return { status: 201, data: { number: numeroPr, html_url: urlPr } };
          },
          list: async ({ head }) => {
            const existente = this.pullRequests.get(head);
            return {
              data: existente
                ? [{ number: existente.numeroPr, html_url: existente.urlPr }]
                : [],
            };
          },
        },
      },
    };
  }
}
