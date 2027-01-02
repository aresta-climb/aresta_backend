## ADDED Requirements

### Requirement: Leitura assinada (GetObject SigV4) no Cloudflare R2 e decodificação Fail-Fast de EstadoConsensoClima
O `PublicadorR2SigV4` e o `PublicadorR2Fake` SHALL implementar `baixarObjeto` via `GET` S3 assinado com AWS Signature Version 4 (RFC 3986 e `AbortSignal.timeout`), retornando `null` em `HTTP 404` e falhando Fail-Fast nos demais erros HTTP; o leitor de consenso SHALL decodificar `v2/meta/estado_consenso.binarypb` e `v2/meta/estado_consenso_sem_wn3.binarypb` validando invariantes de contrato e variante.

#### Scenario: GetObject SigV4 retorna bytes em 200, null em 404 e falha Fail-Fast em 500
- **WHEN** `baixarObjeto` envia `GET` assinado ao Cloudflare R2 recebendo `HTTP 200`, `HTTP 404` ou `HTTP 500`
- **THEN** o cliente SHALL retornar `{ corpo, statusHttp, etag }` em `200`, retornar `null` em `404` e lançar erro Fail-Fast em `500` (ou timeout)

#### Scenario: Leitor de EstadoConsensoClima rejeita variante trocada, shard duplicado ou caminho inválido
- **WHEN** `v2/meta/estado_consenso.binarypb` ou `v2/meta/estado_consenso_sem_wn3.binarypb` possui `inclui_weathernext_3` divergente da variante solicitada, `gerado_em`/`data_inicial_local` inválido, `shard_id` duplicado, `caminho_relativo_versionado` fora do padrão `s([0-9]{2,})\.binarypb\?v=[0-9a-f]{64}` do prefixo da variante ou número de arquivo divergente de `shard_id`
- **THEN** o leitor SHALL lançar erro Fail-Fast antes de permitir a composição do índice público correspondente

### Requirement: Composição dual do índice dinâmico global com consenso ONNX, alertas INMET e espelho sem WeatherNext 3
O sistema SHALL montar e publicar `v1/indice.binarypb` (`+ v1/indice.yaml`) e `v1/sem_wn3/indice.binarypb` com `Cache-Control: public, max-age=60, stale-while-revalidate=300`, unindo tempo real `10 min`, `alertas_inmet`, `COMUNIDADE` e `EstadoConsensoClima`, exigindo publicação de ambos antes de limpar a fila comunitária e preservando a borda em falha ou `404` pós-bootstrap.

#### Scenario: Publicação simultânea de v1/indice e v1/sem_wn3/indice com 2.000 picos de consenso e alertas INMET
- **WHEN** `v2/meta/estado_consenso.binarypb` e `v2/meta/estado_consenso_sem_wn3.binarypb` estão disponíveis no R2 contendo resumos de consenso e shards versionados
- **THEN** o orquestrador SHALL publicar `v1/indice.binarypb`, `v1/indice.yaml` e `v1/sem_wn3/indice.binarypb` com `Cache-Control: public, max-age=60, stale-while-revalidate=300`, embutindo `consenso_gerado_em`, `consenso_data_inicial_local`, `consenso_degradado`, `shards_consenso`, `consensos_picos` e `saude_fontes` de cada variante, incluindo `alertas_inmet` diretamente em `resumos_picos`, omitindo `weathernext_3` de `v1/sem_wn3/indice.binarypb` e limpando `picos_comunidade_pendentes` somente após ambos os índices serem publicados com sucesso

#### Scenario: Bootstrap inicial (404) versus erro de leitura ou 404 pós-bootstrap preserva borda
- **WHEN** a leitura de `v2/meta/estado_consenso.binarypb` ou `v2/meta/estado_consenso_sem_wn3.binarypb` retorna `null` (`HTTP 404`) em bootstrap inicial sem consenso anterior, ou retorna `null`/lança erro após o consenso já ter sido observado anteriormente
- **THEN** em bootstrap inicial (`404` sem `ultimo_consenso*_gerado_em` persistido) o orquestrador SHALL publicar o índice correspondente com campos de consenso vazios (`shards_consenso: []`, `consensos_picos: []`) preservando tempo real e comunidade sem jamais copiar `com_wn3` para `sem_wn3`
- **AND** em erro de leitura/corrupção ou `404` pós-bootstrap SHALL reportar ao Sentry e preservar intacto o índice anteriormente publicado daquela variante sem sobrescrevê-lo com consenso vazio

### Requirement: Isolamento estrito de pontos privados e de WeatherNext 3 nos índices públicos
O sistema SHALL garantir que nenhum ponto privado de `pontos_calibracao_privados` (incluindo `residencia_camera`) entre em `v1/indice.{binarypb,yaml}`, `v1/sem_wn3/indice.binarypb` ou `saude_fontes`, e que nenhum shard ou referência de `weathernext_3` vaze para `v1/sem_wn3/indice.binarypb`.

