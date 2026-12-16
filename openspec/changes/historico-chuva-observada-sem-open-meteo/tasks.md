# Tasks

## 1. Contrato e Banco de Dados

- [x] 1.1 Atualizar o submódulo `aresta_api` para os bindings da Etapa 1 da PEA-0015 (`openapi/clima.yaml` `1.1.0`)
- [x] 1.2 Criar via TDD a migration `historico_chuva_picos` (tabela, restrições, RLS, grants, RPC `registrar_historico_chuva_picos` com poda de 90 dias) e a nova assinatura de `rotacionar_estado_clima_picos` com `chuva_24h_por_pico` e `picos_sob_radar`, validando com o escopo de migrações SQL

## 2. Histórico Observado por Pluviômetro

- [x] 2.1 Expor via TDD o cadastro de estações e o `acc24hr` ausente como `null` em `pluviometros_cemaden.ts`, removendo a mescla de chuva no histórico legado
- [x] 2.2 Criar via TDD `historico_chuva_cemaden.ts` (associação estação-pico, `chuva_24h_por_pico`, fechamento diário, `picos_sob_radar` e projeção legada de `chuva_por_pico`) com espelhamento 1:1
- [x] 2.3 Adicionar via TDD leitura do histórico recente e da saúde anterior em `cliente_supabase_slots.ts`, removendo o estado persistido do Open-Meteo

## 3. Deslocamento por Radar

- [x] 3.1 Criar via TDD `deslocamento_radar.ts` (correlação normalizada com refinamento parabólico e critérios de indisponibilidade)
- [x] 3.2 Expor via TDD o quadro anterior e o intervalo real em `radar_chuva_rainviewer.ts` e integrar o deslocamento às bolhas em `fusao_contornos_chuva.ts`

## 4. Remoção do Open-Meteo e Orquestração

- [x] 4.1 Remover o Open-Meteo de `fusao_contornos_chuva.ts`, `incendios_satelite.ts`, `tipos_clima.ts` e excluir `cliente_open_meteo.ts` e seus testes
- [x] 4.2 Reorquestrar `index.ts` (fechamento diário, `chuva_24h_por_pico`, `picos_sob_radar`, campos legados, métricas de cobertura e saúde das fontes) com testes de fronteira em micro-servidor HTTP local

## 5. Verificação

- [x] 5.1 Executar `deno test` do escopo `sincronizar-clima-picos`, `compartilhado` e migrações SQL com cobertura 100% nos módulos alterados
