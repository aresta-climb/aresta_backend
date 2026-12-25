# Edge Function `atualizar-dados-dinamicos` (`PEA-0015` + `PEA-0017` + `PEA-0035` + `PEA-0037`)

Orquestrador declarativo único dos dados dinâmicos (clima + camada comunitária aberta ODbL 1.0) do ecossistema Aresta Climb, agendado a cada 10 minutos via `pg_cron` (`3-59/10 * * * *`).

## Responsabilidades

1. **Medições em tempo real (`MEDICAO_TEMPO_REAL`)**:
   - `cemaden` (`9 min`): pluviômetros telemétricos em solo com cache privado de 24 h do cadastro `311_24.json` (`public.cache_cadastro_cemaden`, cobrindo automaticamente todas as 27 UFs por `hash_picos` e reutilizando o cache anterior em falha de renovação), coleta em lotes de concorrência limitada (`3` UFs) com *jitter* e *circuit-breaker* intra-tick, alerta ao Sentry exigindo `3` ciclos consecutivos degradados (~`30 min` em falha total / ~`20 min` em parcial) e fechamento diário de chuva observada em `historico_chuva_picos` (`PEA-0015`, estritamente livre de modelos de previsão).
   - `rainviewer` (`9 min`): mosaico Doppler `z=7` + máscara de cobertura `z=5` e vetor de deslocamento medido entre quadros (saúde unificada sob `"rainviewer"`).
   - `nasa_firms_inpe` (`58 min`): focos de incêndio orbitais com cache persistido entre slots.
2. **Medição com atraso (`MEDICAO_COM_ATRASO`)**:
   - `pardig` (contínuo, `<= 2 quadros/tick` sequenciais): quadros de 15 min do dataset público PARDIG-NRT (`storage.googleapis.com/pardig_1/NRT/zarr/2026_to_present/`) em Zarr v3 + `zstd` (`float32`), convertidos de `m h**-1` para `mm` na janela de 15 min (`× 250`), com `1` retry curto em falhas transitórias (`HTTP 429`/`>= 500`/timeout, respeitando `Retry-After <= 3 s`) e alerta ao Sentry exigindo `2` falhas consecutivas.
3. **Previsões multimodelo (`PREVISAO`) e Alertas oficiais (`ALERTA_OFICIAL`)**:
   - 6 modelos globais no Open-Meteo (`ecmwf_ifs025` `360 h`, `ecmwf_aifs025_single` `360 h`, `gfs_seamless` `384 h` + `uv_index`, `icon_global` `180 h`, `ukmo_global_deterministic_10km` `168 h`, `gem_global` `240 h`), incluindo `cloud_cover`, `cloud_cover_low`, `direct_radiation` e `pressure_msl`, em lotes multi-coordenadas sequenciais de até 50 picos (preservando `elevation` individual), máximo de `1` fonte Open-Meteo por tick entre os slots `:03..:53`, e suporte opcional a proxy dedicado (`OPEN_METEO_PROXY_URL` + `OPEN_METEO_PROXY_TOKEN`) com fallback direto explícito reportado ao Sentry.
   - `met_norway` (`locationforecast/2.0/complete`, CC BY 4.0) no horizonte completo retornado (~`216–240 h`, incluindo nuvens totais/baixas e pressão ao nível do mar) com `User-Agent` identificável e revalidação `Expires`/`If-Modified-Since` → `HTTP 304`.
   - `weathernext_3` (`PRIVADO_DATALAKE`, `PEA-0035`): Google DeepMind WeatherNext 3 (`0.1°`) via BigQuery REST API v2 com autenticação OAuth2 JWT `RS256` nativa, filtro local de *Restricted Countries*, coleta em 2 passos (ping 1 ponto `10 MB` → consulta `MULTIPOINT` de 21 métricas sem `JOIN`, `360 h` principais / `48 h` intermediárias, tolerância mínima de `4 h` após janela oficial para rodadas principais `00/06/12/18Z` antes de pular lacuna diante de rodada posterior madura), isolamento estrutural por lista de permissão (`0` dados meteorológicos no R2 público), limiar de `2` ciclos consecutivos em `saude_fontes` e alerta mensal deduplicado em `>= 80%` de `1 TiB` no Sentry.
   - `inmet_avisos` (`28 min`): cruzamento geométrico GeoJSON (`Polygon`/`MultiPolygon` com furos internos) por pico.
