# Design Técnico: Deduplicação Atômica com Durable Object e Sincronização Segura

## Contexto

O `aresta-alertas-worker` (`cloudflare/alertas/`) executa na borda da Cloudflare recebendo webhooks do Sentry e do GitHub. Hoje:
- A serialização (`executarSerializadoPorChave`) usa um `Map` em memória local ao *isolate*, ineficaz quando `issue.created` e `event_alert.triggered` caem em *isolates* diferentes.
- A tentativa anterior de mitigação (`ATRASO_REVERIFICACAO_EVENT_ALERT_MS = 2500ms` + Cloudflare KV `FILA_RETENTATIVAS_ALERTAS`) sofre de consistência eventual do KV e janela temporal arbitrária, tendo gerado as duplicatas reais `aresta_db#172`/`#173` e `aresta_app#101`/`#102`.
- O handler `issues.closed` chama `clienteSentry.atualizarStatusIssue("resolved")` incondicionalmente, disparando o webhook `issue.resolved` de volta para o Worker e fechando em cascata a Issue canônica original; ao reabrir a canônica, `issue.unresolved` reabria a duplicata fechada.

## Decisões Arquiteturais

### 1. Biblioteca Pura de Coordenação e Durable Object (`src/coordenador_alertas_do.ts`)
- Seguindo o padrão já em produção em `cloudflare/previa/src/index.ts` (`SessaoDurableObject` com `new_sqlite_classes` em `wrangler.jsonc`), `CoordenadorAlertasDurableObject` implementa `constructor(state, env)` e `async fetch(requisicao: Request): Promise<Response>` sem importar o especificador virtual `cloudflare:workers`, permitindo execução direta e testes 100% nativos em `deno test -A`.
- **Unidade de coordenação (sharding):** um Durable Object por incidente (`idFromName(chave)`), evitando qualquer gargalo global:
  - Sentry (criação, recorrência, resolução, fechamento/reabertura GitHub com link Sentry): `sentry:<idIssueSentry>`
  - Alertas de métrica/spike: `metrica:<titulo_normalizado>`
  - Falhas e auto-fechamentos de CI/Deploy: `ci:<repo>:<workflow>:<branch>`, `check:<repo>:<check>:<branch>`, `status:<repo>:<contexto>`
- **Schema SQLite inicializado no construtor (`blockConcurrencyWhile` apenas para DDL):**
  ```sql
  CREATE TABLE IF NOT EXISTS issues_canonicas (
    chave TEXT PRIMARY KEY,
    repositorio TEXT NOT NULL,
    numero_issue INTEGER NOT NULL,
    url_issue TEXT NOT NULL,
    atualizada_em_ms INTEGER NOT NULL
  )
  ```
- **Serialização sem bloquear o runtime de I/O:** dentro da instância única do DO, uma fila FIFO de promessas serializa requisições para a mesma chave. `blockConcurrencyWhile` **nunca** é mantido durante chamadas HTTP externas (`fetch` para GitHub/Sentry/Discord/ntfy).
- **Observabilidade Fail-Fast:** exceções inesperadas no DO são reportadas via `relatarErroSentry` e relançadas, liberando a fila no `finally` para impedir deadlocks.

### 2. Validação HMAC na Borda antes do Roteamento ao DO
- No entrypoint `export default.fetch(requisicao, env, ctx)`, requisições `POST` para `/webhook/sentry` e `/webhook/github` têm o corpo lido uma vez e a assinatura HMAC-SHA256 validada imediatamente na borda (retornando `401` antes de instanciar qualquer DO).
- Somente após validação HMAC bem-sucedida e resolução de `chaveCoordenacao !== null`, o Worker encaminha uma nova `Request` (com mesmos cabeçalhos e corpo) para `env.COORDENADOR_ALERTAS_DO.get(env.COORDENADOR_ALERTAS_DO.idFromName(chaveCoordenacao)).fetch(...)`.
- Rotas sem estado (`/`, `/health`, `/icones/*.webp`, `OPTIONS`, feedbacks comunitários e PRs sem vínculo com Sentry) executam diretamente sem overhead de DO.

