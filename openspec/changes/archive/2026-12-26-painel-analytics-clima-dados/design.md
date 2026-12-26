# Design — Analytics Live, Feedbacks GitHub, Clima 3-Camadas e Dados Abertos (`aresta_backend` Fatia 2 / PEA-0044)

## Context

Ver `proposal.md` para motivação e escopo. Esta Fatia 2 empilha sobre a Fatia 1 (`aresta-climb/aresta_backend#87`, já equipada com RBAC fail-closed, `seguranca.ts`, `repositorio_logs_r2.ts`, `BucketR2Compativel`, `CacheVolatilPainel`, `ErroDominioPainel` e Sentry observability) e consome os contratos de `aresta_api/openapi/generated/ts/{painel,clima_dinamico}.ts` e `aresta_api/proto/generated/ts/{dinamico,indice}.ts` (`aresta-climb/aresta_api#52`).

## Goals / Non-Goals

**Goals:**
- Entregar todas as 9 rotas restantes do `openapi/painel.yaml` (`analytics/panorama`, `analytics/croquis/{croqui_id}`, `croquis/{croqui_id}/feedbacks`, `clima/saude`, `clima/epochs`, `clima/epochs/conteudo`, `dados-abertos/listar`, `dados-abertos/objeto`, `ingestao/saude-clima`) em módulos puros com 100% de cobertura comportamental e Fakes restritos estritamente às fronteiras externas (Princípio V).
- Cumprir 100% dos refinamentos do commit `6b53c3c` da PEA-0044 e dos caminhos reais do Data Lake `v2` da PEA-0040 (`v2/catalogo/`, `v2/calibracao/catalogo/`, `v2/meta/indices_frio/`, `IndiceTarArquivoFrio` em `sha256`, verificação real de `celula_id` nos dois escopos `previsoes` ↔ `calibracao`, e filtro GitHub `labels=feedback:croqui,<pico_trunc50>` + `Link` + descarte `pull_request` + match exato delimitado).
- Garantir zero falsos alertas `502` no Sentry para erros de entrada `4xx` (`ErroDominioPainel` em todas as 9 rotas).

**Non-Goals:**
- Alterar a Edge Function `atualizar-dados-dinamicos` para remover `.yaml` (Fase 4b diferida pós-validação em produção de `painel.arestaclimb.com`). O emissor não-bloqueante `emissor_saude_clima_painel.ts` (`POST /api/v1/painel/ingestao/saude-clima`) foi acoplado ao orquestrador após o merge da PEA-0040 na `main`.
- Construir interface web (entregue no repositório `aresta-climb/aresta_painel`).

## Decisions

### 1. Autenticação Google em Web Crypto API (`src/autenticacao_google.ts`)
- Módulo puro `autenticacao_google.ts` (+ `test/autenticacao_google_test.ts`) assinando JWT RS256 nativamente via `crypto.subtle.importKey("pkcs8", ...)` + `crypto.subtle.sign("RSASSA-PKCS1-v1_5", ...)` e trocando por *access token* em `https://oauth2.googleapis.com/token` com cache volátil em memória (~50 min, escopo `analytics.readonly` ou `drive.readonly`), além de troca via OAuth 2.0 `refresh_token` (`grant_type=refresh_token`) para Google Drive e contingência documentada do GA4 (reportando o acionamento da contingência ao Sentry). Validação de formato PEM PKCS#8 e `AbortSignal.timeout(8_000)`.

