## MODIFIED Requirements

### Requirement: Registro declarativo de fontes por categoria, cache entre ciclos e escalonamento anti-drift
O sistema SHALL manter o registro das 13 fontes climáticas com `exposicao`, `gradeDeduplicacaoGraus` nos 8 modelos de previsão (`0.09°` IFS/UKMO/MET Norway, `0.10°` WeatherNext 3, `0.125°` ICON/GFS, `0.15°` GEM, `0.25°` AIFS), upgrade do ECMWF IFS para `ecmwf_ifs` (`"ECMWF IFS 9 km"`), ciclos anti-drift, `horizonteHoras`, teto de `1` Open-Meteo por tick, backoff (`9 -> 19 -> 39 -> 59 min`) e limiar de ciclos consecutivos em `saude_fontes`.

#### Scenario: Escalonamento de modelos de previsão entre slots sem colisão simultânea
- **WHEN** o orquestrador executa em um tick de 10 minutos (inclusive em cold-start ou atraso severo)
- **THEN** cada um dos 8 modelos de previsão SHALL expor sua `gradeDeduplicacaoGraus` canônica com `open_meteo_ecmwf_ifs` usando `modeloOpenMeteo = "ecmwf_ifs"` e `nomeFonte = "ECMWF IFS 9 km"` (`0.09°`), `weathernext_3` SHALL entrar quando fora de backoff sem reduzir o teto de até `2` previsões públicas (`1` `open_meteo_*` + `met_norway`), `open_meteo_gem` SHALL permanecer no slot `5` e fontes puladas SHALL preservar estado e saúde sem incrementar `falhasConsecutivas`

#### Scenario: Backoff exponencial por fonte após erro externo
- **WHEN** uma fonte falha durante a coleta (incluindo `HTTP 429`/`403` com aborto imediato e eventual cabeçalho `Retry-After`, ou falha isolada de credencial/BigQuery em `weathernext_3`)
- **THEN** o sistema SHALL registrar o erro em `saude_fontes` sob a chave canônica da fonte (sem interpolar `celula_id` em detalhes públicos), preservar os últimos dados válidos persistidos, agendar o próximo retry com backoff anti-drift (`9 -> 19 -> 39 -> 59 min`, respeitando `Retry-After` quando maior, limitado a `60 min`) em `backoff_por_fonte` e pular novas chamadas dessa fonte enquanto o backoff estiver vigente

#### Scenario: Limiar de 2 ciclos consecutivos para alertas genéricos de saúde em weathernext_3 e arquivamento_r2_historico
- **WHEN** `weathernext_3` ou `arquivamento_r2_historico` transita de `ok` para `parcial` ou `falha` em um único tick isolado
- **THEN** o reporte de transições de saúde SHALL registrar `[falhas_consecutivas=1]` sem emitir alerta genérico duplicado no 1º tick e SHALL disparar o alerta de transição ao Sentry se a degradação persistir no 2º ciclo consecutivo

### Requirement: Coleta individual por pico das fontes de previsão multimodelo
O sistema SHALL deduplicar picos públicos e pontos privados pela `gradeDeduplicacaoGraus` nativa de cada modelo (`g{passo}:{lat},{lon}`), coletando séries horárias brutas por célula única no Open-Meteo (lotes de até `50` células, `elevation` → `altitude_modelo_m`) e no MET Norway (`geometry.coordinates[2]` → `altitude_modelo_m`, cache `Expires`/`304`/`mesmaRodada` por `celula_id` cobrindo inclusive células exclusivas de calibração).

#### Scenario: Coleta Open-Meteo com falhas parciais e sem zeros ou timestamps inventados
- **WHEN** um modelo Open-Meteo consulta células deduplicadas (lotes de até `50` células em `forecast_hours = horizonteHoras`, sem `elevation` individual de pico, capturando `elevation` da API em `altitude_modelo_m`) e ocorrem lacunas (`null`), variáveis ausentes, falha parcial entre lotes ou `HTTP 429`/`403`
- **THEN** o sistema SHALL gerar uma única consulta para picos vizinhos na mesma célula, preencher `altitude_modelo_m` e as variáveis disponíveis preservando `null`, omitir vetores 100% ausentes, gravar `rodada_modelo_utc: ""`, preservar células válidas em falha parcial sem interpolar `celula_id` em `saude_fontes` e abortar imediatamente em `HTTP 429`/`403` propagando `reason` e `retryAfterSegundos` ao backoff e ao Sentry

#### Scenario: Proxy dedicado Open-Meteo com fallback direto e alerta ao Sentry
- **WHEN** `OPEN_METEO_PROXY_URL` está configurada e a chamada ao proxy falha por erro de rede, timeout ou resposta HTTP do proxy (`5xx`, `401`, `403`, excluindo `429` repassado do Open-Meteo)
- **THEN** o sistema SHALL reportar imediatamente a falha do proxy ao Sentry (`origem_falha: "proxy_vm"`) e executar fallback explícito enviando o mesmo lote de células diretamente para `api.open-meteo.com`

#### Scenario: Reutilização de cache do Met Norway via Expires e HTTP 304
- **WHEN** uma célula `0.09°` (pública ou exclusiva de calibração) possui `Expires` vigente, ou o Met Norway responde `HTTP 304 Not Modified` para `If-Modified-Since`, ou `HTTP 200` com mesma rodada ou nova rodada completa além de `120 h`
- **THEN** o sistema SHALL gerir o cache por `celula_id` (`expires_em`, `last_modified`, `ultimo_horizonte_horas`, `ultima_rodada_modelo_utc`, `ultimo_inicio_utc`), respeitar `Expires`/`304`/`mesmaRodada` mesmo em células exclusivas de calibração sem `serieAnterior` em `estado_celulas_clima`, gravar em `v2/` apenas `seriesAtualizadasPorCelula` (horizonte bruto completo), e em nova rodada `HTTP 200` SHALL capturar `altitude_modelo_m` de `geometry.coordinates[2]`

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

