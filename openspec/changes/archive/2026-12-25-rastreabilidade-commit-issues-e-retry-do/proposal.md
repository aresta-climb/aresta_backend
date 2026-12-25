# Proposal

## Why

A análise das issues `#99`, `#100`, `#101` e `#102` do `aresta_app` revelou duas lacunas residuais no roteador central de alertas (`aresta-alertas-worker`): (1) builds `-dev` diferentes compartilham a mesma string de `release` (ex.: `0.7.4-dev+115`), dificultando identificar rapidamente na Issue do GitHub e nos alertas se o erro veio de um APK desatualizado sem abrir o Sentry; e (2) o reprocessamento agendado (`processarFilaRetentativas` no Cron `scheduled`) cria/atualiza Issues do Sentry fora do `CoordenadorAlertasDurableObject`, sem entrar na fila FIFO nem atualizar o ponteiro canônico no SQLite do Durable Object.

> **Dispensa técnica de PEA (`AGENTS.md` Princípio X):** esta mudança é um endurecimento operacional/observabilidade interno do `aresta-alertas-worker` sem alterar funcionalidades de produto nem contratos públicos em `aresta_api`.

## What Changes

- **Propagação de rastreabilidade de commit (`git_sha` / `git_commit_data`) até o GitHub e alertas:**
  - Estender `classificarOcorrenciaSentry` em `cloudflare/alertas/src/classificador_ambiente_sentry.ts` para extrair metadados de commit do evento Sentry (`git_sha`, `commit`, `git_commit` nas tags ou `contexts.app.git_sha`, além de `git_commit_data` opcional), reconhecendo sufixo `-dirty` de working tree local sujo.
  - Exibir a linha `- **Commit:** ...` no `corpoIssueMarkdown` (com link clicável para `https://github.com/<repositorio>/commit/<sha>` quando o SHA hexadecimal for válido, data do commit e marcador de árvore suja quando presente) e anexar o identificador curto ao campo `Release` no `resumoAlertaTexto` (Discord/`ntfy`).
- **Coordenação atômica do reprocessamento agendado (`scheduled`) via Durable Object:**
  - Rotear o reprocessamento de itens `criar_issue_emergencia` com `classificacaoSentry` em `processarFilaRetentativas` através do `CoordenadorAlertasDurableObject` (`idFromName("sentry:<idIssueSentry>")`) via rota interna protegida (nunca exposta ao tráfego HTTP público da borda), garantindo serialização FIFO com webhooks simultâneos e persistência do ponteiro canônico no SQLite do Durable Object.
- **Testes comportamentais em TDD (100% de cobertura) e atualização de documentação (`README.md`).**

## Capabilities

### New Capabilities

*(Nenhuma nova capacidade — evolui os requisitos da capacidade existente.)*

### Modified Capabilities

- `roteamento-alertas-ambientes`: incluir metadados de commit (`git_sha` / `git_commit_data`) no corpo das Issues GitHub e resumos de alerta, e exigir que o reprocessamento agendado (`scheduled`) de Issues do Sentry execute serializado via `CoordenadorAlertasDurableObject` com persistência no SQLite.

## Impact

- `cloudflare/alertas/src/classificador_ambiente_sentry.ts` e `cloudflare/alertas/test/classificador_ambiente_sentry.test.ts`
- `cloudflare/alertas/src/index.ts` e `cloudflare/alertas/test/index.test.ts`
- `cloudflare/alertas/src/coordenador_alertas_do.ts` (se necessário para contrato de rota interna / guarda de acesso)
- `cloudflare/alertas/README.md` (se aplicável)
- `openspec/specs/roteamento-alertas-ambientes/spec.md`
