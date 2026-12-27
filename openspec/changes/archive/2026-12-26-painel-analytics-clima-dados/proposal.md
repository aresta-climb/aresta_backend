# Proposal

## Why

A **Fatia 2 de 2** da **PEA-0044** (aprovada na `main` em `aresta_api/peas/PEA-0044-painel-observabilidade-e-dados.md` com refinamento do commit `6b53c3c`, empilhada sobre a Fatia 1 em `aresta-climb/aresta_backend#87`) conclui toda a superfície de API do Worker `aresta-painel-api` (`cloudflare/painel-api/`): Analytics live do GA4 Data API (`/v1beta/`) + Umami (substituindo o Looker Studio com normalização `2x → 1x` e correção de escopo de sessão), Portal do Autor com feedbacks abertos `[Croqui]` no GitHub (`aresta_db`), Saúde & Explorador de Epochs Climáticos nas 3 camadas (`atual`, `hot` R2 `v2`, `cold` Google Drive `GET Range` via `IndiceTarArquivoFrio` com verificação de `celula_id` e fallback determinístico nos dois escopos `previsoes` ↔ `calibracao`), ingestão de saúde climática (`POST /ingestao/saude-clima`) e Explorador de Dados Abertos R2 (`aresta-serving` e `aresta-dinamico`).

## What Changes

- **Autenticação Google Web Crypto (`src/autenticacao_google.ts`):** assinatura JWT RS256 nativa (`crypto.subtle`) para Service Account (`analytics.readonly`) + troca OAuth 2.0 `refresh_token` (Google Drive `drive.readonly` e contingência explícita documentada GA4 com reporte ao Sentry), com cache em memória (~50 min) e `AbortSignal.timeout`.
- **Analytics Live (`src/cliente_ga4_umami.ts` + `_fake.ts`):**
  - `GET /api/v1/painel/analytics/panorama` (`admin`, `dev`) e `GET /api/v1/painel/analytics/croquis/{croqui_id}` (`admin`, `dev`, `autor_croqui` escopado — `403` fora de `croquis_permitidos`): fatiamento de `batchRunReports` (`/v1beta/`) em lotes de `<= 5` relatórios, isolando a consulta de latência (`duracao_ms`/`tier_dispositivo`) para converter `400 INVALID_ARGUMENT` em `latencia_pendente_cadastro_ga4: true` sem derrubar o panorama; janela padrão `28` dias (máx. `730` dias); normalização `2x → 1x` nos 5 eventos em `0.6.*`/`0.7.0–0.7.3` com validação estrita de `normalizar_historico`; correção de escopo de sessão por croqui; parser Umami compatível com v2.x (`{ value }`) e v2.15+ (número plano) expondo `umami_erro` sem fabricar dados; cache volátil de `300 s` em `caches.default` **apenas quando não houver falha parcial** (`umami_erro === null && fonte_ga4_indisponivel === null`).
- **Feedbacks `[Croqui]` do GitHub (`src/cliente_github_feedbacks.ts` + `_fake.ts`):**
  - `GET /api/v1/painel/croquis/{croqui_id}/feedbacks` (`admin`, `dev`, `autor_croqui` escopado): exige `GITHUB_READ_TOKEN` (Fail-Fast em produção), usa `sanitizarLabel` (50 chars) idêntico a `app-feedback/handler.ts`, pagina via `Link: rel="next"`, descarta `pull_request`, normaliza `labels` e exige casamento exato delimitado do `croqui_id` completo. Jamais acessa `feedback_diagnosticos`.
- **Saúde & Explorador de Epochs Climáticos 3 Camadas (`src/cliente_clima_epochs.ts` + `src/cliente_google_drive.ts` + `src/cliente_google_drive_fake.ts`):**
  - `POST /api/v1/painel/ingestao/saude-clima` (token `PAINEL_INGESTAO_CLIMA_TOKEN` + validação completa do schema);
  - `GET /api/v1/painel/clima/saude` (`admin`, `dev`): agrega logs diários das 13 fontes (paridade 1:1 com `FONTES_CLIMA_REGISTRADAS`) + projeção enxuta de `estado_orquestrador_clima` (`?chave=eq.principal&select=ultima_atualizacao_por_fonte,saude_fontes,cache_estado_tempo_real,atualizado_em&limit=1`), limpando marcadores internos `[alerta_sentry_em=...]`/`[falhas_consecutivas=...]`;
  - `GET /api/v1/painel/clima/epochs` (`admin`, `dev`, janela padrão `30` dias, máx. `365` dias): leitura real de `v2/catalogo/` e `v2/calibracao/catalogo/` (com paginação completa `while (truncated && cursor)` no R2, ignorando `v2/meta/` ao listar `hot`, filtrando `v2/meta/indices_frio/` pelo intervalo antes de `bucket.get()`, e enriquecendo `rotulo` opcional via `v4/indice.binarypb` ou `p.id`);
  - `GET /api/v1/painel/clima/epochs/conteudo` (`admin`, `dev`): `atual` decodificando `.binarypb` via `aresta_api/proto/generated/ts/dinamico.ts` (`origem: "r2_dinamico"`) ou estado no Supabase; `hot` (R2 `.json.gz`) e `cold` (Google Drive `GET Range` via `IndiceTarArquivoFrio` validando `sha256` 64 hex, `offset_dados >= 0`, `tamanho_bytes > 0` e estritamente `HTTP 206`), verificando presença de `celula_id` em `previsoes_por_celula` e aplicando fallback determinístico `previsoes ↔ calibracao` (normalizando prefixos de caminho) antes de `404` + reporte ao Sentry.
- **Explorador de Dados Abertos R2 (`src/explorador_dados_abertos.ts`):**
  - `GET /api/v1/painel/dados-abertos/listar` e `GET /api/v1/painel/dados-abertos/objeto` (`admin`, `dev` — `403` para `autor_croqui`), com validação estrita anti-path-traversal (`HTTP 400`).

## Capabilities

### New Capabilities
- `painel-analytics-clima-dados`: Endpoints live de Analytics (GA4 Data API `/v1beta/` + Umami), Feedbacks abertos `[Croqui]` no GitHub, Saúde & Explorador de Epochs Climáticos nas 3 camadas (`atual`/`hot`/`cold` com `GET Range` `HTTP 206` e resolução por `celula_id` nos dois escopos `previsoes` ↔ `calibracao`), ingestão de saúde climática e Explorador de Dados Abertos nos buckets públicos R2.

### Modified Capabilities
<!-- Nenhuma capability existente alterada em requisito nesta fatia -->

## Impact

- **Contratos:** consome exclusivamente `aresta_api/openapi/generated/ts/{painel,clima_dinamico}.ts` e `aresta_api/proto/generated/ts/{dinamico,indice}.ts` (dependência de merge: `aresta-climb/aresta_api#52` e `aresta-climb/aresta_backend#87`).
- **Cloudflare Worker:** novos módulos puros + Fakes de fronteira externa testados (`cliente_ga4_umami_fake.ts`, `cliente_github_feedbacks_fake.ts`, `cliente_google_drive_fake.ts`) + ampliação do `roteador_painel.ts`, `cliente_supabase_painel(_fake).ts` e `README.md` em `cloudflare/painel-api/`.
- **Etapa diferida pós-validação:** a remoção da geração/upload de espelhos `.yaml` em `atualizar-dados-dinamicos` permanece intencionalmente diferida (Fase 4b da PEA-0044), assim como o disparo automático de `POST /ingestao/saude-clima` pelo orquestrador climático após o merge da PEA-0040.
