# Design

## Context

A Edge Function `atualizar-dados-dinamicos` consulta `resources.cemaden.gov.br` (`Apache/2.4.10`, HTTP/1.1 sem CDN) a cada 10 minutos (`cicloMinutos: 9`, cron `3-59/10 * * * *`). Veja [proposal.md](./proposal.md) para a motivação completa da issue #41 (`ARESTA-BACKEND-A`).

No estado atual:
- `pluviometros_cemaden.ts` dispara todas as UFs em paralelo (`Promise.all`) com `timeoutMs = 7500`, `maxTentativas = 2` e atraso fixo `300 ms` sem *jitter*, gerando rajadas de `8..27` conexões HTTP/1.1 simultâneas e queimando `~15,3 s` de *wall-clock* quando o host está indisponível.
- `registro_fontes_clima.ts` aplica backoff anti-drift `9 -> 19 -> 39 -> 59 min`; como `9 min < 10 min`, a 1ª falha não pula o tick seguinte, fazendo `CICLOS_MINIMOS_ALERTA_SENTRY_POR_FONTE.cemaden = 2` alertar após apenas `10 min` de indisponibilidade.

## Goals / Non-Goals

**Goals:**
- Proteger `resources.cemaden.gov.br` contra rajadas HTTP/1.1 limitando a concorrência a lotes de `3` UFs por padrão, sem degradação perceptível na latência nominal (`~0,8 s` para 8 UFs).
- Cortar o tempo de *wall-clock* desperdiçado em queda total do host de `~15,3 s` para `~7,5 s` (e de `16` para `3` requisições) via *circuit-breaker* intra-tick.
- Desincronizar retentativas transitórias com *jitter* determinístico/injetável.
- Calibrar o limiar de alerta da fonte `cemaden` no Sentry para `3` ciclos reais consecutivos (~`30 min` em falha total, ~`20 min` em falha parcial), mantendo intacta a observabilidade para quedas reais e a janela de fechamento diário `00:00–00:59 BRT` (`PEA-0015`).
- Manter 100% de cobertura comportamental via testes de fronteira com servidor HTTP local, sem mocks internos nem código morto.

**Non-Goals:**
- Roteamento do CEMADEN via proxy na VM GCP (`gcp/vm-servicos`): não há evidência de bloqueio de IP do Supabase (499/500 ticks retornaram `HTTP 200`), e um proxy intermediário não evitaria quedas do próprio servidor do CEMADEN.
- Alteração da curva global de backoff anti-drift (`9 -> 19 -> 39 -> 59 min`) em `registro_fontes_clima.ts`, que permanece compartilhada pelas 13 fontes.
- Alteração de contratos `aresta_api`, R2 ou migrations SQL.

## Decisions

### 1. Lotes sequenciais de `3` UFs com classificação de erro e *circuit-breaker* intra-tick (`pluviometros_cemaden.ts`)
- **Abordagem escolhida:** extrair um auxiliar de tentativa única (`tentarFetchCemaden`) que diferencia falhas de transporte (`falhaTransporte: true` — timeout, DNS, TCP reset/refused, erro de leitura de corpo) de respostas HTTP de erro (`falhaTransporte: false`, retentável se `status >= 500 || status === 429`). Executar `ufsAlvo` em lotes sequenciais de tamanho `concorrenciaUfs` (padrão `3`):
  1. Na **1ª tentativa do lote**, todas as UFs do lote rodam em paralelo (`Promise.all`).
  2. **Fast-fail intra-lote:** se `lote.length >= 2` e **todas** as UFs do lote falharem com `falhaTransporte === true` (zero respostas HTTP recebidas do host), o *circuit-breaker* dispara imediatamente sem executar a 2ª tentativa nem os lotes seguintes — economizando `~7,5 s` do 2º retry e todos os lotes restantes.
  3. **Retentativas individuais com *jitter*:** caso contrário, apenas as UFs com `retentavel === true` executam `tentativa = 2..maxTentativas`, cada uma aguardando `atrasoRetentativaMs + Math.round(aleatorio() * jitterMaximoMs)` (com `jitterMaximoMs = 250` quando `atrasoRetentativaMs > 0`, e `0` quando `atrasoRetentativaMs === 0` para manter testes determinísticos rápidos).
  4. **Fast-fail entre lotes:** se após as retentativas o lote (`lote.length >= 2`) terminar com `0` sucessos e ainda houver lotes posteriores (ex.: `HTTP 503` persistente em todo o 1º lote), os lotes restantes são abortados imediatamente.
  5. **Diagnóstico explícito:**
     - Se nenhuma UF teve sucesso (`falhasUfDetalhes.length + ufsAbortadas.length === ufsAlvo.length`), lança erro detalhando as UFs falhas e, quando o *circuit-breaker* atuou, as UFs abortadas.
     - Se lotes anteriores tiveram sucesso e um lote posterior disparou o *circuit-breaker*, preserva as leituras coletadas e registra status `parcial` informando a contagem total sem leitura, as UFs abortadas e os motivos das falhas.
