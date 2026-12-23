# publicacao-dados-dinamicos-r2 Specification

## Purpose

Serializa e publica no bucket público Cloudflare R2 (`aresta-dinamico` / `dinamico.arestaclimb.com`) os artefatos binários Protobuf (`IndiceDinamico` e `PrevisaoPicoDetalhada`) definidos em `aresta_api`, garantindo assinatura SigV4 compatível com RFC 3986 e confirmação transacional de checksums SHA-256.

## Requirements

### Requirement: Publicação R2 via S3 PutObject assinado com SigV4 nativo (RFC 3986)
O sistema SHALL autenticar requisições `PUT` ao Cloudflare R2 com AWS Signature Version 4 via Web Crypto API nativa do Deno com cache da chave derivada por data UTC (`YYYYMMDD`), codificando cada segmento do `CanonicalURI` segundo RFC 3986 (`=` como `%3D`), aplicando `AbortSignal.timeout` em cada envio e exigindo credenciais R2 sob Fail-Fast.

#### Scenario: Falha explícita por ausência de credenciais R2 após autenticação
- **WHEN** uma requisição autorizada (`POST` com Bearer válido) executa sem `R2_DINAMICO_ACCOUNT_ID`, `R2_DINAMICO_ACCESS_KEY_ID` ou `R2_DINAMICO_SECRET_ACCESS_KEY`
- **THEN** o sistema SHALL reportar o erro ao Sentry, emitir check-in `error` no Sentry Crons e responder `HTTP 500` sem publicar silenciosamente degradado

#### Scenario: Envio de objeto assinado com chaves contendo caracteres reservados
- **WHEN** um objeto é publicado com chave simples (`v1/indice.binarypb`) ou com chave contendo `=` (`v1/previsoes/ano=2026/mes=12/dia=18/previsoes_2026-12-18.json.gz`)
- **THEN** o sistema SHALL calcular o `CanonicalURI` codificando `=` como `%3D` em cada segmento, reutilizar a chave derivada SigV4 do dia UTC corrente, incluir `Authorization: AWS4-HMAC-SHA256 ...`, `x-amz-content-sha256` e os cabeçalhos de `Content-Type`/`Cache-Control` solicitados sob `AbortSignal.timeout`

### Requirement: Montagem e publicação do índice dinâmico global com consenso de 5 dias e ausência explícita
O sistema SHALL montar e publicar `v1/indice.binarypb` (`IndiceDinamico`) a cada tick com estado ao vivo, `saude_fontes` consolidada (sem carimbos internos do Sentry) e `resumos_picos` contendo `arquivos` (`repeated ArtefatoDinamicoPico` tipado via `ROTA_OBTER_PREVISAO_PICO` somente quando houver SHA-256 confirmado) e consenso de 5 dias no fuso do pico (limiar `>= 1,0 mm/dia`, `NaN` para ausências).

#### Scenario: Cálculo de consenso diário em D+0..D+4, artefato tipado publicado e ausência explícita com NaN
- **WHEN** um pico possui séries válidas com `checksum_sha256_previsao_publicado` confirmado e outro pico ainda não possui previsão publicada no R2
- **THEN** o sistema SHALL filtrar em `D+0` apenas horas `>= truncarParaHoraUtc(agora)`, contar em `modelos_com_chuva` modelos com acumulado `>= 1,0 mm`, gravar `NaN` em `ResumoDiaPrevisao` sem dados válidos e em `Chuva24hPicoDinamico.mm`/`distancia_km` quando ausentes (nunca `0`), preencher `arquivos` com `{ tipo: PREVISAO, caminho_relativo: "v1/picos/{pico_id}/previsao.binarypb", checksum_sha256 }` para o pico publicado e manter `arquivos: []` para o pico ainda sem previsão publicada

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

