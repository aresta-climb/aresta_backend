# Proposal

## Why

Os alertas de falhas em workflows recorrentes de validação pré-produção (Robô Caótico, Smoke Pós-Build e Mutation Testing) e etapas pré-publicação de release atualmente caem no canal de incidentes de produção (`incidentes_prod`), gerando ruído operacional. Além disso, o `aresta_backend` precisa estender a auditoria de Mutation Testing para cobrir automaticamente arquivos modificados desde a última execução sob cadência condicional (diária com commit novo, piso semanal), incorporar o `dry_run` de `processar-exclusoes-agendadas` no smoke diário de borda e executar o smoke Docker da VM GCP de forma recorrente.

## Governança PEA

- [x] **Dispensa PEA** — Melhoria interna de CI/CD, observabilidade operacional de pipelines e qualidade de testes, sem introdução de funcionalidade de produto voltada ao usuário final nem alteração de contratos em `aresta_api`.

## What Changes

- **Roteamento `bugs_pre_prod` no `aresta-alertas-worker`**: classificar falhas (`failure`, `timed_out`, `startup_failure`) de workflows recorrentes de validação pré-produção (Robô Caótico, Smoke pré-release, Mutation Testing) e falhas exclusivamente pré-publicação nos workflows de release (`release_new_app_version.yml`, `release-editor.yml`) no canal `bugs_pre_prod` (`🧪 [FALHA DE CI PRÉ-PROD]`), com auto-fechamento quando o workflow retornar a `success`.
- **Mutation Testing focado em módulos críticos + diff desde a última execução**: estender `auditor_mutacao.ts` para aceitar `--base-sha` / `--arquivos-modificados` (unindo os 6 módulos críticos com arquivos-fonte modificados que possuam teste espelhado 1:1) e atualizar `auditoria-mutacao-semanal.yml` para cadência diária condicional (executa quando `HEAD` difere do último SHA concluído ou após 7 dias, sem re-executar no mesmo SHA já falho).
- **Smoke diário de borda e Smoke Docker GCP recorrente**: adicionar verificação `dry_run` somente-leitura de `processar-exclusoes-agendadas` em `smoke-pos-deploy-borda.yml` e criar `smoke-docker-gcp-recorrente.yml` sob a mesma cadência condicional (diária se commit novo, piso semanal).

## Capabilities

### New Capabilities
<!-- Nenhuma nova capacidade autônoma; estendemos as capacidades existentes de roteamento de alertas e qualidade de testes. -->

### Modified Capabilities
- `roteamento-alertas-ambientes`: rotear falhas de workflows de validação pré-produção e etapas pré-publicação de release para o canal `bugs_pre_prod` (incluindo `timed_out` e auto-fechamento no retorno ao verde).
- `qualidade-testes-backend`: suportar seleção incremental de arquivos modificados além dos módulos críticos no `auditor_mutacao.ts`, cadência condicional diária/semanal (sem re-execução no mesmo SHA) para Mutation Testing e Smoke Docker GCP, e auditoria `dry_run` de exclusão no smoke diário de borda.

## Impact

- `cloudflare/alertas/src/index.ts`, `cloudflare/alertas/src/tipos.ts`, `cloudflare/alertas/test/index.test.ts` e `cloudflare/alertas/test/cliente_notificacao_fake.ts`
- `supabase/functions/compartilhado/auditor_mutacao.ts` e `auditor_mutacao_test.ts`
- `.github/workflows/auditoria-mutacao-semanal.yml`, `.github/workflows/smoke-pos-deploy-borda.yml`, `.github/workflows/smoke-docker-gcp-recorrente.yml`
