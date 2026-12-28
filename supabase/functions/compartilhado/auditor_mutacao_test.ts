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
  resolverAlvosModificados,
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

Deno.test("auditor_mutacao: CLI retorna 0 quando score atinge limiar, 1 abaixo do limiar e contempla os 11 alvos criticos", async () => {
  assertEquals(ALVOS_MUTACAO_CRITICOS.length, 11);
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

Deno.test("auditor_mutacao: resolverAlvosModificados inclui arquivos modificados com teste espelhado e deduplica com alvos criticos", async () => {
  const arquivosExistentes = new Set([
    "supabase/functions/compartilhado/validador_escopo_arquivos_test.ts",
    "supabase/functions/compartilhado/novo_modulo_test.ts",
    "cloudflare/alertas/test/classificador_ambiente_sentry.test.ts",
    "gcp/vm-servicos/monitor_saude_test.ts",
    "scripts/compartilhado/cliente_r2_s3_test.ts",
    "scripts/backups/cliente_d1_export_test.ts",
    "scripts/migracoes/migrar_midia_perfil_r2_test.ts",
  ]);
  const alvos = resolverAlvosModificados(
    [
      "supabase/functions/compartilhado/validador_escopo_arquivos.ts", // já está nos críticos
      "supabase/functions/compartilhado/novo_modulo.ts",
      "supabase/functions/compartilhado/novo_modulo_test.ts", // ignorar teste
      "supabase/functions/compartilhado/algo_fake.ts", // ignorar fake
      "cloudflare/alertas/src/classificador_ambiente_sentry.ts",
      "cloudflare/alertas/worker-configuration.d.ts", // ignorar d.ts
      "aresta_api/src/contrato.ts", // ignorar submódulo
      "gcp/vm-servicos/monitor_saude.ts",
      "scripts/compartilhado/cliente_r2_s3.ts",
      "scripts/backups/cliente_d1_export.ts",
      "scripts/migracoes/migrar_midia_perfil_r2.ts",
      "README.md",
    ],
    (caminho) => arquivosExistentes.has(caminho),
  );

  assertEquals(
    alvos.map((a) => a.arquivoFonte),
    [
      "supabase/functions/compartilhado/novo_modulo.ts",
      "cloudflare/alertas/src/classificador_ambiente_sentry.ts",
      "gcp/vm-servicos/monitor_saude.ts",
      "scripts/compartilhado/cliente_r2_s3.ts",
      "scripts/backups/cliente_d1_export.ts",
      "scripts/migracoes/migrar_midia_perfil_r2.ts",
    ],
  );
  assertEquals(
    alvos[1].arquivoTeste,
    "cloudflare/alertas/test/classificador_ambiente_sentry.test.ts",
  );

  // CLI une críticos + arquivos modificados via --arquivos-modificados sem duplicar
  const fontesAvaliadas: string[] = [];
  const codigo = await executarCliAuditorMutacao(
    [
      "--min-score",
      "80",
      "--arquivos-modificados",
      "supabase/functions/compartilhado/validador_escopo_arquivos.ts,gcp/vm-servicos/monitor_saude.ts",
    ],
    {
      existeArquivo: (caminho) => arquivosExistentes.has(caminho),
      avaliarAlvo: (alvo) => {
        fontesAvaliadas.push(alvo.arquivoFonte);
        return Promise.resolve({
          arquivoFonte: alvo.arquivoFonte,
          totalMutantes: 5,
          eliminados: 5,
          sobreviventes: [],
          scorePercentual: 100,
        });
      },
      imprimir: () => {},
    },
  );
  assertEquals(codigo, 0);
  assertEquals(fontesAvaliadas.length, ALVOS_MUTACAO_CRITICOS.length + 1);
  assert(fontesAvaliadas.includes("gcp/vm-servicos/monitor_saude.ts"));

  // CLI com --base-sha usa listagem git injetada
  const fontesBaseSha: string[] = [];
  const codigoBaseSha = await executarCliAuditorMutacao(["--base-sha", "abc1234"], {
    existeArquivo: (caminho) => arquivosExistentes.has(caminho),
    listarArquivosModificadosGit: (sha) => {
      assertEquals(sha, "abc1234");
      return Promise.resolve(["cloudflare/alertas/src/classificador_ambiente_sentry.ts"]);
    },
    avaliarAlvo: (alvo) => {
      fontesBaseSha.push(alvo.arquivoFonte);
      return Promise.resolve({
        arquivoFonte: alvo.arquivoFonte,
        totalMutantes: 4,
        eliminados: 4,
        sobreviventes: [],
        scorePercentual: 100,
      });
    },
    imprimir: () => {},
  });
  assertEquals(codigoBaseSha, 0);
  assert(fontesBaseSha.includes("cloudflare/alertas/src/classificador_ambiente_sentry.ts"));
});
