# Proposal

## Why

O modelo de IA `open_meteo_ecmwf_aifs` (`ecmwf_aifs025_single`, resolução nativa de `6 h`) emitiu ruído numérico negativo de precipitação (`-0,02 mm/h` durante `6 h`, totalizando `-0,12 mm/dia`), que foi somado sem sanitização em `montador_dinamico_protobuf.ts` e publicado em `dinamico.arestaclimb.com/v1/indice.binarypb` e `v1/picos/{pico_id}/previsao.binarypb`. Isso violou a invariante física `chuva >= 0` exigida pelo decodificador Fail-Fast do `aresta_app` (Issues `aresta_app#103` / `ARESTA-APP-Y` e `aresta_app#106` / `ARESTA-APP-Z`), congelando o índice dinâmico global para todos os picos.

> **Governança PEA:** **Dispensa PEA** — correção técnica (bugfix originado em issues do Sentry `ARESTA-APP-Y` / `ARESTA-APP-Z`) que faz cumprir invariantes físicas já vigentes do contrato `dinamico.proto` (`PEA-0017`) sem introduzir nova funcionalidade nem alterar o contrato público ou do Data Lake.

## What Changes

- Introduzir sanitização física determinística na **fronteira pública** (`montador_dinamico_protobuf.ts`: `recortarSerieParaPublicacaoPublica`, `converterSerieParaProto` e `calcularResumoDiasPrevisao`), mantendo os dados coletados intactos/brutos no Data Lake privado (`aresta-clima-historico`, conforme `clima_dinamico.yaml`).
- Separar **ruído numérico pequeno** (recebe *clamp* para a borda física válida, garantindo `+0` em vez de `-0`) de **valores grosseiros fora da faixa física** (convertidos em ausência explícita `null`/`NaN` ou `-1` para WMO, sem fabricar zeros, com reporte `warning` deduplicado ao Sentry).
- Adicionar **guarda de pré-publicação espelhada** em `validador_contrato_dinamico.ts` (invocada antes de gravar `IndiceDinamico` e `PrevisaoPicoDetalhada` no R2 público) garantindo as mesmas invariantes Fail-Fast validadas pelo `aresta_app` antes de qualquer `PutObject` em `aresta-dinamico`.
- Garantir autocura imediata pós-deploy sobre dados já persistidos em `estado_orquestrador_clima.estado_picos` (sem aguardar o próximo ciclo de 6 h do modelo).
- Atualizar documentação de `supabase/functions/atualizar-dados-dinamicos/README.md` e suíte de testes unitários e de integração (`deno test`) com 100% de cobertura comportamental.

## Capabilities

### New Capabilities
- *(nenhuma)*

### Modified Capabilities
- `publicacao-dados-dinamicos-r2`: adiciona sanitização física na fronteira pública (separando ruído pequeno de anomalias grosseiras reportadas ao Sentry, preservando dados brutos no Data Lake) e guarda de pré-publicação Fail-Fast antes do `PutObject` no R2 público.

## Impact

- `supabase/functions/atualizar-dados-dinamicos/sanitizador_fisico_previsao.ts` (novo módulo puro + `_test.ts` espelhado 1:1).
- `supabase/functions/atualizar-dados-dinamicos/validador_contrato_dinamico.ts` (novo módulo puro de guarda pré-publicação + `_test.ts` espelhado 1:1).
- `supabase/functions/atualizar-dados-dinamicos/montador_dinamico_protobuf.ts` e `montador_dinamico_protobuf_test.ts`.
- `supabase/functions/atualizar-dados-dinamicos/index.ts`, `index_test.ts` e `README.md`.
- Sem alterações em migrações SQL, em `aresta_api` ou nos coletores/Data Lake privado.
