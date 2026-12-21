# Proposal: Remover Tabela Legada `estado_clima_picos` e Campos Depreciados (Fase 2 `PEA-0017` / Etapa 2 `PEA-0015`)

## Governança PEA

- **PEA Aprovada:** `PEA-0017` (Fase 2 — encerramento da convivência temporária com `estado_clima_picos` após migração do cliente para `dinamico.arestaclimb.com/v1/indice.binarypb`) e `PEA-0015` (Etapa 2 — remoção de `chuva_por_pico`, `EventoChuvaJson` e `vento_*`).
- **Pré-requisito cumprido:** contrato `aresta_api/openapi/clima.yaml` (`v2.0.0`) atualizado e mesclado no PR #33 de `aresta-climb/aresta_api`.

## Why

O aplicativo `aresta_app` já consome 100% do estado ao vivo e das previsões via `dinamico.arestaclimb.com/v1/indice.binarypb` (sem nenhuma leitura de `estado_clima_picos`). Manter a tabela `public.estado_clima_picos`, a RPC `rotacionar_estado_clima_picos` e os campos depreciados gera custo desnecessário de escrita JSONB a cada 10 minutos no Postgres e acoplamento morto no orquestrador.

## What Changes

1. Atualizar o submódulo `aresta_api` para a versão `v2.0.0` de `clima.yaml`.
2. Criar migração SQL `supabase/migrations/20261221010000_remover_tabela_estado_clima_picos.sql` removendo todas as sobrecargas de `public.rotacionar_estado_clima_picos` e a tabela `public.estado_clima_picos`.
3. Remover de `sincronizar-clima-picos` a chamada à RPC `rotacionar_estado_clima_picos`, `lerSaudeFontesAnteriorSupabase`, `projetarChuvaPorPicoLegada`, os tipos legados (`LinhaEstadoClimaPicos`, `ParametrosRotacionarEstadoClima`, `EventoChuvaJson`) e os campos depreciados `vento_rumo_graus` e `vento_kmh` em `BolhaChuvaJson` e `BolhaIncendioJson`.
4. Atualizar a especificação `publicacao-dados-dinamicos-r2` removendo o requisito de convivência temporária com `estado_clima_picos`.

## Capabilities

### Modified Capabilities
- `publicacao-dados-dinamicos-r2`: encerra a convivência temporária com `estado_clima_picos`, consolidando `dinamico.arestaclimb.com/v1/indice.binarypb` como única fonte pública do estado climático ao vivo.

## Impact

- `aresta_api` (submódulo atualizado para `main` pós-PR #33)
- `supabase/migrations/20261221010000_remover_tabela_estado_clima_picos.sql`
- `supabase/functions/sincronizar-clima-picos/{tipos_clima,cliente_supabase_slots,historico_chuva_cemaden,fusao_contornos_chuva,incendios_satelite,index}.ts`, testes espelhados e `README.md`.
