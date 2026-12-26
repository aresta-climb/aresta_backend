# Design

## Context

Veja `proposal.md` para a motivação e a evidência observada na VM `waha-alertas-aresta` (`e2-micro`, 1 GB RAM) e nos logs de produção/Sentry após a PR #80.

Restrições técnicas do ambiente:
- A VM GCP tem 1 GB de RAM (orçamento total dos contêineres em `768 MiB`, ~535 MiB livres no estado estacionário) e kernel Linux com IPv6 habilitado (`/proc/sys/net/ipv6/conf/all/disable_ipv6 = 0`).
- Todos os serviços externos (`ntfy`, `waha`, `open-meteo-proxy`) são alcançados exclusivamente pelo `cloudflared` (Cloudflare Tunnel); `docker-socket-proxy` é estritamente interno e consumido apenas por `monitor-saude`.
- A imagem `tecnativa/docker-socket-proxy:v0.5.0` baseia-se em `haproxy:3.4.2-alpine`, cujo `docker-entrypoint.sh` gera `/tmp/haproxy.cfg` via `sed` a partir de `/usr/local/etc/haproxy/haproxy.cfg.template` e armazena PID em `/run/haproxy.pid`.
- Testes unitários em `gcp/vm-servicos/` precisam rodar rápido e sem daemon Docker local (ex.: desenvolvimento no Windows sem Docker Desktop ativo), enquanto o CI (`ubuntu-latest`) dispõe de Docker Engine real.

## Goals / Non-Goals

**Goals:**
- Restaurar `docker-socket-proxy` sob `read_only: true` com `tmpfs` mínimo (`/run` e `/tmp`) e suporte dual-stack IPv4/IPv6 preservado.
- Impedir que qualquer contêiner fora de `monitor-saude` alcance o proxy do Docker socket, usando uma rede Compose `internal: true`.
- Garantir detecção imediata de regressões de contêiner/permissão/configuração tanto em PR (smoke test real Docker) quanto em CD (healthcheck + `--wait` + gate pós-deploy).
- Eliminar falsos positivos de CPU durante deploys (`load 5m > 2.0`) e colisões de issues no Sentry por erro de coleta (`ErroColetaMetricasVm` com fingerprint por coletor).

**Non-Goals:**
- Alterar contratos em `aresta_api`, Cloudflare Workers, Supabase Edge Functions ou regras do Cloudflare Tunnel.
- Adicionar `healthcheck` intrusivo em imagens de terceiros sem verificação prévia de binários (`waha`, `ntfy`, `cloudflared`); para esses, a verificação pós-deploy usa o estado real do daemon Docker (`State.Status == "running"`).

## Decisions

### 1. `tmpfs` restrito + suporte dual-stack IPv4/IPv6 no `docker-socket-proxy`
- **Decisão:** manter `read_only: true` e declarar `tmpfs` em `/run:size=8m,noexec,nosuid` e `/tmp:size=8m,noexec,nosuid`, sem definir `DISABLE_IPV6=1` (preservando o bind padrão `[::]:2375 v4v6` da imagem `v0.5.0`).
- **Alternativas consideradas:** remover `read_only: true` (rejeitada por enfraquecer o hardening); forçar `DISABLE_IPV6=1` (desnecessário e perderia dual-stack em uma VM onde o kernel já habilita IPv6).

### 2. Rede `internal: true` + `PING=1` + `healthcheck` em `docker-socket-proxy` e `open-meteo-proxy`
- **Decisão:**
  - Criar rede `docker-socket-interno` com `internal: true`. Apenas `docker-socket-proxy` (exclusivamente nessa rede) e `monitor-saude` (`default` + `docker-socket-interno`) participam dela.
  - Habilitar `PING=1` no `docker-socket-proxy` (endpoint somente leitura `/_ping` que retorna `OK`, mantendo `POST=0` e todas as APIs sensíveis em `0`).
  - Declarar `healthcheck` via `wget -q -O /dev/null` (binário BusyBox nativo das imagens Alpine `haproxy:3.4.2-alpine` e `caddy:2.11.9-alpine`) em `http://127.0.0.1:2375/_ping` (`docker-socket-proxy`) e `http://127.0.0.1:8080/health` (`open-meteo-proxy`).
  - Configurar `depends_on` em `monitor-saude` com `condition: service_healthy` para `docker-socket-proxy` e `open-meteo-proxy` e `condition: service_started` para os demais.
