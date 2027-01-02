// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  deveIgnorarCaminhoSpdx,
  obterPrefixoComentario,
  possuiCabecalhoSpdxValido,
  validarCabecalhosSpdxRepositorio,
  validarMigracoesSql,
} from "./validador_cabecalhos_spdx.ts";

const RAIZ_REPOSITORIO = new URL("../../../", import.meta.url).pathname.replace(
  /^\/([A-Za-z]:)/,
  "$1",
).replace(/\/+$/, "");

Deno.test("validador_cabecalhos_spdx: obterPrefixoComentario retorna prefixo correto para TS, SQL e YAML", () => {
  assertEquals(obterPrefixoComentario(".ts"), "//");
  assertEquals(obterPrefixoComentario(".mjs"), "//");
  assertEquals(obterPrefixoComentario(".sql"), "--");
  assertEquals(obterPrefixoComentario(".yml"), "#");
  assertEquals(obterPrefixoComentario(".yaml"), "#");
});

Deno.test("validador_cabecalhos_spdx: possuiCabecalhoSpdxValido aceita formatos oficiais em TS, MJS com shebang, SQL e YAML", () => {
  const tsComFileCopyright = [
    "// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors",
    "// SPDX-License-Identifier: MPL-2.0",
    "export const x = 1;",
  ].join("\n");
  assertEquals(possuiCabecalhoSpdxValido(tsComFileCopyright, ".ts"), true);

  const tsOrdemInvertidaEIntervalo = [
    "// SPDX-License-Identifier: MPL-2.0",
    "// Copyright (C) 2026-2028 Aresta Contributors",
    "export const y = 2;",
  ].join("\r\n");
  assertEquals(possuiCabecalhoSpdxValido(tsOrdemInvertidaEIntervalo, ".ts"), true);

  const mjsComShebang = [
    "#!/usr/bin/env node",
    "// SPDX-License-Identifier: MPL-2.0",
    "// Copyright (C) 2026 Aresta Contributors",
    "console.log('ok');",
  ].join("\n");
  assertEquals(possuiCabecalhoSpdxValido(mjsComShebang, ".mjs"), true);

  const sqlValido = [
    "-- SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors",
    "-- SPDX-License-Identifier: MPL-2.0",
    "SELECT 1;",
  ].join("\n");
  assertEquals(possuiCabecalhoSpdxValido(sqlValido, ".sql"), true);

  const yamlValido = [
    "# SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors",
    "# SPDX-License-Identifier: MPL-2.0",
    "name: CI",
  ].join("\n");
  assertEquals(possuiCabecalhoSpdxValido(yamlValido, ".yml"), true);
});

Deno.test("validador_cabecalhos_spdx: possuiCabecalhoSpdxValido rejeita arquivos sem licenca, sem copyright ou com ano anterior a 2026", () => {
  const semLicenca = "// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors\nexport {};";
  assertEquals(possuiCabecalhoSpdxValido(semLicenca, ".ts"), false);

  const semCopyright = "// SPDX-License-Identifier: MPL-2.0\nexport {};";
  assertEquals(possuiCabecalhoSpdxValido(semCopyright, ".ts"), false);

  const anoInvalido = [
    "// SPDX-FileCopyrightText: Copyright (C) 2024 Aresta Climb Contributors",
    "// SPDX-License-Identifier: MPL-2.0",
  ].join("\n");
  assertEquals(possuiCabecalhoSpdxValido(anoInvalido, ".ts"), false);

  const outraLicenca = [
    "// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors",
    "// SPDX-License-Identifier: MIT",
  ].join("\n");
  assertEquals(possuiCabecalhoSpdxValido(outraLicenca, ".ts"), false);
});