### 2. Analytics Live GA4 (`/v1beta/`) + Umami (`src/cliente_ga4_umami.ts` + `_fake.ts`)
- **Lotes de `<= 5` relatórios em `batchRunReports`:** a URL canônica `POST https://analyticsdata.googleapis.com/v1beta/properties/{id}:batchRunReports` limita cada chamada a `5` relatórios. O cliente divide automaticamente as consultas do Panorama em lotes de `<= 5` e **isola a consulta de latência (`customEvent:duracao_ms` × `customEvent:tier_dispositivo`)** em requisição separada: se retornar `HTTP 400 INVALID_ARGUMENT` (dimensão/métrica customizada ainda não cadastrada no GA4), define `latencia_pendente_cadastro_ga4: true, latencia_por_tier: []` sem derrubar o panorama.
- **Falhas parciais e não-cacheamento:** se o GA4 falhar, reporta ao Sentry e devolve `fonte_ga4_indisponivel` preenchido (ou propaga conforme caso); se o Umami falhar, reporta ao Sentry e devolve `umami_web: null, umami_erro`. **Proibição de cache em falha parcial:** só grava em `caches.default` (`Cache-Control: public, max-age=300`) quando `umami_erro === null && fonte_ga4_indisponivel === null`. Resposta externa sempre `Cache-Control: no-store`.
- **Parser Umami v2 compatível:** extrai métricas de `/api/websites/{id}/stats` aceitando tanto `{ pageviews: { value: N } }` (v2.x) quanto `{ pageviews: N }` (v2.15+).
- **Normalização histórica `2x → 1x` e janelas multi-ano:** `ehVersaoDuplicadaGa4(versao)` aplica `/^0\.(6\..*|7\.[0-3]([^0-9].*)?)$/` nos 5 eventos (`acao_croqui`, `abrir_setor`, `abrir_grupo`, `acao_escalada`, `abrir_mapa`) com arredondamento ao final da soma. Janela padrão de `28` dias e teto de `730` dias para viabilizar auditoria histórica de `v0.6.0–v0.7.3`. `normalizar_historico` aceita apenas ausência, `"true"` ou `"false"` (`HTTP 400` caso contrário).
- **Escopo de sessão corrigido por croqui:** `tempo_engajamento_medio_segundos = activeUsers > 0 ? userEngagementDuration / activeUsers : null` e `acoes_por_visita = sessions > 0 ? totalEventosCroquiNormalizados / sessions : null`.
- **Cache segmentado por papel e escopo:** validação RBAC (`exigirSessaoComPapeis` + `croquis_permitidos` para `autor_croqui`) executa sempre ANTES do cache; a chave interna inclui `papel`, `escopo`, `inicio`, `fim` e `normalizar_historico`.

### 3. Feedbacks `[Croqui]` no GitHub (`src/cliente_github_feedbacks.ts` + `_fake.ts`)
- Reproduz `sanitizarLabel` de `supabase/functions/app-feedback/handler.ts:222` (`replace(/[,\r\n]/g, "").trim().slice(0, 50)`) sobre `pico:${croquiId}`.
- Exige `GITHUB_READ_TOKEN` em produção (Fail-Fast se ausente, evitando limite anônimo de `60 req/h` em IP compartilhado Cloudflare).
- Consulta `GET https://api.github.com/repos/aresta-climb/aresta_db/issues?state=open&labels=feedback:croqui,<labelPico>&per_page=100`, segue todas as páginas via `Link: <url>; rel="next"` (limite defensivo de 20 páginas), descarta qualquer item com `"pull_request" in item`, normaliza `item.labels` (`string | { name?: string }`), e exige casamento exato delimitado: `title.startsWith(\`[Croqui | \${croquiId}]\`) || body.includes(\`- **Pico / Croqui:** \\\`\${croquiId}\\\`\`)`. Cache volátil interno `max-age=300` por `croqui_id`. Jamais toca `feedback_diagnosticos`.

