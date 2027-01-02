# VM de Serviços no Google Cloud (`gcp/vm-servicos`)

Infraestrutura declarativa da instância dedicada no Google Cloud (`Always Free`, `1 GB RAM`) que hospeda os serviços auxiliares de borda do ecossistema **Aresta Climb**: notificações push (`ntfy`), ponte WhatsApp (`waha`), proxy reverso autenticado com compressão **Zstd/Gzip** para a API Open-Meteo (`open-meteo-proxy`), túnel zero-trust (`cloudflared`) e monitor leve de saúde integrado ao **Sentry** e **Sentry Crons** (`monitor-saude`).

## Arquitetura

```mermaid
flowchart TD
  SB["Supabase Edge Function\natualizar-dados-dinamicos"] -->|"HTTPS + Bearer\nAccept-Encoding: br, gzip"| CF["Cloudflare Tunnel\nopen-meteo-proxy.arestaclimb.com"]
  WA["aresta-alertas-worker\n(Cloudflare Worker)"] -->|"Push / Mensagens"| CF
  CF --> CFD["cloudflared\n(64 MiB)"]
  CFD --> NTFY["ntfy\n(128 MiB)"]
  CFD --> WAHA["waha\n(384 MiB)"]
  CFD --> CADDY["open-meteo-proxy\nCaddy 2 + Zstd/Gzip (64 MiB)"]
  CADDY -->|"IP dedicado GCP\nAccept-Encoding: identity"| OM["api.open-meteo.com"]
  MON["monitor-saude\nDeno 2.9 (96 MiB)"] -->|"Rede docker-socket-interno\n(internal: true) :2375"| DSP["docker-socket-proxy\nSomente leitura CONTAINERS=1, PING=1 (32 MiB)"]
  DSP -->|"Socket Docker\n(sem escrita)"| HOST["Host Linux + Docker"]
  MON -->|"HEAD 5 min (indice <= 30 min\nconsenso <= 75 min)"| CDN["CDN Dinâmica\ndinamico.arestaclimb.com"]
  MON -->|"Check-ins 5 min + Alertas\npor transição / 6h"| SENTRY["Sentry + Sentry Crons"]
  MON -->|"POST 5 min autenticado\n(opcional via token)"| PAINEL["Painel Aresta\npainel.arestaclimb.com"]
```

## Serviços e Orçamento de Memória

| Serviço | Imagem / Origem | Limite (`mem_limit`) | Função |
| --- | --- | --- | --- |
| `waha` | `devlikeapro/waha:noweb-2026.11.1` | `384 MiB` | Ponte opcional WhatsApp (protegida por Cloudflare Access Email OTP + Service Token) |
| `ntfy` | `binwiederhier/ntfy:v2.39.0` | `128 MiB` | Servidor próprio de push mobile (`ntfy.arestaclimb.com`, `read-only` aberto para leitura pública e escrita autenticada) |
| `monitor-saude` | `Dockerfile.monitor` (`denoland/deno:alpine-2.9.10`) | `96 MiB` | Monitor de RAM, disco, carga sustentada (`load 5m > 2.0`), contêineres (via `docker-socket-proxy` HTTP na rede interna) e sentinela externo da CDN (`HEAD dinamico.arestaclimb.com/v1/indice.binarypb` `<= 30 min` e `HEAD dinamico.arestaclimb.com/v2/meta/estado_consenso.binarypb` `<= 75 min`) com Sentry Crons (`vm-servicos-saude`) |
| `open-meteo-proxy` | `caddy:2.11.9-alpine` | `64 MiB` | Proxy reverso autenticado (`/v1/forecast` → `api.open-meteo.com` e `/v1/ensemble` → `ensemble-api.open-meteo.com`) com compressão Zstd (`zstd`), fallback `gzip` e `healthcheck` em `/health` |
| `cloudflared` | `cloudflare/cloudflared:2026.12.2` | `64 MiB` | Túnel Cloudflare Zero Trust (sem portas públicas na VM) |
| `docker-socket-proxy` | `tecnativa/docker-socket-proxy:v0.5.0` | `32 MiB` | Proxy HTTP dual-stack IPv4/IPv6 somente leitura (`CONTAINERS=1`, `PING=1`, `POST=0`) sob `read_only: true` com `tmpfs` em `/run` e `/tmp`, `healthcheck` em `/_ping` e isolado na rede `docker-socket-interno` (`internal: true`) |

