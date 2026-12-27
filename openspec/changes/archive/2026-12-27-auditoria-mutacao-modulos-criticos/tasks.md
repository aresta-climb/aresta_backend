# Tasks

## 1. Motor Deno Nativo de Mutation Testing (TDD)

- [x] 1.1 Escrever `supabase/functions/compartilhado/auditor_mutacao_test.ts` (Red) e implementar `supabase/functions/compartilhado/auditor_mutacao.ts` (Green) com isolamento por import map temporário e cobertura comportamental integral

## 2. Workflow Semanal e Auditoria Real nos 6 Módulos Críticos

- [x] 2.1 Criar `.github/workflows/auditoria-mutacao-semanal.yml` (SPDX MPL-2.0 + SHA-pinned)
- [x] 2.2 Executar `auditor_mutacao.ts` localmente sobre os 6 módulos críticos de segurança/protocolo, matar mutantes sobreviventes relevantes reforçando testes e confirmar score >= 80%

## 3. Validação, Arquivamento e PR

- [x] 3.1 Validar `deno lint`, testes, SPDX, arquitetura e OpenSpec, arquivar a mudança, abrir PR com DCO (`-s`), aguardar CI 100% verde e realizar merge
