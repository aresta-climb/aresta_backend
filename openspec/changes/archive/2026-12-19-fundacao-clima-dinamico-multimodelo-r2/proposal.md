# Proposta: Fundação de Dados Dinâmicos, Orquestrador Climático Multimodelo e Data Lake Histórico R2

## Why

A **PEA-0017** (`aresta_api/peas/PEA-0017-fundacao-previsao-climatica-multimodelo.md` e anexo técnico `aresta_api/peas/anexos/PEA-0017-anexo-tecnico.md`, aprovada em `main`) define a evolução do pipeline climático do `aresta_backend` para desacoplar os dados dinâmicos entregues ao aplicativo da tabela JSONB no Supabase (`estado_clima_picos`), unificar a coleta de observação física e previsão multimodelo em um único orquestrador declarativo na Edge Function `sincronizar-clima-picos` e arquivar diariamente observações e previsões brutas em um Data Lake privado no Cloudflare R2 para futura validação científica (*hindcast* D+1..D+5).

Os contratos canônicos em `aresta_api` (`proto/dinamico.proto` com serialização TypeScript nativa e `openapi/clima_dinamico.yaml`) foram especificados no PR `aresta-climb/aresta_api#26`. Agora o `aresta_backend` precisa implementar a persistência privada de estado/buffer no Supabase, o orquestrador multimodelo com guarda de orçamento e Sentry Crons, a publicação em borda no bucket público `aresta-dinamico` (`dinamico.arestaclimb.com`) e o arquivamento diário `.json.gz` no bucket privado `aresta-clima-historico`.

## What Changes

- **Nova migração SQL privada** (`supabase/migrations/20261219000000_estado_orquestrador_e_buffer_clima.sql`): cria as tabelas `public.estado_orquestrador_clima` e `public.buffer_historico_clima_diario`, ambas com RLS habilitado sem política pública (`REVOKE ALL FROM PUBLIC, anon, authenticated`) e acesso exclusivo de `service_role`, além de RPCs transacionais de persistência e limpeza controlada por `data_utc`.
- **Orquestrador declarativo unificado em `sincronizar-clima-picos`**:
  - Registro declarativo de 12 fontes em 4 categorias (`MEDICAO_TEMPO_REAL`, `MEDICAO_COM_ATRASO`, `PREVISAO`, `ALERTA_OFICIAL`), ciclos anti-drift (`9/28/58/358/718 min`), escalonamento entre os 6 slots de 10 minutos (`:03, :13, :23, :33, :43, :53`), backoff exponencial por fonte e guarda interna de orçamento (*soft deadline*) antes do *hard-kill* da Edge Function.
  - Novos coletores modulares: Open-Meteo (6 modelos determinísticos globais, 120 h, 1 requisição por pico, estritamente isolado de `historico_chuva_picos` e `bolhas_chuva`), Met Norway (`locationforecast/2.0/complete` com `User-Agent` identificável e validação `Expires`/`If-Modified-Since` → `HTTP 304`), alertas oficiais INMET (`apiprevmet3.inmet.gov.br/avisos/ativos` com cruzamento geométrico por pico) e PARDIG-NRT (`storage.googleapis.com/pardig_1/NRT/zarr/2026_to_present/`, Zarr v3 + `zstd`, leitura estritamente sequencial de até 2 quadros/tick).
  - Check-ins de **Sentry Crons** (`in_progress` → `ok`/`error`) via protocolo HTTP Envelope, somados ao alerta deduplicado de saúde de fontes (`reportarTransicoesSaudeSentry`) e reporte explícito quando a guarda de orçamento interrompe coletas.
- **Publicação de Protobuf na borda (bucket público `aresta-dinamico`)**:
  - Cliente S3 `PutObject` assinado com **SigV4** via Web Crypto API nativa do Deno (zero SDK externo pesado) + `PublicadorR2Fake` testado.
  - Montagem e publicação de `v1/indice.binarypb` (`IndiceDinamico`) a cada tick com estado ao vivo (radar, CEMADEN, incêndios, saúde de fontes) e resumo de consenso diário de 5 dias por pico (limiar `>= 1,0 mm/dia`, pesos iguais, alerta máximo INMET e `checksum_sha256_previsao`).
  - Montagem e publicação imediata de `v1/picos/{pico_id}/previsao.binarypb` (`PrevisaoPicoDetalhada`, séries colunares brutas em UTC preservando ausências via `NaN`/`-1`/vetor vazio) somente quando `checksum_sha256_previsao` mudar.
