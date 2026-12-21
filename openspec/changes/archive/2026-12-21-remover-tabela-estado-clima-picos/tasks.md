# Tasks

## 1. Migração SQL e Contrato `aresta_api`

- [x] 1.1 Sincronizar submódulo `aresta_api` para `main` pós-PR #33 e criar migração `supabase/migrations/20261221010000_remover_tabela_estado_clima_picos.sql` removendo `rotacionar_estado_clima_picos` e `estado_clima_picos` (verificada pelo validador SPDX/migrações).

## 2. Corte Limpo na Edge Function `sincronizar-clima-picos`

- [x] 2.1 Remover tipos/rotas legados e campos `vento_*` em `tipos_clima.ts`, `cliente_supabase_slots.ts`, `historico_chuva_cemaden.ts`, `fusao_contornos_chuva.ts`, `incendios_satelite.ts`, `index.ts` e `README.md`, atualizando todos os testes espelhados e verificando 100% de aprovação na suíte completa do repositório.

## Workflow follow-up

- Sincronizar delta spec, arquivar `remover-tabela-estado-clima-picos`, commitar com `-s`, abrir PR referenciando `PEA-0017`, aprovar e mesclar na `main`.
