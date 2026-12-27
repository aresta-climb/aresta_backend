# Design

## Context

Veja `proposal.md`. No PR 3 criamos `validador_arquitetura_testes.ts` registrando exatamente os 17 arquivos de produção importando `*_fake.ts` e os 4 Fakes dentro de `cloudflare/*/src/`. Este PR zera esses dois débitos arquiteturais, endurece a fidelidade dos Fakes e corrige os bugs P0 de produção identificados na auditoria.

## Goals / Non-Goals

**Goals:**
- Garantir direção de dependência de mão única (`*_fake.ts --import type--> produção`) em 100% do repositório.
- Garantir que zero arquivos `*_fake.ts` residam em `cloudflare/*/src/`.
- Eliminar infidelidades dos Fakes (`ClienteGithubAppFake`, `ClienteSentryFake`, `ambiente_fixalog_fake`, `RelatorSentryFake`, `RelatorSentryCronsFake`, `ClienteSentryVmFake`) e tags sintéticas `service` em `alertas`.
- Corrigir bugs P0 de produção (`previa`, `app-links`, `feedback`, `git-proxy`, `fixalog`, `alertas`, `cliente_supabase_controle`).

**Non-Goals:**
- Desmembrar `cloudflare/previa/test/worker.test.ts` ou modularizar `app-feedback` / `atualizar-dados-dinamicos` (escopos dedicados dos PRs 5 e 6).

## Decisions

1. **Contratos vivem no módulo de produção (ou `src/tipos.ts` quando compartilhados por vários módulos de um Worker)**:
   - Em `relator_sentry.ts`, `sentry_crons.ts`, `cliente_sentry_vm.ts`, `cliente_google_drive.ts`, `cliente_r2_s3_datalake.ts`, `publicador_r2_sigv4.ts`, `verificador_lojas_publicacao.ts`, `coordenador_alertas_do.ts` e `alertas/src/index.ts`, os tipos e helpers runtime (`sanitizarCabecalhos`, `MIME_PASTA_GOOGLE_DRIVE`) são movidos para a produção, e o respectivo `*_fake.ts` reexporta os tipos via `export type { ... }` para manter ergonomia nos testes.
   - Em `cloudflare/fixalog`, todas as interfaces de ambiente/bindings vão para `src/tipos.ts`, e `ambiente_fixalog_fake.ts` + todos os testes são movidos para `test/` (eliminando também o risco de testes órfãos via barril e removendo o módulo morto `src/extrator_iframes_mp4.ts`).
2. **Corte limpo de chaves legadas (`service_role` / `SUPABASE_SERVICE_ROLE_KEY`)**:
   - Seguindo o Princípio IX, `cliente_supabase_controle.ts` aceita apenas `default` (`sb_secret_*`), e `cloudflare/previa` utiliza `SUPABASE_SECRET_KEY`.
3. **`AbortSignal.timeout` em todas as chamadas externas restantes**:
   - Aplicado explicitamente em `previa` (6 chamadas), `app-links` (4 chamadas), `git-proxy` (2 chamadas) e `fixalog` (1 chamada CSAM).

## Risks / Trade-offs

- [Risco] Mover `cloudflare/fixalog/src/*.test.ts` para `cloudflare/fixalog/test/` alterar caminhos relativos de import (`./` → `../src/`) → [Mitigação] Atualizar todos os imports, remover o barril redundante `test/worker.test.ts` e rodar a suíte completa de `cloudflare/fixalog/test/` via `deno test -A --config supabase/functions/deno.json`.
- [Risco] Endurecer `ClienteGithubAppFake`, `RelatorSentryFake` ou `ambiente_fixalog_fake` expor testes existentes que dependiam do comportamento frouxo → [Mitigação] Atualizar os respectivos testes para refletir o contrato real de produção (fail-fast).
