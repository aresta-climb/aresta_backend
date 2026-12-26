# Tasks

## 1. Endurecimento do Docker Compose e Documentação da VM (`gcp/vm-servicos`)

- [x] 1.1 Atualizar `gcp/vm-servicos/docker-compose.yml` para montar `tmpfs` em `/run` e `/tmp` (com `size=8m,noexec,nosuid`) sob `read_only: true` no `docker-socket-proxy`, manter bind dual-stack IPv4/IPv6 padrão, habilitar `PING=1`, declarar `healthcheck` em `docker-socket-proxy` (`GET /_ping`) e `open-meteo-proxy` (`GET /health`), isolar `docker-socket-proxy` na rede `docker-socket-interno` (`internal: true`) acessível apenas ao `monitor-saude` e configurar `depends_on` com `condition: service_healthy` no `monitor-saude`; verificar sintaxe via `docker compose -f gcp/vm-servicos/docker-compose.yml --env-file gcp/vm-servicos/.env.example config -q` (ou inspeção/validação em CI).
- [x] 1.2 Atualizar `gcp/vm-servicos/.env.example` e `gcp/vm-servicos/README.md` documentando `load 5m > 2.0`, rede `docker-socket-interno`, `tmpfs` em `/run` e `/tmp`, healthchecks e o comando do smoke test Docker real; verificar conformidade SPDX MPL-2.0 do escopo `gcp`.

## 2. Monitor de Saúde (`monitor_saude.ts`) em TDD (100% Cobertura)

- [x] 2.1 Escrever/atualizar testes comportamentais (fase Red) em `gcp/vm-servicos/monitor_saude_test.ts` cobrindo: corte limpo para `load 5m > 2.0` (sem falso positivo quando `load 1m > 2.0` e `load 5m <= 2.0`, e alerta quando `load 5m > 2.0`), exceção tipada `ErroColetaMetricasVm` com origens `memoria`, `carga`, `disco`, `docker` e `desconhecida`, e `fingerprint: [monitorSlug, "falha-coleta", coletor]` + tag `coletor` no Sentry; confirmar falha dos testes novos antes da implementação.
- [x] 2.2 Implementar `LIMITE_LOAD_5M_PADRAO` / `load5m` (`media5m > limites.load5m`) e `ErroColetaMetricasVm` com fingerprint granular por coletor em `gcp/vm-servicos/monitor_saude.ts`; verificar aprovação de `deno test -A --config supabase/functions/deno.json gcp/vm-servicos/` com 100% de cobertura comportamental.

## 3. Smoke Test Docker Real e Pipelines CI/CD

- [x] 3.1 Criar `gcp/tests/smoke_vm_servicos_docker_test.ts` (com cabeçalho SPDX MPL-2.0) validando no Docker real o `docker-compose.yml` (`docker-socket-proxy` e `open-meteo-proxy` em `healthy` sem restarts, `read_only` + `tmpfs` + rede `internal: true`, dual-stack IPv4/IPv6, `GET /_ping` e `GET /containers/json?all=1` via `consultarContainersViaHttp` dentro da imagem `Dockerfile.monitor`, `HTTP 403` em rotas proibidas, `df -Pk` sanitizado dentro do contêiner e rotas do `open-meteo-proxy`); verificar typecheck/parse via `deno check --config supabase/functions/deno.json gcp/tests/smoke_vm_servicos_docker_test.ts`.
- [x] 3.2 Integrar o smoke test Docker real em `.github/workflows/pr-code-validator.yml` (`testar-gcp-infra`) e `.github/workflows/deploy-gcp.yml` (`validar`), e endurecer o job `deploy` de `deploy-gcp.yml` com `docker compose up -d --build --remove-orphans --wait --wait-timeout 90` + checagem explícita de estado `running`/`healthy` dos 6 serviços com impressão de logs em caso de falha; atualizar e aprovar os testes de contrato de workflows e conformidade SPDX total em `supabase/functions/compartilhado/validador_cabecalhos_spdx_test.ts`.

## 4. Verificação Integrada Pré-Arquivo

- [x] 4.1 Executar a suíte completa de testes de `gcp/vm-servicos/` (incluindo relatório de cobertura 100%), typecheck de `gcp/tests/smoke_vm_servicos_docker_test.ts`, validação SPDX completa do repositório e `openspec validate "resiliencia-vm-docker-socket-proxy-e-monitor"`; confirmar zero falhas.

## Workflow follow-up

- Sincronizar delta specs em `openspec/specs/infraestrutura-vm-servicos-gcp/spec.md` e arquivar a mudança OpenSpec (`openspec-archive-change`).
- Commitar com DCO (`git commit -s`), publicar PR com `Dispensa PEA`, aguardar todos os checks do CI (incluindo o smoke test Docker real no `ubuntu-latest`) e efetuar merge na `main`.
- Aguardar o workflow `deploy-gcp.yml` concluir na `main`, validar ao vivo na VM GCP e no Sentry Crons (`vm-servicos-saude`), e fechar as issues `#47`, `#50` e `#81`.