**Total máximo reservado:** `768 MiB`, preservando ~`250 MiB` livres para o kernel Linux e Docker daemon sem risco de OOM.

---

## Configuração Única (Setup Inicial)

### 1. Migrar o diretório existente na VM (preservando sessões do WAHA e cache do `ntfy`)

Conecte-se à VM via IAP Tunnel e mova `/opt/waha` para `/opt/aresta-vm-servicos`:

```bash
gcloud compute ssh SUA_VM --zone=SUA_ZONA --tunnel-through-iap

sudo mv /opt/waha /opt/aresta-vm-servicos
cd /opt/aresta-vm-servicos
```

Gere um token aleatório de 64 caracteres hexadecimais para o proxy Open-Meteo e adicione as novas variáveis ao `/opt/aresta-vm-servicos/.env` (sem apagar `WAHA_*` nem `CLOUDFLARE_TUNNEL_TOKEN`):

```bash
TOKEN_PROXY=$(openssl rand -hex 32)
echo "Token gerado (salve para o Supabase): $TOKEN_PROXY"

cat <<EOF | sudo tee -a /opt/aresta-vm-servicos/.env >/dev/null
OPEN_METEO_PROXY_TOKEN=$TOKEN_PROXY
SENTRY_DSN=COLE_AQUI_O_SENTRY_DSN_DO_PROJETO_ARESTA_BACKEND
SENTRY_ENVIRONMENT=producao
EOF
```

### 2. Expor `open-meteo-proxy.arestaclimb.com` no Cloudflare Tunnel

No painel **Cloudflare Zero Trust → Networks → Tunnels → seu túnel da VM → Public Hostname**:

| Campo | Valor |
| --- | --- |
| Subdomain | `open-meteo-proxy` |
| Domain | `arestaclimb.com` |
| Service Type | `HTTP` |
| URL | `open-meteo-proxy:8080` |

Validação rápida após o primeiro deploy:

```bash
# Healthcheck público
curl -i https://open-meteo-proxy.arestaclimb.com/health

# Sem token deve retornar HTTP 401
curl -i "https://open-meteo-proxy.arestaclimb.com/v1/forecast?latitude=-22.95&longitude=-43.21&hourly=temperature_2m"

# Com token deve retornar HTTP 200 com Content-Encoding: zstd ou gzip (ou br via Cloudflare)
curl -i --compressed -H "Authorization: Bearer $TOKEN_PROXY" \
  "https://open-meteo-proxy.arestaclimb.com/v1/forecast?latitude=-22.95&longitude=-43.21&hourly=temperature_2m&forecast_days=1"
```

### 3. Ativar o Proxy na Edge Function do Supabase

Configure os dois segredos na Edge Function `atualizar-dados-dinamicos` (caso o proxy falhe por qualquer motivo, a função reporta o erro ao Sentry e aciona o escape hatch de fallback direto para `api.open-meteo.com`):

```bash
supabase secrets set \
  OPEN_METEO_PROXY_URL="https://open-meteo-proxy.arestaclimb.com/v1/forecast" \
  OPEN_METEO_PROXY_TOKEN="$TOKEN_PROXY"
```

### 4. Configurar Deploy Contínuo via GitHub Actions (GCP Workload Identity Federation + IAP)

O workflow [deploy-gcp.yml](../../.github/workflows/deploy-gcp.yml) executa testes Deno, validação SPDX e `docker compose config` antes de sincronizar os arquivos via `gcloud compute scp/ssh --tunnel-through-iap` (preservando `.env`, `ntfy-cache/` e `waha-sessions/`).

Execute uma única vez no seu terminal com `gcloud` autenticado:

