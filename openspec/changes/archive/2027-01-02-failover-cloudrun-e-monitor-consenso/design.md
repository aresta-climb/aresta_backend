# Design — Failover Cloud Run Jobs, Monitor de Consenso e Regras de Borda (`PMA-0068` — Fatia 2)

## Context

Veja `proposal.md` para motivação e escopo. Esta Fatia 2 de `aresta_backend` empilha sobre a Fatia 1 (`aresta-climb/aresta_backend#164`, onde `aresta_api` já está em `aba4cc169fd368e3eb0adf53894466d3faf0cc28`) e cobre duas superfícies operacionais independentes do mesmo ecossistema:
1. O Worker `cloudflare/alertas` (`aresta-alertas-worker`), que já dispara o cron determinístico `7,37 * * * *` via `workflow_dispatch` para `aresta-climb/aresta_pipelines/coletar-datalake-estendido.yml`.
2. O daemon `gcp/vm-servicos/monitor_saude.ts`, que vigia de forma independente a VM GCP e o frescor de `v1/indice.binarypb` na CDN (`HEAD`, `<= 30 min`).

## Goals / Non-Goals

**Goals:**
- Garantir continuidade automática da geração do consenso ONNX (`30 min`) mesmo durante indisponibilidade ou atraso severo dos runners do GitHub Actions, via failover para o GCP Cloud Run Job `aresta-pipelines-producao`.
- Exercitar automaticamente o caminho de failover uma vez por semana (terça-feira `09:07 UTC`) para detectar drift de segredos ou IAM antes de um incidente real.
- Vigiar de forma independente (fora da Cloudflare) o frescor de `v2/meta/estado_consenso.binarypb` (`> 75 min`) na VM GCP.
- Documentar a Cloudflare Transform Rule gratuita de geo-roteamento (`sem_wn3` para os 9 países restritos), CORS do R2 e provisionamento da Service Account `aresta-alertas-invoker`.

**Non-Goals:**
- Não altera Edge Functions do Supabase nem o Worker `painel-api` (já concluídos na Fatia 1 `#164`).
- Não altera `Dockerfile.monitor`, `Caddyfile` nem `deploy-gcp.yml` (nenhum arquivo `.ts` novo é adicionado em `gcp/vm-servicos/`).
- Não provisiona recursos manuais diretamente no painel GCP ou Cloudflare (documentados passo a passo como **pré-requisitos obrigatórios pré-merge** da Onda 4 conforme `PMA-0068` Anexo §5.2).

## Decisions

1. **Decodificação e validação estrutural Fail-Fast de `v2/meta/estado_consenso.binarypb` no `aresta-alertas-worker` (zero duplicação de transporte):**
   - *Decisão:* `vigia_workflows_recorrentes.ts` importa `ROTA_OBTER_ESTADO_CONSENSO_META` de `../../../aresta_api/openapi/generated/ts/clima_dinamico.ts` (`CHAVE_ESTADO_CONSENSO_R2 = ROTA_OBTER_ESTADO_CONSENSO_META.replace(/^\/+/, "")`) e `decodificarEstadoConsensoClima` de `../../../aresta_api/proto/generated/ts/dinamico.ts`, lê via `DINAMICO_BUCKET.get(CHAVE_ESTADO_CONSENSO_R2)` e valida explicitamente invariantes estruturais que impedem falsos-frescos em payloads truncados (visto que `LeitorWire.lerBytes()` usa `subarray` sem lançar erro de bounds após o campo `1` `gerado_em`):
     - `gerado_em` ISO-8601 válido e não superior a `agoraMs + 5 min` (proteção contra *clock skew* futuro gerando idade negativa);
     - `inclui_weathernext_3 === true` (rejeita troca acidental por `sem_wn3` ou payload truncado);
     - `data_inicial_local` válida (`YYYY-MM-DD`);
     - `total_pilares_ativos >= 4` (quórum mínimo da PMA-0068);
     - `shards.length > 0`, sem `shard_id` duplicado e com cada `caminho_relativo_versionado` obedecendo `^v2\/consenso\/shards\/s([0-9]{2,})\.binarypb\?v=[0-9a-f]{64}$` e número casando com `shard_id`.
   - *Alternativa descartada:* confiar apenas em `obj.uploaded` do `R2.head()` ou apenas em `gerado_em` sem checagem estrutural.
   - *Fail-Fast:* se `DINAMICO_BUCKET` estiver ausente, `get()` lançar exceção, retornar `null`, ou qualquer invariante falhar, o estado é tratado como não fresco (`ausente` / `corrompido` / `erro_r2`), acionando failover direto ao Cloud Run (ou falha dupla `fatal` + `incidentes_prod` se o Cloud Run também falhar).

