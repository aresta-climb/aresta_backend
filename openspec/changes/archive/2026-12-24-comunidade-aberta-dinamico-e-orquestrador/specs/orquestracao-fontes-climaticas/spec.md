# orquestracao-fontes-climaticas — Delta PEA-0037

## ADDED Requirements

### Requirement: Orquestrador Dinâmico Unificado `atualizar-dados-dinamicos` e Fila de Picos Comunitários
O sistema SHALL renomear em corte limpo a Edge Function, `supabase/config.toml` e o `pg_cron` (`3-59/10 * * * *`) de `sincronizar-clima-picos` para `atualizar-dados-dinamicos` (removendo a função antiga de forma idempotente no deploy), processando até `50` picos de `public.picos_comunidade_pendentes` antes das coletas climáticas pesadas sob `GuardaOrcamentoExecucao` e limpando a fila apenas pós-commit (`marcado_em <= marcado_em_lido`).

#### Scenario: Processamento de picos comunitários pendentes e limpeza condicional anti-corrida pós-commit
- **WHEN** existem picos em `public.picos_comunidade_pendentes` no início do tick e o índice R2 + estado do orquestrador são persistidos com sucesso
- **THEN** o orquestrador SHALL processar o lote comunitário antes das fontes pesadas, reportar as métricas `comunidade_*` e `licenca_dinamico_publicada` na resposta JSON e remover da fila apenas linhas processadas sem erro com `marcado_em <= marcado_em_lido`

#### Scenario: Falha ao publicar índice ou salvar estado preserva pendências na fila comunitária
- **WHEN** a publicação de `v1/indice.binarypb` ou `salvarEstadoOrquestradorSupabase` falha após processar um pico comunitário
- **THEN** o orquestrador SHALL NOT remover nenhum registro de `public.picos_comunidade_pendentes`, garantindo reprocessamento seguro no próximo ciclo
