# arquivo-frio-datalake-drive Specification

## Purpose

Implementa a camada fria do Data Lake climático `v2` no Google Drive (`PEA-0040`), compreendendo empacotamento `.tar` POSIX `ustar` determinístico e indexável por byte (`IndiceTarArquivoFrio` para leitura HTTP `Range` pela `PEA-0044`), drenagem diária D-14 com retomada anti-sobrescrita e validação estrita `SHA-256`, sincronização diária (`HEAD` 24h) dos históricos oficiais do INMET com verificação de integridade ZIP/EOCD, migração *one-off* auditável `v1 -> v2` (com backup `backup_v1/` e preservação de arquivos `v2/` nativos) e utilitário de configuração OAuth 2.0 `drive.file`.

## Requirements

### Requirement: Empacotador POSIX ustar determinístico indexável por byte para leitura HTTP Range
O sistema SHALL empacotar micro-arquivos `.json.gz` em `.tar` POSIX.1-1988 (`ustar`, blocos `512 B`, terminação `1.024 B`, sem dupla compressão) ordenados por caminho usando a chave R2 completa (`v2/...`), rejeitando duplicatas/caminhos inseguros, suportando `> 100 B` via `prefix` e emitindo `EntradaTarArquivoFrio` com `offset_dados` exato para leitura HTTP `Range`.

#### Scenario: Empacotamento determinístico com chave R2 completa, prefixo ustar e leitura HTTP Range
- **WHEN** `empacotarTarUstar` recebe micro-arquivos `.json.gz` com suas chaves R2 completas `v2/...` (incluindo caminhos acima de `100 bytes` UTF-8) em ordem arbitrária
- **THEN** o empacotador SHALL ordenar as entradas lexicograficamente por `caminho`, SHALL produzir um `.tar` POSIX `ustar` determinístico com `sha256` reprodutível e checksums octais válidos, SHALL registrar `EntradaTarArquivoFrio.caminho` com a chave R2 completa e `offset_dados` apontando exatamente para o primeiro byte de dados após o cabeçalho de `512 bytes`, e um leitor realizando fatia por byte (`Range: bytes=offset-(offset+tamanho-1)`) SHALL descomprimir diretamente o `.json.gz` original byte a byte

#### Scenario: Rejeição Fail-Fast de caminhos inseguros, duplicados ou fora dos limites POSIX ustar
- **WHEN** uma entrada possui caminho vazio, duplicado, absoluto (`/...`), com travessia (`..`), caractere NUL ou superior ao limite `prefix (155 B) + name (100 B)`
- **THEN** `empacotarTarUstar` SHALL lançar erro explícito imediatamente sem gerar arquivo parcial ou corrompido

### Requirement: Cliente R2 S3 de Data Lake e Cliente Google Drive OAuth 2.0 com validação Fail-Fast de SHA-256
O sistema SHALL prover `ClienteR2DataLakeSigV4` (`ListObjectsV2` paginado, `GetObject`, `PutObject`, `DeleteObject`) e `ClienteGoogleDriveOAuth` (`refresh_token` `drive.file`, `trashed = false` + `mimeType`, Fail-Fast em duplicatas ativas, *resumable upload* `308 -> 200` com `redirect: "manual"`, `PATCH` sem `parents` e validação `sha256Checksum`), ambos com Fakes testados.

#### Scenario: Listagem S3 paginada acima de 1.000 chaves com escape RFC 3986 e decodificação XML
- **WHEN** `listarObjetos` consulta um prefixo `v2/` contendo múltiplas páginas no R2 Privado (incluindo caracteres `=` na partição Hive e entidades XML)
- **THEN** o cliente SHALL assinar `CanonicalQueryString` ordenada em RFC 3986, SHALL drenar todas as páginas via `NextContinuationToken` até `IsTruncated = false`, e SHALL retornar 100% das chaves sem truncamento

#### Scenario: Upload resumable idempotente no Google Drive respeitando lixeira, duplicatas, PATCH sem parents e Fail-Fast de SHA-256
- **WHEN** `enviarArquivoResumable` envia um arquivo para uma pasta do Google Drive (ignorando itens com `trashed = true`, falhando em duplicatas ativas homônimas, recebendo `308 Resume Incomplete` em múltiplos chunks ou `sha256Checksum` ausente/divergente)
- **THEN** SHALL filtrar `trashed = false` e `mimeType` explícito em todas as consultas `files.list`, SHALL reutilizar sem duplicar quando o único item ativo tiver `sha256Checksum === sha256Esperado`, SHALL atualizar *in-place* via `PATCH` sem campo `parents` quando o hash divergir, SHALL usar `redirect: "manual"` nos chunks `308 -> 200`, e SHALL lançar erro Fail-Fast (sem vazar segredos OAuth) se houver duplicatas ativas ou se `sha256Checksum` vier ausente/divergente

