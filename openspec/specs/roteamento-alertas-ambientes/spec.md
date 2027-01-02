# roteamento-alertas-ambientes Specification

## Purpose

Classifica deterministicamente a origem de maturidade (`DEV`, `TESTE`, `PRODUÇÃO`) e a severidade (`ERRO`, `FATAL`) de ocorrências do Sentry e eventos operacionais do GitHub, gerenciando a identidade visual, deduplicação por ID e promoção monotônica de Issues no GitHub e roteando notificações para três canais dedicados no Discord e no `ntfy`.

## Requirements

### Requirement: Classificação determinística de origem e severidade de eventos do Sentry
O sistema SHALL determinar a origem (`dev`, `teste` ou `producao`) e a severidade (`erro` ou `fatal`) de cada ocorrência recebida do Sentry a partir dos metadados do evento mais recente da Issue (`release`, `dist`, `environment`, `level`, `tags` e `contexts`).

#### Scenario: Evento originado em build de desenvolvimento ou Robô Caótico
- **WHEN** o evento mais recente possuir sufixo `-dev` na `release`, `environment` igual a `debug`, `development`, `dev`, `robo_caotico` ou `smoke_ci`, `contexts.dart_context.compile_mode` igual a `debug` ou tag `origem_crash` igual a `robo_caotico`
- **THEN** o sistema SHALL classificar a origem como `dev` (destacando o subtipo `caos` quando oriundo do Robô Caótico) sem consultar APIs externas de lojas de aplicativos

#### Scenario: Evento originado em simulador, emulador ou Firebase Test Lab
- **WHEN** o evento mais recente não for `dev` e apresentar `contexts.device.simulator` igual a `true`, assinatura de emulador em modelo/sistema (`sdk_gphone`, `emulator`, `simulator`, `ranchu`, `goldfish`), `environment` igual a `pre_launch_report` ou tag `robo_loja` igual a `true`
- **THEN** o sistema SHALL limitar a origem máxima do evento a `teste`, impedindo sua classificação como `producao`

#### Scenario: Evento do Editor Desktop no canal Beta versus Produção
- **WHEN** o evento mais recente pertencer ao projeto do Editor Desktop (`aresta-editor`) sem marcadores de `dev`
- **THEN** o sistema SHALL classificar a origem como `teste` quando a tag `canal` ou `environment` indicar `beta`, e como `producao` quando indicar `producao` ou pacote final estável

#### Scenario: Verificação de publicação em produção nas lojas mobile com cache em KV
- **WHEN** o evento mais recente pertencer a um aplicativo móvel (`aresta_app` ou `fixalog`) sem marcadores de `dev` nem simulador/robô de loja, e as credenciais de leitura da respectiva loja (`Google Play` para Android ou `App Store Connect` para iOS) estiverem configuradas
- **THEN** o sistema SHALL consultar (utilizando cache de 15 minutos no Cloudflare KV) se o `build`/`versão` está ativo em produção na loja, classificando como `producao` em caso afirmativo e como `teste` caso ainda esteja restrito a faixas de teste interno, fechado, aberto ou TestFlight

### Requirement: Identidade visual, deduplicação canônica e promoção monotônica de Issues no GitHub
O sistema SHALL criar, deduplicar e atualizar Issues no GitHub de forma serializada via Durable Object com SQLite (`CoordenadorAlertasDurableObject`), buscando por `issues/<ID_SENTRY>` no registro SQLite e no GitHub (excluindo Issues fechadas como `not_planned` ou `duplicate`) e aplicando prefixos, labels padronizadas e regra monotônica `(dev, erro) < (dev, fatal) < (teste, erro) < (teste, fatal) < (producao, erro) < (producao, fatal)`.

