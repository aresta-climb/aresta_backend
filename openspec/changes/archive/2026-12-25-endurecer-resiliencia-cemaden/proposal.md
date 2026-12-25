# Proposal

## Why

Na madrugada de 24/12/2026 (`04:43–04:53 UTC` / `01:43–01:53 BRT`), o coletor do CEMADEN sofreu timeouts simultâneos nas 8 UFs consultadas em `resources.cemaden.gov.br` (issue #41 / Sentry `ARESTA-BACKEND-A`), recuperando-se sozinho minutos depois sem acionar o batimento de persistência de 6 h. Embora o cache de 24 h de `311_24.json` (PR #42) tenha reduzido drasticamente o ruído (de 63 alertas/semana para 1 em ~500 ticks), restam dois pontos frágeis no cliente e na observabilidade: (1) o disparo irrestrito de todas as UFs em paralelo (`8..27` conexões HTTP/1.1 simultâneas contra `Apache/2.4.10`) com retry fixo de `300 ms` sem jitter desperdiça `~15,3 s` de *wall-clock* em quedas totais do host; e (2) como o 1º backoff exponencial é de `9 min` em um cron de `10 min`, o limiar atual `cemaden: 2` dispara alerta P1 no Sentry após apenas `10 min` contínuos de oscilação noturna do `gov.br`.

> **Governança PEA (Princípio X do `AGENTS.md`):** **Dispensa PEA** — correção técnica de bug de produção (issue #41 / `ARESTA-BACKEND-A`) e endurecimento interno de resiliência e calibragem de observabilidade da Edge Function `atualizar-dados-dinamicos`, sem alteração de contrato público (`aresta_api`), schema SQL ou comportamento de produto.

## What Changes

- **Coleta de leituras por UF em lotes de concorrência limitada com jitter e *circuit-breaker* intra-tick (`pluviometros_cemaden.ts`):**
  - Substituir o disparo simultâneo irrestrito (`Promise.all` de todas as UFs) por lotes sequenciais de até `3` UFs concorrentes (configurável), protegendo o servidor HTTP/1.1 do CEMADEN conforme o catálogo cresce para até 27 UFs.
  - Adicionar *jitter* configurável (padrão `0..250 ms` sobre `300 ms`) no atraso de retentativa tanto do cadastro `311_24.json` quanto das UFs, evitando *thundering herd*.
  - Introduzir *circuit-breaker* intra-tick: quando um lote completo (`>= 2` UFs) falha inteiramente por erro de transporte/timeout na 1ª tentativa (sem nenhuma resposta HTTP do host) ou encerra sem nenhum sucesso após as retentativas, abortar imediatamente os lotes restantes (cortando o tempo desperdiçado em queda total de `~15,3 s` para `~7,5 s` e de `16` para `3` requisições), detalhando no diagnóstico tanto as UFs falhas quanto as abortadas.
- **Calibragem do limiar de alerta do CEMADEN no Sentry (`saude_fontes.ts`):**
  - Elevar `CICLOS_MINIMOS_ALERTA_SENTRY_POR_FONTE.cemaden` de `2` para `3` ciclos consecutivos reais, cobrindo `~30 min` contínuos de indisponibilidade total (`T+0`, `T+10 min`, `T+30 min` considerando o backoff anti-drift `9 -> 19 min`) e `~20 min` em falha parcial, absorvendo manutenções/oscilações breves sem comprometer a janela de `1 h` (`00:00–00:59 BRT`) do fechamento diário (`PEA-0015`) nem silenciar quedas reais.
- **Documentação e suíte de testes TDD:**
  - Atualizar `supabase/functions/atualizar-dados-dinamicos/README.md` e cobrir 100% dos novos comportamentos via testes de fronteira com servidor HTTP local determinístico (`pluviometros_cemaden_test.ts` e `saude_fontes_test.ts`).

## Capabilities

### New Capabilities

- *(Nenhuma nova capacidade introduzida.)*

### Modified Capabilities

- `orquestracao-fontes-climaticas`: endurecer o requisito do coletor CEMADEN com lotes de concorrência limitada (`3` UFs), retentativa com *jitter*, *circuit-breaker* intra-tick em falha total de lote e limiar de `3` ciclos consecutivos degradados para alerta no Sentry.

## Impact

- **Código afetado:**
  - `supabase/functions/atualizar-dados-dinamicos/pluviometros_cemaden.ts` e `pluviometros_cemaden_test.ts`
  - `supabase/functions/atualizar-dados-dinamicos/saude_fontes.ts` e `saude_fontes_test.ts`
  - `supabase/functions/atualizar-dados-dinamicos/README.md`
- **APIs / Contratos / Banco:** nenhum impacto em `aresta_api`, R2 ou migrations SQL.
- **Observabilidade:** redução de ruído de alertas P1 em oscilações curtas (`<= 20–30 min`) do `resources.cemaden.gov.br`, preservando reporte obrigatório no Sentry em quedas persistentes e batimento de `6 h`.
