# Design

## 1. Validador de Cobertura LCOV (`validador_cobertura_lcov.ts`)

- Módulo Library-First em `supabase/functions/compartilhado/validador_cobertura_lcov.ts` com 1:1 `validador_cobertura_lcov_test.ts`:
  - `analisarLcov(conteudo)`: extrai por arquivo (`SF:`) linhas encontradas (`LF:` / `DA:`), linhas cobertas (`LH:` / `DA:*,>0`), branches encontrados (`BRF:` / `BRDA:`) e branches cobertos (`BRH:` / `BRDA:*,*,*,>0`), normalizando separadores Windows/POSIX.
  - `avaliarLimitesCobertura(arquivos, opcoes)`: calcula percentuais agregados (linhas e branches) e verifica pisos específicos por sufixo/caminho de módulo crítico (`--critico caminho:minLinhas`), retornando lista detalhada de violações.
  - `executarCliValidadorCobertura(args, deps)`: CLI leve acionada no CI sobre `${COV_DIR}/lcov.info` gerado por `deno coverage --lcov --output=...`.

## 2. Configuração e Saneamento do `deno lint`

- Adiciona seção `"lint"` em `supabase/functions/deno.json` excluindo `**/node_modules/**`, `**/worker-configuration.d.ts` e `aresta_api/**`, e mantendo ativas todas as regras padrão de higiene e segurança (`no-empty`, `no-unused-vars`, `no-ex-assign`, `no-import-prefix`, `prefer-const`, `no-control-regex`, `no-var`, `ban-types`, `no-empty-interface`), excluindo apenas `no-explicit-any` e `require-await` nesta etapa.
- Remove blocos `catch {}` mudos e substitui regexes de caractere de controle por função pura `possuiCaractereControle(texto)` baseada em `charCodeAt`.
- Adiciona job/passo `deno lint --config supabase/functions/deno.json supabase/functions cloudflare gcp scripts/datalake` em `.github/workflows/pr-code-validator.yml`.
