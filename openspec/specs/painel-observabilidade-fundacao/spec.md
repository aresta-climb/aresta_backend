# painel-observabilidade-fundacao Specification

## Purpose

Define o controle de acesso RBAC auditável no Supabase Postgres (`papeis_painel`, `autores_croquis_painel`, `auditoria_painel_acesso`), o snapshot recente de saúde do banco e a fundação do Worker Cloudflare `aresta-painel-api` responsável por autenticação fail-closed, gestão de contas, cron de uptime de 5 minutos com logs diários compactados de forma não-destrutiva no R2 Privado, ingestão da VM GCP e proxy live da Sentry Business REST API.

## Requirements

### Requirement: Controle de acesso RBAC auditável com proteção contra account takeover e lockout
O banco de dados Supabase Postgres SHALL manter `public.papeis_painel`, `public.autores_croquis_painel` e `public.auditoria_painel_acesso` com RLS habilitado sem políticas públicas (acesso exclusivo `service_role`) e RPCs transacionais `SECURITY DEFINER` que protejam contra *account takeover* pós-exclusão, neguem contas em carência de exclusão, permitam re-convite sem colisão após revogação e impeçam remoção do último `admin` ativo vinculado.

#### Scenario: Primeiro login de pré-cadastro confirmado vincula `user_id` e registra auditoria
- **WHEN** um usuário autenticado com `email_confirmed_at IS NOT NULL` e sem exclusão agendada (`perfis.exclusao_agendada_em IS NULL`) chama `GET /api/v1/painel/sessao` e existe pré-cadastro ativo em `papeis_painel` com `email_normalizado` igual, `user_id IS NULL` e `ja_vinculado = false`
- **THEN** o sistema SHALL vincular `user_id = jwt.sub` e marcar `ja_vinculado = true` de forma atômica, gravar `USER_ID_VINCULADO_PRIMEIRO_LOGIN` em `auditoria_painel_acesso` e responder `HTTP 200` com `autorizado: true`, `papel` e `croquis_permitidos`

#### Scenario: Exclusão de conta no Auth desativa acesso e impede auto-amarração posterior
- **WHEN** um registro em `auth.users` é removido (ex.: via `purgar_conta_agendada`), fazendo `papeis_painel.user_id` transicionar de `NOT NULL` para `NULL`
- **THEN** o trigger em `papeis_painel` SHALL marcar `ativo = false` preservando `ja_vinculado = true`
- **AND** uma nova conta criada posteriormente com o mesmo endereço de e-mail SHALL NOT receber auto-amarração em `resolver_sessao_painel` sem re-provisionamento explícito por um `admin`

#### Scenario: Pré-cadastro não confirmado, conta em carência de exclusão ou sem papel recebe fail-closed
- **WHEN** um usuário autenticado sem `email_confirmed_at`, com `perfis.exclusao_agendada_em IS NOT NULL` ou sem registro ativo em `papeis_painel` chama `GET /api/v1/painel/sessao`
- **THEN** o sistema SHALL NOT vincular `user_id` e SHALL responder `HTTP 200` com `autenticado: true`, `autorizado: false`, `papel: null` e `croquis_permitidos: []`
- **AND** qualquer chamada desse usuário às rotas operacionais ou administrativas SHALL responder `HTTP 403`

#### Scenario: Revogação seguida de novo pré-cadastro com outro e-mail não gera colisão `unique_violation`
- **WHEN** um usuário (`user_id = U1`) tem sua conta antiga revogada (`ativo = false`) e posteriormente recebe novo pré-cadastro ativo em um novo endereço de e-mail (`user_id IS NULL, ativo = true`)
- **THEN** o índice único parcial `WHERE ativo = true AND user_id IS NOT NULL` SHALL permitir a nova vinculação ao `user_id = U1` no primeiro login confirmado sem erro `23505` e sem conflito com a linha revogada histórica

