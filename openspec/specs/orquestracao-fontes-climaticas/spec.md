# orquestracao-fontes-climaticas Specification

## Purpose

Coordena declarativamente todas as fontes climáticas, observacionais e de alertas oficiais em uma única execução periódica a cada 10 minutos, respeitando janelas anti-drift, escalonamento entre slots, backoff por fonte, preservação de estado e saúde entre ciclos, limites de memória/CPU da Edge Function e monitoramento via Sentry Crons.

## Requirements

### Requirement: Registro declarativo de fontes por categoria, cache entre ciclos e escalonamento anti-drift
O sistema SHALL manter um registro declarativo das 12 fontes climáticas em 4 categorias (`MEDICAO_TEMPO_REAL`, `MEDICAO_COM_ATRASO`, `PREVISAO`, `ALERTA_OFICIAL`), aplicando ciclos anti-drift (`9`, `28`, `58`, `358`, `718` min), escalonamento em 6 slots (`:03` a `:53`), backoff exponencial por fonte e preservação do cache e da saúde das fontes não executadas no tick.

#### Scenario: Escalonamento de modelos de previsão entre slots sem colisão simultânea
- **WHEN** o orquestrador executa em um tick de 10 minutos com fontes de previsão já inicializadas
- **THEN** o sistema SHALL disparar apenas as fontes vencidas compatíveis com o slot atual (ou em atraso severo até o limite por tick), preservando em `estado_orquestrador_clima` o último cache válido (incluindo `bolhas_incendio` nos 50 minutos entre ciclos de `58 min` de `nasa_firms_inpe`) e a saúde/carimbo Sentry das fontes puladas

#### Scenario: Backoff exponencial por fonte após erro externo
- **WHEN** uma fonte falha durante a coleta (incluindo `HTTP 429`/`403` com aborto imediato do restante da fonte)
- **THEN** o sistema SHALL registrar o erro em `saude_fontes`, preservar os últimos dados válidos persistidos da fonte (quando existirem), agendar o próximo retry com backoff exponencial limitado a 60 minutos em `backoff_por_fonte` e pular novas chamadas dessa fonte enquanto o backoff estiver vigente

### Requirement: Coleta individual por pico das fontes de previsão multimodelo
O sistema SHALL consultar individualmente cada pico do catálogo nos 6 modelos do Open-Meteo (`ecmwf_ifs025`, `ecmwf_aifs025_single`, `gfs_seamless` com `uv_index`, `icon_global`, `ukmo_global_deterministic_10km`, `gem_global`) e no Met Norway (`locationforecast/2.0/complete`), gerando séries horárias de 120 h em UTC sem preencher ausências ou timestamps de rodada sintéticos e sem misturar previsões em `historico_chuva_picos` ou `bolhas_chuva`.

#### Scenario: Coleta Open-Meteo com falhas parciais e sem zeros ou timestamps inventados
- **WHEN** um modelo do Open-Meteo retorna lacunas (`null`), não fornece determinada variável ou falha apenas em subconjunto dos picos
- **THEN** o sistema SHALL preservar `null` nas posições ausentes, omitir vetores de variáveis 100% ausentes, preencher `rodada_modelo_utc` como `""` (nunca sintetizar timestamp inexistente na API), registrar `resolucao_nativa_horas` e `nome_fonte` canônicos, preservar o cache individual de picos falhos marcando `parcial` e abortar imediatamente com backoff em `HTTP 429`/`403`

#### Scenario: Reutilização de cache do Met Norway via Expires e HTTP 304
- **WHEN** o pico possui cabeçalho `Expires` vigente ou o Met Norway responde `HTTP 304 Not Modified` para `If-Modified-Since` (consultado com coordenadas a 4 casas decimais e `altitude` quando disponível)
- **THEN** o sistema SHALL preservar a série vigente do pico sem rebaixar sua saúde, e em `HTTP 200` SHALL usar `meta.updated_at` como `rodada_modelo_utc`, converter vento de `m/s` para `km/h` e omitir variáveis 100% ausentes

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
O sistema SHALL aplicar uma guarda interna de orçamento (*soft deadline*) para interromper novas coletas antes do *hard-kill* da Edge Function reportando ao Sentry, emitir check-ins de Sentry Crons (`in_progress` → `ok`/`error`) e emitir `relatarErroSentry` + check-in `error` também em falhas `HTTP 500` de configuração.

#### Scenario: Interrupção preventiva pela guarda de orçamento
- **WHEN** o tempo decorrido na invocação atinge o limite preventivo (*soft deadline*) antes de iniciar uma coleta pendente
- **THEN** o sistema SHALL pular as coletas restantes sem abortar a publicação dos dados já obtidos, registrar aviso explícito no Sentry e concluir o check-in do Sentry Crons

#### Scenario: Check-in de erro ao abortar execução crítica ou falta de configuração
- **WHEN** faltam credenciais obrigatórias de R2 (após validação `401`) ou ocorre falha crítica não recuperável
- **THEN** o sistema SHALL reportar o erro ao Sentry, enviar check-in `error` ao Sentry Crons e responder `HTTP 500` (configuração) ou `HTTP 502` (falha crítica) preservando intactos os dados anteriores
