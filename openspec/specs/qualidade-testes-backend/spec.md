# qualidade-testes-backend Specification

## Purpose

Garantir conformidade executável da suíte de testes e da higiene de borda do `aresta_backend` com o `AGENTS.md`, impedindo imports de código `test-only` em produção, exigindo espelhamento 1:1, bloqueando mutações globais e medindo cobertura de testes no CI.

## Requirements

### Requirement: Bloqueio Arquitetural de Imports e Localização de Fakes em Produção
O repositório MUST executar um validador arquitetural em `supabase/functions/compartilhado/` que rejeite qualquer import de arquivo `*_fake.ts` a partir de código de produção, qualquer arquivo `*_fake.ts` localizado dentro de `cloudflare/*/src/`, e qualquer referência a `*_fake.ts` em `Dockerfile*` ou workflows `.github/workflows/deploy-*.yml`, mantendo `DEBITO_IMPORTS_FAKE_EM_PRODUCAO` e `DEBITO_FAKES_EM_SRC` permanentemente vazias (`[]`).

#### Scenario: Produção importando `*_fake.ts` fora da lista legada falha o CI
- **WHEN** qualquer arquivo `.ts` de produção importa um módulo `*_fake.ts` (por valor ou `import type`)
- **THEN** o validador arquitetural reporta o arquivo e o import proibido e falha o teste sem exceções legadas

#### Scenario: Fake criado dentro de `cloudflare/*/src/` falha o CI
- **WHEN** qualquer arquivo `*_fake.ts` é posicionado dentro de `cloudflare/*/src/`
- **THEN** o validador arquitetural reporta a localização proibida e falha o teste sem exceções legadas

#### Scenario: `Dockerfile*` ou workflow de deploy referenciando `*_fake.ts` falha o CI
- **WHEN** qualquer `Dockerfile*` (como `gcp/vm-servicos/Dockerfile.monitor`) ou `.github/workflows/deploy-*.yml` inclui um arquivo `*_fake.ts`
- **THEN** o validador arquitetural reporta a referência proibida em artefato de deploy e falha a suíte de testes

### Requirement: Espelhamento 1:1 e Proibição de Mocks, Mutações Globais e Imports Legados
O validador arquitetural SHALL exigir espelhamento 1:1 de arquivos `.ts` e bloquear mocks, atribuições a `globalThis.fetch`, `deno.land/std@`, acessos `as any` a campos privados e tags sintéticas `service` em todo o `aresta_backend`, mantendo `DEBITO_SEM_ESPELHAMENTO_1_1` e `DEBITO_PADROES_PROIBIDOS_TESTES` permanentemente vazias (`[]`).

#### Scenario: Novo teste com `globalThis.fetch =` ou `deno.land/std@` falha o CI
- **WHEN** qualquer arquivo de teste muta `globalThis.fetch` ou importa `deno.land/std@`
- **THEN** o validador arquitetural reporta arquivo, linha e padrão proibido e falha a suíte sem exceções legadas

#### Scenario: Entrada obsoleta em lista de débito legado é bloqueada
- **WHEN** uma entrada é adicionada ou permanece obsoleta em qualquer lista de débito legado
- **THEN** o validador arquitetural reporta a inconsistência e falha a suíte

### Requirement: Cobertura no CI e Paridade Local/Wrangler dos Workers
O workflow `.github/workflows/pr-code-validator.yml` SHALL executar os testes com coleta de cobertura (`--coverage` e `deno coverage`), os 7 Cloudflare Workers MUST alinhar o script local `test` ao comando `--config ../../supabase/functions/deno.json` do CI e declarar `preview_urls: false` quando não possuírem bloco `previews` isolado.

