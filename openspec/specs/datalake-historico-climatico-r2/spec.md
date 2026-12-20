# datalake-historico-climatico-r2 Specification

## Purpose

Persiste o estado privado do orquestrador e o buffer diário de observações/previsões no Supabase com isolamento RLS estrito, realiza o fechamento imutável diário comprimido em `.json.gz` no bucket privado Cloudflare R2 (`aresta-clima-historico`) sem sobrescrever dias já fechados e protege o banco contra indisponibilidade prolongada do R2.

## Requirements

### Requirement: Tabelas privadas de estado e buffer no Supabase sob RLS estrito
O sistema SHALL criar na migração SQL as tabelas `public.estado_orquestrador_clima` e `public.buffer_historico_clima_diario` com Row Level Security habilitado sem nenhuma política pública, revogando todos os privilégios de `PUBLIC`, `anon` e `authenticated` e concedendo acesso exclusivo a `service_role`.

#### Scenario: Isolamento total das tabelas privadas de clima
- **WHEN** a migração SQL é aplicada ao banco PostgreSQL do Supabase
- **THEN** ambas as tabelas e suas RPCs transacionais SHALL ser acessíveis exclusivamente por `service_role`, impedindo leitura ou escrita por `anon` e `authenticated`

### Requirement: Acumulação diária deduplicada em UTC com bloqueio pós-fechamento
O sistema SHALL acumular em `buffer_historico_clima_diario` (por `data_utc`) rodadas de previsão, ticks de 10 min (CEMADEN e RainViewer com `taxa_mm_h = null` fora de cobertura e `deslocamento_* = null` sem vetor medido), quadros PARDIG de 15 min na data UTC real de `quadro_utc`, alertas INMET deduplicados por `id_aviso` e o snapshot vigente de `picos_coordenadas`, bloqueando qualquer inserção em `data_utc <= ultima_data_arquivada_utc`.

#### Scenario: Quadro PARDIG atrasado pertencente ao dia UTC anterior ainda aberto
- **WHEN** o orquestrador coleta às `04:00 UTC` do dia `D+1` o quadro PARDIG de `23:45Z` do dia `D` e `D > ultima_data_arquivada_utc`
- **THEN** o sistema SHALL armazenar esse quadro no registro `buffer_historico_clima_diario` da `data_utc` do dia `D`, separado dos ticks de 10 minutos de `D+1`

#### Scenario: Bloqueio de recriação de dia já arquivado após fechamento forçado
- **WHEN** um dado atrasado refere-se a uma `data_utc <= ultima_data_arquivada_utc`
- **THEN** o sistema SHALL descartar a acumulação para aquela data sem recriar linha no buffer e sem sobrescrever os arquivos imutáveis já gravados no R2

### Requirement: Fechamento diário imutável em .json.gz com streaming de um dia por vez e política PARDIG
O sistema SHALL listar apenas `data_utc` pendentes e arquivar um dia por vez no bucket privado `aresta-clima-historico` (`v1/{previsoes,observacoes}/ano=AAAA/mes=MM/dia=DD/*.json.gz`, `versao_schema: 1`, `gzip`), disparando às `08:00 UTC` com PARDIG `23:45Z` (`pardig_completo: true`) ou no teto das `12:00 UTC` (`pardig_completo: false`), atualizando `ultima_data_arquivada_utc`.

#### Scenario: Fechamento imediato às 08:00 UTC com PARDIG completo
- **WHEN** o relógio UTC atinge ou ultrapassa `08:00 UTC` do dia `D+1` e o buffer do dia `D` contém o quadro PARDIG `D T23:45:00Z`
- **THEN** o sistema SHALL comprimir e enviar ambos os arquivos `.json.gz` com `pardig_completo: true`, atualizar `ultima_data_arquivada_utc` e purgar `D` do buffer somente após `HTTP 200` nos dois uploads

#### Scenario: Fechamento forçado às 12:00 UTC sem reescrita posterior
- **WHEN** o relógio UTC atinge `12:00 UTC` sem o quadro `23:45Z` do dia `D`
- **THEN** o sistema SHALL fechar os arquivos imutáveis com `pardig_completo: false`, registrar `pardig` como `parcial` em `saude_fontes`, avançar `ultima_data_arquivada_utc` e `ultimo_quadro_pardig_utc` para pelo menos `D T23:45:00Z` e purgar `D` do buffer após `HTTP 200`

### Requirement: Proteção de retenção de 7 dias sem estouro de memória em caso de falha do R2 privado
O sistema SHALL manter dias pendentes no `buffer_historico_clima_diario` se o upload ao bucket `aresta-clima-historico` falhar, reportando alerta ao Sentry, e caso o total de datas pendentes exceda `7` dias SHALL purgar primeiro os excedentes mais antigos utilizando apenas a listagem leve de `data_utc` (sem carregar payloads JSONB em RAM) emitindo erro crítico ao Sentry.

#### Scenario: Falha transitória do R2 privado dentro da janela de 7 dias
- **WHEN** o `PutObject` de qualquer arquivo diário falha e há até `7` dias pendentes no buffer
- **THEN** o sistema SHALL preservar o registro `data_utc` no Supabase e registrar falha em `saude_fontes` e no Sentry

#### Scenario: Estouro acima de 7 dias pendentes com R2 indisponível
- **WHEN** há mais de `7` dias pendentes no buffer devido a falha prolongada do R2
- **THEN** o sistema SHALL identificar e purgar exclusivamente os dias excedentes mais antigos pela coluna `data_utc` (sem ler os payloads em memória) e enviar evento `error` crítico ao Sentry informando as datas descartadas