- **Data Lake histórico privado (bucket `aresta-clima-historico`)**:
  - Acumulação por `data_utc` no `buffer_historico_clima_diario` (rodadas de previsão, ticks de 10 min CEMADEN/RainViewer, quadros PARDIG de 15 min desacoplados temporalmente, alertas INMET e snapshot de coordenadas dos picos).
  - Fechamento diário em `v1/previsoes/ano=AAAA/mes=MM/dia=DD/previsoes_AAAA-MM-DD.json.gz` e `v1/observacoes/ano=AAAA/mes=MM/dia=DD/observacoes_AAAA-MM-DD.json.gz` comprimidos com `CompressionStream("gzip")`, respeitando janela `08:00 UTC` (quando quadro `23:45Z` do PARDIG já foi coletado) e teto rígido `12:00 UTC` (`pardig_completo: false`).
  - Proteção contra indisponibilidade do R2: purga somente após `HTTP 200` confirmado nos dois uploads do dia, retenção máxima de 7 dias pendentes com alerta contínuo ao Sentry e purga apenas do dia mais antigo acima de 7 dias com erro crítico no Sentry.
- **Compatibilidade temporária autorizada (Exceção explícita do Princípio VIII prevista na PEA-0017 §5)**:
  - Mantém temporariamente a rotação de `estado_clima_picos` (`rotacionar_estado_clima_picos`) em paralelo à publicação no R2 até a adoção da nova versão do `aresta_app`, preservando integralmente `historico_chuva_picos` (`PEA-0015`), `snapshots_altimetria_picos` e `snapshots_malha_viaria_picos`.

## Capabilities

### New Capabilities
- `orquestracao-fontes-climaticas`: registro declarativo de fontes por categoria, escalonamento anti-drift em slots de 10 minutos, coletores modulares (Open-Meteo, Met Norway, INMET, PARDIG-NRT), backoff por fonte, guarda de orçamento e check-ins de Sentry Crons.
- `publicacao-dados-dinamicos-r2`: assinatura SigV4 nativa, montagem determinística de `IndiceDinamico` (com consenso diário de 5 dias) e `PrevisaoPicoDetalhada` (colunar UTC), publicação imediata condicionada a alteração de SHA-256 no bucket público `aresta-dinamico` e convivência temporária com `estado_clima_picos`.
- `datalake-historico-climatico-r2`: tabelas e RPCs privadas de estado/buffer no Supabase, acumulação diária em UTC, fechamento imutável `.json.gz` no bucket privado `aresta-clima-historico` sob política de atraso do PARDIG (`08:00`–`12:00 UTC`) e política de retenção de 7 dias contra falha do R2.

### Modified Capabilities
- Nenhuma spec principal existente em `openspec/specs/` cobre o pipeline de clima (a única spec principal atual é `roteamento-alertas-ambientes`).

## Impact

- `supabase/migrations/20261219000000_estado_orquestrador_e_buffer_clima.sql` (nova migração privada).
- `supabase/functions/deno.json` e `supabase/functions/sincronizar-clima-picos/deno.json` (adição de `fzstd` `npm:fzstd@0.1.1` para descompressão Zarr v3 `zstd` pura em JS).
- `supabase/functions/compartilhado/`: novo `sentry_crons.ts` (+ `sentry_crons_fake.ts` e testes espelhados 1:1).
- `supabase/functions/sincronizar-clima-picos/`: novos módulos independentes (`registro_fontes_clima.ts`, `coletor_previsao_open_meteo.ts`, `coletor_previsao_met_norway.ts`, `coletor_alertas_inmet.ts`, `coletor_pardig_zarr.ts`, `publicador_r2_sigv4.ts`, `publicador_r2_fake.ts`, `montador_dinamico_protobuf.ts`, `arquivador_datalake_r2.ts`, `cliente_estado_orquestrador.ts`), evolução de `pluviometros_cemaden.ts`, `fusao_contornos_chuva.ts`, `index.ts` e `README.md`, todos com espelhamento 1:1 de testes comportamentais e cabeçalho SPDX MPL-2.0.
- Submódulo `aresta_api` atualizado para o commit `69395344053eedae859261145d6e0366181c36b5` (`aresta-climb/aresta_api#26`).
- Variáveis de ambiente adicionais obrigatórias na Edge Function: `R2_DINAMICO_ACCOUNT_ID`, `R2_DINAMICO_ACCESS_KEY_ID`, `R2_DINAMICO_SECRET_ACCESS_KEY` (opcionais com padrão canônico: `R2_BUCKET_DINAMICO`, `R2_BUCKET_HISTORICO`, `SENTRY_CRONS_MONITOR_SLUG`).
