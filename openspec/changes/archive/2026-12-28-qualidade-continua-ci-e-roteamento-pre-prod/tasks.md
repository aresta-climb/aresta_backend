# Tasks

## 1. Roteamento `bugs_pre_prod` no `aresta-alertas-worker`

- [x] 1.1 Estender `ResultadoObterStepsWorkflowGithub` e `ClienteGithubAppHttp.obterStepsFalhosWorkflowRun` (além do `ClienteGithubAppFake`) para retornar `nomesJobsFalhos` junto aos steps falhos, validado via `deno test` em `cloudflare/alertas/test/`
- [x] 1.2 Implementar classificação `bugs_pre_prod` (`🧪 [FALHA DE CI PRÉ-PROD]`) para falhas (`failure`, `timed_out`, `startup_failure`) de workflows recorrentes pré-produção e etapas pré-publicação de release, mais auto-fechamento no retorno ao verde, validado via testes TDD em `cloudflare/alertas/test/index.test.ts`

## 2. Mutation Testing Incremental e Cadência Condicional

- [x] 2.1 Estender `supabase/functions/compartilhado/auditor_mutacao.ts` para suportar `--base-sha` e `--arquivos-modificados` (união deduplicada dos 6 módulos críticos + arquivos modificados com teste espelhado 1:1), validado via `auditor_mutacao_test.ts`
- [x] 2.2 Atualizar `.github/workflows/auditoria-mutacao-semanal.yml` para cadência diária condicional (`HEAD != ultimo_sha` ou `>= 7 dias`, sem re-executar no mesmo SHA) passando `--base-sha` ao auditor

## 3. Smoke Diário de Borda e Smoke Docker GCP Recorrente

- [x] 3.1 Adicionar auditoria `dry_run` somente-leitura de `processar-exclusoes-agendadas` em `.github/workflows/smoke-pos-deploy-borda.yml` e criar `.github/workflows/smoke-docker-gcp-recorrente.yml` sob cadência diária condicional com piso semanal

## 4. Verificação Integral de Qualidade e CI

- [x] 4.1 Validar `deno lint`, `validador_cabecalhos_spdx_test.ts`, suítes de testes (`alertas`, `compartilhado`, `gcp`), cobertura LCOV e `wrangler deploy --dry-run` sem regressões
