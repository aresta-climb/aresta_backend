# Design: Histórico de Chuva Observada e Remoção do Open-Meteo

## Contexto

O coletor `sincronizar-clima-picos` roda a cada 30 min via `pg_cron`. Ele já coleta pluviômetros CEMADEN (leituras de 10 min, `acc1hr`, `acc24hr`), o quadro mais recente do radar RainViewer (`z=7`) e focos de incêndio (FIRMS/INPE), rotacionando o snapshot `estado_clima_picos` em dois slots. O contrato da Etapa 1 da PEA-0015 está em `aresta_api/openapi/clima.yaml` `1.1.0`.

## Decisões

### 1. Fechamento diário pelo `acc24hr` à meia-noite
O CEMADEN expõe apenas o acumulado móvel de 24 h. Somar as leituras de 10 min a cada execução de 30 min veria só 1 de 3 leituras, subestimando o total. Portanto, na primeira execução com hora civil local `0` (`America/Sao_Paulo`), o `acc24hr` da estação associada (leitura de até 75 min) é gravado como total do dia anterior, com `leitura_em` registrando o instante exato (deslocamento máximo de 1 h, transparente na proveniência).

- Estação associada: a estação **cadastrada** (status ativo no cadastro JSONP) mais próxima a até `0,11°` (`~12 km`), mesmo raio usado hoje.
- Na janela: grava `medido` (leitura válida com `acc24hr` numérico) e `sem_pluviometro` (sem estação cadastrada no raio). Picos com estação sem leitura válida aguardam a próxima execução da janela.
- Fora da janela: lê os registros do dia anterior e grava `sem_medicao` para os picos ainda ausentes (ou `sem_pluviometro` quando não houver estação no raio).
- A RPC insere com `ON CONFLICT DO NOTHING`: o primeiro registro do dia prevalece, tornando reexecuções idempotentes.
- Se a coleta CEMADEN falhar por completo, nenhum pico é classificado como `sem_pluviometro` (o cadastro é desconhecido); a falha é registrada em `saude_fontes` e o dia acaba como `sem_medicao` após a janela.

### 2. `chuva_24h_por_pico` e `picos_sob_radar`
- `chuva_24h_por_pico[pico]`: `medido` com `acc24hr` da estação associada; `sem_medicao` quando a estação existe mas sem leitura válida (ou quando a coleta CEMADEN falhou); `sem_pluviometro` sem estação no raio.
- `picos_sob_radar`: picos cuja coordenada está dentro do `contorno_externo` de alguma bolha de chuva ativa.

### 3. Campos legados da Etapa 1 (exceção autorizada)
- `chuva_por_pico`: projeção dos registros `medido` com `mm > 0` dos últimos 5 dias de `historico_chuva_picos` (lidos uma vez por execução com `data >= hoje - 5`). Dias sem medição são omitidos.
- `vento_rumo_graus` / `vento_kmh` em `BolhaChuvaJson`: espelham `deslocamento_*`. Em `BolhaIncendioJson`: sempre `0`.

### 4. Deslocamento por correlação entre quadros do radar
- O catálogo `weather-maps.json` expõe `radar.past` com quadros de 10 min. Usa-se o último (`t`) e o antepenúltimo (`t - 20 min`); o intervalo real vem dos campos `time`.
- O quadro anterior é baixado nas mesmas tiles `z=7` e amostrado na mesma grade fina da região (radar puro, sem pluviômetros, para não contaminar a correlação).
- Para cada bolha, a máscara são os pontos da grade dentro do contorno. Busca-se o deslocamento inteiro `(dr, dc)` que maximiza a correlação normalizada entre o campo atual na máscara e o campo anterior deslocado, limitado a `~40 km` (≈ 120 km/h). O pico é refinado por interpolação parabólica em cada eixo.
- Resultado `indisponivel` (deslocamento `0`) quando: quadro anterior ausente, máscara com menos de 4 pontos chuvosos, correlação máxima abaixo de `0,5` ou pico na borda da janela de busca.
- Rumo em graus a partir do norte, no sentido para onde a célula se move.

### 5. Remoção do Open-Meteo
- `cliente_open_meteo.ts` e testes são removidos; `URL_OPEN_METEO_FORECAST` sai de `tipos_clima.ts`.
- O campo fino passa a ser `max(radar coberto, IDW dos pluviômetros)`; sem radar na região, apenas pluviômetros.
- Incêndios deixam de consultar condições atuais; a supressão sob chuva continua usando as bolhas observadas.

## Riscos e mitigação
- **CPU da Edge Function** ao decodificar um quadro adicional: tiles já cacheadas por região; correlação apenas nas bolhas sobre a grade existente (≤ 136×136). Medir tempo em produção antes de considerar estável.
- **Limites do RainViewer**: dobra o número de tiles `z=7`; confirmar termos antes da implantação.
- **Janela da meia-noite**: falhas recorrentes entre `00:00` e `01:00` geram `sem_medicao`, visíveis via `historico_cemaden` no Sentry.
