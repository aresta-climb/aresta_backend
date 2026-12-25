# Spec Delta — orquestracao-fontes-climaticas

## MODIFIED Requirements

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
