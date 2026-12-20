# publicacao-dados-dinamicos-r2 Specification

## Purpose

Serializa e publica no bucket público Cloudflare R2 (`aresta-dinamico` / `dinamico.arestaclimb.com`) os artefatos binários Protobuf (`IndiceDinamico` e `PrevisaoPicoDetalhada`) definidos em `aresta_api`, garantindo assinatura SigV4 compatível com RFC 3986, confirmação transacional de checksums SHA-256 e convivência temporária com `estado_clima_picos`.

## Requirements

### Requirement: Publicação R2 via S3 PutObject assinado com SigV4 nativo (RFC 3986)
O sistema SHALL autenticar requisições `PUT` ao Cloudflare R2 com AWS Signature Version 4 calculada exclusivamente via Web Crypto API nativa do Deno, codificando cada segmento do `CanonicalURI` segundo RFC 3986 (incluindo `=` como `%3D`) e exigindo `R2_DINAMICO_ACCOUNT_ID`, `R2_DINAMICO_ACCESS_KEY_ID` e `R2_DINAMICO_SECRET_ACCESS_KEY` sob Fail-Fast.

#### Scenario: Falha explícita por ausência de credenciais R2 após autenticação
- **WHEN** uma requisição autorizada (`POST` com Bearer válido) executa sem `R2_DINAMICO_ACCOUNT_ID`, `R2_DINAMICO_ACCESS_KEY_ID` ou `R2_DINAMICO_SECRET_ACCESS_KEY`
- **THEN** o sistema SHALL reportar o erro ao Sentry, emitir check-in `error` no Sentry Crons e responder `HTTP 500` sem publicar silenciosamente degradado

#### Scenario: Envio de objeto assinado com chaves contendo caracteres reservados
- **WHEN** um objeto é publicado com chave simples (`v1/indice.binarypb`) ou com chave contendo `=` (`v1/previsoes/ano=2026/mes=12/dia=18/previsoes_2026-12-18.json.gz`)
- **THEN** o sistema SHALL calcular o `CanonicalURI` codificando `=` como `%3D` em cada segmento, incluir `Authorization: AWS4-HMAC-SHA256 ...`, `x-amz-content-sha256` e os cabeçalhos de `Content-Type`/`Cache-Control` solicitados

### Requirement: Montagem e publicação do índice dinâmico global com consenso de 5 dias e ausência explícita
O sistema SHALL montar e publicar `v1/indice.binarypb` (`IndiceDinamico`) a cada tick com estado ao vivo, `saude_fontes` consolidada (sem carimbos internos do Sentry) e `resumos_picos` contendo `arquivos` (`repeated ArtefatoDinamicoPico` tipado via `ROTA_OBTER_PREVISAO_PICO` somente quando houver SHA-256 confirmado) e consenso de 5 dias no fuso do pico (limiar `>= 1,0 mm/dia`, `NaN` para ausências).

#### Scenario: Cálculo de consenso diário em D+0..D+4, artefato tipado publicado e ausência explícita com NaN
- **WHEN** um pico possui séries válidas com `checksum_sha256_previsao_publicado` confirmado e outro pico ainda não possui previsão publicada no R2
- **THEN** o sistema SHALL filtrar em `D+0` apenas horas `>= truncarParaHoraUtc(agora)`, contar em `modelos_com_chuva` modelos com acumulado `>= 1,0 mm`, gravar `NaN` em `ResumoDiaPrevisao` sem dados válidos e em `Chuva24hPicoDinamico.mm`/`distancia_km` quando ausentes (nunca `0`), preencher `arquivos` com `{ tipo: PREVISAO, caminho_relativo: "v1/picos/{pico_id}/previsao.binarypb", checksum_sha256 }` para o pico publicado e manter `arquivos: []` para o pico ainda sem previsão publicada

### Requirement: Publicação imediata de previsões detalhadas condicionada a confirmação de SHA-256
O sistema SHALL montar `PrevisaoPicoDetalhada` em formato colunar UTC (séries ordenadas por `fonte_id`, alertas ordenados por `id_aviso`, `gerado_em` derivado do maior timestamp entre `coletado_em` das séries e `alertas_atualizados_em` atualizado apenas quando o conjunto de alertas mudar), publicar `v1/picos/{pico_id}/previsao.binarypb` quando o SHA-256 diferir do último checksum confirmado no R2 e atualizar `checksum_sha256_previsao_publicado` somente após `HTTP 200` confirmado.

#### Scenario: Supressão de escrita R2 em ticks sem mudança real de previsão ou alerta
- **WHEN** ocorre um tick de tempo real ou uma re-coleta do INMET que mantém inalterado o conjunto de alertas de um pico
- **THEN** o `alertas_atualizados_em` e o `checksum_sha256_previsao` SHALL permanecer idênticos ao checksum publicado e o sistema SHALL pular o `PutObject` de `v1/picos/{pico_id}/previsao.binarypb`

#### Scenario: Falha de upload de previsão preserva checksum publicado anterior para retry
- **WHEN** o `PutObject` de `v1/picos/{pico_id}/previsao.binarypb` ou do espelho `v1/picos/{pico_id}/previsao.yaml` falha com erro HTTP ou de rede
- **THEN** o sistema SHALL manter o `checksum_sha256_previsao_publicado` anterior em `estado_orquestrador_clima` e em `v1/indice.binarypb`, registrando falha em `saude_fontes` e garantindo nova tentativa automática no próximo tick

### Requirement: Espelhos YAML legíveis de depuração em paralelo aos binários Protobuf
O sistema SHALL publicar em paralelo um espelho YAML 1.2 legível (`Content-Type: text/yaml; charset=utf-8`, `Cache-Control: public, max-age=300`) junto a cada artefato binário gravado no bucket público (`v1/indice.yaml` junto a `v1/indice.binarypb` e `v1/picos/{pico_id}/previsao.yaml` junto a `v1/picos/{pico_id}/previsao.binarypb`), traduzindo enumerações Protobuf (incluindo `TipoArtefatoDinamico` em `resumos_picos[].arquivos`) para nomes simbólicos e ausências (`NaN` / WMO `-1`) para `null`.

#### Scenario: Publicação sincronizada dos espelhos YAML somente quando os binários mudam
- **WHEN** o orquestrador publica `v1/indice.binarypb` e uma previsão alterada `v1/picos/{pico_id}/previsao.binarypb`
- **THEN** o sistema SHALL gravar `v1/indice.yaml` (com `arquivos` exibindo `tipo: PREVISAO`, `caminho_relativo` e `checksum_sha256`) e `v1/picos/{pico_id}/previsao.yaml` com o conteúdo equivalente legível para inspeção humana e SHALL omitir a reescrita de `previsao.yaml` nos ticks em que o SHA-256 da previsão não mudar

### Requirement: Convivência temporária autorizada com estado_clima_picos e preservação da PEA-0015
O sistema SHALL manter temporariamente a chamada à RPC `rotacionar_estado_clima_picos` em paralelo à publicação no R2 (exceção autorizada na PEA-0017 §5 até a adoção do novo `aresta_app`), preservando integralmente `historico_chuva_picos`, `snapshots_altimetria_picos` e `snapshots_malha_viaria_picos`.

#### Scenario: Publicação paralela durante a janela de transição
- **WHEN** um tick completa a coleta de tempo real e previsões
- **THEN** o sistema SHALL atualizar `v1/indice.binarypb` no R2 e executar `rotacionar_estado_clima_picos` no Supabase, reportando falhas transitórias do R2 ao Sentry sem corromper os slots do Supabase
