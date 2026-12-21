# Design: Remoção Definitiva de `estado_clima_picos` (`PEA-0017` Fase 2)

## Context

Com a entrega de `dinamico.arestaclimb.com/v1/indice.binarypb` e a migração completa do `aresta_app` para o R2 público (verificada pelo teste arquitetural `campos_clima_depreciados_test.dart`), a tabela `public.estado_clima_picos` e a RPC `public.rotacionar_estado_clima_picos` não possuem mais consumidores.

## Decisions

1. **Migração SQL idempotente (`20261221010000_remover_tabela_estado_clima_picos.sql`):** executa `DROP FUNCTION IF EXISTS` para todas as assinaturas históricas de `public.rotacionar_estado_clima_picos` e `DROP TABLE IF EXISTS public.estado_clima_picos;`, mantendo intactas `historico_chuva_picos`, `snapshots_altimetria_picos`, `snapshots_malha_viaria_picos`, `estado_orquestrador_clima`, `buffer_historico_clima_diario` e `cache_cadastro_cemaden`.
2. **Corte limpo (Princípio VIII):** remove integralmente `lerSaudeFontesAnteriorSupabase`, `projetarChuvaPorPicoLegada`, `ROTA_ROTACIONAR_ESTADO_CLIMA_PICOS`, `ROTA_CONSULTAR_ESTADO_CLIMA_PICOS` e os campos depreciados `vento_rumo_graus`/`vento_kmh` em `BolhaChuvaJson` e `BolhaIncendioJson`.
3. **Contagem de `picos_com_chuva_recente`:** substitui `Object.keys(projetarChuvaPorPicoLegada(...)).length` por `contarPicosComChuvaRecente(historicoRecente, dataLocalHoje)` em `historico_chuva_cemaden.ts`, preservando a métrica diagnóstica de `RespostaSincronizarClimaPicos` sem depender do tipo depreciado `EventoChuvaJson`.

## Risks / Trade-offs

- **Builds antigos de teste:** explicitamente autorizado pelo usuário encerrar compatibilidade com builds internos pré-PEA-0017 que ainda liam `estado_clima_picos`.