#### Scenario: Criação de Issue inédita com título, labels coloridas e prioridade correspondentes
- **WHEN** o Sentry notificar uma nova Issue sem Issue elegível correspondente no registro SQLite do Durable Object nem no GitHub para aquele `ID_SENTRY`
- **THEN** o sistema SHALL garantir a existência das labels gerenciadas com suas cores hexadecimais no repositório de destino, criar a Issue com o prefixo de título (`🚨 [PROD • FATAL]`, `🔴 [PROD • ERRO]`, `🟠 [TESTE • FATAL]`, `🟡 [TESTE • ERRO]`, `⚪ [DEV • FATAL]` / `🤖 [CAOS • FATAL]` ou `⚪ [DEV • ERRO]`) e as labels de origem, severidade e prioridade (`p0-critica` a `p3-baixa`) correspondentes
- **AND** SHALL persistir o mapeamento canônico `(chave, repositorio, numero_issue, url_issue, atualizada_em_ms)` no SQLite do Durable Object antes de liberar a próxima requisição concorrente na fila daquela chave

#### Scenario: Webhooks simultâneos em isolates distintos não criam Issues duplicadas
- **WHEN** `issue.created` e `event_alert.triggered` chegarem simultaneamente para o mesmo `ID_SENTRY` em *isolates* diferentes do Worker
- **THEN** ambos os webhooks SHALL ser roteados após validação HMAC-SHA256 para a mesma instância global de `CoordenadorAlertasDurableObject` (`idFromName("sentry:<ID_SENTRY>")`)
- **AND** o segundo webhook SHALL aguardar a conclusão do primeiro sem depender de atrasos artificiais (`sleep`) nem de Cloudflare KV eventualmente consistente, encontrando a Issue canônica recém-registrada no SQLite e evitando criação duplicada e spam de notificação dentro da janela de supressão

#### Scenario: Reabertura e promoção monotônica ao escalar de ambiente ou severidade
- **WHEN** uma Issue canônica elegível no GitHub (aberta ou fechada como `completed`) receber nova ocorrência no Sentry cuja combinação `(origem, severidade)` seja estritamente superior ao patamar atual registrado na Issue
- **THEN** o sistema SHALL reabrir a Issue (caso esteja fechada), atualizar o título e substituir as labels taxonômicas para refletir o novo patamar mais crítico, preservando labels humanas extras, e registrar um comentário detalhando o escalonamento

#### Scenario: Proteção contra rebaixamento em ocorrências posteriores de menor criticidade
- **WHEN** uma Issue canônica já existente no GitHub em patamar superior (como `producao`) receber nova ocorrência ou regressão originada em patamar inferior (como `dev` ou `teste`)
- **THEN** o sistema SHALL preservar intactos o título, a label de origem e a prioridade mais alta já atingidos pela Issue, apenas reabrindo-a (se aplicável) e comentando a nova ocorrência

#### Scenario: Duplicatas fechadas como `not_planned` ou `duplicate` nunca são reabertas
- **WHEN** existir uma Issue fechada com `state_reason` igual a `not_planned` ou `duplicate` contendo o mesmo `issues/<ID_SENTRY>` no corpo e chegar um novo evento (`issue.unresolved` ou `event_alert.triggered`) do Sentry
- **THEN** o sistema SHALL desconsiderar a Issue fechada como `not_planned` ou `duplicate` na seleção da Issue canônica
- **AND** SHALL reutilizar a Issue canônica aberta (ou outra Issue elegível fechada como `completed`, ou criar nova Issue se não houver nenhuma elegível), atualizando o registro SQLite do Durable Object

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

### Requirement: Documentação pública de acompanhamento móvel
O repositório SHALL disponibilizar documentação clara em português explicando como assinar e configurar os três canais de alertas no celular via `ntfy` e no Discord, acessível a partir do `README.md` principal.

#### Scenario: Consulta às instruções de monitoramento móvel
- **WHEN** um membro da equipe ou colaborador consultar o `README.md` do `aresta_backend`
- **THEN** o `README.md` SHALL conter link direto para o guia de acompanhamento no celular detalhando a URL do servidor `ntfy.arestaclimb.com`, os três tópicos (`incidentes-prod`, `bugs-pre-prod`, `comunidade-e-prs`), o significado das prioridades/cores e o passo a passo para Android e iOS