#### Scenario: Isolamento estrito de pontos privados e de WeatherNext 3 no espelho sem_wn3
- **WHEN** o orquestrador processa pontos privados de `pontos_calibracao_privados` (incluindo `residencia_camera`) para radar de calibração e compõe simultaneamente `v1/indice.binarypb` e `v1/sem_wn3/indice.binarypb`
- **THEN** coordenadas e rótulos privados SHALL permanecer restritos a `v2/calibracao/*`, e `v1/sem_wn3/indice.binarypb` SHALL conter exclusivamente shards sob `v2/consenso/sem_wn3/shards/` e `saude_fontes` sem `weathernext_3`

## MODIFIED Requirements

### Requirement: Espelhos YAML legíveis de depuração em paralelo aos binários Protobuf
O sistema SHALL publicar o espelho YAML 1.2 legível `v1/indice.yaml` (`Content-Type: text/yaml; charset=utf-8`, `Cache-Control: public, max-age=60, stale-while-revalidate=300`) junto a `v1/indice.binarypb`, traduzindo enumerações Protobuf para nomes simbólicos, ausências (`NaN`) para `null` e incluindo `alertas_inmet` e os campos de consenso ONNX.

#### Scenario: Publicação sincronizada dos espelhos YAML somente quando os binários mudam
- **WHEN** o orquestrador publica `v1/indice.binarypb` com consenso ONNX (inclusive floats `NaN` noturnos em `consensos_picos`), alertas INMET e artefatos comunitários
- **THEN** o sistema SHALL gravar `v1/indice.yaml` com `consenso_gerado_em`, `consenso_data_inicial_local`, `consenso_degradado`, `shards_consenso`, `consensos_picos`, `alertas_inmet` em `resumos_picos` e `arquivos` contendo exclusivamente `tipo: COMUNIDADE`, traduzindo todos os floats `NaN` para `null`

### Requirement: Publicação de Pacotes Comunitários ODbL 1.0 e `LICENCA.txt` no Bucket Dinâmico
O orquestrador SHALL publicar `v1/picos/{pico_id}/comunidade.binarypb` e `comunidade.yaml` (`application/yaml; charset=utf-8`, apenas para picos oficiais quando o conteúdo mudar), preservar `atualizado_em` do clima, anunciar `COMUNIDADE` no índice, remover objetos zerados ou órfãos, reportar falhas ao Sentry e publicar `LICENCA.txt` enumerando todas as fontes do consenso ONNX.

#### Scenario: Publicação paginada de pacote comunitário com fusão de alertas, delta zero e filtro de carência
- **WHEN** um pico oficial pendente possui mais de 1.000 linhas em `interacoes_comunidade` incluindo votos (`delta_grau = 0`, `TENTATIVA` ignorado), comentários, alertas ativos concorrentes na mesma categoria e contribuições em carência
- **THEN** o publicador SHALL paginar todas as linhas deterministicamente, omitir contribuições em carência/alertas encerrados/votos `TENTATIVA`, fundir alertas ativos da mesma categoria via alias, hidratar `public.perfis` em lotes, preservar `delta_grau = 0` sem nome/avatar, publicar `.binarypb` + `.yaml` (`application/yaml; charset=utf-8`) sem alterar `atualizado_em` do clima e anunciar `TipoArtefatoDinamico.COMUNIDADE` no índice global

#### Scenario: Remoção de arquivos no R2 e no índice para picos zerados ou removidos do catálogo
- **WHEN** um pico previamente publicado passa a ter zero interações visíveis (ou deixa de constar no catálogo oficial)
- **THEN** o publicador SHALL chamar `removerObjeto` para `comunidade.binarypb` e `comunidade.yaml`, limpar os checksums comunitários do pico em `estado_orquestrador_clima` e omitir `COMUNIDADE` em `v1/indice.{binarypb,yaml}`

#### Scenario: Isolamento de falha parcial por pico com observabilidade no Sentry
- **WHEN** ocorre falha de consulta ou publicação R2 em um pico específico dentro de um lote com vários picos pendentes
- **THEN** o publicador SHALL reportar o erro imediatamente ao Sentry via `relatarErroSentry`, incrementar `comunidade_falhas`, preservar os checksums anteriores e a pendência apenas daquele pico na fila, e concluir a publicação dos demais picos saudáveis

#### Scenario: Publicação do aviso bipartido `LICENCA.txt` na raiz de `dinamico.arestaclimb.com`
- **WHEN** `LICENCA.txt` ainda não foi publicado ou seu SHA-256 difere do armazenado em `cache_estado_tempo_real`
- **THEN** o orquestrador SHALL gravar `LICENCA.txt` (`text/plain; charset=utf-8`) delimitando ODbL 1.0 exclusivamente a `v1/picos/*/comunidade.*` e enumerando todas as fontes do consenso derivado (`ECMWF IFS/AIFS` via Open-Meteo, `NOAA/NCEP GFS/AIGFS/GEFS/HGEFS`, `DWD ICON/AICON`, `UKMO Global 10 km`, `MET Norway CC BY 4.0`, `Google DeepMind WeatherNext 3`, `Google DeepMind PARDIG-NRT`, `CPTEC/INPE MERGE`, `NASA GPM IMERG`, `NOAA GOES-19 GLM`, `CEMADEN`, `INMET`, `RainViewer` e `NASA FIRMS/INPE`)

