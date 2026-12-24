# Proposal: Exclusão de Conta com Carência de 7 Dias, Purga Total e Smoke Tests no Backend (`PEA-0036`)

> **Governança PEA:** implementa a **PEA-0036** aprovada e integrada na `main` de `aresta_api` (`peas/PEA-0036-carencia-exclusao-conta-e-purga-total.md` + `peas/anexos/PEA-0036-anexo-tecnico.md`), consumindo os contratos de `aresta-climb/aresta_api#41`.

## Why

Hoje a exclusão de conta no `aresta_backend` (`public.excluir_minha_conta()`) apaga a conta instantaneamente sem margem de arrependimento, deixa votos de grau, comentários e alertas de segurança antigos expostos em `public.fila_interacoes` (permitindo inclusive duplicação de votos ao recriar conta), não protege `autor_id_publico` contra mutação/reivindicação do sentinela de sistema, não bloqueia escritas em outros dispositivos/Workers durante a saída e não notifica o usuário por e-mail quando a remoção se completa. Precisamos implementar no backend o ciclo de carência fixo de 7 dias, a sincronização de `idioma_preferido`, a purga diária completa via Supabase Vault + Worker R2 + Resend nos 9 idiomas e duas camadas reais de *smoke tests* (presubmit em Supabase/Postgres+PostgREST Docker com todas as migrations e pós-deploy somente-leitura).

## What Changes

- **BREAKING**: Remoção em corte limpo da RPC `public.excluir_minha_conta()`.
- Evolução de `public.perfis` com `exclusao_agendada_em`, `idioma_preferido` (BCP-47 curto validado por `CHECK`), proibição do sentinela `00000000000000` em `autor_id_publico` (com pré-checagem Fail-Fast), índice parcial para o cron diário e trigger `BEFORE INSERT OR UPDATE` protegendo tanto `exclusao_agendada_em` quanto a imutabilidade de `autor_id_publico` para papéis não privilegiados (`current_user NOT IN ('service_role', 'postgres')`, sem GUC forjável).
- Funções auxiliares `SECURITY DEFINER STABLE` no schema privado `interno` (`interno.autor_em_carencia` e `interno.alerta_exclusivo_de_autor_em_carencia`) e endurecimento de RLS em `public.perfis`, `public.cadenas` e `public.fila_interacoes` (bloqueio imediato de escritas e ocultação reversível real para `anon` e `authenticated`, incluindo `+1`s sobre alertas exclusivos de autor em carência, preservando efetivos os eventos `CONFIRMACAO_ALERTA` com `alerta_ativo = false`).
- Novas RPCs seguras `public.agendar_exclusao_minha_conta()` (retornando `JSONB` `{"exclusao_agendada_em": "..."}`, `PT404` se sem perfil), `public.cancelar_exclusao_minha_conta()` (`PT404` se perfil ausente/já purgado — sem no-op silencioso), `public.purgar_conta_agendada(p_user_id UUID)` (exclusiva `service_role`, `FOR UPDATE`, remoção segura de confirmações órfãs apenas de alertas exclusivos do autor, desvinculação de `alerta_ativo = false` em alertas alheios, limpeza de demais interações e `DELETE FROM auth.users`), e agendamento incondicional `pg_cron` (`15 4 * * *`) usando `vault.decrypted_secrets` + `pg_net` (falhando ruidosamente se extensões ou segredo faltarem).
- Evolução do Worker Cloudflare `cloudflare/app-links` (`wrangler.jsonc`, `src/index.ts`, `src/servico_midia_perfil_r2.ts` e fakes/testes): adição da rota `serving.arestaclimb.com/api/v1/admin/perfil/*` no `wrangler.jsonc`, bloqueio `403` (`CONTA_EXCLUSAO_AGENDADA`) em carência, propagação de erros `5xx` do Supabase para `502` + Sentry, paginação `cursor` no R2 e rotas administrativas autenticadas em tempo constante por `ARESTA_ADMIN_MIDIA_TOKEN` (`>= 32` chars, autenticação antes de validar path params).
- Nova Edge Function modular `supabase/functions/processar-exclusoes-agendadas/` (`supabase/config.toml` + `deno.json` + módulos puros e fakes testados): modo saúde somente-leitura (`dry_run: true`, validando segredos, Worker R2 `/saude`, colunas em `public.perfis`, catálogo OpenAPI do PostgREST e execução no-op de `purgar_conta_agendada(UUID zero)` retornando `200` ou `503`), modo `execucao` com guarda de tempo, check-ins Sentry Crons, `Idempotency-Key` no Resend nos 9 idiomas (escapando HTML de `autor_nome_publico`, zero vazamento de e-mail em logs/Sentry), limpeza de `avatar_url` se cancelada na janela pós-R2, e adiamento isolado em erro R2.
- Adição das duas camadas de *smoke tests* do backend nos workflows (`pr-code-validator.yml` com Supabase CLI / Postgres + PostgREST real em Docker aplicando **todas** as migrations + fakes HTTP locais testados para GoTrue Admin/R2/Resend; `deploy-functions.yml` com verificação pós-deploy somente-leitura `dry_run: true`).

## Capabilities

### New Capabilities
- `exclusao-conta-carencia`: Ciclo completo de agendamento de exclusão de conta (7 dias), proteção de `autor_id_publico` e `exclusao_agendada_em`, ocultação imediata via RLS com funções `SECURITY DEFINER`, bloqueio 403 e rotas admin no Worker R2, sincronização de `idioma_preferido`, purga diária transacional via `pg_cron`+Vault com Resend nos 9 idiomas (sem vazamento de PII no Sentry) e smoke tests em duas camadas no CI.

### Modified Capabilities
- Nenhuma capability existente em `openspec/specs/` tem requisitos alterados.

## Impact

- Submódulo `aresta_api` (atualizado para o commit do PR `aresta-climb/aresta_api#41`).
- `supabase/migrations/20261224000000_carencia_exclusao_conta_e_idioma_preferido.sql` e `supabase/config.toml`.
- `cloudflare/app-links/{wrangler.jsonc,src/index.ts,src/servico_midia_perfil_r2.ts}` e fakes/testes em `cloudflare/app-links/test/`.
- `supabase/functions/processar-exclusoes-agendadas/` (handler, módulos puros, clientes, fakes testados e testes comportamentais).
- `supabase/functions/compartilhado/validador_cabecalhos_spdx_test.ts`.
- `supabase/tests/smoke_exclusao_conta_docker_test.ts` (smoke test presubmit contra Supabase/Postgres + PostgREST reais em Docker).
- `.github/workflows/pr-code-validator.yml`, `.github/workflows/deploy-functions.yml` e `README.md`.
