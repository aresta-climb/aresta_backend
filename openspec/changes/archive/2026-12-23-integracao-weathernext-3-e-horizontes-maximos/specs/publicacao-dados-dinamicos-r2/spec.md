# Delta Specification: publicacao-dados-dinamicos-r2

## MODIFIED Requirements

### Requirement: Publicação imediata de previsões detalhadas condicionada a confirmação de SHA-256
O sistema SHALL manter `estado_picos` e `PrevisaoPicoDetalhada` recortados internamente em até `120 h` (5 dias), montar `PrevisaoPicoDetalhada` colunar UTC somente para picos alterados ou sem checksum, publicar `v1/picos/{pico_id}/previsao.binarypb` e seu espelho YAML quando o SHA-256 diferir do confirmado no R2 e atualizar `checksum_sha256_previsao_publicado` somente após `HTTP 200` confirmado.

#### Scenario: Recorte estrito em 120 h no montador e em estado_picos preservando horizonte máximo no Data Lake privado
- **WHEN** um coletor aberto (Open-Meteo ou MET Norway) retorna uma série com mais de `120 h` (ex.: `360 h`, `384 h` ou `220 h`) e variáveis adicionais de nuvens/pressão, ou uma série `> 120 h` é passada diretamente ao montador público
- **THEN** o sistema SHALL armazenar a série completa no buffer do Data Lake privado e SHALL recortar os vetores para no máximo `120 h` tanto em `estado_picos` quanto internamente no montador de `v1/picos/{pico_id}/previsao.{binarypb,yaml}`, mantendo `horizonte_horas <= 120` e consenso `D+0..D+4` inalterado

#### Scenario: Supressão de escrita R2 em ticks sem mudança real de previsão ou alerta
- **WHEN** ocorre um tick de tempo real ou uma re-coleta do INMET que mantém inalterado o conjunto de alertas de um pico já publicado
- **THEN** o sistema SHALL pular a re-serialização e o `PutObject` de `v1/picos/{pico_id}/previsao.binarypb`, mantendo `alertas_atualizados_em` e `checksum_sha256_previsao_publicado` idênticos

#### Scenario: Falha de upload de previsão preserva checksum publicado anterior para retry
- **WHEN** o `PutObject` de `v1/picos/{pico_id}/previsao.binarypb` ou do espelho `v1/picos/{pico_id}/previsao.yaml` falha com erro HTTP ou de rede
- **THEN** o sistema SHALL manter o `checksum_sha256_previsao_publicado` anterior em `estado_orquestrador_clima` e em `v1/indice.binarypb`, registrando falha em `saude_fontes` e garantindo nova tentativa automática no próximo tick

## ADDED Requirements

### Requirement: Barreira estrutural por lista de permissão anti-vazamento de fontes privadas no bucket dinâmico público
O sistema SHALL garantir por lista de permissão estrita (`exposicao === "PUBLICO_DINAMICO"` e `chave === serie.fonte_id`) que nenhuma fonte `PRIVADO_DATALAKE` (`weathernext_3`) ou não registrada seja gravada em `estado_picos`, usada no consenso `dias_previsao` de `v1/indice.{binarypb,yaml}` ou serializada em `v1/picos/{pico_id}/previsao.{binarypb,yaml}`, lançando erro Fail-Fast no montador e expondo em `saude_fontes` apenas metadado genérico sem dados climáticos.

#### Scenario: Tick com coleta bem-sucedida do WeatherNext 3 não vaza valores sentinela nos artefatos públicos
- **WHEN** o orquestrador coleta rodadas de `weathernext_3` contendo valores sentinela identificáveis no mesmo tick
- **THEN** o sistema SHALL persistir as rodadas apenas no buffer do Data Lake privado, manter `estado_picos`, `v1/picos/{pico_id}/previsao.{binarypb,yaml}` e `resumos_picos` de `v1/indice.{binarypb,yaml}` 100% livres de `weathernext_3` e dos valores sentinela, e publicar apenas `saude_fontes["weathernext_3"]` com detalhe genérico

#### Scenario: Defesa em profundidade por lista de permissão rejeita série privada, desconhecida ou com chave divergente
- **WHEN** uma série de fonte `PRIVADO_DATALAKE`, de `fonte_id` não registrado no catálogo ou com chave de mapa divergente de `serie.fonte_id` é passada ao montador de `PrevisaoPicoDetalhada` ou ao cálculo de consenso de `IndiceDinamico`
- **THEN** o sistema SHALL lançar erro explícito imediatamente impedindo a serialização ou publicação no bucket público
