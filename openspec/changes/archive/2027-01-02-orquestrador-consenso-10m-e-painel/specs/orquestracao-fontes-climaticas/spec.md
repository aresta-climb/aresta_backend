## ADDED Requirements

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

## REMOVED Requirements

### Requirement: Registro declarativo de fontes por categoria, cache entre ciclos e escalonamento anti-drift
**Reason**: Substituído pela versão enxuta restrita às `4` fontes de tempo real/alerta da Edge Function após migração dos modelos de previsão, `PARDIG-NRT` e `WeatherNext 3` para `aresta_pipelines` pela PMA-0068.
**Migration**: Usar o requisito `Registro declarativo das 4 fontes de tempo real e alertas com escalonamento anti-drift`.

### Requirement: Coleta individual por pico das fontes de previsão multimodelo
**Reason**: A PMA-0068 migrou integralmente os coletores de previsão numérica e de IA (`Open-Meteo` e `MET Norway`) para `aresta_pipelines` (`s3://openmeteo/data/` e `locationforecast/2.0/complete`), operando sob consenso ONNX em shards na borda sem consumir cota ou CPU da Edge Function.
**Migration**: Remover `coletor_previsao_open_meteo.ts`, `coletor_previsao_met_norway.ts` e as entradas `PREVISAO` de `registro_fontes_clima.ts` (enxugando `grade_celulas_clima.ts` removendo apenas `aplicarAjusteAltitudeSrtmNaSerie`), consumindo o manifesto `v2/meta/estado_consenso*.binarypb` produzido por `aresta_pipelines`.

### Requirement: Leitura sequencial de quadros Zarr v3 do PARDIG-NRT sem deadlock
**Reason**: A PMA-0068 migrou a coleta contínua do `PARDIG-NRT` (Zarr v3 + zstd) para `aresta_pipelines`, unificando a ingestão de observações com atraso junto ao motor de consenso climático.
**Migration**: Remover `coletor_pardig_zarr.ts` e a entrada `pardig` de `registro_fontes_clima.ts` na Edge Function `atualizar-dados-dinamicos`.

### Requirement: Coleta privada em 2 passos do WeatherNext 3 via BigQuery REST API
**Reason**: A PMA-0068 consolidou o consumo do Google DeepMind `WeatherNext 3` exclusivamente via GCS Zarr v3 (`$0,00` sem BigQuery) no repositório `aresta_pipelines`.
**Migration**: Manter `atualizar-dados-dinamicos` totalmente livre de chamadas BigQuery ou coleta direta de `WeatherNext 3`, consumindo apenas os manifestos de consenso pré-calculados no R2.
