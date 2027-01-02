# infraestrutura-vm-servicos-gcp Specification

## Purpose

Define a infraestrutura declarativa, proxy reverso autenticado com compressão Brotli/Gzip para a API Open-Meteo, monitoramento contínuo de saúde integrado ao Sentry e pipeline de deploy automático da VM dedicada de serviços no Google Cloud (`gcp/vm-servicos`).

## Requirements

### Requirement: Empacotamento unificado dos serviços da VM GCP em `gcp/vm-servicos`
O repositório SHALL manter a definição Docker Compose da VM dedicada exclusivamente em `gcp/vm-servicos/` (sem duplicação em `cloudflare/alertas/infra/`), orquestrando os 6 serviços (`ntfy`, `waha`, `open-meteo-proxy`, `cloudflared`, `docker-socket-proxy` e `monitor-saude`) com imagens pinadas, `mem_limit` compatíveis com 1 GB de RAM, rede interna para o proxy Docker e healthchecks nos proxies.

#### Scenario: Validação estrutural do Docker Compose com `.env.example`
- **WHEN** `docker compose -f gcp/vm-servicos/docker-compose.yml --env-file gcp/vm-servicos/.env.example config -q` é executado em CI ou localmente
- **THEN** a configuração SHALL ser validada sem erros, declarando os 6 serviços (`ntfy`, `waha`, `open-meteo-proxy`, `cloudflared`, `docker-socket-proxy`, `monitor-saude`), seus limites `mem_limit`, o template completo de variáveis em `.env.example`, a rede interna dedicada `docker-socket-interno` (`internal: true`) e os healthchecks de `docker-socket-proxy` e `open-meteo-proxy`

#### Scenario: `docker-socket-proxy` opera em modo `read_only` com `tmpfs` em `/run` e `/tmp`, dual-stack IPv4/IPv6 e acesso isolado
- **WHEN** o serviço `docker-socket-proxy` (`tecnativa/docker-socket-proxy:v0.5.0`) inicia na VM ou em CI
- **THEN** o contêiner SHALL montar `/run` e `/tmp` em `tmpfs` (permitindo gerar `/tmp/haproxy.cfg` e `/run/haproxy.pid` sob `read_only: true`), preservar o bind dual-stack IPv4/IPv6 padrão (`[::]:2375 v4v6`), habilitar apenas leitura (`POST=0`, `CONTAINERS=1`, `PING=1`, demais APIs em `0`), expor `healthcheck` em `GET /_ping` e ficar conectado exclusivamente à rede `docker-socket-interno` acessível apenas pelo `monitor-saude`
- **AND** `monitor-saude` SHALL aguardar `condition: service_healthy` de `docker-socket-proxy` e `open-meteo-proxy` antes de iniciar o primeiro ciclo de monitoramento

### Requirement: Proxy reverso Open-Meteo autenticado com compressão Zstd/Gzip e isolamento de IP
O serviço `open-meteo-proxy` (`Caddyfile`) SHALL responder `HTTP 200` em `/health`, exigir `Authorization: Bearer <OPEN_METEO_PROXY_TOKEN>` em `/v1/forecast` (encaminhando para `https://api.open-meteo.com` sem cabeçalhos do chamador) e comprimir a resposta de saída com Zstd (`zstd`) ou `gzip`.

#### Scenario: Proteção e compressão Zstd/Gzip no proxy Open-Meteo
- **WHEN** uma requisição destinada a `https://open-meteo-proxy.arestaclimb.com/v1/forecast` chega ao Caddy com Bearer token válido
- **THEN** o Caddy SHALL encaminhar a consulta para `https://api.open-meteo.com` sem `Authorization` nem `X-Forwarded-*`, com `Accept-Encoding: identity`, e devolver a resposta comprimida em `zstd` (ou `gzip`)
- **AND** qualquer requisição sem o Bearer token exato SHALL receber `HTTP 401`, e rotas desconhecidas fora de `/health` e `/v1/forecast` SHALL receber `HTTP 404`

### Requirement: Monitoramento contínuo de saúde da VM integrado ao Sentry e Sentry Crons
O serviço `monitor-saude` SHALL coletar periodicamente RAM, disco, carga sustentada (`load 5m`), contêineres Docker via `docker-socket-proxy` HTTP somente leitura e o frescor externo na CDN tanto de `v1/indice.binarypb` (`<= 30 min`) quanto de `v2/meta/estado_consenso.binarypb` (`<= 75 min`), emitindo check-ins Sentry Crons (`vm-servicos-saude`) e alertas deduplicados por transição e batimento de `6 h`.

#### Scenario: Coleta saudável emite check-ins Sentry Crons sem gerar alertas falsos
- **WHEN** RAM e disco estão abaixo dos limites configurados, a carga média de 5 min é menor ou igual ao limite (padrão `2.0`, mesmo que `load 1m` tenha pico pontual), todos os contêineres esperados (`ntfy`, `waha`, `cloudflared`, `open-meteo-proxy`, `docker-socket-proxy`) estão com estado `running`, `HEAD dinamico.arestaclimb.com/v1/indice.binarypb` responde `HTTP 200` com idade `<= 30 min` e `HEAD dinamico.arestaclimb.com/v2/meta/estado_consenso.binarypb` responde `HTTP 200` com idade `<= 75 min`
- **THEN** `executarCicloMonitoramento` SHALL emitir check-ins `in_progress` e `ok` para o monitor `vm-servicos-saude` e SHALL NOT enviar eventos de erro/alerta ao Sentry