#### Scenario: Proteção contra lockout exige ao menos um `admin` ativo com `user_id` vinculado
- **WHEN** um `admin` tenta desativar, revogar (`DELETE /api/v1/painel/admin/contas/{conta_id}`) ou alterar o papel (`PUT /api/v1/painel/admin/contas`) da última conta com `papel = 'admin'`, `ativo = true` e `user_id IS NOT NULL` (mesmo que existam pré-cadastros `admin` ainda com `user_id IS NULL`)
- **THEN** a RPC transacional sob *advisory lock* SHALL abortar a operação sem alterar o banco e o Worker SHALL responder `HTTP 409`
- **AND** revogar um pré-cadastro `admin` ainda não vinculado (`user_id IS NULL`) SHALL continuar permitido normalmente

#### Scenario: Gestão de contas é restrita a administradores e grava auditoria imutável
- **WHEN** um `admin` cria, atualiza ou revoga uma conta via `/api/v1/painel/admin/contas`, ou quando um `dev` / `autor_croqui` tenta acessar essas rotas
- **THEN** para `admin` o sistema SHALL persistir a alteração e gravar o evento correspondente em `auditoria_painel_acesso`, retornando `HTTP 200`
- **AND** para `dev` ou `autor_croqui` o sistema SHALL responder `HTTP 403`

