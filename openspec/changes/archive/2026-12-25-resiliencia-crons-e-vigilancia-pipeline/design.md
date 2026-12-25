# Design: Resiliência de Sentry Crons e Vigilância Ponta a Ponta do Pipeline

## Context

Veja `proposal.md` para a motivação completa. Os serviços afetados já estão em produção e compartilhando infraestrutura leve sem dependências pesadas:
- `supabase/functions/compartilhado/sentry_crons.ts` é consumido por `atualizar-dados-dinamicos`, `processar-exclusoes-agendadas` e `cloudflare/alertas/src/index.ts`.
- `cloudflare/alertas` executa um Cron Trigger `*/5 * * * *` (`executarCronAlertas`) que drena `FILA_RETENTATIVAS_ALERTAS` (KV) chamando `ClienteDiscordHttp`, `ClienteNtfyHttp`, `ClienteWahaHttp`, `ClienteResendHttp`, `ClienteSentryHttp`, `ClienteGithubAppHttp` e `VerificadorLojasPublicacaoHttp`.
- `public.auditar_saude_infra_clima` (`supabase/migrations/20261221000000_cache_cemaden_e_auditoria_infra_clima.sql`) é invocada a cada 10 min por `atualizar-dados-dinamicos`.
- `gcp/vm-servicos/monitor_saude.ts` roda a cada 5 min na VM dedicada GCP com `ControladorAlertasTransicao` (transição `queda` + batimento `persistencia_6h`) e deploy automático via `.github/workflows/deploy-gcp.yml`.

## Goals / Non-Goals

**Goals:**
- Eliminar perdas silenciosas de check-ins por falhas transitórias de transporte/Sentry (`429`/`5xx`/rede) sem mascarar falhas reais (`failure_issue_threshold` permanece `1`).
- Garantir que nenhuma chamada HTTP externa do `aresta-alertas-worker` possa prender o isolate indefinidamente sem `AbortSignal.timeout`.
- Impedir deploys silenciosamente quebrados por ausência de segredos no Supabase Vault ou `pg_cron` inativo/falho.
- Reportar ao Sentry falhas `HTTP >= 400` em `net._http_response` e falhas SQL em `cron.job_run_details` (incluindo o job diário `processar-exclusoes-agendadas-diario`) em até 10 min.
- Detectar congelamento de `https://dinamico.arestaclimb.com/v1/indice.binarypb` (`> 30 min` ou HTTP != 200) de forma externa e independente do Supabase via `monitor-saude`.

**Non-Goals:**
- Alterar contratos canônicos de `aresta_api` ou adicionar novos secrets obrigatórios no GitHub Actions ou no `.env` da VM GCP.
- Relaxar `failure_issue_threshold` do Sentry Crons para ocultar falhas isoladas.

## Decisions

