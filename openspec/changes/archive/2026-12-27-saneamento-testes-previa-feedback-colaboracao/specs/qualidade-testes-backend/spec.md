## MODIFIED Requirements

### Requirement: Espelhamento 1:1 e Proibição de Mocks, Mutações Globais e Imports Legados
O validador arquitetural SHALL exigir espelhamento 1:1 de arquivos `.ts` e bloquear mocks, atribuições a `globalThis.fetch`, `deno.land/std@`, acessos `as any` a campos privados e tags sintéticas `service`, cobrindo integralmente `previa`, `app-feedback`, `create-pr`, `git-proxy` e `compartilhado` sem exceções legadas nesses escopos.

#### Scenario: Novo teste com `globalThis.fetch =` ou `deno.land/std@` falha o CI
- **WHEN** um arquivo de teste fora da lista fechada muta `globalThis.fetch` ou importa `deno.land/std@`
- **THEN** o validador arquitetural reporta arquivo, linha e padrão proibido e falha a suíte

#### Scenario: Entrada obsoleta em lista de débito legado é bloqueada
- **WHEN** um arquivo listado como débito legado já foi saneado ou removido
- **THEN** o validador arquitetural reporta entrada obsoleta exigindo remoção imediata da lista