### Requirement: Monitoramento Sentry Crons no gatilho agendado do Worker de alertas
O handler `scheduled` do `aresta-alertas-worker` SHALL emitir check-ins Sentry Crons (`in_progress` → `ok`/`error`, `*/5 * * * *`, `failure_issue_threshold` padrão `1`) usando `sentry_crons` com retry exponencial curto em falhas transitórias (`429`/`5xx`/rede) e diagnóstico explícito sem vazar DSN, SHALL impor `AbortSignal.timeout` em todas as chamadas HTTP externas do Worker e SHALL reportar exceções não tratadas via `relatarErroSentry` antes de propagá-las (Fail-Fast).

#### Scenario: Execução bem-sucedida do reprocessamento agendado emite check-ins `in_progress` e `ok`
- **WHEN** o handler `scheduled` do `aresta-alertas-worker` é acionado com `SENTRY_DSN` configurado e `processarFilaRetentativas` conclui sem erros
- **THEN** o sistema SHALL enviar um check-in `in_progress` com `expressaoCron` igual a `*/5 * * * *` e, ao finalizar, um check-in `ok` com o mesmo `checkInId` e `duracaoSegundos >= 0`

#### Scenario: Falha no reprocessamento agendado reporta ao Sentry, emite check-in `error` e propaga exceção
- **WHEN** ocorre uma exceção inesperada durante o reprocessamento da fila no handler `scheduled`
- **THEN** o sistema SHALL reportar o erro via `relatarErroSentry`, enviar check-in `error` com o mesmo `checkInId` ao Sentry Crons e relançar a exceção sem engoli-la silenciosamente

#### Scenario: Retry exponencial em falhas transitórias de check-in e diagnóstico explícito sem vazar DSN
- **WHEN** o envio de check-in ao Sentry Crons recebe `HTTP 429`, `HTTP 5xx` ou erro de rede/timeout, ou recebe `HTTP 4xx` definitivo
- **THEN** o cliente SHALL retentar até `3` vezes com backoff exponencial (`500 ms`, `1.000 ms`) apenas para `429`/`5xx`/rede, SHALL falhar imediatamente sem retentar em `4xx` definitivos e SHALL registrar diagnóstico explícito da falha sem expor credenciais do DSN

#### Scenario: Chamadas HTTP externas do Worker de alertas impõem AbortSignal.timeout contra travamento do cron
- **WHEN** qualquer cliente HTTP externo do `aresta-alertas-worker` (`Discord`, `ntfy`, `WAHA`, `Resend`, `Sentry`, `GitHub App` ou verificador de lojas) realiza uma requisição `fetch`
- **THEN** o cliente SHALL anexar um `AbortSignal` com timeout limitado (padrão `10 s`) à requisição para impedir que um serviço externo lento (como reinício de `ntfy`/VM) trave `processarFilaRetentativas` e aborte o check-in `ok` do gatilho `scheduled`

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

### Requirement: Coordenação atômica cross-isolate via Durable Object com SQLite
O Worker `aresta-alertas-worker` SHALL exportar `CoordenadorAlertasDurableObject` com SQLite em `wrangler.jsonc`, validando HMAC-SHA256 na borda antes de serializar webhooks com chave de incidente em fila FIFO, roteando também o reprocessamento agendado (`scheduled`) de Issues do Sentry pela mesma instância via rota interna inacessível externamente, e reportando falhas inesperadas ao Sentry.

#### Scenario: Requisição com assinatura HMAC inválida é rejeitada antes de acionar o Durable Object
- **WHEN** uma requisição `POST /webhook/sentry` ou `POST /webhook/github` apresentar assinatura HMAC-SHA256 ausente ou inválida
- **THEN** o Worker SHALL responder HTTP `401` imediatamente na borda sem invocar `COORDENADOR_ALERTAS_DO`

#### Scenario: Falha inesperada dentro do Durable Object é reportada ao Sentry em modo Fail-Fast
- **WHEN** ocorrer uma exceção não tratada durante o processamento serializado dentro de `CoordenadorAlertasDurableObject`
- **THEN** o Durable Object SHALL reportar o erro ao Sentry via `relatarErroSentry`, liberar a fila para requisições subsequentes sem deadlock e propagar a exceção

