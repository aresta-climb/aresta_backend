# Proposal

## Why

Após o deploy da PR #80 na VM dedicada de serviços no Google Cloud (`waha-alertas-aresta`, `e2-micro`), três issues de produção foram abertas ou reabertas simultaneamente (`#47`, `#50` e `#81`):

1. **Crash-loop do `docker-socket-proxy` (issues `#47` e `#50`):** o serviço `tecnativa/docker-socket-proxy:v0.5.0` foi configurado com `read_only: true` e `tmpfs` apenas em `/run`. O `docker-entrypoint.sh` da imagem gera `/tmp/haproxy.cfg` no boot e falha imediatamente com `can't create /tmp/haproxy.cfg: Read-only file system`, deixando o contêiner em `Restarting (1)` e quebrando a resolução DNS de `http://docker-socket-proxy:2375` no `monitor-saude` a cada 5 minutos.
2. **Falta de smoke test real e gate pós-deploy:** tanto o CI (`pr-code-validator.yml`) quanto o CD (`deploy-gcp.yml`) validavam apenas sintaxe YAML (`docker compose config -q`), permitindo que o `deploy-gcp.yml` concluísse com status verde mesmo com `docker-socket-proxy` em `Restarting (1)`.
3. **Falso positivo de CPU em deploys (issue `#81`):** o alerta de carga usa `load 1m >= 2.0`, disparando em picos breves (~30 s) causados pelo pull/extração paralela de imagens Docker na `e2-micro`, mesmo quando `load 5m` (`0.63`) e `load 15m` (`0.21`) permanecem saudáveis.
4. **Colisão de fingerprint no Sentry (reabertura indevida da issue `#47`):** todo erro de coleta local no `monitor-saude` usava o mesmo `fingerprint: ["vm-servicos-saude", "falha-coleta"]`, agrupando a falha de DNS do proxy Docker na issue antiga de permissão do `df -Pk`.

**Governança PEA (Dispensa Técnica):** esta mudança é uma correção de bugs de produção e endurecimento interno de infraestrutura/CI/CD em `gcp/vm-servicos` e `.github/workflows/`, sem alteração de contratos públicos em `aresta_api` nem novas funcionalidades de produto, dispensando PEA conforme a seção X do `AGENTS.md`.

## What Changes

- **Corrigir e endurecer `docker-socket-proxy` e `docker-compose.yml` (`gcp/vm-servicos/docker-compose.yml`):**
  - Montar `tmpfs` em `/run` e `/tmp` (com opções restritivas `size=8m,noexec,nosuid`), mantendo `read_only: true` e suporte dual-stack IPv4/IPv6 (`[::]:2375 v4v6`).
  - Habilitar `PING=1` somente leitura no `docker-socket-proxy` e declarar `healthcheck` em `docker-socket-proxy` (`GET /_ping`) e `open-meteo-proxy` (`GET /health`).
  - Isolar `docker-socket-proxy` em uma rede dedicada `docker-socket-interno` (`internal: true`) compartilhada apenas com `monitor-saude`, impedindo acesso a partir de `waha`, `ntfy`, `cloudflared` e `open-meteo-proxy`.
  - Condicionar a subida de `monitor-saude` em `depends_on` com `condition: service_healthy` para `docker-socket-proxy` e `open-meteo-proxy`.
- **Evoluir o monitor de saúde (`gcp/vm-servicos/monitor_saude.ts`):**
  - Substituir o critério de alerta de CPU para carga sustentada **load 5m > 2.0** (`LIMITE_LOAD_5M_PADRAO = 2.0`, campo `load5m`, corte limpo sem fallback para `load1m`).
  - Introduzir exceção tipada `ErroColetaMetricasVm` com `origem` granular (`memoria`, `carga`, `disco`, `docker`, `desconhecida`) e `fingerprint: [monitorSlug, "falha-coleta", origem]` + tag `coletor`, eliminando colisões entre coletores distintos no Sentry.
- **Adicionar smoke test Docker real no CI (`gcp/tests/smoke_vm_servicos_docker_test.ts`):**
  - Subir os contêineres reais (`docker-socket-proxy`, `open-meteo-proxy`) e construir `Dockerfile.monitor` usando o `docker-compose.yml` real, validando `healthcheck`, `read_only` + `tmpfs`, rede interna isolada, `HTTP 200` em `GET /_ping` e `GET /containers/json?all=1` (via `consultarContainersViaHttp`), `HTTP 403` em endpoints proibidos (`POST`, `/images/json`, `/volumes`, `/secrets`), execução de `df -Pk` dentro da imagem do monitor e rotas `/health`, `/v1/forecast` (`401`) e `404` do `open-meteo-proxy`.
  - Integrar o smoke test real nos workflows `.github/workflows/pr-code-validator.yml` e `.github/workflows/deploy-gcp.yml`.
- **Adicionar gate pós-deploy em `.github/workflows/deploy-gcp.yml`:**
  - Usar `docker compose up -d --build --remove-orphans --wait --wait-timeout 90` e validar explicitamente que todos os 6 serviços (`ntfy`, `waha`, `open-meteo-proxy`, `cloudflared`, `docker-socket-proxy`, `monitor-saude`) estão `running` (e `healthy` quando aplicável), falhando o workflow com logs de diagnóstico em caso contrário.
- **Atualizar documentação e especificação:**
  - Atualizar `gcp/vm-servicos/README.md`, `gcp/vm-servicos/.env.example`, testes em `validador_cabecalhos_spdx_test.ts` e a spec `infraestrutura-vm-servicos-gcp` (incluindo os 6 serviços, proxy HTTP somente leitura, rede interna, healthchecks, smoke test real e `load 5m > 2.0`).

## Capabilities

### New Capabilities

_(Nenhuma nova capacidade; todas as alterações evoluem a capacidade existente da VM GCP.)_

### Modified Capabilities

- `infraestrutura-vm-servicos-gcp`: atualizar os requisitos de empacotamento Docker Compose (6 serviços com `docker-socket-proxy` em `read_only` + `tmpfs` `/run` e `/tmp`, rede interna isolada e healthchecks), monitoramento de saúde (`load 5m > 2.0`, acesso via proxy HTTP e fingerprint granular por coletor no Sentry) e pipeline de CI/CD (smoke test Docker real e verificação pós-deploy de contêineres saudáveis).

## Impact

- `gcp/vm-servicos/docker-compose.yml`
- `gcp/vm-servicos/monitor_saude.ts` e `gcp/vm-servicos/monitor_saude_test.ts`
- `gcp/vm-servicos/.env.example` e `gcp/vm-servicos/README.md`
- `gcp/tests/smoke_vm_servicos_docker_test.ts` (novo smoke test de integração Docker real)
- `.github/workflows/pr-code-validator.yml` e `.github/workflows/deploy-gcp.yml`
- `supabase/functions/compartilhado/validador_cabecalhos_spdx_test.ts`
- `openspec/specs/infraestrutura-vm-servicos-gcp/spec.md`
