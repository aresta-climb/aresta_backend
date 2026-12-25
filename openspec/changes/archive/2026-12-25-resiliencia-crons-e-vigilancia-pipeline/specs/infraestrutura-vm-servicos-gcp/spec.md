## MODIFIED Requirements

### Requirement: Monitoramento contínuo de saúde da VM integrado ao Sentry e Sentry Crons
O serviço `monitor-saude` SHALL coletar periodicamente RAM, disco, carga de CPU, status dos contêineres Docker esperados via Unix socket e o frescor externo do índice dinâmico público (`HEAD https://dinamico.arestaclimb.com/v1/indice.binarypb`), emitindo check-ins Sentry Crons (`vm-servicos-saude`) e alertas deduplicados ao Sentry por transição de estado e batimento a cada 6 horas.

#### Scenario: Coleta saudável emite check-ins Sentry Crons sem gerar alertas falsos
- **WHEN** RAM, disco e carga estão abaixo dos limites configurados, todos os contêineres esperados (`ntfy`, `waha`, `cloudflared`, `open-meteo-proxy`) estão com estado `running` e `HEAD dinamico.arestaclimb.com/v1/indice.binarypb` responde `HTTP 200` com `Last-Modified` dentro do limite de idade (padrão `30 min`)
- **THEN** `executarCicloMonitoramento` SHALL emitir check-ins `in_progress` e `ok` para o monitor `vm-servicos-saude` e SHALL NOT enviar eventos de erro/alerta ao Sentry

#### Scenario: Degradação de recurso ou contêiner caído dispara alerta deduplicado por transição e batimento de 6 horas
- **WHEN** o uso de RAM ultrapassa o limite (padrão `85%`), o disco ultrapassa o limite (padrão `85%`), a carga de 1 min ultrapassa o limite (padrão `2.0`) ou algum contêiner esperado está ausente ou fora do estado `running`
- **THEN** o monitor SHALL enviar imediatamente um evento ao Sentry com `fingerprint` determinístico e `transicao = "queda"` no primeiro ciclo degradado, suprimir reenvios enquanto a condição persistir por menos de 6 horas, reenviar com `transicao = "persistencia_6h"` após 6 horas contínuas e resetar o estado ao normalizar para alertar imediatamente em nova queda futura

#### Scenario: Índice dinâmico indisponível ou congelado há mais de 30 minutos dispara alerta deduplicado sem abortar o ciclo da VM
- **WHEN** `HEAD https://dinamico.arestaclimb.com/v1/indice.binarypb` (sob `AbortSignal.timeout`) falha por rede/timeout, responde status diferente de `200`, retorna `Last-Modified` ausente/inválido ou apresenta idade superior ao limite configurado (padrão `30 min`)
- **THEN** o monitor SHALL emitir alerta de nível `error` com `chave = "pipeline_dinamico_parado"` e deduplicação por transição/batimento de `6 h` ao Sentry mantendo intactos a coleta local da VM e o check-in `ok` de `vm-servicos-saude`

#### Scenario: Falha na leitura de métricas ou socket Docker reporta erro ao Sentry e emite check-in `error`
- **WHEN** um coletor local da VM falha (ex.: `/proc/meminfo` malformado, `df` com saída inválida ou falha de conexão no socket Docker)
- **THEN** `executarCicloMonitoramento` SHALL reportar a exceção ao Sentry, emitir check-in `error` com o mesmo `checkInId` e propagar ou registrar explicitamente a falha conforme o contrato de ciclo