#### Scenario: Reprocessamento agendado (`scheduled`) de Issue do Sentry serializa via Durable Object e atualiza SQLite
- **WHEN** `processarFilaRetentativas` processar um item `criar_issue_emergencia` contendo `classificacaoSentry` com `idIssueSentry` e `COORDENADOR_ALERTAS_DO` estiver configurado
- **THEN** o sistema SHALL encaminhar o reprocessamento para a instância `idFromName("sentry:<idIssueSentry>")` do `CoordenadorAlertasDurableObject`
- **AND** o reprocessamento SHALL executar serializado na mesma fila FIFO de webhooks concorrentes daquele incidente e persistir o ponteiro canônico na tabela SQLite `issues_canonicas`

#### Scenario: Rota interna de reprocessamento do Durable Object rejeita acesso público na borda
- **WHEN** uma requisição HTTP externa atingir `POST /interno/reprocessar-issue-sentry` diretamente pelo endpoint público do Worker
- **THEN** o Worker SHALL responder HTTP `404` sem executar o reprocessamento nem acionar o Durable Object

### Requirement: Propagação de rastreabilidade de commit (`git_sha`) nas Issues do GitHub e alertas
O classificador de ocorrências do Sentry SHALL extrair metadados de revisão de código (`git_sha`, `commit`, `git_commit` nas tags do evento ou `contexts.app.git_sha`, além de `git_commit_data` opcional) e propagá-los para o corpo das Issues do GitHub (incluindo comentários de nova ocorrência e escalonamento) e para o resumo de alertas enviado ao Discord e ao `ntfy`.

#### Scenario: Evento com tag `git_sha` hexadecimal válido e data do commit gera link clicável na Issue e resumo no alerta
- **WHEN** um evento do Sentry contiver a tag `git_sha` com hash hexadecimal válido (7 a 40 caracteres, ex.: `636793c9`) e a tag `git_commit_data` (ex.: `2026-12-24`) para o repositório `aresta-climb/aresta_app`
- **THEN** o corpo Markdown da Issue SHALL incluir a linha `- **Commit:** [\`636793c9\`](https://github.com/aresta-climb/aresta_app/commit/636793c9) *(2026-12-24)*`
- **AND** o resumo do alerta (Discord/`ntfy`) SHALL exibir o hash curto junto à linha de `Release` (ou em linha própria `Commit` quando `Release` estiver ausente)

#### Scenario: Evento de build local com working tree sujo (`-dirty`) destaca estado local mantendo link para o commit base
- **WHEN** um evento do Sentry contiver `git_sha` com sufixo `-dirty` sobre um hash hexadecimal válido (ex.: `636793c9-dirty`)
- **THEN** o corpo Markdown da Issue SHALL linkar o commit base `636793c9` no repositório correspondente e indicar explicitamente que o build foi gerado com working tree sujo (`-dirty`)
- **AND** o resumo do alerta SHALL exibir `636793c9-dirty`

#### Scenario: Evento sem metadados de commit preserva o formato padrão sem campos vazios
- **WHEN** um evento do Sentry não apresentar tags `git_sha`/`commit`/`git_commit` nem `contexts.app.git_sha`
- **THEN** o corpo da Issue e o resumo do alerta SHALL omitir a linha/sufixo de commit sem introduzir placeholders vazios

### Requirement: Sincronização segura contra fechamento em cascata e ping-pong entre GitHub e Sentry
O sistema SHALL proteger a sincronização bidirecional de fechamento (`issues.closed` no GitHub → `resolved` no Sentry) contra resolução indevida causada pelo encerramento de duplicatas ou Issues descartadas.

