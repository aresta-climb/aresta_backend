# Tarefas: Edge Function `enviar-email-auth` (`PMA-0055` — PR 3a)

## 1. Higienização Compartilhada e Verificação HMAC (TDD)
- [x] 1.1 Adicionar `"webhook-signature"` a `CABECALHOS_SENSIVEIS` em `supabase/functions/compartilhado/relator_sentry.ts` e cobrir em `relator_sentry.test.ts`.
- [x] 1.2 Implementar `supabase/functions/enviar-email-auth/verificador_webhook_auth.ts` + `verificador_webhook_auth_test.ts` (TDD: assinatura HMAC-SHA256 Standard Webhooks, prefixo obrigatório `v1,whsec_`/`whsec_` com `>= 16` bytes decodificados, janela ±300 s, rotação de chaves e comparação em tempo constante).

## 2. Templates nos 9 Idiomas e Clientes de Fronteira no Orçamento `< 4500 ms` (TDD + Fakes Testados)
- [x] 2.1 Implementar `supabase/functions/enviar-email-auth/templates_email_auth.ts` + `templates_email_auth_test.ts` (paridade 1:1 com `CATALOGO_IDIOMAS_OFICIAIS_ARESTA`, cascata `perfis` → `user_metadata` → `pt-BR`, wrapper RTL interno ao `<body>` para Gmail Web, separação estrita somente-OTP em `magiclink`/`email`/`signup`/`reauthentication` vs link em `email_change`/`invite`/`recovery`, escape HTML/XSS, `email_change` simples e duplo *Secure Email Change*).
- [x] 2.2 Implementar `supabase/functions/enviar-email-auth/cliente_perfil_auth.ts`, `cliente_perfil_auth_test.ts`, `cliente_perfil_auth_fake.ts` e `cliente_perfil_auth_fake_test.ts` (`GET ROTA_CONSULTAR_PERFIS` com `timeoutMs <= 1200`, retorno `null` exclusivamente em `200 []`, erro Fail-Fast em qualquer `!ok` `4xx`/`5xx`, e `verificarSaudeBanco()`).
- [x] 2.3 Implementar `supabase/functions/enviar-email-auth/cliente_resend_auth.ts`, `cliente_resend_auth_test.ts`, `cliente_resend_auth_fake.ts` e `cliente_resend_auth_fake_test.ts` (`POST api.resend.com/emails`, `REMETENTE_EMAIL_CONTA_ARESTA`, `Idempotency-Key`, `timeoutMs <= 1500` com no máximo 1 retentativa curta `250 ms` e erro higienizado sem PII).

## 3. Manipulador HTTP, Configuração e Integração Ponta a Ponta (TDD)
- [x] 3.1 Implementar `supabase/functions/enviar-email-auth/index.ts`, `index_test.ts` e `deno.json` (`POST` Hook HMAC com validação prévia de UUID/payload/ação e `Promise.all` em `email_change` duplo, `GET` saúde autenticada, `400` para método inválido, Sentry + Fail-Fast).
- [x] 3.2 Criar teste de jornada ponta a ponta `supabase/functions/integracao_enviar_email_auth_test.ts` com micro-servidores HTTP locais reais (PostgREST, Resend e Sentry) e assinatura HMAC real.

## 4. Integração CI/CD, Guardrails SPDX e Documentação
- [x] 4.1 Registrar `[functions.enviar-email-auth]` em `supabase/config.toml` (`verify_jwt = false`).
- [x] 4.2 Atualizar `.github/workflows/pr-code-validator.yml` (matriz + `--critico verificador_webhook_auth.ts:100`), `.github/workflows/deploy-functions.yml` (matriz + `smoke-pos-deploy-enviar-email-auth`), `.github/workflows/smoke-pos-deploy-borda.yml` (sonda diária `GET`), `supabase/functions/compartilhado/validador_cabecalhos_spdx_test.ts` e `README.md`.
- [x] 4.3 Executar `deno lint`, `validador_cabecalhos_spdx_test.ts`, `validador_arquitetura_testes_test.ts`, `deno test --coverage` + `validador_cobertura_lcov.ts` (`--include="supabase/functions/enviar-email-auth/" --min-linhas 100 --min-branches 100`) e `npx openspec validate enviar-email-auth-9-idiomas`.
