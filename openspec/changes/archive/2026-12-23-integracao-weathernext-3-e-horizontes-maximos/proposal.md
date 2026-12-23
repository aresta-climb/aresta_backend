# Proposal: Integração WeatherNext 3 no Data Lake Privado e Horizontes Máximos dos Modelos (`PEA-0035`)

## Governança PEA

- **PEA aprovada vinculada:** `PEA-0035` (`aresta_api/peas/PEA-0035-integracao-weathernext-3-bigquery-datalake.md`, aprovada no PR `aresta-climb/aresta_api#35`, com Adendo de Horizontes Máximos aprovado em 2026-12-23 e contrato OpenAPI `1.1.0` no PR `aresta-climb/aresta_api#38`).
- **Ordem de merge (Governança `AGENTS.md` X):** o Pull Request do `aresta_backend` será aberto em modo **Draft** até a integração do PR `aresta-climb/aresta_api#38` na `main` do `aresta_api` e atualização do submódulo para o commit integrado na `main`.
- **Conformidade com `AGENTS.md`:** 100% PT-BR, modularidade *library-first*, TDD (Red → Green → Refactor) com espelhamento `1:1` e `100%` de cobertura comportamental, biblioteca `test-only` de Fake determinístico testado (`cliente_bigquery_fake.ts` + `_test.ts`), Fail-Fast com observabilidade no Sentry e consumo direto dos tipos gerados em `aresta_api/openapi/generated/ts/clima_dinamico.ts`.

## Why

O ecossistema Aresta Climb já coleta 7 modelos meteorológicos abertos no Data Lake histórico privado (`aresta-clima-historico`), mas carece de dois elementos críticos para estudos científicos de acurácia (*hindcast*) e planejamento de escalada em médio prazo (viagens de 7 a 15 dias):

1. Integrar o modelo probabilístico de IA **Google DeepMind WeatherNext 3 (`0.1°`)** via BigQuery REST API (acesso aprovado em `app-escalada-croquis.weathernext_3`) com isolamento legal absoluto em relação ao bucket público (`dinamico.arestaclimb.com`), respeitando os *Real-Time Experimental Data Terms of Use* (inclusive filtro proativo de *Restricted Countries*).
2. Capturar o **horizonte máximo nativo** de todos os 8 modelos (`360 h` nas rodadas principais do WeatherNext 3, até `384 h` no GFS, `360 h` no ECMWF IFS/AIFS, `240 h` no GEM, `180 h` no ICON, `168 h` no UKMO e série completa ~`216–240 h` do MET Norway) junto às 4 variáveis complementares de escalada (`cobertura_nuvens_pct`, `nuvens_baixas_pct`, `radiacao_solar_direta_wm2`, `pressao_nivel_mar_hpa`), preservando o recorte enxuto de `120 h` (5 dias) e zero dados do WeatherNext nos artefatos públicos consumidos pelo aplicativo móvel.

## What Changes

- **Registro declarativo com barreira estrutural de exposição (`registro_fontes_clima.ts`):**
  - Introduz `exposicao: "PUBLICO_DINAMICO" | "PRIVADO_DATALAKE"` em `DefinicaoFonteClima` (mantendo as 12 fontes existentes como `"PUBLICO_DINAMICO"`, com `horizonteHoras` explícito por modelo Open-Meteo).
  - Registra a 13ª fonte `weathernext_3` (`categoria: "PREVISAO"`, `exposicao: "PRIVADO_DATALAKE"`, `cicloMinutos: 0`, `resolucaoNativaHoras: 1`, `slotPreferencial: null`).
