## MODIFIED Requirements

### Requirement: Montagem e publicação do índice dinâmico global com consenso de 5 dias e ausência explícita
O sistema SHALL montar e publicar `v1/indice.binarypb` (`IndiceDinamico`) a cada tick com estado ao vivo, `saude_fontes` consolidada de todas as fontes (com marcadores internos do Sentry limpos de `detalhe` e `ultima_coleta_valida_em` preenchido) e `resumos_picos` contendo `arquivos` (`repeated ArtefatoDinamicoPico` tipado com `TipoArtefatoDinamico.Enum`, `caminho_relativo` derivado de `ROTA_OBTER_PREVISAO_PICO` sem barra inicial e `checksum_sha256` confirmado) além de 5 dias civis no fuso do pico (limiar `>= 1,0 mm/dia`, janela de `D+0` a partir da hora UTC atual, `NaN` para ausências em `ResumoDiaPrevisao` e `Chuva24hPicoDinamico`).

#### Scenario: Cálculo de consenso diário em D+0..D+4, artefato tipado publicado e ausência explícita com NaN
- **WHEN** um pico possui séries válidas com `checksum_sha256_previsao_publicado` confirmado e outro pico ainda não possui previsão publicada no R2
- **THEN** o sistema SHALL filtrar em `D+0` apenas horas `>= truncarParaHoraUtc(agora)`, contar em `modelos_com_chuva` modelos com acumulado `>= 1,0 mm`, gravar `NaN` em `ResumoDiaPrevisao` sem dados válidos e em `Chuva24hPicoDinamico.mm`/`distancia_km` quando ausentes (nunca `0`), preencher `arquivos` com `{ tipo: PREVISAO, caminho_relativo: "v1/picos/{pico_id}/previsao.binarypb", checksum_sha256 }` para o pico publicado e manter `arquivos: []` para o pico ainda sem previsão publicada

### Requirement: Espelhos YAML legíveis de depuração em paralelo aos binários Protobuf
O sistema SHALL publicar em paralelo um espelho YAML 1.2 legível (`Content-Type: text/yaml; charset=utf-8`, `Cache-Control: public, max-age=300`) junto a cada artefato binário gravado no bucket público (`v1/indice.yaml` junto a `v1/indice.binarypb` e `v1/picos/{pico_id}/previsao.yaml` junto a `v1/picos/{pico_id}/previsao.binarypb`), traduzindo enumerações Protobuf (incluindo `TipoArtefatoDinamico` em `resumos_picos[].arquivos`) para nomes simbólicos e ausências (`NaN` / WMO `-1`) para `null`.

#### Scenario: Publicação sincronizada dos espelhos YAML somente quando os binários mudam
- **WHEN** o orquestrador publica `v1/indice.binarypb` e uma previsão alterada `v1/picos/{pico_id}/previsao.binarypb`
- **THEN** o sistema SHALL gravar `v1/indice.yaml` (com `arquivos` exibindo `tipo: PREVISAO`, `caminho_relativo` e `checksum_sha256`) e `v1/picos/{pico_id}/previsao.yaml` com o conteúdo equivalente legível para inspeção humana e SHALL omitir a reescrita de `previsao.yaml` nos ticks em que o SHA-256 da previsão não mudar
