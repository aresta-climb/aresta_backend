## ADDED Requirements

### Requirement: Disparo 30 min do consenso climático com failover para GCP Cloud Run Jobs e smoke semanal
No cron `7,37 * * * *`, o `aresta-alertas-worker` SHALL executar smoke semanal no GCP Cloud Run Job às terças `09:07 UTC` (com check-in dedicado no Sentry Crons), ou ler `v2/meta/estado_consenso.binarypb` via `DINAMICO_BUCKET` para decidir entre `workflow_dispatch` no GitHub Actions (`<= 45 min`) e failover automático ao Cloud Run Job (`> 45 min`, ausente/corrompido ou falha no dispatch), alertando `fatal` e `incidentes_prod` em falha dupla.

#### Scenario: Janela de smoke semanal às terças-feiras 09:07 UTC aciona Cloud Run diretamente com check-in Sentry Crons
- **WHEN** o gatilho `7,37 * * * *` executa na terça-feira às `09:07 UTC` (dentro da janela `09:00..09:29 UTC`)
- **THEN** o Worker SHALL pular o `workflow_dispatch` do GitHub Actions e acionar diretamente o GCP Cloud Run Job (`aresta-pipelines-producao`) via OAuth2 Service Account JWT `RS256` sob `AbortSignal.timeout`
- **AND** em sucesso SHALL enviar check-in `ok` ao monitor Sentry Crons `smoke-semanal-cloud-run` sem emitir evento de erro no Sentry; em falha (ou credencial ausente) SHALL enviar check-in `error` e reportar `nivel: "error"` ao Sentry com `fingerprint: ["smoke-semanal-cloud-run-falha"]`

#### Scenario: Consenso fresco no R2 (`<= 45 min`) dispara GitHub Actions sem acionar Cloud Run
- **WHEN** o gatilho `7,37 * * * *` executa fora da janela de smoke semanal e `v2/meta/estado_consenso.binarypb` em `DINAMICO_BUCKET` (chave derivada de `ROTA_OBTER_ESTADO_CONSENSO_META`) decodifica íntegro (`inclui_weathernext_3 === true`, `data_inicial_local` `YYYY-MM-DD`, `total_pilares_ativos >= 4`, `shards` não vazio com caminhos `v2/consenso/shards/sXX.binarypb?v=<64hex>` consistentes e `gerado_em` com idade `<= 45 min` e skew futuro `<= 5 min`)
- **THEN** o Worker SHALL disparar `workflow_dispatch` para `aresta-climb/aresta_pipelines` (`coletar-datalake-estendido.yml`, `ref: "main"`) e, recebendo sucesso (`HTTP 204`), SHALL concluir sem acionar o GCP Cloud Run Job e sem emitir erro no Sentry

#### Scenario: Falha no `workflow_dispatch` do GitHub aciona failover imediato no Cloud Run Job com erro no Sentry
- **WHEN** o consenso está fresco (`<= 45 min`), porém o `workflow_dispatch` do GitHub retorna HTTP diferente de `2xx`, erro de rede/timeout ou falha/ausência de credencial GitHub App
- **THEN** o Worker SHALL acionar imediatamente o GCP Cloud Run Job (enviando corpo JSON `{}` vazio compatível com `roles/run.invoker`) e, obtendo sucesso, SHALL reportar erro ao Sentry (`nivel: "error"`, `fingerprint: ["failover-cloud-run-pipelines", "github_dispatch_falhou"]`, tags `motivo: "github_dispatch_falhou"`, `idade_consenso_min`, `executor: "gcp_cloud_run"`)

#### Scenario: Consenso atrasado (`> 45 min`), ausente, truncado ou corrompido pula o GitHub Actions e aciona Cloud Run diretamente
- **WHEN** `v2/meta/estado_consenso.binarypb` em `DINAMICO_BUCKET` apresenta idade estritamente superior a `45 min`, `gerado_em` no futuro além de `5 min`, payload truncado pós-campo-1, `inclui_weathernext_3 !== true`, `total_pilares_ativos < 4`, `shards` vazio/inválido, retorna `null` ou o binding R2 falha/está ausente
- **THEN** o Worker SHALL pular o `workflow_dispatch` do GitHub Actions, acionar diretamente o GCP Cloud Run Job (corpo JSON `{}` vazio) e, obtendo sucesso, SHALL reportar erro ao Sentry (`nivel: "error"`, `fingerprint: ["failover-cloud-run-pipelines", "github_atrasado_ou_falhou"]`, tags `motivo: "github_atrasado_ou_falhou"`, `idade_consenso_min`, `executor: "gcp_cloud_run"`)

#### Scenario: Falha dupla no failover Cloud Run dispara alerta fatal no Sentry e notificação crítica em `incidentes_prod`
- **WHEN** o failover para o GCP Cloud Run Job (motivado por `github_dispatch_falhou` ou `github_atrasado_ou_falhou`) também falha por erro HTTP, rede/timeout ou ausência de `GCP_ALERTAS_CLOUD_RUN_SA_JSON`
- **THEN** o Worker SHALL reportar evento `nivel: "fatal"` ao Sentry (`fingerprint: ["failover-cloud-run-pipelines-falha-dupla", motivo]`, tags `falha_dupla: "true"`, `motivo`, `executor: "gcp_cloud_run"`) e SHALL despachar notificação crítica via `despacharNotificacaoComFallback` para o canal `incidentes_prod` com `prioridadeNtfy: 5`
