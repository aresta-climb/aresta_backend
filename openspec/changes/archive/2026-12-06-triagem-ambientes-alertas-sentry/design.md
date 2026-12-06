# Design

## Context

O Cloudflare Worker `aresta-alertas-worker` (`cloudflare/alertas/src/index.ts`) centraliza os webhooks assinados do Sentry (`/webhook/sentry`) e da organização GitHub `aresta-climb` (`/webhook/github`). Até agora, o Worker operava com apenas duas categorias (`emergencias` e `bugs`), deduplicava Issues abertas comparando o `title` exato e não inspecionava os metadados do evento mais recente do Sentry nem o estado de publicação das builds nas lojas mobile. Consulte `proposal.md` para a motivação completa.

Restrições arquiteturais aplicáveis (`AGENTS.md`):
- **100% em Português**, **Library-First** (lógica de domínio isolada do handler HTTP), **TDD com 100% de cobertura comportamental**, **espelhamento 1:1 de testes** (incluindo testes próprios para bibliotecas `*_fake.ts`) e **Fail-Fast** sem fallbacks legados silenciosos.
- Execução enxuta em Cloudflare Workers utilizando apenas Web Standards (`fetch`, `crypto.subtle` para JWT RS256/ES256) e Cloudflare KV (`FILA_RETENTATIVAS_ALERTAS`).
- Dois segredos criptografados do Discord já estão provisionados em produção na Cloudflare (`DISCORD_WEBHOOK_EMERGENCIAS_URL` apontando para o canal renomeado `#🚨-incidentes-prod`, e `DISCORD_WEBHOOK_BUGS_URL` apontando para o canal renomeado `#🧪-bugs-pre-prod`), aos quais se soma o novo segredo `DISCORD_WEBHOOK_COMUNIDADE_URL` (`#💬-comunidade-e-prs`).

## Goals / Non-Goals

**Goals:**
- Desacoplar a classificação de eventos do Sentry, a verificação de faixas de produção nas lojas (Google Play e App Store Connect com cache KV) e a máquina de estados de promoção monotônica em bibliotecas puras e testáveis.
- Garantir deduplicação determinística por `ID_SENTRY` em qualquer estado (`open` ou `closed`) e promoção visual imediata (título + labels coloridas + comentário) sem rebaixamentos.
- Separar completamente o tráfego de notificações em 3 canais (`incidentes_prod`, `bugs_pre_prod`, `comunidade_prs`) com 3 tópicos no `ntfy` e 3 ícones WebP `256x256` distintos.

**Non-Goals:**
- Alterar neste repositório o código-fonte de `aresta_app`, `fixalog` ou `aresta_db` (os contratos das tags `robo_loja`, `canal` e `environment: "smoke_ci"` já são suportados imediatamente pelo classificador no `aresta_backend` e documentados para aplicação nos repositórios clientes).
- Manter rotas de ícones ou nomes de tópicos antigos do `ntfy` por retrocompatibilidade (corte limpo conforme Princípio VIII).

## Decisions

### 1. Decomposição Modular (Library-First) em `cloudflare/alertas/src/`

```mermaid
flowchart TD
    IDX["index.ts (Roteador HTTP / Webhooks / Cron)"] --> CLS["classificador_ambiente_sentry.ts"]
    CLS --> LOJ["verificador_lojas_publicacao.ts"]
    IDX --> GH["ClienteGithubAppHttp (Sincronização de Labels + Upsert High-Water Mark)"]
    IDX --> SEN["ClienteSentryHttp (Consulta /issues/ID/events/latest/)"]
    IDX --> ICO["icones_alertas_webp.ts (3 ícones WebP 256x256)"]
```