2. **Cliente modular `cloudflare/alertas/src/cliente_cloud_run_jobs.ts` com Web Crypto RS256 nativo e body `{}` vazio:**
   - *Decisão:* implementar `ClienteCloudRunJobsHttp` seguindo o padrão de `verificador_lojas_publicacao.ts` (`crypto.subtle.importKey("pkcs8", ...)`, JWT `RS256` com `scope: "https://www.googleapis.com/auth/cloud-platform"`, troca OAuth2 em `https://oauth2.googleapis.com/token` e `POST https://run.googleapis.com/v2/projects/{project}/locations/{region}/jobs/{job}:run`, tudo sob `AbortSignal.timeout(10_000)`). O corpo JSON enviado ao endpoint `:run` é **estritamente `{}` vazio (proibido enviar `overrides`)**, garantindo compatibilidade com o papel mínimo `roles/run.invoker` (que não inclui `run.jobs.runWithOverrides` e devolveria `HTTP 403 PERMISSION_DENIED` se `overrides` fosse enviado).
   - *Alternativa descartada:* adicionar SDK `@google-cloud/run` (incompatível com runtime enxuto do Cloudflare Worker e aumentaria drasticamente o bundle).
   - *Arquitetura de testes (`AGENTS.md` + `validador_arquitetura_testes.ts`):* contratos em `src/tipos.ts`, implementação HTTP real em `src/cliente_cloud_run_jobs.ts`, Fakes determinísticos exclusivamente em `test/cliente_cloud_run_jobs_fake.ts` e `test/bucket_r2_leitura_fake.ts`, todos com testes 1:1 espelhados (`*.test.ts`).

3. **Separação de relógios (`instanteAgendadoMs` vs `agoraMs`), remoção de early-return silencioso e smoke semanal resistente a jitter:**
   - *Decisão:* separar explicitamente `instanteAgendadoMs = env.agoraMsFn ? env.agoraMsFn() : (typeof controller?.scheduledTime === "number" && Number.isFinite(controller.scheduledTime) ? controller.scheduledTime : Date.now())` (usado exclusivamente para identificar o slot de `ehJanelaSmokeSemanalCloudRun`) de `agoraMs = env.agoraMsFn ? env.agoraMsFn() : Date.now()` (usado exclusivamente para calcular a idade real de `v2/meta/estado_consenso.binarypb`, sem mascarar atrasos de fila do cron).
   - *Remoção de early-return silencioso:* remover o bloco `if (!clienteGithub?.dispararWorkflowDispatch) return { disparados: 0, falhas: 0 };` em `dispararWorkflowsAgendados30m`. O smoke semanal e o failover `> 45 min` executam independentemente das credenciais GitHub; no ramo `<= 45 min`, a ausência de `clienteGithub.dispararWorkflowDispatch` é tratada explicitamente como falha de dispatch (`github_dispatch_falhou`), acionando failover ao Cloud Run (ou falha dupla `fatal` + `incidentes_prod`).
   - *Janela de smoke semanal:* `ehJanelaSmokeSemanalCloudRun(instanteAgendadoMs)` verifica `getUTCDay() === 2 && getUTCHours() === 9 && getUTCMinutes() < 30`, cobrindo o disparo `:07` mesmo sob jitter sem jamais colidir com `:37`. Emite check-in dedicado no Sentry Crons (`monitorSlug: "smoke-semanal-cloud-run"`, `expressaoCron: "7 9 * * 2"`, `in_progress` → `ok`/`error`) sem gerar ruído de erro em sucesso e reportando `fingerprint: ["smoke-semanal-cloud-run-falha"]` em falha.

