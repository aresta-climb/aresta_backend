# Spec Delta

## ADDED Requirements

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

## MODIFIED Requirements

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
