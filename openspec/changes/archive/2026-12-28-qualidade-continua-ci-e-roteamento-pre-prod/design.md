# Design

## Context

Veja `proposal.md` para a motivação. Hoje o `aresta-alertas-worker` (`cloudflare/alertas/src/index.ts`) trata toda falha de `workflow_run` em branches críticas (`main`, `master`, `v*`) como `incidentes_prod`, o `auditor_mutacao.ts` executa uma lista fixa de 6 alvos e o smoke Docker GCP roda somente em PRs ou pushes sob `gcp/vm-servicos/**`.

## Goals / Non-Goals

**Goals:**
- Rotear falhas de workflows recorrentes de validação pré-produção e etapas pré-publicação de release para `bugs_pre_prod` sem perder alertas reais de produção.
- Suportar descoberta automática de arquivos TypeScript modificados desde o último SHA concluído no `auditor_mutacao.ts`, mantendo os 6 módulos críticos obrigatórios.
- Implementar cadência condicional (`HEAD != ultimo_sha` ou `>= 7 dias`, nunca re-rodando no mesmo SHA falho antes de 7 dias) nos workflows de Mutation Testing e Smoke Docker GCP.
- Cobrir `processar-exclusoes-agendadas` (`dry_run`) no smoke diário de borda.

**Non-Goals:**
- Não alterar o roteamento de `smoke-pos-deploy-borda.yml` (que testa a borda de produção e permanece em `incidentes_prod`).
- Não introduzir dependências externas no `auditor_mutacao.ts`.

## Decisions

1. **Classificação de workflows pré-produção no `aresta-alertas-worker`**:
   - Identificar por caminho/nome padronizado (`caos-recorrente`, `robo-caotico`, `smoke-pos-build`, `smoke-docker-gcp-recorrente`, `smoke-e2e-recorrente`, `auditoria-mutacao`).
   - Para workflows de release (`release_new_app_version.yml` / `release-editor.yml`), estender `ResultadoObterStepsWorkflowGithub` com `nomesJobsFalhos?: string[]` coletado diretamente da resposta já existente de `/actions/runs/{runId}/jobs` (zero chamadas extras à API GitHub!). Classifica como `bugs_pre_prod` **somente** quando `nomesJobsFalhos` não estiver vazio e todos os jobs falhos forem pré-corte/pré-publicação; caso contrário (inclusive erro ao consultar jobs), mantém `incidentes_prod` (Fail-Safe).
   - Para falhas pré-produção em branch crítica, aceitar `failure`, `timed_out` e `startup_failure` (além do auto-fechamento no `success` para o título `🧪 [FALHA DE CI PRÉ-PROD] <workflow> (<branch>)`).

2. **Resolução incremental de alvos em `auditor_mutacao.ts`**:
   - Adicionar `resolverAlvosModificados(caminhos, existeArquivo)` que mapeia arquivos `.ts` em `supabase/functions/`, `cloudflare/*/src/`, `gcp/vm-servicos/` e `scripts/datalake/` para seu teste espelhado 1:1 (`<base>_test.ts`, ou `cloudflare/<wk>/test/<nome>.test.ts` / `<nome>_test.ts`), unindo de forma deduplicada com `ALVOS_MUTACAO_CRITICOS`.
   - Em CLI, `--base-sha <sha>` consulta `git diff --name-only <sha>...HEAD` (e `--arquivos-modificados` aceita lista separada por vírgula para uso direto/testes).

3. **Cadência condicional via GitHub API no job `verificar_execucao`**:
   - Um job rápido em `ubuntu-latest` consulta `/repos/{owner}/{repo}/actions/workflows/{file}/runs?branch=main&status=completed&per_page=10` via `gh api` (ignorando o run corrente), obtendo o último `head_sha` e `created_at` concluídos.
   - Em `workflow_dispatch`, executa sempre (`deve_executar=true`). Em `schedule`, executa se não houver run anterior, se `HEAD != ultimo_sha` (exportando `sha_base_anterior=$ultimo_sha`) ou se `agora - ultimo_ts >= 7 dias`. Se `HEAD == ultimo_sha` e `< 7 dias`, pula (mesmo que o run anterior tenha falhado).

## Risks / Trade-offs

- [Aumento no número de alvos de mutação em commits grandes] → O limite padrão de mutantes por arquivo (`60`) e concorrência controlada (`4`) em `ubuntu-latest` mantêm a execução dentro do timeout (`25 min`).
- [Falha na consulta de jobs do GitHub no webhook de release] → Estratégia Fail-Safe mantém o alerta em `incidentes_prod` e reporta ao Sentry como já ocorre hoje.
