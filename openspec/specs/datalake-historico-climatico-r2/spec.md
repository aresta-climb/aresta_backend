# datalake-historico-climatico-r2 Specification

## Purpose

Persiste o estado privado do orquestrador (`estado_orquestrador_clima`), o estado quente granular por célula dos 7 modelos públicos (`estado_celulas_clima`) e o cadastro privado de pontos de calibração (`pontos_calibracao_privados`) no Supabase com isolamento RLS estrito, e grava diretamente micro-arquivos `.json.gz` imutáveis (`versao_schema: 2`) no bucket privado Cloudflare R2 (`aresta-clima-historico`) com segregação de privacidade (`v2/previsoes/` vs. `v2/calibracao/`), confirmação contígua item a item de ponteiros e deduplicação determinística por hash.

## Requirements

### Requirement: Tabelas privadas de estado no Supabase sob RLS estrito sem buffer legado
O sistema SHALL manter sob RLS exclusivo de `service_role` as tabelas `public.estado_orquestrador_clima`, `public.estado_celulas_clima` (7 fontes públicas, backfill atômico de `estado_picos`) e `public.pontos_calibracao_privados`, removendo fisicamente a tabela legada `public.buffer_historico_clima_diario` e suas RPCs (`acumular_buffer_historico_clima_diario` e `remover_buffer_historico_clima_diario`).

#### Scenario: Isolamento total das tabelas privadas de clima e ausência do legado v1
- **WHEN** todas as migrações SQL são aplicadas ao banco PostgreSQL do Supabase
- **THEN** `estado_orquestrador_clima`, `estado_celulas_clima`, `pontos_calibracao_privados` e suas RPCs transacionais (`upsert_estado_celulas_clima` e `limpar_celulas_orfas_clima`, rejeitando lista vazia) SHALL ser acessíveis exclusivamente por `service_role`, impedindo leitura ou escrita por `anon` e `authenticated`, e `buffer_historico_clima_diario` bem como as RPCs `acumular_buffer_historico_clima_diario` e `remover_buffer_historico_clima_diario` SHALL não existir mais no schema `public`

#### Scenario: Backfill atômico na migration preserva 100% dos 7 modelos públicos sem downtime
- **WHEN** a migração SQL executa sobre um banco já operacional contendo `estado_orquestrador_clima.estado_picos[*].series_por_fonte` e `buffer_historico_clima_diario.picos_coordenadas`
- **THEN** a migration SHALL popular `estado_celulas_clima` com as séries públicas existentes usando a grade nativa de cada fonte (`altitude_modelo_m = NULL`, excluindo `weathernext_3`), SHALL remover `series_por_fonte` de `estado_picos` e SHALL zerar `cache_met_norway_por_pico = '{}'::jsonb` na mesma transação

#### Scenario: Proibição de endereços residenciais e coordenadas inventadas em migrations ou seeds versionados
- **WHEN** scripts de migração ou *seed* opcionais são versionados no repositório
- **THEN** nenhum registro com `tipo = 'residencia_camera'` SHALL constar em arquivos Git e toda estação oficial de *seed* SHALL usar coordenadas extraídas diretamente dos catálogos oficiais CEMADEN/INMET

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

### Requirement: Camada permanente de metadados e índices frios sob v2/meta protegida contra expurgo
O sistema SHALL manter sob `v2/meta/` no bucket privado `aresta-clima-historico` o catálogo leve de índices frios (`v2/meta/indices_frio/ano=AAAA/mes=MM/indice_AAAA-MM-DD.json` seguindo `IndiceTarArquivoFrio`) e o estado de controle (`v2/meta/estado_arquivamento_frio.json` seguindo `EstadoArquivamentoFrioR2`), sempre excluídos do empacotamento e do expurgo da janela quente de 14 dias.

#### Scenario: Preservação permanente de v2/meta durante arquivamento D-14 e sincronização INMET
- **WHEN** o arquivador D-14 ou o sincronizador INMET lê e atualiza `v2/meta/estado_arquivamento_frio.json` e publica `v2/meta/indices_frio/ano=AAAA/mes=MM/indice_AAAA-MM-DD.json`
- **THEN** nenhum objeto sob `v2/meta/` SHALL ser incluído nos pacotes `.tar` nem excluído pela rotina de expurgo de 14 dias, e cada rotina SHALL preservar intactos os campos de controle mantidos pela outra rotina em `estado_arquivamento_frio.json`
