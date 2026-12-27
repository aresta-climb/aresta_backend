// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  ALVOS_MUTACAO_CRITICOS,
  avaliarAlvoEmSandboxDeno,
  avaliarMutantesEmMemoria,
  executarCliAuditorMutacao,
  formatarRelatorioMutacao,
  gerarMutantesCodigo,
} from "./auditor_mutacao.ts";

Deno.test("auditor_mutacao: gera mutantes semanticos em linhas executaveis ignorando comentarios, imports e tipos", () => {
  const codigo = `
// SPDX-License-Identifier: MPL-2.0
/* comentario bloco linha unica x === 1 */
/*
 * comentario bloco multilinha
 * x === 1 && y >= 2
 */
import { foo } from "./foo.ts";
export interface Tipo { valido: boolean; }
export type Alias = string;
interface Interno { a: number; }
type InternoAlias = number;

export function validar(x: number, ativo: boolean): { valido: boolean } {
  console.log(x === 1);
  if (!ativo) {
    return { valido: false };
  }
  if (x >= 10 && x <= 20 && x !== 15 && x === 12) {
    return { valido: true };
  }
  return { valido: false };
}

export function negar(): boolean {
  return false;
}
`.trim();

  const mutantes = gerarMutantesCodigo(codigo);
  assert(mutantes.length >= 8, `Esperado >= 8 mutantes, obtido ${mutantes.length}`);
  assert(mutantes.every((m) => m.linha >= 15), "Não deve mutar comentários, imports, tipos ou console");
  assert(mutantes.some((m) => m.operador === "igualdade" && m.codigoMutado.includes("!==")));
  assert(mutantes.some((m) => m.operador === "igualdade" && m.codigoMutado.includes("x === 15")));
  assert(mutantes.some((m) => m.operador === "logico" && m.codigoMutado.includes("||")));
  assert(mutantes.some((m) => m.operador === "fronteira" && m.codigoMutado.includes("x > 10")));
  assert(mutantes.some((m) => m.operador === "fronteira" && m.codigoMutado.includes("x < 20")));
  assert(mutantes.some((m) => m.operador === "booleano" && m.codigoMutado.includes("return true;")));
  assert(mutantes.some((m) => m.operador === "booleano" && m.codigoMutado.includes("valido: true")));
  assert(mutantes.some((m) => m.operador === "negacao" && m.codigoMutado.includes("if (ativo)")));

  // Respeita limite maximo de mutantes
  const limitados = gerarMutantesCodigo(codigo, 2);
  assertEquals(limitados.length, 2);
});

Deno.test("auditor_mutacao: calcula Mutation Score, lista sobreviventes e respeita limiar minimo", async () => {
  const codigo = `
export function checar(x: number): boolean {
  if (x === 1) return true;
  return false;
}
`.trim();
  const mutantes = gerarMutantesCodigo(codigo);

  // Simula executor onde o primeiro mutante sobrevive (testes passam = true) e os demais morrem (false)
  const resultado = await avaliarMutantesEmMemoria(
    "modulo_critico.ts",
    mutantes,
    (mutante) => Promise.resolve(mutante.id !== mutantes[0].id),
    2,
  );

  assertEquals(resultado.totalMutantes, mutantes.length);
  assertEquals(resultado.sobreviventes.length, 1);
  assertEquals(resultado.eliminados, mutantes.length - 1);
  assertEquals(resultado.sobreviventes[0].id, mutantes[0].id);

  const texto = formatarRelatorioMutacao([resultado], 80);
  assertStringIncludes(texto, "modulo_critico.ts");
  assertStringIncludes(texto, "Sobrevivente");

  // Lista vazia de mutantes resulta em 100%
  const resultadoVazio = await avaliarMutantesEmMemoria(
    "vazio.ts",
    [],
    () => Promise.resolve(true),
  );
  assertEquals(resultadoVazio.scorePercentual, 100);
});

Deno.test("auditor_mutacao: CLI retorna 0 quando score atinge limiar, 1 abaixo do limiar e contempla os 6 alvos criticos", async () => {
  assertEquals(ALVOS_MUTACAO_CRITICOS.length, 6);
  const saidas: string[] = [];

  const codigoOk = await executarCliAuditorMutacao(["--min-score", "80"], {
    alvos: [{ arquivoFonte: "a.ts", arquivoTeste: "a_test.ts" }],
    avaliarAlvo: () =>
      Promise.resolve({
        arquivoFonte: "a.ts",
        totalMutantes: 10,
        eliminados: 9,
        sobreviventes: [],
        scorePercentual: 90,
      }),
    imprimir: (m) => saidas.push(m),
  });
  assertEquals(codigoOk, 0);

  const codigoFalha = await executarCliAuditorMutacao(["--min-score", "80"], {
    alvos: [{ arquivoFonte: "a.ts", arquivoTeste: "a_test.ts" }],
    avaliarAlvo: () =>
      Promise.resolve({
        arquivoFonte: "a.ts",
        totalMutantes: 10,
        eliminados: 6,
        sobreviventes: [
          {
            id: "L3:igualdade",
            linha: 3,
            operador: "igualdade",
            original: "a === b",
            mutado: "a !== b",
            codigoMutado: "",
          },
        ],
        scorePercentual: 60,
      }),
    imprimir: (m) => saidas.push(m),
  });
  assertEquals(codigoFalha, 1);
  assertStringIncludes(saidas.join("\n"), "REPROVADO");

  // Executa CLI real com filtro --alvo, lista padrão ALVOS_MUTACAO_CRITICOS e sandbox real Deno
  const codigoSandboxCli = await executarCliAuditorMutacao([
    "--alvo",
    "validador_regras_branch.ts",
  ]);
  assertEquals(codigoSandboxCli, 0);

  // Confirma chamada direta de avaliarAlvoEmSandboxDeno
  const resultadoSandbox = await avaliarAlvoEmSandboxDeno(
    {
      arquivoFonte: "supabase/functions/compartilhado/validador_regras_branch.ts",
      arquivoTeste: "supabase/functions/compartilhado/validador_regras_branch_test.ts",
    },
    Deno.cwd().replaceAll("\\", "/"),
    5,
  );
  assertEquals(resultadoSandbox.totalMutantes, 2);
  assertEquals(resultadoSandbox.eliminados, 2);
  assertEquals(resultadoSandbox.scorePercentual, 100);
});
