# Proposal: Resiliência de Sentry Crons e Vigilância Ponta a Ponta do Pipeline

## Governança PEA

- **Dispensa técnica explícita de PEA:** melhoria interna de resiliência, observabilidade operacional e proteção pós-deploy no `aresta_backend`, sem criação de funcionalidade de produto nem alteração de contratos canônicos em `aresta_api` (relacionada às issues `#38`, `#46` e `#67`, substituindo a Draft PR `#64`).

## Why

A migração do orquestrador de dados dinâmicos (`sincronizar-clima-picos` → `atualizar-dados-dinamicos`) e a introdução do job diário `processar-exclusoes-agendadas-diario` expuseram três lacunas operacionais reais:
1. O cliente compartilhado de Sentry Crons (`sentry_crons.ts`) executava apenas uma tentativa HTTP sem retry e engolia falhas silenciosamente, enquanto os clientes HTTP do `aresta-alertas-worker` (`ntfy`, Discord, WAHA, Resend, Sentry, GitHub e lojas) não aplicavam `AbortSignal.timeout`, gerando incidentes de `timeout` e `missed` no monitor `aresta-alertas-worker` (issue `#46`).
2. A auditoria `public.auditar_saude_infra_clima` inspecionava apenas `status_code >= 500` e `timed_out` em `net._http_response`, ignorando respostas `4xx` (como `HTTP 401` por divergência de segredo no Vault) e falhas SQL em `cron.job_run_details`, e o workflow `deploy-functions.yml` não validava a presença de `supabase_url`/`service_role_key` no Vault nem o estado dos jobs `pg_cron` no pós-deploy.
3. Não havia vigilância externa independente do Supabase verificando se o artefato público `https://dinamico.arestaclimb.com/v1/indice.binarypb` continua sendo atualizado periodicamente — o que permitiu que o pipeline ficasse congelado sem alerta próprio do novo monitor antes do primeiro check-in.

## What Changes

- **Resiliência de check-ins Sentry Crons (`supabase/functions/compartilhado/sentry_crons.ts`):** adicionar retry exponencial curto (`3` tentativas, `500 ms` → `1.000 ms`) exclusivo para falhas transitórias (`HTTP 429`, `5xx` e erros de rede/timeout), fail-fast imediato em `4xx` definitivos e registro diagnóstico explícito sem vazar o DSN, substituindo a Draft PR `#64`.
- **Proteção contra travamento HTTP no Worker de alertas (`cloudflare/alertas/`):** aplicar `AbortSignal.timeout` (padrão `10 s`, injetável em testes) em todas as requisições HTTP externas de `aresta-alertas-worker` (`Discord`, `ntfy`, `WAHA`, `Resend`, `Sentry`, `GitHub App` e verificador de lojas), mantendo `failure_issue_threshold: 1` (nenhuma falha ocultada).
- **Smoke pós-deploy de Vault e `pg_cron` (`.github/workflows/deploy-functions.yml`):** adicionar verificação somente-leitura via Supabase Management API garantindo que `vault.secrets` contém `supabase_url` e `service_role_key` (apenas nomes, sem expor valores), que `atualizar-dados-dinamicos-10m` e `processar-exclusoes-agendadas-diario` estão ativos em `cron.job` e que a execução mais recente de cada job não está com status `failed`.
- **Auditoria completa de infraestrutura `pg_net` (`>= 400`) e `cron.job_run_details` (`failed`):** nova migration SQL substituindo em corte limpo a assinatura de `public.auditar_saude_infra_clima` para auditar `status_code >= 400 OR timed_out = true` em `net._http_response` e execuções `status = 'failed'` em `cron.job_run_details` (com cursor dedicado `ultimo_cron_run_auditado_id` em `estado_orquestrador_clima`), reportando imediatamente ao Sentry.
- **Sentinela externo de frescor na VM GCP (`gcp/vm-servicos/monitor_saude.ts`):** verificar a cada ciclo de 5 min via `HEAD https://dinamico.arestaclimb.com/v1/indice.binarypb` (com `AbortSignal.timeout(5_000)`) que o índice responde `HTTP 200` com `Last-Modified` dentro de `30 min`, emitindo alerta `error` deduplicado (transição + batimento 6 h) ao Sentry sem abortar a coleta de métricas locais da VM.

## Capabilities

### New Capabilities
*(Nenhuma capacidade nova; todas as evoluções estendem capacidades duráveis já existentes.)*

### Modified Capabilities
- `roteamento-alertas-ambientes`: exigir retry exponencial com log diagnóstico nos check-ins Sentry Crons e `AbortSignal.timeout` em todas as chamadas HTTP externas do `aresta-alertas-worker` (mantendo alerta já na primeira falha).
- `orquestracao-fontes-climaticas`: estender a auditoria `auditar_saude_infra_clima` para `HTTP >= 400` em `net._http_response` e falhas `status = 'failed'` em `cron.job_run_details`, e exigir smoke pós-deploy somente-leitura de Vault e `cron.job` em `deploy-functions.yml`.
- `infraestrutura-vm-servicos-gcp`: adicionar sentinela externo de frescor de `dinamico.arestaclimb.com/v1/indice.binarypb` (`<= 30 min`) ao `monitor-saude` com alerta `error` deduplicado ao Sentry.

## Impact

- **Código e testes afetados:**
  - `supabase/functions/compartilhado/sentry_crons.ts`, `sentry_crons_fake.ts`, `sentry_crons_test.ts`, `sentry_crons_fake_test.ts`, `validador_cabecalhos_spdx_test.ts`
  - `cloudflare/alertas/src/index.ts`, `cloudflare/alertas/src/verificador_lojas_publicacao.ts` e testes em `cloudflare/alertas/test/`
  - `supabase/migrations/20261225000000_auditar_pg_cron_e_http_4xx_infra_clima.sql`
  - `supabase/functions/atualizar-dados-dinamicos/cliente_estado_orquestrador.ts`, `cliente_estado_orquestrador_test.ts`, `index.ts`, `index_test.ts`
  - `supabase/tests/smoke_exclusao_conta_docker_test.ts`
  - `.github/workflows/deploy-functions.yml`
  - `gcp/vm-servicos/monitor_saude.ts`, `monitor_saude_test.ts`, `docker-compose.yml`, `.env.example`, `README.md`
- **Sem quebra de contratos canônicos:** zero alterações em `aresta_api`, sem novos secrets obrigatórios no GitHub ou no `.env` da VM GCP.
