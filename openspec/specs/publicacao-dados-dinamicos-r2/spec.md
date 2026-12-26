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

### Requirement: Sanitização de grandezas físicas não-negativas antes da serialização Protobuf
Antes de serializar qualquer artefato dinâmico público (`.binarypb` ou `.yaml`), o montador SHALL clampar grandezas físicas não-negativas oriundas de modelos numéricos ou de IA externos (ex.: precipitação `>= 0` em séries como `open_meteo_ecmwf_aifs`), impedindo que ruído numérico negativo invalide o índice global nos validadores Fail-Fast dos clientes.

#### Scenario: Clamp de precipitação negativa oriunda de modelo externo antes da serialização Protobuf
- **WHEN** um modelo numérico ou de IA externo emite ruído negativo de precipitação (ex.: `-0,02 mm/h` resultando em `-0,12 mm` no dia)
- **THEN** o montador SHALL clampar o valor para `>= 0` antes de gravar `v1/indice.{binarypb,yaml}` e `v1/picos/{pico_id}/previsao.{binarypb,yaml}`, preservando a validade Fail-Fast dos artefatos publicados no R2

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
O sistema SHALL garantir por lista de permissão estrita (`exposicao === "PUBLICO_DINAMICO"`, `chave === serie.fonte_id` e exclusividade do catálogo oficial de picos) que nenhuma fonte `PRIVADO_DATALAKE` (`weathernext_3`), nenhuma célula exclusiva/coordenada de `pontos_calibracao_privados` e nenhuma `celula_id` privada em `saude_fontes` entre em `estado_celulas_clima`, `estado_picos`, `v1/indice.{binarypb,yaml}` ou `v1/picos/{pico_id}/previsao.{binarypb,yaml}`.

#### Scenario: Tick com coleta bem-sucedida do WeatherNext 3 não vaza valores sentinela nos artefatos públicos
- **WHEN** o orquestrador coleta rodadas de `weathernext_3` e processa pontos de `pontos_calibracao_privados` (incluindo `residencia_camera`) contendo strings/valores sentinela identificáveis no mesmo tick
- **THEN** o sistema SHALL gravar dados privados apenas sob `v2/calibracao/` (e `weathernext_3` de células públicas apenas em `v2/previsoes/`), manter `estado_celulas_clima`, `estado_picos`, `saude_fontes`, `v1/picos/{pico_id}/previsao.{binarypb,yaml}` e `v1/indice.{binarypb,yaml}` 100% livres de `weathernext_3` e dos valores/coordenadas sentinela, e publicar apenas `saude_fontes["weathernext_3"]` com detalhe genérico

#### Scenario: Defesa em profundidade por lista de permissão rejeita série privada, desconhecida ou com chave divergente
- **WHEN** uma série de fonte `PRIVADO_DATALAKE`, de `fonte_id` não registrado no catálogo ou com chave de mapa divergente de `serie.fonte_id` é passada ao montador de `PrevisaoPicoDetalhada` ou ao cálculo de consenso de `IndiceDinamico`
- **THEN** o sistema SHALL lançar erro explícito imediatamente impedindo a serialização ou publicação no bucket público

### Requirement: Remoção assinada (DeleteObject SigV4) no Cloudflare R2
O `PublicadorR2SigV4` e o `PublicadorR2Fake` SHALL implementar `removerObjeto` via `DELETE` S3 assinado com AWS Signature Version 4 (`x-amz-content-sha256` do payload vazio, RFC 3986 e `AbortSignal.timeout`), aceitando `HTTP 204` e `HTTP 404` de forma idempotente e lançando erro explícito em qualquer outro status HTTP.

#### Scenario: Remoção idempotente de objeto existente (204) e inexistente (404) com falha em 500
- **WHEN** `removerObjeto` envia `DELETE` assinado ao Cloudflare R2 recebendo `204`, `404` ou `500`
- **THEN** o cliente SHALL concluir com sucesso em `204` e `404` e SHALL lançar erro Fail-Fast em `500`

### Requirement: Publicação de Pacotes Comunitários ODbL 1.0 e `LICENCA.txt` no Bucket Dinâmico
O orquestrador SHALL publicar `v1/picos/{pico_id}/comunidade.binarypb` e `comunidade.yaml` (`application/yaml; charset=utf-8` via `ROTA_OBTER_COMUNIDADE_PICO_YAML`, apenas para picos presentes no catálogo oficial e quando o conteúdo mudar), preservar `EstadoPicoPersistido.atualizado_em` do clima, incluir `TipoArtefatoDinamico.COMUNIDADE` no índice, remover objetos zerados ou órfãos, reportar falhas individuais ao Sentry e publicar `LICENCA.txt` na raiz.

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
- **THEN** o orquestrador SHALL gravar `LICENCA.txt` (`text/plain; charset=utf-8`) com link oficial ODbL 1.0, atribuição literal, nota de remoção após exclusão de conta e exclusão expressa de `previsao.*`/`indice.*` citando nominalmente as 7 fontes meteorológicas

