# Delta Spec: publicacao-dados-dinamicos-r2

## REMOVED Requirements

### Requirement: Convivência temporária autorizada com estado_clima_picos e preservação da PEA-0015
**Reason**: Fase 2 da `PEA-0017` e Etapa 2 da `PEA-0015` — o aplicativo já consome exclusivamente `dinamico.arestaclimb.com/v1/indice.binarypb` e a tabela `estado_clima_picos` foi removida do banco e do contrato `aresta_api`.
**Migration**: Clientes devem consumir exclusivamente `v1/indice.binarypb` e `v1/picos/{pico_id}/previsao.binarypb` em `dinamico.arestaclimb.com`, mantendo `historico_chuva_picos`, `snapshots_altimetria_picos` e `snapshots_malha_viaria_picos` no Supabase.

## ADDED Requirements

### Requirement: Publicação exclusiva via R2 para estado dinâmico preservando tabelas auxiliares da PEA-0015
O sistema SHALL publicar o estado climático ao vivo exclusivamente em `dinamico.arestaclimb.com` (`v1/indice.binarypb` e espelho `v1/indice.yaml`) sem invocar `rotacionar_estado_clima_picos` ou manter a tabela `estado_clima_picos`, preservando integralmente `historico_chuva_picos`, `snapshots_altimetria_picos` e `snapshots_malha_viaria_picos`.

#### Scenario: Tick concluído sem escrita em estado_clima_picos
- **WHEN** um tick completa a coleta de tempo real e previsões
- **THEN** o sistema SHALL publicar `v1/indice.binarypb` e `v1/indice.yaml` no R2, atualizar `estado_orquestrador_clima` e `historico_chuva_picos` (quando na janela), e SHALL NOT realizar chamadas para `estado_clima_picos` ou `rotacionar_estado_clima_picos`
