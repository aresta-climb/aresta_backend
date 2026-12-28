## MODIFIED Requirements

### Requirement: Auditoria de Mutation Testing nos Módulos Críticos do Backend
O repositório SHALL manter `supabase/functions/compartilhado/auditor_mutacao.ts` (com teste espelhado 1:1) e o workflow `.github/workflows/auditoria-mutacao-semanal.yml` (`schedule` diário condicional + `workflow_dispatch`) avaliando sempre os 6 módulos críticos de segurança e protocolo acrescidos automaticamente dos arquivos-fonte elegíveis modificados desde a última execução concluída (com teste espelhado 1:1), exigindo limiar mínimo de `80%` de mutantes eliminados e evitando re-execução no mesmo SHA antes do piso mínimo de 7 dias.

#### Scenario: Auditoria de mutação executa sem modificar o workspace e reprova abaixo do limiar
- **WHEN** `auditor_mutacao.ts` gera mutantes semânticos para um módulo crítico (`validador_escopo_arquivos.ts`, `validador_regras_branch.ts`, `analisador_pkt_line.ts`, `extrator_indice_epub.ts`, `verificador_assinatura_laudo.ts`, `validador_jwt.ts`) e executa os testes correspondentes em sandbox isolada
- **THEN** reporta o Mutation Score e cada mutante sobrevivente (arquivo, linha e transformação), retornando código de saída diferente de zero se o score ficar abaixo do limiar mínimo configurado (`80%`)

#### Scenario: Auditoria de mutação incorpora arquivos modificados desde a última execução concluída
- **WHEN** `auditor_mutacao.ts` recebe `--base-sha <sha>` ou `--arquivos-modificados <lista>` indicando arquivos-fonte TypeScript modificados com teste espelhado 1:1 correspondente
- **THEN** o auditor SHALL avaliar a união deduplicada dos 6 módulos críticos com os módulos modificados elegíveis (ignorando testes, fakes, `.d.ts` e submódulo `aresta_api`)

#### Scenario: Cadência condicional diária com piso semanal evita re-execução no mesmo SHA
- **WHEN** o agendamento diário de `auditoria-mutacao-semanal.yml` dispara na `main`
- **THEN** o workflow SHALL executar somente se o `HEAD` atual diferir do `head_sha` da última execução concluída (mesmo que tenha falhado) ou se já houverem decorrido 7 dias ou mais desde a última execução concluída

## ADDED Requirements

### Requirement: Smoke Diário de Borda com Verificação `dry_run` de Exclusão e Smoke Docker GCP Recorrente
O workflow `.github/workflows/smoke-pos-deploy-borda.yml` SHALL executar também a verificação somente-leitura (`dry_run: true`) da Edge Function `processar-exclusoes-agendadas`, e o repositório SHALL manter `.github/workflows/smoke-docker-gcp-recorrente.yml` sob cadência diária condicional (executa quando houver commit novo na `main` ou piso mínimo de 7 dias, sem re-executar no mesmo SHA) validando `docker-compose.yml`, `Caddyfile` e `gcp/tests/smoke_vm_servicos_docker_test.ts`.

#### Scenario: Smoke diário de borda audita saúde read-only da função de exclusão agendada
- **WHEN** `.github/workflows/smoke-pos-deploy-borda.yml` executa por agendamento diário, `workflow_dispatch` ou pós-deploy
- **THEN** o workflow SHALL executar o verificador HTTP de borda e, em seguida, acionar `processar-exclusoes-agendadas` com `{"dry_run":true}` exigindo HTTP `200` com `"modo":"saude"`

#### Scenario: Smoke Docker GCP recorrente valida infraestrutura da VM sob cadência condicional
- **WHEN** `.github/workflows/smoke-docker-gcp-recorrente.yml` dispara no agendamento diário e há commit novo na `main` (ou transcorreram ao menos 7 dias desde a última execução concluída)
- **THEN** o workflow SHALL validar a sintaxe do Docker Compose e do Caddyfile e executar `gcp/tests/smoke_vm_servicos_docker_test.ts`
