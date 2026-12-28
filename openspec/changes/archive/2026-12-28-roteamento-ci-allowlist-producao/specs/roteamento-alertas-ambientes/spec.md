# Spec Delta — `roteamento-alertas-ambientes`

## MODIFIED Requirements

### Requirement: Roteamento de alertas em três canais dedicados com ícones WebP e prioridades graduadas
O sistema SHALL rotear notificações operacionais para três canais independentes no Discord e três tópicos correspondentes no `ntfy` (`incidentes-prod`, `bugs-pre-prod` e `comunidade-e-prs`), servindo três ícones WebP dedicados (`256x256`) pelo próprio Worker.

#### Scenario: Roteamento de incidentes de produção e falhas de deploy para o Canal 1
- **WHEN** ocorrer um erro ou crash do Sentry classificado como `producao` (seja na abertura ou ao ser promovido), um alerta de métrica/spike, ou uma falha (`failure`, `timed_out` ou `startup_failure`) em um dos cinco workflows da allowlist de produção (`aresta_db/deploy.yml`, `aresta_db/monitor-release-editor.yml` em branch crítica, `aresta_backend/smoke-pos-deploy-borda.yml` em branch crítica, ou erro interno em `aresta_db/pr-db-validator.yml` ou `aresta_db/pr-integrator.yml`)
- **THEN** o sistema SHALL entregar o alerta no canal Discord de incidentes de produção e no tópico `incidentes-prod` do `ntfy` com ícone `/icones/incidentes_prod.webp`, utilizando prioridade `5` para eventos fatais, spikes e os cinco workflows críticos da allowlist, e prioridade `4` para erros não-fatais de produção do Sentry

#### Scenario: Auto-fechamento da Issue P0 do monitor de release do Editor ao retornar ao verde na main
- **WHEN** o GitHub notificar um `workflow_run` com `conclusion === "success"` para `monitor-release-editor.yml` (ou `smoke-pos-deploy-borda.yml`) na branch `main`
- **THEN** o sistema SHALL fechar automaticamente a Issue operacional correspondente (`🚨 [FALHA DE DEPLOY/CI] <Nome do Workflow> (main)`) comentando o link da execução bem-sucedida

#### Scenario: Roteamento de bugs de pré-produção (Teste e Dev) para o Canal 2
- **WHEN** ocorrer um erro ou crash do Sentry classificado como `teste` ou `dev` (sem promover uma Issue já `producao`), ou uma falha de CI/CD ou deploy externo fora da allowlist de produção em branch crítica (`main`, `master`, `v*`)
- **THEN** o sistema SHALL entregar o alerta no canal Discord de bugs pré-produção e no tópico `bugs-pre-prod` do `ntfy` com ícone `/icones/bugs_pre_prod.webp`, utilizando prioridade `3` para ocorrências `teste` do Sentry e prioridade `2` (push visual silencioso) para ocorrências `dev` do Sentry e falhas de CI/CD ou deploy pré-produção

#### Scenario: Roteamento de feedbacks comunitários, Pull Requests e Issues manuais para o Canal 3
- **WHEN** o GitHub notificar a abertura ou reabertura de uma Issue sem vínculo com o Sentry (como feedbacks enviados pelo aplicativo ou Issues manuais) ou de um Pull Request
- **THEN** o sistema SHALL entregar o alerta no canal Discord de comunidade e PRs e no tópico `comunidade-e-prs` do `ntfy` com ícone `/icones/comunidade_prs.webp` e prioridade `3`, sem duplicar notificações de Issues recém-criadas ou reabertas automaticamente pelo próprio Worker para eventos do Sentry

### Requirement: Filtragem determinística de recusas legítimas de PR pelo prefixo `[VALIDACAO_PR]`
Para falhas nos workflows críticos de PR comunitário do `aresta_db` (`pr-db-validator.yml` e `pr-integrator.yml`), o sistema SHALL ignorar a falha somente quando a conclusão for `failure`, houver ao menos um step falho e todos iniciarem com `[VALIDACAO_PR]`. Em falha na consulta de steps ao GitHub, SHALL reportar ao Sentry e abrir `P0`. O workflow `pr-code-validator.yml` do `aresta_db` SHALL ser ignorado em branches de PR.

#### Scenario: Falha exclusiva em etapas com prefixo `[VALIDACAO_PR]` é ignorada
- **WHEN** um `workflow_run` de `pr-db-validator.yml` ou `pr-integrator.yml` do `aresta_db` concluir com `failure` e todos os steps falhos iniciarem com `[VALIDACAO_PR]`
- **THEN** o sistema SHALL classificar a ocorrência como recusa legítima de Pull Request e ignorar o evento sem abrir Issue nem notificar nenhum canal

#### Scenario: Falha em `pr-code-validator.yml` do `aresta_db` em branch de PR é ignorada
- **WHEN** um `workflow_run` de `pr-code-validator.yml` (`Validador de Código (Unit Tests)`) do `aresta_db` concluir com `failure`, `timed_out` ou `startup_failure` em uma branch de PR (como `feat/*`, `fix/*` ou `dependabot/*`)
- **THEN** o sistema SHALL ignorar o evento sem abrir Issue nem notificar nenhum canal