4. **Monitor de consenso na VM GCP reutilizando `coletarSaudePipelineDinamico` e paridade canônica em testes:**
   - *Decisão:* `gcp/vm-servicos/monitor_saude.ts` reutiliza integralmente `coletarSaudePipelineDinamico` para `HEAD https://dinamico.arestaclimb.com/v2/meta/estado_consenso.binarypb` (padrão `LIMITE_IDADE_ESTADO_CONSENSO_PADRAO_MIN = 75`, configurável por `MONITOR_URL_ESTADO_CONSENSO` e `MONITOR_LIMITE_IDADE_CONSENSO_MIN`), em paralelo no mesmo `Promise.all` de `coletarMetricasHostVm`, gerando alerta deduplicado `chave = "pipeline_consenso_parado"` (`tags: { recurso: "pipeline_consenso" }`). Em `monitor_saude_test.ts`, valida-se paridade estrita de `URL_INDICE_DINAMICO_PADRAO` e `URL_ESTADO_CONSENSO_PADRAO` contra `URL_SERVIDOR_PADRAO + ROTA_OBTER_*` de `aresta_api/openapi/generated/ts/clima_dinamico.ts`.
   - *Justificativa:* zero duplicação de lógica de rede/timeout/`Last-Modified`, preserva compatibilidade integral com `Dockerfile.monitor` (`denoland/deno:alpine-2.9.10`), `deploy-gcp.yml` e `cliente_ingestao_painel.ts` (o contrato de ingestão da VM no Painel não muda).

5. **Cloudflare Transform Rule compatível com o Plano Free (`sem_wn3`):**
   - *Decisão:* `docs/regras_borda_consenso_sem_wn3.md` documenta regras de URL Rewrite usando exclusivamente operadores disponíveis no **Cloudflare Free Plan** (`http.request.uri.path eq "/v1/indice.binarypb"`, `http.request.uri.path eq "/v2/consenso/indice.json"`, `starts_with(http.request.uri.path, "/v2/consenso/shards/")` + `concat("/v2/consenso/sem_wn3/shards/", substring(http.request.uri.path, 20))` preservando query `?v=`), evitando `regex_replace()` e `matches` (indisponíveis no plano Free).

## Matriz de Integração Transversal

| Ponto de Integração no Repositório | Estado Atual / Contrato | Impacto nesta Fatia 2 | Verificação Obrigatória |
| :--- | :--- | :--- | :--- |
| `cloudflare/alertas/wrangler.jsonc` | Sem `r2_buckets`; possui KV, DO SQLite e crons `*/5`, `7,37`, `0 13` | Adiciona `r2_buckets` (`DINAMICO_BUCKET` → `aresta-dinamico`) e `vars` não sensíveis do Cloud Run Job; mantém `preview_urls: false` | `wrangler deploy --dry-run` + `validador_arquitetura_testes_test.ts` |
| `scripts/workerd/integracao_workers_workerd_test.mjs` | Teste `alertas` inicializa KV + DO SQLite sem `r2Buckets` | Adiciona `r2Buckets: ["DINAMICO_BUCKET"]` e exercita `put`/`get` real via `instancia.mf.getR2Bucket("DINAMICO_BUCKET")` | `ARESTA_WORKER_ALVO=alertas node --test scripts/workerd/integracao_workers_workerd_test.mjs` |
| `cloudflare/alertas/src/index.ts` (`executarCronAlertas` / `scheduled`) | Chama `dispararWorkflowsAgendados30m(env)` com early-return em `!clienteGithub` | Remove early-return silencioso, separa `instanteAgendadoMs` (smoke) vs `agoraMs` (idade), atualiza teste existente `index.test.ts:4261-4308` com `agoraMsFn` fixo + `DINAMICO_BUCKET` | `cloudflare/alertas/test/index.test.ts` (todos os 5 ramos + jornada completa via `scheduled`) |
| `supabase/functions/compartilhado/validador_arquitetura_testes.ts` | Proíbe `*_fake.ts` em `cloudflare/*/src/`, exige espelhamento 1:1 e zero mocks | `cliente_cloud_run_jobs_fake.ts` e `bucket_r2_leitura_fake.ts` em `cloudflare/alertas/test/` com `*_fake.test.ts` | `validador_arquitetura_testes_test.ts` (`7/7`) |
| `supabase/functions/compartilhado/validador_cabecalhos_spdx_test.ts` | Exige SPDX MPL-2.0 em todos os `.ts`, `.sql`, `.yaml`, `.yml` (inclusive `.openspec.yaml`) | Cabeçalho SPDX MPL-2.0 em todos os arquivos novos e editados | `validador_cabecalhos_spdx_test.ts` (`29/29`) |
| `gcp/vm-servicos/docker-compose.yml` + `.env.example` + `README.md` | Passa `MONITOR_URL_INDICE_DINAMICO` e `MONITOR_LIMITE_IDADE_INDICE_MIN` | Adiciona `MONITOR_URL_ESTADO_CONSENSO` e `MONITOR_LIMITE_IDADE_CONSENSO_MIN` (`75`) | `docker compose config -q` + `monitor_saude_test.ts` |
| `gcp/tests/smoke_vm_servicos_docker_test.ts` + `.github/workflows/deploy-gcp.yml` | Copia `monitor_saude.ts`, `cliente_sentry_vm.ts`, `cliente_ingestao_painel.ts` | Nenhum arquivo `.ts` novo em `gcp/vm-servicos/`; `deploy-gcp.yml` e smoke Docker permanecem compatíveis sem drift | Revisão estática + CI job `testar-gcp-infra` (Docker real em `ubuntu-latest`) |
| `cloudflare/alertas` LCOV + `gcp/vm-servicos` LCOV | CI exige `>= 88%/82%` (Workers) e `>= 94%/92%` (GCP) | 100% de cobertura nos módulos novos e `>= 94%/92%` mantidos globalmente | `validador_cobertura_lcov.ts` + `deno lint` global |
| `docs/regras_borda_consenso_sem_wn3.md` + `README.md` | Sem documentação da Transform Rule `sem_wn3` | Documenta Transform Rule (9 países), R2 CORS e provisionamento `aresta-alertas-invoker` | Revisão de aderência à `PMA-0068` Anexo §1.3, §2.4 e §3.1 |

