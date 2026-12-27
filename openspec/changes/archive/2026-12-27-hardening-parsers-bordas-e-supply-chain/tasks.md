# Tasks

## 1. Endurecimento do Contrato OpenAPI (`aresta_api`)

- [x] 1.1 Restringir parâmetro `service` (`enum: [git-receive-pack]`) e documentar respostas `400`/`413` em `aresta_api/openapi/colaboracao.yaml`, gerar bindings, abrir e mergear PR em `aresta-climb/aresta_api`, atualizando o ponteiro do submódulo em `aresta_backend`

## 2. Hardening de Parsers e Fronteiras (`fixalog`, `compartilhado`, `git-proxy`, `create-pr`)

- [x] 2.1 Escrever testes adversariais (Red) e endurecer `cloudflare/fixalog/src/extrator_indice_epub.ts` contra ZIP bomb, prototype pollution (`Object.create(null)`) e path traversal em nomes de entradas ZIP, verificando com `deno test`
- [x] 2.2 Escrever testes adversariais (Red) e endurecer `supabase/functions/compartilhado/validador_escopo_arquivos.ts` contra `..`, `.`, `//` e caracteres de controle, verificando 100% de cobertura
- [x] 2.3 Escrever testes (Red) e endurecer `supabase/functions/git-proxy/index.ts` (somente `service=git-receive-pack`, teto 413, HTTP 500 sanitizado) e `supabase/functions/create-pr/index.ts` (HTTP 500 sanitizado), verificando `deno test`

## 3. Higiene de Artefatos GCP, Guardrail Arquitetural e Supply Chain

- [x] 3.1 Remover `cliente_sentry_vm_fake.ts` de `gcp/vm-servicos/Dockerfile.monitor` e `.github/workflows/deploy-gcp.yml`, e estender `validador_arquitetura_testes.ts` (com teste Red → Green) para bloquear `*_fake.ts` em `Dockerfile*` e `.github/workflows/deploy-*.yml`
- [x] 3.2 Criar `.github/dependabot.yml` (Actions, 7 Workers npm, Docker GCP), adicionar `npm audit --audit-level=high` em `.github/workflows/pr-code-validator.yml`, e validar toda a suíte afetada + `validador_cabecalhos_spdx_test.ts` + `validador_arquitetura_testes_test.ts`

## Workflow follow-up

- Arquivar a mudança OpenSpec sincronizando `openspec/specs/seguranca-parsers-e-bordas/spec.md` e `openspec/specs/qualidade-testes-backend/spec.md`.
- Abrir Pull Request com commit DCO (`-s`), aguardar CI 100% verde e realizar merge na `main`.
