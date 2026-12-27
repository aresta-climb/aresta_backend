## ADDED Requirements

### Requirement: Auditoria de Mutation Testing nos Módulos Críticos do Backend
O repositório SHALL manter `supabase/functions/compartilhado/auditor_mutacao.ts` (com teste espelhado 1:1) e o workflow `.github/workflows/auditoria-mutacao-semanal.yml` (`schedule` + `workflow_dispatch`) avaliando os 6 módulos críticos de segurança e protocolo com limiar mínimo de `80%` de mutantes eliminados.

#### Scenario: Auditoria de mutação executa sem modificar o workspace e reprova abaixo do limiar
- **WHEN** `auditor_mutacao.ts` gera mutantes semânticos para um módulo crítico (`validador_escopo_arquivos.ts`, `validador_regras_branch.ts`, `analisador_pkt_line.ts`, `extrator_indice_epub.ts`, `verificador_assinatura_laudo.ts`, `validador_jwt.ts`) e executa os testes correspondentes em sandbox isolada
- **THEN** reporta o Mutation Score e cada mutante sobrevivente (arquivo, linha e transformação), retornando código de saída diferente de zero se o score ficar abaixo do limiar mínimo configurado (`80%`)