### Requirement: Backup diário D-2 e expurgo D-14 do R2 Privado para o Google Drive com índice duplo e proteção anti-deleção
O sistema SHALL executar diariamente (`06:00 UTC`, `concurrency: datalake-arquivo-frio-meta`) duas janelas sobre `v2/` (preservando `v2/meta/`): backup no Google Drive em `<= hoje - 2 dias` (`.tar` sem pacotes vazios + `IndiceTarArquivoFrio` duplo, mantendo o R2 intacto por 14 dias) e expurgo no R2 em `<= hoje - 14 dias` somente após validar no Drive `trashed = false` e `sha256Checksum` cobrindo 100% das chaves do dia.

#### Scenario: Backup em D-2 preservando janela quente de 14 dias e expurgo em D-14 após confirmação no Drive
- **WHEN** o bucket privado contém micro-arquivos de um dia maduro (`<= hoje - 14 dias`, podendo ter apenas `previsoes` e `observacoes` sem `calibracao`), um dia fechado recente (`hoje - 13 dias <= data_utc <= hoje - 2 dias`), um dia ainda aberto (`D-1` ou `D-0`) e arquivos em `v2/meta/`
- **THEN** o arquivador SHALL ignorar dias `> hoje - 2 dias`, SHALL empacotar em `.tar` (omitindo pacotes vazios) e gravar o `IndiceTarArquivoFrio` duplo para dias `<= hoje - 2 dias` sem índice prévio (preservando os micro-arquivos no R2 para dias `> hoje - 14 dias` e pulando-os sem re-upload em execuções subsequentes), e SHALL remover os micro-arquivos brutos no R2 apenas para dias `<= hoje - 14 dias` após validar `sha256Checksum` ativo no Drive (sempre mantendo `v2/meta/` intacto)

#### Scenario: Expurgo D-14 pós-backup D-2 ou retomada após falha parcial de DeleteObject jamais sobrescreve .tar completo no Drive
- **WHEN** um dia maduro (`<= hoje - 14 dias`) já possui `v2/meta/indices_frio/ano=AAAA/mes=MM/indice_{data}.json` no R2 (gravado anteriormente em `D-2` ou numa execução com falha parcial de `DeleteObject`) e ainda restam micro-arquivos brutos daquele dia no R2
- **THEN** antes de empacotar, o arquivador SHALL verificar no Drive que todos os `.tar` e o `indice_{data}.json` do índice existem ativos (`trashed = false`) com `sha256Checksum` idêntico e que 100% das chaves remanescentes do dia no R2 já constam em `entradas`; confirmado isso, SHALL pular a remontagem/upload (jamais sobrescrevendo `.tar` no Drive) e apenas concluir a remoção pendente + atualização do estado; se houver micro-arquivo tardio não indexado ou divergência no Drive, SHALL falhar Fail-Fast ao Sentry (`servico: "aresta-backend-arquivar-datalake-drive"`) sem deletar nada nem sobrescrever o Drive

#### Scenario: Falha de upload, SHA-256 divergente ou erro no índice aborta 100% da deleção no R2 e reporta ao Sentry
- **WHEN** ocorre falha de upload OAuth/HTTP, `sha256Checksum` divergente/ausente em qualquer `.tar` ou no `indice_AAAA-MM-DD.json`, ou falha ao gravar a cópia em `v2/meta/indices_frio/`
- **THEN** o arquivador SHALL abortar imediatamente sem executar nenhum `DeleteObject` no R2 para aquele dia, SHALL preservar `estado_arquivamento_frio.json` sem marcar o dia como arquivado, SHALL reportar o erro ao Sentry (`servico: "aresta-backend-arquivar-datalake-drive"`) com `StackTrace` e encerrar com falha

