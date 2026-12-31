# Edge Function `atualizar-dados-dinamicos` (`PEA-0015` + `PEA-0017` + `PEA-0035` + `PEA-0037` + `PEA-0040`)

Orquestrador declarativo único dos dados dinâmicos (clima + camada comunitária aberta ODbL 1.0) do ecossistema Aresta Climb, agendado a cada 10 minutos via `pg_cron` (`3-59/10 * * * *`).

## Responsabilidades

1. **Medições em tempo real (`MEDICAO_TEMPO_REAL`)**:
   - `cemaden` (`9 min`): coleta nacional em todas as **27 UFs brasileiras** (`UFS_BRASIL_27`) preservando todos os **9 acumulados** (`mm_10m`, `acc_1h..acc_96h`, `null` para ausências), cache nacional de 24 h de `311_24.json` (`public.cache_cadastro_cemaden`, marcador `nacional-v2`), snapshot diário completo do cadastro (ativas + inativas) em `v2/observacoes/cemaden_cadastro/`, suporte opcional ao Cloudflare Worker `aresta-cemaden-proxy` (`CEMADEN_PROXY_URL` + `CEMADEN_PROXY_TOKEN`) em 3 lotes de 9 UFs com fallback direto explícito reportado ao Sentry (resolvendo instabilidades de DNS `SERVFAIL` no `dns02.cemaden.gov.br`), coleta direta em lotes de concorrência limitada (`3` UFs) com *jitter* e *circuit-breaker* intra-tick, e fechamento diário de chuva observada em `historico_chuva_picos` (`PEA-0015`, estritamente livre de modelos de previsão).
   - `rainviewer` (`9 min`): mosaico Doppler `z=7` + máscara de cobertura `z=5` com pré-filtragem espacial de estações CEMADEN (`± 0,20°` por região), vetor de deslocamento medido entre quadros e amostragem pontual de tiles ausentes para `pontos_calibracao_privados` (`v2/calibracao/observacoes/tempo_real/`, sem criar bolhas públicas nem fabricar `coberto: false` em falha total/backoff).
   - `nasa_firms_inpe` (`58 min`): focos de incêndio orbitais preservando `confianca` (`string | null`) e gravando `bolhas_incendio_resumo: null` no Data Lake v2 quando o tick não mede ou falha.
2. **Medição com atraso (`MEDICAO_COM_ATRASO`)**:
   - `pardig` (contínuo, `<= 2 quadros/tick` sequenciais): quadros de 15 min do dataset público PARDIG-NRT em Zarr v3 + `zstd` (`float32`), extraindo picos públicos e pontos privados de calibração na mesma descompressão em mapas separados (`v2/observacoes/pardig/` e `v2/calibracao/observacoes/pardig/`), com avanço contíguo item a item de `ultimo_quadro_pardig_utc` somente após confirmação `HTTP 200` no R2 Privado.