- **Alternativas consideradas:** manter `PING=0` e usar `/containers/json?limit=1` no healthcheck (mais pesado e gera log/serialização de contêineres a cada 15 s; `/_ping` é o padrão leve e inócuo).

### 3. Alerta de CPU por carga sustentada (`load 5m > 2.0`) — Corte Limpo
- **Decisão:** substituir `LIMITE_LOAD_1M_PADRAO` / `load1m` por `LIMITE_LOAD_5M_PADRAO` / `load5m`, avaliando `metricas.carga.media5m > limites.load5m` (estritamente maior que `2.0`, mantendo a variável de ambiente `MONITOR_LIMITE_LOAD`).
- **Alternativas consideradas:** histerese em memória por 2 ciclos consecutivos de `load 1m` (rejeitada por introduzir estado volátil perdido em restart do contêiner, enquanto `/proc/loadavg` já fornece a média móvel exponencial de 5 minutos direto do kernel Linux).

### 4. Exceção tipada `ErroColetaMetricasVm` e `fingerprint` granular por coletor
- **Decisão:** criar `ErroColetaMetricasVm(origem, mensagem, { cause })` com `origem` em `"memoria" | "carga" | "disco" | "docker" | "desconhecida"`. Em `coletarMetricasHostVm`, cada coletor local envolve sua falha na respectiva origem; no `catch` de `executarCicloMonitoramento`, o evento Sentry usa `fingerprint: [monitorSlug, "falha-coleta", origemColeta]` e tag `coletor: origemColeta`.
- **Alternativas consideradas:** inferir a origem via regex/substring na mensagem de erro (proibida pelos padrões de observabilidade do repositório por ser frágil).

### 5. Smoke test Docker real separado em `gcp/tests/smoke_vm_servicos_docker_test.ts`
- **Decisão:** criar `gcp/tests/smoke_vm_servicos_docker_test.ts` (mesmo padrão de `supabase/tests/smoke_exclusao_conta_docker_test.ts`), executado em `pr-code-validator.yml` (`testar-gcp-infra`) e `deploy-gcp.yml` (`validar`). O teste usa projeto Compose temporário (`-p smoke-vm-servicos-...`), sobe `docker-socket-proxy` e `open-meteo-proxy` com `--wait`, constrói `Dockerfile.monitor`, valida chamadas HTTP reais dentro da rede `docker-socket-interno` executando `consultarContainersViaHttp` e `criarOpcoesComandoDf` dentro do contêiner `monitor-saude`, confirma `HTTP 403` em rotas bloqueadas e encerra tudo em `finally`.
- **Alternativas consideradas:** colocar o teste dentro de `gcp/vm-servicos/` (quebraria `deno test gcp/vm-servicos/` em máquinas sem Docker ativo).

### 6. Gate pós-deploy em `deploy-gcp.yml`
- **Decisão:** atualizar o comando remoto na VM para `sudo docker compose up -d --build --remove-orphans --wait --wait-timeout 90`, aguardar breve estabilização (5 s) e inspecionar os 6 serviços (`docker inspect`) exigindo `State.Status == "running"` e `State.Health.Status` vazio ou `"healthy"`. Em caso de falha, imprimir `docker compose ps -a` e `docker compose logs --tail=50` do serviço degradado e encerrar com código 1.

## Risks / Trade-offs

- **[Risco] `mem_limit: 32m` no `docker-socket-proxy` sob HAProxy 3.4.2 (`-W` master-worker)** → **Mitigação:** o smoke test Docker real no CI sobe o serviço com o próprio `docker-compose.yml` (incluindo `mem_limit: 32m`) e faz requisições HTTP reais; se houver OOM ou pressão de memória, o CI detecta imediatamente antes do merge.
- **[Risco] `smoke_vm_servicos_docker_test.ts` deixar contêineres/redes órfãos em caso de falha** → **Mitigação:** bloco `try/finally` executa sempre `docker compose -p <projeto> ... down -v --remove-orphans` e remove o arquivo de ambiente temporário se houver.
- **[Risco] `deploy-gcp.yml` com `--wait` aumentar o tempo de deploy se um serviço demorar para responder** → **Mitigação:** timeout explícito de `90s` (`--wait-timeout 90`) com `start_period: 5s` e `interval: 15s`/`30s`, garantindo convergência rápida (~10–20s em condições normais).
