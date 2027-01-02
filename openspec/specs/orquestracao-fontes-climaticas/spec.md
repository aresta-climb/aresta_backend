# orquestracao-fontes-climaticas Specification

## Purpose

Coordena declarativamente todas as fontes climáticas, observacionais e de alertas oficiais em uma única execução periódica a cada 10 minutos, respeitando janelas anti-drift, escalonamento entre slots, backoff por fonte, preservação de estado e saúde entre ciclos, limites de memória/CPU da Edge Function e monitoramento via Sentry Crons.

## Requirements

### Requirement: Registro declarativo das 4 fontes de tempo real e alertas com escalonamento anti-drift
O sistema SHALL manter o registro das `4` fontes climáticas executadas pela Edge Function de 10 minutos (`cemaden`, `rainviewer`, `nasa_firms_inpe` e `inmet_avisos`), com ciclos anti-drift (`9`, `9`, `58` e `28 min`), `slotPreferencial`, backoff exponencial individual (`9 -> 19 -> 39 -> 59 min`) e preservação de estado e saúde entre ciclos.

#### Scenario: Seleção declarativa das 4 fontes de tempo real e alertas respeitando slot e backoff
- **WHEN** o orquestrador executa em um tick de 10 minutos com fontes em frescor, no slot preferencial ou sob backoff ativo
- **THEN** o escalonador SHALL considerar exclusivamente `cemaden`, `rainviewer`, `nasa_firms_inpe` e `inmet_avisos`, executando fontes fora da janela de frescor no slot elegível (ou em atraso severo) e preservando estado e saúde de fontes puladas sem incrementar `falhasConsecutivas`

#### Scenario: Backoff exponencial por fonte após erro externo
- **WHEN** uma das 4 fontes da Edge Function falha durante a coleta
- **THEN** o sistema SHALL registrar o erro em `saude_fontes` sob a chave canônica da fonte, preservar os últimos dados válidos persistidos, agendar o próximo retry com backoff anti-drift (`9 -> 19 -> 39 -> 59 min`, limitado a `60 min`) em `backoff_por_fonte` e pular novas chamadas dessa fonte enquanto o backoff estiver vigente

#### Scenario: Limiar de 2 ciclos consecutivos para alertas genéricos de saúde em arquivamento_r2_historico
- **WHEN** `arquivamento_r2_historico` transita de `ok` para `parcial` ou `falha` em um único tick isolado
- **THEN** o reporte de transições de saúde SHALL registrar `[falhas_consecutivas=1]` sem emitir alerta genérico duplicado no 1º tick e SHALL disparar o alerta de transição ao Sentry se a degradação persistir no 2º ciclo consecutivo

### Requirement: Coleta de alertas oficiais do INMET com cruzamento geométrico por pico
O sistema SHALL consultar `apiprevmet3.inmet.gov.br/avisos/ativos` em ciclo de `28 min` (1 requisição global), descartar avisos encerrados ou expirados (`encerrado === true` ou `fim_utc <= agora`), deduplicar retificações por `id_aviso` (maior `id_sequencia`), analisar `poligono` GeoJSON (`Polygon`/`MultiPolygon` com furos internos) via *ray-casting* e mapear `descricao` como `evento`, `instrucoes` como `descricao` e `severidade` para `NivelAlertaInmet`.

#### Scenario: Cruzamento de aviso ativo com múltiplos picos e filtro de encerrados
- **WHEN** o INMET retorna avisos em `hoje`/`futuro` incluindo avisos ativos, retificações, avisos encerrados e o campo `icone` Base64
- **THEN** o sistema SHALL descartar o campo `icone` e avisos encerrados/expirados, manter apenas a última retificação por `id_aviso`, converter `data_inicio.slice(0, 10)` + `hora_inicio` (`-03:00`) para ISO-8601 UTC e associar o aviso somente aos picos contidos no polígono fora de eventuais furos internos

### Requirement: Guarda interna de orçamento e monitoramento via Sentry Crons
O sistema SHALL combinar *wall-clock* (`90 s`) e CPU ativa (`1.400 ms`), impor `AbortSignal.timeout`, registrar `beforeunload`, auditar no Sentry `net._http_response` (`status >= 400`/`timed_out`), `cron.job_run_details` (`status = 'failed'`) e tamanho do banco (`> 80%` de `500 MB`), emitir check-ins Sentry Crons com retry exponencial curto, reportar `HTTP 500` de configuração e validar no pós-deploy CI a integridade somente-leitura do Vault e de `cron.job`.

#### Scenario: Interrupção preventiva pela guarda de orçamento
- **WHEN** o tempo decorrido ou o tempo de CPU ativa na invocação atinge o limite preventivo (*soft deadline*) antes de iniciar uma coleta pendente
- **THEN** o sistema SHALL pular as coletas restantes sem abortar a publicação dos dados já obtidos, registrar aviso explícito no Sentry informando `decorrido_ms` e `cpu_ms` e concluir o check-in do Sentry Crons