### Requirement: Guarda pré-publicação Fail-Fast espelhada para artefatos públicos no R2
Antes de executar `PutObject` em `aresta-dinamico`, o sistema SHALL validar `IndiceDinamico` contra as invariantes Fail-Fast do contrato público (timestamps ISO-8601, identificadores/caminhos seguros, `COMUNIDADE`, `alertas_inmet`, `shards_consenso` consistentes e `consensos_picos` aceitando `NaN` legítimo e rejeitando `±Infinity` ou faixas violadas), bloqueando escrita em violação.

#### Scenario: Bloqueio pré-publicação de IndiceDinamico ou PrevisaoPicoDetalhada com invariante violada
- **WHEN** uma montagem de `IndiceDinamico` apresenta invariante violada (ex.: `pico_id` inseguro, `checksum_sha256` fora de `^[0-9a-f]{64}$`, `alerta_inmet_maximo == INDEFINIDO`, `AlertaOficialInmet` inválido, inconsistência de bootstrap parcial de consenso, `caminho_relativo_versionado` fora do padrão `s([0-9]{2,})\.binarypb\?v=[0-9a-f]{64}` ou número divergente de `shard_id`, `croqui_uid` duplicado, `shard_id` inexistente, `±Infinity`, probabilidade finita fora de `[0, 1]` ou chuva finita `< 0`)
- **THEN** o validador de contrato SHALL lançar erro explícito antes do `PutObject` no Cloudflare R2, preservando intactos os artefatos válidos anteriormente publicados na borda e reportando a falha ao Sentry
- **AND** quando `ResumoConsensoPicoMapa` e `ResumoDiaConsensoMapa` contiverem `NaN` IEEE-754 legítimo (como `prob_raio_25km_n2`, `temp_min_c`, `temp_max_c` após `18:00–21:00 BRT` ou chuva passada ausente), o validador SHALL aceitar o índice normalmente

## REMOVED Requirements

### Requirement: Montagem e publicação do índice dinâmico global com consenso de 5 dias e ausência explícita
**Reason**: Substituído pelo consenso ONNX calibrado em shards (`EstadoConsensoClima` / `ResumoConsensoPicoMapa` de 7 dias) e pela remoção em corte limpo de `ResumoDiaPrevisao` e `TipoArtefatoDinamico.PREVISAO` pela PMA-0068.
**Migration**: Usar o novo requisito `Composição dual do índice dinâmico global com consenso ONNX, alertas INMET e espelho sem WeatherNext 3`.

### Requirement: Barreira estrutural por lista de permissão anti-vazamento de fontes privadas no bucket dinâmico público
**Reason**: Substituído pelo requisito `Isolamento estrito de pontos privados e de WeatherNext 3 nos índices públicos` após o corte limpo dos coletores de previsão e de `estado_celulas_clima` na Edge Function pela PMA-0068.
**Migration**: Aplicar a validação de isolamento de pontos privados e a barreira `sem_wn3` descritas no novo requisito.

### Requirement: Sanitização de grandezas físicas não-negativas antes da serialização Protobuf
**Reason**: A inferência e sanitização física das séries de previsão foram migradas integralmente para `aresta_pipelines` (`consenso_producao` / ONNX) pela PMA-0068.
**Migration**: Remover `sanitizador_fisico_previsao.ts` da Edge Function; manter validação Fail-Fast das invariantes físicas de `IndiceDinamico` em `validador_contrato_dinamico.ts`.

### Requirement: Publicação imediata de previsões detalhadas condicionada a confirmação de SHA-256
**Reason**: O contrato `PrevisaoPicoDetalhada` e os arquivos `v1/picos/{pico_id}/previsao.{binarypb,yaml}` foram removidos em corte limpo pela PMA-0068 em favor dos shards de consenso `v2/consenso/shards/sXX.binarypb` publicados por `aresta_pipelines`.
**Migration**: Remover o montador/publicador de `previsao.{binarypb,yaml}` da Edge Function e servir o consenso via `shards_consenso` + `consensos_picos` em `v1/indice.binarypb`.

### Requirement: Sanitização física na fronteira pública preservando dados brutos no Data Lake
**Reason**: A Edge Function não coleta nem serializa mais séries horárias brutas de modelos de previsão; toda a sanitização física ocorre em `aresta_pipelines`.
**Migration**: Remover `sanitizador_fisico_previsao.ts` e o acumulador de anomalias físicas de previsões da Edge Function `atualizar-dados-dinamicos`.