### Requirement: Sanitização física na fronteira pública preservando dados brutos no Data Lake
O sistema SHALL sanitizar grandezas físicas limitadas de previsões exclusivamente na fronteira pública (`recortarSerieParaPublicacaoPublica`, `converterSerieParaProto` e `calcularResumoDiasPrevisao`), aplicando *clamp* para ruído numérico pequeno (garantindo `+0`), convertendo valores grosseiramente fora de faixa em ausência explícita (`null`/`NaN` ou `-1` em WMO) com aviso deduplicado ao Sentry, e mantendo os dados brutos no Data Lake privado.

#### Scenario: Ruído numérico pequeno negativo recebe clamp para zero na fronteira pública e mantém bruto no Data Lake
- **WHEN** uma fonte pública (como `open_meteo_ecmwf_aifs`) entrega `chuva_mm` contendo `-0.02` em 6 horas consecutivas (ou ruído pequeno em `vento_kmh`/`rajada_kmh` em `[-1.0, 0)`, `radiacao_solar_wm2` em `[-5.0, 0)`, `indice_uv`/`indice_uv_ceu_limpo` em `[-0.5, 0)`, percentuais `umidade_pct`/`prob_chuva_pct`/`neblina_pct` em `[-2.0, 0)` ou `(100, 102]`, ou `vento_dir_graus` em `[-360, 720]`)
- **THEN** o sistema SHALL normalizar os valores na fronteira pública para `0` (evitando `-0.0`), `100` ou `[0, 360]` conforme a variável, produzindo `chuva_min_mm >= 0` em `ResumoDiaPrevisao` e vetores válidos em `PrevisaoPicoDetalhada` sem emitir alerta de anomalia grosseira
- **AND** SHALL preservar intactos os valores brutos originais na rodada enviada ao buffer do Data Lake privado (`aresta-clima-historico`)

#### Scenario: Valor grosseiramente fora da faixa física vira ausência explícita com alerta deduplicado ao Sentry
- **WHEN** uma série pública contém valor grosseiramente inválido (como `chuva_mm: -999`, `umidade_pct: 150`, `radiacao_solar_wm2: -50`, `vento_dir_graus: 9999` ou `codigo_wmo: 250`)
- **THEN** o sistema SHALL converter o elemento para ausência explícita (`null`/`NaN` em floats ou `-1` em `codigo_wmo`) sem fabricar `0`, registrar a anomalia estruturada para envio de `warning` deduplicado ao Sentry (`fingerprint: ["clima-anomalia-fisica-fonte", fonteId, variavel]`) e continuar publicando os demais dados válidos do pico

#### Scenario: Autocura imediata de estado_picos já persistido com chuva negativa
- **WHEN** `estado_orquestrador_clima.estado_picos` já contém uma série antiga persistida com `chuva_mm: -0.02` antes da próxima janela de recoleta da fonte
- **THEN** `calcularResumoDiasPrevisao` e `montarPrevisaoPicoDetalhadaBinario` SHALL sanitizar a série em memória durante a montagem, publicando `v1/indice.{binarypb,yaml}` com `chuva_min_mm >= 0` imediatamente no 1º tick e gerando novo `SHA-256` saneado ao republicar `v1/picos/{pico_id}/previsao.{binarypb,yaml}`

### Requirement: Guarda pré-publicação Fail-Fast espelhada para artefatos públicos no R2
Antes de executar `PutObject` em `aresta-dinamico`, o sistema SHALL validar `IndiceDinamico` e `PrevisaoPicoDetalhada` contra as invariantes Fail-Fast do contrato público (timestamps ISO-8601, identificadores/caminhos seguros, SHA-256 hex de 64 chars, enums definidos, contagens e faixas físicas válidas), bloqueando a escrita no R2 e reportando ao Sentry em caso de violação.

#### Scenario: Bloqueio pré-publicação de IndiceDinamico ou PrevisaoPicoDetalhada com invariante violada
- **WHEN** uma montagem de `IndiceDinamico` ou `PrevisaoPicoDetalhada` apresenta invariante de contrato violada (ex.: `pico_id` inseguro, `checksum_sha256` fora de `^[0-9a-f]{64}$`, `alerta_inmet_maximo == INDEFINIDO`, `chuva_min_mm < 0` ou `codigo_wmo` fora de `-1` / `0..99`)
- **THEN** o validador de contrato SHALL lançar erro explícito antes do `PutObject` no Cloudflare R2, preservando intactos os artefatos válidos anteriormente publicados na borda e reportando a falha ao Sentry
