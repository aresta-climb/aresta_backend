# painel-analytics-clima-dados Specification

## Purpose

Define os endpoints live de Analytics (GA4 Data API `/v1beta/` + Umami), Feedbacks abertos `[Croqui]` via GitHub REST API, Saúde & Explorador de Epochs Climáticos nas 3 camadas (`atual`, `hot` R2 `v2`, `cold` Google Drive `GET Range` com resolução por `celula_id` nos dois escopos `previsoes` ↔ `calibracao`), ingestão de saúde climática e Explorador de Dados Abertos R2 no Worker `aresta-painel-api`.

## Requirements

### Requirement: Analytics live GA4 Data API v1 e Umami com normalização 2x para 1x e escopo RBAC
O Worker `aresta-painel-api` SHALL consultar ao vivo a GA4 Data API (`/v1beta/`, lotes de até 5 relatórios) e a API Umami em `/analytics/panorama` (`admin`, `dev`) e `/analytics/croquis/{croqui_id}` (`admin`, `dev`, `autor_croqui` escopado), normalizando `2x → 1x` em `v0.6.0–0.7.3`, isolando `duracao_ms`/`tier_dispositivo` e aplicando cache volátil de `300 s` apenas em respostas íntegras sem falhas parciais.

#### Scenario: Panorama geral fatia lotes GA4, isola latência pendente e não cacheia falha parcial do Umami
- **WHEN** um `admin` ou `dev` chama `GET /api/v1/painel/analytics/panorama?inicio=...&fim=...` com `normalizar_historico=true` e a consulta isolada de `duracao_ms`/`tier_dispositivo` retorna `HTTP 400 INVALID_ARGUMENT` ou o Umami falha
- **THEN** o sistema SHALL fatiar `batchRunReports` em lotes de até `5` relatórios, normalizar `2x → 1x` os 5 eventos em `0.6.*` e `0.7.0–0.7.3`, retornar `latencia_pendente_cadastro_ga4: true` sem derrubar o panorama, reportar falhas do Umami/GA4 ao Sentry preenchendo `umami_erro`/`fonte_ga4_indisponivel` e SHALL NOT gravar em `caches.default` enquanto houver falha parcial

#### Scenario: Autor de croqui acessa apenas croquis autorizados com métricas corrigidas e validação estrita
- **WHEN** um `autor_croqui` chama `GET /api/v1/painel/analytics/croquis/{croqui_id}` para um croqui autorizado, não autorizado ou malformado
- **THEN** para croqui autorizado, SHALL calcular `tempo_engajamento_medio_segundos = userEngagementDuration / activeUsers` e `acoes_por_visita = eventos_normalizados / sessions` em janelas de até `730` dias respondendo `HTTP 200`
- **AND** para `croqui_id` malformado ou `normalizar_historico` inválido SHALL responder `HTTP 400`, e para croqui fora de `croquis_permitidos` SHALL responder `HTTP 403` antes de qualquer consulta ou cache

### Requirement: Listagem de feedbacks abertos de croqui no GitHub com match exato delimitado
O Worker `aresta-painel-api` SHALL expor `GET /api/v1/painel/croquis/{croqui_id}/feedbacks` para `admin`, `dev` e `autor_croqui` autorizado, exigindo `GITHUB_READ_TOKEN` em produção, filtrando por `labels=feedback:croqui,<pico_trunc50>`, paginando via `Link`, descartando Pull Requests e exigindo casamento exato delimitado do `croqui_id`, sem jamais acessar `feedback_diagnosticos`.

#### Scenario: Paginação via Link, filtro anti-PR e desempate exato de slugs parecidos ou longos
- **WHEN** existem múltiplas páginas em `GET /repos/aresta-climb/aresta_db/issues?state=open&labels=feedback:croqui,<label_pico_trunc50>&per_page=100`, contendo um item com `pull_request`, uma issue de slug prefixo parecido (`br_mg_ouro_preto_ouroboulder_sunset`) e uma issue exata de `br_mg_ouro_preto_ouroboulder`
- **THEN** o Worker SHALL percorrer todas as páginas via `Link: rel="next"`, descartar Pull Requests, manter apenas issues cujo título inicie exatamente com `[Croqui | ${croqui_id}]` ou cujo corpo contenha `- **Pico / Croqui:** \`${croqui_id}\`` e responder `HTTP 200` apenas com metadados públicos (`numero`, `titulo`, `criado_em`, `labels`, `html_url`, `comentarios`)
- **AND** acesso de `autor_croqui` a um `croqui_id` fora de `croquis_permitidos` SHALL retornar `HTTP 403`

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

### Requirement: Explorador autenticado dos buckets públicos R2 para decodificação client-side
O Worker `aresta-painel-api` SHALL expor `GET /api/v1/painel/dados-abertos/listar` e `GET /api/v1/painel/dados-abertos/objeto` exclusivamente para `admin` e `dev`, listando pastas/objetos de `SERVING_BUCKET` (`serving`) e `DINAMICO_BUCKET` (`dinamico`) com paginação por cursor e entregando bytes brutos `application/octet-stream` com proteção contra path traversal.

#### Scenario: Navegação por pastas e download binário bloqueiam autor_croqui e chaves inválidas
- **WHEN** um `admin` ou `dev` lista `bucket=dinamico&prefixo=v1/` e baixa `chave=v1/indice.binarypb`, enquanto um `autor_croqui` ou um chamador com `chave=../segredo` ou `chave=v1/` tenta acessar a rota
- **THEN** para `admin`/`dev` com chave válida, o Worker SHALL retornar a lista de pastas/objetos (`HTTP 200`) e o binário bruto com `Content-Type: application/octet-stream` e `Cache-Control: no-store`
- **AND** para `autor_croqui` SHALL retornar `HTTP 403`, e para chaves vazias, terminadas em `/`, iniciadas por `/` ou contendo `..`/`\` SHALL retornar `HTTP 400`
