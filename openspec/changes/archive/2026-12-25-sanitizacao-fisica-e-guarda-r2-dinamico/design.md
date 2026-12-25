# Design

## Context

Veja `proposal.md` para a motivação (ruído `-0,02 mm/h` do `open_meteo_ecmwf_aifs` gerando `chuva_min_mm = -0,12` em `v1/indice.binarypb`).

Atualmente no `aresta_backend`:
- Os coletores (`coletor_previsao_open_meteo.ts`, `coletor_previsao_met_norway.ts`) entregam `SeriePrevisaoHistoricoR2` com valores finitos sem filtragem de faixa física.
- Em `index.ts`, a mesma `serie` é entregue bruta para `rodadasColetadasHoje` (buffer do Data Lake privado) e copiada via `recortarSerieParaPublicacaoPublica(serie)` para `estado_orquestrador_clima.estado_picos`.
- Em `montador_dinamico_protobuf.ts`, `calcularResumoDiasPrevisao` e `montarPrevisaoPicoDetalhadaBinario` serializam os dados diretamente para Protobuf sem validar as invariantes exigidas por `DecodificadorIndiceDinamico` no `aresta_app`.

## Goals / Non-Goals

**Goals:**
- Garantir que nenhum valor fisicamente inválido (ruído negativo ou sentinela absurda) vaze em `v1/indice.{binarypb,yaml}` ou `v1/picos/{pico_id}/previsao.{binarypb,yaml}`.
- Preservar os dados 100% brutos no Data Lake histórico privado (`aresta-clima-historico`).
- Distinguir ruído numérico pequeno (*clamp* limpo para `+0` / borda válida) de valores grosseiramente inválidos (ausência explícita `null`/`NaN` ou `-1` + `warning` deduplicado ao Sentry).
- Espelhar no backend a guarda Fail-Fast de contrato do cliente móvel antes de qualquer `PutObject` no R2 público.
- Curar imediatamente dados já persistidos em `estado_orquestrador_clima.estado_picos` sem migração manual.

**Non-Goals:**
- Alterar o contrato `dinamico.proto` ou `clima_dinamico.yaml` em `aresta_api`.
- Alterar o conteúdo bruto arquivado no Data Lake privado (`aresta-clima-historico`) ou o coletor `weathernext_3`.
- Introduzir degradação silenciosa ou fabricação de zeros para sentinelas de erro.

## Decisions

### 1. Módulo puro `sanitizador_fisico_previsao.ts` na fronteira pública
Separar toda a lógica de faixas físicas em um módulo puro dedicado (`sanitizador_fisico_previsao.ts` + `sanitizador_fisico_previsao_test.ts`) consumido por `montador_dinamico_protobuf.ts`:

| Variável | Faixa válida | Ruído pequeno (clamp) | Grosseiro (`null`/`NaN` ou `-1` + alerta) |
|---|---|---|---|
| `chuva_mm` | `[0, +∞)` | `[-0.5, 0)` → `0` | `< -0.5` |
| `vento_kmh`, `rajada_kmh` | `[0, +∞)` | `[-1.0, 0)` → `0` | `< -1.0` |
| `radiacao_solar_wm2` | `[0, +∞)` | `[-5.0, 0)` → `0` | `< -5.0` |
| `indice_uv`, `indice_uv_ceu_limpo` | `[0, +∞)` | `[-0.5, 0)` → `0` | `< -0.5` |
| `umidade_pct`, `prob_chuva_pct`, `neblina_pct` | `[0, 100]` | `[-2.0, 0)` → `0`; `(100, 102]` → `100` | `< -2.0` ou `> 102` |
| `vento_dir_graus` | `[0, 360]` | Normaliza `((v % 360) + 360) % 360` em `[-360, 720]` (preservando `360`) | `< -360` ou `> 720` |
| `codigo_wmo` | `-1` ou `0..99` | Inteiro em `0..99` (e `-1` já é ausência) | Fora de `-1` e `0..99` → `-1` |
| `temp_c`, `ponto_orvalho_c` | Qualquer finito | Sem clamp (negativos são válidos) | Não finito → `null`/`NaN` |

- **Alternativa descartada:** sanitizar nos coletores (`coletor_previsao_open_meteo.ts` / `met_norway.ts`). Descartada porque alteraria os dados brutos do Data Lake privado e ainda exigiria sanitização no montador para curar o estado já persistido em `estado_picos`.
- **Observabilidade pura:** o sanitizador aceita um acumulador opcional `anomalias` (`AnomaliaFisicaPrevisao[]`, agregada por `(fonteId, variavel)` com contagem, menor/maior valor observado e amostra de picos) para que `index.ts` reporte ao Sentry via `relatarErroSentry` (`nivel: "warning"`, `fingerprint: ["clima-anomalia-fisica-fonte", fonteId, variavel]`), mantendo o montador livre de I/O.

### 2. Módulo puro `validador_contrato_dinamico.ts` como guarda pré-publicação R2
Criar `validador_contrato_dinamico.ts` (`validarIndiceDinamicoParaPublicacao` e `validarPrevisaoPicoParaPublicacao`, com `_test.ts` 1:1) espelhando as invariantes de `DecodificadorIndiceDinamico` do `aresta_app`:
- Chamado no final de `montarIndiceDinamicoCompleto` e `montarPrevisaoPicoDetalhadaBinario` **antes** da serialização/retorno dos bytes para `PutObject`.
- Em `index.ts`, caso a montagem/validação de `PrevisaoPicoDetalhada` de um pico lance erro, o erro é capturado no laço do pico, reportado imediatamente via `relatarErroSentry` (`nivel: "error"`, `fingerprint: ["publicacao-r2-contrato-previsao-invalido", pico.id]`) e contabilizado em `falhasPublicacaoPrevisao`, preservando o artefato anterior no R2.
- Caso `montarIndiceDinamicoCompleto` lance erro na guarda de contrato, o `catch` do bloco R2 registra falha em `publicacao_r2_dinamico` e reporta ao Sentry via `relatarErroSentry` sem sobrescrever `v1/indice.binarypb` no R2.

### 3. Limpeza de fixtures de testes existentes (Regra do Escoteiro)
Fixtures antigas em `montador_dinamico_protobuf_test.ts` e `index_test.ts` que usavam checksums curtos fictícios (como `"abc123sha"`) serão atualizadas para SHA-256 hexadecimais reais de 64 caracteres compatíveis com o contrato.

## Risks / Trade-offs

- **Limiares de ruído vs. sentinela real** → Os limiares (`-0.5 mm`, `-1 km/h`, `-5 W/m²`, `2%` em percentuais) cobrem confortavelmente ruídos de ponto flutuante e desagregação de modelos de IA (`-0.02 mm`) mantendo folga enorme para detectar sentinelas clássicas (`-99`, `-999`, `-9999`, `999`).
- **Erro em previsão de 1 pico bloqueando apenas aquele pico** → No `index.ts`, envolver `montarPrevisaoPicoDetalhadaBinario` dentro do `try/catch` do pico (com reporte imediato ao Sentry) garante que um pico com contrato corrompido não derrube a publicação dos demais 31 picos nem do `v1/indice.binarypb`.
- **Autocura de `previsao.binarypb` já publicados** → `v1/indice.binarypb` cura no 1º tick pós-deploy; os 4 `previsao.binarypb` com `-0.02` já gravados no R2 serão republicados automaticamente assim que o próximo ciclo Open-Meteo (~10–20 min) atualizar os picos, gerando novo SHA-256 saneado.
