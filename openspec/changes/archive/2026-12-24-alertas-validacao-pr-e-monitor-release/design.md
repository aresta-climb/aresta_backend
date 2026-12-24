# Design

## Context

Ver `proposal.md` e `PEA-0043` (+ Anexo Técnico, seções 5.3 e 6.2). Em `cloudflare/alertas/src/index.ts`:
- `STEPS_RECUSA_LEGITIMA_PR` (`:1500-1508`) é um `Set<string>` hardcoded com nomes literais que dessincronizou quando steps foram renomeados, causando falsos `P0` (Issues #152 e #158). Além disso, `:1647` não bloqueava `conclusao === "timed_out"`, e `:1628-1639` silenciava falhas de `obterStepsFalhosWorkflowRun` (`!resSteps.sucesso`) sem reportar ao Sentry nem explicar a causa no corpo da Issue.
- `ehWorkflowDeployArestaDb` (`:1510-1525`, chamada em `:1615` e `:2607`) identifica apenas `deploy.yml` como workflow crítico `P0` (`prioridadeNtfy: 5`, prefixo `🚨 [FALHA DE DEPLOY/CI]`).

## Goals / Non-Goals

**Goals:**
- Remover 100% da lista fixa `STEPS_RECUSA_LEGITIMA_PR` (corte limpo, Princípio VIII) em favor de `PREFIXO_STEP_VALIDACAO_PR = "[VALIDACAO_PR]"`.
- Exigir `conclusao !== "startup_failure" && conclusao !== "timed_out"` e `nomesStepsFalhos.length > 0 && nomesStepsFalhos.every((nome) => nome.startsWith(PREFIXO_STEP_VALIDACAO_PR))` para ignorar falhas de PR.
- Observabilidade obrigatória (Princípios VII e VIII): quando `obterStepsFalhosWorkflowRun` retornar `sucesso: false`, acionar `relatarErroSentry` (`env.relatorSentry`) e registrar `falha ao consultar steps: <erro>` no resumo de etapas do alerta/Issue (fail-closed -> `P0` com diagnóstico claro).
- Evoluir `ehWorkflowDeployArestaDb` → `ehWorkflowCriticoArestaDb` (nos call sites `:1615` e `:2607`, renomeando `ehDeployDb` → `ehCriticoDb`) para incluir `monitor-release-editor.yml` / `"Monitor de Release do Editor"` **restrito a branches críticas (`ehBranchProducaoOuRelease(branch)`)**, garantindo prioridade `5` no `ntfy`, canal `incidentes_prod`, Issue `P0` (`🚨 [FALHA DE DEPLOY/CI] Monitor de Release do Editor (main)`) e encerramento automático ao concluir `success` na `main`.
- Atualizar `docs/acompanhamento_alertas_celular.md` e manter 100% de cobertura comportamental via Fakes determinísticos (incluindo controle granular de falha de steps em `ClienteGithubAppFake` + `cliente_notificacao_fake.test.ts`).

**Non-Goals:**
- Não alterar `supabase/functions/create-pr`, `git-proxy` nem contratos de `aresta_api`.
- Não manter fallback legado para nomes antigos sem prefixo `[VALIDACAO_PR]`.
- Não disparar `P0` para `workflow_dispatch` do `monitor-release-editor.yml` em branches de feature/teste (que não seriam auto-fechadas pelo push de `version.py` na `main`).

## Decisions

1. **Constante de prefixo `PREFIXO_STEP_VALIDACAO_PR = "[VALIDACAO_PR]"`**:
   - *Motivo:* desacopla completamente o Worker de mudanças de redação nos steps dos workflows.
2. **Restrição de `monitor-release-editor.yml` a `ehBranchProducaoOuRelease(branch)`**:
   - *Motivo:* a PEA-0043 §6.2 define falha na `main` como gatilho `P0` e auto-fechamento no push de `editor/core/version.py` na `main`. Exigir branch crítica evita abrir Issues `P0` órfãs caso alguém dispare o workflow manualmente em uma branch `feat/*`.
   - *Nota:* `deploy.yml` continua crítico em qualquer branch (comportamento preservado); `monitor-release-editor.yml` exige `ehBranchProducaoOuRelease(branch)`.
3. **Observabilidade na falha da API de steps (`!resSteps.sucesso`)**:
   - *Motivo:* sob o contrato de prefixo, lista vazia de steps resulta em `P0` (fail-closed). Reportar ao Sentry via `relatarErroSentry` e incluir o erro no corpo do alerta/Issue evita mascarar expiração de token ou HTTP 5xx da API do GitHub como falha misteriosa de PR.
   - *Suporte em Fake:* adicionar `definirFalhaStepsWorkflowRun(mensagemErro: string | null)` em `ClienteGithubAppFake` (com teste espelhado em `cliente_notificacao_fake.test.ts`) para simular falha isolada na consulta de steps sem derrubar a abertura da Issue.

## Risks / Trade-offs

- **Janela de transição no deploy do Worker** → *Mitigação:* ordem coordenada de merge `.github` → `aresta_db` → `aresta_backend`.
- **Mutantes em `timed_out`/`startup_failure`** → *Mitigação:* testes exercitam ambos com **todos** os steps contendo `[VALIDACAO_PR]`, garantindo que a guarda de conclusão é necessária para emitir `P0`.
