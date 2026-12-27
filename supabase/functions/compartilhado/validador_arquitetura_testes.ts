// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Guardrail arquitetural executável para a suíte de testes e Workers do `aresta_backend`.
 * Garante isolamento estrito entre código de produção e bibliotecas `*_fake.ts`,
 * espelhamento 1:1, ausência de mocks/mutações globais e paridade de configuração CI/Wrangler.
 */

export interface ListasDebitoLegadoBackend {
  importsFakeEmProducao: readonly string[];
  fakesEmSrc: readonly string[];
  semEspelhamento1a1: readonly string[];
  padroesProibidosTestes: readonly string[];
}

/**
 * Listas fechadas e transitórias de débitos legados a serem drenados e zerados
 * nos PRs 4, 5 e 6. Qualquer regressão nova ou entrada já saneada falha o CI.
 */
export const DEBITO_IMPORTS_FAKE_EM_PRODUCAO: readonly string[] = [
  "cloudflare/alertas/src/classificador_ambiente_sentry.ts",
  "cloudflare/alertas/src/coordenador_alertas_do.ts",
  "cloudflare/alertas/src/index.ts",
  "cloudflare/alertas/src/verificador_lojas_publicacao.ts",
  "cloudflare/fixalog/src/extrator_indice_epub.ts",
  "cloudflare/fixalog/src/index.ts",
  "cloudflare/fixalog/src/moderador_midia_ia.ts",
  "gcp/vm-servicos/cliente_sentry_vm.ts",
  "gcp/vm-servicos/monitor_saude.ts",
  "scripts/datalake/cliente_google_drive.ts",
  "scripts/datalake/cliente_r2_s3_datalake.ts",
  "supabase/functions/atualizar-dados-dinamicos/arquivador_datalake_r2.ts",
  "supabase/functions/atualizar-dados-dinamicos/index.ts",
  "supabase/functions/atualizar-dados-dinamicos/publicador_comunidade_dinamico.ts",
  "supabase/functions/atualizar-dados-dinamicos/publicador_r2_sigv4.ts",
  "supabase/functions/compartilhado/relator_sentry.ts",
  "supabase/functions/compartilhado/sentry_crons.ts",
];

export const DEBITO_FAKES_EM_SRC: readonly string[] = [
  "cloudflare/alertas/src/cliente_notificacao_fake.ts",
  "cloudflare/alertas/src/coordenador_alertas_fake.ts",
  "cloudflare/alertas/src/verificador_lojas_publicacao_fake.ts",
  "cloudflare/fixalog/src/fakes/ambiente_fixalog_fake.ts",
];

export const DEBITO_SEM_ESPELHAMENTO_1_1: readonly string[] = [
  "cloudflare/previa/src/cliente_auditoria_supabase.ts",
  "cloudflare/previa/src/gerenciador_sessao.ts",
  "cloudflare/previa/src/validador_jwt.ts",
  "supabase/functions/app-feedback/index.ts",
  "supabase/functions/atualizar-dados-dinamicos/altimetria_srtm.ts",
  "supabase/functions/atualizar-dados-dinamicos/geometria_contornos.ts",
  "supabase/functions/atualizar-dados-dinamicos/malha_viaria_osm.ts",
];

export const DEBITO_PADROES_PROIBIDOS_TESTES: readonly string[] = [
  "cloudflare/alertas/test/index.test.ts",
  "cloudflare/app-links/test/worker_test.ts",
  "cloudflare/feedback/test/worker_test.ts",
  "cloudflare/fixalog/src/moderador_midia_ia.test.ts",
  "cloudflare/previa/test/worker.test.ts",
  "supabase/functions/app-feedback/handler.test.ts",
];

const DIRETORIOS_IGNORADOS = new Set([
  ".git",
  "node_modules",
  "aresta_api",
  "cov_profile",
  "dist",
  ".wrangler",
  ".venv",
]);

const ARQUIVOS_APENAS_TIPOS = new Set([
  "cloudflare/previa/src/tipos.ts",
  "supabase/functions/atualizar-dados-dinamicos/tipos_clima.ts",
]);

const REGEX_IMPORT_FAKE =
  /(?:import|export)\s+(?:type\s+)?[\s\S]*?from\s+['"]([^'"]*_fake\.ts)['"]/g;