3. **Previsões multimodelo por célula (`PREVISAO`) e Alertas oficiais (`ALERTA_OFICIAL`)**:
   - Deduplicação espacial por grade nativa (`grade_celulas_clima.ts`, chave `g{passo}:{lat},{lon}`) separando células públicas (`v2/previsoes/` + `public.estado_celulas_clima`) de células exclusivas de calibração (`v2/calibracao/previsoes/`), sem duplicação de armazenamento.
   - 6 modelos globais no Open-Meteo consultados **exclusivamente nas células públicas em `120 h`** (5 dias do app, 1 lote por modelo = ~200 chamadas/dia; células privadas de calibração e horizontes longos `168 h` são coletados sem cota via `s3://openmeteo/data/` no `aresta_pipelines`), com timeout padrão de `20 s`, `GuardaOrcamentoExecucao`, *circuit-breaker* após 2 lotes falhos consecutivos e sem `elevation` individual (capturando `elevation` retornado pela API em `altitude_modelo_m`): `ecmwf_ifs` (`0.09°`, `"ECMWF IFS 9 km"`), `ecmwf_aifs025_single` (`0.25°`), `gfs_seamless` (`0.125°` + `uv_index`), `icon_global` (`0.125°`), `ukmo_global_deterministic_10km` (`0.09°`) e `gem_global` (`0.15°`), com suporte opcional a proxy dedicado (`OPEN_METEO_PROXY_URL` + `OPEN_METEO_PROXY_TOKEN`) e fallback direto explícito reportado ao Sentry.
   - `met_norway` (`0.09°`, `locationforecast/2.0/complete`, CC BY 4.0) capturando `geometry.coordinates[2]` em `altitude_modelo_m`, fatiado em até **65 requisições HTTP por tick** com continuação multi-tick via `met_norway_ciclo_iniciado_em` (concluindo ~195 células em 3 ticks sem *starvation*), respeitando `Expires`/`If-Modified-Since` → `HTTP 304` e detecção de `mesmaRodada` inclusive em células exclusivas de calibração (via `CacheMetNorwayCelula`).
   - `weathernext_3` (`0.10°`, `PRIVADO_DATALAKE`, `PEA-0035` + `PEA-0040`): Google DeepMind WeatherNext 3 via BigQuery REST API v2 em único `MULTIPOINT` cobrindo picos públicos + pontos privados elegíveis, limitado a **1 rodada por tick** e serializado em JSON compacto por célula no SQL (`STRING_AGG` → `serie_json`, reduzindo o payload de ~53 MB/6 páginas para ~6 MB/1 página sem perda de precisão), gravando micro-arquivos `v2/` por `rodada_modelo_utc` com avanço contíguo item a item e alerta mensal em `>= 80%` de `1 TiB` no Sentry.
   - `inmet_avisos` (`28 min`): cruzamento geométrico GeoJSON por pico e gravação em `v2/observacoes/inmet_avisos/` deduplicada por `hash_avisos` SHA-256 (excluindo `coletado_em`).
4. **Estado Quente Granular no Supabase (`PEA-0040`)**:
   - `public.estado_orquestrador_clima`: metadados leves por pico (sem `series_por_fonte`), ponteiros e hashes `v2`.
   - `public.estado_celulas_clima`: 1 linha por par `(fonte_id, celula_id)` restrito por `CHECK` às 7 fontes públicas (lido com paginação `Range` de `1.000` itens, escrito via `upsert_estado_celulas_clima`, limpo em mudança de catálogo via `limpar_celulas_orfas_clima`).
   - `public.pontos_calibracao_privados`: estações oficiais e residências sob RLS estrito (`service_role`), nunca expostas em artefatos públicos, `estado_celulas_clima`, `saude_fontes` ou `v2/previsoes/`.
5. **Entrega em borda no Cloudflare R2 (`aresta-dinamico` / `dinamico.arestaclimb.com`)**:
   - `LICENCA.txt` bipartido + camada comunitária ODbL 1.0 (`v1/picos/{pico_id}/comunidade.{binarypb,yaml}`, `PEA-0037`).
   - `v1/indice.{binarypb,yaml}` e `v1/picos/{pico_id}/previsao.{binarypb,yaml}` com **ajuste local de altitude SRTM individual por pico** (`-0,0065 °C/m` em `temp_c` e `ponto_orvalho_c`, mantendo `ponto_orvalho_c <= temp_c`, seguido de sanitização física e guarda pré-publicação Fail-Fast).
6. **Data Lake Histórico Privado v2 no Cloudflare R2 (`aresta-clima-historico`, `PEA-0040`)**:
   - Gravação direta de micro-arquivos `.json.gz` (`versao_schema: 2`) sob `v2/previsoes/`, `v2/observacoes/{tempo_real,pardig,inmet_avisos,cemaden_cadastro}/`, `v2/catalogo/` e `v2/calibracao/{previsoes,observacoes/tempo_real,observacoes/pardig,catalogo}/`, eliminando 100% do buffering diário em PostgreSQL.
   - Em erro de leitura de `pontos_calibracao_privados` (ou 0 pontos ativos), todas as escritas sob `v2/calibracao/*` são suprimidas preservando hashes e catálogos anteriores intactos.
7. **Observabilidade e Snapshots Estáticos**:
   - Snapshots estáticos (`snapshots_altimetria_picos` e `snapshots_malha_viaria_picos`) verificados a cada `24 h`, em mudança de catálogo ou após falha; alteração em `altitudesPorPico` dispara republicação imediata do `.binarypb` com o novo ajuste SRTM.
   - Check-ins Sentry Crons, `reportarTransicoesSaudeSentry`, `GuardaOrcamentoExecucao` (`1.400 ms` CPU), `beforeunload` e `auditar_saude_infra_clima`.