Deno.test("validador_cabecalhos_spdx: deveIgnorarCaminhoSpdx ignora pastas de terceiros, submodulos e d.ts gerados pelo Wrangler", () => {
  assertEquals(deveIgnorarCaminhoSpdx("aresta_api/src/index.ts"), true);
  assertEquals(deveIgnorarCaminhoSpdx("cloudflare\\alertas\\node_modules\\pkg\\index.js"), true);
  assertEquals(deveIgnorarCaminhoSpdx("cloudflare/feedback/worker-configuration.d.ts"), true);
  assertEquals(deveIgnorarCaminhoSpdx("cov_profile/dados.json"), true);
  assertEquals(deveIgnorarCaminhoSpdx("supabase/functions/git-proxy/index.ts"), false);
  assertEquals(deveIgnorarCaminhoSpdx("cloudflare/alertas/src/index.ts"), false);
});

Deno.test("validador_cabecalhos_spdx: validarCabecalhosSpdxRepositorio detecta arquivos sem SPDX e aprova diretorio conforme", async () => {
  const dirTemp = await Deno.makeTempDir({ prefix: "teste_spdx_" });
  try {
    const erroVazio = await validarCabecalhosSpdxRepositorio(dirTemp);
    assertEquals(erroVazio, ["Nenhum arquivo elegível encontrado para validação SPDX."]);

    await Deno.mkdir(`${dirTemp}/src`, { recursive: true });
    await Deno.mkdir(`${dirTemp}/node_modules/pacote`, { recursive: true });
    await Deno.writeTextFile(`${dirTemp}/LICENSE`, "MPL-2.0");
    await Deno.writeTextFile(`${dirTemp}/node_modules/pacote/index.js`, "console.log(1);");

    await Deno.writeTextFile(
      `${dirTemp}/src/valido.ts`,
      "// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors\n// SPDX-License-Identifier: MPL-2.0\nexport const ok = true;\n",
    );
    await Deno.writeTextFile(
      `${dirTemp}/src/invalido.ts`,
      "export const semCabecalho = true;\n",
    );

    const naoConformes = await validarCabecalhosSpdxRepositorio(dirTemp);
    assertEquals(naoConformes, ["src/invalido.ts"]);

    await Deno.writeTextFile(
      `${dirTemp}/src/invalido.ts`,
      "// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors\n// SPDX-License-Identifier: MPL-2.0\nexport const comCabecalho = true;\n",
    );
    const aposCorrecao = await validarCabecalhosSpdxRepositorio(dirTemp);
    assertEquals(aposCorrecao, []);
  } finally {
    await Deno.remove(dirTemp, { recursive: true });
  }
});

Deno.test("validador_cabecalhos_spdx: validarMigracoesSql valida padrao de nome, cabecalho SPDX e corpo SQL", async () => {
  const dirTemp = await Deno.makeTempDir({ prefix: "teste_migracoes_" });
  try {
    const erroSemSql = await validarMigracoesSql(dirTemp);
    assertEquals(erroSemSql, ["Nenhuma migração SQL encontrada."]);

    await Deno.writeTextFile(`${dirTemp}/README.md`, "# Ignorado");
    await Deno.writeTextFile(
      `${dirTemp}/nome_invalido.sql`,
      "SELECT 1;\n",
    );
    await Deno.writeTextFile(
      `${dirTemp}/20261025000000_vazia.sql`,
      "-- SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors\n-- SPDX-License-Identifier: MPL-2.0\n-- apenas comentario\n",
    );
    await Deno.writeTextFile(
      `${dirTemp}/20261025010000_valida.sql`,
      "-- SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors\n-- SPDX-License-Identifier: MPL-2.0\nCREATE TABLE teste (id INT);\n",
    );

    const erros = await validarMigracoesSql(dirTemp);
    assertEquals(erros, [
      "20261025000000_vazia.sql: arquivo de migração sem instruções SQL",
      "nome_invalido.sql: nome de migração fora do padrão <YYYYMMDDHHMMSS>_<descricao>.sql",
      "nome_invalido.sql: cabeçalho SPDX MPL-2.0 ausente ou inválido",
    ]);
  } finally {
    await Deno.remove(dirTemp, { recursive: true });
  }
});

Deno.test("validador_cabecalhos_spdx: escopo migracoes SQL em supabase/migrations possui nome valido, cabecalho SPDX MPL-2.0 e instrucoes SQL", async () => {
  const errosMigracoes = await validarMigracoesSql(
    `${RAIZ_REPOSITORIO}/supabase/migrations`,
  );
  assertEquals(
    errosMigracoes,
    [],
    `Erros encontrados nas migrações SQL:\n${errosMigracoes.join("\n")}`,
  );
});