#### Scenario: Auditoria de falhas de infraestrutura Supabase em net._http_response e tamanho do banco
- **WHEN** uma execução anterior do `pg_cron` recebeu `HTTP >= 400` (incluindo `401`/`403`/`546`/`5xx`) ou `timed_out` em `net._http_response`, ou o banco excede `80%` de `500 MB`
- **THEN** o sistema SHALL detectar via RPC privada `auditar_saude_infra_clima`, reportar o evento detalhado ao Sentry sem duplicar IDs já auditados e persistir o cursor de auditoria no estado do orquestrador

#### Scenario: Auditoria de falhas SQL em cron.job_run_details para todos os jobs agendados
- **WHEN** qualquer job `pg_cron` (incluindo `atualizar-dados-dinamicos-10m` e `processar-exclusoes-agendadas-diario`) registra `status = 'failed'` em `cron.job_run_details` após o cursor persistido
- **THEN** o sistema SHALL detectar a falha via `auditar_saude_infra_clima`, reportar o evento ao Sentry com `jobname`, `runid` e `return_message` (sem expor `command`), aplicar bootstrap seguro quando o cursor ainda não existe em banco já operacional e persistir `ultimo_cron_run_auditado_id`

#### Scenario: Check-in de erro ao abortar execução crítica ou falta de configuração
- **WHEN** faltam credenciais obrigatórias de R2 (após validação `401`) ou ocorre falha crítica não recuperável
- **THEN** o sistema SHALL reportar o erro ao Sentry, enviar check-in `error` ao Sentry Crons e responder `HTTP 500` (configuração) ou `HTTP 502` (falha crítica) preservando intactos os dados anteriores

#### Scenario: Smoke pós-deploy valida Vault e jobs pg_cron somente-leitura
- **WHEN** o workflow `deploy-functions.yml` conclui `migrate-database` e `deploy` na branch `main`
- **THEN** o job pós-deploy SHALL consultar via Supabase Management API (somente leitura, sem expor valores de segredos) confirmando a presença de `supabase_url` e `service_role_key` em `vault.secrets`, a ativação de `atualizar-dados-dinamicos-10m` e `processar-exclusoes-agendadas-diario` em `cron.job` e a ausência de status `failed` na execução mais recente desses jobs

### Requirement: Cache derivado de 24 h do cadastro CEMADEN cobrindo todas as 27 UFs e diagnóstico por UF
O sistema SHALL consultar sempre todas as `27` UFs (`UFS_BRASIL_27`) do CEMADEN a cada tick (`concorrenciaUfs = 3` com *jitter* e *circuit-breaker*), extrair todos os 9 acumulados (`mm_10m`, `acc_1h..acc_96h`, `null` para ausências) com `ufs_falhas` contendo apenas siglas de 2 letras, manter cache de `24 h` (`nacional-v2`) em `cache_cadastro_cemaden`, emitir cadastro completo `311_24.json` para snapshot diário `v2` e exigir `3` ciclos degradados para alertar no Sentry.

#### Scenario: Cache hit de 24 h sem download de 311_24.json e invalidação automática por novo pico
- **WHEN** o cache em `cache_cadastro_cemaden` possui marcador `nacional-v2`, idade inferior a `24 h`, mesmo `hash_picos` e o snapshot diário do cadastro `v2` já foi gravado na data UTC atual
- **THEN** o sistema SHALL reutilizar `estacoes` do cache sem consultar `311_24.json` nem regravar o cache, consultando sempre todas as `27` UFs, e SHALL baixar `311_24.json` ao mudar `hash_picos`, vencer `24 h` ou na virada do dia UTC preservando estações ativas e inativas no `SnapshotCadastroCemadenR2`

#### Scenario: Falha na renovação de 311_24.json reutiliza cache anterior com observabilidade
- **WHEN** o cache está vencido (`>= 24 h`) e o download de `311_24.json` falha por timeout ou erro HTTP
- **THEN** o sistema SHALL preservar o cache anterior sem sobrescrevê-lo, executar normalmente a coleta das 27 UFs fixas (`UFS_BRASIL_27`) usando o cadastro anterior e registrar status `parcial` na chave canônica `cemaden` informando a falha de renovação para visibilidade no Sentry

#### Scenario: Diagnóstico detalhado de falhas por UF e alerta para pico sem cobertura regional
- **WHEN** uma ou mais das 27 UFs falham em `getJson2.php` ou um pico do catálogo não possui nenhuma estação ativa em sua região sinótica
- **THEN** o sistema SHALL preservar as leituras válidas (`<= 75 min`) das UFs saudáveis com acumulados completos (`mm_10m`, `acc_1h..acc_96h`, `null` para `"-"`), registrar apenas siglas de 2 letras em `ufs_falhas` e o detalhe completo em `saude_fontes["cemaden"]`, e reportar alerta explícito ao Sentry caso algum pico fique sem cobertura cadastral

