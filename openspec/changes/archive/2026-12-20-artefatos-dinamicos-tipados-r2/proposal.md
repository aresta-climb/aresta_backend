# Proposta: Lista Tipada de Artefatos Dinâmicos por Pico no Índice R2 (`PEA-0017`)

- **PEA vinculada:** `PEA-0017` (*Status: Aprovada*, Anexo Técnico atualizado em `aresta-climb/aresta_api#30`)

## Why

O `ResumoDinamicoPico` publicado em `v1/indice.binarypb` possuía um campo fixo `checksum_sha256_previsao`, o que acoplaria cada futura camada dinâmica por pico (como comentários, votos de grau e alertas comunitários offline em `comunidade.binarypb`) a um campo dedicado no sincronizador móvel. Evoluir para uma lista tipada `repeated ArtefatoDinamicoPico arquivos` (com `TipoArtefatoDinamico.Enum`, `caminho_relativo` e `checksum_sha256`) espelha `Croqui.arquivos_externos`, mantém governança estrita no `aresta_api` e impede que versões antigas do aplicativo baixem artefatos futuros desconhecidos.

## What Changes

- Atualizar o submódulo `aresta_api` para consumir o contrato `proto/dinamico.proto` atualizado (`TipoArtefatoDinamico`, `ArtefatoDinamicoPico` e `ResumoDinamicoPico.arquivos`).
- Atualizar `montador_dinamico_protobuf.ts` para emitir em `ResumoDinamicoPico.arquivos` a entrada `{ tipo: TipoArtefatoDinamico_Enum.PREVISAO, caminho_relativo, checksum_sha256 }` usando `ROTA_OBTER_PREVISAO_PICO` de `aresta_api` somente quando houver checksum publicado confirmado no R2 (lista vazia `[]` quando ainda não houver previsão publicada).
- Atualizar `serializador_yaml.ts` para traduzir `TipoArtefatoDinamico.Enum` para nome simbólico (`PREVISAO` / `INDEFINIDO`) e renderizar `arquivos` no espelho `v1/indice.yaml`.
- Atualizar testes unitários e de integração (`montador_dinamico_protobuf_test.ts`, `serializador_yaml_test.ts`, `index_test.ts`) mantendo 100% de cobertura.

## Capabilities

### Modified Capabilities
- `publicacao-dados-dinamicos-r2`: emite `ResumoDinamicoPico.arquivos` tipado (omitindo entradas sem checksum confirmado) em `v1/indice.binarypb` e traduz `TipoArtefatoDinamico` no espelho legível `v1/indice.yaml`.

## Impact

- `aresta_api` (submódulo)
- `supabase/functions/sincronizar-clima-picos/montador_dinamico_protobuf.ts` e `montador_dinamico_protobuf_test.ts`
- `supabase/functions/sincronizar-clima-picos/serializador_yaml.ts` e `serializador_yaml_test.ts`
- `supabase/functions/sincronizar-clima-picos/index_test.ts`