### Requirement: Sincronização diária (HEAD 24h) do histórico oficial do INMET no Google Drive
O sistema SHALL consultar diariamente (`07:00 UTC`, `concurrency: datalake-arquivo-frio-meta`) via `HEAD` o ZIP oficial do INMET (`{ano}.zip`, mais `{ano - 1}.zip` em jan/fev UTC), rejeitando `HEAD` sem metadados identificadores, validando integridade ZIP completa (`PK\x03\x04`, EOCD `PK\x05\x06`, `Content-Length`) e `sha256Checksum`, e persistindo `estado_arquivamento_frio.json` a cada ano concluído.

#### Scenario: Ping HEAD inalterado encerra sem baixar ZIP e alteração dispara download íntegro com persistência por ano
- **WHEN** o `HEAD` ao portal do INMET retorna metadados idênticos aos salvos em `estado_arquivamento_frio.json` ou metadados alterados (incluindo `{ano - 1}.zip` + `{ano}.zip` em janeiro/fevereiro UTC)
- **THEN** quando inalterado SHALL executar `0` requisições `GET` e `0` uploads ao Drive; quando alterado SHALL baixar o ZIP, validar `PK\x03\x04`, EOCD `PK\x05\x06` e `Content-Length`, enviar para `inmet/ano=AAAA/inmet_AAAA_AAAAMMDD.zip` validando `sha256Checksum` e persistir imediatamente `inmet_por_ano[ano]` em `v2/meta/estado_arquivamento_frio.json` antes de avançar ao próximo ano

#### Scenario: Erro HTTP, HEAD sem metadados ou ZIP truncado/corrompido falha explicitamente com reporte ao Sentry
- **WHEN** o `HEAD` retorna status `!= 200` ou omite simultaneamente `Last-Modified`, `ETag` e `Content-Length`, ou o `GET` retorna corpo truncado (`byteLength !== Content-Length`) ou sem `PK\x03\x04`/EOCD `PK\x05\x06`
- **THEN** o sincronizador SHALL lançar erro Fail-Fast, SHALL preservar o estado anterior no R2 sem sobrescrever o arquivo no Drive e SHALL reportar o erro ao Sentry (`servico: "aresta-backend-sincronizar-inmet"`)

### Requirement: Migração one-off auditada e idempotente de v1 para v2 e utilitário de setup OAuth
O sistema SHALL prover `migrar_datalake_v1_para_v2.ts` (`--dry-run`, backup `backup_v1/` com `sha256Checksum`, drenagem opcional de `buffer_historico_clima_diario`, preservação de arquivos `v2/` nativos da Fatia 1, tratamento de transbordo `18Z`/`01Z` e auditoria global relendo `v2/` antes de remover `v1/`) e `configurar_oauth_google_drive.ts` para setup único `drive.file`.

#### Scenario: Migração global v1 para v2 com backup verificado, transbordo de partição, preservação de v2 nativo e auditoria estrita
- **WHEN** `migrarDataLakeV1ParaV2` executa sobre um bucket R2 contendo arquivos `v1/previsoes/` e `v1/observacoes/` (inclusive dias parciais, rodadas `18Z` coletadas às `01Z` do dia seguinte que transbordam para `dia=D-1`, alertas no mesmo segundo e chaves `v2/` nativas já gravadas pela Fatia 1 com `migrado_de_v1 !== true`)
- **THEN** SHALL subir cópia intacta de cada `.json.gz` `v1` em `backup_v1/` validando `sha256Checksum`, SHALL converter todos os dias gravando `migrado_de_v1: true` (incluindo `catalogo_picos` em eventuais partições de transbordo `D_0 - 1` e agrupamento/deduplicação de `alertas_inmet` por chave destino e `id_aviso`), SHALL preservar intactos arquivos `v2/` nativos já existentes sem sobrescrevê-los, SHALL auditar relendo do R2 o mapa exato de chaves `v2/` produzidas/reaproveitadas contra os totais globais e por fonte de `v1/`, e somente ao final com 100% de paridade (e fora de `--dry-run`) SHALL remover os objetos `v1/` do R2

#### Scenario: Falha no backup Drive ou divergência na auditoria preserva 100% dos arquivos v1 no R2
- **WHEN** o backup em `backup_v1/` falha na verificação `sha256Checksum` ou a auditoria global pós-gravação detecta qualquer divergência entre `v1` e `v2`
- **THEN** o migrador SHALL abortar sem remover nenhum arquivo `v1/` do R2 e SHALL reportar o erro ao Sentry (`servico: "aresta-backend-migrar-datalake-v2"`)