#### Scenario: Todos os Workers executam testes com a mesma configuração do CI e bloqueiam preview URLs sem recursos isolados
- **WHEN** os arquivos `package.json`, `wrangler.jsonc`/`wrangler.toml` e `.github/workflows/pr-code-validator.yml` são inspecionados
- **THEN** cada Worker declara `preview_urls: false` (ou `preview_urls = false`), usa `--config ../../supabase/functions/deno.json` no script `test`, e o workflow de PR executa coleta e relatório de cobertura

### Requirement: Empacotamento Wrangler Dry-Run e Integração Real em Workerd/Miniflare
O workflow `.github/workflows/pr-code-validator.yml` MUST executar `npm ci`, `npx wrangler deploy --dry-run --outdir=...` e a suíte de integração em `workerd` (Miniflare) para todos os Cloudflare Workers de `cloudflare/*`, validando o bundle final compilado contra os esquemas SQL canônicos em `aresta_api/sql/*.sql` (D1 SQLite real) e bindings reais de Durable Objects SQLite, R2, KV e Cache API.

#### Scenario: Worker compila via Wrangler e responde no runtime real `workerd`
- **WHEN** o job `testar-cloudflare-workers` executa para qualquer Worker em `cloudflare/*`
- **THEN** o bundle é compilado sem erros com `wrangler deploy --dry-run`, inicializado no `workerd` via Miniflare com seus bindings reais (D1/DO/R2/KV/Cache) e aprovado nos testes de rotas HTTP, segurança e persistência real

### Requirement: Smoke Test Docker de Colaboração (`git-proxy`/`create-pr`) e Feedback (`app-feedback`)
O job `smoke-exclusao-conta-docker` em `.github/workflows/pr-code-validator.yml` MUST executar `supabase/tests/smoke_colaboracao_feedback_docker_test.ts` contra o PostgreSQL, PostgREST, GoTrue e Storage reais do Supabase Docker.

#### Scenario: Fluxos reais de `app-feedback`, `git-proxy` e `create-pr` passam contra Supabase Docker
- **WHEN** `smoke_colaboracao_feedback_docker_test.ts` executa sobre a instância local do Supabase CLI com todas as migrations aplicadas
- **THEN** `processed_feedbacks` garante idempotência `23505`, `feedback_diagnosticos` aplica isolamento RLS, `feedback_anexos` persiste PNG válido rejeitando assinatura adulterada (400), e `git-proxy`/`create-pr` autenticam via GoTrue real com isolamento de posse em `sugestoes_branches`

### Requirement: Smoke Sintético Read-Only Pós-Deploy na Borda
O repositório SHALL manter a biblioteca `supabase/functions/compartilhado/verificador_smoke_borda.ts` (com teste espelhado 1:1) e o workflow `.github/workflows/smoke-pos-deploy-borda.yml` para sondar de forma somente-leitura a disponibilidade HTTP e cabeçalhos obrigatórios de segurança em `arestaclimb.com` e nos Cloudflare Workers públicos.

#### Scenario: Verificação sintética detecta indisponibilidade ou remoção de cabeçalhos de segurança na borda
- **WHEN** qualquer alvo público retorna status HTTP divergente, falha de rede/timeout ou omite cabeçalho obrigatório (`Content-Security-Policy`, `X-Content-Type-Options`, `X-Frame-Options`, `X-Robots-Tag`, `Cache-Control`)
- **THEN** `executarSmokeBorda` reporta todos os alvos reprovados com diagnóstico explícito e o executável retorna código de saída não zero

### Requirement: Gate Bloqueante de Cobertura LCOV e `deno lint` no CI
O workflow `.github/workflows/pr-code-validator.yml` MUST executar `deno lint --config supabase/functions/deno.json` de forma bloqueante e validar a cobertura LCOV via `supabase/functions/compartilhado/validador_cobertura_lcov.ts` aplicando pisos mínimos de linhas/branches por job e pisos estritos para módulos críticos de segurança e protocolo.