Deno.test("validador_cabecalhos_spdx: escopo compartilhado em supabase/functions/compartilhado possui cabecalho SPDX MPL-2.0", async () => {
  const semSpdx = await validarCabecalhosSpdxRepositorio(
    `${RAIZ_REPOSITORIO}/supabase/functions/compartilhado`,
  );
  assertEquals(semSpdx, []);
});

for (const nomeFuncao of ["app-feedback", "git-proxy", "create-pr", "atualizar-dados-dinamicos", "processar-exclusoes-agendadas", "enviar-email-auth"]) {
  Deno.test(`validador_cabecalhos_spdx: escopo function ${nomeFuncao} possui cabecalho SPDX MPL-2.0`, async () => {
    const semSpdx = await validarCabecalhosSpdxRepositorio(
      `${RAIZ_REPOSITORIO}/supabase/functions/${nomeFuncao}`,
    );
    assertEquals(semSpdx, []);
  });
}

for (const nomeWorker of ["alertas", "app-links", "catalogo", "cemaden-proxy", "feedback", "fixalog", "painel-api", "previa"]) {
  Deno.test(`validador_cabecalhos_spdx: escopo worker ${nomeWorker} possui cabecalho SPDX MPL-2.0`, async () => {
    const semSpdx = await validarCabecalhosSpdxRepositorio(
      `${RAIZ_REPOSITORIO}/cloudflare/${nomeWorker}`,
    );
    assertEquals(semSpdx, []);
  });
}

Deno.test("validador_cabecalhos_spdx: escopo gcp em gcp/ possui cabecalho SPDX MPL-2.0", async () => {
  const semSpdx = await validarCabecalhosSpdxRepositorio(
    `${RAIZ_REPOSITORIO}/gcp`,
  );
  assertEquals(semSpdx, []);
});

Deno.test("validador_cabecalhos_spdx: escopo scripts/datalake possui cabecalho SPDX MPL-2.0", async () => {
  const semSpdx = await validarCabecalhosSpdxRepositorio(
    `${RAIZ_REPOSITORIO}/scripts/datalake`,
  );
  assertEquals(semSpdx, []);
});

Deno.test("validador_cabecalhos_spdx: escopo scripts/migracoes possui cabecalho SPDX MPL-2.0", async () => {
  const semSpdx = await validarCabecalhosSpdxRepositorio(
    `${RAIZ_REPOSITORIO}/scripts/migracoes`,
  );
  assertEquals(semSpdx, []);
});

