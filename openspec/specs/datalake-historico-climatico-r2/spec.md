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
O sistema SHALL acumular em `buffer_historico_clima_diario` rodadas no horizonte máximo (roteando `weathernext_3` para `rodada_modelo_utc.slice(0, 10)` com `coletado_em` real e curto-circuitando arrays vazios na RPC SQL para evitar churn de TOAST), ticks, quadros PARDIG, alertas INMET e `picos_coordenadas`, bloqueando datas `<= ultima_data_arquivada_utc` e confirmando os ponteiros de `weathernext_3` e `pardig` somente após persistência bem-sucedida.

#### Scenario: Rodada WeatherNext 3 atrasada pertencente ao dia UTC anterior ainda aberto com confirmação transacional de ponteiro
- **WHEN** o orquestrador coleta às `02:23 UTC` do dia `D+1` a rodada `weathernext_3` de `rodada_modelo_utc = D T18:00:00Z` e `D > ultima_data_arquivada_utc`
- **THEN** o sistema SHALL armazenar essa rodada no buffer da `data_utc = D` preservando `coletado_em = D+1 T02:23:00Z` e horizonte completo (`360 h`/`48 h`), e SHALL avançar `ultimo_init_weathernext_utc` (e `ultimo_quadro_pardig_utc` para quadros PARDIG) somente após a RPC `acumular_buffer_historico_clima_diario` responder sucesso, preservando o ponteiro anterior em caso de erro de persistência

#### Scenario: Quadro PARDIG atrasado pertencente ao dia UTC anterior ainda aberto
- **WHEN** o orquestrador coleta às `04:00 UTC` do dia `D+1` o quadro PARDIG de `23:45Z` do dia `D` e `D > ultima_data_arquivada_utc`
- **THEN** o sistema SHALL armazenar esse quadro no registro `buffer_historico_clima_diario` da `data_utc` do dia `D`, separado dos ticks de 10 minutos de `D+1`, sem re-agregar `rodadas` quando `p_rodadas` estiver vazio

#### Scenario: Bloqueio de recriação de dia já arquivado após fechamento forçado
- **WHEN** um dado atrasado (PARDIG ou rodada WeatherNext 3) refere-se a uma `data_utc <= ultima_data_arquivada_utc`
- **THEN** o sistema SHALL descartar a acumulação para aquela data sem recriar linha no buffer e sem sobrescrever os arquivos imutáveis já gravados no R2

### Requirement: Fechamento diário imutável em .json.gz com streaming de um dia por vez e política PARDIG
O sistema SHALL listar apenas `data_utc` pendentes, pré-checar ponteiros entre `08:00` e `11:59 UTC` e arquivar um dia por vez no R2 privado em streaming gzip (`versao_schema: 1`), fechando às `08:00 UTC` com PARDIG `23:45Z` e 24 rodadas de `weathernext_3` ou no teto das `12:00 UTC`, reportando incompletudes em `arquivamento_r2_historico` (`parcial`) e via evento dedicado no Sentry.

#### Scenario: Fechamento imediato às 08:00 UTC com PARDIG completo
- **WHEN** o relógio UTC atinge ou ultrapassa `08:00 UTC` do dia `D+1`, os ponteiros indicam cobertura até `23:45Z` (PARDIG) e `23:00Z` (WeatherNext 3) e o buffer do dia `D` contém o quadro PARDIG `D T23:45:00Z` e as 24 rodadas distintas (`00Z..23Z`) de `weathernext_3`
- **THEN** o sistema SHALL comprimir em streaming e enviar ambos os arquivos `.json.gz` com `pardig_completo: true` e `weathernext_completo: true`, atualizar `ultima_data_arquivada_utc` e purgar `D` do buffer somente após `HTTP 200` nos dois uploads

#### Scenario: Espera sem recarga de payload até 12:00 UTC quando ponteiro ou buffer de PARDIG/WeatherNext 3 está incompleto
- **WHEN** o relógio UTC está entre `08:00` e `11:59 UTC` do dia `D+1` e algum ponteiro é `null` ou inferior ao fim de `D` (`< D T23:45:00Z` no PARDIG ou `< D T23:00:00Z` no WeatherNext 3), ou `D` já foi verificado e memoizado como incompleto após os ponteiros ultrapassarem `D`
- **THEN** o sistema SHALL pular `carregarDia` evitando egress repetido do Postgres e aguardar sem fechar o dia `D` até completude real ou teto das `12:00 UTC`

#### Scenario: Fechamento forçado às 12:00 UTC sem reescrita posterior
- **WHEN** o relógio UTC atinge `12:00 UTC` do dia `D+1` sem o quadro PARDIG `23:45Z` e/ou sem todas as 24 rodadas distintas (`00Z..23Z`) de `weathernext_3` do dia `D`
- **THEN** o sistema SHALL fechar os arquivos imutáveis gravando `pardig_completo` e `weathernext_completo` reais (`false` para os incompletos), preservar intacta a saúde de coleta ao vivo de `pardig` e `weathernext_3` em `saude_fontes`, registrar status `parcial` em `arquivamento_r2_historico` com diagnóstico detalhado (`N/24` rodadas e faixas compactas de horas ausentes no WeatherNext 3; `N/96` quadros e último quadro presente no PARDIG), emitir evento `warning` dedicado ao Sentry por fonte incompleta (`fingerprint: ["datalake-r2-fechamento-incompleto", fonte]`) com `extras` estruturados, avançar `ultima_data_arquivada_utc`, `ultimo_quadro_pardig_utc` (`>= D T23:45:00Z`) e `ultimo_init_weathernext_utc` (`>= D T23:00:00Z`) e purgar `D` do buffer após `HTTP 200`

### Requirement: Proteção de retenção de 7 dias sem estouro de memória em caso de falha do R2 privado
O sistema SHALL manter dias pendentes no `buffer_historico_clima_diario` se o upload ao bucket `aresta-clima-historico` falhar, reportando alerta ao Sentry, e caso o total de datas pendentes exceda `7` dias SHALL purgar primeiro os excedentes mais antigos utilizando apenas a listagem leve de `data_utc` (sem carregar payloads JSONB em RAM) emitindo erro crítico ao Sentry.

#### Scenario: Falha transitória do R2 privado dentro da janela de 7 dias
- **WHEN** o `PutObject` de qualquer arquivo diário falha e há até `7` dias pendentes no buffer
- **THEN** o sistema SHALL preservar o registro `data_utc` no Supabase e registrar falha em `saude_fontes` e no Sentry

#### Scenario: Estouro acima de 7 dias pendentes com R2 indisponível
- **WHEN** há mais de `7` dias pendentes no buffer devido a falha prolongada do R2
- **THEN** o sistema SHALL identificar e purgar exclusivamente os dias excedentes mais antigos pela coluna `data_utc` (sem ler os payloads em memória) e enviar evento `error` crítico ao Sentry informando as datas descartadas
