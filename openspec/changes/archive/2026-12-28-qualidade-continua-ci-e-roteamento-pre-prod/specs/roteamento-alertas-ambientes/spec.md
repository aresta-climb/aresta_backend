## ADDED Requirements

### Requirement: Roteamento de falhas de CI pré-produção e pré-publicação de release para `bugs_pre_prod`
O roteador de webhooks GitHub (`aresta-alertas-worker`) SHALL classificar falhas (`failure`, `timed_out` ou `startup_failure`) em branches críticas provenientes de workflows recorrentes de validação pré-produção (Robô Caótico, Smoke Pós-Build pré-release, Smoke Docker GCP recorrente, Smoke E2E recorrente e Auditoria de Mutation Testing) ou exclusivamente de etapas pré-publicação em workflows de release (`release_new_app_version.yml` e `release-editor.yml`) no canal `bugs_pre_prod` (`🧪 [FALHA DE CI PRÉ-PROD]`), com labels `origem:teste`, `bug`, `prioridade:p2-media` e fechamento automático ao retornar ao verde.

#### Scenario: Falha ou timeout em workflow recorrente de validação pré-produção roteia para `bugs_pre_prod`
- **WHEN** um `workflow_run` na branch `main` de workflow de validação pré-produção (ex.: `caos-recorrente.yml`, `smoke-pos-build-recorrente.yml`, `smoke-docker-gcp-recorrente.yml`, `smoke-e2e-recorrente.yml` ou `auditoria-mutacao-semanal.yml`) conclui com `failure`, `timed_out` ou `startup_failure`
- **THEN** o Worker SHALL entregar o alerta no canal `bugs_pre_prod` (prioridade `ntfy` 3) e abrir ou atualizar a Issue `🧪 [FALHA DE CI PRÉ-PROD] <Nome do Workflow> (main)` com labels `origem:teste`, `bug` e `prioridade:p2-media`

#### Scenario: Falha exclusiva em etapa pré-publicação de workflow de release roteia para `bugs_pre_prod`
- **WHEN** `release_new_app_version.yml` ou `release-editor.yml` falha na branch `main` e todos os jobs falhos identificados pertencem exclusivamente às etapas pré-corte/pré-publicação (`prepare_release`, `build_e_smoke_android`, `build_e_smoke_ios` ou equivalentes sem corte/publicação)
- **THEN** o Worker SHALL rotear o alerta e a Issue para `bugs_pre_prod` (`🧪 [FALHA DE CI PRÉ-PROD]`), preservando `incidentes_prod` quando houver falha em etapas de corte/publicação ou indisponibilidade na consulta de jobs

#### Scenario: Retorno ao verde fecha automaticamente a Issue de CI pré-produção
- **WHEN** o mesmo workflow de validação pré-produção ou release concluir com `success` na branch `main`
- **THEN** o Worker SHALL encerrar automaticamente a Issue aberta com título `🧪 [FALHA DE CI PRÉ-PROD] <Nome do Workflow> (main)` comentando o link da execução bem-sucedida