## Variáveis de Ambiente

| Variável | Obrigatória | Padrão | Descrição |
|---|---|---|---|
| `SUPABASE_URL` | Sim | — | URL base do projeto Supabase |
| `SUPABASE_SERVICE_ROLE_KEY` | Sim | — | Chave `service_role` para tabelas privadas e RPCs |
| `CRON_SECRET` | Opcional | — | Token alternativo de disparo do `pg_cron` |
| `R2_DINAMICO_ACCOUNT_ID` | Sim | — | Account ID da conta Cloudflare |
| `R2_DINAMICO_ACCESS_KEY_ID` | Sim | — | Access Key ID do token S3 R2 |
| `R2_DINAMICO_SECRET_ACCESS_KEY` | Sim | — | Secret Access Key do token S3 R2 |
| `R2_BUCKET_DINAMICO` | Não | `aresta-dinamico` | Bucket público servido em `dinamico.arestaclimb.com` |
| `R2_BUCKET_HISTORICO` | Não | `aresta-clima-historico` | Bucket privado do Data Lake v2 `.json.gz` |
| `SENTRY_DSN` | Recomendada | — | DSN para erros, saúde de fontes e Sentry Crons |
| `SENTRY_ENVIRONMENT` | Não | `producao` | Ambiente reportado ao Sentry |
| `SENTRY_CRONS_MONITOR_SLUG` | Não | `atualizar-dados-dinamicos` | Slug do monitor no Sentry Crons |
| `NASA_FIRMS_MAP_KEY` | Não | — | Chave NASA FIRMS VIIRS (sem ela usa INPE diretamente) |
| `OPEN_METEO_PROXY_URL` | Não | — | URL do proxy reverso dedicado na VM GCP (fallback direto ao `api.open-meteo.com` se falhar) |
| `OPEN_METEO_PROXY_TOKEN` | Não | — | Token Bearer enviado ao proxy dedicado na VM GCP |
| `CEMADEN_PROXY_URL` | Não | — | URL base do Cloudflare Worker `aresta-cemaden-proxy` (`https://cemaden-proxy.arestaclimb.com`), usado em 3 lotes de 9 UFs + cadastro em streaming (fallback direto reportado ao Sentry se o proxy falhar) |
| `CEMADEN_PROXY_TOKEN` | Não | — | Token Bearer enviado ao Cloudflare Worker `aresta-cemaden-proxy` |
| `CEMADEN_PROXY_CF_ACCESS_CLIENT_ID` | Não | — | Client ID do Service Token Cloudflare Access Zero Trust para `cemaden-proxy.arestaclimb.com` |
| `CEMADEN_PROXY_CF_ACCESS_CLIENT_SECRET` | Não | — | Client Secret do Service Token Cloudflare Access Zero Trust para `cemaden-proxy.arestaclimb.com` |
| `GCP_WEATHERNEXT_SA_JSON` | Não (isolado) | — | JSON da chave da Service Account GCP (`aresta-clima`) para consultas BigQuery do WeatherNext 3 (`PEA-0035`) |
| `GCP_WEATHERNEXT_PROJECT_ID` | Não | `app-escalada-croquis` | Projeto GCP que executa os jobs BigQuery do WeatherNext 3 |
| `GCP_WEATHERNEXT_DATASET` | Não | `weathernext_3` | Linked dataset Analytics Hub do WeatherNext 3 no BigQuery |
| `PAINEL_INGESTAO_CLIMA_TOKEN` | Não | — | Segredo Bearer de máquina para gravar o tick histórico das 13 fontes em `POST /api/v1/painel/ingestao/saude-clima` (`PEA-0044`) |
| `PAINEL_INGESTAO_URL` | Não | `https://painel.arestaclimb.com` | URL base do endpoint de ingestão do Painel Aresta (`PEA-0044`) |
| `ARESTA_SERVING_INDICE_URL` | Não | `https://serving.arestaclimb.com/v4/indice.binarypb` | Catálogo oficial de coordenadas dos picos |
