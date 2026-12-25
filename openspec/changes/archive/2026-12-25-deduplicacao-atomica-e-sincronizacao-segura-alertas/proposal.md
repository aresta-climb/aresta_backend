# Proposta: Deduplicação Atômica com Durable Object e Sincronização Segura de Alertas

## Governança PEA

**Dispensa técnica explícita de PEA** conforme Princípio X do `AGENTS.md`: trata-se de correção de bugs críticos de produção no `aresta-alertas-worker` (corrida distribuída de criação de Issues duplicadas como `aresta_db#172`/`#173` e `aresta_app#101`/`#102`, e efeito cascata de fechamento/reabertura bidirecional entre GitHub e Sentry), sem criação de nova funcionalidade de produto nem alteração de contratos canônicos em `aresta_api`.

## Por quê (Why)

Em produção no `aresta-alertas-worker`, dois bugs interligados degradam a confiabilidade da triagem automatizada de incidentes:

1. **Corrida distribuída cross-isolate (`aresta_db#172`/`#173` e `aresta_app#101`/`#102`):**
   - O Sentry dispara `issue.created` e `event_alert.triggered` simultaneamente para o mesmo `idIssueSentry`. Quando as requisições chegam em *isolates* diferentes da Cloudflare, a trava em memória local (`executarSerializadoPorChave`) não impede concorrência entre *isolates*.
   - A mitigação anterior — `sleep(2500ms)` (`ATRASO_REVERIFICACAO_EVENT_ALERT_MS`) + cache em Cloudflare KV eventualmente consistente (`buscarIssuePorCacheKv`) — falha sempre que a primeira requisição leva mais de 2,5 s (ex.: cold start sincronizando paleta de labels + busca no GitHub) ou o KV ainda não replicou a chave, resultando na abertura de duas Issues idênticas no GitHub.
   - O mesmo risco de corrida ocorre em alertas operacionais concorrentes de CI/Deploy e métricas (`workflow_run`, `check_run`, `status`, `metric_alert`).

2. **Efeito cascata (*ping-pong*) na sincronização bidirecional GitHub ↔ Sentry:**
   - Ao fechar uma Issue duplicada no GitHub com `--reason "not planned"` ou como `"duplicate"`, o handler `issues.closed` resolve cegamente a Issue correspondente no Sentry sem verificar `payload.issue.state_reason` nem se existe outra Issue aberta rastreando o mesmo `idIssueSentry`.
   - Resolver a Issue no Sentry dispara o webhook `issue.resolved`, fechando automaticamente a Issue canônica original (`#172` / `#101`). Ao reabrir a Issue canônica, o Sentry dispara `issue.unresolved` e o Worker pode reabrir a duplicata fechada caso ela apareça antes na busca ou no cache.

## O que muda (What Changes)

1. **Coordenação Atômica via SQLite Durable Object (`CoordenadorAlertasDurableObject`):**
   - Introduzir o módulo modular `cloudflare/alertas/src/coordenador_alertas_do.ts` (com binding `COORDENADOR_ALERTAS_DO` e migração `new_sqlite_classes` em `cloudflare/alertas/wrangler.jsonc`), seguindo o padrão já validado em `cloudflare/previa`.
   - Rotear cada webhook validado por HMAC-SHA256 com chave de coordenação (por `sentry:<idIssueSentry>` ou chave operacional de CI/Deploy/métrica) para a instância global única do Durable Object correspondente, serializando requisições em fila FIFO sem `blockConcurrencyWhile` sobre I/O externo e persistindo o mapeamento canônico (`issues_canonicas`) em SQLite fortemente consistente.
   - **Corte limpo (Princípio VIII):** remover o workaround frágil `ATRASO_REVERIFICACAO_EVENT_ALERT_MS` / `atrasoAntesDeCriarMs` (`sleep(2500ms)`) e o cache eventualmente consistente em KV para deduplicação de Issues (`buscarIssuePorCacheKv` / `kvCache`), mantendo o KV `FILA_RETENTATIVAS_ALERTAS` apenas para a fila de retentativas e o cache de 15 minutos das lojas mobile.

2. **Sincronização Segura contra Cascata e Ping-Pong:**
   - Em `issues.closed`: nunca resolver a Issue no Sentry quando `state_reason` for `"not_planned"` ou `"duplicate"`, nem quando ainda existir outra Issue aberta no repositório referenciando `issues/<idIssueSentry>`. Quando outra Issue aberta permanecer, atualizar o ponteiro canônico no SQLite do Durable Object.
   - Em `registrarOuPromoverIssueSentry`: ignorar Issues fechadas com `state_reason` igual a `"not_planned"` ou `"duplicate"` (jamais reabrindo duplicatas descartadas), priorizando sempre Issues abertas elegíveis (menor número) antes de considerar reabertura de Issue fechada como `"completed"`.
   - Em `sincronizarEstadoIssuePorIdSentry`: considerar também o ponteiro canônico fortemente consistente do Durable Object para evitar atraso da GitHub Search API.

3. **Fakes Determinísticos, TDD e Observabilidade:**
   - Criar biblioteca `test-only` `cloudflare/alertas/src/coordenador_alertas_fake.ts` (com teste espelhado `test/coordenador_alertas_fake.test.ts`) e testes comportamentais completos em `test/coordenador_alertas_do.test.ts` e `test/index.test.ts` atingindo 100% de cobertura, com reporte Fail-Fast ao Sentry via `relator_sentry.ts`.

## Capacidades (Capabilities)

### Capacidades Modificadas
- `roteamento-alertas-ambientes`: Substitui a deduplicação baseada em atraso fixo + KV eventualmente consistente pela coordenação atômica cross-isolate via Durable Object com SQLite, e adiciona regras de sincronização segura contra fechamento em cascata e reabertura de duplicatas descartadas (`not_planned`/`duplicate`).

## Impacto

- `cloudflare/alertas/wrangler.jsonc`: registro do binding `COORDENADOR_ALERTAS_DO` e migração SQLite `v1`.
- `cloudflare/alertas/src/coordenador_alertas_do.ts` e `cloudflare/alertas/test/coordenador_alertas_do.test.ts` (novos).
- `cloudflare/alertas/src/coordenador_alertas_fake.ts` e `cloudflare/alertas/test/coordenador_alertas_fake.test.ts` (novos).
- `cloudflare/alertas/src/index.ts`, `cloudflare/alertas/src/cliente_notificacao_fake.ts`, `cloudflare/alertas/test/index.test.ts`, `cloudflare/alertas/test/cliente_notificacao_fake.test.ts`.
- `README.md`: documentação atualizada sobre coordenação por Durable Object no Worker `alertas`.
