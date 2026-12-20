## Context

O contrato `proto/dinamico.proto` (`PEA-0017`, `aresta-climb/aresta_api#30`) substituiu `ResumoDinamicoPico.checksum_sha256_previsao` (tag `2`, agora reservada) pela lista tipada `repeated ArtefatoDinamicoPico arquivos = 6` contendo `tipo` (`TipoArtefatoDinamico.Enum`), `caminho_relativo` e `checksum_sha256`.

## Goals / Non-Goals

**Goals:**
- Emitir `ResumoDinamicoPico.arquivos` com `TipoArtefatoDinamico_Enum.PREVISAO`, `caminho_relativo` construído a partir da constante canônica `ROTA_OBTER_PREVISAO_PICO` (`aresta_api/openapi/generated/ts/clima_dinamico.ts`, sem barra inicial) e `checksum_sha256` somente quando houver previsão confirmada no R2.
- Omitir artefatos de previsão (`arquivos: []`) quando `checksum_sha256_previsao_publicado` ainda estiver vazio, evitando entradas órfãs ou com hash vazio no índice.
- Renderizar `arquivos` com `tipo` simbólico (`PREVISAO` / `INDEFINIDO`) no espelho `v1/indice.yaml`.

**Non-Goals:**
- Alterar o formato da tabela interna `estado_orquestrador_clima` (o campo `checksum_sha256_previsao_publicado` continua controlando a supressão de `PutObject` de `previsao.binarypb` sem exigir migration SQL).
- Introduzir novos tipos de artefato além de `PREVISAO` nesta mudança.

## Decisions

1. **Caminho relativo derivado do contrato OpenAPI (`ROTA_OBTER_PREVISAO_PICO`)**: em `montador_dinamico_protobuf.ts`, montamos `caminho_relativo` como `ROTA_OBTER_PREVISAO_PICO.replace(/^\/+/, "").replace("{pico_id}", pico.id)`, garantindo zero duplicação de string literal e paridade exata com `chavePrevisaoPicoR2`.
2. **Sem entrada vazia em `arquivos`**: se um pico ainda não teve nenhuma previsão confirmada no R2, `arquivos` é `[]` (em vez de emitir um item com `checksum_sha256: ""`), preservando a semântica Fail-Fast para o sincronizador do `aresta_app`.
3. **YAML legível com nome simbólico do enum**: `serializador_yaml.ts` adiciona `nomeTipoArtefatoDinamico` cobrindo `PREVISAO` e `INDEFINIDO` para manter 100% de cobertura de ramos e legibilidade na depuração manual.

## Risks / Trade-offs

- **Dependência do merge de `aresta-climb/aresta_api#30`**: o PR no `aresta_backend` nasce apontando para o commit da branch de `aresta_api#30` (como Draft) e terá o submódulo atualizado para `main` assim que `aresta_api#30` for integrado.
