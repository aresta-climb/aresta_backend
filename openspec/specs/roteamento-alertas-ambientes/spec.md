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
O sistema SHALL criar, deduplicar e atualizar Issues no GitHub buscando pelo identificador canônico `issues/<ID_SENTRY>` no corpo da Issue (aberta ou fechada), aplicando prefixos de título, labels com paleta de cores padronizada e regra monotônica (*High-Water Mark*) na ordem total `(dev, erro) < (dev, fatal) < (teste, erro) < (teste, fatal) < (producao, erro) < (producao, fatal)`.

#### Scenario: Criação de Issue inédita com título, labels coloridas e prioridade correspondentes
- **WHEN** o Sentry notificar uma nova Issue sem Issue correspondente no GitHub para aquele `ID_SENTRY`
- **THEN** o sistema SHALL garantir a existência das labels gerenciadas com suas cores hexadecimais no repositório de destino e criar a Issue com o prefixo de título (`🚨 [PROD • FATAL]`, `🔴 [PROD • ERRO]`, `🟠 [TESTE • FATAL]`, `🟡 [TESTE • ERRO]`, `⚪ [DEV • FATAL]` / `🤖 [CAOS • FATAL]` ou `⚪ [DEV • ERRO]`) e as labels de origem, severidade e prioridade (`p0-critica` a `p3-baixa`) correspondentes

#### Scenario: Reabertura e promoção monotônica ao escalar de ambiente ou severidade
- **WHEN** uma Issue já existente no GitHub (aberta ou fechada) receber nova ocorrência no Sentry cuja combinação `(origem, severidade)` seja estritamente superior ao patamar atual registrado na Issue
- **THEN** o sistema SHALL reabrir a Issue (caso esteja fechada), atualizar o título e substituir as labels taxonômicas para refletir o novo patamar mais crítico, preservando labels humanas extras, e registrar um comentário detalhando o escalonamento

#### Scenario: Proteção contra rebaixamento em ocorrências posteriores de menor criticidade
- **WHEN** uma Issue já existente no GitHub em patamar superior (como `producao`) receber nova ocorrência ou regressão originada em patamar inferior (como `dev` ou `teste`)
- **THEN** o sistema SHALL preservar intactos o título, a label de origem e a prioridade mais alta já atingidos pela Issue, apenas reabrindo-a (se aplicável) e comentando a nova ocorrência

### Requirement: Roteamento de alertas em três canais dedicados com ícones WebP e prioridades graduadas
O sistema SHALL rotear notificações operacionais para três canais independentes no Discord e três tópicos correspondentes no `ntfy` (`incidentes-prod`, `bugs-pre-prod` e `comunidade-e-prs`), servindo três ícones WebP dedicados (`256x256`) pelo próprio Worker.

#### Scenario: Roteamento de incidentes de produção e falhas de deploy para o Canal 1
- **WHEN** ocorrer um erro ou crash do Sentry classificado como `producao` (seja na abertura ou ao ser promovido), um alerta de métrica/spike ou uma falha de pipeline/deploy em branches críticas (`main`, `master`, `v*`, `deploy.yml` ou erro interno de `pr-*.yml`)
- **THEN** o sistema SHALL entregar o alerta no canal Discord de incidentes de produção e no tópico `incidentes-prod` do `ntfy` com ícone `/icones/incidentes_prod.webp`, utilizando prioridade `5` para eventos fatais/spikes/`deploy.yml` e prioridade `4` para erros não-fatais de produção e demais falhas de CI/deploy

#### Scenario: Roteamento de bugs de pré-produção (Teste e Dev) para o Canal 2
- **WHEN** ocorrer um erro ou crash do Sentry classificado como `teste` ou `dev` (sem promover uma Issue já `producao`)
- **THEN** o sistema SHALL entregar o alerta no canal Discord de bugs pré-produção e no tópico `bugs-pre-prod` do `ntfy` com ícone `/icones/bugs_pre_prod.webp`, utilizando prioridade `3` para `teste` e prioridade `2` (push visual silencioso) para `dev`

#### Scenario: Roteamento de feedbacks comunitários, Pull Requests e Issues manuais para o Canal 3
- **WHEN** o GitHub notificar a abertura ou reabertura de uma Issue sem vínculo com o Sentry (como feedbacks enviados pelo aplicativo ou Issues manuais) ou de um Pull Request
- **THEN** o sistema SHALL entregar o alerta no canal Discord de comunidade e PRs e no tópico `comunidade-e-prs` do `ntfy` com ícone `/icones/comunidade_prs.webp` e prioridade `3`, sem duplicar notificações de Issues recém-criadas ou reabertas automaticamente pelo próprio Worker para eventos do Sentry

### Requirement: Documentação pública de acompanhamento móvel
O repositório SHALL disponibilizar documentação clara em português explicando como assinar e configurar os três canais de alertas no celular via `ntfy` e no Discord, acessível a partir do `README.md` principal.

#### Scenario: Consulta às instruções de monitoramento móvel
- **WHEN** um membro da equipe ou colaborador consultar o `README.md` do `aresta_backend`
- **THEN** o `README.md` SHALL conter link direto para o guia de acompanhamento no celular detalhando a URL do servidor `ntfy.arestaclimb.com`, os três tópicos (`incidentes-prod`, `bugs-pre-prod`, `comunidade-e-prs`), o significado das prioridades/cores e o passo a passo para Android e iOS

### Requirement: Monitoramento Sentry Crons no gatilho agendado do Worker de alertas
O handler `scheduled` do `aresta-alertas-worker` SHALL emitir check-ins Sentry Crons (`in_progress` no início e `ok` ao concluir ou `error` em caso de exceção não tratada) com o slug de monitor configurável (`SENTRY_CRONS_MONITOR_SLUG`, padrão `aresta-alertas-worker`) e expressão cron `*/5 * * * *`, reportando falhas não tratadas ao Sentry via `relatarErroSentry` antes de propagar a exceção (Fail-Fast).

#### Scenario: Execução bem-sucedida do reprocessamento agendado emite check-ins `in_progress` e `ok`
- **WHEN** o handler `scheduled` do `aresta-alertas-worker` é acionado com `SENTRY_DSN` configurado e `processarFilaRetentativas` conclui sem erros
- **THEN** o sistema SHALL enviar um check-in `in_progress` com `expressaoCron` igual a `*/5 * * * *` e, ao finalizar, um check-in `ok` com o mesmo `checkInId` e `duracaoSegundos >= 0`

#### Scenario: Falha no reprocessamento agendado reporta ao Sentry, emite check-in `error` e propaga exceção
- **WHEN** ocorre uma exceção inesperada durante o reprocessamento da fila no handler `scheduled`
- **THEN** o sistema SHALL reportar o erro via `relatarErroSentry`, enviar check-in `error` com o mesmo `checkInId` ao Sentry Crons e relançar a exceção sem engoli-la silenciosamente
