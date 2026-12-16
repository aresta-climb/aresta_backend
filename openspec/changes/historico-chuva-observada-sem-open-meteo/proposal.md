# Proposta: Histórico de Chuva Observada e Remoção do Open-Meteo (Etapa 1)

## Why

A PEA-0015 (`aresta_api/peas/PEA-0015-historico-chuva-observada-sem-open-meteo.md`, `Status: Aprovada`) determina que o cartão de condição hídrica dos picos exiba 14 dias de chuva **efetivamente medida** e que o pipeline de clima deixe de depender do Open-Meteo. Hoje a Edge Function `sincronizar-clima-picos`:

- monta `chuva_por_pico` misturando precipitação de modelo (Open-Meteo), chuva estimada do radar (`intensidade × 0,5`) e pluviômetros CEMADEN, sem registrar a fonte de cada dia;
- consome `~27.600` chamadas/dia do Open-Meteo (malha mesoescala de até 576 pontos a cada 30 min), quase 3× o limite gratuito de `10.000`, caindo repetidamente em `HTTP 429`;
- preenche zonas sem cobertura de radar com chuva de modelo e usa vento de modelo para o rumo das bolhas e da fumaça.

O contrato da Etapa 1 já foi publicado em `aresta_api/openapi/clima.yaml` (versão `1.1.0`, PR #16).

## What Changes

- **Nova tabela** `historico_chuva_picos` (PK `pico_id, data`), leitura pública, escrita apenas pela RPC `registrar_historico_chuva_picos` (`service_role`), que insere de forma idempotente (o primeiro registro do dia prevalece) e poda registros com mais de 90 dias.
- **Fechamento diário observado**: na primeira execução entre `00:00` e `01:00` (`America/Sao_Paulo`), o `acc24hr` da estação CEMADEN ativa mais próxima (até `~12 km`) com leitura de até 75 min é gravado como total do dia anterior (`medido`); picos sem estação no raio recebem `sem_pluviometro`; após a janela, dias ainda ausentes recebem `sem_medicao`. Nunca há `0 mm` para dias não medidos.
- **`chuva_24h_por_pico`** e **`picos_sob_radar`** passam a ser publicados no estado de clima.
- **Deslocamento das células de chuva medido pelo radar**: o coletor baixa também o quadro de ~20 min antes e mede o vetor de deslocamento por correlação na grade fina existente; sem medição confiável, `fonte_deslocamento = indisponivel` e deslocamento `0`.
- **Remoção integral do Open-Meteo**: histórico de 5 dias, malha mesoescala e vento nos focos de incêndio. Zonas sem radar deixam de receber chuva de modelo; a fumaça passa a ser sempre vertical (`vento_* = 0`).
- **Compatibilidade da Etapa 1 (exceção autorizada do Princípio VIII na PEA-0015)**: `chuva_por_pico` (depreciado) passa a conter apenas acumulados diários `medido` com `mm > 0` dos últimos 5 dias de `historico_chuva_picos`; `vento_rumo_graus`/`vento_kmh` (depreciados) espelham o deslocamento medido nas bolhas de chuva e são `0` nas de incêndio.
- **Observabilidade**: novas fontes em `saude_fontes` (`historico_cemaden`, `radar_quadro_anterior`) com alertas deduplicados no Sentry pela rotina existente; resposta da função com `picos_sem_pluviometro` e `dias_historico_registrados`.

## Capabilities

### New Capabilities
- `historico-chuva-observada`: fechamento diário de chuva medida por pluviômetro, tabela e RPC de histórico, acumulado de 24 h e compatibilidade dos campos legados.
- `deslocamento-celulas-radar`: medição do deslocamento das células de chuva entre quadros do radar.

### Modified Capabilities
- Nenhuma spec principal existente cobre o pipeline de clima neste repositório.

## Impact

- `supabase/migrations/<timestamp>_historico_chuva_picos.sql` (nova).
- `supabase/functions/sincronizar-clima-picos/`: `index.ts`, `pluviometros_cemaden.ts`, `fusao_contornos_chuva.ts`, `radar_chuva_rainviewer.ts`, `incendios_satelite.ts`, `cliente_supabase_slots.ts`, `tipos_clima.ts`; novos `historico_chuva_cemaden.ts` e `deslocamento_radar.ts`; remoção de `cliente_open_meteo.ts`.
- Submódulo `aresta_api` atualizado para os bindings da Etapa 1.
- Implantação em produção (migration e Edge Function) somente com autorização explícita do responsável.
