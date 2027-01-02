# Tasks

## 1. Testes TDD (Red) e Contrato de Roteamento

- [x] 1.1 Atualizar e expandir os testes comportamentais em `cloudflare/alertas/test/index.test.ts` (e remover `nomesJobsFalhos`/`definirJobsFalhosWorkflowRun` obsoletos de `cloudflare/alertas/test/cliente_notificacao_fake.ts` e `cloudflare/alertas/test/cliente_notificacao_fake.test.ts`), cobrindo: allowlist de 5 workflows em `incidentes_prod` (incluindo `smoke-pos-deploy-borda.yml` com `failure`/`timed_out`/`startup_failure` e auto-fechamento no verde), exclusão de `aresta_db/pr-code-validator.yml`, descarte de workflows dinâmicos do Dependabot, roteamento padrão silencioso (`prioridade: 2`, `bugs_pre_prod`, Issue `🧪 [FALHA DE CI PRÉ-PROD]` sem `origem:producao`) para releases e demais workflows em `main`/`master`/`v*`, e roteamento silencioso (`prioridade: 2`, `bugs_pre_prod`, Issue `🧪 [FALHA DE DEPLOY PRÉ-PROD]` auto-fechável) para `check_run` Cloudflare e `status` Vercel; confirmar falha inicial (Red) via `deno test -A --config supabase/functions/deno.json cloudflare/alertas/test/`.

## 2. Implementação da Allowlist e Corte Limpo (Green/Refactor)

- [x] 2.1 Refatorar `cloudflare/alertas/src/index.ts` e `cloudflare/alertas/src/tipos.ts` para aplicar a allowlist estrita de `incidentes_prod` (`ehWorkflowCriticoProducao` com `deploy.yml`, `monitor-release-editor.yml` e `smoke-pos-deploy-borda.yml`; `ehWorkflowPrCriticoArestaDb` apenas com `pr-db-validator.yml` e `pr-integrator.yml`), ignorar workflows dinâmicos do Dependabot (`ehWorkflowDependabot`), rotear todas as demais falhas de `workflow_run`, `check_run` e `status` em `main`/`master`/`v*` para `bugs_pre_prod` com `prioridadeNtfy: 2` e Issues auto-fecháveis, e remover código obsoleto (`ehWorkflowValidacaoPreProd`, `ehWorkflowReleaseAppOuEditor`, `ehJobPrePublicacaoRelease`, `nomesJobsFalhos`); verificar que `deno test -A --config supabase/functions/deno.json cloudflare/alertas/test/` passa integralmente (Green).

## 3. Documentação e Validação Completa

- [x] 3.1 Atualizar `docs/acompanhamento_alertas_celular.md` refletindo a allowlist de 5 workflows críticos em `incidentes-prod` e o roteamento silencioso (`prioridade 2`) de falhas gerais de CI/CD e deploy pré-produção em `bugs-pre-prod`, verificando consistência com a especificação.
- [x] 3.2 Executar validação integral de qualidade: `validador_cabecalhos_spdx_test.ts`, `deno lint`, `deno test` com cobertura LCOV + `validador_cobertura_lcov.ts`, e bundle `wrangler deploy --dry-run` + integração `workerd` do worker `alertas`, confirmando zero erros e metas de cobertura superadas.

## Workflow follow-up

- Arquivar a mudança OpenSpec (`openspec-archive-change`) sincronizando `openspec/specs/roteamento-alertas-ambientes/spec.md`.
- Fazer commit assinado com DCO (`git commit -s`), push, abrir Pull Request e solicitar auto-merge com `/aprovar`.
