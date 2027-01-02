# Proposal

## Why

A **PMA-0068** (*Consenso Climático ONNX em Shards na Borda e Escala para Picos Parceiros*, aprovada e integrada na `main` de `aresta_api`, com contrato compilado em `aresta-climb/aresta_api#75`) consolidou toda a coleta de modelos numéricos/IA (`Open-Meteo`, `MET Norway`, `WeatherNext 3` via GCS Zarr v3 e `PARDIG-NRT`) e a inferência dos 5 modelos ONNX no repositório `aresta_pipelines`, publicando os manifestos `v2/meta/estado_consenso.binarypb` e `v2/meta/estado_consenso_sem_wn3.binarypb` mais os shards `v2/consenso/{,sem_wn3/}shards/sXX.binarypb` no bucket `aresta-dinamico`.

Atualmente a Edge Function `atualizar-dados-dinamicos` ainda executa coletores duplicados de previsão/PARDIG, consome CPU/cota de API desnecessariamente, monta `PrevisaoPicoDetalhada` removida em corte limpo no `dinamico.proto` e ainda não embute o consenso ONNX nem publica o espelho `v1/sem_wn3/indice.binarypb`. Além disso, o Worker `aresta-painel-api` (`cloudflare/painel-api`) ainda tenta decodificar `v1/picos/{pico_id}/previsao.binarypb` com `decodificarPrevisaoPicoDetalhada` na camada `atual` e lê saúde das fontes migradas de campos congelados em `estado_orquestrador_clima`.

Esta **Fatia 1** de `aresta_backend` realiza o corte limpo dos coletores migrados na Edge Function de 10 minutos, passa a compor `v1/indice.{binarypb,yaml}` e `v1/sem_wn3/indice.binarypb` a partir de `EstadoConsensoClima`, atualiza `/LICENCA.txt` com todas as fontes do consenso e migra a camada `atual` e a saúde climática do `painel-api` para os artefatos produzidos pelo `aresta_pipelines`. *(O failover Cloud Run no `alertas` Worker, o `monitor_saude.ts` na VM GCP e a documentação da Transform Rule ficam isolados na Fatia 2 empilhada.)*

## What Changes

- **Submódulo `aresta_api`:** atualizar o ponteiro para o commit sincronizado `aba4cc1` de `aresta-climb/aresta_api#75` (que remove `PrevisaoPicoDetalhada`/`SeriePrevisaoFonte`/`ResumoDiaPrevisao`/`TipoArtefatoDinamico.PREVISAO` e introduz `EstadoConsensoClima`, `ShardConsensoClima`, `ConsensoClimaPico`, `MetadadoShardConsenso`, `ResumoConsensoPicoMapa` e `ResumoDinamicoPico.alertas_inmet`).
- **BREAKING — Corte limpo dos coletores migrados em `supabase/functions/atualizar-dados-dinamicos/`:**
  - Remover integralmente `coletor_previsao_open_meteo.ts`, `coletor_previsao_met_norway.ts`, `coletor_pardig_zarr.ts`, `sanitizador_fisico_previsao.ts` e seus respectivos `*_test.ts`.
  - Enxugar `grade_celulas_clima.ts` removendo `aplicarAjusteAltitudeSrtmNaSerie`, mas preservando `arredondarNaGrade`, `gerarChaveCelula`, `deduplicarPontosPorGrade` e `PontoGeograficoGrade` sobre o mapa estático `GRADES_CATALOGO_DATALAKE_V2` para manter `celulas_por_fonte` e `escopo_por_fonte` íntegros nos catálogos diários `v2` (consumidos pelas camadas `hot` e `cold` do Painel).
  - Remover a publicação de `v1/picos/{pico_id}/previsao.{binarypb,yaml}`, a leitura/escrita de `estado_celulas_clima` pela Edge Function, o campo morto `checksum_sha256_previsao_publicado` em `EstadoPicoPersistido` e todas as entradas de previsão/PARDIG em `registro_fontes_clima.ts`, mantendo exclusivamente as `4` fontes de tempo real/alerta (`cemaden`, `rainviewer`, `nasa_firms_inpe`, `inmet_avisos`) e podando chaves obsoletas das fontes migradas de `estado_orquestrador_clima`.