4. **Entrega em borda no Cloudflare R2 (`aresta-dinamico` / `dinamico.arestaclimb.com`)**:
   - Publicação via S3 `PutObject` e remoção idempotente via `DeleteObject` assinados com AWS SigV4 nativo (Web Crypto API com cache diário da chave derivada e `AbortSignal.timeout`, codificação RFC 3986).
   - `LICENCA.txt` (`text/plain; charset=utf-8`): aviso legal na raiz do domínio declarando ODbL 1.0 para `v1/picos/*/comunidade.{binarypb,yaml}` e excluindo explicitamente `v1/picos/*/previsao.*` e `v1/indice.*` (atribuindo as 7 fontes meteorológicas originais).
   - **Camada Comunitária Aberta ODbL 1.0 (`PEA-0037`, `publicador_comunidade_dinamico.ts`)**: executada no início do tick (até 50 picos pendentes por ciclo via `public.picos_comunidade_pendentes`), paginando `public.interacoes_comunidade` em páginas de 1000 linhas, hidratando `public.perfis` em lotes de 200 (filtrando autores em carência da `PEA-0036` e `+1`s sobre alertas exclusivos em carência), publicando `v1/picos/{pico_id}/comunidade.binarypb` (`ComunidadePico`) + `v1/picos/{pico_id}/comunidade.yaml` (`application/yaml; charset=utf-8`), removendo ambos quando o pico zera ou sai do catálogo oficial, e limpando `picos_comunidade_pendentes` (`marcado_em <= marcado_em_lido`) somente após commit confirmado do índice R2 e de `estado_orquestrador_clima`.
   - `v1/indice.binarypb` (`IndiceDinamico`) e espelho legível de depuração `v1/indice.yaml` (`text/yaml; charset=utf-8`) publicados em paralelo a cada tick anunciando os artefatos `PREVISAO` e `COMUNIDADE` com SHA-256 exato.
   - `v1/picos/{pico_id}/previsao.binarypb` (`PrevisaoPicoDetalhada`, colunar UTC recortado estritamente em `120 h` / 5 dias e validado por lista de permissão `PUBLICO_DINAMICO`) e espelho `v1/picos/{pico_id}/previsao.yaml` publicados em paralelo (concorrência `6`) somente para picos alterados ou com publicação pendente cujo `SHA-256` mudou.
   - **Sanitização física na fronteira pública (`sanitizador_fisico_previsao.ts`) e guarda pré-publicação (`validador_contrato_dinamico.ts`)**: antes de gravar `estado_picos`, `previsao.binarypb` ou `indice.binarypb`, ruídos numéricos pequenos de modelos NWP/IA (como `-0,02 mm/h` no ECMWF AIFS) recebem *clamp* para a borda física válida (garantindo `+0`), enquanto valores grosseiramente inválidos (como `-999`) são convertidos em ausência explícita (`null`/`NaN` ou `-1` em WMO) com alerta `warning` deduplicado ao Sentry — preservando integralmente os valores brutos originais no Data Lake privado (`aresta-clima-historico`). Antes de qualquer `PutObject` no R2 público, a guarda pré-publicação valida as mesmas invariantes Fail-Fast exigidas pelo app, bloqueando artefatos corrompidos antes que cheguem à borda.
