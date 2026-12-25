# Tasks

## 1. Diagnóstico detalhado e observabilidade dedicada no fechamento do Data Lake R2

- [x] 1.1 Escrever testes comportamentais (Red) em `arquivador_datalake_r2_test.ts` cobrindo diagnóstico compacto de horas ausentes do WeatherNext 3 (`N/24` + faixas como `00Z-03Z` e horas avulsas), diagnóstico PARDIG (`N/96` + último quadro ou `nenhum`), emissão direta de alertas `warning` ao Sentry (`fingerprint: ["datalake-r2-fechamento-incompleto", fonte]` com `extras`), preservação intacta da saúde ao vivo de `pardig`/`weathernext_3` e registro de `parcial` em `arquivamento_r2_historico`; confirmar falha dos novos testes com `deno test supabase/functions/atualizar-dados-dinamicos/arquivador_datalake_r2_test.ts`
- [x] 1.2 Implementar o diagnóstico estruturado e a separação de observabilidade em `arquivador_datalake_r2.ts`, verificando sucesso com 100% de cobertura em `deno test --allow-read --allow-env --allow-net --coverage supabase/functions/atualizar-dados-dinamicos/arquivador_datalake_r2_test.ts`

## 2. Limiar de 2 ciclos consecutivos em `saude_fontes.ts`

- [x] 2.1 Escrever teste comportamental (Red) em `saude_fontes_test.ts` verificando que `weathernext_3` e `arquivamento_r2_historico` exigem 2 ciclos consecutivos degradados para alertar via `reportarTransicoesSaudeSentry` (absorvendo 1º ciclo e disparando no 2º); confirmar falha inicial com `deno test supabase/functions/atualizar-dados-dinamicos/saude_fontes_test.ts`
- [x] 2.2 Adicionar `weathernext_3: 2` e `arquivamento_r2_historico: 2` em `CICLOS_MINIMOS_ALERTA_SENTRY_POR_FONTE` (`saude_fontes.ts`), verificando 100% de cobertura em `saude_fontes_test.ts`

## 3. Tolerância de `4 h` para rodadas principais do WeatherNext 3

- [x] 3.1 Escrever testes comportamentais (Red) em `coletor_previsao_weathernext_test.ts` cobrindo espera de rodada principal (`00/06/12/18Z`) quando rodada intermediária posterior já superou `2 h` mas a principal tem `<= 4 h` após sua janela oficial (`7h55`), e pulo definitivo quando ultrapassa `> 4 h` com posterior madura; confirmar falha inicial com `deno test supabase/functions/atualizar-dados-dinamicos/coletor_previsao_weathernext_test.ts`
- [x] 3.2 Implementar `LIMITE_RODADA_POSTERIOR_PRINCIPAL_MS = 4 h` em `coletor_previsao_weathernext.ts`, verificando 100% de cobertura em `coletor_previsao_weathernext_test.ts`

## 4. Verificação integrada, cobertura global e documentação

- [x] 4.1 Executar a suíte completa de testes, cobertura (100% nos arquivos modificados), `deno check`, `deno lint` e validações do repositório, além de conferir se `supabase/functions/atualizar-dados-dinamicos/README.md` precisa refletir a nova regra de observabilidade e tolerância

## Workflow follow-up

- Sincronizar delta specs para `openspec/specs/` e arquivar a mudança com `/openspec-archive-change`.
- Commitar, publicar branch, abrir Pull Request, aguardar CI verde e realizar merge na `main`.
