# Tasks

## 1. Cliente GCP Cloud Run Jobs e Fakes de Fronteira (`cloudflare/alertas`)

- [x] 1.1 Declarar em `cloudflare/alertas/src/tipos.ts` os contratos `BucketR2SomenteLeituraCompativel`, `ObjetoR2LeituraCompativel`, `MotivoFailoverCloudRun`, `OpcoesExecutarCloudRunJob`, `ResultadoExecutarCloudRunJob` e `InterfaceClienteCloudRunJobs`, além de atualizar `cloudflare/alertas/wrangler.jsonc` com o binding `DINAMICO_BUCKET` (`aresta-dinamico`) e variáveis não sensíveis do Cloud Run Job; verificar via `deno check` e `wrangler deploy --dry-run`.
- [x] 1.2 Criar em TDD os Fakes `test-only` `cloudflare/alertas/test/cliente_cloud_run_jobs_fake.ts` e `cloudflare/alertas/test/bucket_r2_leitura_fake.ts` com seus testes espelhados `cliente_cloud_run_jobs_fake.test.ts` e `bucket_r2_leitura_fake.test.ts`, verificando 100% de aprovação em `deno test`.
- [x] 1.3 Implementar em TDD `cloudflare/alertas/src/cliente_cloud_run_jobs.ts` (OAuth2 RS256 Service Account via Web Crypto `crypto.subtle` + `POST .../jobs/{job}:run` com corpo JSON estritamente `{}` vazio sem `overrides` sob `AbortSignal.timeout`) e `cloudflare/alertas/test/cliente_cloud_run_jobs.test.ts` (par RSA-2048 efêmero real, validação do body `{}`, sucesso `200`, falhas OAuth/API/rede/JSON inválido e ausência de vazamento de chave privada), verificando 100% de cobertura.

## 2. Orquestração 30 min com Failover e Smoke Semanal (`cloudflare/alertas`)

- [x] 2.1 Implementar em TDD em `cloudflare/alertas/src/vigia_workflows_recorrentes.ts` e `cloudflare/alertas/test/vigia_workflows_recorrentes.test.ts` a chave canônica derivada de `ROTA_OBTER_ESTADO_CONSENSO_META` (`aresta_api`), `ehJanelaSmokeSemanalCloudRun` (terça `09:00..09:29 UTC`) e `avaliarFrescorEstadoConsenso` (decodificando `EstadoConsensoClima` via `aresta_api` com validação estrutural Fail-Fast: `inclui_weathernext_3 === true`, `data_inicial_local` `YYYY-MM-DD`, `total_pilares_ativos >= 4`, `shards` não vazio com `caminho_relativo_versionado` consistente, idade `<= 45 min` e skew futuro `<= 5 min`), incluindo testes específicos para payload truncado pós-campo-1 e `gerado_em` no futuro; verificar 100% de cobertura.
- [x] 2.2 Implementar em TDD os 5 ramos de decisão em `cloudflare/alertas/src/index.ts` (`dispararWorkflowsAgendados30m` sem o early-return silencioso de `!clienteGithub`, e `executarCronAlertas` separando `instanteAgendadoMs` para smoke semanal vs `agoraMs` para cálculo de idade) e atualizar/ampliar `cloudflare/alertas/test/index.test.ts` (migrando o teste existente de `7,37 * * * *` para `agoraMsFn` fixo + `DINAMICO_BUCKET`, e cobrindo os 5 ramos completos via `worker.scheduled`), verificando LCOV `>= 88%/82%`.
- [x] 2.3 Atualizar `scripts/workerd/integracao_workers_workerd_test.mjs` para incluir `r2Buckets: ["DINAMICO_BUCKET"]` e exercitar `put`/`get` real via `instancia.mf.getR2Bucket("DINAMICO_BUCKET")` no teste `alertas`; verificar execução verde em `wrangler deploy --dry-run` + `ARESTA_WORKER_ALVO=alertas node --test scripts/workerd/integracao_workers_workerd_test.mjs`.

## 3. Sentinela Independente de Consenso na VM GCP (`gcp/vm-servicos`)

- [x] 3.1 Implementar em TDD em `gcp/vm-servicos/monitor_saude.ts` e `gcp/vm-servicos/monitor_saude_test.ts` a checagem externa `HEAD https://dinamico.arestaclimb.com/v2/meta/estado_consenso.binarypb` (`LIMITE_IDADE_ESTADO_CONSENSO_PADRAO_MIN = 75`, variáveis `MONITOR_URL_ESTADO_CONSENSO` e `MONITOR_LIMITE_IDADE_CONSENSO_MIN`, alerta deduplicado `chave = "pipeline_consenso_parado"` com `tags.recurso = "pipeline_consenso"` sem abortar o check-in `vm-servicos-saude`), adicionando teste de paridade estrita de `URL_INDICE_DINAMICO_PADRAO` e `URL_ESTADO_CONSENSO_PADRAO` contra `aresta_api/openapi/generated/ts/clima_dinamico.ts`; verificar LCOV `>= 94%/92%`.
- [x] 3.2 Atualizar `gcp/vm-servicos/docker-compose.yml`, `gcp/vm-servicos/.env.example` e `gcp/vm-servicos/README.md` (incluindo alinhamento da imagem `denoland/deno:alpine-2.9.10` conforme `Dockerfile.monitor`), verificando via `docker compose config -q`.

## 4. Documentação de Borda (`sem_wn3`) e Validação Integrada

- [x] 4.1 Criar `docs/regras_borda_consenso_sem_wn3.md` (Transform Rule compatível com Cloudflare Free Plan usando `eq`/`in`/`starts_with`/`concat`/`substring` preservando `?v=`, CORS do R2 `aresta-dinamico` e checklist **pré-merge** de `aresta-alertas-invoker` / `GCP_ALERTAS_CLOUD_RUN_SA_JSON`) e atualizar `README.md` raiz removendo menções obsoletas a `Open-Meteo`/`Met Norway`/`PARDIG`/`WeatherNext`/`previsao.*` na Edge Function e adicionando link direto ao guia; verificar aderência à `PMA-0068` Anexo §1.3, §2.4, §3.1 e §5.2.
- [x] 4.2 Executar bateria completa local de validação: `deno lint` global do CI, `validador_arquitetura_testes_test.ts`, `validador_cabecalhos_spdx_test.ts`, LCOV `cloudflare/alertas` e `gcp/vm-servicos`, `wrangler deploy --dry-run` + `workerd` (`alertas`) e `docker compose config -q`.

## Workflow follow-up

- Conduzir revisão adversarial Portão 1 (plano) e Portão 2 (código) via Swarm (`revisor-back-2`).
- Sincronizar delta specs e arquivar `failover-cloudrun-e-monitor-consenso` após `CODIGO_APROVADO`.
- Abrir Draft PR empilhada sobre `feat/pma-0068-orquestrador-consenso-10m` e aguardar CI 100% verde.
