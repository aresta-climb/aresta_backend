# Proposal

## Why

Atualmente, `.github/workflows/pr-code-validator.yml` apenas imprime a tabela do `deno coverage` sem falhar o build em caso de queda de cobertura (cobertura meramente informativa), e não executa `deno lint` em nenhum job — permitindo o acúmulo silencioso de blocos `catch {}` vazios (`no-empty`), imports não utilizados, `no-import-prefix`, reatribuição de parâmetro de exceção (`no-ex-assign`) e regressões de cobertura em módulos críticos de segurança.

**Governança PEA**: Dispensa PEA — endurecimento interno de qualidade de código (`deno lint` bloqueante, gate bloqueante de cobertura LCOV e aumento de cobertura comportamental em módulos críticos), sem alteração de contrato público ou nova funcionalidade de produto.

## What Changes

- Configurar bloco `lint` em `supabase/functions/deno.json` (excluindo artefatos gerados `worker-configuration.d.ts`, `node_modules` e `aresta_api`, e isolando temporariamente as regras mecânicas `no-explicit-any`/`require-await` enquanto zera 100% das regras de higiene/bug).
- Corrigir todos os 34 apontamentos reais de `deno lint` (`no-empty`, `no-unused-vars`, `no-import-prefix`, `prefer-const`, `no-control-regex`, `no-ex-assign`) em `supabase/functions/`, `cloudflare/`, `gcp/` e `scripts/datalake/`.
- Criar biblioteca + CLI `supabase/functions/compartilhado/validador_cobertura_lcov.ts` (com teste unitário espelhado `validador_cobertura_lcov_test.ts`) para analisar LCOV gerado por `deno coverage --lcov` e aplicar pisos bloqueantes globais e por módulo crítico.
- Elevar a cobertura comportamental dos módulos críticos de segurança/protocolo (`validador_escopo_arquivos.ts`, `analisador_pkt_line.ts`, `extrator_indice_epub.ts`, `validador_jwt.ts`, `verificador_assinatura_laudo.ts`).
- Ativar `deno lint` bloqueante e `validador_cobertura_lcov.ts` em todos os jobs de teste de `.github/workflows/pr-code-validator.yml`.

## Capabilities

### New Capabilities
- Nenhuma nova capacidade de produto.

### Modified Capabilities
- `qualidade-testes-backend`: exigir gate bloqueante de cobertura LCOV (global e módulos críticos) e `deno lint` bloqueante no CI.

## Impact

- `supabase/functions/deno.json`
- `supabase/functions/compartilhado/validador_cobertura_lcov.ts` e `validador_cobertura_lcov_test.ts`
- `.github/workflows/pr-code-validator.yml`
- Arquivos saneados de `deno lint` e testes de cobertura reforçados em `supabase/functions/`, `cloudflare/` e `scripts/datalake/`.