### 3. Seleção Canônica e Corte Limpo de Legados
- **Corte limpo (Princípio VIII):** removemos `ATRASO_REVERIFICACAO_EVENT_ALERT_MS`, `atrasoAntesDeCriarMs`, `aguardarFn` e `buscarIssuePorCacheKv` / `kvCache` de `registrarOuPromoverIssueSentry`. O KV `FILA_RETENTATIVAS_ALERTAS` permanece exclusivamente para a fila de retentativas e o cache de 15 minutos das lojas mobile.
- **`selecionarIssueCanonicaElegivel(candidatas, numeroPreferido?)`**:
  1. Descarta Pull Requests e qualquer Issue fechada cujo `state_reason` seja `"not_planned"` ou `"duplicate"`.
  2. Entre as elegíveis, prioriza Issues abertas (primeiro `numeroPreferido` se aberta, depois menor número).
  3. Caso não haja Issue aberta elegível, prioriza `numeroPreferido` se fechada como `completed`, depois a Issue fechada elegível de menor número.
- Se o ponteiro armazenado no SQLite do DO apontar para uma Issue que foi fechada como `not_planned`/`duplicate` (ou deletada com 404), o ponteiro obsoleto é removido/substituído pela Issue canônica elegível descoberta no GitHub.

### 4. Proteção contra Fechamento em Cascata (`issues.closed`)
- Ao receber `issues.closed` de um usuário humano com `idSentry`:
  1. Avalia `state_reason`: se for `"not_planned"` ou `"duplicate"`, **não** resolve no Sentry e retorna `{ ok: true, sincronizadoSentry: false, motivoIgnorado: "fechamento_nao_concluido" }`.
  2. Caso contrário, consulta `listarIssuesAbertasPorIdSentry` (endpoint fortemente consistente `GET /repos/{repo}/issues?state=open&per_page=100`) filtrando `number !== issueFechada.number`. Se houver qualquer outra Issue aberta referenciando `issues/<idSentry>`, atualiza o ponteiro canônico no SQLite do DO para a Issue aberta de menor número, **não** resolve no Sentry e retorna `{ ok: true, sincronizadoSentry: false, motivoIgnorado: "outra_issue_aberta" }`.
  3. Apenas quando a Issue fechada era a última aberta e foi concluída (`completed` / legado sem `state_reason`), marca a Issue do Sentry como `resolved`.
- Em `sincronizarEstadoIssuePorIdSentry` (`issue.resolved` / `archived` / `ignored`), o Worker também consulta o ponteiro canônico salvo no SQLite do DO caso a GitHub Search API ainda não tenha indexado a Issue recém-criada, garantindo fechamento consistente sem atraso.

### 5. Estratégia de Fakes e Testes (`coordenador_alertas_fake.ts`)
- `ArmazenamentoSqlFake`, `EstadoDurableObjectSqlFake` e `NamespaceCoordenadorAlertasFake` formam uma biblioteca `test-only` testada 1:1 (`coordenador_alertas_fake.test.ts`).
- `NamespaceCoordenadorAlertasFake` instancia e mantém instâncias reais de `CoordenadorAlertasDurableObject` por chave, permitindo testar a serialização cross-isolate real em `test/index.test.ts` (duas invocações concorrentes compartilhando apenas o namespace do DO e um cliente HTTP/Fake com atraso controlado) sem qualquer mock.

## Riscos e Mitigações
- **Migração SQLite de Durable Object no deploy (`wrangler.jsonc`):** usa `"tag": "v1", "new_sqlite_classes": ["CoordenadorAlertasDurableObject"]`, idêntico ao `cloudflare/previa/wrangler.jsonc` já ativo na mesma conta Cloudflare. O Cloudflare Workers Builds validará o bundle e a configuração no próprio PR antes do merge.
- **Conformidade SPDX:** todos os arquivos `.ts` novos incluem cabeçalho `SPDX-License-Identifier: MPL-2.0` + `Copyright (C) 2026 Aresta Climb Contributors`, validado pelo teste `validador_cabecalhos_spdx_test.ts`.
