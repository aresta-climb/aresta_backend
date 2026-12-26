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

### Requirement: Estado quente granular por célula no Postgres livre de pontos privados e WeatherNext 3
O sistema SHALL ler `public.estado_celulas_clima` com paginação determinística `Range` (> 1.000 linhas) reidratando `altitude_modelo_m`/`latitude_celula`/`longitude_celula`, persistir apenas células públicas de `120 h` via `upsert_estado_celulas_clima` (`DISTINCT ON`), limpar células órfãs via `limpar_celulas_orfas_clima` nas 7 fontes quando o catálogo mudar e manter `estado_picos` leve sem `series_por_fonte`.

#### Scenario: Upsert granular de 1 fonte por tick e paginação completa acima de 1.000 linhas
- **WHEN** o orquestrador lê `estado_celulas_clima` contendo mais de `1.000` linhas (escala de 500 picos) e coleta uma fonte pública para células públicas e células exclusivas de calibração
- **THEN** a leitura SHALL paginar todos os blocos via `Range` (`order=fonte_id.asc,celula_id.asc`) reidratando `altitude_modelo_m` das colunas SQL, o upsert SHALL persistir apenas células públicas (excluindo calibração exclusiva e `weathernext_3`), e `estado_orquestrador_clima.estado_picos` SHALL ser salvo sem `series_por_fonte`

#### Scenario: Limpeza automática de células órfãs após remoção de pico
- **WHEN** o catálogo de picos muda (`hashCatalogoPicos` alterado) deixando células sem nenhum pico público associado
- **THEN** o orquestrador SHALL invocar `limpar_celulas_orfas_clima` para cada uma das 7 fontes públicas passando apenas as células ativas daquela fonte (rejeitando lista vazia em SQL)

### Requirement: Gravação direta de micro-arquivos imutáveis v2 em gzip no R2 privado
O sistema SHALL gravar imediatamente micro-arquivos `.json.gz` imutáveis (`versao_schema: 2`) no bucket privado `aresta-clima-historico` sem escrever em `buffer_historico_clima_diario`, usando chaves sem colisão (`weathernext_3` por `rodada_modelo_utc`, abertos por `coletado_em`, `pardig` por `quadro_utc` sem segundos) e preservando `ufs_falhas = UFS_BRASIL_27` e `radar_por_pico = {}` em falha/backoff.

#### Scenario: Gravação imediata de duas rodadas WeatherNext 3 no mesmo tick sem colisão de chave
- **WHEN** o coletor `weathernext_3` retorna 2 rodadas distintas (`00:00Z` e `01:00Z`) no mesmo tick com o mesmo `coletado_em`
- **THEN** o sistema SHALL derivar `data_utc` e `{AAAAMMDDTHHMMSSZ}` da chave R2 a partir de `rodada_modelo_utc` de cada rodada, gravando dois micro-arquivos distintos sem sobrescrever a 1ª rodada pela 2ª

#### Scenario: Gravação de micro-arquivo de tempo real sem falso zero de incêndios nem falso 27/27 CEMADEN
- **WHEN** o tick de 10 minutos grava `MicroArquivoTempoRealR2` (com fontes ativas, parciais ou puladas por backoff/falha)
- **THEN** `bolhas_incendio_resumo` SHALL ser preenchido apenas quando `nasa_firms_inpe` mediu com sucesso (estritamente `null` fora de coleta/falha), `cemaden_nacional.ufs_falhas` SHALL listar as siglas de 2 letras falhas/abortadas (ou todas as 27 UFs em backoff/falha total), e `radar_por_pico` SHALL ser `{}` (omitindo `MicroArquivoRadarCalibracaoR2`) quando `rainviewer` falhar totalmente ou estiver em backoff

### Requirement: Segregação estrita de privacidade entre v2/previsoes e v2/calibracao e catálogos diários
O sistema SHALL isolar sob `v2/calibracao/` células exclusivas de pontos privados (`v2/calibracao/previsoes/`, omitido se vazio), radar privado, PARDIG privado e catálogo privado com `escopo_por_fonte`, sem duplicar células compartilhadas e suprimindo escritas em `v2/calibracao/*` em caso de falha de leitura de `pontos_calibracao_privados`.