- **Alternativas consideradas:**
  - *Pool limitado sem circuit-breaker:* rejeitado porque triplicaria o pior caso de *wall-clock* em queda total (`~15,3 s` → `~46 s` para 8 UFs, ou até `~138 s` com 27 UFs), ameaçando o limite de `90 s` da `GuardaOrcamentoExecucao`.
  - *Abortar após 1ª UF falhar mesmo com `lote.length === 1`:* rejeitado porque quebraria a absorção de oscilações pontuais em ambientes/testes com 1 única UF (que precisam da retentativa transitória).

### 2. Injeção limpa de parâmetros em `OpcoesColetaCemaden`
- Adicionar parâmetros opcionais com valores-padrão de produção em `OpcoesColetaCemaden`:
  - `concorrenciaUfs?: number` (padrão `3`)
  - `timeoutCadastroMs?: number` (padrão `8000`)
  - `timeoutLeituraUfMs?: number` (padrão `7500`)
  - `jitterMaximoMs?: number` (padrão `250`)
  - `aleatorio?: () => number` (padrão `Math.random`)
- Permite testar concorrência máxima simultânea, *timeout* real rápido (ex.: `80 ms`), *jitter* determinístico e *circuit-breaker* usando servidor HTTP real (`node:http`) em poucos milissegundos e sem mocks internos.

### 3. Limiar `cemaden: 3` em `CICLOS_MINIMOS_ALERTA_SENTRY_POR_FONTE` (`saude_fontes.ts`)
- **Abordagem escolhida:** atualizar `cemaden: 2` → `cemaden: 3` em `CICLOS_MINIMOS_ALERTA_SENTRY_POR_FONTE`, mantendo `pardig: 2`, `leitura_altimetria_supabase: 2` e `leitura_malha_viaria_supabase: 2`.
- **Justificativa temporal:** com backoff `9 -> 19 -> 39 -> 59 min` em cron de `10 min`, `3` falhas reais consecutivas equivalem a:
  - Falha total: `T+0`, `T+10 min`, (pula `T+20 min`), `T+30 min` → **`30 min` contínuos**.
  - Falha parcial (sem backoff): `T+0`, `T+10 min`, `T+20 min` → **`20 min` contínuos**.
- **Alternativa considerada:** `cemaden: 4` → rejeitado porque o 4º ciclo ocorreria apenas em `T+70 min`, extrapolando a janela de `1 h` (`00:00–00:59 BRT`) do fechamento diário de `historico_chuva_cemaden.ts`.

## Risks / Trade-offs

- **Risco:** um lote inicial com `3` UFs sofrer falha de transporte pontual simultânea nas 3 conexões durante um pico breve de `8 s` e abortar o tick sem 2ª tentativa → **Mitigação:** o último cache válido de `chuva_24h_por_pico` é preservado no `index.ts`, o 1º backoff (`9 min`) permite nova tentativa já no próximo tick de `10 min`, e só há alerta após `3` ciclos reais (`~30 min`).
- **Risco:** manter `README.md` desatualizado mencionando `2` falhas consecutivas para `cemaden` → **Mitigação:** incluir atualização explícita de `supabase/functions/atualizar-dados-dinamicos/README.md` no plano de tarefas.

## Migration Plan

Deploy padrão via Pull Request na branch `main` (workflow `deploy-functions.yml`), sem migration SQL nem alteração de variáveis de ambiente. Rollback trivial por reversão do commit/PR.
