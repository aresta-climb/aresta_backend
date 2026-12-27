## MODIFIED Requirements

### Requirement: Espelhamento 1:1 e Proibição de Mocks, Mutações Globais e Imports Legados
O validador arquitetural SHALL exigir espelhamento 1:1 de arquivos `.ts` e bloquear mocks, atribuições a `globalThis.fetch`, `deno.land/std@`, acessos `as any` a campos privados e tags sintéticas `service` em todo o `aresta_backend`, mantendo `DEBITO_SEM_ESPELHAMENTO_1_1` e `DEBITO_PADROES_PROIBIDOS_TESTES` permanentemente vazias (`[]`).

#### Scenario: Novo teste com `globalThis.fetch =` ou `deno.land/std@` falha o CI
- **WHEN** qualquer arquivo de teste muta `globalThis.fetch` ou importa `deno.land/std@`
- **THEN** o validador arquitetural reporta arquivo, linha e padrão proibido e falha a suíte sem exceções legadas

#### Scenario: Entrada obsoleta em lista de débito legado é bloqueada
- **WHEN** uma entrada é adicionada ou permanece obsoleta em qualquer lista de débito legado
- **THEN** o validador arquitetural reporta a inconsistência e falha a suíte
