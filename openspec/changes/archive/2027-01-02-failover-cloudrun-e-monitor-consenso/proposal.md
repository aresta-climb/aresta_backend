# Proposal

**Governança PMA:** `PMA-0068` (*Consenso Climático ONNX em Shards na Borda e Escala para Picos Parceiros*), aprovada e integrada na branch `main` de `aresta_api` (`aresta-climb/aresta_api#68`). Esta mudança implementa a **Fatia 2 de `aresta_backend`** (empilhada sobre a Fatia 1 em `aresta-climb/aresta_backend#164`), respeitando integralmente todos os princípios do `AGENTS.md`.

## Why

Com o consenso climático ONNX em shards passando a ser produzido a cada `30 min` no `aresta_pipelines`, qualquer degradação ou indisponibilidade dos runners do GitHub Actions atrasaria as previsões climáticas publicadas em `dinamico.arestaclimb.com`. Além disso, é necessário vigiar de forma independente o frescor de `v2/meta/estado_consenso.binarypb` fora da Cloudflare (via `monitor-saude` na VM GCP) e documentar a regra de borda (Cloudflare Transform Rule) que redireciona países restritos da licença do `WeatherNext 3` para o espelho `sem_wn3`.

## What Changes

- **Cloudflare Worker `aresta-alertas-worker` (`cloudflare/alertas/`):**
  - Adicionar binding R2 somente leitura `DINAMICO_BUCKET` (`aresta-dinamico`) e variáveis não sensíveis do GCP Cloud Run Job (`GCP_CLOUD_RUN_PROJECT_ID`, `GCP_CLOUD_RUN_REGION`, `GCP_CLOUD_RUN_JOB_PIPELINES`) em `wrangler.jsonc`.
  - Criar cliente modular `src/cliente_cloud_run_jobs.ts` (autenticação OAuth2 Service Account JWT `RS256` via Web Crypto `crypto.subtle` + `POST https://run.googleapis.com/v2/projects/{project}/locations/{region}/jobs/{job}:run` com `AbortSignal.timeout`) e biblioteca `test-only` `test/cliente_cloud_run_jobs_fake.ts` + `test/bucket_r2_leitura_fake.ts` (ambos com testes espelhados 1:1).
  - Atualizar `src/vigia_workflows_recorrentes.ts` e `src/index.ts` (`dispararWorkflowsAgendados30m`) para operar os 5 ramos determinísticos previstos na PMA-0068:
    1. **Smoke semanal (terça-feira `09:07 UTC`):** aciona diretamente o GCP Cloud Run Job com check-in dedicado no Sentry Crons (`smoke-semanal-cloud-run`, sem abrir erro em sucesso; erro ao Sentry se falhar).
    2. **Ciclo saudável (`idade <= 45 min`):** dispara `workflow_dispatch` no GitHub Actions (`coletar-datalake-estendido.yml`).
    3. **Falha no dispatch GitHub (`HTTP != 204` ou erro de rede/timeout):** aciona imediatamente o Cloud Run Job + reporta erro ao Sentry (`fingerprint: ["failover-cloud-run-pipelines", "github_dispatch_falhou"]`).
    4. **Consenso atrasado (`idade > 45 min`), ausente ou corrompido no R2:** pula o GitHub Actions, aciona diretamente o Cloud Run Job + reporta erro ao Sentry (`fingerprint: ["failover-cloud-run-pipelines", "github_atrasado_ou_falhou"]`).
    5. **Falha dupla (Cloud Run Job também falha ou sem credenciais):** reporta `nivel: "fatal"` ao Sentry e dispara alerta crítico no canal `incidentes_prod` (`prioridadeNtfy: 5`).
  - Atualizar `scripts/workerd/integracao_workers_workerd_test.mjs` para incluir o binding R2 `DINAMICO_BUCKET` no teste real em `workerd`/Miniflare 5 do Worker `alertas`.
- **Monitor de Saúde da VM GCP (`gcp/vm-servicos/`):**
  - Adicionar checagem independente `HEAD https://dinamico.arestaclimb.com/v2/meta/estado_consenso.binarypb` em `monitor_saude.ts` com limiar de emergência `> 75 min` (`chave: "pipeline_consenso_parado"`, `recurso: "pipeline_consenso"`), reutilizando `coletarSaudePipelineDinamico` e a deduplicação por transição/6h do `ControladorAlertasTransicao`.
  - Expor `MONITOR_URL_ESTADO_CONSENSO` e `MONITOR_LIMITE_IDADE_CONSENSO_MIN` (padrão `75`) em `docker-compose.yml`, `.env.example` e `gcp/vm-servicos/README.md`.
- **Documentação de Borda e Operação (`docs/` + `README.md`):**
  - Documentar em `docs/regras_borda_consenso_sem_wn3.md` a **Transform Rule gratuita (URL Rewrite)** na zona `arestaclimb.com` para países restritos (`JP`, `KR`, `ID`, `CU`, `IR`, `KP`, `SY`, `RU`, `BY`), a política CORS do bucket `aresta-dinamico` e o provisionamento da Service Account `aresta-alertas-invoker` (`roles/run.invoker`) + segredo `GCP_ALERTAS_CLOUD_RUN_SA_JSON`.
  - Atualizar o `README.md` raiz refletindo o consenso ONNX em shards, o failover Cloud Run e o link para o guia da regra de borda.

## Capabilities

### New Capabilities
<!-- Nenhuma nova capacidade de alto nível isolada; os requisitos ampliam diretamente os domínios já especificados. -->

### Modified Capabilities
- `roteamento-alertas-ambientes`: adiciona o orquestrador de disparo `30 min` com leitura de `v2/meta/estado_consenso.binarypb` no R2, failover automático para GCP Cloud Run Jobs, smoke semanal às terças `09:07 UTC` e alerta crítico `fatal` em falha dupla.
- `infraestrutura-vm-servicos-gcp`: amplia `monitor-saude` com checagem externa independente de frescor de `v2/meta/estado_consenso.binarypb` (`> 75 min`) sob deduplicação por transição e batimento de `6 h`.

## Impact

- **Código afetado:** `cloudflare/alertas/wrangler.jsonc`, `cloudflare/alertas/src/{tipos,cliente_cloud_run_jobs,vigia_workflows_recorrentes,index}.ts`, `cloudflare/alertas/test/*`, `scripts/workerd/integracao_workers_workerd_test.mjs`, `gcp/vm-servicos/{monitor_saude.ts,monitor_saude_test.ts,docker-compose.yml,.env.example,README.md}`, `docs/regras_borda_consenso_sem_wn3.md`, `README.md`.
- **Contratos / Dependências:** consome `decodificarEstadoConsensoClima` de `aresta_api/proto/generated/ts/dinamico.ts` (já atualizado na Fatia 1 `#164`); zero novas dependências npm/Deno; zero alterações em migrações PostgreSQL ou Edge Functions.
- **Passos manuais externos (pré-requisitos obrigatórios ANTES do merge/deploy na `main`, conforme `PMA-0068` Anexo §5.2):** (1) `aresta_pipelines` (#38/#39) já operando e publicando `v2/meta/estado_consenso.binarypb`; (2) provisionar a Service Account `aresta-alertas-invoker` (`roles/run.invoker`) e o segredo `GCP_ALERTAS_CLOUD_RUN_SA_JSON` no Worker `aresta-alertas-worker`; e (3) ativar a Transform Rule gratuita `sem_wn3` no painel Cloudflare conforme `docs/regras_borda_consenso_sem_wn3.md`.
