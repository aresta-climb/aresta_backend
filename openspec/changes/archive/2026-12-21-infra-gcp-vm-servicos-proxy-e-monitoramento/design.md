# Design: `gcp/vm-servicos`, Proxy Open-Meteo com Brotli, CD Automático e Monitoramento Sentry

## Context

A VM dedicada no GCP (`Always Free`) já hospeda `ntfy`, `waha` e `cloudflared` via Docker Compose. Para eliminar a contenção de IP compartilhado nas chamadas Open-Meteo da Edge Function `sincronizar-clima-picos` (mantendo o tráfego de saída GCP bem abaixo da franquia gratuita de 1 GB/mês) e garantir visibilidade no Sentry sobre toda a infraestrutura periférica (VM GCP e cron do Worker de alertas), consolidamos toda a definição da VM em `gcp/vm-servicos/` com testes automatizados e deploy contínuo.

## Goals / Non-Goals

**Goals:**
- Manter `gcp/vm-servicos/` 100% autocontido (sem imports relativos para `../../supabase/`), para que o `gcloud compute scp --recurse gcp/vm-servicos` transfira exatamente o contexto necessário ao `docker compose up -d --build`.
- Garantir que o proxy Open-Meteo (`caddy:2-alpine`) só aceite requisições autenticadas via Bearer token na rota `/v1/forecast`, remova cabeçalhos de cliente (`Authorization`, `X-Forwarded-*`), peça payload puro à API upstream (`Accept-Encoding: identity`, tráfego de entrada gratuito no GCP) e entregue saída comprimida em Brotli (`br`) ou `gzip`.
- Monitorar RAM, disco, carga de CPU e estado dos contêineres Docker esperados (`ntfy`, `waha`, `cloudflared`, `open-meteo-proxy`) com envio de Sentry Crons (`vm-servicos-saude`) e deduplicação de alertas por transição de estado + batimento de 6 h.
- Automatizar validação e deploy via GitHub Actions + Workload Identity Federation + IAP Tunnel sem expor porta SSH pública e sem sobrescrever `.env` ou volumes (`ntfy-cache`, `waha-sessions`) da VM.
- Proteger o trigger `scheduled` do `aresta-alertas-worker` com Sentry Crons (`in_progress` → `ok`/`error`) reaproveitando `supabase/functions/compartilhado/sentry_crons.ts`.

**Non-Goals:**
- Não alterar nenhum contrato público em `aresta_api` nem o formato dos dados climáticos.
- Não provisionar recursos GCP automaticamente via Terraform neste momento; o setup único de WIF/IAM/Tunnel/Cloudflare Notifications é documentado passo a passo em `gcp/vm-servicos/README.md`.

## Decisions

1. **Autocontenção de `gcp/vm-servicos/`:** `cliente_sentry_vm.ts` (protocolo Sentry Envelope para eventos e Crons) e `cliente_sentry_vm_fake.ts` vivem dentro de `gcp/vm-servicos/`, com testes espelhados 1:1 (`*_test.ts`), evitando acoplar o contexto Docker da VM à árvore de `supabase/functions/`.
2. **Acesso somente leitura ao Docker via Unix Socket sem dependências externas:** `monitor_saude.ts` consulta `GET /containers/json?all=1` diretamente via `Deno.connect({ transport: "unix", path })` com parser HTTP/1.1 puro (suportando `Content-Length` e `Transfer-Encoding: chunked`) testado unitariamente com payloads reais e servidor local efêmero, sem instalar cliente Docker no contêiner (imagem enxuta `denoland/deno:alpine-2.1.4`, `mem_limit: 96m`).
3. **Caddy com `header_up Accept-Encoding identity` + `encode br gzip`:** como o Caddy não recomprime respostas já marcadas com `Content-Encoding: gzip` pelo upstream, solicitar `identity` à Open-Meteo (tráfego de entrada sem custo no GCP) permite ao Caddy comprimir a saída com Brotli (`br`) de ponta a ponta até o Cloudflare Tunnel/Edge Function.
4. **Deploy seguro via staging remoto:** `.github/workflows/deploy-gcp.yml` envia `gcp/vm-servicos` para `/tmp/aresta-vm-servicos-staging` via `gcloud compute scp --tunnel-through-iap` e copia seletivamente os arquivos de definição (`docker-compose.yml`, `.env.example`, `Caddyfile`, `Dockerfile.monitor`, `*.ts`) para `${GCP_VM_APP_DIR:-/opt/aresta-vm-servicos}`, jamais tocando em `.env`, `ntfy-cache/` ou `waha-sessions/`, antes de rodar `docker compose up -d --build --remove-orphans`.
5. **Cloudflare Notifications sem duplicação com Sentry:** erros de execução dentro dos Workers já são capturados por `relator_sentry.ts` e `@sentry/cloudflare`; portanto, o guia em `gcp/vm-servicos/README.md` configura alertas na Cloudflare exclusivamente para eventos que o código do Worker não consegue enxergar sozinho (limite de cota de requisições Workers, limite de cota/armazenamento R2 e desconexão do Cloudflare Tunnel da VM).

## Risks / Trade-offs

- **Secrets de CD ainda não configurados no GitHub no momento do merge:** como o workflow `deploy-gcp.yml` dispara no `push` para `main` em `gcp/vm-servicos/**`, o job `deploy` só terá credenciais após o usuário executar o setup único de WIF e salvar os Secrets (`GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_SERVICE_ACCOUNT`, `GCP_PROJECT_ID`, `GCP_VM_NAME`, `GCP_VM_ZONE`). Para evitar falha espúria no primeiro merge antes do setup manual ou deixar explícito, o job `deploy` valida os secrets e falha ruidosamente se o usuário rodar `workflow_dispatch` sem configurá-los — mas espera: seguindo Princípio VIII (Fail-Fast), se o push disparar `deploy-gcp.yml` sem secrets, ele vai falhar e avisar no canal de alertas de CI! Melhor ainda: documentar no resumo final exatamente os secrets para configurar e reexecutar `workflow_dispatch` assim que concluir o setup único.
- **Orçamento de memória da VM (`1 GB RAM`):** soma dos `mem_limit` dos 5 contêineres (`waha 384m` + `ntfy 128m` + `monitor-saude 96m` + `open-meteo-proxy 64m` + `cloudflared 64m` = `736 MiB`), mantendo folga confortável para o kernel Linux e Docker daemon sem OOM.
