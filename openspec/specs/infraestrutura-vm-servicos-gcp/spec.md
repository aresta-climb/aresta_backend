# infraestrutura-vm-servicos-gcp Specification

## Purpose

Define a infraestrutura declarativa, proxy reverso autenticado com compressão Brotli/Gzip para a API Open-Meteo, monitoramento contínuo de saúde integrado ao Sentry e pipeline de deploy automático da VM dedicada de serviços no Google Cloud (`gcp/vm-servicos`).

## Requirements

### Requirement: Empacotamento unificado dos serviços da VM GCP em `gcp/vm-servicos`
O repositório SHALL manter a definição Docker Compose da VM dedicada exclusivamente em `gcp/vm-servicos/` (sem duplicação em `cloudflare/alertas/infra/`), orquestrando os serviços `ntfy`, `waha`, `open-meteo-proxy`, `cloudflared` e `monitor-saude` com limites explícitos de memória (`mem_limit`) compatíveis com uma instância de 1 GB de RAM.

#### Scenario: Validação estrutural do Docker Compose com `.env.example`
- **WHEN** `docker compose -f gcp/vm-servicos/docker-compose.yml --env-file gcp/vm-servicos/.env.example config -q` é executado em CI ou localmente
- **THEN** a configuração SHALL ser validada sem erros, declarando os 5 serviços (`ntfy`, `waha`, `open-meteo-proxy`, `cloudflared`, `monitor-saude`), seus limites `mem_limit` e o template completo de variáveis em `.env.example`

### Requirement: Proxy reverso Open-Meteo autenticado com compressão Zstd/Gzip e isolamento de IP
O serviço `open-meteo-proxy` (`Caddyfile`) SHALL responder `HTTP 200` em `/health`, exigir `Authorization: Bearer <OPEN_METEO_PROXY_TOKEN>` em `/v1/forecast` (encaminhando para `https://api.open-meteo.com` sem cabeçalhos do chamador) e comprimir a resposta de saída com Zstd (`zstd`) ou `gzip`.

#### Scenario: Proteção e compressão Zstd/Gzip no proxy Open-Meteo
- **WHEN** uma requisição destinada a `https://open-meteo-proxy.arestaclimb.com/v1/forecast` chega ao Caddy com Bearer token válido
- **THEN** o Caddy SHALL encaminhar a consulta para `https://api.open-meteo.com` sem `Authorization` nem `X-Forwarded-*`, com `Accept-Encoding: identity`, e devolver a resposta comprimida em `zstd` (ou `gzip`)
- **AND** qualquer requisição sem o Bearer token exato SHALL receber `HTTP 401`, e rotas desconhecidas fora de `/health` e `/v1/forecast` SHALL receber `HTTP 404`

### Requirement: Monitoramento contínuo de saúde da VM integrado ao Sentry e Sentry Crons
O serviço `monitor-saude` SHALL coletar periodicamente RAM, disco, carga de CPU, status dos contêineres Docker esperados via Unix socket e o frescor externo do índice dinâmico público (`HEAD https://dinamico.arestaclimb.com/v1/indice.binarypb`), emitindo check-ins Sentry Crons (`vm-servicos-saude`) e alertas deduplicados ao Sentry por transição de estado e batimento a cada 6 horas.

#### Scenario: Coleta saudável emite check-ins Sentry Crons sem gerar alertas falsos
- **WHEN** RAM, disco e carga estão abaixo dos limites configurados, todos os contêineres esperados (`ntfy`, `waha`, `cloudflared`, `open-meteo-proxy`) estão com estado `running` e `HEAD dinamico.arestaclimb.com/v1/indice.binarypb` responde `HTTP 200` com `Last-Modified` dentro do limite de idade (padrão `30 min`)
- **THEN** `executarCicloMonitoramento` SHALL emitir check-ins `in_progress` e `ok` para o monitor `vm-servicos-saude` e SHALL NOT enviar eventos de erro/alerta ao Sentry

