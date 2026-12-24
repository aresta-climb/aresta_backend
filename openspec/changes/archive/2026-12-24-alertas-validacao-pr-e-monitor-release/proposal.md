# Proposal

## Why

A **PEA-0043** (*Proteção de Versão de Schema, Auto-Merge Seguro de Croquis e Alertas de Release do Editor*, aprovada e integrada na `main` de `aresta-climb/aresta_api`) estabeleceu duas evoluções críticas para o roteador de alertas operacionais (`aresta-alertas-worker`): (1) eliminar falsos positivos `P0` em recusas legítimas de Pull Requests do `aresta_db` causados por uma lista fixa frágil de nomes de etapas (`STEPS_RECUSA_LEGITIMA_PR`, que dessincronizou e gerou incidentes falsos como as Issues #152 e #158), substituindo-a por uma convenção estável de prefixo `[VALIDACAO_PR]`; e (2) elevar o novo workflow `Monitor de Release do Editor` (`monitor-release-editor.yml`) à criticidade máxima `P0` no canal `incidentes-prod` com encerramento automático da Issue assim que a nova release voltar ao verde na `main`.

## What Changes

- **BREAKING (corte limpo da lista fixa de etapas)**: remoção integral de `STEPS_RECUSA_LEGITIMA_PR` em `cloudflare/alertas/src/index.ts`, substituída pela constante `PREFIXO_STEP_VALIDACAO_PR = "[VALIDACAO_PR]"`. Falhas de workflows de PR do `aresta_db` (`pr-db-validator.yml`, `pr-code-validator.yml`, `pr-integrator.yml`) passam a ser ignoradas somente quando `conclusion` não for `startup_failure` nem `timed_out`, houver ao menos um step falho e **100%** dos steps falhos iniciarem com `[VALIDACAO_PR]`.
- **Classificação `P0` para o monitor de atraso de release do Editor**: inclusão de `monitor-release-editor.yml` / `"Monitor de Release do Editor"` na função de workflows críticos do `aresta_db` (junto com `deploy.yml`), roteando falhas para `incidentes-prod` com prioridade `5`, prefixo `🚨 [FALHA DE DEPLOY/CI]` e labels `emergencia` / `origem:producao` / `prioridade:p0-critica`, com auto-fechamento automático no webhook `workflow_run` `success` subsequente na `main`.

## Capabilities

### New Capabilities

### Modified Capabilities
- `roteamento-alertas-ambientes`: substitui a lista fixa de etapas de recusa legítima em PRs pelo contrato de prefixo `[VALIDACAO_PR]` (incluindo proteção contra `timed_out`) e inclui `monitor-release-editor.yml` / `"Monitor de Release do Editor"` no roteamento `P0` (prioridade `5`) com auto-fechamento em sucesso na `main`.

## Impact

- **Código alterado**: `cloudflare/alertas/src/index.ts` e `cloudflare/alertas/test/index.test.ts` (nenhuma alteração em contratos de `aresta_api`, migrations SQL ou Supabase Edge Functions).
- **Dependência coordenada de merge/deploy**: requer o merge prévio (ou coordenado) das padronizações `[VALIDACAO_PR]` em `aresta-climb/.github` e `aresta-climb/aresta_db` para que recusas legítimas de PR sejam filtradas pelo novo prefixo.
