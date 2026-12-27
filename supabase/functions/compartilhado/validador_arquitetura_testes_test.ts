// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals } from "@std/assert";
import {
  DEBITO_FAKES_EM_SRC,
  DEBITO_IMPORTS_FAKE_EM_PRODUCAO,
  DEBITO_PADROES_PROIBIDOS_TESTES,
  DEBITO_SEM_ESPELHAMENTO_1_1,
  removerComentariosTs,
  validarArquiteturaTestesBackend,
  validarConfiguracoesWorkersBackend,
} from "./validador_arquitetura_testes.ts";

const RAIZ_REPOSITORIO = new URL("../../../", import.meta.url).pathname
  .replace(/^\/([A-Za-z]:)/, "$1")
  .replace(/\/+$/, "");

const TOKEN_GLOBAL_FETCH = `${"globalThis"}.fetch =`;
const TOKEN_STD_LEGADO = `${"https://deno.land"}/std@0.192.0/testing/asserts.ts`;
const TOKEN_VI_MOCK = `${"vi"}.mock`;
const TOKEN_PRIVADO_PREVIA = `(gerenciador ${"as any"}).sessoes`;
const TOKEN_TAG_SERVICE = `["${"service"}", "aresta-editor"]`;

async function criarArvoreTemporaria(
  arquivos: Record<string, string>,
): Promise<string> {
  const dir = await Deno.makeTempDir({ prefix: "aresta_arq_back_" });
  for (const [relativo, conteudo] of Object.entries(arquivos)) {
    const caminho = `${dir}/${relativo}`;
    const pastaPai = caminho.slice(0, caminho.lastIndexOf("/"));
    await Deno.mkdir(pastaPai, { recursive: true });
    await Deno.writeTextFile(caminho, conteudo);
  }
  return dir;
}

Deno.test("validador_arquitetura_testes: remove comentarios de linha e bloco preservando quebras de linha", () => {
  const codigo = [
    `// ${TOKEN_GLOBAL_FETCH} () => {};`,
    "export const a = 1;",
    `/* comentario ${TOKEN_VI_MOCK}("x")`,
    "segunda linha */",
    "export const b = 2;",
  ].join("\n");

  const limpo = removerComentariosTs(codigo);
  assert(!limpo.includes(TOKEN_GLOBAL_FETCH));
  assert(!limpo.includes(TOKEN_VI_MOCK));
  assertEquals(limpo.split("\n").length, 5);
});

