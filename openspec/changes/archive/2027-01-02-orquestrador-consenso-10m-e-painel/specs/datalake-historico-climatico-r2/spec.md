## ADDED Requirements

### Requirement: Gravação direta de micro-arquivos v2 de tempo real, alertas, cadastros e catálogos no R2 privado
O sistema SHALL gravar imediatamente micro-arquivos `.json.gz` imutáveis (`versao_schema: 2`) de tempo real, radar de calibração, avisos INMET, cadastro CEMADEN e catálogos diários (com `celulas_por_fonte` e `escopo_por_fonte` deduplicados via `grade_celulas_clima.ts` para preservar as camadas `hot`/`cold` do Painel), com isolamento estrito de `v2/calibracao/*` e deduplicação por hash sem timestamps voláteis.

#### Scenario: Gravação de micro-arquivo de tempo real sem falso zero de incêndios nem falso 27/27 CEMADEN
- **WHEN** o tick de 10 minutos grava `MicroArquivoTempoRealR2` (com fontes ativas, parciais ou puladas por backoff/falha)
- **THEN** `bolhas_incendio_resumo` SHALL ser preenchido apenas quando `nasa_firms_inpe` mediu com sucesso (estritamente `null` fora de coleta/falha), `cemaden_nacional.ufs_falhas` SHALL listar as siglas de 2 letras falhas/abortadas (ou todas as 27 UFs em backoff/falha total), e `radar_por_pico` SHALL ser `{}` (omitindo `MicroArquivoRadarCalibracaoR2`) quando `rainviewer` falhar totalmente ou estiver em backoff

#### Scenario: Catálogos diários v2 preservam celulas_por_fonte e escopo_por_fonte sem coletar previsões na Edge Function
- **WHEN** a Edge Function grava `catalogo_picos_AAAA-MM-DD.json.gz` e `catalogo_calibracao_AAAA-MM-DD.json.gz` na virada do dia UTC ou em mudança de pontos
- **THEN** o sistema SHALL deduplicar picos públicos e pontos privados de calibração sobre o mapa estático de grades `v2` (`0.09°`, `0.10°`, `0.125°`, `0.15°`, `0.25°`), populando `celulas_por_fonte` e `escopo_por_fonte` (`"publico"` vs `"calibracao"`) sem vazar coordenadas privadas em `v2/catalogo/`

#### Scenario: Erro transitório na leitura de pontos_calibracao_privados preserva catalogo_calibracao do dia
- **WHEN** a consulta a `pontos_calibracao_privados` falha por erro HTTP ou timeout
- **THEN** o orquestrador SHALL reportar o erro ao Sentry, SHALL suprimir todas as escritas sob `v2/calibracao/*` (jamais sobrescrevendo `catalogo_calibracao_{data}.json.gz` com `pontos: []`), SHALL preservar `ultimo_hash_catalogo_calibracao_v2` e prosseguir normalmente com o pipeline público

#### Scenario: Avisos INMET e catálogos diários evitam escritas redundantes apesar de timestamps do tick
- **WHEN** os avisos INMET ativos ou a lista ordenada de pontos do catálogo permanecem semanticamente inalterados entre ticks (variando apenas `coletado_em` ou `gerado_em`)
- **THEN** o cálculo determinístico de `hash_avisos` e `hash_catalogo_*` (excluindo timestamps voláteis) SHALL produzir o mesmo digest SHA-256 e suprimir nova escrita no R2 privado até mudança real de conteúdo ou virada de dia UTC

## REMOVED Requirements

### Requirement: Estado quente granular por célula no Postgres livre de pontos privados e WeatherNext 3
**Reason**: Com a migração de todos os modelos de previsão numérica e de IA para `aresta_pipelines` pela PMA-0068, a Edge Function `atualizar-dados-dinamicos` deixa de ler, gravar ou limpar células em `public.estado_celulas_clima` (a tabela permanece sob RLS estrito no PostgreSQL sem remoção destrutiva nesta fatia).
**Migration**: Remover as chamadas `lerEstadoCelulasClimaSupabase`, `upsertEstadoCelulasClimaSupabase` e `limparCelulasOrfasClimaSupabase` da Edge Function, preservando o teste de RLS/migrations no smoke Docker.

### Requirement: Gravação direta de micro-arquivos imutáveis v2 em gzip no R2 privado
**Reason**: A gravação de `v2/previsoes/*` (incluindo `weathernext_3`) e `v2/observacoes/pardig/*` foi integralmente migrada para `aresta_pipelines` pela PMA-0068.
**Migration**: Consolidado em `Gravação direta de micro-arquivos v2 de tempo real, alertas, cadastros e catálogos no R2 privado`.

### Requirement: Segregação estrita de privacidade entre v2/previsoes e v2/calibracao e catálogos diários
**Reason**: A segregação de células de previsão em grade foi migrada para `aresta_pipelines` pela PMA-0068; na Edge Function permanecem radar de calibração e catálogos diários com `celulas_por_fonte`/`escopo_por_fonte`.
**Migration**: Consolidado em `Gravação direta de micro-arquivos v2 de tempo real, alertas, cadastros e catálogos no R2 privado`.

### Requirement: Confirmação transacional de ponteiros e deduplicação por hash no Data Lake v2
**Reason**: Os ponteiros `ultimo_quadro_pardig_utc` e `ultimo_init_weathernext_utc` foram migrados para o estado rolante de `aresta_pipelines` pela PMA-0068.
**Migration**: A deduplicação determinística por hash de avisos INMET e catálogos diários foi consolidada em `Gravação direta de micro-arquivos v2 de tempo real, alertas, cadastros e catálogos no R2 privado`.
