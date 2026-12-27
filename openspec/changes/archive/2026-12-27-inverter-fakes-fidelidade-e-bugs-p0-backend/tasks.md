# Tasks

## 1. Inverter Dependências de Fakes em `compartilhado`, `gcp`, `scripts/datalake` e `atualizar-dados-dinamicos`

- [x] 1.1 Mover `sanitizarCabecalhos` e interfaces de `relator_sentry_fake.ts` → `relator_sentry.ts` e interfaces de `sentry_crons_fake.ts` → `sentry_crons.ts`, endurecendo validação de DSN e tag `servico` em ambos os Fakes; verificar testes de `compartilhado/`.
- [x] 1.2 Mover interfaces de `cliente_sentry_vm_fake.ts` → `cliente_sentry_vm.ts` (endurecendo DSN e tag `servico` no Fake), `MIME_PASTA_GOOGLE_DRIVE` e interfaces de `cliente_google_drive_fake.ts` → `cliente_google_drive.ts`, e interfaces de `cliente_r2_s3_datalake_fake.ts` → `cliente_r2_s3_datalake.ts`; verificar `gcp/vm-servicos/` e `scripts/datalake/`.
- [x] 1.3 Mover `InterfacePublicadorR2` e tipos de `publicador_r2_fake.ts` → `publicador_r2_sigv4.ts`, atualizando os 4 arquivos de produção em `atualizar-dados-dinamicos/`; verificar testes de `atualizar-dados-dinamicos/`.

## 2. Mover Fakes de `src/` para `test/` e Endurecer Fidelidade em `alertas` e `fixalog`

- [x] 2.1 Mover interfaces de `cloudflare/alertas/src/*_fake.ts` para produção (`src/index.ts`, `src/coordenador_alertas_do.ts`, `src/verificador_lojas_publicacao.ts`), mover os 3 `*_fake.ts` para `cloudflare/alertas/test/`, corrigir fidelidade de `ClienteGithubAppFake` e `ClienteSentryFake`, remover tags sintéticas `service` e `globalThis.fetch =` de `test/index.test.ts`, e reportar acionamento/falha do Resend fallback ao Sentry + validar `respDo.ok`.
- [x] 2.2 Extrair interfaces do `cloudflare/fixalog` para `src/tipos.ts`, mover `ambiente_fixalog_fake.ts` e todos os testes de `src/` para `test/`, remover código morto `src/extrator_iframes_mp4.ts` + `.test.ts`, eliminar `globalThis.fetch =` em `moderador_midia_ia_test.ts`, remover catch-all `200` de `ambiente_fixalog_fake.ts`, adicionar `AbortSignal.timeout` no `fetchExterno` CSAM e verificar `!res.ok` em `dispararAlertaSegurancaFixalog`.

## 3. Bugs P0 de Produção (`previa`, `app-links`, `feedback`, `git-proxy`, `cliente_supabase_controle`) e Zerar Allowlists

- [x] 3.1 Corrigir `cloudflare/previa`: passar `this.env` em `aoEncerrarSessao`, adicionar `AbortSignal.timeout` em todos os 6 `fetch()`, validar `banned_until` em `validador_jwt.ts` e migrar `SUPABASE_SERVICE_ROLE_KEY` → `SUPABASE_SECRET_KEY`.
- [x] 3.2 Corrigir `cloudflare/app-links` (`AbortSignal.timeout` + injeção de `fetchFn` eliminando `globalThis.fetch =` em `worker_test.ts` + Sentry em 503 de `!SERVING_BUCKET`), `cloudflare/feedback` (`no-store` em 404/5xx + Sentry em 5xx e erro de cache), `supabase/functions/git-proxy` (`AbortSignal.timeout` nos 2 `fetch`) e `cliente_supabase_controle.ts` (remover fallback `service_role`).
- [x] 3.3 Zerar `DEBITO_IMPORTS_FAKE_EM_PRODUCAO = []` e `DEBITO_FAKES_EM_SRC = []`, remover `alertas`, `app-links` e `fixalog` de `DEBITO_PADROES_PROIBIDOS_TESTES` em `validador_arquitetura_testes.ts`, e executar toda a suíte afetada + `validador_cabecalhos_spdx_test.ts` + `validador_arquitetura_testes_test.ts`.

## Workflow follow-up

- Sincronizar delta specs em `openspec/specs/qualidade-testes-backend/spec.md` e arquivar a mudança preservando cabeçalho SPDX MPL-2.0 no `.openspec.yaml`.
- Commitar com DCO (`git commit -s`), publicar a branch e abrir o PR 4 empilhado sobre a branch do PR 3 em `aresta-climb/aresta_backend`.