### Estratégia de Verificação Ponta a Ponta e Harnesses
- **Jornada ponta a ponta:** teste de integração em `cloudflare/alertas/test/index.test.ts` exercitando `worker.scheduled({ cron: "7,37 * * * *", scheduledTime }, env)` com `DINAMICO_BUCKET` (`BucketR2LeituraFake` com `EstadoConsensoClima` real codificado via `aresta_api`), `ClienteGithubAppFake`, `ClienteCloudRunJobsFake`, `RelatorSentryFake`, `RelatorSentryCronsFake`, `ClienteDiscordFake` e `ClienteNtfyFake` nos 5 cenários completos, além de teste HTTP real do `ClienteCloudRunJobsHttp` com par RSA-2048 efêmero gerado via `crypto.subtle`.
- **Fixture de escala / caos:** `N/A` para escala de UI ou coleções grandes nesta fatia (o `alertas` lê 1 objeto de metadado `~380 KB` por tick de `30 min` e o `monitor-saude` faz 1 `HEAD` a cada `5 min`). A resiliência contra corrupção binária, timeout, HTTP `4xx`/`5xx`, JSON malformado e falha dupla é exercitada deterministicamente sem tempo *wall-clock* nem `sleep`.
- **Smoke pós-build:** bundle Wrangler `--dry-run` + integração real em `workerd`/Miniflare 5 (`ARESTA_WORKER_ALVO=alertas`) + `docker compose config -q` localmente e `smoke_vm_servicos_docker_test.ts` no job `testar-gcp-infra` do CI.

## Risks / Trade-offs

- **[Risco] Deploy automático do Cloudflare Workers Builds ao mergear na `main` antes dos pré-requisitos manuais do Anexo §5.2** → *Mitigação:* abrir esta Fatia 2 como Draft PR com checklist explícito de **pré-requisitos obrigatórios pré-merge** (Onda 3 `aresta_pipelines` publicando `v2/meta/estado_consenso.binarypb`, `GCP_ALERTAS_CLOUD_RUN_SA_JSON` cadastrado no Worker e Transform Rule `sem_wn3` ativa na Cloudflare). Se o failover ou smoke disparar sem o segredo, falha explicitamente com reporte claro ao Sentry sem engolir silenciosamente.
- **[Risco] Rejeição `HTTP 403` no Cloud Run `:run` sob `roles/run.invoker` caso sejam enviados `overrides`** → *Mitigação:* `ClienteCloudRunJobsHttp` envia estritamente `{}` vazio (validado em `cliente_cloud_run_jobs.test.ts`).
- **[Risco] Transform Rule usando operadores indisponíveis no Cloudflare Free Plan** → *Mitigação:* `docs/regras_borda_consenso_sem_wn3.md` emprega apenas `eq`, `in`, `starts_with`, `concat` e `substring` (nativos do plano Free), com comando `curl` de verificação.
