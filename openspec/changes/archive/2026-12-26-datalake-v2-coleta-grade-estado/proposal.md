# Proposal — Data Lake Climático v2, Deduplicação por Grade Nativa e Estado Granular (`PEA-0040` — Fatia 1)

## Governança PEA

- **PEA Aprovada:** `PEA-0040` (*Data Lake Climático Escalável (500 Picos), Pontos Privados de Calibração e Arquivo Frio no Google Drive*, integrada em `aresta_api/peas/PEA-0040-datalake-climatico-escalavel-calibracao.md` e `aresta_api/peas/anexos/PEA-0040-anexo-tecnico.md`).
- **Contrato Canônico:** consome `aresta_api` (`openapi/clima_dinamico.yaml` `versao_schema: 2`, PR `aresta-climb/aresta_api#51`).
- **Fatiamento:** esta é a **Fatia 1 de 2** do `aresta_backend`, concentrando banco de dados (migrations SQL + backfill atômico + RLS + RPCs), deduplicação por grade nativa, upgrade ECMWF IFS (`9 km`), ajuste de altitude SRTM, estado quente granular, rede nacional CEMADEN (27 UFs) e gravação direta de micro-arquivos `v2/` no R2 Privado. A camada fria no Google Drive, a sincronização diária do INMET e o script de migração *one-off* `v1 -> v2` compõem a **Fatia 2** em PR dedicado.

## Why

O desenho `v1` da `PEA-0017`/`PEA-0035` concatenava todas as rodadas do dia em uma única célula JSONB (`buffer_historico_clima_diario`) e mantinha as séries de todos os picos duplicadas dentro de `estado_orquestrador_clima.estado_picos`, provocando estouro do `statement_timeout = 8s` (TOAST JSONB O(N²)) já com 32 picos e inviabilizando escalar para 500 picos sob os limites gratuitos (`256 MB` RAM / `500 MB` Postgres / `10.000` reqs/dia Open-Meteo). Além disso, o coletor descartava ~99% das estações vivas do CEMADEN no Brasil e ainda não separava pontos privados de calibração das rotas públicas.

## What Changes

- **Migrations SQL, backfill atômico e RLS estrito (`service_role`):**
  - Cria `public.estado_celulas_clima` (1 linha por par `(fonte_id, celula_id)`, lista de permissão `CHECK` das 7 fontes públicas, horizonte `120 h`) com RPCs `upsert_estado_celulas_clima` (`DISTINCT ON`) e `limpar_celulas_orfas_clima` (rejeitando lista vazia).
  - Executa backfill atômico na própria migration a partir das séries públicas já persistidas em `estado_orquestrador_clima.estado_picos` (cruzadas com `buffer_historico_clima_diario.picos_coordenadas`, `altitude_modelo_m = NULL`), removendo `series_por_fonte` de `estado_picos` e zerando `cache_met_norway_por_pico = '{}'::jsonb` sem downtime de previsões no app.
  - Cria `public.pontos_calibracao_privados` (`estacao_cemaden`, `estacao_inmet`, `residencia_camera`) com RLS fechado a `service_role`, mais script opcional `supabase/seed_pontos_calibracao_oficiais.sql` contendo apenas estações públicas oficiais com coordenadas extraídas diretamente das APIs oficiais CEMADEN/INMET (jamais endereços residenciais ou coordenadas aproximadas).
  - Preserva temporariamente `public.buffer_historico_clima_diario` (sem receber novas escritas) até a conclusão da migração *one-off* `v1 -> v2` e 48h estáveis em `v2` (etapa diferida pós-release).
- **Grade nativa por modelo e ajuste SRTM:**
  - Declara `gradeDeduplicacaoGraus` nos 8 modelos de previsão em `registro_fontes_clima.ts` (`0.09°` IFS/UKMO/MET Norway, `0.10°` WeatherNext 3, `0.125°` ICON/GFS, `0.15°` GEM, `0.25°` AIFS) e atualiza `open_meteo_ecmwf_ifs` de `ecmwf_ifs025` (`25 km`) para `ecmwf_ifs` (`9 km`, `"ECMWF IFS 9 km"`).
  - Deduplica consultas de Open-Meteo, MET Norway e WeatherNext 3 pela célula de grade (capturando `altitude_modelo_m` da API quando disponível e preservando cache `Expires`/`304`/`mesmaRodada` também para células exclusivas de calibração no MET Norway), e aplica ajuste individual SRTM (`-0,0065 °C/m`, `ponto_orvalho_c <= temp_c`) exclusivamente na montagem pública (`PrevisaoPicoDetalhada` e `IndiceDinamico`), mantendo valores brutos no Data Lake privado.
