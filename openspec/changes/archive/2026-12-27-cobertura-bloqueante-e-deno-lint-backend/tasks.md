# Tasks

## 1. Gate Bloqueante de Cobertura LCOV (TDD)

- [x] 1.1 Escrever `supabase/functions/compartilhado/validador_cobertura_lcov_test.ts` (Red) e implementar `supabase/functions/compartilhado/validador_cobertura_lcov.ts` (Green) com cobertura comportamental integral

## 2. Saneamento de 100% dos 34 Apontamentos de `deno lint`

- [x] 2.1 Configurar seção `lint` em `supabase/functions/deno.json` e corrigir todos os apontamentos (`no-empty`, `no-unused-vars`, `no-import-prefix`, `prefer-const`, `no-control-regex`, `no-ex-assign`) até `deno lint` retornar 0 erros em todo o backend

## 3. Reforço de Cobertura em Módulos Críticos e Integração no CI

- [x] 3.1 Reforçar testes comportamentais nos módulos críticos de segurança/protocolo (`validador_escopo_arquivos.ts`, `analisador_pkt_line.ts`, `extrator_indice_epub.ts`, `validador_jwt.ts`, `verificador_assinatura_laudo.ts`)
- [x] 3.2 Integrar `deno lint` e `validador_cobertura_lcov.ts` bloqueantes em `.github/workflows/pr-code-validator.yml`, validar todos os jobs localmente, arquivar o OpenSpec e abrir PR com CI 100% verde
