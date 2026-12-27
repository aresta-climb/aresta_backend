# Design

## Context

Veja `proposal.md`. `aresta_backend` utiliza Deno 2.x com `supabase/functions/deno.json` como import map canônico (`@std/assert`, `@sentry/cloudflare`, etc.). O workflow `.github/workflows/pr-code-validator.yml` executa `supabase/functions/compartilhado/` em todos os jobs de Edge Functions, tornando `compartilhado/validador_arquitetura_testes_test.ts` o ponto ideal para o guardrail arquitetural contínuo.

## Goals / Non-Goals

**Goals:**
- Introduzir `validador_arquitetura_testes.ts` + `_test.ts` (100% coberto sobre diretórios temporários reais + repositório real) sem misturar responsabilidades em `validador_cabecalhos_spdx.ts`.
- Eliminar já neste PR os 26 imports legados de `deno.land/std@`, padronizar `package.json`/`deno.json` dos Workers e declarar `preview_urls: false` em todos os 7 Workers.
- Ativar `--coverage` + `deno coverage` no CI de PR sem quebrar as verificações existentes em `validador_cabecalhos_spdx_test.ts`.

**Non-Goals:**
- Refatorar os 17 imports `produção → *_fake.ts`, corrigir bugs P0 ou sanear `previa`/`app-feedback`/`atualizar-dados-dinamicos` (escopos dos PRs 4, 5 e 6, que drenarão as listas fechadas de débito legado até zerá-las).

## Decisions

1. **Listas fechadas de débito legado com erro para entradas obsoletas**:
   - Separadas em 4 listas pequenas e explícitas (`DEBITO_IMPORTS_FAKE_EM_PRODUCAO`, `DEBITO_FAKES_EM_SRC`, `DEBITO_SEM_ESPELHAMENTO_1_1`, `DEBITO_PADROES_PROIBIDOS_TESTES`).
   - Cada PR seguinte (PR 4, PR 5, PR 6) remove exatamente os itens que saneia; se esquecer de remover, o próprio teste falha avisando que a entrada ficou obsoleta.
2. **Migração imediata dos 26 imports de `deno.land/std@` → `@std/assert`**:
   - Como `supabase/functions/deno.json` já mapeia `"@std/assert": "jsr:@std/assert@^1.0.6"`, migrar esses 26 imports agora é mecânico, seguro e permite proibir `deno.land/std@` sem nenhuma allowlist desde o PR 3.
3. **Coleta de cobertura via diretório temporário no CI (`$RUNNER_TEMP`)**:
   - Passar `--coverage="$RUNNER_TEMP/cov-..."` + `deno coverage "$RUNNER_TEMP/cov-..." --exclude="_test\.ts$|\.test\.ts$|_fake\.ts$|aresta_api"` em `pr-code-validator.yml`, preservando o texto exato dos comandos verificados por `validador_cabecalhos_spdx_test.ts`.

## Risks / Trade-offs

- [Risco] `validador_cabecalhos_spdx_test.ts` verifica strings exatas em `pr-code-validator.yml` → [Mitigação] Manter intactas as linhas verificadas (`deno test -A --config supabase/functions/deno.json gcp/tests/smoke_vm_servicos_docker_test.ts`, `RES_DATALAKE`, `SUPABASE_PUBLISHABLE_KEY`, etc.) e rodar `validador_cabecalhos_spdx_test.ts` integralmente antes do commit.
- [Risco] Algum arquivo `.ts` de `cloudflare/` sem `deno.json` ou importando símbolos diferentes de `std@0.192.0/testing/asserts.ts` (ex.: `assertEquals`, `assertStringIncludes`, `assertRejects`) → [Mitigação] Confirmar que todos os símbolos importados existem em `@std/assert` rodando toda a suíte Deno local.
