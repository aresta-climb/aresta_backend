# backups-pqc-fundacao Specification

## Purpose

Define a fundação modular da **PMA-0058** em `aresta_backend`: promoção e extensão dos clientes Google Drive OAuth (com setup isolado por namespace) e Cloudflare R2 S3 em `scripts/compartilhado/` e criação das bibliotecas de fronteira e domínio puro em `scripts/backups/` (D1 Export, Supabase Storage com `sb_secret_*`, criptografia `age` PQC/`zstd`, manifesto/quarentena/rotação e Sentry Crons) com Fakes 100% cobertos no CI e mutation testing.

## Requirements

### Requirement: Promoção e extensão do cliente Google Drive OAuth e setup isolado por namespace em `scripts/compartilhado/`
O `ClienteGoogleDriveOAuth` e `ClienteGoogleDriveFake` SHALL suportar listagem paginada completa (`listarArquivosEmPasta`), download bruto (`baixarArquivo`), movimentação (`moverArquivo`) e exclusão definitiva sem Lixeira (`excluirArquivoDefinitivamente`), enquanto `configurar_oauth_google_drive.ts` SHALL isolar os namespaces OAuth entre Data Lake (`GOOGLE_DRIVE_*`) e Backups (`GOOGLE_DRIVE_BACKUP_*`) sem fallback cruzado.

#### Scenario: Paginação completa, movimentação para quarentena, download bruto e exclusão definitiva sem Lixeira
- **WHEN** um consumidor lista uma pasta com múltiplas páginas (`nextPageToken`), move um arquivo de `ativos` para `_quarentena`, baixa seus bytes e depois chama `excluirArquivoDefinitivamente(fileId)`
- **THEN** o cliente SHALL aplicar `AbortSignal.timeout` em todas as chamadas, percorrer todas as páginas via `nextPageToken`, enviar `Accept-Encoding: identity` no download, usar `PATCH` com `addParents`/`removeParents` na movimentação e emitir `DELETE /drive/v3/files/{id}` sem enviar o arquivo à Lixeira

#### Scenario: Setup OAuth de backups exige namespace `GOOGLE_DRIVE_BACKUP_*` isolado sem fallback para Data Lake
- **WHEN** `executarCliConfigurarOAuthDrive` recebe `--pasta aresta-backups` (ou `--prefixo-env GOOGLE_DRIVE_BACKUP`) em ambiente onde apenas `GOOGLE_DRIVE_CLIENT_ID` do Data Lake está definido
- **THEN** SHALL falhar Fail-Fast exigindo `GOOGLE_DRIVE_BACKUP_CLIENT_ID` e `GOOGLE_DRIVE_BACKUP_CLIENT_SECRET`, proibindo qualquer mistura entre credenciais de Data Lake e de backups

### Requirement: Promoção do cliente R2 S3 SigV4 com suporte a `etag` e `Accept-Encoding: identity`
O módulo `scripts/compartilhado/cliente_r2_s3.ts` (`ClienteR2S3SigV4` e `ClienteR2S3Fake`) SHALL substituir `scripts/datalake/cliente_r2_s3_datalake.ts` em corte limpo, extraindo `<ETag>` em `listarObjetos` (`ObjetoListadoR2.etag`), preservando bytes brutos com `Accept-Encoding: identity` em `baixarObjeto` e mantendo compatibilidade plena com `scripts/datalake/`.

#### Scenario: Listagem S3 retorna `etag` decodificado e download preserva bytes brutos
- **WHEN** `listarObjetos` processa XML `ListObjectsV2` contendo `<ETag>&quot;abc123&quot;</ETag>` e `baixarObjeto` lê um objeto comprimido
- **THEN** `ObjetoListadoR2.etag` SHALL conter `"abc123"` e `baixarObjeto` SHALL enviar cabeçalho `Accept-Encoding: identity`

### Requirement: Cliente Cloudflare D1 Export conforme contrato wire real e validação SQLite local
O módulo `scripts/backups/cliente_d1_export.ts` SHALL acionar `POST /client/v4/accounts/{accountId}/d1/database/{databaseId}/export` com `{"output_format": "polling"}`, propagando `result.at_bookmark` como `current_bookmark` até `result.status === "complete"` (respeitando `maxTentativasPolling`), baixar `result.result.signed_url` com `AbortSignal.timeout` (redigindo query string da `signed_url` em qualquer erro) e validar o SQL em SQLite `:memory:` exigindo as 4 tabelas canônicas.

#### Scenario: Exportação D1 completa após polling via `at_bookmark` e valida schema canônico
- **WHEN** a API D1 responde `success: true`, `result.status: "active"` com `result.at_bookmark`, seguido de `result.status: "complete"` com `result.result.signed_url` contendo o DDL gerado de `aresta_api` (`fixalog_d1` + `catalogo_d1`)
- **THEN** `exportarBancoD1` SHALL retornar os bytes SQL e `validarDumpSqlD1ComSqlite` SHALL aprovar sem erros

#### Scenario: Falha no polling, timeout, erro de download ou dump inválido falha Fail-Fast sem vazar assinatura da URL
- **WHEN** a API D1 retorna `success: false`, `status: "error"`, excede `maxTentativasPolling`, falha ao baixar `signed_url?X-Amz-Signature=SEGREDO`, ou o SQL omite tabela canônica
- **THEN** SHALL lançar erro explícito sem incluir a query string da `signed_url` na mensagem de exceção

### Requirement: Cliente Supabase Storage com `sb_secret_*`, cabeçalhos duplos, paginação ordenada e `metadata.eTag`
O `cliente_storage_supabase.ts` SHALL resolver a chave `sb_secret_*` via Management API sem fallback `service_role`, enviar `apikey` e `Authorization: Bearer` em toda chamada `/storage/v1/`, listar objetos recursivamente com `sortBy` lendo `metadata.size` e `metadata.eTag`, baixar com `Accept-Encoding: identity` e suportar upload `x-upsert: "true"`.