```bash
export PROJECT_ID="SEU_PROJECT_ID"
export PROJECT_NUMBER=$(gcloud projects describe "$PROJECT_ID" --format="value(projectNumber)")
export SA_NAME="github-deploy-vm-servicos"
export SA_EMAIL="${SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
export POOL_NAME="github-actions-pool"
export PROVIDER_NAME="github-aresta-backend"
export REPO="aresta-climb/aresta_backend"

gcloud services enable iamcredentials.googleapis.com iap.googleapis.com compute.googleapis.com --project="$PROJECT_ID"

gcloud iam service-accounts create "$SA_NAME" \
  --display-name="GitHub Actions Deploy VM Servicos" \
  --project="$PROJECT_ID"

for ROLE in roles/compute.instanceAdmin.v1 roles/iap.tunnelResourceAccessor roles/iam.serviceAccountUser; do
  gcloud projects add-iam-policy-binding "$PROJECT_ID" \
    --member="serviceAccount:${SA_EMAIL}" \
    --role="$ROLE"
done

gcloud iam workload-identity-pools create "$POOL_NAME" \
  --location="global" \
  --display-name="GitHub Actions Pool" \
  --project="$PROJECT_ID"

gcloud iam workload-identity-pools providers create-oidc "$PROVIDER_NAME" \
  --project="$PROJECT_ID" \
  --location="global" \
  --workload-identity-pool="$POOL_NAME" \
  --display-name="GitHub Aresta Backend" \
  --issuer-uri="https://token.actions.githubusercontent.com" \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository" \
  --attribute-condition="assertion.repository=='${REPO}'"

gcloud iam service-accounts add-iam-policy-binding "$SA_EMAIL" \
  --project="$PROJECT_ID" \
  --role="roles/iam.workloadIdentityUser" \
  --member="principalSet://iam.googleapis.com/projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${POOL_NAME}/attribute.repository/${REPO}"

echo "GCP_WORKLOAD_IDENTITY_PROVIDER=projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${POOL_NAME}/providers/${PROVIDER_NAME}"
echo "GCP_SERVICE_ACCOUNT=${SA_EMAIL}"
```

Adicione os 5 segredos em **GitHub → `aresta-climb/aresta_backend` → Settings → Secrets and variables → Actions**:

| Secret | Valor |
| --- | --- |
| `GCP_PROJECT_ID` | ID do projeto GCP |
| `GCP_VM_NAME` | Nome da instância VM no Compute Engine |
| `GCP_VM_ZONE` | Zona da VM (ex.: `us-central1-a`) |
| `GCP_WORKLOAD_IDENTITY_PROVIDER` | Saída gerada acima (`projects/.../providers/github-aresta-backend`) |
| `GCP_SERVICE_ACCOUNT` | `github-deploy-vm-servicos@<PROJECT_ID>.iam.gserviceaccount.com` |

Em seguida, dispare o workflow **Deploy GCP VM Serviços** manualmente via aba **Actions → workflow_dispatch** (ou em qualquer push futuro para `main` que altere `gcp/vm-servicos/**`).

### 5. Alertas Cloudflare Notifications (sem duplicação com o Sentry)

Erros de execução internos de cada Worker já são capturados pelo Sentry (`relator_sentry.ts`, `@sentry/cloudflare` e check-ins Sentry Crons em `aresta-alertas-worker`). Configure no painel **Cloudflare Dashboard → Notifications → Add** exclusivamente os **3 alertas de plataforma** que o código do Worker não consegue reportar sozinho:

| Alerta Cloudflare | Tipo no Painel | Por que não duplica o Sentry |
| --- | --- | --- |
| **Cota de Workers** | *Usage Based Billing / Workers Usage* (ex.: `80%` da cota diária gratuita de 100k req/dia) | O Worker é bloqueado na borda antes de executar quando a cota zera |
| **Cota de R2** | *Usage Based Billing / R2 Storage & Class A/B Operations* (ex.: `80%` do limite gratuito) | Limites de armazenamento/operações R2 são contabilizados na camada da conta Cloudflare |
| **Queda do Cloudflare Tunnel** | *Tunnel Health Alert* (túnel da VM `vm-servicos` desconectado) | Detecta queda total da VM/rede mesmo se `monitor-saude` perder acesso à internet |

> **Dica de roteamento:** aponte os 3 alertas Cloudflare para o e-mail de contingência (`contato@arestaclimb.com`) ou para um webhook/integração que abra incidente no seu fluxo de alertas.

---

## Executando os Testes Localmente

```bash
deno test -A --config supabase/functions/deno.json gcp/vm-servicos/
docker compose -f gcp/vm-servicos/docker-compose.yml --env-file gcp/vm-servicos/.env.example config -q
# Smoke test de integração real com Docker Engine (executado automaticamente no CI)
deno test -A --config supabase/functions/deno.json gcp/tests/smoke_vm_servicos_docker_test.ts
```
