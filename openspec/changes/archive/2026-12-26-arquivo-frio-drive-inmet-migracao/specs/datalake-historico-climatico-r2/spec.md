## ADDED Requirements

### Requirement: Camada permanente de metadados e índices frios sob v2/meta protegida contra expurgo
O sistema SHALL manter sob `v2/meta/` no bucket privado `aresta-clima-historico` o catálogo leve de índices frios (`v2/meta/indices_frio/ano=AAAA/mes=MM/indice_AAAA-MM-DD.json` seguindo `IndiceTarArquivoFrio`) e o estado de controle (`v2/meta/estado_arquivamento_frio.json` seguindo `EstadoArquivamentoFrioR2`), sempre excluídos do empacotamento e do expurgo da janela quente de 14 dias.

#### Scenario: Preservação permanente de v2/meta durante arquivamento D-14 e sincronização INMET
- **WHEN** o arquivador D-14 ou o sincronizador INMET lê e atualiza `v2/meta/estado_arquivamento_frio.json` e publica `v2/meta/indices_frio/ano=AAAA/mes=MM/indice_AAAA-MM-DD.json`
- **THEN** nenhum objeto sob `v2/meta/` SHALL ser incluído nos pacotes `.tar` nem excluído pela rotina de expurgo de 14 dias, e cada rotina SHALL preservar intactos os campos de controle mantidos pela outra rotina em `estado_arquivamento_frio.json`
