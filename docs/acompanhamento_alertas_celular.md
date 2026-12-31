# Acompanhamento de Alertas, Bugs e Feedbacks no Celular

Este guia explica como qualquer integrante ou colaborador do ecossistema **Aresta Climb** (`aresta_app`, `aresta_db`, `fixalog`, `aresta_backend` e `arestaclimb.com`) pode acompanhar em tempo real, direto no celular, os alertas de produção, bugs de pré-produção e feedbacks/PRs da comunidade.

Utilizamos uma instância própria do **[ntfy](https://ntfy.sh)** em **`https://ntfy.arestaclimb.com`** combinada com três canais somente-leitura no **Discord** e Issues categorizadas automaticamente no **GitHub**.

---

## 1. Os 3 Canais de Acompanhamento

Todo evento operacional é classificado e entregue em um de três tópicos independentes (com ícones próprios na tela de bloqueio), permitindo escolher exatamente o que você deseja acompanhar:

| Tópico no `ntfy` | Canal no Discord | O que chega neste canal | Ícone |
|---|---|---|---|
| **`incidentes-prod`** | `#🚨-incidentes-prod` | Crashes fatais (`P0`) e erros (`P1`) em **Produção**, picos de erro (*spikes*) e falhas na allowlist crítica de produção (`aresta_db/deploy.yml`, `aresta_db/monitor-release-editor.yml`, `aresta_backend/smoke-pos-deploy-borda.yml` na `main`/`v*` e erros internos em `pr-db-validator.yml`/`pr-integrator.yml`). | `PRODUÇÃO` (Vermelho) |
| **`bugs-pre-prod`** | `#🧪-bugs-pre-prod` | Crashes e erros em faixas de **Teste / Beta** (Google Play Internal/Closed/Open, TestFlight, Editor Beta, simuladores e robôs de revisão das lojas), builds **`-dev` / Robô Caótico** e demais falhas de CI/CD, releases e deploys externos em `main`/`v*`. | `PRÉ-PROD` (Âmbar) |
| **`comunidade-e-prs`** | `#💬-comunidade-e-prs` | **Feedbacks enviados pelo app** (`[Croqui]`, `[App]`, `[Fixalog]`), novos **Pull Requests** (sugestões de croquis e código) e Issues abertas manualmente. | `COMUNIDADE` (Azul-petróleo) |

```mermaid
flowchart TD
    S["Sentry & GitHub Webhooks"] --> W["aresta-alertas-worker"]
    W -->|"Produção & Allowlist Crítica"| C1["incidentes-prod (Prio 5 e 4)"]
    W -->|"Teste, Beta, -dev & CI/CD Geral"| C2["bugs-pre-prod (Prio 3 e 2)"]
    W -->|"Feedbacks In-App, PRs & Issues"| C3["comunidade-e-prs (Prio 3)"]
```

---

## 2. Como Configurar no Celular (`ntfy`)

O servidor `https://ntfy.arestaclimb.com` permite leitura aberta (*read-only*) para assinatura dos tópicos — **não é necessário login ou senha** para receber os alertas no aplicativo.

### Passo 1 — Instalar o aplicativo oficial `ntfy`

- **Android:** [Google Play — ntfy](https://play.google.com/store/apps/details?id=io.heckel.ntfy) *(ou via F-Droid)*
- **iOS (iPhone / iPad):** [App Store — ntfy](https://apps.apple.com/app/ntfy/id1625396347)

### Passo 2 — Assinar os tópicos do Aresta Climb

1. Abra o aplicativo **ntfy** e toque no botão **`+`** (*Inscrever-se em um tópico* / *Subscribe to topic*).
2. Marque a opção **Usar outro servidor** (*Use another server*) e preencha:
   ```text
   https://ntfy.arestaclimb.com
   ```
   *(Dica: nas configurações gerais do app, você pode definir `https://ntfy.arestaclimb.com` como **Servidor padrão** para não precisar digitá-lo a cada tópico.)*
3. Inscreva-se nos tópicos desejados (um de cada vez):
   - `incidentes-prod` *(recomendado para toda a equipe técnica)*
   - `comunidade-e-prs` *(recomendado para curadores de croquis e revisores)*
   - `bugs-pre-prod` *(recomendado durante ciclos ativos de desenvolvimento, QA e TestFlight/Beta)*

### Passo 3 — Ajustes recomendados no sistema operacional

- **No Android:** Ao abrir o `ntfy` pela primeira vez, aceite o banner para **desativar a otimização de bateria** (*Ignore battery optimizations*). Isso mantém a conexão *Instant Delivery* ativa em segundo plano com consumo mínimo.
- **No iOS:** Permita notificações ao assinar o primeiro tópico. O servidor já está integrado ao relay APNs oficial para entrega instantânea com a tela bloqueada.

---

## 3. Como Funcionam os Sons, Prioridades e Botões Rápidos

Cada notificação enviada pelo `aresta-alertas-worker` já calibra automaticamente a urgência sonora do `ntfy` e traz **até 3 botões clicáveis** (`Discord`, `GitHub` e `Sentry`) direto na bandeja de notificações:

| Prioridade `ntfy` | Comportamento no Celular | Quando é usada |
|---|---|---|
| **5 (Máxima / Urgente)** | Alarme forte, vibração longa e destaque persistente | `🚨 [PROD • FATAL]`, spikes de erro e falhas na allowlist crítica (`aresta_db/deploy.yml`, `monitor-release-editor.yml`, `smoke-pos-deploy-borda.yml` na `main`/`v*`, ou erro interno em `pr-db-validator.yml`/`pr-integrator.yml`) |
| **4 (Alta)** | Som destacado e pop-up na tela | `🔴 [PROD • ERRO]` (erros não-fatais em produção no Sentry) |
| **3 (Padrão)** | Bip padrão de notificação | `🟠 [TESTE • FATAL]`, `🟡 [TESTE • ERRO]`, feedbacks de usuários e novos PRs |
| **2 (Baixa / Silenciosa)** | **Apenas push visual** na barra de notificações (sem som nem vibração) | `⚪ [DEV • FATAL]`, `⚪ [DEV • ERRO]`, `🤖 [CAOS • ...]` e falhas gerais de CI/CD, releases ou deploys externos em `main`/`v*` (`🧪 [FALHA DE CI PRÉ-PROD]` / `🧪 [FALHA DE DEPLOY PRÉ-PROD]`) |

> **Dica para finais de semana ou escalada na rocha:** Se quiser pausar notificações de desenvolvimento e QA sem perder problemas reais de usuários, toque e segure apenas o tópico **`bugs-pre-prod`** no app do `ntfy` e ative *Silenciar notificações* (*Mute notifications*), mantendo **`incidentes-prod`** ativo.

---

## 4. Entendendo os Títulos e Cores nas Issues do GitHub

Para evitar que bugs locais ofusquem problemas reais de escaladores em campo, o `Aresta Climb Bot` aplica automaticamente prefixos visuais, labels coloridas e prioridade em cada Issue aberta a partir do Sentry:

| Título da Issue | Labels de Origem e Severidade | Prioridade |
|---|---|---|
| `🚨 [PROD • FATAL] <erro>` | `origem:producao` (vermelho escuro) + `severidade:fatal` (roxo) | `prioridade:p0-critica` |
| `🔴 [PROD • ERRO] <erro>` | `origem:producao` (vermelho escuro) + `bug` | `prioridade:p1-alta` |
| `🟠 [TESTE • FATAL] <erro>` | `origem:teste` (laranja) + `severidade:fatal` (roxo) | `prioridade:p1-alta` |
| `🟡 [TESTE • ERRO] <erro>` | `origem:teste` (laranja) + `bug` | `prioridade:p2-media` |
| `⚪ [DEV • FATAL] <erro>` *(ou `🤖 [CAOS • FATAL]`)* | `origem:dev` (cinza) + `severidade:fatal` (roxo) | `prioridade:p2-media` |
| `⚪ [DEV • ERRO] <erro>` | `origem:dev` (cinza) + `bug` | `prioridade:p3-baixa` |

### Regra de Promoção Automática (*High-Water Mark*)

- Se um bug foi detectado primeiro em `-dev` (`⚪ [DEV • ERRO]`, cinza) — esteja a Issue aberta ou já fechada — e posteriormente ocorrer em **Teste** ou **Produção**, o Worker **reabre a mesma Issue, promove automaticamente o título, a cor e a prioridade** para o novo patamar mais crítico e dispara o alerta correspondente em `incidentes-prod`.
- O inverso nunca ocorre: uma Issue que já atingiu `PROD` jamais é rebaixada se um desenvolvedor reproduzi-la localmente em uma build `-dev`.
- Toda discussão técnica sobre um alerta deve acontecer **na Issue ou PR do GitHub** (os canais do Discord operam como murais somente-leitura para consulta rápida do histórico).
