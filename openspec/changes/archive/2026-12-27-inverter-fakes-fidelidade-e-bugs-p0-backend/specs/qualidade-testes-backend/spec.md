## MODIFIED Requirements

### Requirement: Bloqueio Arquitetural de Imports e Localização de Fakes em Produção
O repositório MUST executar um validador arquitetural em `supabase/functions/compartilhado/` que rejeite qualquer import de arquivo `*_fake.ts` a partir de código de produção e qualquer arquivo `*_fake.ts` localizado dentro de `cloudflare/*/src/`, mantendo `DEBITO_IMPORTS_FAKE_EM_PRODUCAO` e `DEBITO_FAKES_EM_SRC` permanentemente vazias (`[]`).

#### Scenario: Produção importando `*_fake.ts` fora da lista legada falha o CI
- **WHEN** qualquer arquivo `.ts` de produção importa um módulo `*_fake.ts` (por valor ou `import type`)
- **THEN** o validador arquitetural reporta o arquivo e o import proibido e falha o teste sem exceções legadas

#### Scenario: Fake criado dentro de `cloudflare/*/src/` falha o CI
- **WHEN** qualquer arquivo `*_fake.ts` é posicionado dentro de `cloudflare/*/src/`
- **THEN** o validador arquitetural reporta a localização proibida e falha o teste sem exceções legadas