1. **Retry exponencial curto e log explícito em `sentry_crons.ts` (alinhado à PR #53 de `monitor-saude`):**
   - `MAX_TENTATIVAS_SENTRY_CRONS_PADRAO = 3` e `ATRASO_BASE_RETRY_SENTRY_CRONS_MS = 500` (`500 ms` → `1.000 ms`, teto de `1,5 s` de espera total).
   - Retenta exclusivamente `HTTP 429`, `HTTP >= 500` e exceções de rede/timeout (`deveRetentarStatusHttpSentryCrons`). Falhas `4xx` definitivas encerram imediatamente na 1ª tentativa.
   - Em falha, invoca `registrarDiagnostico` (padrão `console.error`) informando status/erro, slug e status do check-in **sem jamais incluir o DSN** (evita vazamento de chave pública em logs).
   - *Alternativa descartada:* subir `failure_issue_threshold` para `2` — descartada para preservar detecção já na primeira falha real.

2. **`AbortSignal.timeout` em 100% dos clientes HTTP de `cloudflare/alertas`:**
   - Constante `TIMEOUT_HTTP_ALERTAS_PADRAO_MS = 10_000` (injetável via parâmetro opcional `timeoutMs` em cada cliente HTTP para determinismo nos testes).
   - Aplicado a `ClienteDiscordHttp`, `ClienteNtfyHttp`, `ClienteWahaHttp`, `ClienteResendHttp`, `ClienteSentryHttp`, `ClienteGithubAppHttp` e `VerificadorLojasPublicacaoHttp`.
   - Mantém o tratamento já existente de erro de rede em cada cliente, garantindo que `processarFilaRetentativas` nunca bloqueie o envio do check-in `ok` ao final do tick `scheduled`.

3. **Smoke pós-deploy somente-leitura de Vault e `pg_cron` em `.github/workflows/deploy-functions.yml`:**
   - Novo job `smoke-pos-deploy-vault-crons` (paralelo a `smoke-pos-deploy-exclusao`, após `migrate-database` e `deploy`) consultando `POST https://api.supabase.com/v1/projects/${PROJECT_ID}/database/query` com `SUPABASE_ACCESS_TOKEN`.
   - A consulta lê exclusivamente nomes (`name` em `vault.secrets` para `supabase_url` e `service_role_key` — **nunca** `secret`/`decrypted_secret`), estado `active = true` em `cron.job` (`atualizar-dados-dinamicos-10m` e `processar-exclusoes-agendadas-diario`) e verifica que a execução mais recente de cada job em `cron.job_run_details` (quando existente) não possui `status = 'failed'`.

4. **Corte limpo na assinatura de `public.auditar_saude_infra_clima` (sem overload no PostgREST):**
   - A migration `20261225000000_auditar_pg_cron_e_http_4xx_infra_clima.sql` executa `DROP FUNCTION IF EXISTS public.auditar_saude_infra_clima(BIGINT);` antes de recriar `public.auditar_saude_infra_clima(p_ultimo_id_auditado BIGINT DEFAULT 0, p_ultimo_runid_cron BIGINT DEFAULT NULL)`, evitando ambiguidade `PGRST203` no PostgREST.
   - Em `net._http_response`, amplia o filtro para `status_code >= 400 OR timed_out = true` (passando a capturar `401`/`403`/`404`).
   - Em `cron.job_run_details` (`LEFT JOIN cron.job`), quando `p_ultimo_runid_cron IS NULL`, apenas retorna `maior_runid_cron = COALESCE(MAX(runid), 0)` e `falhas_cron = []` (bootstrap seguro em bancos existentes com histórico já resolvido, sem disparar spam retroativo no primeiro tick após o deploy). Quando `p_ultimo_runid_cron >= 0`, retorna até `10` falhas `lower(COALESCE(status, '')) = 'failed'` com `runid > p_ultimo_runid_cron` (`left(COALESCE(return_message, ''), 300)`, sem expor `command`).
   - No orquestrador (`atualizar-dados-dinamicos/index.ts`), `ultimo_cron_run_auditado_id` é salvo em `estadoOrq.cache_estado_tempo_real`: se ausente e `ultimo_http_response_auditado_id > 0` (upgrade de produção), envia `null` para bootstrap; em banco novo/testes (`cursorAnterior === 0`), envia `0` para auditar desde o primeiro registro.

5. **Sentinela externo de frescor em `gcp/vm-servicos/monitor_saude.ts`:**
   - Nova função `coletarSaudePipelineDinamico(urlIndice, agoraMs, opcoes)` executando `HEAD` com `AbortSignal.timeout(5_000)` (injetável via `fetchFn`), retornando `{ url, disponivel, statusHttp, ultimoModificadoIso, idadeMinutos, erro }`.
   - Executada em paralelo às métricas locais da VM com isolamento de falha: erro de rede, status `!= 200`, cabeçalho `Last-Modified` ausente/inválido ou idade `> limiteIdadeIndiceMin` (padrão `30 min`) gera `AlertaSaudeVm` com `chave: "pipeline_dinamico_parado"`, `nivel: "error"`, `tags: { recurso: "pipeline_dinamico" }` — aproveitando automaticamente `ControladorAlertasTransicao` (alerta imediato na queda + batimento de 6 h + reset na recuperação) sem interromper os check-ins `vm-servicos-saude`.
   - Variáveis opcionais `MONITOR_URL_INDICE_DINAMICO` (padrão `https://dinamico.arestaclimb.com/v1/indice.binarypb`) e `MONITOR_LIMITE_IDADE_INDICE_MIN` (padrão `30`) expostas em `docker-compose.yml` com defaults e documentadas em `.env.example` e `README.md`.

## Risks / Trade-offs

- **Retry de 3 tentativas em `sentry_crons.ts` soma até `1,5 s` em caso de queda total da ingestão do Sentry** → Totalmente seguro dentro dos budgets (`5 min` no cron da Cloudflare e `90 s` na Edge Function) e evita falsos `missed` por piscadas de rede.
- **Bootstrap `p_ultimo_runid_cron = NULL` no 1º tick após upgrade de produção** → Evita disparar alertas retroativos para as 45 falhas já resolvidas de `2026-12-24/25`, mantendo cobertura imediata para 100% das execuções novas (`runid > 3146`) e para bancos zerados (`cursorAnterior === 0`).
- **`HEAD` em `dinamico.arestaclimb.com/v1/indice.binarypb` na VM GCP** → Pode falhar caso a própria VM perca saída à internet (situação que também afeta `cloudflared`/Sentry); o isolamento evita quebrar a coleta de RAM/disco/contêineres.