#### Scenario: Ponto privado com célula compartilhada em grade larga e exclusiva em grade fina
- **WHEN** um ponto de `pontos_calibracao_privados` compartilha célula com um pico público no `open_meteo_ecmwf_aifs` (`0.25°`) mas cai em célula exclusiva no `open_meteo_ecmwf_ifs` (`0.09°`)
- **THEN** o sistema SHALL gravar a célula `0.25°` apenas em `v2/previsoes/`, SHALL gravar a célula `0.09°` apenas em `v2/calibracao/previsoes/`, e SHALL emitir `catalogo_calibracao_AAAA-MM-DD.json.gz` com `escopo_por_fonte: { open_meteo_ecmwf_aifs: "publico", open_meteo_ecmwf_ifs: "calibracao" }` sem vazar coordenadas privadas em `v2/previsoes/` ou `v2/catalogo/`

#### Scenario: Erro transitório na leitura de pontos_calibracao_privados preserva catalogo_calibracao do dia
- **WHEN** a consulta a `pontos_calibracao_privados` falha por erro HTTP ou timeout
- **THEN** o orquestrador SHALL reportar o erro ao Sentry, SHALL suprimir todas as escritas sob `v2/calibracao/*` (jamais sobrescrevendo `catalogo_calibracao_{data}.json.gz` com `pontos: []`), SHALL preservar `ultimo_hash_catalogo_calibracao_v2` e prosseguir normalmente com o pipeline público

### Requirement: Confirmação transacional de ponteiros e deduplicação por hash no Data Lake v2
O sistema SHALL avançar `ultimo_quadro_pardig_utc` e `ultimo_init_weathernext_utc` contiguamente item a item somente após `HTTP 200` nos uploads do item (público + calibração), calcular hashes de deduplicação de avisos INMET e catálogos excluindo timestamps voláteis (`coletado_em`, `gerado_em`, `data_utc`) e reportar falhas de upload ao Sentry.

#### Scenario: Falha no 2º item PARDIG ou WeatherNext preserva avanço do 1º item confirmado sem perder o 2º
- **WHEN** o orquestrador grava 2 quadros PARDIG ou 2 rodadas WeatherNext 3 no mesmo tick e o upload do 1º item confirma `HTTP 200` enquanto o 2º falha no R2 privado
- **THEN** o sistema SHALL avançar o ponteiro apenas até o 1º item confirmado (evitando re-faturamento BigQuery), SHALL interromper o avanço antes do 2º item, registrar falha em `arquivamento_r2_historico` e reportar ao Sentry para retentativa automática do 2º item

#### Scenario: Avisos INMET e catálogos diários evitam escritas redundantes apesar de timestamps do tick
- **WHEN** os avisos INMET ativos ou a lista ordenada de pontos do catálogo permanecem semanticamente inalterados entre ticks (variando apenas `coletado_em` ou `gerado_em`)
- **THEN** o cálculo determinístico de `hash_avisos` e `hash_catalogo_*` (excluindo timestamps voláteis) SHALL produzir o mesmo digest SHA-256 e suprimir nova escrita no R2 privado até mudança real de conteúdo ou virada de dia UTC

### Requirement: Camada permanente de metadados e índices frios sob v2/meta protegida contra expurgo
O sistema SHALL manter sob `v2/meta/` no bucket privado `aresta-clima-historico` o catálogo leve de índices frios (`v2/meta/indices_frio/ano=AAAA/mes=MM/indice_AAAA-MM-DD.json` seguindo `IndiceTarArquivoFrio`) e o estado de controle (`v2/meta/estado_arquivamento_frio.json` seguindo `EstadoArquivamentoFrioR2`), sempre excluídos do empacotamento e do expurgo da janela quente de 14 dias.

#### Scenario: Preservação permanente de v2/meta durante arquivamento D-14 e sincronização INMET
- **WHEN** o arquivador D-14 ou o sincronizador INMET lê e atualiza `v2/meta/estado_arquivamento_frio.json` e publica `v2/meta/indices_frio/ano=AAAA/mes=MM/indice_AAAA-MM-DD.json`
- **THEN** nenhum objeto sob `v2/meta/` SHALL ser incluído nos pacotes `.tar` nem excluído pela rotina de expurgo de 14 dias, e cada rotina SHALL preservar intactos os campos de controle mantidos pela outra rotina em `estado_arquivamento_frio.json`