### 4. Saúde & Explorador de Epochs Climáticos 3 Camadas (`src/cliente_clima_epochs.ts` + `src/cliente_google_drive.ts` + `_fake.ts`)
- **Fronteira de Fake conforme Princípio V:** apenas a fronteira externa do Google Drive é abstraída em `InterfaceClienteGoogleDrive` / `ClienteGoogleDriveHttp` / `ClienteGoogleDriveFake`. O módulo `cliente_clima_epochs.ts` executa sua lógica real sobre `BucketR2Compativel`, `InterfaceClienteSupabasePainel` e `InterfaceClienteGoogleDrive` — garantindo que `POST /ingestao/saude-clima` alimente realmente `GET /clima/saude` e que a lógica de `IndiceTarArquivoFrio` e fallback entre escopos seja exercitada ponta a ponta sem mocks internos.
- **Projeção enxuta de `public.estado_orquestrador_clima`:** `ClienteSupabasePainelHttp.obterEstadoOrquestradorClima()` consulta `?chave=eq.principal&select=ultima_atualizacao_por_fonte,saude_fontes,cache_estado_tempo_real,atualizado_em&limit=1` (nunca puxa o blob multi-MB `estado_picos`), mapeando:
  - `ultima_execucao_orquestrador ← atualizado_em`
  - `cota_mensal_bigquery_bytes ← cache_estado_tempo_real.mes_cota_bigquery_utc === mesAtualUtc ? cache_estado_tempo_real.bytes_cobrados_bigquery_mes : 0` (ou `null` se não houver registro)
  - `limite_mensal_bigquery_bytes ← 1_099_511_627_776` (1 TiB)
  - `ufs_falhas_cemaden ←` último tick de `logs_saude_clima` (quando houver)
  - `detalhe_atual`: limpa marcadores internos `[alerta_sentry_em=...]` e `[falhas_consecutivas=...]` (mesma regex de `saude_fontes.ts`).
  - Teste unitário dedicado valida paridade 1:1 dos 13 `fonte_id` de `FONTES_CLIMA_PAINEL` contra `FONTES_CLIMA_REGISTRADAS` (`registro_fontes_clima.ts`).
- **Listagem real de `/clima/epochs` (janela padrão `30` dias, máx. `365` dias):**
  - Paginação R2 completa via helper `listarTodasChavesR2(bucket, prefixo)` (`while (truncated && cursor)`), evitando truncamento silencioso em `1.000` objetos.
  - Carrega os catálogos mais recentes sob **`v2/catalogo/`** (`catalogo_picos_AAAA-MM-DD.json.gz`) e **`v2/calibracao/catalogo/`** (`catalogo_calibracao_AAAA-MM-DD.json.gz`), preenchendo os campos obrigatórios anuláveis de `ResumoPontoClimaPainel` (`rotulo`: `p.rotulo ?? mapaNomesServing.get(p.id) ?? p.id`, `uf: p.uf ?? null`, `estacao_cemaden_id: p.estacao_cemaden_id ?? null`, `estacao_inmet_codigo: p.estacao_inmet_codigo ?? null`, `celulas_por_fonte`, `escopo_por_fonte`). Para `mapaNomesServing`, lê `v4/indice.binarypb` do `SERVING_BUCKET` (quando disponível) decodificado com `aresta_api/proto/generated/ts/indice.ts`.
  - Lista `v2/` ignorando `v2/meta/`, classificando todas as 8 categorias (`previsao`, `tempo_real`, `radar_calibracao`, `cemaden_cadastro`, `avisos_inmet`, `pardig`, `catalogo`, `indice_atual`) filtradas pelo intervalo `[inicio, fim]`.
  - Lista `v2/meta/indices_frio/` filtrando chaves cujo `AAAA-MM-DD` pertença a `[inicio, fim]` **antes** de chamar `bucket.get()` em cada `indice_AAAA-MM-DD.json` (`IndiceTarArquivoFrio`), expondo os dias `cold`.
  - Inclui a camada `atual` na data corrente.
