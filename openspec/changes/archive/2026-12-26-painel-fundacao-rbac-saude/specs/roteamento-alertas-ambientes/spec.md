## ADDED Requirements

### Requirement: Roteamento de projeto Sentry do Painel Aresta e do Worker `painel-api`
O classificador determinístico de ocorrências do Sentry (`resolverRepositorioPorServicoSentry`) SHALL mapear ocorrências do projeto frontend `aresta-painel` para `aresta-climb/aresta_painel` e ocorrências do serviço backend `painel-api` / `aresta-painel-api` para `aresta-climb/aresta_backend`, preservando o comportamento Fail-Fast para identificadores desconhecidos.

#### Scenario: Evento do projeto `aresta-painel` roteia para `aresta-climb/aresta_painel`
- **WHEN** `resolverRepositorioPorServicoSentry` recebe `"aresta-painel"` ou `"aresta_painel"`
- **THEN** o classificador SHALL retornar `"aresta-climb/aresta_painel"`

#### Scenario: Evento do serviço `painel-api` ou `aresta-painel-api` roteia para `aresta-climb/aresta_backend`
- **WHEN** `resolverRepositorioPorServicoSentry` recebe `"painel-api"` ou `"aresta-painel-api"`
- **THEN** o classificador SHALL retornar `"aresta-climb/aresta_backend"`