- **Módulos desacoplados para Google DeepMind WeatherNext 3 via BigQuery REST API:**
  - `autenticacao_google_jwt.ts`: assinatura JWT `RS256` nativa (`crypto.subtle`), escopo `https://www.googleapis.com/auth/bigquery` e cache em memória de `access_token` até `exp - 60 s`.
  - `cliente_bigquery_rest.ts`: cliente REST v2 com `useLegacySql: false`, `parameterMode: "NAMED"`, `location: "US"`, `jobCreationMode: "JOB_CREATION_REQUIRED"`, polling limitado para `jobComplete: false`, paginação completa via `pageToken`, leitura estrita de `totalBytesBilled` (com consulta `GET /jobs/{jobId}` quando ausente e Fail-Fast se ausente junto de `jobId`) e parsing estrito `f`/`v`.
  - `filtro_paises_restritos.ts`: filtro local de dupla camada para *Restricted Countries* (prefixo ISO e caixas geográficas conservadoras) e deduplicação de células `0.1°`.
  - `coletor_previsao_weathernext.ts`: coleta em 2 passos (`useQueryCache: false` no Passo 1 verificando `horizonte_h >= 360`/`48` → Passo 2 `MULTIPOINT` de 21 métricas sem `JOIN` com `FORMAT_TIMESTAMP` canônico `YYYY-MM-DDTHH:00:00Z`, checagem de completude de pares célula × rodada, posicionamento por `f.hours - 1`, `inicio_utc = rodada + 1h`, política explícita de arredondamento), cold-start em `agora - 8h`, bloqueio de datas `<= ultima_data_arquivada_utc`, salto único para atrasos `> 24 h`, proteção contra lacuna permanente (`> 12 h` ou rodada posterior `> 2 h` após janela), falha isolada sem abortar tick e cota mensal `>= 80%` de `1 TiB` no Sentry sem pausar.
  - `cliente_bigquery_fake.ts` (`test-only`, com `_test.ts`): biblioteca de Fake determinístico OAuth2 + BigQuery verificando assinatura JWT real e simulando `f`/`v`, `jobComplete: false`, `pageToken`, ausência de `totalBytesBilled`, falhas HTTP e valores sentinela.
- **Horizontes máximos e 4 variáveis extras nos 7 modelos abertos (`coletor_previsao_open_meteo.ts` e `coletor_previsao_met_norway.ts`):**
  - Open-Meteo consulta cada modelo em seu `horizonteHoras` nativo (`360/360/384/180/168/240 h`) com `cloud_cover`, `cloud_cover_low`, `direct_radiation` e `pressure_msl`.
  - MET Norway remove o corte fixo de `120 h`, preserva `null` estrutural nos passos de 6 h, extrai `cloud_area_fraction`, `cloud_area_fraction_low` e `air_pressure_at_sea_level`, e preserva `ultimo_horizonte_horas` em `CacheMetNorwayPico` inclusive através de `HTTP 304` e `HTTP 200`.
- **Barreira por lista de permissão e recorte público estrito de `120 h` (`montador_dinamico_protobuf.ts` e `index.ts`):**
  - `montador_dinamico_protobuf.ts` valida sob lista de permissão (`exposicao === "PUBLICO_DINAMICO"` e `chave === serie.fonte_id`, Fail-Fast para fontes desconhecidas ou privadas) e impõe recorte interno de `120 h` (`HORIZONTE_PUBLICO_MAX_HORAS = 120`) em `PrevisaoPicoDetalhada`, `calcularResumoDiasPrevisao` e `recortarSerieParaPublicacaoPublica`.
  - `index.ts` mantém `estado_picos` recortado em `120 h`, nunca grava fontes `PRIVADO_DATALAKE` em `estado_picos`, e confirma os ponteiros `ultimo_init_weathernext_utc` e `ultimo_quadro_pardig_utc` (Regra do Escoteiro) **somente após** `acumularBufferHistoricoClimaSupabase` bem-sucedido de cada `data_utc`.
