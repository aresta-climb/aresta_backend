## MODIFIED Requirements

### Requirement: Publicação imediata de previsões detalhadas condicionada a confirmação de SHA-256
O sistema SHALL montar `PrevisaoPicoDetalhada` e `IndiceDinamico` a partir das séries de `120 h` em `public.estado_celulas_clima` indexadas por `(fonte_id, celula_id)`, aplicando correção individual de altitude SRTM (`-0,0065 °C/m`, `ponto_orvalho_c <= temp_c`) somente na fronteira pública, republicando `v1/picos/{pico_id}/previsao.{binarypb,yaml}` quando o SHA-256 ou a altitude SRTM mudar e mantendo `estado_picos` leve sem séries horárias.

#### Scenario: Recorte estrito em 120 h no montador e em estado_picos preservando horizonte máximo no Data Lake privado
- **WHEN** um coletor aberto (Open-Meteo ou MET Norway) retorna uma série por célula com mais de `120 h` (ex.: `360 h`, `384 h` ou `220 h`) e variáveis adicionais de nuvens/pressão
- **THEN** o sistema SHALL gravar a série bruta completa no micro-arquivo `v2` do R2 privado e SHALL recortar os vetores para no máximo `120 h` tanto em `estado_celulas_clima` quanto no montador de `v1/picos/{pico_id}/previsao.{binarypb,yaml}`, mantendo `horizonte_horas <= 120` e `estado_picos` livre de `series_por_fonte`

#### Scenario: Dois picos na mesma célula recebem temperaturas ajustadas às suas altitudes SRTM individuais
- **WHEN** dois picos públicos com altitudes SRTM distintas (`800 m` e `1.400 m`) compartilham a mesma célula (`altitude_modelo_m = 1.000 m`, `temp_c = 20,0 °C`, `ponto_orvalho_c = 19,5 °C`) em `estado_celulas_clima`, ou quando a altitude SRTM de um pico é atualizada
- **THEN** o montador público SHALL aplicar `deltaC = +1,3 °C` no pico a `800 m` e `deltaC = -2,6 °C` no pico a `1.400 m` em `temp_c` e `ponto_orvalho_c` (garantindo `ponto_orvalho_c <= temp_c`) em `previsao.{binarypb,yaml}` e `dias_previsao` de `indice.{binarypb,yaml}`, republicar o pico quando `altitudesPorPico` mudar e preservar a série bruta quando `pico.altitude_m` ou `altitude_modelo_m` for `null`

#### Scenario: Supressão de escrita R2 em ticks sem mudança real de previsão ou alerta
- **WHEN** ocorre um tick de tempo real ou uma re-coleta do INMET que mantém inalterado o conjunto de alertas e previsões de um pico já publicado, ou quando um pico com checksum publicado possui `0` séries disponíveis em `estado_celulas_clima`
- **THEN** o sistema SHALL pular a re-serialização e o `PutObject` de `v1/picos/{pico_id}/previsao.{binarypb,yaml}`, mantendo `alertas_atualizados_em` e `checksum_sha256_previsao_publicado` idênticos

#### Scenario: Falha de upload de previsão preserva checksum publicado anterior para retry
- **WHEN** o `PutObject` de `v1/picos/{pico_id}/previsao.binarypb` ou do espelho `v1/picos/{pico_id}/previsao.yaml` falha com erro HTTP ou de rede
- **THEN** o sistema SHALL manter o `checksum_sha256_previsao_publicado` anterior em `estado_orquestrador_clima` e em `v1/indice.binarypb`, registrando falha em `saude_fontes` e garantindo nova tentativa automática no próximo tick

### Requirement: Barreira estrutural por lista de permissão anti-vazamento de fontes privadas no bucket dinâmico público
O sistema SHALL garantir por lista de permissão estrita (`exposicao === "PUBLICO_DINAMICO"`, `chave === serie.fonte_id` e exclusividade do catálogo oficial de picos) que nenhuma fonte `PRIVADO_DATALAKE` (`weathernext_3`), nenhuma célula exclusiva/coordenada de `pontos_calibracao_privados` e nenhuma `celula_id` privada em `saude_fontes` entre em `estado_celulas_clima`, `estado_picos`, `v1/indice.{binarypb,yaml}` ou `v1/picos/{pico_id}/previsao.{binarypb,yaml}`.

#### Scenario: Tick com coleta bem-sucedida do WeatherNext 3 não vaza valores sentinela nos artefatos públicos
- **WHEN** o orquestrador coleta rodadas de `weathernext_3` e processa pontos de `pontos_calibracao_privados` (incluindo `residencia_camera`) contendo strings/valores sentinela identificáveis no mesmo tick
- **THEN** o sistema SHALL gravar dados privados apenas sob `v2/calibracao/` (e `weathernext_3` de células públicas apenas em `v2/previsoes/`), manter `estado_celulas_clima`, `estado_picos`, `saude_fontes`, `v1/picos/{pico_id}/previsao.{binarypb,yaml}` e `v1/indice.{binarypb,yaml}` 100% livres de `weathernext_3` e dos valores/coordenadas sentinela, e publicar apenas `saude_fontes["weathernext_3"]` com detalhe genérico

#### Scenario: Defesa em profundidade por lista de permissão rejeita série privada, desconhecida ou com chave divergente
- **WHEN** uma série de fonte `PRIVADO_DATALAKE`, de `fonte_id` não registrado no catálogo ou com chave de mapa divergente de `serie.fonte_id` é passada ao montador de `PrevisaoPicoDetalhada` ou ao cálculo de consenso de `IndiceDinamico`
- **THEN** o sistema SHALL lançar erro explícito imediatamente impedindo a serialização ou publicação no bucket público