#### Scenario: Degradação de recurso ou contêiner caído dispara alerta deduplicado por transição e batimento de 6 horas
- **WHEN** o uso de RAM atinge ou ultrapassa o limite (padrão `85%`), o disco atinge ou ultrapassa o limite (padrão `85%`), a carga de 5 min ultrapassa estritamente o limite (`media5m > 2.0`) ou algum contêiner esperado está ausente ou fora do estado `running`
- **THEN** o monitor SHALL enviar imediatamente um evento ao Sentry com `fingerprint` determinístico e `transicao = "queda"` no primeiro ciclo degradado, suprimir reenvios enquanto a condição persistir por menos de 6 horas, reenviar com `transicao = "persistencia_6h"` após 6 horas contínuas e resetar o estado ao normalizar para alertar imediatamente em nova queda futura

#### Scenario: Índice dinâmico indisponível ou congelado há mais de 30 minutos dispara alerta deduplicado sem abortar o ciclo da VM
- **WHEN** `HEAD https://dinamico.arestaclimb.com/v1/indice.binarypb` (sob `AbortSignal.timeout`) falha por rede/timeout, responde status diferente de `200`, retorna `Last-Modified` ausente/inválido ou apresenta idade superior ao limite configurado (padrão `30 min`)
- **THEN** o monitor SHALL emitir alerta de nível `error` com `chave = "pipeline_dinamico_parado"` e deduplicação por transição/batimento de `6 h` ao Sentry mantendo intactos a coleta local da VM e o check-in `ok` de `vm-servicos-saude`

#### Scenario: Estado de consenso climático indisponível ou congelado há mais de 75 minutos dispara alerta deduplicado sem abortar o ciclo da VM
- **WHEN** `HEAD https://dinamico.arestaclimb.com/v2/meta/estado_consenso.binarypb` (sob `AbortSignal.timeout`) falha por rede/timeout, responde status diferente de `200`, retorna `Last-Modified` ausente/inválido ou apresenta idade superior ao limite configurado (padrão `75 min`)
- **THEN** o monitor SHALL emitir alerta de nível `error` com `chave = "pipeline_consenso_parado"`, `tags.recurso = "pipeline_consenso"` e deduplicação por transição/batimento de `6 h` ao Sentry mantendo intactos a coleta local da VM, a checagem de `v1/indice.binarypb` e o check-in `ok` de `vm-servicos-saude`

#### Scenario: Falha na leitura de métricas ou socket Docker reporta erro ao Sentry e emite check-in `error`
- **WHEN** um coletor local da VM falha (ex.: `/proc/meminfo` malformado, `/proc/loadavg` inválido, `df` com saída inválida ou falha de conexão/HTTP no `docker-socket-proxy`)
- **THEN** `executarCicloMonitoramento` SHALL reportar a exceção ao Sentry com `fingerprint = [monitorSlug, "falha-coleta", coletor]` e tag `coletor` indicando a origem (`memoria`, `carga`, `disco`, `docker` ou `desconhecida`) para evitar colisão entre falhas distintas, emitir check-in `error` com o mesmo `checkInId` e propagar ou registrar explicitamente a falha conforme o contrato de ciclo

### Requirement: Pipeline automatizado de validação e deploy contínuo para a VM GCP
O repositório SHALL fornecer `.github/workflows/deploy-gcp.yml` (acionado em `push` na `main` em `gcp/vm-servicos/**` e `workflow_dispatch`) validando testes Deno, conformidade SPDX, `docker compose config`, validação do `Caddyfile` e smoke test Docker real antes de atualizar a VM via WIF + IAP Tunnel preservando `.env` e verificando a saúde de todos os contêineres após o deploy, além de validar `gcp/vm-servicos` em todo PR via `pr-code-validator.yml`.

#### Scenario: Deploy contínuo seguro preservando segredos e estado local na VM
- **WHEN** um commit que altera `gcp/vm-servicos/**` é integrado na branch `main`
- **THEN** o workflow `deploy-gcp.yml` SHALL validar testes Deno, conformidade SPDX, `docker compose config`, `caddy validate` e smoke test Docker real no job `validar` antes de executar o job `deploy` via WIF + IAP Tunnel sem sobrescrever o arquivo `.env` nem os diretórios de dados persistentes na VM
- **AND** o job `deploy` SHALL subir a pilha com `docker compose up -d --build --remove-orphans --wait --wait-timeout 90` e verificar que todos os 6 serviços (`ntfy`, `waha`, `open-meteo-proxy`, `cloudflared`, `docker-socket-proxy`, `monitor-saude`) estão em estado `running` (e `healthy` quando possuem healthcheck), falhando o workflow com impressão de `docker compose ps` e logs dos contêineres degradados caso qualquer serviço esteja reiniciando ou parado