#### Scenario: Coleta por UF em lotes de concorrência limitada com jitter e circuit-breaker intra-tick
- **WHEN** o coletor consulta `getJson2.php` nas 27 UFs e ocorre falha transitória isolada em uma UF ou falha total de um lote (`>= 2` UFs) por erro de transporte/timeout na 1ª tentativa ou sem nenhum sucesso após as retentativas
- **THEN** o sistema SHALL limitar as requisições simultâneas por lote (padrão `3` UFs), aplicar *jitter* nas retentativas, manter os demais lotes em falha parcial e, quando um lote inteiro falhar integralmente por erro de transporte/timeout ou sem sucessos, SHALL abortar os lotes restantes incluindo siglas de UFs falhas e abortadas em `ufs_falhas` e no detalhe de `cemaden`

#### Scenario: Alerta Sentry de queda do CEMADEN somente após três ciclos consecutivos degradados
- **WHEN** a fonte canônica `cemaden` falha em `1` ou `2` ciclos reais consecutivos (incluindo ticks intermediários pulados por backoff propagado) e se recupera ou volta a falhar no `3º` ciclo real consecutivo
- **THEN** o sistema SHALL suprimir o alerta ao Sentry nos `2` primeiros ciclos reais (sem inflar o contador em ticks propagados) e SHALL disparar o alerta `transicao: queda` no `3º` ciclo real consecutivo degradado

### Requirement: Amostragem pontual de radar RainViewer para calibração, pré-filtragem CEMADEN e resumo compacto de incêndios
O sistema SHALL pré-filtrar estações CEMADEN pelo bounding-box de cada região (`± 0,20°`) antes do loop de grade, amostrar pontualmente os tiles RainViewer faltantes para pontos privados de calibração sem alterar bolhas públicas nem `radar_por_pico`, e expor o resumo compacto de focos orbitais (`confianca`, `fonte_satelite`, `coletado_em`) somente em ticks medidos.

#### Scenario: Radar em pontos privados fora das regiões públicas sem criar bolhas públicas
- **WHEN** o RainViewer executa em um tick com picos públicos no Sudeste e pontos privados de calibração no Norte/Nordeste/Centro-Oeste
- **THEN** o sistema SHALL buscar pontualmente apenas os tiles `(z=7, tx, ty)` e `(z=5, cx, cy)` ausentes do cache para amostrar `observacoesRadarPorPontoCalibracao`, sem inserir pontos privados em `radar_por_pico` nem gerar bolhas públicas em regiões sem picos públicos

#### Scenario: Pré-filtragem espacial de estações CEMADEN mantém baixo custo de CPU em escala nacional
- **WHEN** `coletarContornosChuvaAoVivo` recebe milhares de estações nacionais do CEMADEN e múltiplas regiões sinóticas de 500 picos
- **THEN** o interpolador SHALL filtrar previamente as estações pelo bounding-box (`± 0,20°`) de cada região antes do loop `rowsInt × colsInt`, produzindo o mesmo resultado numérico exato com fração mínima de iterações

#### Scenario: Resumo de incêndios com confiança preservada e estritamente nulo fora do slot ou em falha
- **WHEN** `nasa_firms_inpe` mede com sucesso (usando relógio injetável `agora` no INPE) ou é pulada/falha totalmente
- **THEN** em coleta bem-sucedida SHALL preencher `bolhas_incendio_resumo` preservando `confianca` (`string | null`), `fonte_satelite` e `coletado_em`, e fora do slot ou em falha total SHALL gravar `bolhas_incendio_resumo: null` (jamais `{ total_focos: 0, focos: [] }`)

### Requirement: Orquestrador Dinâmico Unificado `atualizar-dados-dinamicos` e Fila de Picos Comunitários
O sistema SHALL renomear em corte limpo a Edge Function, `supabase/config.toml` e o `pg_cron` (`3-59/10 * * * *`) de `sincronizar-clima-picos` para `atualizar-dados-dinamicos` (removendo a função antiga de forma idempotente no deploy), processando até `50` picos de `public.picos_comunidade_pendentes` antes das coletas climáticas pesadas sob `GuardaOrcamentoExecucao` e limpando a fila apenas pós-commit (`marcado_em <= marcado_em_lido`).

#### Scenario: Processamento de picos comunitários pendentes e limpeza condicional anti-corrida pós-commit
- **WHEN** existem picos em `public.picos_comunidade_pendentes` no início do tick e o índice R2 + estado do orquestrador são persistidos com sucesso
- **THEN** o orquestrador SHALL processar o lote comunitário antes das fontes pesadas, reportar as métricas `comunidade_*` e `licenca_dinamico_publicada` na resposta JSON e remover da fila apenas linhas processadas sem erro com `marcado_em <= marcado_em_lido`

#### Scenario: Falha ao publicar índice ou salvar estado preserva pendências na fila comunitária
- **WHEN** a publicação de `v1/indice.binarypb` ou `salvarEstadoOrquestradorSupabase` falha após processar um pico comunitário
- **THEN** o orquestrador SHALL NOT remover nenhum registro de `public.picos_comunidade_pendentes`, garantindo reprocessamento seguro no próximo ciclo
