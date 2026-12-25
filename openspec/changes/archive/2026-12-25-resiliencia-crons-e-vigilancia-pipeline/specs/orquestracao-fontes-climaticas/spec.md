## MODIFIED Requirements

### Requirement: Guarda interna de orçamento e monitoramento via Sentry Crons
O sistema SHALL combinar *wall-clock* (`90 s`) e CPU ativa (`1.400 ms`), impor `AbortSignal.timeout`, registrar `beforeunload`, auditar no Sentry `net._http_response` (`status >= 400`/`timed_out`), `cron.job_run_details` (`status = 'failed'`) e tamanho do banco (`> 80%` de `500 MB`), emitir check-ins Sentry Crons com retry exponencial curto, reportar `HTTP 500` de configuração e validar no pós-deploy CI a integridade somente-leitura do Vault e de `cron.job`.

#### Scenario: Interrupção preventiva pela guarda de orçamento
- **WHEN** o tempo decorrido ou o tempo de CPU ativa na invocação atinge o limite preventivo (*soft deadline*) antes de iniciar uma coleta pendente
- **THEN** o sistema SHALL pular as coletas restantes sem abortar a publicação dos dados já obtidos, registrar aviso explícito no Sentry informando `decorrido_ms` e `cpu_ms` e concluir o check-in do Sentry Crons

#### Scenario: Auditoria de falhas de infraestrutura Supabase em net._http_response e tamanho do banco
- **WHEN** uma execução anterior do `pg_cron` recebeu `HTTP >= 400` (incluindo `401`/`403`/`546`/`5xx`) ou `timed_out` em `net._http_response`, ou o banco excede `80%` de `500 MB`
- **THEN** o sistema SHALL detectar via RPC privada `auditar_saude_infra_clima`, reportar o evento detalhado ao Sentry sem duplicar IDs já auditados e persistir o cursor de auditoria no estado do orquestrador

#### Scenario: Auditoria de falhas SQL em cron.job_run_details para todos os jobs agendados
- **WHEN** qualquer job `pg_cron` (incluindo `atualizar-dados-dinamicos-10m` e `processar-exclusoes-agendadas-diario`) registra `status = 'failed'` em `cron.job_run_details` após o cursor persistido
- **THEN** o sistema SHALL detectar a falha via `auditar_saude_infra_clima`, reportar o evento ao Sentry com `jobname`, `runid` e `return_message` (sem expor `command`), aplicar bootstrap seguro quando o cursor ainda não existe em banco já operacional e persistir `ultimo_cron_run_auditado_id`

#### Scenario: Check-in de erro ao abortar execução crítica ou falta de configuração
- **WHEN** faltam credenciais obrigatórias de R2 (após validação `401`) ou ocorre falha crítica não recuperável
- **THEN** o sistema SHALL reportar o erro ao Sentry, enviar check-in `error` ao Sentry Crons e responder `HTTP 500` (configuração) ou `HTTP 502` (falha crítica) preservando intactos os dados anteriores

#### Scenario: Smoke pós-deploy valida Vault e jobs pg_cron somente-leitura
- **WHEN** o workflow `deploy-functions.yml` conclui `migrate-database` e `deploy` na branch `main`
- **THEN** o job pós-deploy SHALL consultar via Supabase Management API (somente leitura, sem expor valores de segredos) confirmando a presença de `supabase_url` e `service_role_key` em `vault.secrets`, a ativação de `atualizar-dados-dinamicos-10m` e `processar-exclusoes-agendadas-diario` em `cron.job` e a ausência de status `failed` na execução mais recente desses jobs