#### Scenario: Regressão de cobertura ou violação de lint bloqueia Pull Request no CI
- **WHEN** um Pull Request reduz a cobertura abaixo do piso configurado ou introduz erro de `deno lint` (`no-empty`, `no-unused-vars`, `no-ex-assign`, `no-import-prefix`, `prefer-const`, `no-control-regex`)
- **THEN** o `validador_cobertura_lcov.ts` ou o `deno lint` reporta os arquivos afetados e encerra com código de saída diferente de zero

### Requirement: Auditoria de Mutation Testing nos Módulos Críticos do Backend
O repositório SHALL manter `supabase/functions/compartilhado/auditor_mutacao.ts` (com teste espelhado 1:1) e `.github/workflows/auditoria-mutacao-semanal.yml` avaliando sempre os 6 módulos críticos de segurança e protocolo mais arquivos-fonte modificados desde a última execução concluída, sob cadência condicional diária com piso de 7 dias e limiar mínimo de `80%`.

#### Scenario: Auditoria de mutação executa sem modificar o workspace e reprova abaixo do limiar
- **WHEN** `auditor_mutacao.ts` gera mutantes semânticos para um módulo crítico (`validador_escopo_arquivos.ts`, `validador_regras_branch.ts`, `analisador_pkt_line.ts`, `extrator_indice_epub.ts`, `verificador_assinatura_laudo.ts`, `validador_jwt.ts`) e executa os testes correspondentes em sandbox isolada
- **THEN** reporta o Mutation Score e cada mutante sobrevivente (arquivo, linha e transformação), retornando código de saída diferente de zero se o score ficar abaixo do limiar mínimo configurado (`80%`)

#### Scenario: Auditoria de mutação incorpora arquivos modificados desde a última execução concluída
- **WHEN** `auditor_mutacao.ts` recebe `--base-sha <sha>` ou `--arquivos-modificados <lista>` indicando arquivos-fonte TypeScript modificados com teste espelhado 1:1 correspondente
- **THEN** o auditor SHALL avaliar a união deduplicada dos 6 módulos críticos com os módulos modificados elegíveis (ignorando testes, fakes, `.d.ts` e submódulo `aresta_api`)

#### Scenario: Cadência condicional diária com piso semanal evita re-execução no mesmo SHA
- **WHEN** o agendamento diário de `auditoria-mutacao-semanal.yml` dispara na `main`
- **THEN** o workflow SHALL executar somente se o `HEAD` atual diferir do `head_sha` da última execução concluída (mesmo que tenha falhado) ou se já houverem decorrido 7 dias ou mais desde a última execução concluída

### Requirement: Smoke Diário de Borda com Verificação `dry_run` de Exclusão e Smoke Docker GCP Recorrente
O workflow `.github/workflows/smoke-pos-deploy-borda.yml` SHALL executar também a verificação somente-leitura (`dry_run: true`) da Edge Function `processar-exclusoes-agendadas`, e `.github/workflows/smoke-docker-gcp-recorrente.yml` SHALL validar a infraestrutura Docker da VM GCP sob cadência condicional diária com piso de 7 dias.

#### Scenario: Smoke diário de borda audita saúde read-only da função de exclusão agendada
- **WHEN** `.github/workflows/smoke-pos-deploy-borda.yml` executa por agendamento diário, `workflow_dispatch` ou pós-deploy
- **THEN** o workflow SHALL executar o verificador HTTP de borda e, em seguida, acionar `processar-exclusoes-agendadas` com `{"dry_run":true}` exigindo HTTP `200` com `"modo":"saude"`

#### Scenario: Smoke Docker GCP recorrente valida infraestrutura da VM sob cadência condicional
- **WHEN** `.github/workflows/smoke-docker-gcp-recorrente.yml` dispara no agendamento diário e há commit novo na `main` (ou transcorreram ao menos 7 dias desde a última execução concluída)
- **THEN** o workflow SHALL validar a sintaxe do Docker Compose e do Caddyfile e executar `gcp/tests/smoke_vm_servicos_docker_test.ts`
