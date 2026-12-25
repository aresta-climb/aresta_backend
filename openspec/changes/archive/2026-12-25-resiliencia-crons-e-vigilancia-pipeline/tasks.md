# Tasks — Resiliência de Sentry Crons e Vigilância Ponta a Ponta do Pipeline

## 1. Resiliência de Check-ins Sentry Crons e Timeouts no Worker de Alertas (Issue #46)

- [x] 1.1 (TDD Red → Green) Evoluir `supabase/functions/compartilhado/sentry_crons.ts`, `sentry_crons_fake.ts`, `sentry_crons_test.ts` e `sentry_crons_fake_test.ts` com retry exponencial curto (`3` tentativas, `500 ms` → `1.000 ms`, exclusivo para `429`/`5xx`/rede), fail-fast em `4xx` definitivos, diagnóstico explícito sem vazar DSN e referências atualizadas para `atualizar-dados-dinamicos`, verificando 100% de cobertura com `deno test --coverage`.
- [x] 1.2 (TDD Red → Green) Adicionar `AbortSignal.timeout` (padrão `10 s`, injetável via `timeoutMs`) em todos os clientes HTTP de `cloudflare/alertas/src/index.ts` e `cloudflare/alertas/src/verificador_lojas_publicacao.ts` com testes espelhados em `cloudflare/alertas/test/index.test.ts` e `cloudflare/alertas/test/verificador_lojas_publicacao.test.ts`, verificando `deno test` 100% verde e `failure_issue_threshold` padrão `1` preservado.

## 2. Smoke Pós-Deploy de Vault e `pg_cron` no CI

- [x] 2.1 (TDD Red → Green) Atualizar `supabase/functions/compartilhado/validador_cabecalhos_spdx_test.ts` e `.github/workflows/deploy-functions.yml` adicionando o job somente-leitura `smoke-pos-deploy-vault-crons` via Supabase Management API (`/database/query`) para validar a existência dos nomes `supabase_url` e `service_role_key` em `vault.secrets`, ativação de `atualizar-dados-dinamicos-10m` e `processar-exclusoes-agendadas-diario` em `cron.job` e ausência de `status = 'failed'` na última execução de cada job, verificando `validador_cabecalhos_spdx_test.ts` 100% verde.

## 3. Auditoria Completa de `net._http_response` (`>= 400`) e `cron.job_run_details` (`failed`)

- [x] 3.1 Criar `supabase/migrations/20261225000000_auditar_pg_cron_e_http_4xx_infra_clima.sql` (SPDX MPL-2.0) removendo a assinatura antiga `auditar_saude_infra_clima(BIGINT)` e recriando `auditar_saude_infra_clima(BIGINT, BIGINT)` auditando `status_code >= 400 OR timed_out = true` em `net._http_response` e `status = 'failed'` em `cron.job_run_details` (com bootstrap quando `p_ultimo_runid_cron IS NULL`, sem expor `command`), validando com `validador_cabecalhos_spdx_test.ts` (`escopo migracoes SQL`).
- [x] 3.2 (TDD Red → Green) Atualizar `supabase/functions/atualizar-dados-dinamicos/cliente_estado_orquestrador.ts`, `cliente_estado_orquestrador_test.ts`, `index.ts`, `index_test.ts` e `supabase/tests/smoke_exclusao_conta_docker_test.ts` para trafegar `ultimo_cron_run_auditado_id`, bootstrap seguro em upgrade e reporte ao Sentry de falhas `cron.job_run_details` e `HTTP >= 400` de `pg_net`, verificando 100% de cobertura nos módulos alterados.

## 4. Sentinela Externo de Frescor do Índice Dinâmico na VM GCP

- [x] 4.1 (TDD Red → Green) Evoluir `gcp/vm-servicos/monitor_saude.ts`, `monitor_saude_test.ts`, `docker-compose.yml`, `.env.example` e `gcp/vm-servicos/README.md` com verificação `HEAD https://dinamico.arestaclimb.com/v1/indice.binarypb` (`AbortSignal.timeout(5_000)`, idade máxima `30 min`) emitindo alerta `error` deduplicado (`pipeline_dinamico_parado`) sem interromper a coleta local da VM, verificando `deno test --coverage` 100% verde em `gcp/vm-servicos/`.

## 5. Validação Integrada do Repositório

- [x] 5.1 Executar a suíte completa Deno (Edge Functions, compartilhado, SPDX, GCP e 6 Cloudflare Workers), `deno check`, `deno lint` e verificação de cobertura 100% nos arquivos alterados, confirmando 0 falhas.

## Workflow follow-up

- Sincronizar delta specs e arquivar a mudança OpenSpec (`openspec-archive-change`), validando `openspec validate --specs`.
- Abrir Pull Request com DCO (`git commit -s`), fechar a Draft PR `#64` referenciando a nova PR, aguardar CI 100% verde e realizar o merge.
- Remover o monitor legado vazio `sincronizar-clima-picos` e resolver a issue legada `ARESTA-BACKEND-A` no Sentry, e validar o deploy pós-merge na `main`.
