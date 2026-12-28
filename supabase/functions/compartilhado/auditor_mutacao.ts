// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Motor leve e nativo em Deno (zero dependências externas) de Mutation Testing para os
 * módulos críticos de segurança, criptografia e protocolo do `aresta_backend`.
 *
 * Executa cada mutante em sandbox temporária via `deno.json` com `imports` redirecionando
 * exclusivamente a URL `file://` do módulo alvo para o arquivo mutado em `Deno.makeTempDir()`,
 * garantindo que nenhum arquivo do repositório em disco seja alterado durante a auditoria.
 */

export interface AlvoMutacaoBackend {
  arquivoFonte: string;
  arquivoTeste: string;
}

export interface MutanteCodigo {
  id: string;
  linha: number;
  operador: "igualdade" | "logico" | "fronteira" | "booleano" | "negacao";
  original: string;
  mutado: string;
  codigoMutado: string;
}

export interface ResultadoMutacaoAlvo {
  arquivoFonte: string;
  totalMutantes: number;
  eliminados: number;
  sobreviventes: MutanteCodigo[];
  scorePercentual: number;
}

export interface OpcoesCliAuditorMutacao {
  alvos?: readonly AlvoMutacaoBackend[];
  avaliarAlvo?: (alvo: AlvoMutacaoBackend) => Promise<ResultadoMutacaoAlvo>;
  imprimir?: (mensagem: string) => void;
  existeArquivo?: (caminhoRelativo: string) => boolean;
  listarArquivosModificadosGit?: (baseSha: string) => Promise<string[]>;
}

export const ALVOS_MUTACAO_CRITICOS: readonly AlvoMutacaoBackend[] = [
  {
    arquivoFonte: "supabase/functions/compartilhado/validador_escopo_arquivos.ts",
    arquivoTeste: "supabase/functions/compartilhado/validador_escopo_arquivos_test.ts",
  },
  {
    arquivoFonte: "supabase/functions/compartilhado/validador_regras_branch.ts",
    arquivoTeste: "supabase/functions/compartilhado/validador_regras_branch_test.ts",
  },
  {
    arquivoFonte: "supabase/functions/compartilhado/analisador_pkt_line.ts",
    arquivoTeste: "supabase/functions/compartilhado/analisador_pkt_line_test.ts",
  },
  {
    arquivoFonte: "cloudflare/fixalog/src/extrator_indice_epub.ts",
    arquivoTeste: "cloudflare/fixalog/test/extrator_indice_epub.test.ts",
  },
  {
    arquivoFonte: "cloudflare/fixalog/src/verificador_assinatura_laudo.ts",
    arquivoTeste: "cloudflare/fixalog/test/verificador_assinatura_laudo.test.ts",
  },
  {
    arquivoFonte: "cloudflare/previa/src/validador_jwt.ts",
    arquivoTeste: "cloudflare/previa/test/validador_jwt_test.ts",
  },
  {
    arquivoFonte: "scripts/backups/criptografador_age.ts",
    arquivoTeste: "scripts/backups/criptografador_age_test.ts",
  },
  {
    arquivoFonte: "scripts/backups/manifesto_backup.ts",
    arquivoTeste: "scripts/backups/manifesto_backup_test.ts",
  },
  {
    arquivoFonte: "scripts/backups/orquestrador_backups_drive.ts",
    arquivoTeste: "scripts/backups/orquestrador_backups_drive_test.ts",
  },
  {
    arquivoFonte: "scripts/backups/restaurar_objetos_backup.ts",
    arquivoTeste: "scripts/backups/restaurar_objetos_backup_test.ts",
  },
  {
    arquivoFonte: "scripts/backups/purgar_emergencia_drive.ts",
    arquivoTeste: "scripts/backups/purgar_emergencia_drive_test.ts",
  },
];

const REGRAS_MUTACAO: ReadonlyArray<{
  operador: MutanteCodigo["operador"];
  regex: RegExp;
  substituir: (match: string) => string;
}> = [
  {
    operador: "igualdade",
    regex: /(?<![=!])===(?!=)/,
    substituir: () => "!==",
  },
  {
    operador: "igualdade",
    regex: /!==/,
    substituir: () => "===",
  },
  {
    operador: "logico",
    regex: /&&/,
    substituir: () => "||",
  },
  {
    operador: "fronteira",
    regex: />=/,
    substituir: () => ">",
  },
  {
    operador: "fronteira",
    regex: /<=/,
    substituir: () => "<",
  },
  {
    operador: "booleano",
    regex: /\breturn\s+false\b/,
    substituir: () => "return true",
  },
  {
    operador: "booleano",
    regex: /\bvalido:\s*false\b/,
    substituir: () => "valido: true",
  },
  {
    operador: "negacao",
    regex: /\bif\s*\(\s*!([a-zA-Z_$][\w$.]*)\s*\)/,
    substituir: (m) => m.replace("!", ""),
  },
];

