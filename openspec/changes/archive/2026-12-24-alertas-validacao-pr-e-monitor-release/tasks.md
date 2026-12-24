# Tasks

## 1. Suporte no Fake e filtro determinístico `[VALIDACAO_PR]` + Sentry em falha de steps (TDD)

- [x] 1.1 Adicionar `definirFalhaStepsWorkflowRun(erro: string | null)` em `cloudflare/alertas/src/cliente_notificacao_fake.ts` com teste espelhado em `cloudflare/alertas/test/cliente_notificacao_fake.test.ts` (Red → Green), validando que a falha isolada de steps não impede `criarOuComentarIssueOperacional`. Verificar com `deno test -A cloudflare/alertas/test/cliente_notificacao_fake.test.ts`.
- [x] 1.2 Escrever testes comportamentais em `cloudflare/alertas/test/index.test.ts` (Red) cobrindo: (a) falhas de `pr-db-validator.yml`, `pr-code-validator.yml` e `pr-integrator.yml` com 100% dos steps iniciando por `[VALIDACAO_PR]` são ignoradas; (b) step legado sem prefixo (ex.: `"Run Validator"`), step misto (`[VALIDACAO_PR]` + `[ERRO_INTERNO_CI]`) ou lista vazia dispara `P0` (prioridade `5` em `incidentes-prod`); (c) `timed_out` e `startup_failure` **mesmo com todos os steps iniciando por `[VALIDACAO_PR]`** disparam `P0` (matando o mutante das guardas); (d) falha de `obterStepsFalhosWorkflowRun` (`sucesso: false`) reporta ao `RelatorSentryFake`, inclui o motivo no campo `Etapa(s) com Erro` da Issue/alerta e dispara `P0`. Verificar falha inicial com `deno test -A`.
- [x] 1.3 Em `cloudflare/alertas/src/index.ts`, remover `STEPS_RECUSA_LEGITIMA_PR`, adotar `PREFIXO_STEP_VALIDACAO_PR = "[VALIDACAO_PR]"`, bloquear `conclusao === "timed_out"` no filtro de recusa legítima e reportar `!resSteps.sucesso` via `relatarErroSentry` enriquecendo `resumoSteps` (Green + Refactor). Atualizar os testes legados acoplados a nomes sem prefixo em `cloudflare/alertas/test/index.test.ts` (`:740` `"Run Validator"` e `:1594-1619` `"Validar Declaração no Corpo do Pull Request"`). Verificar sucesso com `deno test -A`.

## 2. Monitor de Release do Editor (`P0` na `main` e auto-fechamento) (TDD)

- [x] 2.1 Escrever testes comportamentais em `cloudflare/alertas/test/index.test.ts` (Red) cobrindo: (a) falha de `monitor-release-editor.yml` / `"Monitor de Release do Editor"` na branch `main` roteia para `incidentes-prod` com prioridade `5`, prefixo `🚨 [FALHA DE DEPLOY/CI]` e abre Issue `P0`; (b) falha do mesmo workflow em branch não crítica (ex.: `feat/teste`) é ignorada (não abre `P0` órfão); (c) webhook `workflow_run` `success` subsequente na `main` fecha automaticamente a Issue `🚨 [FALHA DE DEPLOY/CI] Monitor de Release do Editor (main)` (nota: cenário de auto-fechamento já aproveita `ehBranchProducaoOuRelease("main")`, servindo como teste de regressão contratual). Verificar execução com `deno test -A`.
- [x] 2.2 Evoluir `ehWorkflowDeployArestaDb` para `ehWorkflowCriticoArestaDb` (e variável `ehCriticoDb`) nos call sites de classificação e auto-fechamento em `cloudflare/alertas/src/index.ts`, incluindo `monitor-release-editor.yml` / `"Monitor de Release do Editor"` restrito a `ehBranchProducaoOuRelease(branch)` (Green + Refactor). Atualizar `docs/acompanhamento_alertas_celular.md` listando o Monitor de Release do Editor na prioridade `5`. Verificar sucesso com `deno test -A`.

## 3. Validação integral de cobertura e qualidade

- [x] 3.1 Executar a suíte completa de `cloudflare/alertas` (`deno test -A --coverage` + `deno coverage`) e checagem de tipos (`deno check`), confirmando 100% de aprovação e conformidade integral com `AGENTS.md`.

## Workflow follow-up

- Conduzir revisão adversarial no Portão 2 com `@revisor-backend` até `CODIGO_APROVADO` e encerrar o worker.
- Sincronizar delta specs e arquivar a change OpenSpec `alertas-validacao-pr-e-monitor-release`.
- Abrir Pull Request em `aresta-climb/aresta_backend` e aguardar CI verde.