Deno.test("validador_arquitetura_testes: aprova arvore conforme e ignora pastas excluidas e arquivos de tipos", async () => {
  const dir = await criarArvoreTemporaria({
    "cloudflare/demo/src/index.ts": "export const ok = true;\n",
    "cloudflare/demo/src/tipos.ts": "export interface X { id: string }\n",
    "cloudflare/demo/test/worker_test.ts": 'import { assertEquals } from "@std/assert";\nassertEquals(1, 1);\n',
    "cloudflare/demo/test/cliente_fake.ts": 'import type { X } from "../src/tipos.ts";\nexport const x: X = { id: "1" };\n',
    "cloudflare/demo/test/cliente_fake_test.ts": "export {};\n",
    "supabase/functions/fn/mod.ts": "export const y = 2;\n",
    "supabase/functions/fn/mod_test.ts": "export {};\n",
    "supabase/functions/fn/tipos_clima.ts": "export type Z = string;\n",
    "aresta_api/ignorado.ts": `import "./algo_fake.ts";\n`,
    "node_modules/pkg/index.ts": `import "./algo_fake.ts";\n`,
    "cloudflare/demo/worker-configuration.d.ts": "declare const X: number;\n",
  });
  try {
    const erros = await validarArquiteturaTestesBackend(dir, {
      importsFakeEmProducao: [],
      fakesEmSrc: [],
      semEspelhamento1a1: [],
      padroesProibidosTestes: [],
    });
    assertEquals(erros, []);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("validador_arquitetura_testes: bloqueia import de *_fake.ts em producao, Fake dentro de cloudflare/*/src/ e Fake em Dockerfile ou deploy-*.yml", async () => {
  const dir = await criarArvoreTemporaria({
    "cloudflare/w/src/index.ts": 'import { F } from "./sub_fake.ts";\nexport const v = F;\n',
    "cloudflare/w/src/sub_fake.ts": "export const F = 1;\n",
    "cloudflare/w/test/index_test.ts": "export {};\n",
    "cloudflare/w/test/sub_fake_test.ts": "export {};\n",
    "gcp/vm-servicos/Dockerfile.monitor": "FROM denoland/deno:alpine\nCOPY cliente_sentry_vm_fake.ts ./\n",
    ".github/workflows/deploy-gcp.yml": "run: cp cliente_sentry_vm_fake.ts /app/\n",
  });
  try {
    const erros = await validarArquiteturaTestesBackend(dir, {
      importsFakeEmProducao: [],
      fakesEmSrc: [],
      semEspelhamento1a1: [],
      padroesProibidosTestes: [],
    });
    assert(erros.some((e) => e.includes("cloudflare/w/src/index.ts") && e.includes("importação proibida de Fake")));
    assert(erros.some((e) => e.includes("cloudflare/w/src/sub_fake.ts") && e.includes("Fake localizado dentro de src/")));
    assert(erros.some((e) => e.includes("Dockerfile.monitor") && e.includes("artefato de deploy")));
    assert(erros.some((e) => e.includes("deploy-gcp.yml") && e.includes("artefato de deploy")));
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("validador_arquitetura_testes: bloqueia falta de espelhamento 1:1 e padroes proibidos em testes", async () => {
  const dir = await criarArvoreTemporaria({
    "supabase/functions/fn/sem_teste.ts": "export const a = 1;\n",
    "supabase/functions/fn/ok.ts": "export const b = 2;\n",
    "supabase/functions/fn/ok_test.ts": [
      `import { assertEquals } from "${TOKEN_STD_LEGADO}";`,
      `${TOKEN_GLOBAL_FETCH} () => new Response("ok");`,
      `${TOKEN_VI_MOCK}("x");`,
      `const x = ${TOKEN_PRIVADO_PREVIA};`,
      `const payload = { tags: [${TOKEN_TAG_SERVICE}] };`,
    ].join("\n"),
  });
  try {
    const erros = await validarArquiteturaTestesBackend(dir, {
      importsFakeEmProducao: [],
      fakesEmSrc: [],
      semEspelhamento1a1: [],
      padroesProibidosTestes: [],
    });
    assert(erros.some((e) => e.includes("sem_teste.ts") && e.includes("espelhamento 1:1 ausente")));
    assert(erros.some((e) => e.includes("ok_test.ts:1") && e.includes("deno.land/std@")));
    assert(erros.some((e) => e.includes("ok_test.ts:2") && e.includes("globalThis.fetch")));
    assert(erros.some((e) => e.includes("ok_test.ts:3") && e.includes("vi.mock")));
    assert(erros.some((e) => e.includes("ok_test.ts:4") && e.includes("campo privado")));
    assert(erros.some((e) => e.includes("ok_test.ts:5") && e.includes("tag sintética")));
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("validador_arquitetura_testes: denuncia entradas obsoletas em todas as listas fechadas de debito legado", async () => {
  const dir = await criarArvoreTemporaria({
    "supabase/functions/fn/limpo.ts": "export const ok = true;\n",
    "supabase/functions/fn/limpo_test.ts": 'import { assertEquals } from "@std/assert";\nassertEquals(1, 1);\n',
  });
  try {
    const erros = await validarArquiteturaTestesBackend(dir, {
      importsFakeEmProducao: ["supabase/functions/fn/limpo.ts"],
      fakesEmSrc: ["cloudflare/x/src/nao_existe_fake.ts"],
      semEspelhamento1a1: ["supabase/functions/fn/limpo.ts"],
      padroesProibidosTestes: ["supabase/functions/fn/limpo_test.ts"],
    });
    assertEquals(erros.length, 4);
    assert(erros.every((e) => e.includes("obsoleta")));
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("validador_arquitetura_testes: valida configuracoes de preview_urls e script test dos Workers", async () => {
  const dir = await criarArvoreTemporaria({
    "cloudflare/README.md": "# docs\n",
    "cloudflare/bom/package.json": '{"scripts":{"test":"deno test -A --config ../../supabase/functions/deno.json test/"}}\n',
    "cloudflare/bom/wrangler.jsonc": '{"name":"bom","preview_urls":false}\n',
    "cloudflare/bom-toml/package.json": '{"scripts":{"test":"deno test -A --config ../../supabase/functions/deno.json test/"}}\n',
    "cloudflare/bom-toml/wrangler.toml": 'name = "bom-toml"\npreview_urls = false\n',
    "cloudflare/ruim/package.json": '{"scripts":{"test":"deno test -A"}}\n',
    "cloudflare/ruim/wrangler.jsonc": '{"name":"ruim"}\n',
    "cloudflare/ruim-toml/package.json": '{"scripts":{"test":"deno test -A --config ../../supabase/functions/deno.json test/"}}\n',
    "cloudflare/ruim-toml/wrangler.toml": 'name = "ruim-toml"\n',
    "cloudflare/sem-wrangler/package.json": '{"scripts":{"test":"deno test -A --config ../../supabase/functions/deno.json test/"}}\n',
  });
  try {
    const erros = await validarConfiguracoesWorkersBackend(dir);
    assertEquals(erros.length, 4);
    assert(erros.some((e) => e.includes("cloudflare/ruim/package.json")));
    assert(erros.some((e) => e.includes("cloudflare/ruim/wrangler.jsonc")));
    assert(erros.some((e) => e.includes("cloudflare/ruim-toml/wrangler.toml")));
    assert(erros.some((e) => e.includes("cloudflare/sem-wrangler")));
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("validador_arquitetura_testes: repositorio aresta_backend cumpre todas as regras arquiteturais e configuracoes de Workers", async () => {
  const errosArq = await validarArquiteturaTestesBackend(RAIZ_REPOSITORIO, {
    importsFakeEmProducao: DEBITO_IMPORTS_FAKE_EM_PRODUCAO,
    fakesEmSrc: DEBITO_FAKES_EM_SRC,
    semEspelhamento1a1: DEBITO_SEM_ESPELHAMENTO_1_1,
    padroesProibidosTestes: DEBITO_PADROES_PROIBIDOS_TESTES,
  });
  assertEquals(
    errosArq,
    [],
    `Violações arquiteturais de testes encontradas:\n${errosArq.join("\n")}`,
  );

  const errosWorkers = await validarConfiguracoesWorkersBackend(RAIZ_REPOSITORIO);
  assertEquals(
    errosWorkers,
    [],
    `Violações de configuração de Workers encontradas:\n${errosWorkers.join("\n")}`,
  );
});
