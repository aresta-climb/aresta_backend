# Tasks

## 1. Propagação de rastreabilidade de commit (`git_sha`) nas Issues e alertas

- [x] 1.1 Escrever testes em TDD (Red) em `cloudflare/alertas/test/classificador_ambiente_sentry.test.ts` cobrindo `git_sha` hexadecimal válido + `git_commit_data`, fallback por tags `commit`/`git_commit` e `contexts.app.git_sha`, sufixo `-dirty`, SHA não-hexadecimal, ausência de `release` com commit presente e omissão limpa quando não há commit; confirmar falha inicial e implementar a extração/formatação em `cloudflare/alertas/src/classificador_ambiente_sentry.ts` verificando `deno test -A cloudflare/alertas/test/classificador_ambiente_sentry.test.ts` (Green).

## 2. Coordenação atômica do reprocessamento agendado (`scheduled`) via Durable Object

- [x] 2.1 Escrever testes comportamentais em TDD (Red) em `cloudflare/alertas/test/index.test.ts` cobrindo: (a) `processarFilaRetentativas` com `COORDENADOR_ALERTAS_DO` encaminhando item `criar_issue_emergencia` com `classificacaoSentry` para o DO `sentry:<idIssueSentry>`, serializando com webhook simultâneo e persistindo o ponteiro no SQLite; (b) rejeição HTTP `404` de requisições externas na borda para `POST /interno/reprocessar-issue-sentry`; e (c) preservação do fluxo sem DO quando ausente; implementar a rota interna protegida e o encaminhamento em `cloudflare/alertas/src/index.ts`, verificando `deno test -A cloudflare/alertas/test/index.test.ts` (Green).
- [x] 2.2 Atualizar a documentação pertinente (`cloudflare/alertas/README.md` ou `README.md` se aplicável) descrevendo a propagação de `git_sha`/`git_commit_data` e a coordenação de retries via Durable Object, e verificar a suíte completa de testes + cobertura (`deno test -A --coverage`) e validação de cabeçalhos SPDX no `aresta_backend`.

## Workflow follow-up

- Sincronizar delta specs e arquivar a mudança `rastreabilidade-commit-issues-e-retry-do`.
- Abrir Pull Request com DCO (`Signed-off-by`), aguardar CI verde e realizar merge na `main`.
