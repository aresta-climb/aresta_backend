# Edge Function `atualizar-dados-dinamicos` (`PEA-0015` + `PEA-0017` + `PEA-0035` + `PEA-0037` + `PEA-0040` + `PMA-0068`)

Orquestrador declarativo de 10 minutos dos sinais em tempo real, alertas oficiais, camada comunitária aberta ODbL 1.0 e composição dual do índice público (`v1/indice.{binarypb,yaml}` e `v1/sem_wn3/indice.binarypb`) do ecossistema Aresta Climb, agendado via `pg_cron` (`3-59/10 * * * *`).

## Responsabilidades

1. **Medições em tempo real (`MEDICAO_TEMPO_REAL`) e Alertas Oficiais (`ALERTA_OFICIAL`)**:
   - `cemaden` (`9 min`): coleta nacional em todas as **27 UFs brasileiras** (`UFS_BRASIL_27`) preservando os **9 acumulados** (`mm_10m`, `acc_1h..acc_96h`, `null` para ausências), cache de 24 h (`public.cache_cadastro_cemaden`), snapshot diário do cadastro em `v2/observacoes/cemaden_cadastro/`, suporte ao Cloudflare Worker `aresta-cemaden-proxy` e fechamento diário em `historico_chuva_picos` (`PEA-0015`).
   - `rainviewer` (`9 min`): mosaico Doppler `z=7` + máscara `z=5` com pré-filtragem espacial de estações CEMADEN, vetor de deslocamento e amostragem pontual para `pontos_calibracao_privados` (`v2/calibracao/observacoes/tempo_real/`).
   - `nasa_firms_inpe` (`58 min`): focos de incêndio orbitais preservando `confianca` e gravando `bolhas_incendio_resumo: null` no Data Lake v2 fora do ciclo ou em falha.
   - `inmet_avisos` (`28 min`): cruzamento geométrico GeoJSON por pico, alertas embutidos diretamente em `ResumoDinamicoPico.alertas_inmet` no índice global e gravação deduplicada por `hash_avisos` em `v2/observacoes/inmet_avisos/`.
   - *(Nota `PMA-0068`: todos os coletores de previsão multimodelo — Open-Meteo S3/Ensemble, MET Norway, WeatherNext 3 GCS Zarr v3 — e satélite PARDIG-NRT / MERGE / IMERG / GLM residem exclusivamente no repositório `aresta_pipelines`, eliminando chamadas NWP e leitura de `estado_celulas_clima` desta Edge Function.)*
2. **Composição Dual com Consenso Climático ONNX (`PMA-0068`)**:
   - Lê via AWS SigV4 (`GetObject` sem cache CDN) os manifestos `v2/meta/estado_consenso.binarypb` (`com_wn3`) e `v2/meta/estado_consenso_sem_wn3.binarypb` (`sem_wn3`) produzidos atomicamente pelo `aresta_pipelines`.
   - Compõe e publica `v1/indice.binarypb`, `v1/indice.yaml` e `v1/sem_wn3/indice.binarypb` (`Cache-Control: public, max-age=60, stale-while-revalidate=300`), aplicando barreira defensiva contra vazamento de `weathernext_3` em `sem_wn3`, aceitando `NaN` IEEE-754 legítimo em campos noturnos/ausentes e preservando intacto o índice na borda em erro ou `HTTP 404` pós-bootstrap.
3. **Camada Comunitária Aberta ODbL 1.0 e `/LICENCA.txt` (`PEA-0037` + `PMA-0068`)**:
   - Mantém `/LICENCA.txt` com todas as fontes meteorológicas e observacionais do consenso derivado (PMA-0068 Anexo §1.3) e publica/remove `v1/picos/{pico_id}/comunidade.{binarypb,yaml}` sob ODbL 1.0.
   - Limpa `picos_comunidade_pendentes` somente após **ambos** os índices (`v1/indice.binarypb` e `v1/sem_wn3/indice.binarypb`) e `estado_orquestrador_clima` confirmarem persistência.
4. **Data Lake Histórico Privado v2 e Catálogos (`aresta-clima-historico`)**:
   - Mantém gravação de `v2/observacoes/{tempo_real,inmet_avisos,cemaden_cadastro}/`, `v2/calibracao/observacoes/tempo_real/`, `v2/catalogo/` e `v2/calibracao/catalogo/` (usando `GRADES_CATALOGO_DATALAKE_V2` em memória para preservar `celulas_por_fonte` e `escopo_por_fonte` nas camadas `hot`/`cold`).
   - Em erro de leitura de `pontos_calibracao_privados` (ou 0 pontos ativos), todas as escritas sob `v2/calibracao/*` são suprimidas preservando hashes anteriores.
5. **Observabilidade e Snapshots Estáticos**:
   - Snapshots estáticos (`snapshots_altimetria_picos` e `snapshots_malha_viaria_picos`) verificados a cada `24 h`, em mudança de catálogo ou após falha.
   - Telemetria histórica para o Painel Aresta (`POST /api/v1/painel/ingestao/saude-clima`) contendo as 4 fontes da Edge Function mais apenas os pilares NWP presentes em `EstadoConsensoClima.saude_fontes`.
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
| `CEMADEN_PROXY_URL` | Não | — | URL base do Cloudflare Worker `aresta-cemaden-proxy` |
| `CEMADEN_PROXY_TOKEN` | Não | — | Token Bearer enviado ao Cloudflare Worker `aresta-cemaden-proxy` |
| `CEMADEN_PROXY_CF_ACCESS_CLIENT_ID` | Não | — | Client ID do Service Token Cloudflare Access Zero Trust |
| `CEMADEN_PROXY_CF_ACCESS_CLIENT_SECRET` | Não | — | Client Secret do Service Token Cloudflare Access Zero Trust |
| `PAINEL_INGESTAO_CLIMA_TOKEN` | Não | — | Segredo Bearer de máquina para gravar o tick histórico em `POST /api/v1/painel/ingestao/saude-clima` (`PEA-0044`) |
| `PAINEL_INGESTAO_URL` | Não | `https://painel.arestaclimb.com` | URL base do endpoint de ingestão do Painel Aresta (`PEA-0044`) |
| `ARESTA_SERVING_INDICE_URL` | Não | `https://serving.arestaclimb.com/v4/indice.binarypb` | Catálogo oficial de coordenadas dos picos |
