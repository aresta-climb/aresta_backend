# Spec Delta

## ADDED Requirements

### Requirement: Fechamento diário de chuva medida por pluviômetro
O coletor de clima SHALL registrar em `historico_chuva_picos` um único registro diário por pico, derivado exclusivamente do acumulado de 24 h (`acc24hr`) do pluviômetro CEMADEN cadastrado mais próximo a até `~12 km`, sem jamais converter dias não medidos em `0 mm`.

#### Scenario: Primeira execução após a meia-noite com leitura válida
- **WHEN** o coletor executa com hora civil local `0` (`America/Sao_Paulo`) e a estação associada ao pico possui leitura de até 75 min com `acc24hr` numérico
- **THEN** o sistema SHALL gravar para o dia civil anterior um registro `medido` com `mm`, `estacao_id`, `estacao_nome`, `distancia_km` e `leitura_em`

#### Scenario: Pico sem pluviômetro cadastrado no raio
- **WHEN** não existe estação CEMADEN cadastrada a até `~12 km` do pico
- **THEN** o sistema SHALL gravar o dia como `sem_pluviometro`, sem `mm`

#### Scenario: Estação sem leitura válida até o fim da janela
- **WHEN** o coletor executa fora da janela da meia-noite e o dia anterior ainda não possui registro para o pico
- **THEN** o sistema SHALL gravar o dia como `sem_medicao`, preservando a estação associada quando conhecida e sem `mm`

#### Scenario: Reexecução no mesmo dia
- **WHEN** o coletor tenta registrar novamente um dia já registrado para o pico
- **THEN** a RPC `registrar_historico_chuva_picos` SHALL manter o primeiro registro inalterado

### Requirement: Tabela de histórico com leitura pública e escrita restrita
A migration SHALL criar `historico_chuva_picos` com chave `(pico_id, data)`, restrições de `status` e de `mm` obrigatório somente quando `medido`, leitura para `anon` e `authenticated`, escrita apenas via RPC executável por `service_role` e poda de registros com mais de 90 dias.

#### Scenario: Cliente anônimo consulta o histórico
- **WHEN** um cliente `anon` consulta `historico_chuva_picos`
- **THEN** o PostgREST SHALL retornar os registros e recusar qualquer escrita direta

### Requirement: Acumulado de 24 h e picos sob radar no estado de clima
O snapshot de clima SHALL publicar `chuva_24h_por_pico` (status `medido`, `sem_medicao` ou `sem_pluviometro`) e `picos_sob_radar` com os picos dentro de alguma célula de chuva ativa.

#### Scenario: Coleta CEMADEN indisponível
- **WHEN** a coleta de pluviômetros CEMADEN falha integralmente
- **THEN** o sistema SHALL publicar `sem_medicao` para todos os picos, registrar a falha em `saude_fontes` e não classificar nenhum pico como `sem_pluviometro`

### Requirement: Campos legados preenchidos somente com dados observados
Durante a Etapa 1 da PEA-0015, `chuva_por_pico` SHALL conter apenas registros `medido` com `mm > 0` dos últimos 5 dias de `historico_chuva_picos`, e os campos `vento_*` SHALL espelhar o deslocamento medido nas bolhas de chuva e valer `0` nas bolhas de incêndio.

#### Scenario: Dia sem medição no histórico
- **WHEN** um dia dos últimos 5 está registrado como `sem_medicao` ou `sem_pluviometro`
- **THEN** esse dia SHALL ser omitido de `chuva_por_pico`

### Requirement: Pipeline de clima sem Open-Meteo
A Edge Function SHALL operar sem nenhuma requisição ao Open-Meteo, preenchendo chuva apenas com radar e pluviômetros e publicando fumaça de incêndio sem direção de vento.

#### Scenario: Região fora da cobertura do radar
- **WHEN** um ponto da grade está fora da cobertura do radar
- **THEN** o campo de chuva SHALL usar apenas a interpolação dos pluviômetros, sem estimativa de modelo
