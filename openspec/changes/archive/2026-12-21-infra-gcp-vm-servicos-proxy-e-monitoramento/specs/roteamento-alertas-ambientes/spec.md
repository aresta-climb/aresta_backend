# Delta Spec: roteamento-alertas-ambientes

## ADDED Requirements

### Requirement: Monitoramento Sentry Crons no gatilho agendado do Worker de alertas
O handler `scheduled` do `aresta-alertas-worker` SHALL emitir check-ins Sentry Crons (`in_progress` no início e `ok` ao concluir ou `error` em caso de exceção não tratada) com o slug de monitor configurável (`SENTRY_CRONS_MONITOR_SLUG`, padrão `aresta-alertas-worker`) e expressão cron `*/5 * * * *`, reportando falhas não tratadas ao Sentry via `relatarErroSentry` antes de propagar a exceção (Fail-Fast).

#### Scenario: Execução bem-sucedida do reprocessamento agendado emite check-ins `in_progress` e `ok`
- **WHEN** o handler `scheduled` do `aresta-alertas-worker` é acionado com `SENTRY_DSN` configurado e `processarFilaRetentativas` conclui sem erros
- **THEN** o sistema SHALL enviar um check-in `in_progress` com `expressaoCron` igual a `*/5 * * * *` e, ao finalizar, um check-in `ok` com o mesmo `checkInId` e `duracaoSegundos >= 0`

#### Scenario: Falha no reprocessamento agendado reporta ao Sentry, emite check-in `error` e propaga exceção
- **WHEN** ocorre uma exceção inesperada durante o reprocessamento da fila no handler `scheduled`
- **THEN** o sistema SHALL reportar o erro via `relatarErroSentry`, enviar check-in `error` com o mesmo `checkInId` ao Sentry Crons e relançar a exceção sem engoli-la silenciosamente