const PADROES_PROIBIDOS_TESTES: ReadonlyArray<{ nome: string; regex: RegExp }> = [
  { nome: "import legado deno.land/std@", regex: /https:\/\/deno\.land\/std@/ },
  { nome: "mutação global globalThis.fetch", regex: /\bglobalThis\.fetch\s*=/ },
  { nome: "vi.mock/doMock/spyOn/fn", regex: /\bvi\.(?:mock|doMock|spyOn|fn)\s*\(/ },
  { nome: "acesso a campo privado via as any", regex: /\(gerenciador\s+as\s+any\)\.sessoes/ },
  { nome: "tag sintética service em event_alert", regex: /\["service",\s*"aresta-editor"\]/ },
];

/**
 * Remove comentários `//` e `/* ... *\/` preservando quebras de linha.
 */
export function removerComentariosTs(codigo: string): string {
  return codigo
    .replace(/\/\*[\s\S]*?\*\//g, (bloco) => bloco.replace(/[^\n]/g, ""))
    .replace(/^\s*\/\/.*$/gm, "");
}

async function listarArquivosTs(
  raiz: string,
  subpasta = "",
): Promise<string[]> {
  const atual = subpasta ? `${raiz}/${subpasta}` : raiz;
  const encontrados: string[] = [];

  for await (const entrada of Deno.readDir(atual)) {
    if (DIRETORIOS_IGNORADOS.has(entrada.name)) continue;
    const relativo = subpasta ? `${subpasta}/${entrada.name}` : entrada.name;
    if (entrada.isDirectory) {
      encontrados.push(...(await listarArquivosTs(raiz, relativo)));
    } else if (entrada.name.endsWith(".ts") && !entrada.name.endsWith(".d.ts")) {
      encontrados.push(relativo);
    }
  }

  return encontrados.sort();
}

function candidatosTesteEspelhado(relativo: string): string[] {
  const indiceBarra = relativo.lastIndexOf("/");
  const pasta = relativo.slice(0, indiceBarra);
  const nome = relativo.slice(indiceBarra + 1);
  const base = nome.slice(0, -3);

  const candidatos = [`${pasta}/${base}_test.ts`, `${pasta}/${base}.test.ts`];
  if (pasta.endsWith("/src")) {
    const pastaTeste = `${pasta.slice(0, -4)}/test`;
    candidatos.push(`${pastaTeste}/${base}_test.ts`, `${pastaTeste}/${base}.test.ts`);
    if (base === "index") {
      candidatos.push(`${pastaTeste}/worker_test.ts`, `${pastaTeste}/worker.test.ts`);
    }
  }
  return candidatos;
}

function verificarEntradasObsoletas(
  nomeLista: string,
  declaradas: readonly string[],
  encontradas: Set<string>,
  erros: string[],
): void {
  for (const item of declaradas) {
    if (!encontradas.has(item)) {
      erros.push(`${item}: entrada obsoleta em ${nomeLista} (remova da lista)`);
    }
  }
}

/**
 * Audita a arquitetura de testes do `aresta_backend` frente aos Princípios III, V e IX.
 */
export async function validarArquiteturaTestesBackend(
  diretorioRaiz: string,
  debito: ListasDebitoLegadoBackend,
): Promise<string[]> {
  const arquivos = await listarArquivosTs(diretorioRaiz);
  const conjuntoArquivos = new Set(arquivos);
  const erros: string[] = [];

  const debImports = new Set(debito.importsFakeEmProducao);
  const debFakesSrc = new Set(debito.fakesEmSrc);
  const debEspelhamento = new Set(debito.semEspelhamento1a1);
  const debPadroes = new Set(debito.padroesProibidosTestes);

  const vistosImports = new Set<string>();
  const vistosFakesSrc = new Set<string>();
  const vistosEspelhamento = new Set<string>();
  const vistosPadroes = new Set<string>();

  for (const relativo of arquivos) {
    const ehTeste = relativo.endsWith("_test.ts") || relativo.endsWith(".test.ts");
    const ehFake = !ehTeste && relativo.endsWith("_fake.ts");
    const bruto = await Deno.readTextFile(`${diretorioRaiz}/${relativo}`);
    const limpo = removerComentariosTs(bruto);

    if (!ehTeste) {
      const ehApenasTipos =
        ARQUIVOS_APENAS_TIPOS.has(relativo) ||
        relativo.endsWith("/tipos.ts") ||
        relativo.endsWith("/tipos_clima.ts");

      if (!ehApenasTipos) {
        const possuiTeste = candidatosTesteEspelhado(relativo).some((c) =>
          conjuntoArquivos.has(c)
        );
        if (!possuiTeste) {
          if (debEspelhamento.has(relativo)) {
            vistosEspelhamento.add(relativo);
          } else {
            erros.push(`${relativo}: espelhamento 1:1 ausente`);
          }
        }
      }

      if (ehFake) {
        if (/^cloudflare\/[^/]+\/src\//.test(relativo)) {
          if (debFakesSrc.has(relativo)) {
            vistosFakesSrc.add(relativo);
          } else {
            erros.push(`${relativo}: Fake localizado dentro de src/ (mova para test/)`);
          }
        }
        continue;
      }

      REGEX_IMPORT_FAKE.lastIndex = 0;
      const importsFake: string[] = [];
      let m: RegExpExecArray | null;
      while ((m = REGEX_IMPORT_FAKE.exec(limpo)) !== null) {
        importsFake.push(m[1]);
      }
      if (importsFake.length > 0) {
        if (debImports.has(relativo)) {
          vistosImports.add(relativo);
        } else {
          for (const alvo of importsFake) {
            erros.push(`${relativo}: importação proibida de Fake em produção (${alvo})`);
          }
        }
      }
      continue;
    }

    const linhas = limpo.split(/\r?\n/);
    const violacoes: string[] = [];
    linhas.forEach((linha, idx) => {
      for (const regra of PADROES_PROIBIDOS_TESTES) {
        if (regra.regex.test(linha)) {
          violacoes.push(`${relativo}:${idx + 1}: padrão proibido (${regra.nome})`);
        }
      }
    });
    if (violacoes.length > 0) {
      if (debPadroes.has(relativo)) {
        vistosPadroes.add(relativo);
      } else {
        erros.push(...violacoes);
      }
    }
  }

  verificarEntradasObsoletas(
    "DEBITO_IMPORTS_FAKE_EM_PRODUCAO",
    debito.importsFakeEmProducao,
    vistosImports,
    erros,
  );
  verificarEntradasObsoletas("DEBITO_FAKES_EM_SRC", debito.fakesEmSrc, vistosFakesSrc, erros);
  verificarEntradasObsoletas(
    "DEBITO_SEM_ESPELHAMENTO_1_1",
    debito.semEspelhamento1a1,
    vistosEspelhamento,
    erros,
  );
  verificarEntradasObsoletas(
    "DEBITO_PADROES_PROIBIDOS_TESTES",
    debito.padroesProibidosTestes,
    vistosPadroes,
    erros,
  );

  return erros.sort();
}

async function existeArquivo(caminho: string): Promise<boolean> {
  try {
    await Deno.stat(caminho);
    return true;
  } catch {
    return false;
  }
}

/**
 * Verifica que todos os Cloudflare Workers em `cloudflare/*` alinham o script local `test`
 * ao `--config ../../supabase/functions/deno.json` do CI e declaram `preview_urls: false`.
 */
export async function validarConfiguracoesWorkersBackend(
  diretorioRaiz: string,
): Promise<string[]> {
  const erros: string[] = [];
  const pastaCloudflare = `${diretorioRaiz}/cloudflare`;

  for await (const entrada of Deno.readDir(pastaCloudflare)) {
    if (!entrada.isDirectory) continue;
    const base = `${pastaCloudflare}/${entrada.name}`;
    const pkgPath = `${base}/package.json`;
    const pkgTexto = await Deno.readTextFile(pkgPath);
    if (!pkgTexto.includes("--config ../../supabase/functions/deno.json")) {
      erros.push(
        `cloudflare/${entrada.name}/package.json: script test deve usar --config ../../supabase/functions/deno.json`,
      );
    }

    const jsoncPath = `${base}/wrangler.jsonc`;
    const tomlPath = `${base}/wrangler.toml`;
    if (await existeArquivo(jsoncPath)) {
      const cfg = await Deno.readTextFile(jsoncPath);
      if (!/"preview_urls"\s*:\s*false/.test(cfg)) {
        erros.push(`cloudflare/${entrada.name}/wrangler.jsonc: declare "preview_urls": false`);
      }
    } else if (await existeArquivo(tomlPath)) {
      const cfg = await Deno.readTextFile(tomlPath);
      if (!/preview_urls\s*=\s*false/.test(cfg)) {
        erros.push(`cloudflare/${entrada.name}/wrangler.toml: declare preview_urls = false`);
      }
    } else {
      erros.push(`cloudflare/${entrada.name}: arquivo wrangler.jsonc ou wrangler.toml ausente`);
    }
  }

  return erros.sort();
}
