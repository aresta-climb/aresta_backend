# Design

## Context

Veja `proposal.md` para a motivação. O `aresta-alertas-worker` (`cloudflare/alertas/`) já possui classificação determinística em `classificador_ambiente_sentry.ts`, coordenação atômica por chave de incidente via `CoordenadorAlertasDurableObject` (SQLite) em `coordenador_alertas_do.ts` e reprocessamento agendado de falhas do GitHub em `processarFilaRetentativas` (`index.ts`).

## Goals / Non-Goals

**Goals:**
- Exibir de forma clara e clicável o commit (`git_sha` + data opcional + indicador `-dirty`) no corpo das Issues GitHub (criação, nova ocorrência e escalonamento) e nos resumos de alertas Discord/`ntfy`, funcionando para qualquer projeto do ecossistema que envie essas tags ao Sentry.
- Garantir que o reprocessamento agendado (`scheduled` → `processarFilaRetentativas`) de itens `criar_issue_emergencia` com `classificacaoSentry` passe pela mesma fila FIFO e pelo mesmo SQLite do `CoordenadorAlertasDurableObject` (`sentry:<idIssueSentry>`).

**Non-Goals:**
- Alterar o formato da `release` enviada ao Sentry ou a consulta de publicação nas lojas (`verificador_lojas_publicacao.ts`).
- Alterar o schema da tabela `issues_canonicas` no SQLite do Durable Object (ela já suporta as chaves `sentry:<repositorio>:<id>` e `sentry:<id>`).

## Decisions

### 1. Extração e formatação de metadados de commit em `classificador_ambiente_sentry.ts`
- **Escolha:** Extrair `commitSha` em ordem de precedência `tags.get("git_sha") || tags.get("commit") || tags.get("git_commit") || evento?.contexts?.app?.git_sha`, separando o sufixo `-dirty` (regex `/-dirty$/i`) do hash base e validando `/^[0-9a-f]{7,40}$/i` para gerar o link `https://github.com/<repositorio>/commit/<shaLimpo>` (exibindo até 8 caracteres no texto do link). Ler `commitData` de `tags.get("git_commit_data") || evento?.contexts?.app?.git_commit_data`.
- **Alternativa descartada:** Acoplar o SHA dentro de `options.release` no app. Isso quebraria o pareamento de símbolos/source maps no Sentry e a extração de `versao+build` usada no verificador de lojas.
- **Retrocompatibilidade de tipo:** Tornar `commitSha?: string` e `commitData?: string` opcionais na interface `ClassificacaoSentryCompleta` (ou sempre preenchidos pela função e opcionais em fixtures manuais), mantendo zero quebra em payloads já enfileirados no KV antes do deploy.

### 2. Rota interna `/interno/reprocessar-issue-sentry` para `processarFilaRetentativas`
- **Escolha:** Quando `env.COORDENADOR_ALERTAS_DO` estiver disponível e o item da fila possuir `classificacaoSentry.idIssueSentry`, `processarFilaRetentativas` invoca `env.COORDENADOR_ALERTAS_DO.get(idFromName("sentry:<id>")).fetch(new Request("https://coordenador.interno/interno/reprocessar-issue-sentry", ...))`.
- **Isolamento de segurança:** `rotearOuProcessarRequisicaoAlertas` (handler público `fetch`) encaminha ao Durable Object **exclusivamente** `/webhook/sentry` e `/webhook/github` após HMAC-SHA256 válido. Qualquer chamada externa para `/interno/reprocessar-issue-sentry` cai diretamente em `processarRequisicaoAlertas` sem `env.repositorioIssuesCoordenador`, retornando `HTTP 404`. Somente execuções oriundas do próprio `CoordenadorAlertasDurableObject` possuem `env.repositorioIssuesCoordenador` injetado e atendem a rota interna.
- **Alternativa descartada:** Criar um novo método RPC no Durable Object exigindo estender o contrato `StubDurableObjectCompativel` e todos os Fakes de teste. Reutilizar `stub.fetch` mantém a mesma fila FIFO já testada no `CoordenadorAlertasDurableObject` sem introduzir segunda fila de concorrência.

## Risks / Trade-offs

- **[Risco] Payloads antigos na fila KV sem `commitSha`/`commitData`** → Campos opcionais na interface e serialização JSON preservam compatibilidade total.
- **[Risco] Exposição acidental da rota interna** → Dupla barreira: `rotearOuProcessarRequisicaoAlertas` nunca roteia `/interno/*` e `processarRequisicaoAlertas` só atende `/interno/reprocessar-issue-sentry` quando `env.repositorioIssuesCoordenador` foi injetado pelo Durable Object, validado por teste dedicado retornando `404` no `worker.fetch`.