### Requirement: Privacidade estrita e cabeçalhos anti-indexação em todas as respostas do painel
O Worker `aresta-painel-api` SHALL bloquear indexação em `GET /robots.txt`, expor sonda leve `GET /health` e aplicar cabeçalhos defensivos (`X-Robots-Tag: noindex, nofollow, noarchive`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` e `Referrer-Policy: same-origin`) em 100% das respostas externas da API.

#### Scenario: Consulta a `/robots.txt` e `/health` retorna cabeçalhos anti-indexação
- **WHEN** um cliente realiza `GET /robots.txt` ou `GET /health` no Worker `aresta-painel-api`
- **THEN** `/robots.txt` SHALL responder `HTTP 200` com `User-agent: *\nDisallow: /` e `X-Robots-Tag: noindex, nofollow, noarchive`
- **AND** `/health` SHALL responder `HTTP 200` JSON contendo `{ ok: true, servico: "aresta-painel-api", ts }` com `Cache-Control: no-store`

### Requirement: Cron de uptime dos 13 backends, logs diários compactados no R2 Privado e ingestão da VM GCP
O Worker `aresta-painel-api` SHALL executar a cada 5 minutos sondas HTTP com `AbortSignal.timeout` nos 13 alvos canônicos (incluindo `aresta-cemaden-proxy`, usando URLs canônicas de `aresta_api`, cabeçalhos Cloudflare Access quando configurados e `obter_snapshot_saude_banco_painel`), anexar NDJSON diário no R2 Privado, compactar `D-1` para `.ndjson.gz` sem sobrescrita destrutiva após `00:05 UTC`, emitir Sentry Crons (`aresta-painel-uptime-cron`) e aceitar `POST /api/v1/painel/ingestao/vm-gcp` com token em tempo constante.

#### Scenario: Execução agendada sonda os 13 alvos, grava NDJSON e envia check-ins Sentry Crons
- **WHEN** o gatilho `scheduled` (`*/5 * * * *`) do Worker `aresta-painel-api` executa
- **THEN** o sistema SHALL enviar check-in `in_progress` para `aresta-painel-uptime-cron`, sondar todos os 13 alvos com timeout explícito (gravando `status: null` em erro de rede/timeout, jamais `0`), anexar a linha em `logs_saude/uptime_backends/ano=AAAA/mes=MM/uptime_AAAA-MM-DD.ndjson` e concluir com check-in `ok`

#### Scenario: Compactação diária de `D-1` mescla com `.ndjson.gz` pré-existente antes de remover `.ndjson`
- **WHEN** o cron executa após `00:05 UTC` e existe `.ndjson` de `D-1` (inclusive após chegada tardia de linha quando `.ndjson.gz` de `D-1` já havia sido gravado)
- **THEN** o sistema SHALL descomprimir eventual `.ndjson.gz` existente de `D-1`, mesclar com o `.ndjson`, deduplicar por `ts` em ordem cronológica, gravar o novo `.ndjson.gz` via `CompressionStream('gzip')` e remover o `.ndjson` bruto apenas após escrita confirmada

#### Scenario: Ingestão da VM GCP valida Bearer token em tempo constante e grava em `logs_saude/vm_gcp/`
- **WHEN** `monitor-saude` envia `POST /api/v1/painel/ingestao/vm-gcp` com token válido ou inválido
- **THEN** com token válido e payload conforme `RequisicaoIngestaoVmGcp`, o Worker SHALL anexar a linha em `logs_saude/vm_gcp/ano=AAAA/mes=MM/vm_gcp_AAAA-MM-DD.ndjson` e responder `HTTP 202`
- **AND** com token ausente ou inválido, SHALL responder `HTTP 401` sem tocar o R2

#### Scenario: Consulta de saúde de backends agrega disponibilidade e falhas recentes do Supabase
- **WHEN** um `admin` ou `dev` chama `GET /api/v1/painel/saude/backends?inicio=...&fim=...`
- **THEN** o sistema SHALL ler arquivos `.ndjson.gz` e `.ndjson` do intervalo (máximo `90` dias, mesclando e deduplicando por `ts` quando ambos existirem no mesmo dia), calcular uptime `%`, latência média e P95 por alvo, consultar `obter_snapshot_saude_banco_painel` (retornando as 10 falhas **mais recentes** `DESC` de `net._http_response` e `cron.job_run_details`, `tamanho_banco_bytes`, `maior_id_http_response` e `maior_runid_cron`) e responder `HTTP 200` conforme `RespostaSaudeBackends`
- **AND** intervalos superiores a `90` dias ou inválidos SHALL retornar `HTTP 400`, e acessos por `autor_croqui` SHALL retornar `HTTP 403`

### Requirement: Proxy live da Sentry Business REST API com resolução de IDs, expansão de ambientes e cache volátil
O Worker `aresta-painel-api` SHALL expor `GET /api/v1/painel/erros/sentry` exclusivo para `admin` e `dev`, resolvendo `slug <-> project_id` numérico via `/organizations/{org}/projects/`, filtrando `category=error` e `outcome=accepted` em `stats_v2`, expandindo ambientes canônicos (`producao`, `teste`, `dev`), enriquecendo top 25 issues abertas com `servico` e `github_issue_url`, e aplicando cache interno de `180 s` sem comprometer `Cache-Control: no-store` na borda.

#### Scenario: Consulta de erros Sentry resolve slug para ID numérico, expande ambientes e respeita cache interno
- **WHEN** um `admin` ou `dev` chama `GET /api/v1/painel/erros/sentry` com parâmetros opcionais `periodo`, `projeto`, `servico` e `ambiente`
- **THEN** o Worker SHALL resolver `projeto` (slug) para seu ID numérico via `/organizations/{org}/projects/`, consultar `stats_v2` com `category=error&outcome=accepted` (ou `events-stats` quando `servico` ou `ambiente` estiver presente), expandir `ambiente` para todos os nomes equivalentes emitidos pelos clientes (`producao`/`production`/`prod`, `teste`/`test`/`beta`/`staging`/`pre_launch_report`/`internal`, `dev`/`development`/`debug`/`robo_caotico`/`smoke_ci`), mapear IDs numéricos de volta para slugs, armazenar o DTO em `caches.default` sob `Cache-Control: public, max-age=180` e responder ao cliente com `HTTP 200` e `Cache-Control: no-store`
- **AND** em erro HTTP `5xx`/rede do Sentry, SHALL reportar a falha via `relatarErroSentry` e responder `HTTP 502` explícito (Fail-Fast)