### Requirement: Espelhos YAML legíveis de depuração em paralelo aos binários Protobuf
O sistema SHALL publicar em paralelo um espelho YAML 1.2 legível (`Content-Type: text/yaml; charset=utf-8`, `Cache-Control: public, max-age=300`) junto a cada artefato binário gravado no bucket público (`v1/indice.yaml` junto a `v1/indice.binarypb` e `v1/picos/{pico_id}/previsao.yaml` junto a `v1/picos/{pico_id}/previsao.binarypb`), traduzindo enumerações Protobuf (incluindo `TipoArtefatoDinamico` em `resumos_picos[].arquivos`) para nomes simbólicos e ausências (`NaN` / WMO `-1`) para `null`.

#### Scenario: Publicação sincronizada dos espelhos YAML somente quando os binários mudam
- **WHEN** o orquestrador publica `v1/indice.binarypb` e uma previsão alterada `v1/picos/{pico_id}/previsao.binarypb`
- **THEN** o sistema SHALL gravar `v1/indice.yaml` (com `arquivos` exibindo `tipo: PREVISAO`, `caminho_relativo` e `checksum_sha256`) e `v1/picos/{pico_id}/previsao.yaml` com o conteúdo equivalente legível para inspeção humana e SHALL omitir a reescrita de `previsao.yaml` nos ticks em que o SHA-256 da previsão não mudar

### Requirement: Publicação exclusiva via R2 para estado dinâmico preservando tabelas auxiliares da PEA-0015
O sistema SHALL publicar o estado climático ao vivo exclusivamente em `dinamico.arestaclimb.com` (`v1/indice.binarypb` e espelho `v1/indice.yaml`) sem invocar `rotacionar_estado_clima_picos` ou manter a tabela `estado_clima_picos`, preservando integralmente `historico_chuva_picos`, `snapshots_altimetria_picos` e `snapshots_malha_viaria_picos`.

#### Scenario: Tick concluído sem escrita em estado_clima_picos
- **WHEN** um tick completa a coleta de tempo real e previsões
- **THEN** o sistema SHALL publicar `v1/indice.binarypb` e `v1/indice.yaml` no R2, atualizar `estado_orquestrador_clima` e `historico_chuva_picos` (quando na janela), e SHALL NOT realizar chamadas para `estado_clima_picos` ou `rotacionar_estado_clima_picos`

### Requirement: Barreira estrutural por lista de permissão anti-vazamento de fontes privadas no bucket dinâmico público
O sistema SHALL garantir por lista de permissão estrita (`exposicao === "PUBLICO_DINAMICO"` e `chave === serie.fonte_id`) que nenhuma fonte `PRIVADO_DATALAKE` (`weathernext_3`) ou não registrada seja gravada em `estado_picos`, usada no consenso `dias_previsao` de `v1/indice.{binarypb,yaml}` ou serializada em `v1/picos/{pico_id}/previsao.{binarypb,yaml}`, lançando erro Fail-Fast no montador e expondo em `saude_fontes` apenas metadado genérico sem dados climáticos.

#### Scenario: Tick com coleta bem-sucedida do WeatherNext 3 não vaza valores sentinela nos artefatos públicos
- **WHEN** o orquestrador coleta rodadas de `weathernext_3` contendo valores sentinela identificáveis no mesmo tick
- **THEN** o sistema SHALL persistir as rodadas apenas no buffer do Data Lake privado, manter `estado_picos`, `v1/picos/{pico_id}/previsao.{binarypb,yaml}` e `resumos_picos` de `v1/indice.{binarypb,yaml}` 100% livres de `weathernext_3` e dos valores sentinela, e publicar apenas `saude_fontes["weathernext_3"]` com detalhe genérico

#### Scenario: Defesa em profundidade por lista de permissão rejeita série privada, desconhecida ou com chave divergente
- **WHEN** uma série de fonte `PRIVADO_DATALAKE`, de `fonte_id` não registrado no catálogo ou com chave de mapa divergente de `serie.fonte_id` é passada ao montador de `PrevisaoPicoDetalhada` ou ao cálculo de consenso de `IndiceDinamico`
- **THEN** o sistema SHALL lançar erro explícito imediatamente impedindo a serialização ou publicação no bucket público
