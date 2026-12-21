# orquestracao-fontes-climaticas Specification

## Purpose

Coordena declarativamente todas as fontes climáticas, observacionais e de alertas oficiais em uma única execução periódica a cada 10 minutos, respeitando janelas anti-drift, escalonamento entre slots, backoff por fonte, preservação de estado e saúde entre ciclos, limites de memória/CPU da Edge Function e monitoramento via Sentry Crons.

## Requirements

### Requirement: Registro declarativo de fontes por categoria, cache entre ciclos e escalonamento anti-drift
O sistema SHALL manter o registro declarativo das 12 fontes climáticas em 4 categorias (`MEDICAO_TEMPO_REAL`, `MEDICAO_COM_ATRASO`, `PREVISAO`, `ALERTA_OFICIAL`), com ciclos anti-drift (`9`, `28`, `58`, `358`, `718` min), `open_meteo_gem` no slot `5`, teto de `1` fonte `open_meteo_*` por tick, backoff anti-drift (`9 -> 19 -> 39 -> 59 min`), saúde canônica sem duplicações (`cemaden` com `ciclosMinimos = 2` e `rainviewer` consolidado) e preservação de estado sem incrementar falhas em ticks pulados.

#### Scenario: Escalonamento de modelos de previsão entre slots sem colisão simultânea
- **WHEN** o orquestrador executa em um tick de 10 minutos (inclusive em cold-start ou atraso severo)
- **THEN** o sistema SHALL disparar no máximo `1` fonte `open_meteo_*` por tick (podendo combinar com `met_norway` até o teto de `2` previsões), mantendo `open_meteo_gem` no slot `5`, preservando em `estado_orquestrador_clima` o último cache válido (incluindo `bolhas_incendio` nos 50 minutos entre ciclos de `58 min` de `nasa_firms_inpe`) e a saúde/carimbo Sentry das fontes puladas sem incrementar `falhasConsecutivas` em pulos por backoff ou frescor

#### Scenario: Backoff exponencial por fonte após erro externo
- **WHEN** uma fonte falha durante a coleta (incluindo `HTTP 429`/`403` com aborto imediato e eventual cabeçalho `Retry-After`)
- **THEN** o sistema SHALL registrar o erro em `saude_fontes` sob a chave canônica da fonte, preservar os últimos dados válidos persistidos da fonte (quando existirem), agendar o próximo retry com backoff anti-drift (`9 -> 19 -> 39 -> 59 min`, respeitando `Retry-After` quando maior, limitado a `60 min`) em `backoff_por_fonte` e pular novas chamadas dessa fonte enquanto o backoff estiver vigente

### Requirement: Coleta individual por pico das fontes de previsão multimodelo
O sistema SHALL coletar previsões individuais para cada pico nos 6 modelos do Open-Meteo em lotes multi-coordenadas sequenciais de até `50` picos (concorrência `1`, preservando `latitude`, `longitude` e `elevation` individuais sem agrupamento em polos, com suporte opcional a proxy dedicado e fallback direto reportado ao Sentry) e no Met Norway (`locationforecast/2.0/complete`), gerando séries horárias de 120 h em UTC sem preencher ausências ou timestamps sintéticos e sem misturar previsões em observações.

#### Scenario: Coleta Open-Meteo com falhas parciais e sem zeros ou timestamps inventados
- **WHEN** um modelo do Open-Meteo retorna lotes de até `50` picos com lacunas (`null`), variáveis ausentes, falha parcial entre lotes ou responde `HTTP 429`/`403` com JSON `reason` e cabeçalho `Retry-After`
- **THEN** o sistema SHALL preservar `null` nas posições ausentes, omitir vetores de variáveis 100% ausentes, preencher `rodada_modelo_utc` como `""`, registrar `resolucao_nativa_horas` e `nome_fonte` canônicos, preservar o cache individual de picos falhos marcando `parcial` e abortar imediatamente em `HTTP 429`/`403` propagando `reason` truncado e `retryAfterSegundos` ao backoff e alerta imediato no Sentry

