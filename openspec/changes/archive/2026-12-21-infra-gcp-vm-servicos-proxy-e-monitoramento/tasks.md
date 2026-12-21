# Tasks

## 1. Monitoramento Sentry Crons no `aresta-alertas-worker` (TDD)

- [x] 1.1 Escrever testes RED em `cloudflare/alertas/test/index.test.ts` validando check-ins Sentry Crons (`in_progress` -> `ok` e `in_progress` -> `error` + `relatarErroSentry` em falha) no handler `scheduled` / `executarCronAlertas`.
- [x] 1.2 Implementar `executarCronAlertas` com `sentry_crons.ts` em `cloudflare/alertas/src/index.ts`, habilitar `observability.traces.enabled` em `cloudflare/alertas/wrangler.jsonc` e confirmar 100% GREEN.

## 2. Infraestrutura `gcp/vm-servicos`, Proxy Open-Meteo e Monitor de Saúde (TDD)

- [x] 2.1 Criar testes RED espelhados 1:1 para `gcp/vm-servicos/cliente_sentry_vm_fake.ts`, `gcp/vm-servicos/cliente_sentry_vm.ts` e `gcp/vm-servicos/monitor_saude.ts` (parsers `/proc/meminfo`, `/proc/loadavg`, `df -Pk`, parser HTTP/1.1 + chunked Docker Unix socket, avaliação de limites, máquina de estados de transição/batimento 6h e ciclo completo com Crons).
- [x] 2.2 Implementar `cliente_sentry_vm_fake.ts`, `cliente_sentry_vm.ts` e `monitor_saude.ts` com 100% de cobertura comportamental GREEN.
- [x] 2.3 Migrar `cloudflare/alertas/infra/` para `gcp/vm-servicos/` criando `docker-compose.yml`, `.env.example`, `Caddyfile`, `Dockerfile.monitor` e `README.md` (com diagrama Mermaid e guia completo de setup único + alertas Cloudflare Notifications) e removendo `cloudflare/alertas/infra/`.

## 3. CI/CD GCP, Conformidade SPDX e Documentação Raiz

- [x] 3.1 Adicionar `.github/workflows/deploy-gcp.yml`, incluir job `testar-gcp-infra` em `.github/workflows/pr-code-validator.yml`, ampliar `validador_cabecalhos_spdx_test.ts` com escopo `gcp/vm-servicos` e validação de contrato do `deploy-gcp.yml`, e atualizar `README.md` raiz.
- [x] 3.2 Executar toda a suíte de testes (`supabase/functions/`, `gcp/vm-servicos/`, `cloudflare/alertas/test/`), validar `docker compose config` e `openspec validate`.
- [x] 3.3 Sincronizar delta specs para `openspec/specs/`, arquivar `infra-gcp-vm-servicos-proxy-e-monitoramento`, commitar com `-s`, abrir PR (`Dispensa PEA`), aguardar CI verde, aprovar via `/approve` e mesclar na `main`.