#### Scenario: Resolução de chave moderna rejeita ausência ou formato legado
- **WHEN** a Management API não devolve chave `type === "secret"` iniciada por `sb_secret_*`
- **THEN** `resolverChaveSecretaSupabase` SHALL falhar explicitamente sem aceitar chaves JWT legadas

#### Scenario: Listagem recursiva ordenada extrai `metadata.size`/`metadata.eTag` e upload envia `apikey` + `Authorization`
- **WHEN** `listarObjetos` percorre subpastas (`id: null`) paginadas com `sortBy` e `enviarObjeto` grava uma imagem `image/png` com `x-upsert: "true"`
- **THEN** todas as chamadas `/storage/v1/` SHALL enviar `apikey` e `Authorization: Bearer`, coletar `metadata.size` e `metadata.eTag` e preservar `Content-Type` compatível com o bucket

### Requirement: Criptografia híbrida pós-quântica `age` (`age1pq1...`) sem vazamento de chave e compressão `zstd`
O módulo `scripts/backups/criptografador_age.ts` SHALL validar todas as chaves públicas de `BACKUP_AGE_PUBLIC_KEYS` contra `^age1pq1[a-z0-9]+$` sem jamais ecoar o conteúdo da linha inválida em mensagens de erro (impedindo vazamento de chave privada `AGE-SECRET-KEY-PQ-1...`), e fornecer wrappers Fail-Fast para `zstd` e `age` (`--encrypt` multi-destinatário e `--decrypt`).

#### Scenario: Chave clássica ou chave privada colada por engano é rejeitada Fail-Fast com erro redigido
- **WHEN** `interpretarChavesPublicasAgePqc` recebe lista vazia, chave clássica `age1...` ou `AGE-SECRET-KEY-PQ-1...`
- **THEN** SHALL lançar erro informando apenas o número da linha inválida sem reproduzir nenhum trecho do valor rejeitado

#### Scenario: Múltiplas chaves públicas PQC são aceitas ignorando comentários e linhas vazias
- **WHEN** `interpretarChavesPublicasAgePqc` recebe múltiplas linhas válidas `age1pq1...` intercaladas com comentários `#` e espaços
- **THEN** SHALL retornar a lista deduplicada e invocar `age --encrypt` com `-r` para cada chave

### Requirement: Domínio puro de manifesto sem PII, proteção anti-sobrescrita em substituição, quarentena 30d e rotação com piso 7
O módulo `scripts/backups/manifesto_backup.ts` SHALL validar/serializar `manifesto.json` (`versao_schema: 1`, zero PII), derivar `${sha256(chave)}.age`, abortar Fail-Fast em listagem vazia sobre manifesto populado, separar substituições in-place (`motivo: "substituido_na_origem"`, exigindo quarentena prévia antes do upload) de remoções (`motivo: "removido_na_origem"`), aplicar alertas calibrados por alvo e selecionar snapshots vencidos (> 30d) preservando no mínimo 7 íntegros.

#### Scenario: Trava Fail-Fast aborta alvo quando listagem de origem vem vazia sobre manifesto populado
- **WHEN** `planejarSincronizacaoObjetos` recebe `objetosAtuais = []` enquanto `manifestoAnterior.ativos` possui 1 ou mais entradas
- **THEN** SHALL lançar erro crítico sem mover nenhum objeto para quarentena

#### Scenario: Substituição in-place e limiares calibrados de alerta Sentry por alvo
- **WHEN** um objeto existente muda de `etag`/`tamanho` ou é removido em `r2_fixalog_laudos`/`supabase_storage_feedback` versus `r2_aresta_perfil`
- **THEN** substituições SHALL ser registradas em `substituidosParaQuarentena` com `motivo: "substituido_na_origem"` para quarentena prévia antes do novo upload; qualquer remoção ou substituição em `r2_fixalog_laudos`/`supabase_storage_feedback` SHALL ativar `dispararAlertaRemocao = true`, enquanto em `r2_aresta_perfil` o alerta SHALL disparar apenas quando `removidos > 10` ou `removidos / ativosAnteriores > 0.10`

#### Scenario: Rotação de snapshots de 30 dias preserva piso mínimo de 7 íntegros
- **WHEN** existem 8 snapshots com mais de 30 dias e 1 snapshot recente (total 9) versus apenas 6 snapshots antigos (total 6)
- **THEN** no primeiro caso SHALL selecionar no máximo 2 snapshots mais antigos (mantendo 7), e no segundo caso SHALL selecionar 0 snapshots

### Requirement: Cliente Sentry Crons (`check_in`) com `monitor_config` sobre protocolo Envelope nativo
O módulo `scripts/backups/cliente_sentry_crons.ts` SHALL enviar envelopes `type: "check_in"` (`in_progress`, `ok`, `error`) ao endpoint `/api/<id>/envelope/` derivado de `extrairConfiguracaoDsn`, suportando `monitor_config` (`schedule`, `checkin_margin`, `max_runtime`, `timezone: "Etc/UTC"`), `AbortSignal.timeout` e `ClienteSentryCronsFake` 100% testado.

#### Scenario: Ciclo de check-in `in_progress` seguido de `ok` ou `error` envia envelopes com `monitor_config`
- **WHEN** o consumidor inicia um check-in de cron com `monitorConfig` e o encerra com status `ok` ou `error`
- **THEN** SHALL enviar envelopes `application/x-sentry-envelope` com o mesmo `check_in_id`, `monitor_slug`, `status`, `duration` e `monitor_config`