#### Scenario: Smoke test real de Docker no CI valida proxy somente leitura, rede interna e imagem do monitor
- **WHEN** `pr-code-validator.yml` (`testar-gcp-infra`) ou `deploy-gcp.yml` (`validar`) executa a suíte de validação de infraestrutura GCP
- **THEN** o CI SHALL executar `gcp/tests/smoke_vm_servicos_docker_test.ts` subindo `docker-socket-proxy` e `open-meteo-proxy` via `docker-compose.yml` real e construindo `Dockerfile.monitor`, comprovando que ambos atingem estado `healthy` com zero restarts, que `docker-socket-proxy` roda em `read_only: true` isolado na rede `internal: true` respondendo `HTTP 200` em `GET /_ping` e `GET /containers/json?all=1` (via `consultarContainersViaHttp`) e `HTTP 403` em operações proibidas (`POST`, `/images/json`, `/volumes`, `/secrets`), que `df -Pk` executa dentro da imagem `monitor-saude` sem erro de ambiente e que `open-meteo-proxy` responde `200` em `/health`, `401` em `/v1/forecast` sem token e `404` em rotas desconhecidas

### Requirement: Documentação de configuração única e alertas Cloudflare sem duplicação
O diretório `gcp/vm-servicos/README.md` SHALL documentar em português a arquitetura dos serviços, o procedimento único de migração de `/opt/waha` para `/opt/aresta-vm-servicos`, a criação do Workload Identity Federation + GitHub Secrets, a rota `open-meteo-proxy.arestaclimb.com` no Cloudflare Tunnel, os segredos no Supabase e a configuração dos 3 alertas Cloudflare Notifications sem duplicação com os erros já reportados ao Sentry (cota de Workers, cota de R2 e queda do Cloudflare Tunnel).

#### Scenario: Consulta ao guia operacional de `gcp/vm-servicos`
- **WHEN** o mantenedor consulta `gcp/vm-servicos/README.md` (ou o link a partir do `README.md` raiz)
- **THEN** encontra o diagrama arquitetural em Mermaid, a tabela de orçamento de memória e o passo a passo completo para ativar o proxy Open-Meteo, o CD no GCP e os alertas de cota/Tunnel da Cloudflare

### Requirement: Envio periódico de snapshot de métricas da VM GCP para o Painel Aresta
Quando `PAINEL_INGESTAO_VM_TOKEN` estiver configurado no `monitor-saude`, o ciclo de 5 minutos SHALL enviar um `POST` autenticado com `AbortSignal.timeout` para `/api/v1/painel/ingestao/vm-gcp`, reportando falhas na lista única de alertas deduplicados ao Sentry sem abortar a coleta local, e `deploy-gcp.yml` SHALL copiar os novos módulos para a VM.

#### Scenario: Snapshot da VM é enviado ao painel após coleta local bem-sucedida
- **WHEN** `monitor-saude` conclui a coleta local de RAM, disco, carga e contêineres com `PAINEL_INGESTAO_VM_TOKEN` configurado
- **THEN** o serviço SHALL enviar `RequisicaoIngestaoVmGcp` via `POST` autenticado para `PAINEL_INGESTAO_VM_URL` (padrão `https://painel.arestaclimb.com/api/v1/painel/ingestao/vm-gcp`) dentro do timeout de `5 s`

#### Scenario: Falha no envio ao painel compõe a lista única de alertas deduplicados sem abortar check-in da VM
- **WHEN** o `POST` de ingestão ao painel retorna HTTP diferente de `2xx` ou sofre erro de rede/timeout
- **THEN** `monitor-saude` SHALL incluir o alerta (`chave = "ingestao_painel_vm"`) na mesma lista `alertasAtivos` avaliada por `ControladorAlertasTransicao` (sem resetar a janela de deduplicação de 6h dos demais alertas), mantendo intactos os alertas locais da VM e o check-in `ok` de `vm-servicos-saude`

#### Scenario: Execução sem `PAINEL_INGESTAO_VM_TOKEN` preserva operação autônoma do monitor da VM
- **WHEN** `PAINEL_INGESTAO_VM_TOKEN` estiver ausente ou vazio no ambiente (ex.: antes do provisionamento do segredo na VM ou em smoke test Docker isolado)
- **THEN** `monitor-saude` SHALL executar normalmente a coleta local e os check-ins Sentry Crons sem tentar enviar requisições sem credencial

#### Scenario: Pipeline `deploy-gcp.yml` transfere e instala os novos módulos do monitor na VM
- **WHEN** `.github/workflows/deploy-gcp.yml` transfere os artefatos de `gcp/vm-servicos/` via `gcloud compute scp` e `sudo install` antes de executar `docker compose up -d --build`
- **THEN** o workflow SHALL incluir `cliente_ingestao_painel.ts` e `cliente_ingestao_painel_fake.ts` tanto no `scp` quanto no loop `install`, garantindo que o `COPY` do `Dockerfile.monitor` encontre todos os arquivos no contexto de build na VM
