## MODIFIED Requirements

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

## ADDED Requirements

### Requirement: Coordenação atômica cross-isolate via Durable Object com SQLite
O Worker `aresta-alertas-worker` SHALL exportar `CoordenadorAlertasDurableObject` com SQLite (`new_sqlite_classes`) em `wrangler.jsonc`, validando HMAC-SHA256 na borda antes de encaminhar webhooks com chave de incidente para a instância global dedicada, serializando execuções em fila FIFO sem manter `blockConcurrencyWhile` sobre I/O externo e reportando falhas inesperadas ao Sentry.

#### Scenario: Requisição com assinatura HMAC inválida é rejeitada antes de acionar o Durable Object
- **WHEN** uma requisição `POST /webhook/sentry` ou `POST /webhook/github` apresentar assinatura HMAC-SHA256 ausente ou inválida
- **THEN** o Worker SHALL responder HTTP `401` imediatamente na borda sem invocar `COORDENADOR_ALERTAS_DO`

#### Scenario: Falha inesperada dentro do Durable Object é reportada ao Sentry em modo Fail-Fast
- **WHEN** ocorrer uma exceção não tratada durante o processamento serializado dentro de `CoordenadorAlertasDurableObject`
- **THEN** o Durable Object SHALL reportar o erro ao Sentry via `relatarErroSentry`, liberar a fila para requisições subsequentes sem deadlock e propagar a exceção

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