function linhaEhIgnoravelParaMutacao(linhaTrim: string): boolean {
  if (!linhaTrim) return true;
  if (
    linhaTrim.startsWith("//") ||
    linhaTrim.startsWith("*") ||
    linhaTrim.startsWith("import ") ||
    linhaTrim.startsWith("export type ") ||
    linhaTrim.startsWith("export interface ") ||
    linhaTrim.startsWith("interface ") ||
    linhaTrim.startsWith("type ") ||
    linhaTrim.startsWith("console.")
  ) {
    return true;
  }
  return false;
}

/**
 * Gera mutantes semânticos determinísticos sobre linhas executáveis de um arquivo TypeScript.
 */
export function gerarMutantesCodigo(
  codigoFonte: string,
  limiteMutantes = 60,
): MutanteCodigo[] {
  const linhas = codigoFonte.split(/\r?\n/);
  const mutantes: MutanteCodigo[] = [];
  let dentroComentarioBloco = false;

  for (let idx = 0; idx < linhas.length; idx++) {
    const linhaOriginal = linhas[idx];
    const trim = linhaOriginal.trim();

    if (dentroComentarioBloco) {
      if (trim.includes("*/")) dentroComentarioBloco = false;
      continue;
    }
    if (trim.startsWith("/*")) {
      if (!trim.includes("*/")) dentroComentarioBloco = true;
      continue;
    }
    if (linhaEhIgnoravelParaMutacao(trim)) {
      continue;
    }

    for (const regra of REGRAS_MUTACAO) {
      if (!regra.regex.test(linhaOriginal)) continue;

      const linhaMutada = linhaOriginal.replace(regra.regex, regra.substituir);
      const copiaLinhas = [...linhas];
      copiaLinhas[idx] = linhaMutada;

      mutantes.push({
        id: `L${idx + 1}:${regra.operador}:${mutantes.length + 1}`,
        linha: idx + 1,
        operador: regra.operador,
        original: trim,
        mutado: linhaMutada.trim(),
        codigoMutado: copiaLinhas.join("\n"),
      });

      if (mutantes.length >= limiteMutantes) {
        return mutantes;
      }
    }
  }

  return mutantes;
}

function calcularScore(eliminados: number, total: number): number {
  if (total <= 0) return 100;
  return Math.round((eliminados / total) * 1000) / 10;
}

/**
 * Avalia uma lista de mutantes usando uma função executora (`true` = mutante eliminado,
 * `false` = mutante sobreviveu) com concorrência limitada.
 */
export async function avaliarMutantesEmMemoria(
  arquivoFonte: string,
  mutantes: readonly MutanteCodigo[],
  executarMutante: (mutante: MutanteCodigo) => Promise<boolean>,
  concorrencia = 4,
): Promise<ResultadoMutacaoAlvo> {
  const sobreviventes: MutanteCodigo[] = [];
  let cursor = 0;

  const trabalhadores = Array.from(
    { length: Math.min(Math.max(1, concorrencia), Math.max(1, mutantes.length)) },
    async () => {
      while (cursor < mutantes.length) {
        const atual = mutantes[cursor++];
        const eliminado = await executarMutante(atual);
        if (!eliminado) {
          sobreviventes.push(atual);
        }
      }
    },
  );

  await Promise.all(trabalhadores);
  sobreviventes.sort((a, b) => a.linha - b.linha);

  const eliminados = mutantes.length - sobreviventes.length;
  return {
    arquivoFonte,
    totalMutantes: mutantes.length,
    eliminados,
    sobreviventes,
    scorePercentual: calcularScore(eliminados, mutantes.length),
  };
}

function caminhoParaUrlFile(caminhoAbsoluto: string): string {
  return caminhoAbsoluto.replaceAll("\\", "/").replace(/^\/?/, "file:///");
}

/**
 * Executa Mutation Testing real para um alvo em sandbox temporária sem alterar o workspace,
 * redirecionando o módulo fonte via `imports` em um `deno.json` temporário.
 */
