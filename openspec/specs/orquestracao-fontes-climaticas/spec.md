# orquestracao-fontes-climaticas Specification

## Purpose

Coordena declarativamente todas as fontes climáticas, observacionais e de alertas oficiais em uma única execução periódica a cada 10 minutos, respeitando janelas anti-drift, escalonamento entre slots, backoff por fonte, preservação de estado e saúde entre ciclos, limites de memória/CPU da Edge Function e monitoramento via Sentry Crons.

## Requirements

### Requirement: Registro declarativo de fontes por categoria, cache entre ciclos e escalonamento anti-drift
O sistema SHALL manter o registro declarativo das 13 fontes climáticas com `exposicao` (`PUBLICO_DINAMICO` ou `PRIVADO_DATALAKE`), ciclos anti-drift, `horizonteHoras` no Open-Meteo, `open_meteo_gem` no slot `5`, teto de `1` Open-Meteo por tick, backoff anti-drift (`9 -> 19 -> 39 -> 59 min`) e limiar de ciclos consecutivos em `saude_fontes` (`3` para `cemaden`; `2` para `pardig`, `weathernext_3`, `arquivamento_r2_historico` e leituras estáticas Supabase).

#### Scenario: Escalonamento de modelos de previsão entre slots sem colisão simultânea
- **WHEN** o orquestrador executa em um tick de 10 minutos (inclusive em cold-start ou atraso severo)
- **THEN** o sistema SHALL incluir `weathernext_3` quando fora de backoff sem reduzir o teto de até `2` previsões públicas (`1` `open_meteo_*` + `met_norway`), manter `open_meteo_gem` no slot `5` e preservar estado e saúde das fontes puladas sem incrementar `falhasConsecutivas` em pulos por backoff ou frescor

#### Scenario: Backoff exponencial por fonte após erro externo
- **WHEN** uma fonte falha durante a coleta (incluindo `HTTP 429`/`403` com aborto imediato e eventual cabeçalho `Retry-After`, ou falha isolada de credencial/BigQuery em `weathernext_3`)
- **THEN** o sistema SHALL registrar o erro em `saude_fontes` sob a chave canônica da fonte, preservar os últimos dados válidos persistidos, agendar o próximo retry com backoff anti-drift (`9 -> 19 -> 39 -> 59 min`, respeitando `Retry-After` quando maior, limitado a `60 min`) em `backoff_por_fonte` e pular novas chamadas dessa fonte enquanto o backoff estiver vigente

#### Scenario: Limiar de 2 ciclos consecutivos para alertas genéricos de saúde em weathernext_3 e arquivamento_r2_historico
- **WHEN** `weathernext_3` ou `arquivamento_r2_historico` transita de `ok` para `parcial` ou `falha` em um único tick isolado (como fechamento incompleto já reportado diretamente pelo arquivador ou oscilação transitória de 1 tick)
- **THEN** o reporte de transições de saúde SHALL registrar `[falhas_consecutivas=1]` sem emitir alerta genérico duplicado no 1º tick e SHALL disparar o alerta de transição ao Sentry se a degradação persistir no 2º ciclo consecutivo

### Requirement: Coleta individual por pico das fontes de previsão multimodelo
O sistema SHALL coletar previsões individuais no horizonte máximo nativo de cada fonte aberta — 6 modelos Open-Meteo em lotes de até `50` picos (`360/360/384/180/168/240 h`, com proxy opcional e fallback direto ao Sentry) e MET Norway completo sem corte fixo em `120 h` — incluindo nuvens totais/baixas, radiação solar direta e pressão ao nível do mar, preservando `null` estrutural sem interpolação pelo pipeline.

#### Scenario: Coleta Open-Meteo com falhas parciais e sem zeros ou timestamps inventados
- **WHEN** um modelo Open-Meteo retorna lotes de até `50` picos consultados em `forecast_hours = horizonteHoras` (com `cloud_cover`, `cloud_cover_low`, `direct_radiation` e `pressure_msl`), com lacunas (`null`), variáveis ausentes, falha parcial entre lotes ou `HTTP 429`/`403`
- **THEN** o sistema SHALL preencher as 4 variáveis extras quando presentes, preservar `null` nas posições ausentes, omitir vetores 100% ausentes, gravar `rodada_modelo_utc: ""`, preservar o cache individual de picos falhos marcando `parcial` e abortar imediatamente em `HTTP 429`/`403` propagando `reason` e `retryAfterSegundos` ao backoff e ao Sentry

#### Scenario: Proxy dedicado Open-Meteo com fallback direto e alerta ao Sentry
- **WHEN** `OPEN_METEO_PROXY_URL` está configurada e a chamada ao proxy falha por erro de rede, timeout ou resposta HTTP do proxy (`5xx`, `401`, `403`, excluindo `429` repassado do Open-Meteo)
- **THEN** o sistema SHALL reportar imediatamente a falha do proxy ao Sentry (`origem_falha: "proxy_vm"`) e executar fallback explícito enviando o mesmo lote multi-coordenadas diretamente para `api.open-meteo.com`