- **Leitura assinada `GetObject` SigV4 e leitor de `EstadoConsensoClima` no R2:**
  - Estender `PublicadorR2SigV4` e `PublicadorR2Fake` (com testes espelhados 1:1) com `baixarObjeto` (`GET` AWS SigV4 + `AbortSignal.timeout`, retornando `null` em `HTTP 404` e falhando Fail-Fast em erros HTTP `!= 200/404`).
  - Criar `leitor_estado_consenso_r2.ts` (+ `_test.ts`) para ler e validar Fail-Fast `v2/meta/estado_consenso.binarypb` e `v2/meta/estado_consenso_sem_wn3.binarypb` (validando `gerado_em`, `data_inicial_local`, `inclui_weathernext_3`, `caminho_relativo_versionado` com `s([0-9]{2,})\.binarypb\?v=([0-9a-f]{64})`, unicidade de `shard_id` e correspondência numérica `Number(captura) === shard.shard_id`).
- **Composição dual de índices na borda (`v1/indice.{binarypb,yaml}` + `v1/sem_wn3/indice.binarypb`):**
  - Atualizar `montador_dinamico_protobuf.ts`, `validador_contrato_dinamico.ts`, `serializador_yaml.ts` e `index.ts` para embutir `consenso_gerado_em`, `consenso_data_inicial_local`, `consenso_degradado`, `shards_consenso`, `consensos_picos` (aceitando `NaN` IEEE-754 legítimo em floats noturnos/ausentes) e `saude_fontes` do consenso em `IndiceDinamico`, incluir `alertas_inmet` diretamente em `ResumoDinamicoPico`, manter apenas `TipoArtefatoDinamico.COMUNIDADE` em `resumos_picos[].arquivos`, publicar ambos os índices com `Cache-Control: public, max-age=60, stale-while-revalidate=300`, exigir sucesso em ambos antes de limpar `picos_comunidade_pendentes` e preservar o índice anterior na borda em erro de leitura/corrupção ou `404` pós-bootstrap (sem jamais copiar `com_wn3` para `sem_wn3`).
- **Atualização de `/LICENCA.txt` (`publicador_comunidade_dinamico.ts`):**
  - Atualizar `TEXTO_LICENCA_DINAMICO` enumerando integralmente todas as fontes do consenso derivado conforme PMA-0068 Anexo §1.3, preservando ODbL 1.0 restrito a `v1/picos/*/comunidade.*`.
- **Observabilidade e `cloudflare/painel-api`:**
  - Atualizar `emissor_saude_clima_painel.ts` para emitir sempre as `4` fontes de tempo real/alerta da Edge Function e incluir apenas os pilares efetivamente presentes em `EstadoConsensoClima.saude_fontes` (mapeados para os IDs do Painel, sem fabricar `"indisponivel"` para `pardig`/`met_norway`/`open_meteo_gem` nem durante bootstrap `404`).
  - Atualizar `cloudflare/painel-api/src/cliente_clima_epochs.ts` e `roteador_painel.ts` (e testes espelhados) para: (1) na camada `atual` com `ponto_id`, resolver o `croqui_uid` (direto ou via `v4/indice.binarypb` do `SERVING_BUCKET`), localizar seu `shard_id` em `v1/indice.binarypb`, ler `v2/consenso/shards/sXX.binarypb` e decodificar `ShardConsensoClima` retornando o `ConsensoClimaPico` correspondente; (2) em `obterSaudeClimaPainel`, consolidar os pilares NWP de `v2/meta/estado_consenso.binarypb` (`DINAMICO_BUCKET`), `pardig` e `open_meteo_gem` (e fallback dos `open_meteo_*`) de `v2/meta/estado_coleta_estendida.json` e `met_norway` de `v2/meta/cache_met_norway.json` (com precedência sobre chaves antigas em `estado_orquestrador_clima`).