- **Leitura de conteúdo `/clima/epochs/conteudo` com verificação de `celula_id` nos dois escopos:**
  - `camada=atual`: lê `v1/picos/{ponto_id}/previsao.binarypb` (quando `ponto_id` informado) ou `v1/indice.binarypb` no `DINAMICO_BUCKET`, decodifica via `aresta_api/proto/generated/ts/dinamico.ts` (`decodificarPrevisaoPicoDetalhada` / `decodificarIndiceDinamico`) e responde `RespostaEpochAtualClima` (`origem: "r2_dinamico"`, `application/json`).
  - `camada=hot`: valida `chave` sob `v2/` (anti-traversal). Quando `celula_id` for informado em previsão, descomprime o micro-arquivo candidato (~`20–50 KB` via `DecompressionStream('gzip')`) para confirmar `celula_id in previsoes_por_celula` preservando os bytes `.gz` originais para resposta (`Content-Type: application/gzip`, `Content-Encoding: identity`); se o objeto não existir **ou** não contiver `celula_id`, normaliza a chave para o escopo complementar (`v2/calibracao/previsoes/ ↔ v2/previsoes/`) e verifica antes de retornar `HTTP 404` + reportar ausência ao Sentry!
  - `camada=cold`: lê `v2/meta/indices_frio/ano=AAAA/mes=MM/indice_AAAA-MM-DD.json`, valida `sha256` (`/^[0-9a-f]{64}$/i`), `offset_dados >= 0` e `tamanho_bytes > 0`, executa `GET Range: bytes=${offset}-${fim}` no Google Drive validando estritamente `HTTP 206` (cancelando body e lançando erro Fail-Fast se != `206`). Quando `celula_id` for informado em previsão, aplica a mesma verificação `celula_id in previsoes_por_celula` e fallback determinístico entre pacotes `calibracao ↔ previsoes` (normalizando prefixos `calibracao/previsoes/ ↔ previsoes/` e `v2/calibracao/previsoes/ ↔ v2/previsoes/`), só retornando `HTTP 404` + reporte ao Sentry se ausente em ambos os pacotes.

