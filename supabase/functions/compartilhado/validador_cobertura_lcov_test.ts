// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertStringIncludes } from "@std/assert";
import {
  analisarLcov,
  avaliarLimitesCobertura,
  executarCliValidadorCobertura,
  formatarRelatorioCobertura,
} from "./validador_cobertura_lcov.ts";

const LCOV_EXEMPLO = `
TN:
SF:C:\\repo\\supabase\\functions\\compartilhado\\validador_escopo_arquivos.ts
DA:1,5
DA:2,5
DA:3,0
LF:3
LH:2
BRDA:1,0,0,5
BRDA:1,0,1,0
BRF:2
BRH:1
end_of_record
SF:/repo/cloudflare/fixalog/src/extrator_indice_epub.ts
DA:10,2
DA:11,2
LF:2
LH:2
BRF:4
BRH:4
end_of_record
`.trim();

Deno.test("validador_cobertura_lcov: analisa LCOV normalizando caminhos e calculando linhas/branches inclusive sem resumo LF/BRF", () => {
  const arquivos = analisarLcov(LCOV_EXEMPLO);
  assertEquals(arquivos.length, 2);
  assertEquals(
    arquivos[0].caminho,
    "C:/repo/supabase/functions/compartilhado/validador_escopo_arquivos.ts",
  );
  assertEquals(arquivos[0].linhasTotal, 3);
  assertEquals(arquivos[0].linhasCobertas, 2);
  assertEquals(arquivos[0].branchesTotal, 2);
  assertEquals(arquivos[0].branchesCobertos, 1);

  // Também funciona se LCOV contiver apenas DA/BRDA sem LF/LH/BRF/BRH
  const semResumo = analisarLcov(`
SF:supabase/functions/exemplo.ts
DA:1,1
DA:2,0
BRDA:1,0,0,1
BRDA:1,0,1,-
end_of_record
  `);
  assertEquals(semResumo.length, 1);
  assertEquals(semResumo[0].linhasTotal, 2);
  assertEquals(semResumo[0].linhasCobertas, 1);
  assertEquals(semResumo[0].branchesTotal, 2);
  assertEquals(semResumo[0].branchesCobertos, 0 + 1);
});

Deno.test("validador_cobertura_lcov: aprova cobertura acima dos pisos e reprova quedas globais e em modulos criticos", () => {
  const arquivos = analisarLcov(LCOV_EXEMPLO);

  const ok = avaliarLimitesCobertura(arquivos, {
    minLinhas: 75,
    minBranches: 80,
    criticos: [{ sufixoCaminho: "extrator_indice_epub.ts", minLinhas: 100 }],
  });
  assertEquals(ok.aprovado, true);
  assertEquals(ok.violacoes, []);
  assertEquals(ok.percentualLinhas, 80);

  const reprovado = avaliarLimitesCobertura(arquivos, {
    minLinhas: 90,
    minBranches: 90,
    criticos: [
      { sufixoCaminho: "validador_escopo_arquivos.ts", minLinhas: 100 },
      { sufixoCaminho: "modulo_nao_presente.ts", minLinhas: 95 },
    ],
  });
  assertEquals(reprovado.aprovado, false);
  assertEquals(reprovado.violacoes.length, 3);
  const texto = formatarRelatorioCobertura(reprovado);
  assertStringIncludes(texto, "REPROVADO");
  assertStringIncludes(texto, "validador_escopo_arquivos.ts");
  assertStringIncludes(texto, "90.0%");
});

Deno.test("validador_cobertura_lcov: trata LCOV vazio (0 arquivos) como reprovado fail-closed", () => {
  const vazio = avaliarLimitesCobertura([], { minLinhas: 80, minBranches: 70 });
  assertEquals(vazio.aprovado, false);
  assertStringIncludes(vazio.violacoes[0], "Nenhum arquivo");
});

Deno.test("validador_cobertura_lcov: CLI processa argumentos, retorna 0 quando aprovado e 1 em violacao ou erro de uso", async () => {
  const saidas: string[] = [];

  const codUsoInvalido = await executarCliValidadorCobertura([], {
    lerArquivo: () => Promise.resolve(LCOV_EXEMPLO),
    imprimir: (m) => saidas.push(m),
  });
  assertEquals(codUsoInvalido, 1);

  const codAprovado = await executarCliValidadorCobertura(
    [
      "--lcov",
      "cov.info",
      "--min-linhas",
      "80",
      "--min-branches",
      "80",
      "--critico",
      "extrator_indice_epub.ts:100",
    ],
    {
      lerArquivo: () => Promise.resolve(LCOV_EXEMPLO),
      imprimir: (m) => saidas.push(m),
    },
  );
  assertEquals(codAprovado, 0);

  const codReprovado = await executarCliValidadorCobertura(
    [
      "--lcov",
      "cov.info",
      "--min-linhas",
      "95",
      "--critico",
      "validador_escopo_arquivos.ts:100",
    ],
    {
      lerArquivo: () => Promise.resolve(LCOV_EXEMPLO),
      imprimir: (m) => saidas.push(m),
    },
  );
  assertEquals(codReprovado, 1);
  assertStringIncludes(saidas.join("\n"), "APROVADO");
  assertStringIncludes(saidas.join("\n"), "REPROVADO");
});
