## MODIFIED Requirements

### Requirement: Roteamento de alertas em três canais dedicados com ícones WebP e prioridades graduadas
O sistema SHALL rotear notificações operacionais para três canais independentes no Discord e três tópicos correspondentes no `ntfy` (`incidentes-prod`, `bugs-pre-prod` e `comunidade-e-prs`), servindo três ícones WebP dedicados (`256x256`) pelo próprio Worker.

#### Scenario: Roteamento de incidentes de produção e falhas de deploy para o Canal 1
- **WHEN** ocorrer um erro ou crash do Sentry classificado como `producao` (seja na abertura ou ao ser promovido), um alerta de métrica/spike ou uma falha de pipeline/deploy em branches críticas (`main`, `master`, `v*`, `deploy.yml`, `monitor-release-editor.yml` / `"Monitor de Release do Editor"` em branch crítica, ou erro interno de `pr-*.yml`)
- **THEN** o sistema SHALL entregar o alerta no canal Discord de incidentes de produção e no tópico `incidentes-prod` do `ntfy` com ícone `/icones/incidentes_prod.webp`, utilizando prioridade `5` para eventos fatais, spikes, `deploy.yml`, `monitor-release-editor.yml` (em branch crítica) e erro interno de `pr-*.yml`, e prioridade `4` para erros não-fatais de produção e demais falhas de CI/deploy

#### Scenario: Auto-fechamento da Issue P0 do monitor de release do Editor ao retornar ao verde na main
- **WHEN** o GitHub notificar um `workflow_run` com `conclusion === "success"` para `monitor-release-editor.yml` (ou nome `"Monitor de Release do Editor"`) na branch `main`
- **THEN** o sistema SHALL fechar automaticamente a Issue operacional correspondente (`🚨 [FALHA DE DEPLOY/CI] Monitor de Release do Editor (main)`) comentando o link da execução bem-sucedida

#### Scenario: Roteamento de bugs de pré-produção (Teste e Dev) para o Canal 2
- **WHEN** ocorrer um erro ou crash do Sentry classificado como `teste` ou `dev` (sem promover uma Issue já `producao`)
- **THEN** o sistema SHALL entregar o alerta no canal Discord de bugs pré-produção e no tópico `bugs-pre-prod` do `ntfy` com ícone `/icones/bugs_pre_prod.webp`, utilizando prioridade `3` para `teste` e prioridade `2` (push visual silencioso) para `dev`

#### Scenario: Roteamento de feedbacks comunitários, Pull Requests e Issues manuais para o Canal 3
- **WHEN** o GitHub notificar a abertura ou reabertura de uma Issue sem vínculo com o Sentry (como feedbacks enviados pelo aplicativo ou Issues manuais) ou de um Pull Request
- **THEN** o sistema SHALL entregar o alerta no canal Discord de comunidade e PRs e no tópico `comunidade-e-prs` do `ntfy` com ícone `/icones/comunidade_prs.webp` e prioridade `3`, sem duplicar notificações de Issues recém-criadas ou reabertas automaticamente pelo próprio Worker para eventos do Sentry

## ADDED Requirements

### Requirement: Filtragem determinística de recusas legítimas de PR pelo prefixo `[VALIDACAO_PR]`
Para falhas nos workflows de PR do `aresta_db`, o sistema SHALL ignorar a falha somente quando a conclusão não for `startup_failure` nem `timed_out`, houver ao menos um step falho e todos iniciarem com `[VALIDACAO_PR]`. Em falha na consulta de steps ao GitHub, SHALL reportar ao Sentry, registrar o erro no alerta/Issue e abrir `P0`.

#### Scenario: Falha exclusiva em etapas com prefixo `[VALIDACAO_PR]` é ignorada
- **WHEN** um `workflow_run` de `pr-db-validator.yml`, `pr-code-validator.yml` ou `pr-integrator.yml` concluir com `failure` e todos os steps falhos iniciarem com `[VALIDACAO_PR]` (por exemplo, `[VALIDACAO_PR] Recusa na Validação do Database` ou `[VALIDACAO_PR] Validar Declaração no Corpo do Pull Request`)
- **THEN** o sistema SHALL classificar a ocorrência como recusa legítima de Pull Request e ignorar o evento sem abrir Issue nem notificar nenhum canal

#### Scenario: Falha em etapa sem prefixo `[VALIDACAO_PR]`, `timed_out` ou `startup_failure` dispara alerta P0
- **WHEN** um `workflow_run` de PR do `aresta_db` concluir com `timed_out` ou `startup_failure` (mesmo que todos os steps falhos iniciem com `[VALIDACAO_PR]`), sem steps falhos identificados, ou com ao menos um step falho sem o prefixo `[VALIDACAO_PR]` (por exemplo, `[ERRO_INTERNO_CI]`, `Checkout`, `Install dependencies` ou nome legado sem prefixo)
- **THEN** o sistema SHALL abrir ou atualizar a Issue operacional `P0` e notificar o canal `incidentes-prod` com prioridade `5`

#### Scenario: Falha ao consultar steps falhos na API do GitHub reporta ao Sentry e dispara P0 com diagnóstico
- **WHEN** `obterStepsFalhosWorkflowRun` retornar `sucesso: false` durante a classificação de um `workflow_run` crítico ou de PR
- **THEN** o sistema SHALL reportar a falha via `relatarErroSentry` com contexto (`repositorio`, `runId`, `erro`) e incluir o motivo explícito no campo `Etapa(s) com Erro` do alerta e da Issue `P0` aberta
