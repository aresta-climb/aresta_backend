// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Biblioteca utilitária para empacotamento (`wrangler deploy --dry-run`) e execução
 * de testes de integração reais no runtime `workerd` via Miniflare 5 embutido no Wrangler.
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DIRETORIO_ATUAL = fileURLToPath(new URL(".", import.meta.url));
export const RAIZ_REPOSITORIO = resolve(DIRETORIO_ATUAL, "..", "..");

export const TODOS_WORKERS_CLOUDFLARE = Object.freeze([
  "alertas",
  "app-links",
  "catalogo",
  "cemaden-proxy",
  "feedback",
  "fixalog",
  "painel-api",
  "previa",
]);

/**
 * Resolve a lista de Workers alvo a partir de uma variável de filtro separada por vírgula.
 * Falha explicitamente caso algum nome informado não pertença a `TODOS_WORKERS_CLOUDFLARE`.
 */
export function resolverWorkersAlvo(filtroBruto) {
  if (!filtroBruto || !filtroBruto.trim()) {
    return [...TODOS_WORKERS_CLOUDFLARE];
  }
  const selecionados = filtroBruto
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

  for (const nome of selecionados) {
    if (!TODOS_WORKERS_CLOUDFLARE.includes(nome)) {
      throw new Error(
        `Worker Cloudflare desconhecido em ARESTA_WORKER_ALVO: "${nome}". ` +
          `Valores válidos: ${TODOS_WORKERS_CLOUDFLARE.join(", ")}.`,
      );
    }
  }
  return selecionados;
}

/**
 * Divide um script DDL SQL (como `aresta_api/sql/*.sql`) em instruções executáveis
 * individuais, removendo comentários de linha `--` e entradas vazias.
 */
export function extrairInstrucoesSqlDdl(sqlBruto) {
  const semComentarios = sqlBruto
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((linha) => linha.replace(/--.*$/, ""))
    .join("\n");

  return semComentarios
    .split(";")
    .map((trecho) => trecho.trim())
    .filter((trecho) => trecho.length > 0);
}

/**
 * Executa todas as instruções DDL de um esquema SQL sobre uma instância D1 real do Miniflare.
 */
export async function aplicarEsquemaSqlD1(db, sqlBruto) {
  const instrucoes = extrairInstrucoesSqlDdl(sqlBruto);
  for (const sql of instrucoes) {
    await db.prepare(sql).run();
  }
  return instrucoes.length;
}

/**
 * Lê um arquivo de esquema canônico em `aresta_api/sql/<arquivo>` e aplica no D1 real.
 */
export async function aplicarEsquemaCanonicoArestaApi(db, nomeArquivoSql) {
  const caminhoSql = join(RAIZ_REPOSITORIO, "aresta_api", "sql", nomeArquivoSql);
  const sqlBruto = readFileSync(caminhoSql, "utf8");
  return await aplicarEsquemaSqlD1(db, sqlBruto);
}

/**
 * Carrega a classe `Miniflare` e o conversor de opções diretamente do `node_modules`
 * do Worker alvo (já embutidos em `wrangler`), sem exigir dependências extras na raiz.
 */
export function carregarMiniflareDoWorker(nomeWorker) {
  const diretorioWorker = join(RAIZ_REPOSITORIO, "cloudflare", nomeWorker);
  const pkgPath = join(diretorioWorker, "package.json");
  const reqWorker = createRequire(pkgPath);
  const { Miniflare, convertV4MiniflareOptions } = reqWorker("miniflare");
  return { Miniflare, convertV4MiniflareOptions };
}

/**
 * Compila o bundle real do Worker com `wrangler deploy --dry-run --outdir=...` ou reaproveita
 * um diretório já compilado via `ARESTA_WORKERD_BUNDLE_DIR` no CI.
 */
export function prepararBundleWorker(nomeWorker) {
  const diretorioWorker = join(RAIZ_REPOSITORIO, "cloudflare", nomeWorker);
  const diretorioPrecompilado = process.env.ARESTA_WORKERD_BUNDLE_DIR?.trim();

  if (
    diretorioPrecompilado &&
    process.env.ARESTA_WORKER_ALVO?.trim() === nomeWorker &&
    existsSync(join(diretorioPrecompilado, "index.js"))
  ) {
    return {
      scriptPath: join(diretorioPrecompilado, "index.js"),
      limpar: () => {},
    };
  }

  const diretorioTemp = mkdtempSync(join(tmpdir(), `aresta-workerd-${nomeWorker}-`));
  const wranglerBin = join(diretorioWorker, "node_modules", "wrangler", "bin", "wrangler.js");
  if (!existsSync(wranglerBin)) {
    throw new Error(
      `Wrangler não instalado em ${diretorioWorker}. Execute 'npm ci' antes da suíte workerd.`,
    );
  }

  execFileSync(
    process.execPath,
    [wranglerBin, "deploy", "--dry-run", "--outdir", diretorioTemp],
    {
      cwd: diretorioWorker,
      stdio: "pipe",
      env: { ...process.env, WRANGLER_HIDE_BANNER: "true" },
    },
  );

  const scriptPath = join(diretorioTemp, "index.js");
  if (!existsSync(scriptPath)) {
    rmSync(diretorioTemp, { recursive: true, force: true });
    throw new Error(`Bundle esperado não encontrado em ${scriptPath}`);
  }

  return {
    scriptPath,
    limpar: () => rmSync(diretorioTemp, { recursive: true, force: true }),
  };
}

/**
 * Inicializa o Worker compilado no runtime real `workerd` via Miniflare 5.
 */
export async function iniciarWorkerEmWorkerd(nomeWorker, opcoesMiniflare = {}) {
  const { Miniflare, convertV4MiniflareOptions } =
    carregarMiniflareDoWorker(nomeWorker);
  const bundle = prepararBundleWorker(nomeWorker);

  const opcoesConvertidas = convertV4MiniflareOptions({
    name: nomeWorker,
    modules: true,
    modulesRoot: dirname(bundle.scriptPath),
    scriptPath: bundle.scriptPath,
    compatibilityDate: opcoesMiniflare.compatibilityDate ?? "2026-08-01",
    compatibilityFlags: opcoesMiniflare.compatibilityFlags ?? ["nodejs_compat"],
    cache: opcoesMiniflare.cache ?? true,
    ...opcoesMiniflare,
  });

  const mf = new Miniflare(opcoesConvertidas);

  try {
    await mf.ready;
  } catch (erro) {
    await mf.dispose().catch(() => {});
    bundle.limpar();
    throw erro;
  }

  return {
    mf,
    async encerrar() {
      try {
        await mf.dispose();
      } finally {
        bundle.limpar();
      }
    },
  };
}
