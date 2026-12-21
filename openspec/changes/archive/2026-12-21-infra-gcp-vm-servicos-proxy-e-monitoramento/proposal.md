# Proposal: Infraestrutura `gcp/vm-servicos`, Proxy Open-Meteo, CD Automático e Monitoramento Integrado ao Sentry

## Why

1. **Isolamento de IP para o Open-Meteo:** as Supabase Edge Functions compartilham IPs de saída em nuvem pública, sujeitando as coletas de previsão (`open_meteo_*`) a respostas `HTTP 429` causadas por terceiros no mesmo IP. O `sincronizar-clima-picos` já suporta roteamento por proxy dedicado (`OPEN_METEO_PROXY_URL` + `OPEN_METEO_PROXY_TOKEN`) com escape hatch explícito reportado ao Sentry, mas faltava publicar o proxy reverso com compressão Brotli/Gzip na VM dedicada do GCP (`vm-servicos`).
2. **Organização e Deploy Contínuo da VM GCP:** o `docker-compose.yml` da VM GCP vivia acoplado em `cloudflare/alertas/infra/` sem pipeline de validação nem deploy automático. Migrar para `gcp/vm-servicos/` e automatizar o CD via GitHub Actions + Workload Identity Federation + IAP Tunnel elimina passos manuais sujeitos a erro humano e dá nome semântico à instância independentemente do tipo de máquina.
3. **Observabilidade Completa (VM GCP + Cloudflare Workers):** a VM dedicada não enviava telemetria de saturação (RAM, disco, carga ou contêiner caído) ao Sentry, e o cron periódico do `aresta-alertas-worker` (`*/5 * * * *`) ainda não emitia check-ins Sentry Crons para detectar mortes silenciosas de isolate ou paradas do trigger.

**Governança:** **Dispensa PEA** — infraestrutura operacional interna, deploy contínuo e monitoramento sem alteração de contrato público, schema de dados ou comportamento de produto voltado aos clientes.

## What Changes

- **Migração de `cloudflare/alertas/infra/` para `gcp/vm-servicos/`:** remove `cloudflare/alertas/infra/{docker-compose.yml,.env.example}`, cria `gcp/vm-servicos/{docker-compose.yml,.env.example,Caddyfile,Dockerfile.monitor,README.md}` preservando `ntfy`, `waha` e `cloudflared` com limites explícitos de memória (`mem_limit`).
- **Proxy Reverso Open-Meteo (`open-meteo-proxy`):** serviço `caddy:2-alpine` expondo `/health` (200) e encaminhando exclusivamente `/v1/forecast` para `https://api.open-meteo.com` mediante autenticação obrigatória `Authorization: Bearer <OPEN_METEO_PROXY_TOKEN>`, removendo cabeçalhos de origem (`Authorization`, `X-Forwarded-*`), forçando `Accept-Encoding: identity` na entrada gratuita do GCP e comprimindo a saída com **Brotli (`br`)** e fallback `gzip`.
- **Monitor Leve de Saúde da VM (`monitor-saude`):** serviço autocontido em TypeScript/Deno (`gcp/vm-servicos/{cliente_sentry_vm.ts,cliente_sentry_vm_fake.ts,monitor_saude.ts}` + testes espelhados 1:1) que a cada 5 minutos mede RAM (`/host/proc/meminfo`), disco (`df -Pk /host/root`), carga (`/host/proc/loadavg`) e status dos contêineres Docker via `/var/run/docker.sock`, envia check-ins Sentry Crons (`vm-servicos-saude`) e dispara alertas deduplicados por transição de estado (+ batimento a cada 6 h) ao Sentry.
- **Pipeline CI/CD GCP (`.github/workflows/deploy-gcp.yml` e `pr-code-validator.yml`):** valida testes Deno, cabeçalhos SPDX e `docker compose config` em todo PR e no push para `main` que altere `gcp/vm-servicos/**`, realizando deploy idempotente via WIF + `gcloud compute scp/ssh --tunnel-through-iap` preservando `.env` e volumes locais da VM.
- **Sentry Crons no `aresta-alertas-worker`:** instrumenta o handler `scheduled` em `cloudflare/alertas/src/index.ts` com check-ins `in_progress` → `ok`/`error` (`aresta-alertas-worker`) via `sentry_crons.ts` (TDD com `RelatorSentryCronsFake`) e habilita `observability.traces.enabled` em `cloudflare/alertas/wrangler.jsonc`.
- **Documentação Operacional (`gcp/vm-servicos/README.md` e `README.md`):** guia completo em português de setup único (migração `/opt/waha` → `/opt/aresta-vm-servicos`, Cloudflare Tunnel, secrets Supabase, GCP WIF + GitHub Secrets e os 3 alertas Cloudflare Notifications sem duplicação com Sentry: cota Workers, cota R2 e queda de Tunnel).

## Capabilities

### New Capabilities
- `infraestrutura-vm-servicos-gcp`: empacotamento, proxy reverso Brotli/Gzip autenticado para Open-Meteo, monitoramento de saúde da VM integrado ao Sentry (Crons + alertas por transição) e deploy automático via GitHub Actions + IAP.

### Modified Capabilities
- `roteamento-alertas-ambientes`: adiciona check-in Sentry Crons (`in_progress` → `ok`/`error`) no trigger agendado `scheduled` do `aresta-alertas-worker` e reporte Fail-Fast de exceções não tratadas.

## Impact

- `gcp/vm-servicos/`: novos arquivos de infraestrutura, Caddyfile, monitor de saúde (código + fake + testes 1:1) e documentação.
- `cloudflare/alertas/infra/`: removido (migrado integralmente para `gcp/vm-servicos/`).
- `cloudflare/alertas/{src/index.ts,test/index.test.ts,wrangler.jsonc}`: Sentry Crons no `scheduled` + traces habilitados.
- `.github/workflows/{deploy-gcp.yml,pr-code-validator.yml}`, `supabase/functions/compartilhado/validador_cabecalhos_spdx_test.ts` e `README.md`: cobertura de CI/CD, SPDX e mapa do repositório atualizados.