#### Scenario: Falha em etapa sem prefixo `[VALIDACAO_PR]`, `timed_out` ou `startup_failure` dispara alerta P0
- **WHEN** um `workflow_run` de `pr-db-validator.yml` ou `pr-integrator.yml` do `aresta_db` concluir com `timed_out` ou `startup_failure` (mesmo que todos os steps falhos iniciem com `[VALIDACAO_PR]`), sem steps falhos identificados, ou com ao menos um step falho sem o prefixo `[VALIDACAO_PR]`
- **THEN** o sistema SHALL abrir ou atualizar a Issue operacional `P0` e notificar o canal `incidentes-prod` com prioridade `5`

#### Scenario: Falha ao consultar steps falhos na API do GitHub reporta ao Sentry e dispara P0 com diagnóstico
- **WHEN** `obterStepsFalhosWorkflowRun` retornar `sucesso: false` durante a classificação de um `workflow_run` crítico ou de PR
- **THEN** o sistema SHALL reportar a falha via `relatarErroSentry` com contexto (`repositorio`, `runId`, `erro`) e incluir o motivo explícito no campo `Etapa(s) com Erro` do alerta e da Issue `P0` aberta

## REMOVED Requirements

### Requirement: Roteamento de falhas de CI pré-produção e pré-publicação de release para `bugs_pre_prod`
**Reason**: Substituído pela inversão para allowlist estrita de `incidentes_prod`, roteando todas as demais falhas de CI/CD e deploys externos para `bugs_pre_prod` com prioridade `2` (silencioso).
**Migration**: Regido pelo requisito `Roteamento de CI/CD por allowlist de produção e padrão silencioso em bugs_pre_prod`.

## ADDED Requirements

### Requirement: Roteamento de CI/CD por allowlist de produção e padrão silencioso em `bugs_pre_prod`
O roteador de webhooks GitHub SHALL ignorar workflows dinâmicos do Dependabot, reservar `incidentes_prod` exclusivamente para a allowlist de cinco workflows críticos e rotear todas as demais falhas de `workflow_run`, `check_run` e `status` em branches críticas (`main`, `master`, `v*`) para `bugs_pre_prod` com prioridade `ntfy` `2` e Issue operacional auto-fechável sem `origem:producao`.

#### Scenario: Workflow dinâmico do Dependabot na branch `main` é ignorado
- **WHEN** o GitHub notificar um `workflow_run` com falha em `main` cujo caminho inicia com `dynamic/dependabot` ou cujo evento é `dynamic` com ator `dependabot[bot]`
- **THEN** o sistema SHALL ignorar o evento sem abrir Issue nem notificar nenhum canal

#### Scenario: Falha no `smoke-pos-deploy-borda.yml` na `main` dispara incidente de produção P0
- **WHEN** `smoke-pos-deploy-borda.yml` (`Smoke Sintético Pós-Deploy na Borda (Read-Only)`) no repositório `aresta-climb/aresta_backend` concluir com `failure`, `timed_out` ou `startup_failure` em `main`, `master` ou tag `v*`
- **THEN** o sistema SHALL notificar `incidentes_prod` com prioridade `5` e abrir ou atualizar a Issue `🚨 [FALHA DE DEPLOY/CI] Smoke Sintético Pós-Deploy na Borda (Read-Only) (<branch>)` com labels `origem:producao`, `emergencia` e `prioridade:p0-critica`

#### Scenario: Falha em pipeline de release ou workflow geral em branch crítica roteia para `bugs_pre_prod` silencioso
- **WHEN** qualquer `workflow_run` fora da allowlist de produção e fora do Dependabot (incluindo `Unified App Release`, `Lançamento Editor Aresta`, `build_android.yml`, `deploy-functions.yml`, `deploy-gcp.yml`, `pr-approve.yml` e workflows recorrentes de pré-produção) concluir com `failure`, `timed_out` ou `startup_failure` em `main`, `master` ou tag `v*`
- **THEN** o sistema SHALL entregar o alerta em `bugs_pre_prod` com prioridade `ntfy` `2` (silencioso) e abrir ou atualizar a Issue deduplicada `🧪 [FALHA DE CI PRÉ-PROD] <Nome do Workflow> (<branch>)` com labels `origem:teste`, `bug` e `prioridade:p2-media`

#### Scenario: Falha externa de `check_run` (Cloudflare) ou `status` (Vercel) em branch crítica roteia para `bugs_pre_prod` silencioso
- **WHEN** ocorrer falha de `check_run` externo (`app.slug !== "github-actions"`) ou `status` (`failure`/`error`, não cancelado) em `main`, `master` ou tag `v*`
- **THEN** o sistema SHALL entregar o alerta em `bugs_pre_prod` com prioridade `ntfy` `2` (silencioso) e abrir ou atualizar a Issue deduplicada `🧪 [FALHA DE DEPLOY PRÉ-PROD] <Serviço/Provedor> (<branch>)` com labels `origem:teste`, `bug` e `prioridade:p2-media`

#### Scenario: Retorno ao verde em `workflow_run` ou `check_run` fecha automaticamente a Issue pré-produção
- **WHEN** um `workflow_run` ou `check_run` externo em branch crítica concluir com `success`
- **THEN** o sistema SHALL encerrar automaticamente a Issue aberta correspondente (`🧪 [FALHA DE CI PRÉ-PROD] <Nome do Workflow> (<branch>)` ou `🧪 [FALHA DE DEPLOY PRÉ-PROD] <Nome do Check> (<branch>)`, além de eventuais títulos legados), comentando o link da execução bem-sucedida