### Requirement: Leitura sequencial de quadros Zarr v3 do PARDIG-NRT sem deadlock
O sistema SHALL ler quadros de 15 minutos do PARDIG-NRT (`storage.googleapis.com/pardig_1/NRT/zarr/2026_to_present/`) em Zarr v3 + `zstd` (no máximo `2` quadros sequenciais por tick), extraindo na mesma descompressão a precipitação em `mm` separadamente para picos públicos e pontos privados de calibração ativos, pulando lacunas permanentes (`> 12 h`) com alerta ao Sentry.

#### Scenario: Avanço incremental limitado a dois quadros e proteção contra lacuna permanente
- **WHEN** há mais de dois quadros pendentes ou um único quadro antigo (`> 12 h`) permanece ausente (`HTTP 404`) enquanto quadros posteriores existem
- **THEN** o sistema SHALL processar no máximo `2` quadros sequenciais por tick, extrair na mesma descompressão Zstd mapas independentes para picos públicos e pontos privados de calibração, interromper em `HTTP 404` dentro de `12 h` e, acima de `12 h`, avançar sobre a lacuna permanente registrando `parcial` em `pardig` e alerta ao Sentry

### Requirement: Coleta privada em 2 passos do WeatherNext 3 via BigQuery REST API
O sistema SHALL coletar as 24 rodadas diárias (`00Z..23Z`) do WeatherNext 3 (`0.10°`) via BigQuery REST v2, OAuth2 JWT `RS256`, filtro de *Restricted Countries* sobre picos públicos e pontos privados de calibração, ping Passo 1 → consulta Passo 2 (`MULTIPOINT` deduplicado, `360 h`/`48 h`), retornando séries por célula (`SerieCelulaPrevisaoR2`, `altitude_modelo_m: null`) segregadas por escopo, com alerta de cota (`>= 80%` de `1 TiB`).

#### Scenario: Janela mínima ainda não atingida, rodada parcialmente ingerida ou Passo 1 vazio não dispara Passo 2 nem backoff
- **WHEN** o instante atual é anterior a `proximoInit + janelaMinima` (`7h55` principais, `7h10` intermediárias), ou o Passo 1 (`useQueryCache: false`) retorna vazio ou com `horizonte_h` inferior ao esperado dentro da janela de `12 h`
- **THEN** o sistema SHALL executar `0` consultas completas de 21 métricas, contabilizar os bytes do ping quando executado, manter `ultimo_init_weathernext_utc` inalterado sem acionar backoff, e emitir alerta `warning` ao Sentry se `horizonte_h` permanecer curto mais de `1 h` após a janela oficial

#### Scenario: Recuperação de saúde de weathernext_3 após falha em tick anterior
- **WHEN** `weathernext_3` registrou `falha` no tick `N` e executa com sucesso no tick `N+1` após a publicação pública
- **THEN** o sistema SHALL persistir `saude_fontes["weathernext_3"].status = "ok"` e `verificado_em` atualizado no estado do orquestrador e propagar o status anterior apenas quando `weathernext_3` for pulada por backoff ou guarda de orçamento

#### Scenario: Coleta completa de 21 métricas com paginação, verificação célula × rodada, arredondamento e filtro de países restritos
- **WHEN** o Passo 1 confirma rodadas completas elegíveis e há picos públicos e pontos privados de calibração fora dos *Restricted Countries*
- **THEN** o sistema SHALL excluir pontos em países restritos, agrupar até `2` rodadas do mesmo dia UTC em um único `MULTIPOINT` `0.10°` sem `JOIN`, posicionar cada passo em `f.hours - 1` com `inicio_utc = rodada + 1h`, converter e arredondar as 21 métricas tratando `"NaN"`/`"Infinity"` sem fabricar `0`, devolver séries indexadas por `celula_id` (com `altitude_modelo_m: null`) segregáveis entre `v2/previsoes/` e `v2/calibracao/previsoes/`, e alertar o Sentry (sem vazar `celula_id` em `saude_fontes`) se faltar algum par célula × rodada

#### Scenario: Proteção contra lacuna permanente, datas já arquivadas e atraso superior a 24 h
- **WHEN** `proximoInit` permanece ausente `> 12 h` após sua janela oficial (ou `> 24 h` atrasado), ou o Passo 1 retorna rodada posterior completa publicada há `> 2 h` sem `proximoInit` (exigindo `> 4 h` após a janela oficial para rodadas principais `00/06/12/18Z`)
- **THEN** o sistema SHALL aguardar rodadas principais até completar `4 h` após sua janela oficial, saltar atrasos `> 24 h` em um único tick e avançar sobre lacunas permanentes registrando `weathernext_3` como `parcial` em `saude_fontes` e emitindo aviso deduplicado ao Sentry

#### Scenario: Falha isolada de credencial, OAuth2 ou BigQuery e contabilização estrita de cota mensal em 80%
- **WHEN** `GCP_WEATHERNEXT_SA_JSON` está ausente/malformado ou OAuth2/BigQuery falha, ou quando a soma mensal de `totalBytesBilled` atinge `>= 80%` de `1 TiB`
- **THEN** em erro o sistema SHALL registrar `weathernext_3` como falha isolada com detalhe genérico e backoff exponencial sem abortar o tick; e ao atingir `80%` de `1 TiB` SHALL emitir alerta `warning` deduplicado ao Sentry (zerando na virada do mês UTC) sem pausar a coleta

## ADDED Requirements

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