- **`classificador_ambiente_sentry.ts`**: Biblioteca pura responsável por extrair metadados do evento/issue do Sentry, aplicar a árvore de decisão de origem (`dev`, `teste`, `producao`) e severidade (`erro`, `fatal`), calcular a ordem total lexicográfica `(origemRank, severidadeRank)` para *High-Water Mark*, formatar títulos/corpos e determinar as labels gerenciadas, o canal de destino e a prioridade do `ntfy`.
- **`verificador_lojas_publicacao.ts` + `verificador_lojas_publicacao_fake.ts`**: Fronteira externa isolada para consultar se um `(pacoteOuBundle, build, versao)` está publicado em produção na **Google Play Android Publisher API v3** (JWT OAuth2 `RS256` via `crypto.subtle`, lendo `edits -> tracks/production` com status `completed` ou `inProgress`) ou na **App Store Connect API v1** (JWT `ES256` P-256 via `crypto.subtle`, lendo `appStoreVersions?filter[appStoreState]=READY_FOR_SALE&include=build`), persistindo o resultado no Cloudflare KV (`loja:gplay:producao:<pkg>` e `loja:appstore:producao:<bundle>`) com TTL de 900 segundos (15 min).
  - *Alternativa descartada:* Usar SDKs NPM pesados (`googleapis`), que inflam o bundle do Worker e exigem polyfills Node. O `crypto.subtle` nativo do runtime Workers assina tanto `RS256` (Google) quanto `ES256` (Apple, cujo formato IEEE P1363 `r||s` de 64 bytes já é a saída nativa da WebCrypto API) em poucas dezenas de linhas sem dependências.

### 2. Enriquecimento via `/issues/{id}/events/latest/` na API do Sentry

Webhooks `sentry-hook-resource: issue` (`created` e `unresolved`) trazem o resumo da Issue, mas frequentemente omitem `contexts.device.simulator`, `dist` e tags do evento específico que disparou a criação ou regressão.
- **Decisão:** Sempre que `SENTRY_API_TOKEN` (ou `clienteSentry`) estiver disponível em eventos `issue` (`created` / `unresolved`), o Worker consulta `GET https://sentry.io/api/0/issues/{id}/events/latest/` antes de classificar. Em `event_alert`, o próprio `payload.data.event` já contém o evento completo (podendo também promover uma Issue aberta no GitHub caso o evento venha com `issue_id` / URL da Issue).

### 3. Ordem Total Monotônica (*High-Water Mark*) e Gestão de Labels no GitHub

Definimos 6 estados estritamente ordenados por `(origemRank, severidadeRank)`:

| Ordem | Chave `(Origem, Severidade)` | Prefixo do Título | Labels Taxonômicas Aplicadas | Canal | Prio `ntfy` |
|---|---|---|---|---|---|
| 1 | `(dev, erro)` | `⚪ [DEV • ERRO]` *(ou `🤖 [CAOS • ERRO]`)* | `origem:dev`, `bug`, `prioridade:p3-baixa` | `bugs_pre_prod` | `2` |
| 2 | `(dev, fatal)` | `⚪ [DEV • FATAL]` *(ou `🤖 [CAOS • FATAL]`)* | `origem:dev`, `severidade:fatal`, `prioridade:p2-media` | `bugs_pre_prod` | `2` |
| 3 | `(teste, erro)` | `🟡 [TESTE • ERRO]` | `origem:teste`, `bug`, `prioridade:p2-media` | `bugs_pre_prod` | `3` |
| 4 | `(teste, fatal)` | `🟠 [TESTE • FATAL]` | `origem:teste`, `severidade:fatal`, `prioridade:p1-alta` | `bugs_pre_prod` | `3` |
| 5 | `(producao, erro)` | `🔴 [PROD • ERRO]` | `origem:producao`, `bug`, `prioridade:p1-alta` | `incidentes_prod` | `4` |
| 6 | `(producao, fatal)` | `🚨 [PROD • FATAL]` | `origem:producao`, `severidade:fatal`, `prioridade:p0-critica` | `incidentes_prod` | `5` |

Paleta hexadecimal gerenciada idempotentemente pelo `Aresta Climb Bot`:
- `origem:producao`: `#B60205` | `origem:teste`: `#FB8C00` | `origem:dev`: `#CFD3D7`
- `severidade:fatal`: `#5319E7` | `bug`: `#D73A4A` | `emergencia`: `#B60205`
- `prioridade:p0-critica`: `#D93F0B` | `prioridade:p1-alta`: `#E99695` | `prioridade:p2-media`: `#FBCA04` | `prioridade:p3-baixa`: `#EDEDED`

