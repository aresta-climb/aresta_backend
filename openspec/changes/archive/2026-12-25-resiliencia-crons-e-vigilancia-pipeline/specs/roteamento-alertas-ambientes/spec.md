## MODIFIED Requirements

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