- **Compatibilidade do smoke test Docker (`supabase/tests/smoke_exclusao_conta_docker_test.ts`):**
  - Desacoplar a seção 7 apenas dos helpers removidos de `cliente_estado_orquestrador.ts` (reaproveitando `gerarChaveCelula` de `grade_celulas_clima.ts`), preservando integralmente a verificação de RLS e backfill SQL no PostgreSQL Docker.

## Capabilities

### New Capabilities

*(Nenhuma nova capability autônoma nesta fatia; todas as mudanças evoluem capabilities canônicas existentes do `aresta_backend`.)*

### Modified Capabilities

- `orquestracao-fontes-climaticas`: enxuga o registro da Edge Function de 10 minutos para as 4 fontes de tempo real/alerta (`cemaden`, `rainviewer`, `nasa_firms_inpe`, `inmet_avisos`), removendo coletores de previsão/PARDIG migrados para `aresta_pipelines` e podando chaves migradas de `estado_orquestrador_clima`.
- `publicacao-dados-dinamicos-r2`: adiciona `baixarObjeto` SigV4, leitor Fail-Fast de `v2/meta/estado_consenso*.binarypb`, composição e publicação de `v1/indice.{binarypb,yaml}` + `v1/sem_wn3/indice.binarypb` (`max-age=60, stale-while-revalidate=300`) com `alertas_inmet` em `ResumoDinamicoPico`, validação de consenso aceitando `NaN` legítimo, proteção contra `404` pós-bootstrap e atualização de `/LICENCA.txt`.
- `datalake-historico-climatico-r2`: remove o uso de `estado_celulas_clima`, `v2/previsoes/*` e `v2/observacoes/pardig/*` na Edge Function de 10 minutos, preservando a gravação de tempo real, radar de calibração, avisos INMET, cadastro CEMADEN e catálogos diários `v2` com `celulas_por_fonte` e `escopo_por_fonte` intactos para as camadas `hot`/`cold`.
- `painel-analytics-clima-dados`: migra a leitura da camada `atual` de `v1/picos/{ponto_id}/previsao.binarypb` (`PrevisaoPicoDetalhada`) para `v1/indice.binarypb` + `v2/consenso/shards/sXX.binarypb` (`ShardConsensoClima`/`ConsensoClimaPico`) e integra `v2/meta/estado_consenso.binarypb`, `v2/meta/estado_coleta_estendida.json` e `v2/meta/cache_met_norway.json` na consolidação de saúde das 13 fontes do Painel.

## Impact

- **Edge Function `supabase/functions/atualizar-dados-dinamicos/`:** redução drástica de código e consumo de CPU/cota (meta `<= 40 ms` CPU para compor `2.000` picos sintéticos em `IndiceDinamico`), preservação integral do Data Lake v2 de tempo real/alertas/catálogos e da camada comunitária ODbL 1.0.
- **Cloudflare Worker `cloudflare/painel-api/`:** atualização da camada `atual` do explorador de epochs e da consolidação viva das 13 fontes climáticas, mantendo compatibilidade total com `workerd`/Miniflare e `wrangler deploy --dry-run`.
- **Smoke Test Docker (`supabase/tests/smoke_exclusao_conta_docker_test.ts`):** preservado 100% funcional contra as migrations SQL reais.
- **Conformidade:** segue integralmente `AGENTS.md` (PT-BR, TDD Red-Green-Refactor, 100% de cobertura comportamental nos módulos novos/alterados, espelhamento 1:1, zero mocks internos, Fakes testados, SPDX `MPL-2.0` e Fail-Fast + Sentry).