- **Estado quente granular e corte limpo do buffer monolítico:**
  - **BREAKING (interno ao orquestrador):** remove `series_por_fonte` de `EstadoPicoPersistido` (incluindo projeção limpa em `lerEstadoOrquestradorSupabase` e ajuste de tipo em `publicador_comunidade_dinamico.ts`), lendo `estado_celulas_clima` com paginação `Range` (> 1.000 linhas) e reidratação explícita de `altitude_modelo_m`/`latitude_celula`/`longitude_celula`.
  - **BREAKING (Data Lake privado `v1 -> v2`):** remove escritas em `buffer_historico_clima_diario` e o fechamento em lote `v1/`, gravando micro-arquivos `.json.gz` imutáveis diretamente sob `v2/...` no R2 Privado (sem colisão de chave em múltiplas rodadas WeatherNext 3 no mesmo tick, avanço contíguo item a item de ponteiros, hashes determinísticos sem timestamps voláteis e proteção contra sobrescrita destrutiva em erro transitório).
- **CEMADEN nacional (27 UFs), radar pontual de calibração e isolamento absoluto de privacidade:**
  - Coleta sempre todas as 27 UFs do CEMADEN com acumulados completos (`10m` a `96h`, `null` para ausências, `ufs_falhas` com siglas de 2 letras inclusive abortadas pelo circuit-breaker e `UFS_BRASIL_27` inteiro em falha total/backoff), snapshot diário completo do cadastro `311_24.json` e pré-filtragem espacial de estações antes do loop de grade em `fusao_contornos_chuva.ts` (mantendo CPU < 15 ms).
  - Amostra radar RainViewer pontualmente nos tiles necessários dos pontos privados (sem criar bolhas públicas) e isola estritamente pontos privados sob `v2/calibracao/...`, bloqueando qualquer vazamento em `estado_celulas_clima`, `saude_fontes`, `dinamico.arestaclimb.com`, `v2/previsoes/` ou `v2/catalogo/`.

## Capabilities

### New Capabilities

_(Nenhuma nova capability top-level; todas as evoluções pertencem às três capabilities canônicas existentes do pipeline climático.)_

### Modified Capabilities

- `datalake-historico-climatico-r2`: migração do Data Lake para `versao_schema: 2` com gravação imediata de micro-arquivos `.json.gz` imutáveis em `v2/...`, estado quente granular paginado em `estado_celulas_clima` com backfill atômico, cadastro privado `pontos_calibracao_privados` sob RLS estrito, fronteira rigorosa `v2/previsoes/` ↔ `v2/calibracao/` e catálogos diários com `escopo_por_fonte`.
- `orquestracao-fontes-climaticas`: deduplicação por grade nativa dos 8 modelos (`gradeDeduplicacaoGraus`), upgrade `ecmwf_ifs` (`9 km`), captura de `altitude_modelo_m`, cache MET Norway por célula cobrindo calibração, rede nacional CEMADEN completa (27 UFs com acumulados `10m..96h` + cadastro diário completo `311_24.json`), resumo compacto de focos de incêndio com `confianca` e `null` fora de coleta, e amostragem pontual de radar/PARDIG separada por escopo de calibração.
- `publicacao-dados-dinamicos-r2`: montagem de `PrevisaoPicoDetalhada` e `IndiceDinamico` a partir de `estado_celulas_clima` com correção individual SRTM por pico (`-0,0065 °C/m`, `ponto_orvalho_c <= temp_c`) e republicação ao mudar altitude SRTM, preservando 100% do formato público (`v1/indice.binarypb`, `v1/picos/{pico_id}/previsao.binarypb`) e reforçando a barreira anti-vazamento contra pontos privados (inclusive em `saude_fontes`).

## Impact

- `aresta_api` (submódulo): atualizado para `cab31b4` (PR `aresta-climb/aresta_api#51`).
- `supabase/migrations/`: nova migration `20261226000000_datalake_v2_estado_celulas_e_calibracao.sql` (+ script de seed opcional `supabase/seed_pontos_calibracao_oficiais.sql` contendo apenas estações oficiais com coordenadas reais extraídas das APIs CEMADEN/INMET).
- `supabase/functions/atualizar-dados-dinamicos/`: novo módulo `grade_celulas_clima.ts` + refatoração de `registro_fontes_clima.ts`, `cliente_estado_orquestrador.ts`, `publicador_comunidade_dinamico.ts` (remoção estrita de `series_por_fonte: {}` em literal de tipo), `coletor_previsao_open_meteo.ts`, `coletor_previsao_met_norway.ts`, `coletor_previsao_weathernext.ts`, `filtro_paises_restritos.ts`, `pluviometros_cemaden.ts`, `radar_chuva_rainviewer.ts`, `fusao_contornos_chuva.ts`, `incendios_satelite.ts`, `coletor_pardig_zarr.ts`, `montador_dinamico_protobuf.ts`, `arquivador_datalake_r2.ts`, `index.ts`, `README.md` e respectivas suítes `_test.ts`.
- `supabase/tests/smoke_exclusao_conta_docker_test.ts`: validação das novas tabelas/RLS/RPCs e backfill SQL sob `supabase start` real.
