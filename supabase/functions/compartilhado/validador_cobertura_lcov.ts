// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Biblioteca e CLI para análise de relatórios LCOV (gerados por `deno coverage --lcov`)
 * e aplicação de portões bloqueantes de cobertura no CI (global e por módulo crítico).
 */

export interface CoberturaArquivoLcov {
  caminho: string;
  linhasTotal: number;
  linhasCobertas: number;
  branchesTotal: number;
  branchesCobertos: number;
}

export interface RegraModuloCritico {
  sufixoCaminho: string;
  minLinhas: number;
}

export interface OpcoesAvaliacaoCobertura {
  minLinhas: number;
  minBranches?: number;
  criticos?: readonly RegraModuloCritico[];
}

export interface ResultadoAvaliacaoCobertura {
  aprovado: boolean;
  totalArquivos: number;
  linhasTotal: number;
  linhasCobertas: number;
  percentualLinhas: number;
  branchesTotal: number;
  branchesCobertos: number;
  percentualBranches: number;
  violacoes: string[];
}

export interface OpcoesCliValidadorCobertura {
  lerArquivo?: (caminho: string) => Promise<string>;
  imprimir?: (mensagem: string) => void;
}

function calcularPercentual(cobertos: number, total: number): number {
  if (total <= 0) return 100;
  return Math.round((cobertos / total) * 1000) / 10;
}

/**
 * Analisa texto LCOV (compatível com Deno/V8) extraindo linhas e branches por arquivo.
 */
export function analisarLcov(conteudo: string): CoberturaArquivoLcov[] {
  const registros: CoberturaArquivoLcov[] = [];
  let atual:
    | {
      caminho: string;
      lf?: number;
      lh?: number;
      brf?: number;
      brh?: number;
      daTotal: number;
      daCobertas: number;
      brdaTotal: number;
      brdaCobertos: number;
    }
    | null = null;

  for (const linhaBruta of conteudo.split(/\r?\n/)) {
    const linha = linhaBruta.trim();
    if (!linha) continue;

    if (linha.startsWith("SF:")) {
      atual = {
        caminho: linha.slice(3).replaceAll("\\", "/"),
        daTotal: 0,
        daCobertas: 0,
        brdaTotal: 0,
        brdaCobertos: 0,
      };
      continue;
    }

    if (!atual) continue;

    if (linha === "end_of_record") {
      registros.push({
        caminho: atual.caminho,
        linhasTotal: atual.lf ?? atual.daTotal,
        linhasCobertas: atual.lh ?? atual.daCobertas,
        branchesTotal: atual.brf ?? atual.brdaTotal,
        branchesCobertos: atual.brh ?? atual.brdaCobertos,
      });
      atual = null;
      continue;
    }

    if (linha.startsWith("LF:")) {
      atual.lf = Number(linha.slice(3));
    } else if (linha.startsWith("LH:")) {
      atual.lh = Number(linha.slice(3));
    } else if (linha.startsWith("BRF:")) {
      atual.brf = Number(linha.slice(4));
    } else if (linha.startsWith("BRH:")) {
      atual.brh = Number(linha.slice(4));
    } else if (linha.startsWith("DA:")) {
      const partes = linha.slice(3).split(",");
      atual.daTotal++;
      if (Number(partes[1]) > 0) atual.daCobertas++;
    } else if (linha.startsWith("BRDA:")) {
      const partes = linha.slice(5).split(",");
      atual.brdaTotal++;
      const contagem = partes[3];
      if (contagem && contagem !== "-" && Number(contagem) > 0) {
        atual.brdaCobertos++;
      }
    }
  }

  return registros;
}

/**
 * Avalia se os percentuais agregados e os módulos críticos cumprem os pisos configurados.
 */
