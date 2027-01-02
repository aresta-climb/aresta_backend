# Regras de Borda (`sem_wn3`), CORS do R2 e Failover Cloud Run (`PMA-0068`)

Este guia documenta a configuração manual obrigatória **pré-merge** na Cloudflare e no Google Cloud para operar o consenso climático ONNX em shards em `https://dinamico.arestaclimb.com` (conforme `PMA-0068` e Anexo Técnico §1.3, §2.4, §3.1 e §5.2).

## Arquitetura de Geo-Roteamento na Borda (`sem_wn3`)

```mermaid
flowchart TD
    REQ["Cliente HTTP\ndinamico.arestaclimb.com"] --> CF{"Cloudflare Transform Rule\nip.geoip.country in\nJP, KR, ID, CU, IR, KP, SY, RU, BY?"}
    CF -- "Não (demais países)" --> R2COM["R2 aresta-dinamico\n/v1/indice.binarypb\n/v2/consenso/indice.json\n/v2/consenso/shards/sXX.*"]
    CF -- "Sim (países restritos WN3)" --> R2SEM["R2 aresta-dinamico\n/v1/sem_wn3/indice.binarypb\n/v2/consenso/sem_wn3/indice.json\n/v2/consenso/sem_wn3/shards/sXX.*"]
```

---

## 1. Checklist Obrigatório Pré-Merge (Ordem do Anexo §5.2)

Execute **todos os 3 passos abaixo antes** de mergear a Fatia 2 de `aresta_backend` na `main` (o Cloudflare Workers Builds publica `aresta-alertas-worker` automaticamente após o merge):

1. **Consenso ONNX já publicado no R2 (`aresta_pipelines`):** confirmar que `https://dinamico.arestaclimb.com/v2/meta/estado_consenso.binarypb` e `v2/meta/estado_consenso_sem_wn3.binarypb` existem e estão sendo atualizados a cada `30 min` (e que `aresta-pipelines-producao` no Cloud Run Jobs passou em ao menos `1` execução manual real).
2. **Service Account de failover (`aresta-alertas-invoker`) e segredo no Worker:** provisionar a SA mínima com papel `roles/run.invoker` e cadastrar o segredo `GCP_ALERTAS_CLOUD_RUN_SA_JSON` no `aresta-alertas-worker` (Seção 3).
3. **Transform Rule `sem_wn3` e CORS do R2 ativos na Cloudflare:** criar as 3 regras de URL Rewrite abaixo (compatíveis com o **Cloudflare Free Plan**) e a política CORS do bucket `aresta-dinamico` (Seções 2 e 4).

---

## 2. Cloudflare Transform Rules (URL Rewrite — Plano Free)

No painel **Cloudflare Dashboard → zona `arestaclimb.com` → Rules → Overview → Create rule → URL Rewrite Rule**, crie **3 regras** (usando exclusivamente operadores nativos do **Cloudflare Free Plan**: `eq`, `in`, `starts_with`, `concat` e `substring` — **sem** `regex_replace()` nem `matches`):

| # | Nome da Regra | Expressão de Filtro (*Custom filter expression*) | Reescrita de Path (*Rewrite to → Path*) | Query String |
| :---: | :--- | :--- | :--- | :--- |
| **1** | `Dinamico sem_wn3 — Indice v1` | `(http.host eq "dinamico.arestaclimb.com") and (ip.geoip.country in {"JP" "KR" "ID" "CU" "IR" "KP" "SY" "RU" "BY"}) and (http.request.uri.path eq "/v1/indice.binarypb")` | **Static:** `/v1/sem_wn3/indice.binarypb` | Preserve |
| **2** | `Dinamico sem_wn3 — Indice JSON v2` | `(http.host eq "dinamico.arestaclimb.com") and (ip.geoip.country in {"JP" "KR" "ID" "CU" "IR" "KP" "SY" "RU" "BY"}) and (http.request.uri.path eq "/v2/consenso/indice.json")` | **Static:** `/v2/consenso/sem_wn3/indice.json` | Preserve |
| **3** | `Dinamico sem_wn3 — Shards v2` | `(http.host eq "dinamico.arestaclimb.com") and (ip.geoip.country in {"JP" "KR" "ID" "CU" "IR" "KP" "SY" "RU" "BY"}) and starts_with(http.request.uri.path, "/v2/consenso/shards/")` | **Dynamic:** `concat("/v2/consenso/sem_wn3/shards/", substring(http.request.uri.path, 20))` | Preserve |

> **Nota de exatidão:** o prefixo `"/v2/consenso/shards/"` tem exatamente `20` caracteres (`0..19`), logo `substring(http.request.uri.path, 20)` extrai integralmente `sXX.binarypb` ou `sXX.json` preservando a query string `?v=<sha256_64hex>` automaticamente em modo *Preserve*.

### Validação rápida via `curl`

```bash
# Brasil / países permitidos: inclui_weathernext_3 = true
curl -sS https://dinamico.arestaclimb.com/v2/consenso/indice.json | jq '{inclui_weathernext_3, gerado_em}'

# Espelho direto sem_wn3: inclui_weathernext_3 = false e shards apontando para /v2/consenso/sem_wn3/shards/
curl -sS https://dinamico.arestaclimb.com/v2/consenso/sem_wn3/indice.json | jq '{inclui_weathernext_3, shard0: .shards["0"].url}'
```

---

## 3. Provisionamento da Service Account de Failover (`roles/run.invoker`)

O `aresta-alertas-worker` envia **estritamente** corpo JSON `{}` vazio para `POST https://run.googleapis.com/v2/projects/app-escalada-croquis/locations/us-central1/jobs/aresta-pipelines-producao:run` (sem `overrides`), exigindo **apenas** o papel mínimo `roles/run.invoker`:

```bash
export PROJECT_ID="app-escalada-croquis"
export SA_NAME="aresta-alertas-invoker"
export SA_EMAIL="${SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"

gcloud iam service-accounts create "$SA_NAME" \
  --display-name="Cloudflare Alertas Invoker (Cloud Run Failover)" \
  --project="$PROJECT_ID"

gcloud run jobs add-iam-policy-binding "aresta-pipelines-producao" \
  --region="us-central1" \
  --project="$PROJECT_ID" \
  --member="serviceAccount:${SA_EMAIL}" \
  --role="roles/run.invoker"

gcloud iam service-accounts keys create /tmp/aresta-alertas-invoker.json \
  --iam-account="$SA_EMAIL" \
  --project="$PROJECT_ID"

# Cadastrar no Worker aresta-alertas-worker (sem versionar a chave em disco/Git)
cd cloudflare/alertas
npx wrangler secret put GCP_ALERTAS_CLOUD_RUN_SA_JSON < /tmp/aresta-alertas-invoker.json
rm -f /tmp/aresta-alertas-invoker.json
```

---

## 4. Política CORS do Bucket R2 `aresta-dinamico`

Em **Cloudflare Dashboard → R2 → `aresta-dinamico` → Settings → CORS Policy**, configure para permitir consumo direto por parceiros web (`dapraescalar.com.br` e demais consumidores públicos) em `v2/consenso/*`:

```json
[
  {
    "AllowedOrigins": ["*"],
    "AllowedMethods": ["GET", "HEAD"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["ETag", "Last-Modified", "Content-Length"],
    "MaxAgeSeconds": 86400
  }
]
```
