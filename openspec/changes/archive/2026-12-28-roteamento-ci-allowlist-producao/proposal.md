# Proposal

## Why

Apesar da melhoria inicial do PR `#122`, o roteador de alertas (`aresta-alertas-worker`) ainda opera por *blocklist* (qualquer falha na `main`/`master`/`v*` cai em `incidentes-prod`), fazendo com que falhas de pipelines de release (Android/iOS/Editor), deploys internos, Dependabot, `/approve` e até `pr-code-validator.yml` do `aresta_db` disparem alarmes em `incidentes-prod` com prioridade 4/5 e label `origem:producao`. Esse ruído crônico compromete a confiança no canal de emergência de produção.

## Governança PMA

- [x] **Dispensa PMA** — Refatoração interna de roteamento operacional de alertas de CI/CD no `aresta-alertas-worker`, sem introdução de funcionalidade de produto para o usuário final nem alteração de contratos canônicos em `aresta_api`.

## What Changes

- **Inversão para allowlist estrita de `incidentes-prod`**: somente falhas em um conjunto explícito de 5 workflows com impacto direto em produção ou bloqueio de contribuidores de croquis vão para `incidentes-prod` (prioridade `5`, `P0`):
  1. `aresta_db/pr-db-validator.yml` *(erro interno fora de `[VALIDACAO_PR]`, `timed_out` ou `startup_failure`)*
  2. `aresta_db/pr-integrator.yml` *(erro interno fora de `[VALIDACAO_PR]`, `timed_out` ou `startup_failure`)*
  3. `aresta_db/deploy.yml` *(publicação R2/D1)*
  4. `aresta_db/monitor-release-editor.yml` *(em `main`/`master`/`v*`)*
  5. `aresta_backend/smoke-pos-deploy-borda.yml` *(em `main`/`master`/`v*`)*
- **Remoção de ruído puro (ignorados sem alerta nem Issue)**:
  - Remover `aresta_db/pr-code-validator.yml` da lista de workflows críticos de PR (alinhando o `aresta_db` aos demais repositórios da organização).
  - Ignorar workflows dinâmicos do Dependabot (`dynamic/dependabot/*` ou `event === "dynamic"` com ator `dependabot[bot]`).
- **Roteamento padrão de demais falhas de CI/CD e deploy para `bugs-pre-prod` silencioso (`prioridadeNtfy: 2`)**:
  - Todo outro `workflow_run` que falhar (`failure`, `timed_out`, `startup_failure`) em `main`/`master`/`v*` — incluindo pipelines completos de release (`Unified App Release`, `Lançamento Editor Aresta`, `build_android.yml`, `build_ios.yml`, `submit_ios_review.yml`), deploys internos, crons e workflows recorrentes de pré-prod — vai para `bugs_pre_prod` com prioridade `ntfy` `2` (silencioso) e Issue auto-fechável `🧪 [FALHA DE CI PRÉ-PROD] <Workflow> (<branch>)` com labels `origem:teste`, `bug`, `prioridade:p2-media`.
  - Falhas externas de `check_run` (Cloudflare) e `status` (Vercel) em `main`/`master`/`v*` passam a rotear para `bugs_pre_prod` com prioridade `ntfy` `2` e Issue auto-fechável `🧪 [FALHA DE DEPLOY PRÉ-PROD] <Check/Provedor> (<branch>)` com labels `origem:teste`, `bug`, `prioridade:p2-media`.
- **Simplificação por corte limpo**: remover as heurísticas parciais de blocklist (`ehWorkflowValidacaoPreProd`, `ehWorkflowReleaseAppOuEditor`, `ehJobPrePublicacaoRelease` e `nomesJobsFalhos`) tornadas obsoletas pela inversão para allowlist.
- **Documentação operacional**: atualizar `docs/acompanhamento_alertas_celular.md` refletindo a nova política de canais e prioridades.

## Capabilities

### New Capabilities
<!-- Nenhuma nova capacidade autônoma; refinamos a capacidade existente de roteamento operacional de alertas. -->

### Modified Capabilities
- `roteamento-alertas-ambientes`: inverter o roteamento de webhooks CI/CD do GitHub para allowlist estrita de `incidentes_prod` (5 workflows críticos), ignorar Dependabot e `aresta_db/pr-code-validator.yml`, e rotear todas as demais falhas de CI/CD e deploys externos (`check_run`/`status`) em `main`/`master`/`v*` para `bugs_pre_prod` com prioridade `ntfy` `2` e Issues auto-fecháveis sem `origem:producao`.

## Impact

- `cloudflare/alertas/src/index.ts`, `cloudflare/alertas/src/tipos.ts`
- `cloudflare/alertas/test/index.test.ts`, `cloudflare/alertas/test/cliente_notificacao_fake.ts`, `cloudflare/alertas/test/cliente_notificacao_fake.test.ts`
- `docs/acompanhamento_alertas_celular.md`
- `openspec/specs/roteamento-alertas-ambientes/spec.md`
