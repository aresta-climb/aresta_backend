# Proposal

## Why

Atualmente, todos os erros e crashes capturados pelo Sentry no ecossistema Aresta (`aresta_app`, `aresta_db`, `fixalog`, `aresta_backend` e `arestaclimb.com`) abrem e reabrem Issues no GitHub sem distinção visual de maturidade da build (`DEV`, `TESTE` ou `PRODUÇÃO`), além de misturarem incidentes reais de produção com bugs locais (`-dev` / Robô Caótico), robôs de revisão de lojas (emuladores / Firebase Test Lab), feedbacks comunitários e Pull Requests nos mesmos dois canais de alerta. Precisamos classificar deterministicamente a origem e a severidade de cada ocorrência, diferenciando títulos, cores de labels, prioridades, promoção monotônica na reabertura/recorrência e roteamento em três canais dedicados no Discord e no `ntfy` com ícones próprios.

## What Changes

- **Classificação determinística de origem (`DEV` < `TESTE` < `PRODUÇÃO`) e severidade (`ERRO` < `FATAL`)**:
  - Consulta do último evento da Issue na API do Sentry para obter `release`, `dist`, `environment`, `tags` (`canal`, `robo_loja`, `origem_crash`) e `contexts` (`device.simulator`, `dart_context.compile_mode`).
  - Detecção de simuladores/emuladores (`contexts.device.simulator === true` e assinaturas AOSP `sdk_gphone`/`ranchu`/`goldfish`/`emulator`) e de aparelhos físicos do Google Play Pre-Launch Report (`robo_loja === "true"` oriunda de `firebase.test.lab`), limitando sua origem máxima a `TESTE`.
  - Verificação automática de publicação em produção nas lojas mobile (`Google Play Android Publisher API` e `App Store Connect API`) com cache de 15 minutos no Cloudflare KV para distinguir builds sem `-dev` já publicados em `PRODUÇÃO` de builds ainda restritos a faixas de `TESTE` (Internal, Closed, Open, TestFlight).
  - Suporte ao canal de execução do Editor Desktop (`aresta_db`) via tag `canal` (`beta` → `TESTE`, `producao` → `PRODUÇÃO`) e `environment: "smoke_ci"` (`DEV`).
- **Diferenciação visual, deduplicação por ID do Sentry e promoção monotônica (*High-Water Mark*) no GitHub**:
  - Padronização de títulos em 6 patamares (`🚨 [PROD • FATAL]`, `🔴 [PROD • ERRO]`, `🟠 [TESTE • FATAL]`, `🟡 [TESTE • ERRO]`, `⚪ [DEV • FATAL]` / `🤖 [CAOS • FATAL]`, `⚪ [DEV • ERRO]`).
  - Sincronização idempotente da paleta de cores das labels (`origem:producao`, `origem:teste`, `origem:dev`, `severidade:fatal`, `prioridade:p0-critica` a `prioridade:p3-baixa`) nos repositórios do GitHub via `Aresta Climb Bot`.
  - Substituição da deduplicação por título exato pela busca canônica do identificador `issues/<ID_SENTRY>` no corpo da Issue (aberta ou fechada), promovendo título, labels e prioridade sempre que uma nova ocorrência atingir origem ou severidade superior, sem jamais rebaixar Issues já promovidas.
- **BREAKING — Reestruturação do roteamento de alertas em 3 canais dedicados (Discord + `ntfy` + ícones WebP)**:
  - **Canal 1 (`incidentes-prod`)**: Bugs e crashes do Sentry em `PRODUÇÃO` (`FATAL` com prioridade `5` no `ntfy`; `ERRO` com prioridade `4` no `ntfy`), alertas de métrica/spike e falhas de CI/CD ou deploy em branches de produção/release (`main`, `master`, `v*`, `deploy.yml`, erro interno de `pr-*.yml`).
  - **Canal 2 (`bugs-pre-prod`)**: Bugs e crashes do Sentry em `TESTE` (prioridade `3` no `ntfy`) e `DEV` / `CAOS` (prioridade `2` — push visual silencioso no `ntfy`).
  - **Canal 3 (`comunidade-e-prs`)**: Feedbacks enviados por usuários in-app (`[Croqui]`, `[App]`, `[Fixalog]`), Pull Requests e Issues manuais da comunidade (prioridade `3` no `ntfy`).
  - Geração e exposição de 3 ícones WebP distintos (`256x256`) servidos pelo Worker (`/icones/incidentes_prod.webp`, `/icones/bugs_pre_prod.webp`, `/icones/comunidade_prs.webp`).
- **Documentação pública de acompanhamento móvel**:
  - Criação de guia passo a passo no repositório explicando como acompanhar os 3 canais no celular via `ntfy` (`ntfy.arestaclimb.com`) e Discord, referenciado diretamente no `README.md`.

## Capabilities

### New Capabilities
- `roteamento-alertas-ambientes`: Classificação de origem (`DEV`, `TESTE`, `PRODUÇÃO`) e severidade (`ERRO`, `FATAL`) de eventos do Sentry e GitHub, gestão visual e promoção monotônica de Issues no GitHub, e entrega roteada em 3 canais dedicados (Discord, `ntfy` com ícones WebP próprios, WAHA e fallback Resend/KV).

### Modified Capabilities
<!-- Nenhuma capability prévia cadastrada em openspec/specs/ -->

## Impact

- **Cloudflare Worker `aresta-alertas-worker` (`cloudflare/alertas/`)**:
  - Novos módulos desacoplados para classificação de origem/severidade, verificação de publicação nas lojas mobile (Google Play / App Store Connect + cache KV) e gerenciamento visual/promoção monotônica de Issues e labels no GitHub, com respectivos Fakes determinísticos e testes comportamentais 1:1 (100% de cobertura).
  - Atualização de `wrangler.jsonc` para os 3 tópicos do `ntfy` (`incidentes-prod`, `bugs-pre-prod`, `comunidade-e-prs`) e suporte aos 3 webhooks do Discord e credenciais opcionais de leitura das lojas.
  - Novos ícones WebP em `cloudflare/alertas/src/icones_alertas_webp.ts`.
- **Documentação**:
  - Novo documento `docs/acompanhamento_alertas_celular.md` e atualização do `README.md` raiz.
- **Contratos com repositórios irmãos (`aresta_app`, `fixalog` e `aresta_db`)**:
  - Consumo imediato das tags opcionais `robo_loja` (`firebase.test.lab` no Android) e `canal` (`beta` / `producao` no Editor Desktop), além de `environment: "smoke_ci"`.
