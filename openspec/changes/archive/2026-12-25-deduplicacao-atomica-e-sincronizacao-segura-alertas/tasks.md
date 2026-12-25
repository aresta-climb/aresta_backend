# Tasks

## 1. Biblioteca de Coordenação SQLite, Durable Object e Fakes (TDD)

- [x] 1.1 Criar a biblioteca `test-only` `cloudflare/alertas/src/coordenador_alertas_fake.ts` e seu teste espelhado `cloudflare/alertas/test/coordenador_alertas_fake.test.ts` (`ArmazenamentoSqlFake`, `EstadoDurableObjectSqlFake` e `NamespaceCoordenadorAlertasFake` com simulação determinística de falhas), verificando 100% de cobertura
- [x] 1.2 Escrever os testes comportamentais em `cloudflare/alertas/test/coordenador_alertas_do.test.ts` (TDD Red) cobrindo `RepositorioIssuesCoordenadorSql`, `resolverChaveCoordenacaoWebhook`, `selecionarIssueCanonicaElegivel`, `deveSincronizarFechamentoParaSentry` e `CoordenadorAlertasDurableObject` (serialização FIFO por chave, paralelismo entre chaves distintas, persistência SQLite e reporte Fail-Fast ao Sentry em exceção)
- [x] 1.3 Implementar `cloudflare/alertas/src/coordenador_alertas_do.ts` (TDD Green) e registrar o binding `COORDENADOR_ALERTAS_DO` e a migração `new_sqlite_classes: ["CoordenadorAlertasDurableObject"]` em `cloudflare/alertas/wrangler.jsonc`, atingindo 100% de cobertura nos novos módulos

## 2. Integração no Worker de Alertas, Corte Limpo e Proteção contra Cascata (TDD)

- [x] 2.1 Atualizar `cloudflare/alertas/src/cliente_notificacao_fake.ts` e `cloudflare/alertas/test/cliente_notificacao_fake.test.ts` para suportar `stateReason`, `repositorioIssuesCoordenador` e `listarIssuesAbertasPorIdSentry`, removendo `atrasoAntesDeCriarMs` e `kvCache` obsoletos
- [x] 2.2 Escrever testes comportamentais em `cloudflare/alertas/test/index.test.ts` (TDD Red) para: (a) serialização atômica cross-isolate via `COORDENADOR_ALERTAS_DO` com rejeição HMAC 401 antes do DO; (b) `issues.closed` com `state_reason: "not_planned"` / `"duplicate"` e com outra Issue aberta não resolvendo o Sentry; (c) `issue.unresolved` / `event_alert.triggered` nunca reabrindo duplicatas fechadas como `not_planned` / `duplicate` e atualizando o ponteiro SQLite; (d) `sincronizarEstadoIssuePorIdSentry` fechando via ponteiro SQLite mesmo com atraso da Search API
- [x] 2.3 Integrar `CoordenadorAlertasDurableObject`, seleção canônica elegível, `listarIssuesAbertasPorIdSentry` e guarda anti-cascata em `cloudflare/alertas/src/index.ts` (removendo o legado `ATRASO_REVERIFICACAO_EVENT_ALERT_MS` e `buscarIssuePorCacheKv`), atualizando `README.md` e verificando 100% de cobertura comportamental

## 3. Validação Integrada do Repositório `aresta_backend`

- [x] 3.1 Executar `deno test -A --config supabase/functions/deno.json cloudflare/alertas/test/`, medição de cobertura (`deno coverage`), conformidade SPDX (`validador_cabecalhos_spdx_test.ts`), `npm clean-install --dry-run` em `cloudflare/alertas/` e validação OpenSpec (`openspec validate`) garantindo 0 erros

## Workflow follow-up

- Sincronizar o delta spec em `openspec/specs/roteamento-alertas-ambientes/spec.md` e arquivar a mudança `deduplicacao-atomica-e-sincronizacao-segura-alertas`.
- Commitar com DCO (`git commit -s`), fazer push da branch `fix/deduplicacao-atomica-alertas`, abrir PR em `aresta-climb/aresta_supabase`, aguardar CI e Cloudflare Workers Builds verdes e realizar merge.
- Aguardar deploy de `aresta-alertas-worker` na `main`, fechar as duplicatas `aresta_db#173` e `aresta_app#102` e validar que `#172` e `#101` permanecem abertas sem efeito cascata.