5. **Data Lake histórico privado no Cloudflare R2 (`aresta-clima-historico`)**:
   - Acumulação diária em `buffer_historico_clima_diario` (horizontes máximos dos 8 modelos, confirmação transacional de ponteiros pós-acumulação e curto-circuito anti-TOAST na RPC SQL) e fechamento imutável em streaming `.json.gz` (`v1/previsoes/...` com `weathernext_completo` e `v1/observacoes/...` com `pardig_completo`, `versao_schema: 1`) a partir das `08:00 UTC` (quando PARDIG `23:45Z` e as 24 rodadas do WeatherNext 3 estiverem presentes, com pré-checagem pelos ponteiros) ou teto rígido das `12:00 UTC`, com retenção de até 7 dias em caso de falha do R2. Fechamentos incompletos às `12:00 UTC` registram `parcial` exclusivamente em `arquivamento_r2_historico` (preservando a saúde da coleta ao vivo de `pardig` e `weathernext_3`) e emitem alerta `warning` dedicado ao Sentry (`fingerprint: ["datalake-r2-fechamento-incompleto", fonte]`) com diagnóstico detalhado (`N/24` + faixas de horas ausentes no WeatherNext 3; `N/96` + último quadro no PARDIG).
6. **Observabilidade e Snapshots Estáticos**:
   - Snapshots quase estáticos do Supabase (`snapshots_altimetria_picos` e `snapshots_malha_viaria_picos`) são verificados uma vez a cada `24 h`, imediatamente ao detectar mudança no catálogo de picos (`hashCatalogoPicos`) ou no tick seguinte após falha, com `1` retry curto em falhas transitórias PostgREST (timeout/rede/429/5xx) e alerta ao Sentry exigindo `2` falhas consecutivas.
   - Check-ins de Sentry Crons (`in_progress` → `ok`/`error`, com retry exponencial curto em `429`/`5xx`/rede), alertas deduplicados por transição de saúde (`reportarTransicoesSaudeSentry`, ignorando ticks pulados por backoff), guarda preventiva de wall-clock e CPU (`Deno.cpuUsage()` em `1.400 ms`), listener `beforeunload` e auditoria leve de infraestrutura (`auditar_saude_infra_clima` para `net._http_response` `>= 400`/timeout, `cron.job_run_details` `failed` e `pg_database_size >= 400 MB`).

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
| `R2_BUCKET_HISTORICO` | Não | `aresta-clima-historico` | Bucket privado do Data Lake `.json.gz` |
| `SENTRY_DSN` | Recomendada | — | DSN para erros, saúde de fontes e Sentry Crons |
| `SENTRY_ENVIRONMENT` | Não | `producao` | Ambiente reportado ao Sentry |
| `SENTRY_CRONS_MONITOR_SLUG` | Não | `atualizar-dados-dinamicos` | Slug do monitor no Sentry Crons |
| `NASA_FIRMS_MAP_KEY` | Não | — | Chave NASA FIRMS VIIRS (sem ela usa INPE diretamente) |
| `OPEN_METEO_PROXY_URL` | Não | — | URL do proxy reverso dedicado na VM GCP (fallback direto ao `api.open-meteo.com` se falhar) |
| `OPEN_METEO_PROXY_TOKEN` | Não | — | Token Bearer enviado ao proxy dedicado na VM GCP |
| `GCP_WEATHERNEXT_SA_JSON` | Não (isolado) | — | JSON da chave da Service Account GCP (`aresta-clima`) para consultas BigQuery do WeatherNext 3 (`PEA-0035`) |
| `GCP_WEATHERNEXT_PROJECT_ID` | Não | `app-escalada-croquis` | Projeto GCP que executa os jobs BigQuery do WeatherNext 3 |
| `GCP_WEATHERNEXT_DATASET` | Não | `weathernext_3` | Linked dataset Analytics Hub do WeatherNext 3 no BigQuery |
| `ARESTA_SERVING_INDICE_URL` | Não | `https://serving.arestaclimb.com/v4/indice.binarypb` | Catálogo oficial de coordenadas dos picos |