#### Scenario: Degradação de recurso ou contêiner caído dispara alerta deduplicado por transição e batimento de 6 horas
- **WHEN** o uso de RAM ultrapassa o limite (padrão `85%`), o disco ultrapassa o limite (padrão `85%`), a carga de 1 min ultrapassa o limite (padrão `2.0`) ou algum contêiner esperado está ausente ou fora do estado `running`
- **THEN** o monitor SHALL enviar imediatamente um evento ao Sentry com `fingerprint` determinístico e `transicao = "queda"` no primeiro ciclo degradado, suprimir reenvios enquanto a condição persistir por menos de 6 horas, reenviar com `transicao = "persistencia_6h"` após 6 horas contínuas e resetar o estado ao normalizar para alertar imediatamente em nova queda futura

#### Scenario: Índice dinâmico indisponível ou congelado há mais de 30 minutos dispara alerta deduplicado sem abortar o ciclo da VM
- **WHEN** `HEAD https://dinamico.arestaclimb.com/v1/indice.binarypb` (sob `AbortSignal.timeout`) falha por rede/timeout, responde status diferente de `200`, retorna `Last-Modified` ausente/inválido ou apresenta idade superior ao limite configurado (padrão `30 min`)
- **THEN** o monitor SHALL emitir alerta de nível `error` com `chave = "pipeline_dinamico_parado"` e deduplicação por transição/batimento de `6 h` ao Sentry mantendo intactos a coleta local da VM e o check-in `ok` de `vm-servicos-saude`

#### Scenario: Falha na leitura de métricas ou socket Docker reporta erro ao Sentry e emite check-in `error`
- **WHEN** um coletor local da VM falha (ex.: `/proc/meminfo` malformado, `df` com saída inválida ou falha de conexão no socket Docker)
- **THEN** `executarCicloMonitoramento` SHALL reportar a exceção ao Sentry, emitir check-in `error` com o mesmo `checkInId` e propagar ou registrar explicitamente a falha conforme o contrato de ciclo

### Requirement: Pipeline automatizado de validação e deploy contínuo para a VM GCP
O repositório SHALL fornecer `.github/workflows/deploy-gcp.yml` (acionado em `push` na `main` em `gcp/vm-servicos/**` e `workflow_dispatch`) validando testes, SPDX e `docker compose config` antes de atualizar a VM via WIF + IAP Tunnel preservando `.env`, além de validar `gcp/vm-servicos` em todo PR via `pr-code-validator.yml`.

#### Scenario: Deploy contínuo seguro preservando segredos e estado local na VM
- **WHEN** um commit que altera `gcp/vm-servicos/**` é integrado na branch `main`
- **THEN** o workflow `deploy-gcp.yml` SHALL validar testes Deno, conformidade SPDX e `docker compose config` no job `validar` antes de executar o job `deploy` via WIF + IAP Tunnel sem sobrescrever o arquivo `.env` nem os diretórios de dados persistentes na VM

### Requirement: Documentação de configuração única e alertas Cloudflare sem duplicação
O diretório `gcp/vm-servicos/README.md` SHALL documentar em português a arquitetura dos serviços, o procedimento único de migração de `/opt/waha` para `/opt/aresta-vm-servicos`, a criação do Workload Identity Federation + GitHub Secrets, a rota `open-meteo-proxy.arestaclimb.com` no Cloudflare Tunnel, os segredos no Supabase e a configuração dos 3 alertas Cloudflare Notifications sem duplicação com os erros já reportados ao Sentry (cota de Workers, cota de R2 e queda do Cloudflare Tunnel).

#### Scenario: Consulta ao guia operacional de `gcp/vm-servicos`
- **WHEN** o mantenedor consulta `gcp/vm-servicos/README.md` (ou o link a partir do `README.md` raiz)
- **THEN** encontra o diagrama arquitetural em Mermaid, a tabela de orçamento de memória e o passo a passo completo para ativar o proxy Open-Meteo, o CD no GCP e os alertas de cota/Tunnel da Cloudflare
