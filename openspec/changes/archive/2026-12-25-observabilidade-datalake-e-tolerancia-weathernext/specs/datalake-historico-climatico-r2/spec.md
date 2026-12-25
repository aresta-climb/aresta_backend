# Spec Delta — datalake-historico-climatico-r2

## MODIFIED Requirements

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
