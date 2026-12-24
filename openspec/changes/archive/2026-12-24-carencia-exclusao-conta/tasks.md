# Tasks — Carência de Exclusão de Conta (7 Dias) no `aresta_backend` (`PEA-0036`)

## 1. Migration PostgreSQL, Funções `SECURITY DEFINER`, RLS, RPCs e `pg_cron`+Vault

- [x] 1.1 Criar `supabase/migrations/20261224000000_carencia_exclusao_conta_e_idioma_preferido.sql` (SPDX MPL-2.0) habilitando `pg_cron`/`pg_net`, criando schema privado `interno` (fora do PostgREST) para `interno.autor_em_carencia`, `interno.alerta_exclusivo_de_autor_em_carencia` e `interno.disparar_processar_exclusoes_agendadas()` (lendo `supabase_url` e `service_role_key` do Vault, `timeout_milliseconds := 120000`, `REVOKE ALL FROM PUBLIC, anon, authenticated`), adicionando `exclusao_agendada_em` e `idioma_preferido` em `public.perfis`, revogando `DELETE` de `authenticated` em `public.perfis`, proibindo `'00000000000000'` em `autor_id_publico`, aplicando trigger `proteger_campos_sensiveis_perfis` sem GUC, políticas RLS endurecidas, remoção de `excluir_minha_conta()`, RPCs `agendar_exclusao_minha_conta()` (`JSONB`), `cancelar_exclusao_minha_conta()` (`PT404` / HTTP 404 em 0 linhas), `purgar_conta_agendada(p_user_id UUID)` e agendamento `pg_cron` (`15 4 * * *`), validando via `validador_cabecalhos_spdx_test.ts`.

## 2. Worker Cloudflare `app-links` (`wrangler.jsonc`, Bloqueio 403 e Rotas Admin R2)

- [x] 2.1 Atualizar `cloudflare/app-links/wrangler.jsonc` adicionando a rota `serving.arestaclimb.com/api/v1/admin/perfil/*` e evoluir `BucketR2MidiaFake` (paginação `cursor`/`truncated`) e `VerificadorPerfilSupabaseFake` (estado discriminado + simulação de 5xx) com 100% de cobertura em `*_fake_test.ts`.
- [x] 2.2 Em TDD, atualizar `cloudflare/app-links/src/servico_midia_perfil_r2.ts` e `cloudflare/app-links/src/index.ts` (e testes em `servico_midia_perfil_r2_test.ts` e `worker_test.ts`) para bloquear com `403` (`CONTA_EXCLUSAO_AGENDADA`) em carência, propagar `5xx` do Supabase como `502` + Sentry, paginar limpeza no R2 e autenticar `DELETE /api/v1/admin/perfil/{autor_id_publico}/midia` e `GET /api/v1/admin/perfil/saude` em tempo constante (`token >= 32` chars) antes de validar path params, verificando 100% de cobertura com `deno test`.

## 3. Edge Function `processar-exclusoes-agendadas`

- [x] 3.1 Configurar `[functions.processar-exclusoes-agendadas]` em `supabase/config.toml` e criar `supabase/functions/processar-exclusoes-agendadas/deno.json` seguindo o padrão das funções existentes.
- [x] 3.2 Em TDD, criar `templates_email_exclusao.ts` + `templates_email_exclusao_test.ts` cobrindo os 9 idiomas da `PEA-0023` (`pt`, `en`, `es`, `fr`, `de`, `it`, `nl`, `ja`, `ar` com `dir="rtl"`), escape HTML de `autor_nome_publico` e fallbacks `pt`/`en`, verificando com `deno test`.
- [x] 3.3 Em TDD, criar `cliente_resend.ts`, `cliente_resend_fake.ts`, `cliente_resend_fake_test.ts` e `cliente_resend_test.ts` com `from: "Aresta Climb <conta@arestaclimb.com>"`, `reply_to: "contato@arestaclimb.com"`, `Idempotency-Key`, até 2 retentativas (`500 ms`, `1500 ms` injetável) em `429`/`5xx` e mensagens de erro livres de e-mail (zero PII), verificando com `deno test`.
- [x] 3.4 Em TDD, criar `cliente_midia_admin_r2.ts`, `cliente_midia_admin_r2_fake.ts`, `cliente_midia_admin_r2_fake_test.ts` e `cliente_midia_admin_r2_test.ts` consumindo `construirRotaAdminMidiaPerfil` e `ROTA_VERIFICAR_SAUDE_ADMIN_MIDIA_PERFIL` de `aresta_api`, verificando com `deno test`.
- [x] 3.5 Em TDD, criar `cliente_exclusoes_supabase.ts`, `cliente_exclusoes_supabase_fake.ts`, `cliente_exclusoes_supabase_fake_test.ts` e `cliente_exclusoes_supabase_test.ts` (consulta vencidas, limpeza de `avatar_url`, GoTrue Admin e-mail, `purgar_conta_agendada` e saúde read-only de colunas + OpenAPI PostgREST + no-op UUID zero), verificando com `deno test`.
- [x] 3.6 Em TDD, criar `index.ts` + `index_test.ts` integrando autenticação `service_role` em tempo constante, validação Fail-Fast de segredos, modo `dry_run: true` (`200` ou `503`), modo `execucao` com guarda de tempo e Sentry Crons, adiamento isolado em erro R2, limpeza de `avatar_url` em cancelamento pós-R2, conta sem e-mail e assert garantindo zero PII (e-mail) no `RelatorSentryFake`, verificando 100% de cobertura e SPDX.

## 4. Smoke Tests (Presubmit Supabase Docker e Pós-Deploy Somente-Leitura) e Documentação

- [x] 4.1 Criar `supabase/tests/smoke_exclusao_conta_docker_test.ts` (SPDX MPL-2.0) validando contra Supabase CLI (`supabase/postgres` + PostgREST + GoTrue + Storage reais com 100% das migrations) + servidores HTTP locais reais (Worker `processarRequisicaoMidiaPerfil` e servidor local Resend) toda a jornada de RLS (`anon`, A e B), `404` nas funções privadas `interno.*` via PostgREST, bloqueio de `DELETE` em `public.perfis`, `cron.job`, agendamento, cancelamento, purga vencida, desvinculação `alerta_ativo = false`, `PT404` pós-purga e adiamento em erro R2.
- [x] 4.2 Atualizar `.github/workflows/pr-code-validator.yml` (matrix `processar-exclusoes-agendadas` + job `smoke-exclusao-conta-docker` com `supabase start` incluído em `validacao-geral`), `.github/workflows/deploy-functions.yml` (matrix `processar-exclusoes-agendadas` + job pós-deploy `smoke-pos-deploy-exclusao` `dry_run: true`), `supabase/functions/compartilhado/validador_cabecalhos_spdx_test.ts` e documentação (`README.md`), verificando toda a suíte `deno test`.

## Workflow follow-up

- Submeter o plano revisado à Rodada 2 do Portão 1 (`revisor-backend`) e, após implementação, ao Portão 2.
- Arquivar a change OpenSpec após `CODIGO_APROVADO` sincronizando `openspec/specs/exclusao-conta-carencia/spec.md`.
- Abrir Draft PR em `aresta-climb/aresta_backend` referenciando `aresta-climb/aresta_api#41` e confirmar CI 100% verde (incluindo o job Docker presubmit!).
