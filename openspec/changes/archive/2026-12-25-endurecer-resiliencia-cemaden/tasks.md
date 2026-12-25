# Tasks

## 1. Coleta resiliente por UF no cliente CEMADEN (`pluviometros_cemaden.ts`)

- [x] 1.1 (TDD — Red/Green/Refactor) Escrever testes comportamentais em `supabase/functions/atualizar-dados-dinamicos/pluviometros_cemaden_test.ts` (via servidor HTTP local) validando: limite de concorrência em lotes (`concorrenciaUfs`, padrão `3`), aplicação de *jitter* nas retentativas (`atrasoRetentativaMs` + `jitterMaximoMs` + `aleatorio`), *circuit-breaker* intra-lote em falha total de transporte/timeout na 1ª tentativa (sem desperdiçar 2ª tentativa nem lotes seguintes), *circuit-breaker* entre lotes em falha `HTTP 5xx`/`4xx` sem nenhum sucesso no lote, preservação de leituras parciais quando o *circuit-breaker* atua em lote posterior, e implementação correspondente em `supabase/functions/atualizar-dados-dinamicos/pluviometros_cemaden.ts`; verificar com `deno test -A --config supabase/functions/deno.json supabase/functions/atualizar-dados-dinamicos/pluviometros_cemaden_test.ts` passando 100%.

## 2. Calibragem do limiar de alerta do CEMADEN (`saude_fontes.ts`) e documentação

- [x] 2.1 (TDD — Red/Green/Refactor) Atualizar os testes em `supabase/functions/atualizar-dados-dinamicos/saude_fontes_test.ts` exigindo `3` ciclos reais consecutivos degradados (com supressão nos ciclos `1` e `2` e em ticks propagados por backoff) antes do alerta `transicao: queda` da fonte `cemaden`, alterar `CICLOS_MINIMOS_ALERTA_SENTRY_POR_FONTE.cemaden` de `2` para `3` em `supabase/functions/atualizar-dados-dinamicos/saude_fontes.ts` e atualizar a documentação em `supabase/functions/atualizar-dados-dinamicos/README.md`; verificar com `deno test -A --config supabase/functions/deno.json supabase/functions/atualizar-dados-dinamicos/saude_fontes_test.ts` passando 100%.

## 3. Verificação integrada, cobertura e conformidade SPDX

- [x] 3.1 Executar a suíte completa de `atualizar-dados-dinamicos` (incluindo `integracao_atualizar_dados_dinamicos_test.ts` e `compartilhado/`), verificar 100% de cobertura comportamental nos arquivos alterados (`pluviometros_cemaden.ts` e `saude_fontes.ts`) com `deno test --coverage` + `deno coverage`, e validar cabeçalhos SPDX com `supabase/functions/compartilhado/validador_cabecalhos_spdx_test.ts`.

## Workflow follow-up

- Sincronizar a spec delta em `openspec/specs/orquestracao-fontes-climaticas/spec.md`, validar com `openspec validate --specs` e arquivar a mudança `endurecer-resiliencia-cemaden`.
- Commitar com DCO (`git commit -s`), fazer push da branch `fix/resiliencia-cemaden-issue-41`, abrir Pull Request referenciando `Fixes #41`, aguardar o CI verde e realizar o merge.
