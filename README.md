# Aresta Climb - Supabase Backend

Este repositório contém a infraestrutura de backend e as Edge Functions do **Aresta Climb**, utilizando o [Supabase](https://supabase.com/).

## 🎯 Funcionalidades Principais

1. **Sistema de Colaboração e Publicação do Aresta Editor**:
   - `git-proxy`: Proxy transparente para Git Smart HTTP com firewall de branch (`sugestao-*`), verificação de colisão, controle de autoria e bloqueio granular de moderação (`app_metadata.editor_bloqueado`, HTTP `403`).
   - `create-pr`: API REST para validação de escopo de pastas (`database/` restrito), verificação de `app_metadata.editor_bloqueado` (HTTP `403`) e abertura de Pull Requests automatizados via Bot no GitHub (`aresta-climb/aresta_db`).
2. **Sistema de Feedback In-App**:
   - `app-feedback`: Processamento seguro de relatórios, capturas de tela e diagnósticos do app móvel (com validação via Firebase App Check) para abertura de Issues no GitHub e persistência restrita no Supabase.
3. **Clima em Tempo Real, Consenso ONNX em Shards, Altimetria SRTM, Malha Viária e Contas/Comunidade**:
   - `atualizar-dados-dinamicos`: Orquestrador unificado acionado a cada 10 minutos (`3-59/10 * * * *` via `pg_cron` + `pg_net`) que consolida e publica no Cloudflare R2 (`dinamico.arestaclimb.com`, contratos em `aresta_api/openapi/{clima,clima_dinamico,interacoes_comunidade}.yaml`): (a) a camada comunitária aberta sob ODbL 1.0 (`LICENCA.txt` e `v1/picos/{pico_id}/comunidade.{binarypb,yaml}`, drenando `picos_comunidade_pendentes` a partir de `public.interacoes_comunidade` sem expor autores em carência); e (b) tempo real e alertas (`RainViewer`, `CEMADEN`, `NASA FIRMS`/`INPE` e `INMET Avisos`), compondo `v1/indice.{binarypb,yaml}` e `v1/sem_wn3/indice.binarypb` com os resumos e shards do consenso climático ONNX (`v2/meta/estado_consenso*.binarypb`) gerados a cada `30 min` pelo `aresta_pipelines` (`PMA-0068`).
   - `processar-exclusoes-agendadas`: Orquestrador diário (`15 4 * * *` via `pg_cron` + `pg_net` + Vault) que processa contas com carência de exclusão de 7 dias vencida (PEA-0036): limpa mídia no Cloudflare R2 diretamente via API S3 privada assinada com AWS SigV4 (sem rotas `/admin` expostas em Workers), executa `purgar_conta_agendada` transacionalmente (removendo contribuições, marcando `picos_comunidade_pendentes` e preservando encerramentos de alertas alheios sob o sentinela neutro `Sistema`), e envia e-mail transacional localizado (9 idiomas oficiais de `aresta_api/idiomas_oficiais`) via Resend (`conta@arestaclimb.com`). Suporta `{"dry_run": true}` para auditoria de saúde pós-deploy somente-leitura.
   - `enviar-email-auth`: Supabase *Send Email Auth Hook* assinado por HMAC-SHA256 Standard Webhooks (`SEND_EMAIL_HOOK_SECRET`, `PMA-0055`) que resolve o idioma do escalador em cascata fechada (`public.perfis.idioma_preferido` → `user_metadata.idioma_preferido` → `pt-BR`), renderiza e-mails de autenticação nos 9 idiomas oficiais (com suporte RTL em Árabe compatível com Gmail Web, separação estrita somente-OTP vs ações com link e suporte a *Secure Email Change* duplo concorrente) e entrega via Resend (`conta@arestaclimb.com`) dentro do orçamento de 5 s do GoTrue. Expõe `GET /functions/v1/enviar-email-auth` autenticada por `SUPABASE_SERVICE_ROLE_KEY` para smoke test pós-deploy e diário somente-leitura.
   - Esquemas PostgreSQL/RLS e PowerSync (`supabase/migrations/` e `supabase/powersync_sync_rules.yaml`): tabelas `perfis` (com `exclusao_agendada_em` e `idioma_preferido`), `cadenas`, `interacoes_comunidade` (com `pico_id` obrigatório e RLS restrita ao titular + *"Meus Alertas"*, sem leitura `anon`), `picos_comunidade_pendentes` (fila privada `service_role` alimentada por triggers), helpers privados em `interno.*` e RPCs `agendar_exclusao_minha_conta`, `cancelar_exclusao_minha_conta` e `purgar_conta_agendada` (contratos em `aresta_api/openapi/{perfil,perfil_admin,caderneta,interacoes_comunidade}.yaml`).
4. **Cloudflare Workers em Borda (`cloudflare/`)**:
   - `catalogo` (`catalogo.arestaclimb.com`): Sincronização incremental (Delta Squash) do catálogo SQLite (`catalogo.db`) via Cloudflare D1.
   - `cemaden-proxy` (`cemaden-proxy.arestaclimb.com`): Proxy autenticado com batching em 3 lotes de 9 UFs (sem `JSON.parse` na borda) e streaming de `311_24.json` para coleta nacional do CEMADEN via DNS resiliente da Cloudflare (`1.1.1.1`).
   - `feedback` (`feedback.arestaclimb.com`): Proxy com cache imutável para anexos de feedback e redirecionamento para diagnóstico no Supabase.
   - `fixalog` (`fixalog.app`): Portal público de verificação de laudos técnicos EPUB 3 assinados por XML-DSig ECDSA P-256 + OpenPubkey OIDC nos 9 idiomas oficiais (`?lang=` → `Accept-Language` → idioma do EPUB → `pt-BR`, com isolamento bidirecional do miolo assinado, CSP SHA-256 estrita, moderação assíncrona de mídias e streaming Byte-Range do R2, `PMA-0055`).
   - `app-links` (`aresta.cc`, `arestaclimb.com[/<lang>]/croquis*` e `perfil.arestaclimb.com/api/v1/perfil/midia*`): Verificação de Android App Links / iOS Universal Links (`.well-known`), negociação de idioma (`?lang=` → `Accept-Language` → `pt-BR`) nos encurtadores `aresta.cc`/`app.arestaclimb.com`, vitrine web SSR indexável nos 9 idiomas oficiais (`CATALOGO_IDIOMAS_OFICIAIS_ARESTA`) com suporte RTL, sobreposição de `PacoteTraducaoCroqui`, `<sitemapindex>` + sub-sitemaps particionados por idioma, `robots.txt` dedicado por subdomínio (`Disallow: /` em `perfil.arestaclimb.com`) e API de mídia de perfil autenticada do titular no bucket R2 dedicado `aresta-perfil` (bloqueio `403 CONTA_EXCLUSAO_AGENDADA` em carência; zero rotas `/admin` públicas).
   - `previa` (`previa.arestaclimb.com`): Proxy de artefatos de prévia de Pull Requests e túnel WebSocket do Editor Desktop.
   - `painel-api` (`aresta-painel-api`, via Service Binding `PAINEL_API` em `painel.arestaclimb.com`): BFF privado do Painel Unificado de Observabilidade, Métricas de Croquis e Explorador de Dados (`PEA-0044`), responsável por autenticação/RBAC no Supabase, gestão auditável de contas, cron de uptime de 5 min com logs diários `.ndjson`/`.ndjson.gz` no R2 Privado, ingestão da VM GCP e proxy live Sentry Business.
   - `alertas` (`alertas.arestaclimb.com`): Roteador central de webhooks assinados (Sentry e GitHub) com coordenação atômica cross-isolate via Durable Object SQLite (`CoordenadorAlertasDurableObject`, incluindo reprocessamento agendado de retentativas), classificação automática de ambiente (`DEV`, `TESTE`, `PRODUÇÃO`), propagação de rastreabilidade de commit (`git_sha` / `git_commit_data`) nas Issues do GitHub e alertas, promoção monotônica (*High-Water Mark*) de Issues e cores de labels no GitHub, guarda anti-cascata para fechamentos `not_planned`/`duplicate`, orquestrador determinístico `30 min` (`7,37 * * * *`) do consenso climático com failover automático para GCP Cloud Run Jobs (`aresta-pipelines-producao`) e smoke semanal às terças `09:07 UTC` (`PMA-0068`), notificações push móveis imediatas em 3 tópicos dedicados no `ntfy` (`ntfy.arestaclimb.com`: `incidentes-prod`, `bugs-pre-prod` e `comunidade-e-prs`), 3 canais somente-leitura no Discord e fallback automático via Resend (`contato@arestaclimb.com`) + fila no Cloudflare KV.
     - 📱 **[Guia: Como acompanhar alertas, bugs e feedbacks no celular (`docs/acompanhamento_alertas_celular.md`)](docs/acompanhamento_alertas_celular.md)**
     - 🌍 **[Guia: Regras de borda `sem_wn3`, CORS do R2 e failover Cloud Run (`docs/regras_borda_consenso_sem_wn3.md`)](docs/regras_borda_consenso_sem_wn3.md)**

---

## 🗂 Estrutura do Projeto

```text
cloudflare/
├── alertas/              # Worker roteador de alertas em 3 canais: ntfy + Discord + WAHA + fallback Resend (alertas.arestaclimb.com)
├── app-links/            # Worker de App Links, OpenGraph SSR e Umami (aresta.cc)
├── catalogo/             # Worker de Delta Sync do catálogo SQLite (catalogo.arestaclimb.com)
├── cemaden-proxy/        # Worker proxy autenticado com batching do CEMADEN via DNS 1.1.1.1 (cemaden-proxy.arestaclimb.com)
├── feedback/             # Worker de proxy de anexos de feedback (feedback.arestaclimb.com)
├── fixalog/              # Worker de verificação pública de laudos EPUB 3 em 9 idiomas (fixalog.app, PMA-0055)
├── painel-api/           # Worker privado BFF do Painel de Observabilidade (Service Binding em painel.arestaclimb.com, PEA-0044)
└── previa/               # Worker de prévia de Pull Requests (previa.arestaclimb.com)
gcp/
└── vm-servicos/          # Docker Compose da VM dedicada GCP (ntfy + WAHA + proxy Open-Meteo Brotli + Cloudflare Tunnel + monitor-saude Sentry)
scripts/
├── datalake/             # Camada fria do Data Lake climático v2 (backup D-2 / expurgo D-14 -> Google Drive .tar ustar, sync INMET 24h e setup OAuth, PEA-0040)
└── migracoes/            # Utilitários idempotentes one-off de migração de storage (ex.: `migrar_midia_perfil_r2.ts`, PMA-0057)
docs/
├── acompanhamento_alertas_celular.md # Instruções públicas para acompanhar alertas no celular via ntfy e Discord
└── regras_borda_consenso_sem_wn3.md  # Transform Rule gratuita sem_wn3, CORS R2 e provisionamento failover Cloud Run (PMA-0068)
supabase/
├── config.toml                  # Configuração principal do Supabase CLI
├── powersync_sync_rules.yaml    # Regras declarativas de replicação PowerSync (perfis e cadenas)
├── migrations/                  # Scripts SQL idempotentes de controle de versão do banco PostgreSQL
└── functions/                   # Edge Functions (Deno / TypeScript)
    ├── deno.json                # Import map compartilhado
    ├── compartilhado/           # Bibliotecas modulares e autocontidas (Library-First)
    ├── git-proxy/               # Função de proxy Git Smart HTTP
    ├── create-pr/               # Função de criação de Pull Requests
    ├── app-feedback/                  # Função de recebimento de feedbacks In-App
    ├── enviar-email-auth/             # Send Email Auth Hook em 9 idiomas via Resend (PMA-0055)
    ├── processar-exclusoes-agendadas/ # Job diário de purga pós-carência de 7 dias e e-mail localizado (PEA-0036)
    └── atualizar-dados-dinamicos/     # Orquestrador periódico (10 min) de comunidade ODbL 1.0, clima, fogo, altimetria SRTM e malha viária
└── tests/                             # Smoke tests presubmit em Supabase Docker real (`smoke_exclusao_conta_docker_test.ts`)
```

---

## 📧 Configuração do Supabase Auth com Resend (Send Email Hook — 9 Idiomas)

O envio de e-mails de autenticação (OTP de 6 dígitos no Aresta Climb e no Aresta Editor, confirmação de cadastro, recuperação, reautenticação e alteração de e-mail) nos **9 idiomas oficiais** é realizado pela Edge Function `enviar-email-auth` via API do Resend (`Aresta Climb <conta@arestaclimb.com>`):

1. **Pré-provisionamento do secret (antes do primeiro deploy em produção):**
   - Gere um segredo Standard Webhooks no formato `v1,whsec_<base64-32-bytes>` (também fornecido pelo Dashboard do Supabase ao configurar o *Send Email Hook*).
   - Cadastre-o via CLI antes do deploy para que o smoke pós-deploy somente-leitura (`GET /functions/v1/enviar-email-auth`) valide imediatamente:
     ```bash
     supabase secrets set SEND_EMAIL_HOOK_SECRET="v1,whsec_<base64>"
     ```
2. **Ativação do Hook no Dashboard do Supabase (após o smoke pós-deploy verde):**
   - Em **Authentication → Hooks → Send Email Hook**:
     - **Type**: HTTPS
     - **URI**: `https://<PROJECT_ID>.supabase.co/functions/v1/enviar-email-auth`
     - **Secret**: o mesmo valor configurado em `SEND_EMAIL_HOOK_SECRET`
   - Para rollback imediato, basta desabilitar o *Send Email Hook* no Dashboard.

---

## 🔑 Variáveis de Ambiente (Secrets)

As Edge Functions utilizam as seguintes variáveis de ambiente:

* `GITHUB_BOT_TOKEN`: **(Obrigatório em `git-proxy`/`create-pr`)** Token de acesso pessoal ou de GitHub App com permissão de escrita (`Contents: Read & Write`, `Pull Requests: Read & Write`) no repositório `aresta-climb/aresta_db`.
* `SENTRY_DSN`: **(Obrigatório em produção)** DSN de ingestão HTTP Envelope do Sentry usado por todas as Supabase Edge Functions e Cloudflare Workers (`relator_sentry.ts`) para reporte imediato de falhas críticas e alertas deduplicados de contingência.
* `NASA_FIRMS_MAP_KEY`: **(Produção — `atualizar-dados-dinamicos`)** Chave da API NASA FIRMS para consulta direta aos 3 satélites polares `VIIRS 375m` (`SNPP`, `NOAA-20` e `NOAA-21`), com contingência monitorada para o catálogo diário `INPE BDQueimadas`.
* `CEMADEN_PROXY_URL` / `CEMADEN_PROXY_TOKEN` / `CEMADEN_PROXY_CF_ACCESS_CLIENT_ID` / `CEMADEN_PROXY_CF_ACCESS_CLIENT_SECRET`: **(Opcionais — `atualizar-dados-dinamicos` e Worker `aresta-cemaden-proxy`)** URL base (`https://cemaden-proxy.arestaclimb.com`), segredo Bearer e Service Token Cloudflare Access Zero Trust do proxy em borda do CEMADEN (3 lotes de 9 UFs + streaming de `311_24.json`, com fallback direto explícito reportado ao Sentry caso o proxy falhe).
* `R2_PERFIL_ACCOUNT_ID` / `R2_PERFIL_ACCESS_KEY_ID` / `R2_PERFIL_SECRET_ACCESS_KEY`: **(Obrigatórios — `processar-exclusoes-agendadas`)** Credenciais S3 (AWS SigV4) do token R2 dedicado com escopo exclusivo no bucket `aresta-perfil` para remoção privada de mídias em `{autor_id_publico}/` (`R2_BUCKET_PERFIL`, opcional, padrão `aresta-perfil`).
* `R2_PERFIL_ENDPOINT_URL` / `RESEND_API_URL`: **(Opcionais — somente testes/smoke locais)** Sobrescrevem o endpoint S3 do R2 e da API Resend na Edge Function `processar-exclusoes-agendadas`.
* `RESEND_API_KEY`: **(Obrigatório — `processar-exclusoes-agendadas` e `enviar-email-auth`)** Chave dedicada do Resend (*Sending access* em `arestaclimb.com`) para envio dos e-mails transacionais de exclusão de conta e autenticação (`conta@arestaclimb.com`).
* `SEND_EMAIL_HOOK_SECRET`: **(Obrigatório — `enviar-email-auth`, `PMA-0055`)** Segredo Standard Webhooks no formato `v1,whsec_<base64>` (ou `whsec_<base64>`, mínimo 16 bytes decodificados) usado para validar a assinatura HMAC-SHA256 das chamadas do Supabase *Send Email Auth Hook*.
* `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY`: **(Automáticos)** Injetadas automaticamente pelo runtime do Supabase nas Edge Functions (em projetos com chaves modernas, o runtime injeta a chave `default` do tipo `secret`, prefixo `sb_secret_*`). Também devem ser configuradas no **Supabase Vault** como `supabase_url` e `service_role_key` (usando o mesmo valor `sb_secret_*`, **não** o JWT legado `eyJ...`) para os disparos `pg_cron` (`atualizar-dados-dinamicos-10m` e `processar-exclusoes-agendadas-diario`). No GitHub Actions, o smoke pós-deploy resolve dinamicamente a chave `default` (`type: "secret"`) via Supabase Management API usando `SUPABASE_ACCESS_TOKEN` e `SUPABASE_PROJECT_ID`.
* `R2_DINAMICO_ACCOUNT_ID` / `R2_DINAMICO_ACCESS_KEY_ID` / `R2_DINAMICO_SECRET_ACCESS_KEY` / `R2_BUCKET_HISTORICO` *(opcional, padrão `aresta-clima-historico`)* + `GOOGLE_DRIVE_CLIENT_ID` / `GOOGLE_DRIVE_CLIENT_SECRET` / `GOOGLE_DRIVE_REFRESH_TOKEN` / `GOOGLE_DRIVE_PASTA_RAIZ_ID` + `SENTRY_DSN`: **(Obrigatórios nos GitHub Actions do Data Lake Frio — `PEA-0040`)** Utilizados pelos workflows `.github/workflows/arquivar-datalake-google-drive.yml` (`06:00 UTC`) e `.github/workflows/sincronizar-inmet-historico.yml` (`07:00 UTC`) e pelos utilitários em `scripts/datalake/` (veja [`scripts/datalake/README.md`](scripts/datalake/README.md)).
* `PAINEL_INGESTAO_CLIMA_TOKEN` / `PAINEL_INGESTAO_URL` *(opcional, padrão `https://painel.arestaclimb.com`)*: **(Opcional — `atualizar-dados-dinamicos`, `PEA-0044`)** Segredo Bearer de máquina e URL base para enviar o snapshot histórico das 13 fontes climáticas ao endpoint `POST /api/v1/painel/ingestao/saude-clima` do Worker `aresta-painel-api`.

---

## 🧪 Executando os Testes

Conforme estabelecido em nossos [Princípios de Engenharia](AGENTS.md), seguimos TDD com testes orientados a comportamento e 100% de cobertura. Para rodar todos os testes unitários, de integração e de conformidade SPDX (incluindo Supabase Edge Functions e Cloudflare Workers):

```bash
deno test -A --config supabase/functions/deno.json supabase/functions/ scripts/datalake/ scripts/migracoes/ gcp/vm-servicos/ cloudflare/alertas/test/ cloudflare/app-links/test/ cloudflare/catalogo/test/ cloudflare/cemaden-proxy/test/ cloudflare/feedback/test/ cloudflare/fixalog/test/ cloudflare/painel-api/test/ cloudflare/previa/test/
```

---

## 🤝 Como Contribuir

Confira o guia unificado do ecossistema em **[https://arestaclimb.com/contribuir](https://arestaclimb.com/contribuir)**. Todas as contribuições entram via Pull Request com commits assinados via DCO (`git commit -s`), e funcionalidades novas ou mudanças de contrato exigem uma **PMA** aprovada em [`aresta_api/pmas/`](https://github.com/aresta-climb/aresta_api/tree/main/pmas).

---

## 💜 Apoio Open Source — Sentry

[![Monitorado com Sentry](https://img.shields.io/badge/Monitorado_com-Sentry-362D59?style=for-the-badge&logo=sentry&logoColor=white)](https://sentry.io/?utm_source=github&utm_medium=referral)

O ecossistema **Aresta Climb** conta com o apoio oficial do **[Sentry](https://sentry.io/?utm_source=github&utm_medium=referral)** através do seu programa de incentivo a projetos Open Source (**Sponsored Business Plan**), garantindo monitoramento de erros, alertas de anomalias e estabilidade em tempo real nas Supabase Edge Functions, nos Cloudflare Workers, no aplicativo móvel e no Editor Desktop.