Ao atualizar uma Issue existente encontrada via busca `org:aresta-climb repo:<repo> is:issue in:body "issues/<id>"`:
- As labels taxonômicas antigas do conjunto gerenciado são substituídas pelas do estado vencedor `max(estadoAtual, estadoNovo)`, mantendo quaisquer labels manuais externas.
- Para evitar notificações duplicadas, o `/webhook/sentry` despacha diretamente o alerta rico ao criar, reabrir ou promover uma Issue do Sentry, enquanto `/webhook/github` ignora `issues.opened` e `issues.reopened` disparados pelo próprio `Aresta Climb Bot` quando o corpo contiver link do Sentry (ou prefixos automáticos de falha de CI/Deploy), continuando a notificar normalmente ações feitas por humanos, feedbacks de usuários (`app-feedback`, sem link do Sentry → `comunidade_prs`) e Pull Requests (`comunidade_prs`).

### 4. Mapeamento Limpo de Variáveis dos 3 Canais

| Canal Interno | Secret Discord | Variável Tópico `ntfy` (`wrangler.jsonc`) | Rota de Ícone WebP |
|---|---|---|---|
| `incidentes_prod` | `DISCORD_WEBHOOK_EMERGENCIAS_URL` | `NTFY_TOPICO_INCIDENTES_PROD = "incidentes-prod"` | `/icones/incidentes_prod.webp` |
| `bugs_pre_prod` | `DISCORD_WEBHOOK_BUGS_URL` | `NTFY_TOPICO_BUGS_PRE_PROD = "bugs-pre-prod"` | `/icones/bugs_pre_prod.webp` |
| `comunidade_prs` | `DISCORD_WEBHOOK_COMUNIDADE_URL` | `NTFY_TOPICO_COMUNIDADE_PRS = "comunidade-e-prs"` | `/icones/comunidade_prs.webp` |

## Risks / Trade-offs

- **[Risco] Credenciais das lojas mobile ainda não cadastradas nos secrets do Worker no instante zero do deploy** → **Mitigação:** Quando o verificador da loja correspondente não estiver configurado no ambiente para um pacote mobile sem marcadores de `dev` ou `simulador`, o classificador assume conservadoramente `producao` (evitando jamais ocultar um erro real de usuários sob `teste`) e registra nos metadados do diagnóstico que a verificação de loja não estava configurada.
- **[Risco] Rate limit na API de Labels do GitHub em rajadas de erros** → **Mitigação:** Cache em memória no isolate do Worker dos repositórios cuja paleta de labels já foi sincronizada, realizando chamadas `POST/PATCH /labels` apenas uma vez por repositório por ciclo de vida do isolate.
- **[Risco] Issue aberta em `DEV` sofrer ocorrência em `PROD` sem disparo do webhook `issue` do Sentry** → **Mitigação:** Suportar promoção diretamente também na recepção de `event_alert` no `/webhook/sentry`, extraindo o `ID_SENTRY` de `event.issue_id` ou `event.web_url`, além de documentar a regra de *Event Alert* no Sentry.

## Migration Plan

1. Gerar os 3 ícones WebP `256x256` em Base64 e atualizar `icones_alertas_webp.ts`.
2. Implementar com TDD e 100% de cobertura as bibliotecas `verificador_lojas_publicacao.ts` (+ fake), `classificador_ambiente_sentry.ts`, extensões dos clientes Sentry/GitHub e roteamento em 3 canais no `index.ts`.
3. Atualizar `wrangler.jsonc` com os 3 novos tópicos do `ntfy` (`incidentes-prod`, `bugs-pre-prod`, `comunidade-e-prs`), cadastrar o secret `DISCORD_WEBHOOK_COMUNIDADE_URL` no Cloudflare Workers via `wrangler secret put` e publicar o Worker (`wrangler deploy`).
4. Publicar `docs/acompanhamento_alertas_celular.md` linkado no `README.md` e fornecer o checklist final de assinatura dos novos tópicos no `ntfy` e configuração opcional das secrets de leitura das lojas (`ANDROID_PLAY_STORE_CONFIG_JSON` e `APPSTORE_*`).