#### Scenario: Fechamento de Issue no GitHub como `not_planned` ou `duplicate` não resolve o Sentry
- **WHEN** um humano fechar uma Issue no GitHub vinculada a um `ID_SENTRY` com `state_reason` igual a `not_planned` ou `duplicate`
- **THEN** o sistema SHALL NOT chamar a API do Sentry para marcar a Issue como `resolved`
- **AND** SHALL responder HTTP `200` indicando `sincronizadoSentry: false` e `motivoIgnorado: "fechamento_nao_concluido"`, preservando intactas a Issue no Sentry e quaisquer outras Issues canônicas abertas no GitHub

#### Scenario: Fechamento de Issue quando outra Issue aberta referencia o mesmo `ID_SENTRY` não resolve o Sentry
- **WHEN** um humano fechar uma Issue no GitHub vinculada a um `ID_SENTRY` (mesmo com `state_reason` igual a `completed` ou ausente) e ainda existir ao menos uma outra Issue aberta no mesmo repositório contendo `issues/<ID_SENTRY>` no corpo
- **THEN** o sistema SHALL NOT marcar a Issue como `resolved` no Sentry
- **AND** SHALL atualizar o registro canônico no SQLite do Durable Object para apontar para a Issue aberta remanescente e responder HTTP `200` com `sincronizadoSentry: false` e `motivoIgnorado: "outra_issue_aberta"`

#### Scenario: Fechamento concluído da única Issue aberta resolve a Issue no Sentry normalmente
- **WHEN** um humano fechar a única Issue aberta no GitHub vinculada a um `ID_SENTRY` com `state_reason` diferente de `not_planned` e `duplicate` (como `completed` ou `null`)
- **THEN** o sistema SHALL marcar a Issue correspondente como `resolved` no Sentry

### Requirement: Roteamento de projeto Sentry do Painel Aresta e do Worker `painel-api`
O classificador determinístico de ocorrências do Sentry (`resolverRepositorioPorServicoSentry`) SHALL mapear ocorrências do projeto frontend `aresta-painel` para `aresta-climb/aresta_painel` e ocorrências do serviço backend `painel-api` / `aresta-painel-api` para `aresta-climb/aresta_backend`, preservando o comportamento Fail-Fast para identificadores desconhecidos.

#### Scenario: Evento do projeto `aresta-painel` roteia para `aresta-climb/aresta_painel`
- **WHEN** `resolverRepositorioPorServicoSentry` recebe `"aresta-painel"` ou `"aresta_painel"`
- **THEN** o classificador SHALL retornar `"aresta-climb/aresta_painel"`

#### Scenario: Evento do serviço `painel-api` ou `aresta-painel-api` roteia para `aresta-climb/aresta_backend`
- **WHEN** `resolverRepositorioPorServicoSentry` recebe `"painel-api"` ou `"aresta-painel-api"`
- **THEN** o classificador SHALL retornar `"aresta-climb/aresta_backend"`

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

### Requirement: Disparo 30 min do consenso climático com failover para GCP Cloud Run Jobs e smoke semanal
No cron `7,37 * * * *`, o `aresta-alertas-worker` SHALL executar smoke semanal no GCP Cloud Run Job às terças `09:07 UTC` (com check-in dedicado no Sentry Crons), ou ler `v2/meta/estado_consenso.binarypb` via `DINAMICO_BUCKET` para decidir entre `workflow_dispatch` no GitHub Actions (`<= 45 min`) e failover automático ao Cloud Run Job (`> 45 min`, ausente/corrompido ou falha no dispatch), alertando `fatal` e `incidentes_prod` em falha dupla.

#### Scenario: Janela de smoke semanal às terças-feiras 09:07 UTC aciona Cloud Run diretamente com check-in Sentry Crons
- **WHEN** o gatilho `7,37 * * * *` executa na terça-feira às `09:07 UTC` (dentro da janela `09:00..09:29 UTC`)
- **THEN** o Worker SHALL pular o `workflow_dispatch` do GitHub Actions e acionar diretamente o GCP Cloud Run Job (`aresta-pipelines-producao`) via OAuth2 Service Account JWT `RS256` sob `AbortSignal.timeout`
- **AND** em sucesso SHALL enviar check-in `ok` ao monitor Sentry Crons `smoke-semanal-cloud-run` sem emitir evento de erro no Sentry; em falha (ou credencial ausente) SHALL enviar check-in `error` e reportar `nivel: "error"` ao Sentry com `fingerprint: ["smoke-semanal-cloud-run-falha"]`

