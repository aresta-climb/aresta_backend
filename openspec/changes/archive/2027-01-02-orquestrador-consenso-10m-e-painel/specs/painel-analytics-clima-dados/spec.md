## MODIFIED Requirements

### Requirement: Saúde climática das 13 fontes e ingestão operacional dedicada
O Worker `aresta-painel-api` SHALL aceitar `POST /api/v1/painel/ingestao/saude-clima` autenticado por `PAINEL_INGESTAO_CLIMA_TOKEN` gravando em `logs_saude/saude_clima/`, e expor `GET /api/v1/painel/clima/saude` (`admin`, `dev`) consolidando as 13 fontes a partir de `estado_orquestrador_clima`, `v2/meta/estado_consenso.binarypb`, `v2/meta/estado_coleta_estendida.json`, `v2/meta/cache_met_norway.json` e logs históricos.

#### Scenario: Ingestão e consulta de saúde das 13 fontes climáticas com projeção real do banco
- **WHEN** a Edge Function envia `POST /api/v1/painel/ingestao/saude-clima` com as 4 fontes em tempo real + pilares efetivamente presentes em `EstadoConsensoClima` e `admin` ou `dev` consulta `GET /api/v1/painel/clima/saude`
- **THEN** o `POST` SHALL validar o schema completo (`duracao_ms >= 0`, `ts` ISO-8601 válido, `fontes[*].status`/`coletou`) e gravar em `logs_saude/saude_clima/ano=AAAA/mes=MM/saude_clima_AAAA-MM-DD.ndjson` respondendo `HTTP 202`
- **AND** o `GET` SHALL consolidar com precedência sobre chaves legadas de `estado_orquestrador_clima`: os pilares NWP de `v2/meta/estado_consenso.binarypb` (`DINAMICO_BUCKET`, com fallback em `ponteiros_om_s3`), `pardig` (`ultimo_ts_pardig_nrt`/`quadros_coletados_pardig`) e `open_meteo_gem` (`ponteiros_om_s3["cmc_gem_gdps_15km"]`) de `v2/meta/estado_coleta_estendida.json`, `met_norway` de `v2/meta/cache_met_norway.json` (`CLIMA_HISTORICO_BUCKET`), `cemaden`/`rainviewer`/`nasa_firms_inpe`/`inmet_avisos` de `estado_orquestrador_clima` e os logs históricos, limpando marcadores internos do Sentry e respondendo `HTTP 200`

### Requirement: Explorador de epochs climáticos nas 3 camadas com verificação de célula e Range HTTP 206
O Worker `aresta-painel-api` SHALL expor `/clima/epochs` e `/clima/epochs/conteudo` exclusivos para `admin` e `dev`, servindo `atual` (decodificando `IndiceDinamico` ou o `ConsensoClimaPico` de `ShardConsensoClima` via `aresta_api`), `hot` (R2 `.json.gz`) e `cold` (Drive `GET Range` `HTTP 206` via `IndiceTarArquivoFrio` validado em `sha256`) com fallback `previsoes` ↔ `calibracao`.

#### Scenario: Leitura de epoch frio no Google Drive verifica `celula_id`, valida `HTTP 206` e alterna escopo
- **WHEN** `admin` ou `dev` solicita `camada=cold` com `celula_id` e o micro-arquivo do pacote primário (`calibracao`) existe no `.tar` mas não contém `celula_id` em `previsoes_por_celula` (ou não consta no índice), enquanto o pacote complementar (`previsoes`) contém a célula
- **THEN** o Worker SHALL validar `sha256` (64 hex), `offset_dados >= 0` e `tamanho_bytes > 0` em `v2/meta/indices_frio/ano=AAAA/mes=MM/indice_AAAA-MM-DD.json`, normalizar o prefixo de caminho no escopo complementar, requisitar `GET Range` no Google Drive validando estritamente `HTTP 206` (cancelando body e falhando Fail-Fast + Sentry se != `206`), confirmar `celula_id` e devolver os bytes `.json.gz` originais com `Content-Type: application/gzip` e `Content-Encoding: identity`

#### Scenario: Leitura de epoch quente no R2 verifica `celula_id` e aplica fallback entre `v2/previsoes/` e `v2/calibracao/previsoes/`
- **WHEN** `admin` ou `dev` solicita `camada=hot` com `celula_id` para um ponto de calibração cuja célula foi deduplicada no escopo complementar
- **THEN** o Worker SHALL verificar `celula_id in previsoes_por_celula` no arquivo do escopo primário e, caso ausente (ou objeto inexistente), consultar o escopo complementar antes de retornar `HTTP 404` + reporte ao Sentry

#### Scenario: Leitura de epoch atual decodifica `.binarypb` de `DINAMICO_BUCKET` via `aresta_api`
- **WHEN** `admin` ou `dev` solicita `camada=atual` sem `ponto_id` ou informando `ponto_id` (seja `croqui_uid` direto ou slug oficial mapeado via `v4/indice.binarypb` em `SERVING_BUCKET`)
- **THEN** sem `ponto_id` o Worker SHALL decodificar `v1/indice.binarypb` em `DINAMICO_BUCKET` via `decodificarIndiceDinamico` respondendo `HTTP 200` (`origem: "r2_dinamico"`)
- **AND** com `ponto_id` o Worker SHALL localizar o `shard_id` correspondente em `IndiceDinamico.consensos_picos` e `IndiceDinamico.shards_consenso`, ler a chave `v2/consenso/shards/sXX.binarypb` (sem query `?v=`) em `DINAMICO_BUCKET`, decodificar `ShardConsensoClima`, extrair o `ConsensoClimaPico` do ponto (ou retornar `HTTP 404` `EPOCH_ATUAL_NAO_ENCONTRADO` se ausente) e responder `HTTP 200` `application/json` conforme `RespostaEpochAtualClima`