#### Scenario: Proxy dedicado Open-Meteo com fallback direto e alerta ao Sentry
- **WHEN** `OPEN_METEO_PROXY_URL` está configurada e a chamada ao proxy falha por erro de rede, timeout ou resposta HTTP do proxy (`5xx`, `401`, `403`, excluindo `429` repassado do Open-Meteo)
- **THEN** o sistema SHALL reportar imediatamente a falha do proxy ao Sentry (`origem_falha: "proxy_vm"`) e executar fallback explícito enviando o mesmo lote multi-coordenadas diretamente para `api.open-meteo.com`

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
O sistema SHALL aplicar guarda interna de orçamento combinando *wall-clock* (`90 s`) e tempo de CPU ativa (`Deno.cpuUsage()`, limiar preventivo `1.400 ms`), impor `AbortSignal.timeout` em todas as chamadas HTTP, registrar `beforeunload`, auditar `net._http_response` (`status >= 500`/`546`/`timed_out`) e tamanho do banco (`> 80%` de `500 MB`) no Sentry, emitir check-ins de Sentry Crons (`in_progress` → `ok`/`error`) e reportar falhas `HTTP 500` de configuração.

#### Scenario: Interrupção preventiva pela guarda de orçamento
- **WHEN** o tempo decorrido ou o tempo de CPU ativa na invocação atinge o limite preventivo (*soft deadline*) antes de iniciar uma coleta pendente
- **THEN** o sistema SHALL pular as coletas restantes sem abortar a publicação dos dados já obtidos, registrar aviso explícito no Sentry informando `decorrido_ms` e `cpu_ms` e concluir o check-in do Sentry Crons

#### Scenario: Auditoria de falhas de infraestrutura Supabase em net._http_response e tamanho do banco
- **WHEN** uma execução anterior do `pg_cron` recebeu `HTTP 546` (`WORKER_RESOURCE_LIMIT`), outro `HTTP >= 500` ou `timed_out` em `net._http_response`, ou o banco excede `80%` de `500 MB`
- **THEN** o sistema SHALL detectar via RPC privada `auditar_saude_infra_clima`, reportar o evento detalhado ao Sentry sem duplicar IDs já auditados e persistir o cursor de auditoria no estado do orquestrador

#### Scenario: Check-in de erro ao abortar execução crítica ou falta de configuração
- **WHEN** faltam credenciais obrigatórias de R2 (após validação `401`) ou ocorre falha crítica não recuperável
- **THEN** o sistema SHALL reportar o erro ao Sentry, enviar check-in `error` ao Sentry Crons e responder `HTTP 500` (configuração) ou `HTTP 502` (falha crítica) preservando intactos os dados anteriores

### Requirement: Cache derivado de 24 h do cadastro CEMADEN cobrindo todas as 27 UFs e diagnóstico por UF
O sistema SHALL persistir em `public.cache_cadastro_cemaden` (RLS estrito `service_role`) o recorte compacto de estações de `311_24.json` nas regiões dos picos com `hash_picos` e `ufs_alvo` derivadas automaticamente das 27 UFs, renovando a cada `24 h` ou mudança de `hash_picos`, reusando o cache anterior se a renovação falhar (só substituindo no sucesso, com alerta observável), detalhando UFs falhas e alertando o Sentry sobre picos sem cobertura cadastral.

#### Scenario: Cache hit de 24 h sem download de 311_24.json e invalidação automática por novo pico
- **WHEN** o cache em `cache_cadastro_cemaden` possui idade inferior a `24 h` e o mesmo `hash_picos` do catálogo atual
- **THEN** o sistema SHALL reutilizar `estacoes` e `ufs_alvo` do cache sem consultar `311_24.json` nem regravar o cache, e SHALL invalidar imediatamente o cache baixando todas as 27 UFs caso um novo pico altere `hash_picos`

#### Scenario: Falha na renovação de 311_24.json reutiliza cache anterior com observabilidade
- **WHEN** o cache está vencido (`>= 24 h`) e o download de `311_24.json` falha por timeout ou erro HTTP
- **THEN** o sistema SHALL preservar o cache anterior sem sobrescrevê-lo, executar normalmente a coleta das leituras ao vivo das UFs usando o cadastro anterior e registrar status `parcial` na chave canônica `cemaden` informando a falha de renovação para visibilidade no Sentry

#### Scenario: Diagnóstico detalhado de falhas por UF e alerta para pico sem cobertura regional
- **WHEN** uma ou mais UFs falham em `getJson2.php` ou um pico do catálogo não possui nenhuma estação cadastrada em sua região sinótica
- **THEN** o sistema SHALL incluir a lista exata de UFs falhas e motivos no detalhe de `cemaden` e reportar alerta explícito ao Sentry caso algum pico fique descoberto sem cobertura cadastral
