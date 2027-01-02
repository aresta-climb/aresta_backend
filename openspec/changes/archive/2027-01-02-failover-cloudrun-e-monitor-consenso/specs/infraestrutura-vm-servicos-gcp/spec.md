## MODIFIED Requirements

### Requirement: Monitoramento contínuo de saúde da VM integrado ao Sentry e Sentry Crons
O serviço `monitor-saude` SHALL coletar periodicamente RAM, disco, carga sustentada (`load 5m`), contêineres Docker via `docker-socket-proxy` HTTP somente leitura e o frescor externo na CDN tanto de `v1/indice.binarypb` (`<= 30 min`) quanto de `v2/meta/estado_consenso.binarypb` (`<= 75 min`), emitindo check-ins Sentry Crons (`vm-servicos-saude`) e alertas deduplicados por transição e batimento de `6 h`.

#### Scenario: Coleta saudável emite check-ins Sentry Crons sem gerar alertas falsos
- **WHEN** RAM e disco estão abaixo dos limites configurados, a carga média de 5 min é menor ou igual ao limite (padrão `2.0`, mesmo que `load 1m` tenha pico pontual), todos os contêineres esperados (`ntfy`, `waha`, `cloudflared`, `open-meteo-proxy`, `docker-socket-proxy`) estão com estado `running`, `HEAD dinamico.arestaclimb.com/v1/indice.binarypb` responde `HTTP 200` com idade `<= 30 min` e `HEAD dinamico.arestaclimb.com/v2/meta/estado_consenso.binarypb` responde `HTTP 200` com idade `<= 75 min`
- **THEN** `executarCicloMonitoramento` SHALL emitir check-ins `in_progress` e `ok` para o monitor `vm-servicos-saude` e SHALL NOT enviar eventos de erro/alerta ao Sentry

#### Scenario: Degradação de recurso ou contêiner caído dispara alerta deduplicado por transição e batimento de 6 horas
- **WHEN** o uso de RAM atinge ou ultrapassa o limite (padrão `85%`), o disco atinge ou ultrapassa o limite (padrão `85%`), a carga de 5 min ultrapassa estritamente o limite (`media5m > 2.0`) ou algum contêiner esperado está ausente ou fora do estado `running`
- **THEN** o monitor SHALL enviar imediatamente um evento ao Sentry com `fingerprint` determinístico e `transicao = "queda"` no primeiro ciclo degradado, suprimir reenvios enquanto a condição persistir por menos de 6 horas, reenviar com `transicao = "persistencia_6h"` após 6 horas contínuas e resetar o estado ao normalizar para alertar imediatamente em nova queda futura

#### Scenario: Índice dinâmico indisponível ou congelado há mais de 30 minutos dispara alerta deduplicado sem abortar o ciclo da VM
- **WHEN** `HEAD https://dinamico.arestaclimb.com/v1/indice.binarypb` (sob `AbortSignal.timeout`) falha por rede/timeout, responde status diferente de `200`, retorna `Last-Modified` ausente/inválido ou apresenta idade superior ao limite configurado (padrão `30 min`)
- **THEN** o monitor SHALL emitir alerta de nível `error` com `chave = "pipeline_dinamico_parado"` e deduplicação por transição/batimento de `6 h` ao Sentry mantendo intactos a coleta local da VM e o check-in `ok` de `vm-servicos-saude`

#### Scenario: Estado de consenso climático indisponível ou congelado há mais de 75 minutos dispara alerta deduplicado sem abortar o ciclo da VM
- **WHEN** `HEAD https://dinamico.arestaclimb.com/v2/meta/estado_consenso.binarypb` (sob `AbortSignal.timeout`) falha por rede/timeout, responde status diferente de `200`, retorna `Last-Modified` ausente/inválido ou apresenta idade superior ao limite configurado (padrão `75 min`)
- **THEN** o monitor SHALL emitir alerta de nível `error` com `chave = "pipeline_consenso_parado"`, `tags.recurso = "pipeline_consenso"` e deduplicação por transição/batimento de `6 h` ao Sentry mantendo intactos a coleta local da VM, a checagem de `v1/indice.binarypb` e o check-in `ok` de `vm-servicos-saude`

#### Scenario: Falha na leitura de métricas ou socket Docker reporta erro ao Sentry e emite check-in `error`
- **WHEN** um coletor local da VM falha (ex.: `/proc/meminfo` malformado, `/proc/loadavg` inválido, `df` com saída inválida ou falha de conexão/HTTP no `docker-socket-proxy`)
- **THEN** `executarCicloMonitoramento` SHALL reportar a exceção ao Sentry com `fingerprint = [monitorSlug, "falha-coleta", coletor]` e tag `coletor` indicando a origem (`memoria`, `carga`, `disco`, `docker` ou `desconhecida`) para evitar colisão entre falhas distintas, emitir check-in `error` com o mesmo `checkInId` e propagar ou registrar explicitamente a falha conforme o contrato de ciclo