export async function avaliarAlvoEmSandboxDeno(
  alvo: AlvoMutacaoBackend,
  raizRepositorio: string,
  limiteMutantesPorArquivo = 60,
): Promise<ResultadoMutacaoAlvo> {
  const caminhoAbsFonte = `${raizRepositorio}/${alvo.arquivoFonte}`;
  const caminhoAbsTeste = `${raizRepositorio}/${alvo.arquivoTeste}`;
  const caminhoDenoJsonBase = `${raizRepositorio}/supabase/functions/deno.json`;

  const codigoFonte = await Deno.readTextFile(caminhoAbsFonte);
  const denoJsonBase = JSON.parse(await Deno.readTextFile(caminhoDenoJsonBase)) as {
    imports?: Record<string, string>;
    compilerOptions?: Record<string, unknown>;
  };

  const urlFonteOriginal = caminhoParaUrlFile(caminhoAbsFonte);
  const mutantes = gerarMutantesCodigo(codigoFonte, limiteMutantesPorArquivo);
  const dirTemp = await Deno.makeTempDir({ prefix: "aresta-mutacao-" });

  try {
    return await avaliarMutantesEmMemoria(
      alvo.arquivoFonte,
      mutantes,
      async (mutante) => {
        const arqMutado = `${dirTemp}/${mutante.id.replaceAll(":", "_")}.ts`;
        const cfgMutado = `${dirTemp}/${mutante.id.replaceAll(":", "_")}.json`;
        await Deno.writeTextFile(arqMutado, mutante.codigoMutado);

        const cfg = {
          ...denoJsonBase,
          imports: Object.assign({}, denoJsonBase.imports, {
            [urlFonteOriginal]: caminhoParaUrlFile(arqMutado),
          }),
        };
        await Deno.writeTextFile(cfgMutado, JSON.stringify(cfg));

        const cmd = new Deno.Command(Deno.execPath(), {
          args: [
            "test",
            "-A",
            "--no-check",
            "--fail-fast",
            "--config",
            cfgMutado,
            caminhoAbsTeste,
          ],
          cwd: raizRepositorio,
          stdout: "null",
          stderr: "null",
        });
        const saida = await cmd.output();
        return !saida.success;
      },
      4,
    );
  } finally {
    await Deno.remove(dirTemp, { recursive: true }).catch(() => {});
  }
}

/**
 * Formata o resumo tabular e lista de mutantes sobreviventes para o console e CI.
 */
export function formatarRelatorioMutacao(
  resultados: readonly ResultadoMutacaoAlvo[],
  minScore: number,
): string {
  let totalMutantes = 0;
  let totalEliminados = 0;
  const linhas: string[] = [];

  for (const res of resultados) {
    totalMutantes += res.totalMutantes;
    totalEliminados += res.eliminados;
    linhas.push(
      `  - ${res.arquivoFonte}: ${res.scorePercentual.toFixed(1)}% (${res.eliminados}/${res.totalMutantes} eliminados)`,
    );
    for (const s of res.sobreviventes) {
      linhas.push(
        `      [Sobrevivente] L${s.linha} (${s.operador}): ${s.original}  ==>  ${s.mutado}`,
      );
    }
  }

  const scoreGlobal = calcularScore(totalEliminados, totalMutantes);
  const status = scoreGlobal >= minScore ? "APROVADO" : "REPROVADO";
  return [
    `[Auditoria Mutação Backend: ${status}] Score Global: ${scoreGlobal.toFixed(1)}% (${totalEliminados}/${totalMutantes}, mínimo ${minScore.toFixed(1)}%)`,
    ...linhas,
  ].join("\n");
}

/**
 * Resolve arquivos-fonte TypeScript modificados em alvos de mutação com teste espelhado 1:1,
 * excluindo testes, fakes, declarações `.d.ts`, submódulos e arquivos já presentes em `alvosJaIncluidos`.
 */