#### Scenario: Consenso fresco no R2 (`<= 45 min`) dispara GitHub Actions sem acionar Cloud Run
- **WHEN** o gatilho `7,37 * * * *` executa fora da janela de smoke semanal e `v2/meta/estado_consenso.binarypb` em `DINAMICO_BUCKET` (chave derivada de `ROTA_OBTER_ESTADO_CONSENSO_META`) decodifica íntegro (`inclui_weathernext_3 === true`, `data_inicial_local` `YYYY-MM-DD`, `total_pilares_ativos >= 4`, `shards` não vazio com caminhos `v2/consenso/shards/sXX.binarypb?v=<64hex>` consistentes e `gerado_em` com idade `<= 45 min` e skew futuro `<= 5 min`)
- **THEN** o Worker SHALL disparar `workflow_dispatch` para `aresta-climb/aresta_pipelines` (`coletar-datalake-estendido.yml`, `ref: "main"`) e, recebendo sucesso (`HTTP 204`), SHALL concluir sem acionar o GCP Cloud Run Job e sem emitir erro no Sentry

#### Scenario: Falha no `workflow_dispatch` do GitHub aciona failover imediato no Cloud Run Job com erro no Sentry
- **WHEN** o consenso está fresco (`<= 45 min`), porém o `workflow_dispatch` do GitHub retorna HTTP diferente de `2xx`, erro de rede/timeout ou falha/ausência de credencial GitHub App
- **THEN** o Worker SHALL acionar imediatamente o GCP Cloud Run Job (enviando corpo JSON `{}` vazio compatível com `roles/run.invoker`) e, obtendo sucesso, SHALL reportar erro ao Sentry (`nivel: "error"`, `fingerprint: ["failover-cloud-run-pipelines", "github_dispatch_falhou"]`, tags `motivo: "github_dispatch_falhou"`, `idade_consenso_min`, `executor: "gcp_cloud_run"`)

#### Scenario: Consenso atrasado (`> 45 min`), ausente, truncado ou corrompido pula o GitHub Actions e aciona Cloud Run diretamente
- **WHEN** `v2/meta/estado_consenso.binarypb` em `DINAMICO_BUCKET` apresenta idade estritamente superior a `45 min`, `gerado_em` no futuro além de `5 min`, payload truncado pós-campo-1, `inclui_weathernext_3 !== true`, `total_pilares_ativos < 4`, `shards` vazio/inválido, retorna `null` ou o binding R2 falha/está ausente
- **THEN** o Worker SHALL pular o `workflow_dispatch` do GitHub Actions, acionar diretamente o GCP Cloud Run Job (corpo JSON `{}` vazio) e, obtendo sucesso, SHALL reportar erro ao Sentry (`nivel: "error"`, `fingerprint: ["failover-cloud-run-pipelines", "github_atrasado_ou_falhou"]`, tags `motivo: "github_atrasado_ou_falhou"`, `idade_consenso_min`, `executor: "gcp_cloud_run"`)

#### Scenario: Falha dupla no failover Cloud Run dispara alerta fatal no Sentry e notificação crítica em `incidentes_prod`
- **WHEN** o failover para o GCP Cloud Run Job (motivado por `github_dispatch_falhou` ou `github_atrasado_ou_falhou`) também falha por erro HTTP, rede/timeout ou ausência de `GCP_ALERTAS_CLOUD_RUN_SA_JSON`
- **THEN** o Worker SHALL reportar evento `nivel: "fatal"` ao Sentry (`fingerprint: ["failover-cloud-run-pipelines-falha-dupla", motivo]`, tags `falha_dupla: "true"`, `motivo`, `executor: "gcp_cloud_run"`) e SHALL despachar notificação crítica via `despacharNotificacaoComFallback` para o canal `incidentes_prod` com `prioridadeNtfy: 5`