Deno.test("validador_cabecalhos_spdx: workflows camada fria PEA-0040 usam actions pinadas por SHA, concurrency compartilhado e RES_DATALAKE no PR validator", async () => {
  const wfDrive = await Deno.readTextFile(
    `${RAIZ_REPOSITORIO}/.github/workflows/arquivar-datalake-google-drive.yml`,
  );
  const wfInmet = await Deno.readTextFile(
    `${RAIZ_REPOSITORIO}/.github/workflows/sincronizar-inmet-historico.yml`,
  );
  const wfPr = await Deno.readTextFile(
    `${RAIZ_REPOSITORIO}/.github/workflows/pr-code-validator.yml`,
  );

  for (const [nome, conteudo] of [["drive", wfDrive], ["inmet", wfInmet]]) {
    assert(
      /actions\/checkout@[0-9a-f]{40}/.test(conteudo),
      `${nome}: actions/checkout deve estar pinada por SHA 40-hex.`,
    );
    assert(
      /denoland\/setup-deno@[0-9a-f]{40}/.test(conteudo),
      `${nome}: denoland/setup-deno deve estar pinada por SHA 40-hex.`,
    );
    assertStringIncludes(conteudo, "submodules: recursive");
    assertStringIncludes(conteudo, "group: datalake-arquivo-frio-meta");
    assertStringIncludes(conteudo, "cancel-in-progress: false");
    assertStringIncludes(conteudo, "R2_DINAMICO_ACCOUNT_ID");
    assertStringIncludes(conteudo, "GOOGLE_DRIVE_REFRESH_TOKEN");
    assertStringIncludes(conteudo, "GOOGLE_DRIVE_PASTA_RAIZ_ID");
    assertStringIncludes(conteudo, "SENTRY_DSN");
  }
  assertStringIncludes(wfDrive, 'cron: "0 6 * * *"');
  assertStringIncludes(wfInmet, 'cron: "0 7 * * *"');
  assertStringIncludes(wfPr, "lint-deno");
  assertStringIncludes(wfPr, "RES_LINT");
  assertStringIncludes(wfPr, "testar-datalake-arquivo-frio");
  assertStringIncludes(wfPr, "RES_DATALAKE");
  assertStringIncludes(wfPr, "testar-migracoes-r2");
  assertStringIncludes(wfPr, "RES_MIGRACOES");
  assertStringIncludes(wfPr, '[ "$RES_GOV" != "success" ]');
  assertStringIncludes(wfPr, '[ "$RES_LINT" != "success" ]');
  assertStringIncludes(wfPr, '[ "$RES_FN" != "success" ]');
  assertStringIncludes(wfPr, '[ "$RES_WK" != "success" ]');
  assertStringIncludes(wfPr, '[ "$RES_GCP" != "success" ]');
  assertStringIncludes(wfPr, '[ "$RES_DATALAKE" != "success" ]');
  assertStringIncludes(wfPr, '[ "$RES_MIGRACOES" != "success" ]');
  assertStringIncludes(wfPr, '[ "$RES_SMOKE" != "success" ]');
});

Deno.test("validador_cabecalhos_spdx: workflow deploy-gcp.yml valida testes, smoke Docker real e saude pos-deploy via IAP preservando .env", async () => {
  const conteudoWorkflow = await Deno.readTextFile(
    `${RAIZ_REPOSITORIO}/.github/workflows/deploy-gcp.yml`,
  );
  assertStringIncludes(conteudoWorkflow, 'gcp/vm-servicos/**');
  assertStringIncludes(conteudoWorkflow, "deno test -A --config supabase/functions/deno.json gcp/vm-servicos/");
  assertStringIncludes(conteudoWorkflow, "deno test -A --config supabase/functions/deno.json gcp/tests/smoke_vm_servicos_docker_test.ts");
  assertStringIncludes(conteudoWorkflow, "docker compose");
  assertStringIncludes(conteudoWorkflow, "--env-file gcp/vm-servicos/.env.example");
  assert(
    /google-github-actions\/auth@[0-9a-f]{40}/.test(conteudoWorkflow),
    "google-github-actions/auth deve estar fixada por SHA de commit completo (40 hex).",
  );
  assertStringIncludes(conteudoWorkflow, "--tunnel-through-iap");
  assertStringIncludes(conteudoWorkflow, "docker compose up -d --build --remove-orphans --wait --wait-timeout 90");
  assertStringIncludes(conteudoWorkflow, "docker compose up -d --force-recreate --no-deps --wait --wait-timeout 90 open-meteo-proxy");
  assertStringIncludes(conteudoWorkflow, ".github/workflows/deploy-gcp.yml");
  assertStringIncludes(conteudoWorkflow, "docker-socket-proxy");
  assertStringIncludes(conteudoWorkflow, "cliente_ingestao_painel.ts");
  assertStringIncludes(conteudoWorkflow, "{{.State.Status}}");

  const conteudoPrValidator = await Deno.readTextFile(
    `${RAIZ_REPOSITORIO}/.github/workflows/pr-code-validator.yml`,
  );
  assertStringIncludes(
    conteudoPrValidator,
    "deno test -A --config supabase/functions/deno.json gcp/tests/smoke_vm_servicos_docker_test.ts",
  );
});

Deno.test("validador_cabecalhos_spdx: todos os arquivos de codigo, migracoes SQL e workflows do repositorio possuem cabecalho SPDX MPL-2.0", async () => {
  const arquivosSemSpdx = await validarCabecalhosSpdxRepositorio(RAIZ_REPOSITORIO);
  assertEquals(
    arquivosSemSpdx,
    [],
    `Os seguintes arquivos do repositório não possuem cabeçalho SPDX MPL-2.0 válido:\n${arquivosSemSpdx.join("\n")}`,
  );
});

