# Proposal

## Why

A investigação da Issue #65 (`ARESTA-BACKEND-K`) evidenciou três lacunas operacionais no pipeline do Data Lake climático (`PEA-0017` / `PEA-0035`): (1) alertas de fechamento incompleto às `12:00 UTC` não informam quantas rodadas/quadros existiam nem quais horários faltaram, impedindo diferenciar *cold-start* de queda real sem abrir o `.json.gz` privado no R2; (2) registrar o fechamento incompleto via `saude_fontes` das fontes de coleta mistura integridade do arquivo de ontem com saúde da coleta ao vivo e faz `pardig_completo=false` ser silenciosamente engolido pelo filtro `ciclosMinimos: 2` de `pardig`; e (3) a regra de pulo de lacuna permanente `posteriorMadura2h` concede apenas `2h15` após a abertura da janela de uma rodada principal (`00/06/12/18Z`, `360 h`) antes de descartá-la definitivamente se a intermediária `+1h` (`48 h`) sair no horário.

**Dispensa explícita de PEA (Princípio X do `AGENTS.md`):** trata-se de melhoria técnica interna de observabilidade e resiliência de coleta no `aresta_backend`, sem alteração de contratos canônicos em `aresta_api`, sem novos artefatos ou mudanças de produto no aplicativo móvel.

## What Changes

- Enriquecer o diagnóstico de fechamento incompleto em `arquivador_datalake_r2.ts`:
  - **WeatherNext 3:** calcular rodadas presentes (`N/24`) e compactar faixas contíguas de horas UTC ausentes (ex.: `20/24 rodadas; ausentes: 00Z-03Z`).
  - **PARDIG:** reportar a contagem de quadros presentes no dia (`N/96`) e o último quadro presente (`HH:MMZ` ou `nenhum`) quando `23:45Z` estiver ausente.
- Separar a observabilidade de fechamento incompleto da saúde de coleta ao vivo (Opção B):
  - `arquivador_datalake_r2.ts` passa a emitir evento `warning` dedicado diretamente ao Sentry (`fingerprint: ["datalake-r2-fechamento-incompleto", "weathernext_3" | "pardig"]`) com `tags` e `extras` estruturados, eliminando o silenciamento de `pardig_completo=false`.
  - No `RegistroSaudeFontes`, o fechamento incompleto registra `parcial` em `arquivamento_r2_historico` (preservando `pardig` e `weathernext_3` refletindo exclusivamente a coleta ao vivo de `D+1`).
  - Adicionar `weathernext_3: 2` e `arquivamento_r2_historico: 2` em `CICLOS_MINIMOS_ALERTA_SENTRY_POR_FONTE` (`saude_fontes.ts`), evitando duplicação no mesmo tick com alertas diretos já emitidos por coletor/arquivador e absorvendo oscilações transitórias de 1 tick.
- Ampliar a tolerância de espera para rodadas principais (`00/06/12/18Z`) no `coletor_previsao_weathernext.ts`:
  - Exigir que, além da rodada posterior madura (`> 2 h`), a própria rodada principal ausente tenha ultrapassado `4 h` após sua janela mínima (`7h55`) antes de ser pulada como lacuna permanente.

## Capabilities

### New Capabilities

*(Nenhuma nova capacidade — ajustes aditivos/corretivos em capacidades existentes.)*

### Modified Capabilities

- `datalake-historico-climatico-r2`: detalhar diagnóstico de fechamento incompleto (`N/24` + faixas ausentes no WeatherNext 3; `N/96` + último quadro no PARDIG), emitir alerta dedicado ao Sentry e registrar status `parcial` em `arquivamento_r2_historico` sem sobrescrever a saúde da coleta ao vivo de `pardig` e `weathernext_3`.
- `orquestracao-fontes-climaticas`: exigir janela mínima de `4 h` após abertura para pular rodadas principais (`00/06/12/18Z`) do WeatherNext 3 diante de rodada posterior disponível e aplicar limiar de `2` ciclos consecutivos em `saude_fontes` para `weathernext_3` e `arquivamento_r2_historico`.

## Impact

- Código impactado em `supabase/functions/atualizar-dados-dinamicos/`:
  - `arquivador_datalake_r2.ts` e `arquivador_datalake_r2_test.ts`
  - `saude_fontes.ts` e `saude_fontes_test.ts`
  - `coletor_previsao_weathernext.ts` e `coletor_previsao_weathernext_test.ts`
- Nenhum impacto em `aresta_api`, migrations SQL, schema R2 (`versao_schema: 1`) ou aplicativo móvel.
