# Proposal

## Why

A auditoria do `aresta_backend` e o guardrail arquitetural introduzido no PR 3 identificaram três classes de risco imediato: (1) **17 arquivos de produção importam `*_fake.ts`** (incluindo 2 imports de valor em runtime em `relator_sentry.ts` e `cliente_google_drive.ts`, e 4 Fakes dentro de `cloudflare/*/src/`); (2) diversos Fakes e testes de fronteira violam a fidelidade de produção (tags sintéticas `service` em `event_alert` no `alertas`, Fakes retornando HTTP 200 em recursos/URLs inexistentes, e `RelatorSentryFake`/`ClienteSentryVmFake` ignorando DSN malformado); e (3) bugs P0 de produção em `previa` (`aoEncerrarSessao` sem `this.env`, 0/6 `fetch()` com timeout, `SUPABASE_SERVICE_ROLE_KEY` legada, falta de checagem de `banned_until`), `app-links` (0/4 `fetch()` com timeout, 503 sem Sentry), `feedback` (`Cache-Control: immutable` em 404/5xx sem Sentry), `git-proxy` (`fetch()` sem timeout), `fixalog` (`fetchExterno` CSAM sem timeout, alertas sem checar `!res.ok`, código morto `extrator_iframes_mp4.ts`), `alertas` (falhas/acionamento de fallback Resend sem Sentry) e `cliente_supabase_controle.ts` (fallback `service_role` legado).

**Governança PEA — Dispensa Técnica Explícita:** trata-se exclusivamente de inversão de dependência interna (produção → contratos), correção de bugs/invariantes P0 de confiabilidade e endurecimento da fidelidade dos Fakes, preservando integralmente todos os contratos de `aresta_api` (Via Rápida — Princípio X do `AGENTS.md`).

## What Changes

- **Inversão de dependência de 100% dos 17 arquivos de produção**: mover interfaces e constantes/helpers compartilhados (`sanitizarCabecalhos`, `MIME_PASTA_GOOGLE_DRIVE`, `Interface*`) de `*_fake.ts` para módulos de produção; mover os 3 Fakes de `cloudflare/alertas/src/` e `ambiente_fixalog_fake.ts` + testes de `cloudflare/fixalog/src/` para `test/`; remover código morto `cloudflare/fixalog/src/extrator_iframes_mp4.ts`; **zerar `DEBITO_IMPORTS_FAKE_EM_PRODUCAO` e `DEBITO_FAKES_EM_SRC` (`[]`)**.
- **Fidelidade de Fakes e remoção de mutações globais em `alertas`, `app-links` e `fixalog`**:
  - Remover tags sintéticas `["service", "aresta-editor"]` e `globalThis.fetch =` de `cloudflare/alertas/test/index.test.ts`; corrigir `ClienteGithubAppFake` e `ClienteSentryFake` para falhar/retornar 0 quando recurso não existe.
  - Eliminar `globalThis.fetch =` em `cloudflare/app-links/test/worker_test.ts` e `cloudflare/fixalog/test/moderador_midia_ia_test.ts`; remover catch-all `200` silencioso de `ambiente_fixalog_fake.ts`; validar DSN e tag `servico` em `RelatorSentryFake`, `RelatorSentryCronsFake` e `ClienteSentryVmFake`.
- **Correção de bugs P0 de produção (Princípios VIII e IX)**:
  - `cloudflare/previa`: passar `this.env` em `aoEncerrarSessao`, adicionar `AbortSignal.timeout` em todos os 6 `fetch()`, validar `banned_until` em `validador_jwt.ts` e migrar `SUPABASE_SERVICE_ROLE_KEY` → `SUPABASE_SECRET_KEY` (corte limpo).
  - `cloudflare/app-links`: adicionar `AbortSignal.timeout` em `cliente_serving_cdn.ts` e `servico_midia_perfil_r2.ts` (com injeção de `fetchFn`) e reportar ausência de `SERVING_BUCKET` (503) ao Sentry.
  - `cloudflare/feedback`: impedir `Cache-Control: immutable` em respostas `404`/`5xx` (usar `no-store`) e reportar respostas `5xx` da origem e falhas de Cache API ao Sentry.
  - `supabase/functions/git-proxy`: adicionar `AbortSignal.timeout` nas chamadas HTTP ao GitHub.
  - `cloudflare/fixalog`: adicionar `AbortSignal.timeout` em `fetchExterno` CSAM e verificar `!res.ok` em `dispararAlertaSegurancaFixalog`.
  - `cloudflare/alertas`: reportar acionamento/falha do fallback Resend ao Sentry e validar `respDo.ok`.
  - `supabase/functions/compartilhado/cliente_supabase_controle.ts`: remover fallback legado `analisado.service_role`.

## Capabilities

### New Capabilities

### Modified Capabilities

- `qualidade-testes-backend`: Zera permanentemente as listas de débito legado de imports de Fakes em produção (`DEBITO_IMPORTS_FAKE_EM_PRODUCAO = []`) e de Fakes dentro de `cloudflare/*/src/` (`DEBITO_FAKES_EM_SRC = []`), além de remover `alertas`, `app-links` e `fixalog` de `DEBITO_PADROES_PROIBIDOS_TESTES`.

## Impact

- `supabase/functions/compartilhado/`, `supabase/functions/git-proxy/`, `supabase/functions/atualizar-dados-dinamicos/`, `gcp/vm-servicos/`, `scripts/datalake/`, `cloudflare/alertas/`, `cloudflare/app-links/`, `cloudflare/feedback/`, `cloudflare/fixalog/` e `cloudflare/previa/`.
- Zero alteração em contratos públicos de `aresta_api` ou migrações SQL.
