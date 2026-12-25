# Design

## Context

Veja [proposal.md](proposal.md) para a motivação e contexto originados da investigação da Issue #65 (`ARESTA-BACKEND-K`). Os módulos afetados residem em `supabase/functions/atualizar-dados-dinamicos/`:

- `arquivador_datalake_r2.ts`: fechamento diário imutável (`08:00`–`12:00 UTC` de `D+1`) no bucket R2 privado `aresta-clima-historico`.
- `saude_fontes.ts`: consolidação de saúde por subfonte e envio deduplicado de transições ao Sentry (`CICLOS_MINIMOS_ALERTA_SENTRY_POR_FONTE`).
- `coletor_previsao_weathernext.ts`: coleta incremental em 2 passos no BigQuery com detecção de lacunas permanentes.

## Goals / Non-Goals

**Goals:**
- Tornar todo alerta de fechamento incompleto do Data Lake autossuficiente para diagnóstico humano e automatizado (contagem real, faixas compactas de horas ausentes e `extras` estruturados no Sentry).
- Garantir observabilidade simétrica no Sentry para fechamentos incompletos tanto de `weathernext_3` quanto de `pardig`, eliminando o silenciamento atual de `pardig_completo=false` e desacoplando integridade do fechamento de `D` da saúde da coleta ao vivo de `D+1`.
- Proteger as 4 rodadas principais de 15 dias (`00/06/12/18Z`) do WeatherNext 3 contra pulo prematuro quando a rodada intermediária seguinte (`+1h`) ficar pronta antes de um atraso moderado do ciclo principal.
- Manter 100% de cobertura comportamental via TDD sem adicionar ramificações mortas nem alterar contratos em `aresta_api`.

**Non-Goals:**
- Alterar o contrato OpenAPI/R2 (`versao_schema: 1`), o critério booleano de `pardig_completo` (quadro `23:45Z`) ou `weathernext_completo` (`24` rodadas distintas `00Z..23Z`).
- Implementar coleta fora de ordem no WeatherNext 3 (o cursor único `ultimo_init_weathernext_utc` permanece inalterado).

## Decisions

### 1. Diagnóstico compacto de lacunas em `arquivador_datalake_r2.ts`
- **WeatherNext 3:** substituir `contarRodadasWeatherNextDistintas` por `diagnosticarRodadasWeatherNext(dia, dataUtc)` retornando `{ presentes, ausentes, resumoAusentes }`, onde `ausentes` lista cada hora ausente (`"00Z".."23Z"`) e `resumoAusentes` agrupa sequências contíguas (ex.: `"00Z-03Z"` ou `"06Z, 14Z"`). Isso mantém o título do evento curto mesmo em `0/24` (`"00Z-23Z"`) enquanto `extras.horas_ausentes` entrega o array completo para análise programática.
- **PARDIG:** adicionar `diagnosticarQuadrosPardig(dia, dataUtc)` retornando `{ completo, presentes, ultimoQuadroUtc }` (comparado contra `QUADROS_DIARIOS_PARDIG_ESPERADOS = 96`), exibindo no texto `(N/96 quadros; último: HH:MMZ)` ou `(0/96 quadros; último: nenhum)`.

### 2. Separação de papéis no fechamento incompleto (Opção B) e limiar de ciclos em `saude_fontes.ts`
- **Decisão:** no fechamento forçado às `12:00 UTC` com incompletude, `arquivador_datalake_r2.ts` emite diretamente `relatarErroSentry` (`nivel: "warning"`, `fingerprint: ["datalake-r2-fechamento-incompleto", "pardig" | "weathernext_3"]`, `tags: { fonte, origem: "arquivador_datalake_r2", data_utc }`, `extras` estruturados) e registra `parcial` apenas em `arquivamento_r2_historico` (juntando os diagnósticos do tick), sem tocar em `saude.registrarParcial("pardig" | "weathernext_3", ...)`.
- **Alternativa descartada (Opção A):** manter `registrarParcial` em `pardig`/`weathernext_3` continuava poluindo `saude_fontes` no índice público (`dinamico.arestaclimb.com/v1/indice.yaml`) como se a coleta ao vivo estivesse degradada.
- **Deduplicação com `reportarTransicoesSaudeSentry`:** adicionar `weathernext_3: 2` e `arquivamento_r2_historico: 2` em `CICLOS_MINIMOS_ALERTA_SENTRY_POR_FONTE`. Assim:
  - Fechamento incompleto (1 tick às `12:03Z`) envia exatamente **1 evento** dedicado (pelo arquivador), sem disparo duplo via `saude-fonte` de `arquivamento_r2_historico`.
  - Alertas diretos já emitidos por `coletor_previsao_weathernext.ts` (`weathernext-lacuna-permanente`, `weathernext-celula-faltante`) e `arquivador_datalake_r2.ts` (`datalake-r2-falha-upload`) deixam de duplicar um evento genérico de `saude-fonte` no 1º tick.
  - Quedas persistentes (BigQuery/credenciais ou RPC `acumular_buffer_historico_clima_diario`) continuam alertando em 10 minutos (2º tick consecutivo, já que o 1º backoff é de `9 min`).

### 3. Piso de `4 h` para pular rodadas principais do WeatherNext 3
- **Decisão:** definir `LIMITE_RODADA_POSTERIOR_PRINCIPAL_MS = 4 * UMA_HORA_MS` em `coletor_previsao_weathernext.ts` e avaliar:
  ```ts
  const posteriorMadura =
    agoraMs - (primeiraPosterior.initMs + janelaPosterior) >
      LIMITE_RODADA_POSTERIOR_MS &&
    (!ehRodadaPrincipalWeatherNext(proximoDate) ||
      agoraMs - (proximoMs + janelaMinimaMs) >
        LIMITE_RODADA_POSTERIOR_PRINCIPAL_MS);
  ```
- **Racional:** mantém a regra de `2 h` sobre a posterior inalterada para rodadas intermediárias (`48 h`), exige simultaneamente que a posterior esteja madura `> 2 h` (evitando pular intermediárias adjacentes recém-abertas) **e** garante pelo menos `4 h` completos de espera após a abertura oficial (`7h55`) de qualquer rodada principal (`00/06/12/18Z`). Para a última principal do dia (`18:00Z`), o limite cai em `D+1 05:55Z`, preservando folga de `> 2 h` antes da abertura da janela de fechamento (`08:00 UTC`).

## Risks / Trade-offs

- **[Queda real de credencial WeatherNext 3 ou falha na RPC de buffer passa a alertar no 2º tick (+10 min)]** → Aceitável e já adotado em `cemaden`, `pardig` e leituras Supabase; falhas de upload R2 e fechamentos incompletos continuam alertando imediatamente no 1º tick via chamada direta ao Sentry.
- **[Se uma rodada principal WeatherNext 3 realmente nunca for publicada pelo Google, atrasa em até +1h45 a coleta das intermediárias seguintes]** → Mitigado pelo lote de `2` rodadas por tick (recupera `4` rodadas em `20 min`) e pelo limite ainda encerrar antes das `06:00 UTC` mesmo para `18Z`.