export function avaliarLimitesCobertura(
  arquivos: readonly CoberturaArquivoLcov[],
  opcoes: OpcoesAvaliacaoCobertura,
): ResultadoAvaliacaoCobertura {
  const violacoes: string[] = [];

  if (arquivos.length === 0) {
    return {
      aprovado: false,
      totalArquivos: 0,
      linhasTotal: 0,
      linhasCobertas: 0,
      percentualLinhas: 0,
      branchesTotal: 0,
      branchesCobertos: 0,
      percentualBranches: 0,
      violacoes: [
        "Nenhum arquivo encontrado no relatório LCOV (falha fail-closed).",
      ],
    };
  }

  let linhasTotal = 0;
  let linhasCobertas = 0;
  let branchesTotal = 0;
  let branchesCobertos = 0;

  for (const arq of arquivos) {
    linhasTotal += arq.linhasTotal;
    linhasCobertas += arq.linhasCobertas;
    branchesTotal += arq.branchesTotal;
    branchesCobertos += arq.branchesCobertos;
  }

  const percentualLinhas = calcularPercentual(linhasCobertas, linhasTotal);
  const percentualBranches = calcularPercentual(branchesCobertos, branchesTotal);

  if (percentualLinhas < opcoes.minLinhas) {
    violacoes.push(
      `Cobertura global de linhas (${percentualLinhas.toFixed(1)}%) abaixo do piso mínimo (${opcoes.minLinhas.toFixed(1)}%).`,
    );
  }

  if (
    opcoes.minBranches !== undefined &&
    percentualBranches < opcoes.minBranches
  ) {
    violacoes.push(
      `Cobertura global de branches (${percentualBranches.toFixed(1)}%) abaixo do piso mínimo (${opcoes.minBranches.toFixed(1)}%).`,
    );
  }

  for (const regra of opcoes.criticos ?? []) {
    const correspondencias = arquivos.filter((arq) =>
      arq.caminho.endsWith(regra.sufixoCaminho)
    );
    for (const arq of correspondencias) {
      const pct = calcularPercentual(arq.linhasCobertas, arq.linhasTotal);
      if (pct < regra.minLinhas) {
        violacoes.push(
          `Módulo crítico "${arq.caminho}" com ${pct.toFixed(1)}% de linhas (mínimo exigido: ${regra.minLinhas.toFixed(1)}%).`,
        );
      }
    }
  }

  return {
    aprovado: violacoes.length === 0,
    totalArquivos: arquivos.length,
    linhasTotal,
    linhasCobertas,
    percentualLinhas,
    branchesTotal,
    branchesCobertos,
    percentualBranches,
    violacoes,
  };
}

/**
 * Formata o resumo textual do portão de cobertura para o log do CI.
 */
export function formatarRelatorioCobertura(
  resultado: ResultadoAvaliacaoCobertura,
): string {
  const status = resultado.aprovado ? "APROVADO" : "REPROVADO";
  const linhas = [
    `[Gate Cobertura LCOV: ${status}] Arquivos: ${resultado.totalArquivos} | Linhas: ${resultado.percentualLinhas.toFixed(1)}% (${resultado.linhasCobertas}/${resultado.linhasTotal}) | Branches: ${resultado.percentualBranches.toFixed(1)}% (${resultado.branchesCobertos}/${resultado.branchesTotal})`,
  ];
  for (const v of resultado.violacoes) {
    linhas.push(`  - ${v}`);
  }
  return linhas.join("\n");
}

/**
 * Executa a CLI do validador de cobertura LCOV retornando código de saída (`0` ou `1`).
 */
export async function executarCliValidadorCobertura(
  args: readonly string[],
  opcoes: OpcoesCliValidadorCobertura = {},
): Promise<number> {
  const lerArquivo = opcoes.lerArquivo ??
    ((caminho: string) => Deno.readTextFile(caminho));
  const imprimir = opcoes.imprimir ?? ((m: string) => console.log(m));

  let caminhoLcov = "";
  let minLinhas = 90;
  let minBranches: number | undefined;
  const criticos: RegraModuloCritico[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--lcov" && args[i + 1]) {
      caminhoLcov = args[++i];
    } else if (arg === "--min-linhas" && args[i + 1]) {
      minLinhas = Number(args[++i]);
    } else if (arg === "--min-branches" && args[i + 1]) {
      minBranches = Number(args[++i]);
    } else if (arg === "--critico" && args[i + 1]) {
      const [sufixo, limiteTexto] = args[++i].split(":");
      criticos.push({
        sufixoCaminho: sufixo,
        minLinhas: Number(limiteTexto),
      });
    }
  }

  if (!caminhoLcov) {
    imprimir(
      "Uso: validador_cobertura_lcov.ts --lcov <caminho> [--min-linhas N] [--min-branches N] [--critico sufixo:N]",
    );
    return 1;
  }

  const conteudo = await lerArquivo(caminhoLcov);
  const arquivos = analisarLcov(conteudo);
  const resultado = avaliarLimitesCobertura(arquivos, {
    minLinhas,
    minBranches,
    criticos,
  });
  imprimir(formatarRelatorioCobertura(resultado));
  return resultado.aprovado ? 0 : 1;
}

if (import.meta.main) {
  Deno.exit(await executarCliValidadorCobertura(Deno.args));
}
