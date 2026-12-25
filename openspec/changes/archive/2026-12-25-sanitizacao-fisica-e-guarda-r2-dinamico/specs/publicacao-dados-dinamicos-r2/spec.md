# Spec Delta

## ADDED Requirements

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