#### Scenario: Reutilização de cache do Met Norway via Expires e HTTP 304
- **WHEN** o pico possui cabeçalho `Expires` vigente ou o Met Norway responde `HTTP 304 Not Modified` para `If-Modified-Since` (seguido ou não de `HTTP 200` com a mesma rodada) ou `HTTP 200` com `timeseries` completa além de `120 h`
- **THEN** o sistema SHALL preservar `ultimo_horizonte_horas` no cache através de `HTTP 304` e `HTTP 200`, manter a série vigente em `Expires`/`HTTP 304` sem rebaixar saúde, e em `HTTP 200` SHALL coletar toda a `timeseries` sem corte em `120 h` (preservando `null` nos passos de 6 h), extrair `cobertura_nuvens_pct`, `nuvens_baixas_pct` e `pressao_nivel_mar_hpa`, converter vento `m/s -> km/h` e detectar `mesmaRodada` comparando o horizonte completo salvo no cache

### Requirement: Coleta de alertas oficiais do INMET com cruzamento geométrico por pico
O sistema SHALL consultar `apiprevmet3.inmet.gov.br/avisos/ativos` em ciclo de `28 min` (1 requisição global), descartar avisos encerrados ou expirados (`encerrado === true` ou `fim_utc <= agora`), deduplicar retificações por `id_aviso` (maior `id_sequencia`), analisar `poligono` GeoJSON (`Polygon`/`MultiPolygon` com furos internos) via *ray-casting* e mapear `descricao` como `evento`, `instrucoes` como `descricao` e `severidade` para `NivelAlertaInmet`.

#### Scenario: Cruzamento de aviso ativo com múltiplos picos e filtro de encerrados
- **WHEN** o INMET retorna avisos em `hoje`/`futuro` incluindo avisos ativos, retificações, avisos encerrados e o campo `icone` Base64
- **THEN** o sistema SHALL descartar o campo `icone` e avisos encerrados/expirados, manter apenas a última retificação por `id_aviso`, converter `data_inicio.slice(0, 10)` + `hora_inicio` (`-03:00`) para ISO-8601 UTC e associar o aviso somente aos picos contidos no polígono fora de eventuais furos internos

### Requirement: Leitura sequencial de quadros Zarr v3 do PARDIG-NRT sem deadlock
O sistema SHALL ler quadros de 15 minutos do PARDIG-NRT (`storage.googleapis.com/pardig_1/NRT/zarr/2026_to_present/`) em Zarr v3 + `zstd` (usando `DataView` com `byteOffset`/`byteLength` explícitos), verificando o marcador `success`, processando sequencialmente no máximo `2` quadros por tick, convertendo `m h**-1 × 250` para `mm` e pulando com alerta ao Sentry lacunas permanentes em `HTTP 404` acima de `12 horas`.

#### Scenario: Avanço incremental limitado a dois quadros e proteção contra lacuna permanente
- **WHEN** há mais de dois quadros pendentes ou um único quadro antigo (`> 12 h`) permanece ausente (`HTTP 404`) enquanto quadros posteriores existem
- **THEN** o sistema SHALL processar no máximo `2` quadros sequenciais por tick, interromper normalmente em `HTTP 404` dentro da janela de `12 h` e, acima de `12 h`, avançar sobre a lacuna permanente registrando status `parcial` em `pardig` e alerta ao Sentry sem travar o ponteiro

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

### Requirement: Coleta privada em 2 passos do WeatherNext 3 via BigQuery REST API
O sistema SHALL coletar as 24 rodadas diárias (`00Z..23Z`) do WeatherNext 3 (`0.1°`) via BigQuery REST v2 (`location: "US"`), OAuth2 JWT `RS256` nativo, filtro local de *Restricted Countries*, ping Passo 1 (`useQueryCache: false`) → consulta Passo 2 (`MULTIPOINT`, `360 h`/`48 h`), proteção reforçada de `4 h` para lacunas de rodadas principais (`00/06/12/18Z`), falha isolada e alerta de cota (`>= 80%` de `1 TiB`).

#### Scenario: Janela mínima ainda não atingida, rodada parcialmente ingerida ou Passo 1 vazio não dispara Passo 2 nem backoff
- **WHEN** o instante atual é anterior a `proximoInit + janelaMinima` (`7h55` para `00/06/12/18Z`, `7h10` para demais horas), ou o Passo 1 (`useQueryCache: false`) retorna vazio ou com `horizonte_h` inferior ao esperado (`< 360` em principais ou `< 48` em intermediárias) dentro da janela de `12 h`
- **THEN** o sistema SHALL executar `0` consultas completas de 21 métricas, contabilizar os bytes cobrados do ping quando executado, manter `ultimo_init_weathernext_utc` inalterado sem acionar backoff de erro, e SHALL emitir alerta `warning` deduplicado ao Sentry se `horizonte_h` permanecer menor que o esperado mais de `1 h` após a janela oficial