### 5. Explorador de Dados Abertos R2 (`src/explorador_dados_abertos.ts`) e Validações `HTTP 400`
- Valida `bucket` (`"serving" | "dinamico"`), `prefixo` (sem `..`, `\`, controle ou `/` inicial) e `chave` (obrigatória, não terminada em `/` em `/objeto`, sem `..`, `\` ou `/` inicial) lançando `ErroDominioPainel` `400` antes de tocar o R2.
- Validação estrita `HTTP 400` (`ErroDominioPainel`) centralizada no `roteador_painel.ts` para todas as 9 novas rotas: `decodeURIComponent` protegido contra `URIError` + `^[A-Za-z0-9_-]{1,128}$` em `croqui_id`, validação completa de `POST /ingestao/saude-clima` (`duracao_ms >= 0`, `cpu_ms` número >= 0 ou null, `ts` ISO-8601 parseável, `fontes` mapa com `status ∈ {ok, parcial, falha, indisponivel}` e `coletou: boolean`, `ufs_falhas_cemaden` array de strings).

## Matriz de Integração Transversal

| Ponto de Integração no Repositório | Estado Atual / Impacto | Ação Obrigatória nesta Fatia 2 |
| :--- | :--- | :--- |
| `cloudflare/painel-api/src/roteador_painel.ts` | Atende as 9 rotas da Fatia 1 | Estender com as 9 rotas da Fatia 2 mantendo RBAC centralizado (`autor_croqui` validado contra `croquis_permitidos` antes de qualquer cache/upstream), validações `400` (`ErroDominioPainel`) e observabilidade Sentry |
| `cloudflare/painel-api/src/cliente_supabase_painel(_fake).ts` | Consulta tabelas RBAC e snapshot do banco | Adicionar `obterEstadoOrquestradorClima()` projetando exatamente `ultima_atualizacao_por_fonte,saude_fontes,cache_estado_tempo_real,atualizado_em` em `estado_orquestrador_clima` |
| `supabase/functions/atualizar-dados-dinamicos/registro_fontes_clima.ts` | Define as 13 fontes climáticas canônicas | Validar paridade 1:1 dos 13 `fonte_id` via teste unitário em `cliente_clima_epochs_test.ts` |
| `supabase/functions/app-feedback/handler.ts` | Define `sanitizarLabel` (50 chars) e formato `[Croqui \| id]` | Reproduzir a regra idêntica em `cliente_github_feedbacks.ts` e cobrir com teste de slugs > 50 chars e prefixos parecidos |
| `cloudflare/painel-api/README.md` | Documenta rotas/segredos da Fatia 1 | Atualizar com todas as 18 rotas e novos segredos (`GA4_*`, `UMAMI_*`, `GITHUB_READ_TOKEN`, `GOOGLE_DRIVE_*`, `PAINEL_INGESTAO_CLIMA_TOKEN`) |
| `supabase/functions/compartilhado/validador_cabecalhos_spdx_test.ts` | Valida SPDX MPL-2.0 em 100% do repositório | Garantir cabeçalho SPDX `MPL-2.0` em todos os novos `.ts` e `.openspec.yaml` |

### Estratégia de Verificação (Jornada E2E, Escala Anti-Flaky e Harnesses)
- **Jornada Ponta a Ponta (`cloudflare/painel-api/test/jornada_analytics_clima_dados_test.ts`):** exercita via `processarRequisicaoPainel` os 3 papéis reais (`admin`, `dev`, `autor_croqui`) com o código real de `cliente_clima_epochs.ts`, `explorador_dados_abertos.ts`, `repositorio_logs_r2.ts` e `ClienteSupabasePainelFake` + `BucketR2PainelFake` + Fakes apenas nas fronteiras externas (`GA4/Umami`, `GitHub`, `Google Drive`): (1) `admin` consulta `/analytics/panorama` (normalização `2x → 1x` + `latencia_pendente_cadastro_ga4` + Umami); (2) `autor_croqui` consulta `/analytics/croquis/br_mg_cipo` (`200`) e `/croquis/br_mg_cipo/feedbacks` (`200`), recebendo `403` em outro croqui, `/clima/*` e `/dados-abertos/*`; (3) coletor envia `POST /ingestao/saude-clima` (`202`) e `dev` consulta `/clima/saude` (`200`) lendo exatamente o tick recém-ingerido + `estado_orquestrador_clima`; (4) `dev` consulta `/clima/epochs` (com `v2/catalogo/`, `v2/calibracao/catalogo/`, `v2/meta/indices_frio/` e `atual`) e baixa `atual` (`.binarypb` decodificado), `hot` e `cold` (Drive `Range` `HTTP 206` com fallback `calibracao → previsoes` disparado por ausência de `celula_id` mesmo com arquivo primário existente, e falha Fail-Fast + Sentry se Drive devolver `200`); (5) `dev` lista e baixa `.binarypb` em `/dados-abertos/*`.
- **Escala Determinística (Anti-Flaky):** fixture fixa de `1.250` objetos no R2 (forçando múltiplas páginas `truncated: true` em `listarTodasChavesR2`), `250` issues paginadas no GitHub e `30` dias de índices frios validando exatidão determinística sem asserts de tempo de parede.
- **Harnesses de Caos / Smoke:** `validador_cabecalhos_spdx_test.ts` + `npm clean-install --dry-run` + cobertura **100.0%** de linhas/funções em `cloudflare/painel-api/src/`.

## Risks / Trade-offs

- **Risco:** Google Drive responder `HTTP 200` completo ignorando `Range`, estourando RAM do Worker → **Mitigação:** validar estritamente `resp.status === 206`, cancelar `resp.body?.cancel()` imediatamente se `!== 206` e lançar erro reportado ao Sentry (`HTTP 502`).
- **Risco:** vazamento de cache entre `autor_croqui` e `admin`/`dev` ou cacheamento de erro transitório → **Mitigação:** RBAC antes do cache, chave contendo papel/escopo e proibição estrita de `cache.put` quando `umami_erro !== null || fonte_ga4_indisponivel !== null`.
- **Risco:** `SELECT *` em `estado_orquestrador_clima` puxar o blob multi-MB `estado_picos` → **Mitigação:** projeção explícita `?select=ultima_atualizacao_por_fonte,saude_fontes,cache_estado_tempo_real,atualizado_em`.
