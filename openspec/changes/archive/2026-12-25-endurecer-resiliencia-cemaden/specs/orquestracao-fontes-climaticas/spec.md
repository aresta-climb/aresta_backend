# Spec Delta

## MODIFIED Requirements

### Requirement: Cache derivado de 24 h do cadastro CEMADEN cobrindo todas as 27 UFs e diagnóstico por UF
O sistema SHALL manter cache de `24 h` em `public.cache_cadastro_cemaden` (RLS `service_role`, `hash_picos` e `ufs_alvo` automáticas das 27 UFs, reusando o anterior se a renovação falhar), coletar `getJson2.php` em lotes limitados (`3` UFs) com *jitter* e *circuit-breaker* intra-tick, detalhar UFs falhas/abortadas, alertar picos sem cobertura e exigir `3` ciclos degradados para alertar `cemaden` no Sentry.

#### Scenario: Cache hit de 24 h sem download de 311_24.json e invalidação automática por novo pico
- **WHEN** o cache em `cache_cadastro_cemaden` possui idade inferior a `24 h` e o mesmo `hash_picos` do catálogo atual
- **THEN** o sistema SHALL reutilizar `estacoes` e `ufs_alvo` do cache sem consultar `311_24.json` nem regravar o cache, e SHALL invalidar imediatamente o cache baixando todas as 27 UFs caso um novo pico altere `hash_picos`

#### Scenario: Falha na renovação de 311_24.json reutiliza cache anterior com observabilidade
- **WHEN** o cache está vencido (`>= 24 h`) e o download de `311_24.json` falha por timeout ou erro HTTP
- **THEN** o sistema SHALL preservar o cache anterior sem sobrescrevê-lo, executar normalmente a coleta das leituras ao vivo das UFs usando o cadastro anterior e registrar status `parcial` na chave canônica `cemaden` informando a falha de renovação para visibilidade no Sentry

#### Scenario: Diagnóstico detalhado de falhas por UF e alerta para pico sem cobertura regional
- **WHEN** uma ou mais UFs falham em `getJson2.php` ou um pico do catálogo não possui nenhuma estação cadastrada em sua região sinótica
- **THEN** o sistema SHALL incluir a lista exata de UFs falhas e motivos no detalhe de `cemaden` e reportar alerta explícito ao Sentry caso algum pico fique descoberto sem cobertura cadastral

#### Scenario: Coleta por UF em lotes de concorrência limitada com jitter e circuit-breaker intra-tick
- **WHEN** o coletor consulta `getJson2.php` para múltiplas UFs e ocorre falha transitória isolada em uma UF ou falha total de um lote (`>= 2` UFs) por erro de transporte/timeout na 1ª tentativa ou sem nenhum sucesso após as retentativas
- **THEN** o sistema SHALL limitar as requisições simultâneas por lote (padrão `3` UFs), aplicar *jitter* no atraso de retentativa de falhas retentáveis, manter os demais lotes em caso de falha parcial e, quando um lote inteiro (`>= 2` UFs) falhar integralmente por erro de transporte/timeout na 1ª tentativa (sem nenhuma resposta HTTP) ou encerrar sem nenhum sucesso, SHALL abortar os lotes restantes preservando o orçamento de *wall-clock* e listando as UFs falhas e abortadas no detalhe de `cemaden`

#### Scenario: Alerta Sentry de queda do CEMADEN somente após três ciclos consecutivos degradados
- **WHEN** a fonte canônica `cemaden` falha em `1` ou `2` ciclos reais consecutivos (incluindo eventuais ticks intermediários pulados por backoff propagado) e se recupera ou volta a falhar no `3º` ciclo real consecutivo
- **THEN** o sistema SHALL suprimir o alerta ao Sentry nos `2` primeiros ciclos reais (mantendo o contador `[falhas_consecutivas=N]` sem inflá-lo em ticks propagados) e SHALL disparar o alerta `transicao: queda` no `3º` ciclo real consecutivo degradado (~`30 min` contínuos em falha total com backoff `9 -> 19 min`, ou ~`20 min` em falha parcial)
