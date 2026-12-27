## ADDED Requirements

### Requirement: Gate Bloqueante de Cobertura LCOV e `deno lint` no CI
O workflow `.github/workflows/pr-code-validator.yml` MUST executar `deno lint --config supabase/functions/deno.json` de forma bloqueante e validar a cobertura LCOV via `supabase/functions/compartilhado/validador_cobertura_lcov.ts` aplicando pisos mínimos de linhas/branches por job e pisos estritos para módulos críticos de segurança e protocolo.

#### Scenario: Regressão de cobertura ou violação de lint bloqueia Pull Request no CI
- **WHEN** um Pull Request reduz a cobertura abaixo do piso configurado ou introduz erro de `deno lint` (`no-empty`, `no-unused-vars`, `no-ex-assign`, `no-import-prefix`, `prefer-const`, `no-control-regex`)
- **THEN** o `validador_cobertura_lcov.ts` ou o `deno lint` reporta os arquivos afetados e encerra com código de saída diferente de zero