- **Fechamento diário escalável e otimização de churn SQL (`arquivador_datalake_r2.ts`, `cliente_estado_orquestrador.ts` e migração SQL cirúrgica):**
  - Reutiliza `cache_estado_tempo_real` para ponteiro e contadores de cota BigQuery.
  - Migração cirúrgica em `acumular_buffer_historico_clima_diario` evitando re-agregação e reescrita TOAST de arrays vazios (`rodadas`, `ticks_tempo_real`, `quadros_pardig`, `alertas_inmet`) nos ticks em que o delta de entrada é vazio.
  - Pré-checagem leve pelos ponteiros (`ultimoQuadroPardigUtc` e `ultimoInitWeatherNextUtc`) antes de chamar `carregarDia` entre `08:00` e `11:59 UTC` (eliminando recargas repetidas de ~25–30 MB/tick), serialização gzip em streaming por lote para controlar pico de RAM, e fechamento com `weathernext_completo` em `ArquivoDiarioPrevisoesR2`.

## Capabilities

### New Capabilities

- *(Nenhuma nova capability raiz; todos os requisitos evoluem coesamente as 3 capabilities climáticas existentes.)*

### Modified Capabilities

- `orquestracao-fontes-climaticas`: adiciona exposição declarativa (`PUBLICO_DINAMICO` / `PRIVADO_DATALAKE`), a 13ª fonte `weathernext_3` (BigQuery REST API em 2 passos com paginação, verificação de completude, OAuth2 JWT RS256, filtro *Restricted Countries*, confirmação transacional de ponteiros, lacuna permanente, falha isolada e alerta de cota 80% de 1 TiB) e coleta em horizonte máximo + 4 variáveis extras nos 7 modelos abertos.
- `datalake-historico-climatico-r2`: adiciona roteamento de rodadas `weathernext_3` pela data da rodada (`rodada_modelo_utc.slice(0, 10)`), otimização anti-TOAST de acumulação em buffer vazio, confirmação de ponteiros pós-acumulação (WeatherNext + PARDIG), pré-checagem leve pré-`carregarDia`, compressão gzip em streaming e fechamento `08:00`–`12:00 UTC` com `pardig_completo` e `weathernext_completo`.
- `publicacao-dados-dinamicos-r2`: formaliza a barreira por lista de permissão (`exposicao === "PUBLICO_DINAMICO"`) anti-vazamento e o recorte obrigatório de `120 h` em `estado_picos` e `PrevisaoPicoDetalhada` (`.binarypb` e `.yaml`).

## Impact

- **Submódulo:** aponta `aresta_api` para o commit da `PEA-0035` (`aresta-climb/aresta_api#38`, mantido em Draft até merge na `main`).
- **Novos módulos (`supabase/functions/sincronizar-clima-picos/`):** `autenticacao_google_jwt.ts`, `cliente_bigquery_rest.ts`, `filtro_paises_restritos.ts`, `coletor_previsao_weathernext.ts`, `cliente_bigquery_fake.ts` e seus respectivos `*_test.ts` (espelhamento 1:1).
- **Módulos atualizados:** `registro_fontes_clima.ts`, `coletor_previsao_open_meteo.ts`, `coletor_previsao_met_norway.ts`, `montador_dinamico_protobuf.ts`, `arquivador_datalake_r2.ts`, `cliente_estado_orquestrador.ts`, `index.ts`, `README.md` e respectivos `*_test.ts`.
- **Migração SQL:** `supabase/migrations/20261223000000_otimizar_acumular_buffer_clima_vazio.sql` (curto-circuito anti-TOAST em `acumular_buffer_historico_clima_diario`, sem alteração de assinatura ou schema).
- **Novos segredos/variáveis opcionais:** `GCP_WEATHERNEXT_SA_JSON`, `GCP_WEATHERNEXT_PROJECT_ID` (padrão `app-escalada-croquis`), `GCP_WEATHERNEXT_DATASET` (padrão `weathernext_3`).
- **Sem impacto:** `aresta_app`, `aresta_db`, `arestaclimb.com`, `fixalog`, Cloudflare Workers e `proto/dinamico.proto`.
