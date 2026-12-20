## 1. Atualização de Testes (TDD Red)

- [x] 1.1 Atualizar `montador_dinamico_protobuf_test.ts` para validar `resumo.arquivos` com `TipoArtefatoDinamico_Enum.PREVISAO`, `caminho_relativo` e `checksum_sha256` no pico publicado e `arquivos: []` no pico sem previsão publicada.
- [x] 1.2 Atualizar `serializador_yaml_test.ts` para validar a serialização legível de `arquivos` (incluindo `PREVISAO` e `INDEFINIDO`) em `v1/indice.yaml`.
- [x] 1.3 Atualizar `index_test.ts` para verificar `indiceDec.resumos_picos[0].arquivos` e `tipo: PREVISAO` em `v1/indice.yaml`.

## 2. Implementação e Validação (TDD Green)

- [x] 2.1 Atualizar `montador_dinamico_protobuf.ts` para preencher `ResumoDinamicoPico.arquivos` usando `ROTA_OBTER_PREVISAO_PICO` e `TipoArtefatoDinamico_Enum.PREVISAO`.
- [x] 2.2 Atualizar `serializador_yaml.ts` com `nomeTipoArtefatoDinamico` e serialização de `arquivos`.
- [x] 2.3 Executar suíte completa Deno com cobertura e `openspec validate --specs` após sincronizar/arquivar.