Deno.test("validador_cabecalhos_spdx: workflow deploy-functions.yml testa migracoes, functions e workers com fail-fast desativado antes do deploy", async () => {
  const conteudoWorkflow = await Deno.readTextFile(
    `${RAIZ_REPOSITORIO}/.github/workflows/deploy-functions.yml`,
  );

  // Não deve restringir o gatilho push por paths para garantir execução a cada commit
  assert(
    !conteudoWorkflow.includes("paths:"),
    "O workflow não deve restringir paths no push para garantir que todos os testes rodem a cada commit.",
  );

  // Deve testar migrações antes de supabase db push compatível com Supabase CLI v3+
  const idxTesteMigracao = conteudoWorkflow.indexOf("escopo migracoes SQL");
  const idxDbPush = conteudoWorkflow.indexOf(
    'supabase db push --remote --password "$SUPABASE_DB_PASSWORD" --yes',
  );
  assert(idxTesteMigracao > 0 && idxDbPush > idxTesteMigracao);
  assert(
    !conteudoWorkflow.includes('supabase link --project-ref "$PROJECT_ID" --password'),
    "supabase link não deve receber --password no Supabase CLI v3+.",
  );

  // Deve manter deploy independente de falha em migrate-database e fail-fast: false
  assertStringIncludes(conteudoWorkflow, "if: always() && !cancelled()");
  assertStringIncludes(conteudoWorkflow, "fail-fast: false");

  // Deve testar cada Edge Function antes do supabase functions deploy compatível com Supabase CLI v3+
  const idxTesteFunction = conteudoWorkflow.indexOf("escopo function ${{ matrix.function }}");
  const idxDeployFunction = conteudoWorkflow.indexOf(
    'supabase functions deploy ${{ matrix.function }} --remote="$PROJECT_ID" --yes',
  );
  assert(idxTesteFunction > 0 && idxDeployFunction > idxTesteFunction);

  // Deve testar todos os 8 Cloudflare Workers
  for (const worker of ["alertas", "app-links", "catalogo", "cemaden-proxy", "feedback", "fixalog", "painel-api", "previa"]) {
    assertStringIncludes(conteudoWorkflow, `- ${worker}`);
  }
  assertStringIncludes(conteudoWorkflow, 'cloudflare/${{ matrix.worker }}/test/');
  assertStringIncludes(conteudoWorkflow, "- atualizar-dados-dinamicos");
  assertStringIncludes(conteudoWorkflow, "- processar-exclusoes-agendadas");
  assertStringIncludes(conteudoWorkflow, "- enviar-email-auth");
  assertStringIncludes(
    conteudoWorkflow,
    'supabase functions delete sincronizar-clima-picos --remote="$PROJECT_ID" --yes',
  );
  assertStringIncludes(conteudoWorkflow, "smoke-pos-deploy-exclusao:");
  assertStringIncludes(conteudoWorkflow, "smoke-pos-deploy-enviar-email-auth:");
  assertStringIncludes(conteudoWorkflow, "enviar-email-auth");
  assertStringIncludes(conteudoWorkflow, '{"dry_run":true}');
  assert(
    !conteudoWorkflow.includes("secrets.SUPABASE_SERVICE_ROLE_KEY"),
    "smoke-pos-deploy-exclusao não deve exigir secret duplicada SUPABASE_SERVICE_ROLE_KEY; deve resolver a chave secreta via Supabase Management API usando SUPABASE_ACCESS_TOKEN.",
  );
  assert(
    !conteudoWorkflow.includes('select(.name == "service_role")'),
    "smoke-pos-deploy-exclusao não deve selecionar a chave JWT legada 'service_role'; o runtime das Edge Functions injeta a chave moderna type='secret' (sb_secret_*).",
  );
  assertStringIncludes(
    conteudoWorkflow,
    "https://api.supabase.com/v1/projects/${PROJECT_ID}/api-keys?reveal=true",
  );
  assertStringIncludes(
    conteudoWorkflow,
    'select(.type == "secret" and .name == "default") | .api_key',
  );
  assertStringIncludes(conteudoWorkflow, '[[ "$CHAVE_SECRETA" != sb_secret_* ]]');
  assertStringIncludes(conteudoWorkflow, '::add-mask::${CHAVE_SECRETA}');

  // Smoke pós-deploy somente-leitura de Vault e pg_cron (sem jamais expor decrypted_secret)
  assertStringIncludes(conteudoWorkflow, "smoke-pos-deploy-vault-crons:");
  assertStringIncludes(
    conteudoWorkflow,
    "https://api.supabase.com/v1/projects/${PROJECT_ID}/database/query",
  );
  assertStringIncludes(conteudoWorkflow, "vault.secrets");
  assertStringIncludes(conteudoWorkflow, "cron.job_run_details");
  assertStringIncludes(conteudoWorkflow, "atualizar-dados-dinamicos-10m");
  assertStringIncludes(conteudoWorkflow, "processar-exclusoes-agendadas-diario");
  assert(
    !conteudoWorkflow.includes("decrypted_secret"),
    "smoke-pos-deploy-vault-crons nunca deve consultar decrypted_secret em logs/CI; deve auditar apenas nomes em vault.secrets.",
  );

  // Smoke Docker presubmit (pr-code-validator.yml) deve usar corte limpo com chaves modernas sb_publishable_*/sb_secret_*
  const conteudoPrValidator = await Deno.readTextFile(
    `${RAIZ_REPOSITORIO}/.github/workflows/pr-code-validator.yml`,
  );
  assert(
    !conteudoPrValidator.includes("${ANON_KEY:-$PUBLISHABLE_KEY}") &&
      !conteudoPrValidator.includes("${SERVICE_ROLE_KEY:-$SECRET_KEY}"),
    "pr-code-validator.yml não deve priorizar chaves JWT legadas ANON_KEY/SERVICE_ROLE_KEY no smoke Docker.",
  );
  assertStringIncludes(conteudoPrValidator, 'SUPABASE_PUBLISHABLE_KEY="$PUBLISHABLE_KEY"');
  assertStringIncludes(conteudoPrValidator, 'SUPABASE_SECRET_KEY="$SECRET_KEY"');
  assertStringIncludes(conteudoPrValidator, "- enviar-email-auth");
  assertStringIncludes(conteudoPrValidator, "--critico verificador_webhook_auth.ts:100");

  const conteudoSmokeBorda = await Deno.readTextFile(
    `${RAIZ_REPOSITORIO}/.github/workflows/smoke-pos-deploy-borda.yml`,
  );
  assertStringIncludes(conteudoSmokeBorda, "/functions/v1/enviar-email-auth");

  // Deve manter supabase/config.toml sem chaves depreciadas no Supabase CLI v3+ e com atualizar-dados-dinamicos
  const conteudoConfigToml = await Deno.readTextFile(
    `${RAIZ_REPOSITORIO}/supabase/config.toml`,
  );
  assertStringIncludes(conteudoConfigToml, "[functions.atualizar-dados-dinamicos]");
  assertStringIncludes(conteudoConfigToml, "[functions.enviar-email-auth]");
  assert(
    !conteudoConfigToml.includes("[functions.sincronizar-clima-picos]"),
    "supabase/config.toml não deve manter a função legada sincronizar-clima-picos.",
  );
  assert(
    !conteudoConfigToml.includes("# Allow/disallow new user signups via email to your project.\r\nenable_signup") &&
      !conteudoConfigToml.includes("# Allow/disallow new user signups via email to your project.\nenable_signup"),
    "auth.email deve usar enabled em vez de enable_signup no Supabase CLI v3+.",
  );
  assert(
    !conteudoConfigToml.includes("# Allow/disallow new user signups via SMS to your project.\r\nenable_signup") &&
      !conteudoConfigToml.includes("# Allow/disallow new user signups via SMS to your project.\nenable_signup"),
    "auth.sms deve usar enabled em vez de enable_signup no Supabase CLI v3+.",
  );
});
