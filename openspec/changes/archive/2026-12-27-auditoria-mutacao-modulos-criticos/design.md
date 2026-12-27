# Design

- Motor nativo em Deno (`supabase/functions/compartilhado/auditor_mutacao.ts`) com zero dependências npm externas.
- Gera mutantes determinísticos em linhas executáveis (ignorando comentários, imports e declarações de tipo): troca `===` ↔ `!==`, `&&` ↔ `||`, `<=` → `<`, `>=` → `>`, `return false` ↔ `return true`, `valido: false` → `valido: true` e remoção de negação `!` em guardas `if (!...)`.
- Isolamento seguro: grava cada mutante em arquivo temporário dentro de `Deno.makeTempDir()` e gera um `deno.json` temporário com entrada em `imports` redirecionando o `file://` URL canônico do módulo alvo para o mutante temporário, executando `deno test --no-check --fail-fast --config <temp_deno_json> <arquivo_teste>` com concorrência controlada. Nunca edita arquivos do repositório em disco.
- Workflow `.github/workflows/auditoria-mutacao-semanal.yml` dispara toda segunda-feira (`0 10 * * 1`) e via `workflow_dispatch`, com actions pinadas por SHA e cabeçalho SPDX MPL-2.0.