#### Scenario: Recuperação de saúde de weathernext_3 após falha em tick anterior
- **WHEN** `weathernext_3` registrou `falha` no tick `N` (ex.: credencial ausente ou erro transitório do BigQuery) e executa com sucesso no tick `N+1` após a publicação pública
- **THEN** o sistema SHALL persistir `saude_fontes["weathernext_3"].status = "ok"` e `verificado_em` atualizado no estado do orquestrador (sem travamento por propagação prematura antes da coleta) e propagar o status anterior apenas quando `weathernext_3` for pulada por backoff ou guarda de orçamento

#### Scenario: Coleta completa de 21 métricas com paginação, verificação célula × rodada, arredondamento e filtro de países restritos
- **WHEN** o Passo 1 confirma rodadas completas elegíveis e há picos fora dos *Restricted Countries* (`jp_`, `kr_`, `id_`, `cu_`, `ir_`, `kp_` e caixas geográficas conservadoras)
- **THEN** o sistema SHALL excluir picos em países restritos, agrupar até `2` rodadas do mesmo dia UTC em consulta `MULTIPOINT` sem `JOIN` (com `FORMAT_TIMESTAMP` canônico `YYYY-MM-DDTHH:00:00Z`, polling `jobComplete: false` e paginação completa via `pageToken`), posicionar cada passo em `f.hours - 1` com `inicio_utc = rodada + 1h`, converter e arredondar as 21 métricas tratando strings científicas/`"NaN"`/`"Infinity"` sem fabricar `0`, replicar por célula `0.1°`, e se faltar algum par célula × rodada registrar `parcial` e alertar o Sentry

#### Scenario: Proteção contra lacuna permanente, datas já arquivadas e atraso superior a 24 h
- **WHEN** `proximoInit` cairia em data `<= ultima_data_arquivada_utc`, permanece ausente `> 12 h` após sua janela oficial (ou `> 24 h` atrasado), ou o Passo 1 retorna rodada posterior completa publicada há `> 2 h` sem `proximoInit` — exigindo adicionalmente que rodadas principais (`00/06/12/18Z`) tenham ultrapassado `> 4 h` após sua janela oficial (`7h55`) antes de serem puladas
- **THEN** o sistema SHALL nunca consultar datas `<= ultima_data_arquivada_utc`, aguardar rodadas principais até completar `4 h` após sua janela oficial mesmo quando a rodada intermediária posterior já superou `2 h`, saltar atrasos `> 24 h` em um único tick e avançar sobre lacunas permanentes registrando `weathernext_3` como `parcial` em `saude_fontes` e emitindo aviso deduplicado ao Sentry

#### Scenario: Falha isolada de credencial, OAuth2 ou BigQuery e contabilização estrita de cota mensal em 80%
- **WHEN** `GCP_WEATHERNEXT_SA_JSON` está ausente/malformado ou OAuth2/BigQuery falha (inclusive ausência simultânea de `totalBytesBilled` e `jobId` em resposta sem cache), ou quando a soma mensal de `totalBytesBilled` (incluindo fallback `GET /jobs/{jobId}`) atinge `>= 80%` de `1 TiB`
- **THEN** em erro o sistema SHALL registrar `weathernext_3` como falha isolada com detalhe genérico (sem corpo bruto do BigQuery) e backoff exponencial sem abortar o tick nem afetar as outras 12 fontes; e ao atingir `80%` de `1 TiB` SHALL emitir alerta `warning` deduplicado ao Sentry (zerando na virada do mês UTC) sem pausar a coleta

### Requirement: Orquestrador Dinâmico Unificado `atualizar-dados-dinamicos` e Fila de Picos Comunitários
O sistema SHALL renomear em corte limpo a Edge Function, `supabase/config.toml` e o `pg_cron` (`3-59/10 * * * *`) de `sincronizar-clima-picos` para `atualizar-dados-dinamicos` (removendo a função antiga de forma idempotente no deploy), processando até `50` picos de `public.picos_comunidade_pendentes` antes das coletas climáticas pesadas sob `GuardaOrcamentoExecucao` e limpando a fila apenas pós-commit (`marcado_em <= marcado_em_lido`).

#### Scenario: Processamento de picos comunitários pendentes e limpeza condicional anti-corrida pós-commit
- **WHEN** existem picos em `public.picos_comunidade_pendentes` no início do tick e o índice R2 + estado do orquestrador são persistidos com sucesso
- **THEN** o orquestrador SHALL processar o lote comunitário antes das fontes pesadas, reportar as métricas `comunidade_*` e `licenca_dinamico_publicada` na resposta JSON e remover da fila apenas linhas processadas sem erro com `marcado_em <= marcado_em_lido`

#### Scenario: Falha ao publicar índice ou salvar estado preserva pendências na fila comunitária
- **WHEN** a publicação de `v1/indice.binarypb` ou `salvarEstadoOrquestradorSupabase` falha após processar um pico comunitário
- **THEN** o orquestrador SHALL NOT remover nenhum registro de `public.picos_comunidade_pendentes`, garantindo reprocessamento seguro no próximo ciclo