export function resolverAlvosModificados(
  caminhosModificados: readonly string[],
  existeArquivo: (caminhoRelativo: string) => boolean,
  alvosJaIncluidos: readonly AlvoMutacaoBackend[] = ALVOS_MUTACAO_CRITICOS,
): AlvoMutacaoBackend[] {
  const fontesIncluidas = new Set<string>(alvosJaIncluidos.map((a) => a.arquivoFonte));
  const resolvidos: AlvoMutacaoBackend[] = [];

  for (const caminhoBruto of caminhosModificados) {
    const caminho = caminhoBruto.trim().replaceAll("\\", "/").replace(/^\.\//, "");
    if (
      !caminho.endsWith(".ts") ||
      caminho.endsWith("_test.ts") ||
      caminho.endsWith(".test.ts") ||
      caminho.endsWith("_fake.ts") ||
      caminho.endsWith(".d.ts") ||
      caminho.startsWith("aresta_api/") ||
      fontesIncluidas.has(caminho)
    ) {
      continue;
    }

    const candidatosTeste: string[] = [];
    const matchWorker = caminho.match(/^(cloudflare\/[^/]+)\/src\/(.+)\.ts$/);
    if (matchWorker) {
      const [, dirWorker, nomeRel] = matchWorker;
      candidatosTeste.push(
        `${dirWorker}/test/${nomeRel}.test.ts`,
        `${dirWorker}/test/${nomeRel}_test.ts`,
      );
    } else if (
      caminho.startsWith("supabase/functions/") ||
      caminho.startsWith("gcp/vm-servicos/") ||
      caminho.startsWith("scripts/compartilhado/") ||
      caminho.startsWith("scripts/backups/") ||
      caminho.startsWith("scripts/datalake/") ||
      caminho.startsWith("scripts/migracoes/")
    ) {
      candidatosTeste.push(caminho.replace(/\.ts$/, "_test.ts"));
    }

    const testeEncontrado = candidatosTeste.find((c) => existeArquivo(c));
    if (testeEncontrado) {
      fontesIncluidas.add(caminho);
      resolvidos.push({ arquivoFonte: caminho, arquivoTeste: testeEncontrado });
    }
  }

  return resolvidos;
}

function existeArquivoNoDisco(raizRepositorio: string, caminhoRelativo: string): boolean {
  try {
    return Deno.statSync(`${raizRepositorio}/${caminhoRelativo}`).isFile;
  } catch {
    return false;
  }
}

async function listarModificadosGitPadrao(
  raizRepositorio: string,
  baseSha: string,
): Promise<string[]> {
  const cmd = new Deno.Command("git", {
    args: ["diff", "--name-only", `${baseSha}...HEAD`],
    cwd: raizRepositorio,
    stdout: "piped",
    stderr: "piped",
  });
  const saida = await cmd.output();
  if (!saida.success) {
    return [];
  }
  return new TextDecoder()
    .decode(saida.stdout)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
}

/**
 * Orquestra a CLI de Mutation Testing retornando `0` (aprovado) ou `1` (reprovado).
 */
export async function executarCliAuditorMutacao(
  args: readonly string[],
  opcoes: OpcoesCliAuditorMutacao = {},
): Promise<number> {
  let minScore = 80;
  let filtroAlvo = "";
  let baseSha = "";
  const arquivosModificadosCli: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--min-score" && args[i + 1]) {
      minScore = Number(args[++i]);
    } else if (args[i] === "--alvo" && args[i + 1]) {
      filtroAlvo = args[++i];
    } else if (args[i] === "--base-sha" && args[i + 1]) {
      baseSha = args[++i].trim();
    } else if (args[i] === "--arquivos-modificados" && args[i + 1]) {
      for (const item of args[++i].split(",")) {
        if (item.trim()) arquivosModificadosCli.push(item.trim());
      }
    }
  }

  const imprimir = opcoes.imprimir ?? ((m: string) => console.log(m));
  const raizRepositorio = Deno.cwd().replaceAll("\\", "/");
  const existeArquivo = opcoes.existeArquivo ??
    ((caminho: string) => existeArquivoNoDisco(raizRepositorio, caminho));
  const alvosBase = [...(opcoes.alvos ?? ALVOS_MUTACAO_CRITICOS)];

  const modificados = [...arquivosModificadosCli];
  if (baseSha) {
    const listarGit = opcoes.listarArquivosModificadosGit ??
      ((sha: string) => listarModificadosGitPadrao(raizRepositorio, sha));
    modificados.push(...(await listarGit(baseSha)));
  }
  if (modificados.length > 0) {
    alvosBase.push(...resolverAlvosModificados(modificados, existeArquivo, alvosBase));
  }

  const alvos = filtroAlvo
    ? alvosBase.filter((a) => a.arquivoFonte.includes(filtroAlvo))
    : alvosBase;
  const avaliar = opcoes.avaliarAlvo ??
    ((alvo: AlvoMutacaoBackend) => avaliarAlvoEmSandboxDeno(alvo, raizRepositorio));

  const resultados: ResultadoMutacaoAlvo[] = [];
  for (const alvo of alvos) {
    resultados.push(await avaliar(alvo));
  }

  imprimir(formatarRelatorioMutacao(resultados, minScore));
  const totalMutantes = resultados.reduce((acc, r) => acc + r.totalMutantes, 0);
  const totalEliminados = resultados.reduce((acc, r) => acc + r.eliminados, 0);
  const scoreGlobal = calcularScore(totalEliminados, totalMutantes);
  return scoreGlobal >= minScore ? 0 : 1;
}

if (import.meta.main) {
  Deno.exit(await executarCliAuditorMutacao(Deno.args));
}
