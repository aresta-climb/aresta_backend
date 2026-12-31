# Design

## Context

Veja `proposal.md` para a motivação. Em `cloudflare/alertas/src/index.ts`, a função `classificarWebhookGithub()` atualmente usa uma abordagem de *blocklist* parcial (introduzida no PR `#122`): apenas uma lista de workflows de validação pré-produção e jobs específicos pré-publicação de release vão para `bugs_pre_prod` (prioridade `3`), enquanto o restante em `main`/`master`/`v*` — incluindo etapas de build/publicação de release, deploys internos, Dependabot, `check_run` Cloudflare, `status` Vercel e até `pr-code-validator.yml` do `aresta_db` — vai para `incidentes_prod` com prioridade `4` ou `5` e label `origem:producao`.

## Goals / Non-Goals

**Goals:**
- Inverter a decisão de roteamento de CI/CD no `aresta-alertas-worker` para **allowlist estrita de `incidentes_prod`**, garantindo que novos workflows adicionados aos repositórios nunca acordem o canal de emergência por acidente.
- Restringir `incidentes_prod` (prioridade `5`, `P0`) aos 5 workflows com impacto imediato em produção ou em contribuidores de croquis (`aresta_db/pr-db-validator.yml`, `aresta_db/pr-integrator.yml`, `aresta_db/deploy.yml`, `aresta_db/monitor-release-editor.yml` e `aresta_backend/smoke-pos-deploy-borda.yml`).
- Ignorar completamente `aresta_db/pr-code-validator.yml` (em branches de PR) e workflows dinâmicos do Dependabot.
- Enviar todas as demais falhas de CI/CD e deploys externos (`check_run`, `status`) em `main`/`master`/`v*` para `bugs_pre_prod` com `prioridadeNtfy: 2` (silencioso) e Issue auto-fechável sem `origem:producao`.
- Simplificar o código removendo a detecção heurística por nome de job (`nomesJobsFalhos`, `ehJobPrePublicacaoRelease`, `ehWorkflowReleaseAppOuEditor`, `ehWorkflowValidacaoPreProd`).

**Non-Goals:**
- Não alterar o roteamento de eventos do Sentry (`PROD`, `TESTE`, `DEV`/Caos, spikes) nem do canal `comunidade-e-prs`.
- Não acoplar `workflow_run` a consultas cruzadas de Issues do Sentry (mantém 1 Issue auto-fechável deduplicada por workflow, evitando esconder falhas de build/timeout/infra que o Sentry não observa).

## Decisions

1. **Allowlist explícita via duas funções puras em `cloudflare/alertas/src/index.ts`:**
   - `ehWorkflowCriticoProducao(repositorio, nomeWorkflow, caminhoWorkflow, branch)`: retorna `true` somente para:
     - `aresta-climb/aresta_db` + `deploy.yml` (qualquer branch);
     - `aresta-climb/aresta_db` + `monitor-release-editor.yml` em `ehBranchProducaoOuRelease(branch)`;
     - `aresta-climb/aresta_backend` + `smoke-pos-deploy-borda.yml` (`Smoke Sintético Pós-Deploy na Borda (Read-Only)`) em `ehBranchProducaoOuRelease(branch)`.
   - `ehWorkflowPrCriticoArestaDb(repositorio, nomeWorkflow, caminhoWorkflow)`: retorna `true` somente para `pr-db-validator.yml` e `pr-integrator.yml` em `aresta-climb/aresta_db` (removendo `pr-code-validator.yml`).
   - *Alternativa descartada:* manter blocklist crescente por nome de workflow/job. Fragilidade já demonstrada com Dependabot, `/approve`, `aresta_painel` e falhas de build Android/iOS vazando para `incidentes-prod`.

2. **Detecção determinística de Dependabot (`ehWorkflowDependabot`):**
   - Retorna `true` antes de qualquer classificação quando `caminhoWorkflow.toLowerCase().startsWith("dynamic/dependabot")` ou `eventoGatilho.toLowerCase() === "dynamic" && loginAtor.toLowerCase() === "dependabot[bot]"`.
   - Evita falsos alertas na `main` quando o GitHub executa jobs dinâmicos de atualização de dependências.

3. **Corte limpo de heurísticas obsoletas (`nomesJobsFalhos`):**
   - Com o pipeline inteiro de release (`Unified App Release`, `Lançamento Editor Aresta`) roteado para `bugs_pre_prod`, inspecionar `nomesJobsFalhos` para separar pré-corte de pós-corte torna-se código morto. Removemos `nomesJobsFalhos` de `index.ts`, `tipos.ts`, `cliente_notificacao_fake.ts` e `cliente_notificacao_fake.test.ts`, preservando `nomesStepsFalhos` para o diagnóstico de `Etapa(s) com Erro` e para o filtro `[VALIDACAO_PR]`.

4. **Prioridade `2` silenciosa e auto-fechamento completo em `bugs_pre_prod`:**
   - Todo `workflow_run` fora da allowlist em `main`/`master`/`v*` (em `failure`, `timed_out` ou `startup_failure`) gera `categoria: "bugs_pre_prod"`, `prioridadeNtfy: 2`, título `🧪 [FALHA DE CI PRÉ-PROD] ${nomeWorkflow} (${branch})` e labels `["origem:teste", "bug", "prioridade:p2-media"]`.
   - `check_run` (Cloudflare) e `status` (Vercel) em `main`/`master`/`v*` seguem o mesmo padrão com título `🧪 [FALHA DE DEPLOY PRÉ-PROD] ${nome} (${branch})`, e o auto-fechamento de `check_run` inclui `🧪 [FALHA DE DEPLOY PRÉ-PROD] ${nomeCheck} (${branch})` além dos títulos anteriores (`🔴`/`🐛`) para encerrar Issues abertas antes do deploy.

## Risks / Trade-offs

- **[Risco] Workflow novo realmente crítico para produção cair em `bugs_pre_prod` até entrar na allowlist** → Mitigação: como a allowlist é pequena e declarativa em uma única função bem documentada (`ehWorkflowCriticoProducao`) e falhas reais em produção continuam cobertas pelo Sentry e pelo `smoke-pos-deploy-borda.yml`, o risco operacional é muito menor do que a fadiga de alerta atual.
- **[Risco] Issues já abertas com título legado `🔴 [FALHA DE CI/CD]` ou `🔴 [FALHA DE DEPLOY]` ficarem órfãs** → Mitigação: mantemos os títulos legados na lista `titulosParaFechar` do auto-fechamento no retorno ao verde.
