# Tasks

## 1. Sanitização Física na Fronteira Pública

- [x] 1.1 Escrever testes TDD em `supabase/functions/atualizar-dados-dinamicos/sanitizador_fisico_previsao_test.ts` (Red) cobrindo clamp de ruído pequeno (sem `-0.0`), normalização angular de vento, conversão de anomalias grosseiras em ausência (`null`/`NaN`/`-1`) com agregação estruturada de anomalias, preservação de temperaturas negativas e imutabilidade do objeto original; verificar falha inicial com `deno test`.
- [x] 1.2 Implementar `supabase/functions/atualizar-dados-dinamicos/sanitizador_fisico_previsao.ts` (Green + Refactor) com cabeçalho SPDX `MPL-2.0` e verificar 100% de aprovação e cobertura em `sanitizador_fisico_previsao_test.ts`.

## 2. Guarda Pré-Publicação Espelhada no R2

- [x] 2.1 Escrever testes TDD em `supabase/functions/atualizar-dados-dinamicos/validador_contrato_dinamico_test.ts` (Red) cobrindo todas as invariantes Fail-Fast de `IndiceDinamico` e `PrevisaoPicoDetalhada` (espelhando `DecodificadorIndiceDinamico` do app); verificar falha inicial com `deno test`.
- [x] 2.2 Implementar `supabase/functions/atualizar-dados-dinamicos/validador_contrato_dinamico.ts` (Green + Refactor) com cabeçalho SPDX `MPL-2.0` e verificar 100% de aprovação e cobertura em `validador_contrato_dinamico_test.ts`.

## 3. Integração no Montador e no Orquestrador

- [x] 3.1 Atualizar `montador_dinamico_protobuf_test.ts` (TDD + limpeza de fixtures de checksum para SHA-256 hex de 64 chars) verificando sanitização em `recortarSerieParaPublicacaoPublica`, `calcularResumoDiasPrevisao` (autocura de `-0.02 × 6` já persistido em `estado_picos`), `montarPrevisaoPicoDetalhadaBinario` e bloqueio da guarda pré-publicação; integrar em `montador_dinamico_protobuf.ts` e validar com `deno test`.
- [x] 3.2 Integrar em `index.ts` o reporte deduplicado `warning` ao Sentry para anomalias físicas grosseiras (`fingerprint: ["clima-anomalia-fisica-fonte", fonteId, variavel]`), o isolamento com reporte `error` ao Sentry em caso de violação de contrato na montagem de `PrevisaoPicoDetalhada` ou `IndiceDinamico`, e validar ponta a ponta em `index_test.ts` (confirmando também que o Data Lake privado preserva o valor bruto `-0.02` original).
- [x] 3.3 Atualizar `supabase/functions/atualizar-dados-dinamicos/README.md` documentando a sanitização física na fronteira pública e a guarda pré-publicação R2.

## 4. Verificação Integral e Cobertura

- [x] 4.1 Executar `validador_cabecalhos_spdx_test.ts` e toda a suíte `deno test -A --config supabase/functions/deno.json --coverage` sobre `compartilhado/` e `atualizar-dados-dinamicos/`, verificando 100% de cobertura nos módulos novos e alterados e zero regressões.

## Workflow follow-up

- Arquivar a mudança OpenSpec (`openspec-archive-change`), sincronizando o delta em `openspec/specs/publicacao-dados-dinamicos-r2/spec.md`.
- Commitar com DCO (`git commit -s`), publicar PR com `Dispensa PEA`, aguardar CI verde, mesclar e verificar deploy e autocura dos artefatos ao vivo em `dinamico.arestaclimb.com`.
