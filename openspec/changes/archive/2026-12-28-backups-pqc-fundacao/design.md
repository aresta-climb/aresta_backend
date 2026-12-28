# Design

## Context

A **PMA-0058** e seu Anexo Técnico especificam backups diários criptografados pós-quânticos para 5 alvos no Google Drive, reaproveitando o transporte OAuth do Google Drive e S3 SigV4 do Cloudflare R2 já consolidados na `PMA-0040` (`scripts/datalake/`), mas sob **credenciais completamente isoladas**. Esta Fatia 1 implementa a fundação reutilizável (`scripts/compartilhado/`) e todos os módulos de fronteira e domínio puro (`scripts/backups/`) com seus Fakes determinísticos 100% cobertos no gate LCOV e integração ao CI/SPDX/mutation testing.

## Goals / Non-Goals

**Goals:**
- Corte limpo na promoção de `scripts/datalake/cliente_google_drive*`, `cliente_r2_s3_datalake*` e `configurar_oauth_google_drive*` → `scripts/compartilhado/` (zero duplicação e zero aliases legados).
- Isolamento estrito de credenciais: nenhuma constante ou leitura de variável de ambiente mistura `GOOGLE_DRIVE_*` (Data Lake) com `GOOGLE_DRIVE_BACKUP_*` (Backups), inclusive em `configurar_oauth_google_drive.ts`.
- Fidelidade estrita aos contratos wire reais (Google Drive `nextPageToken` + `Accept-Encoding: identity`, Cloudflare D1 `at_bookmark` + `result.result.signed_url` com redação de query string em erros, Supabase Storage `apikey` + `Authorization: Bearer` + `sortBy` + `metadata.size`/`metadata.eTag`, `age` PQC sem ecoar segredo em erros).
- 100% de cobertura comportamental nos módulos de produção **e** nos 5 Fakes (incluídos explicitamente no gate LCOV sem excluir `_fake.ts`), além de atualização de `auditor_mutacao.ts` (`resolverAlvosModificados` + `ALVOS_MUTACAO_CRITICOS`) e `README.md` raiz.

**Non-Goals:**
- Orquestrador dos 5 alvos (`orquestrador_backups_drive.ts`), CLIs de restauração/purga emergencial, `scripts/backups/README.md`, workflow `.github/workflows/backup-diario-google-drive.yml` e teste E2E Postgres/SQLite em Docker pertencem à **Fatia 2 (`backups-pqc-orquestrador`)**.
- Alterações na Política de Privacidade pertencem ao repositório `arestaclimb.com`.

## Decisions

1. **Promoção com corte limpo para `scripts/compartilhado/` e isolamento de namespace OAuth**:
   - `cliente_google_drive.ts` neutraliza a mensagem de erro de credenciais incompletas (sem hardcodear `GOOGLE_DRIVE_CLIENT_ID`) e ganha 4 métodos:
     - `listarArquivosEmPasta`: pagina com `pageToken` usando obrigatoriamente `fields: "nextPageToken,files(id,name,size,sha256Checksum)"`, `trashed = false` e `mimeType != folder`;
     - `baixarArquivo`: `GET /files/{id}?alt=media` com `Accept-Encoding: identity` e `AbortSignal.timeout`;
     - `moverArquivo`: `PATCH /files/{id}?addParents=...&removeParents=...&fields=id,parents` validando IDs não vazios;
     - `excluirArquivoDefinitivamente`: `DELETE /files/{id}` (sem Lixeira, aceitando `200`/`204`).
   - `cliente_r2_s3.ts` (ex-`cliente_r2_s3_datalake.ts`) generaliza os nomes (`InterfaceClienteR2S3`, `ClienteR2S3SigV4`, `ClienteR2S3Fake`), extrai `etag` de `<ETag>` no XML `ListObjectsV2` (no Fake, calculado deterministicamente via SHA-256 dos bytes publicados em formato `"<hex>"`) e mantém `Accept-Encoding: identity`.
   - `configurar_oauth_google_drive.ts` aceita `--pasta <nome>` e `--prefixo-env <GOOGLE_DRIVE|GOOGLE_DRIVE_BACKUP>` via `opcoes.args ?? Deno.args`. Quando `--pasta aresta-backups` é escolhido, o prefixo padrão é estritamente `GOOGLE_DRIVE_BACKUP` (e se alguém tentar passar `--prefixo-env GOOGLE_DRIVE` com `--pasta aresta-backups`, falha Fail-Fast para impedir contaminação cruzada de permissões `drive.file`!). Jamais faz fallback de `GOOGLE_DRIVE_BACKUP_*` para `GOOGLE_DRIVE_*`.
2. **Contrato wire real do Cloudflare D1 Export (`cliente_d1_export.ts`)**:
   - Envia `POST /client/v4/accounts/{accountId}/d1/database/{databaseId}/export` com `{"output_format": "polling"}` (e `current_bookmark` quando `result.at_bookmark` vier na rodada anterior), respeitando `maxTentativasPolling` (padrão `60`), validando `success === true`, tratando `result.status === "error"` Fail-Fast e baixando `result.result.signed_url` com `AbortSignal.timeout`.
   - Ao lançar qualquer erro de download, redige a URL para `${url.origin}${url.pathname}` (jamais expondo query string assinada).
   - Os testes `cliente_d1_export_test.ts` e `_fake_test.ts` reutilizam `DDL_COMPLETO` gerado de `aresta_api/sql/generated/ts/fixalog_d1_sql.ts` e `aresta_api/sql/generated/ts/catalogo_d1_sql.ts` (zero duplicação manual de DDL).
3. **Contrato wire real do Supabase Storage (`cliente_storage_supabase.ts`)**:
   - `resolverChaveSecretaSupabase` consulta `GET /v1/projects/{projectId}/api-keys?reveal=true`, seleciona estritamente `type === "secret" && name === "default"` e exige prefixo `sb_secret_` (zero fallback `service_role`).
   - Todas as chamadas a `/storage/v1/...` enviam **ambos** `apikey: chaveSecreta` e `Authorization: Bearer ${chaveSecreta}`.
   - Listagem recursiva: fila BFS de prefixos com `POST /storage/v1/object/list/{bucket}` enviando `{ prefix, limit, offset, sortBy: { column: "name", order: "asc" } }`, enfileirando pastas (`id === null`) e extraindo `tamanhoBytes` de `item.metadata?.size` e `etag` de `item.metadata?.eTag` (com `T` maiúsculo!).
   - Download usa `Accept-Encoding: identity` (`404 -> null`); upload usa `POST /storage/v1/object/{bucket}/{chave}` com `x-upsert: "true"` e `Content-Type` explícito compatível com `allowed_mime_types` de `feedback_anexos`.
4. **Criptografia `age` PQC redigida (`criptografador_age.ts`) e manifesto anti-sobrescrita (`manifesto_backup.ts`)**:
   - `interpretarChavesPublicasAgePqc` nunca inclui o texto da linha inválida na exceção (evitando vazamento caso um operador cole `AGE-SECRET-KEY-PQ-1...` por engano).
   - `planejarSincronizacaoObjetos` separa `novosOuAlterados`, `substituidosParaQuarentena` (`motivo: "substituido_na_origem"`, que na Fatia 2 serão movidos para `_quarentena/AAAA-MM-DD/` **antes** do novo upload para que `enviarArquivoResumable` jamais sobrescreva a versão anterior via `PATCH`), `removidosParaQuarentena` (`motivo: "removido_na_origem"`) e `expiradosQuarentenaParaPurgar`. Em alvos imutáveis (`r2_fixalog_laudos`, `supabase_storage_feedback`), qualquer remoção **ou** substituição (`removidos + substituidos >= 1`) aciona `dispararAlertaRemocao = true`; em `r2_aresta_perfil`, apenas remoções acima do limiar (`removidos > 10 || removidos / ativosAnteriores > 0.10`) disparam alerta.
5. **Sentry Crons (`cliente_sentry_crons.ts`)**:
   - Reutiliza `extrairConfiguracaoDsn` de `relator_sentry.ts`, enviando envelopes `type: "check_in"` com suporte completo a `monitor_config` (`schedule: { type: "crontab", value }`, `checkin_margin`, `max_runtime`, `timezone: "Etc/UTC"`).

## Matriz de Integração Transversal

| Ponto de Integração no Repositório | Estado Atual | Ação Obrigatória neste PR (Fatia 1) |
| :--- | :--- | :--- |
| `scripts/datalake/cliente_google_drive*` | Em `scripts/datalake/` sem listar/baixar/mover/excluir definitivo | Promover para `scripts/compartilhado/`, neutralizar erro do construtor e adicionar os 4 métodos no cliente real, no Fake e nos testes |
| `scripts/datalake/cliente_r2_s3_datalake*` | Em `scripts/datalake/` sem `etag` em `ObjetoListadoR2` | Promover e renomear para `scripts/compartilhado/cliente_r2_s3*` com `etag` |
| `scripts/datalake/configurar_oauth_google_drive*` | Em `scripts/datalake/` acoplado a `GOOGLE_DRIVE_*` | Promover para `scripts/compartilhado/` com `--pasta` e `--prefixo-env` sem fallback cruzado |
| `scripts/datalake/{arquivar_datalake_google_drive,sincronizar_inmet_historico}*` e `README.md` | Importam de `./cliente_google_drive.ts` e `./cliente_r2_s3_datalake.ts` | Atualizar imports para `../compartilhado/` e atualizar `scripts/datalake/README.md` |
| `README.md` (raiz do repositório) | Documenta árvore `scripts/` (`datalake`, `migracoes`) e comando `deno test` | Documentar `scripts/compartilhado/` e `scripts/backups/` na árvore e no comando `deno test` |
| `cloudflare/painel-api/src/cliente_google_drive.ts` | Cliente HTTP `Range` específico para Workers Cloudflare (`workerd`) | **Inalterado** (`N/A` — runtime `workerd` exclusivo para `HTTP 206 Range` de `.tar`) |
| `scripts/migracoes/cliente_r2_migracao.ts` | Utilitário pontual da PMA-0057 | **Inalterado** (`N/A` — escopo independente da PMA-0057) |
| `supabase/functions/compartilhado/relator_sentry.ts` | Exporta `extrairConfiguracaoDsn` | Reutilizado diretamente por `scripts/backups/cliente_sentry_crons.ts` |
| `aresta_api/sql/generated/ts/{fixalog_d1_sql,catalogo_d1_sql}.ts` | Exporta `DDL_COMPLETO` gerado | Consumido diretamente nos testes de `cliente_d1_export` (zero duplicação de DDL) |
| `.github/workflows/pr-code-validator.yml` | Roda `lint-deno` e jobs de `datalake` e `migracoes` | Adicionar `scripts/compartilhado` e `scripts/backups` ao `lint-deno`, criar job `testar-compartilhado-e-backups` com LCOV **incluindo `*_fake.ts`** (sem `_fake\.ts$` no `--exclude`) e adicionar `RES_BACKUPS` em `validacao-geral` |
| `supabase/functions/compartilhado/validador_cabecalhos_spdx_test.ts` | Valida escopos `datalake` e `migracoes` + `RES_DATALAKE`/`RES_MIGRACOES` | Adicionar escopos `scripts/compartilhado`, `scripts/backups` e asserções de `testar-compartilhado-e-backups` + `RES_BACKUPS` |
| `supabase/functions/compartilhado/auditor_mutacao.ts` + `auditor_mutacao_test.ts` | `ALVOS_MUTACAO_CRITICOS` (6 itens) e `resolverAlvosModificados()` sem `scripts/compartilhado/` nem `scripts/backups/` | Adicionar `scripts/backups/criptografador_age.ts` e `scripts/backups/manifesto_backup.ts` em `ALVOS_MUTACAO_CRITICOS`, incluir `scripts/compartilhado/` e `scripts/backups/` em `resolverAlvosModificados()` e atualizar `auditor_mutacao_test.ts` |
| Jornada E2E + Harnesses de Caos/Smoke | Fatia 1 contém fundação/fronteiras sem CLI de produção | Testes de fronteira HTTP/subprocesso com Fakes e handlers reais nesta Fatia 1; jornada E2E Docker Postgres + SQLite real + workflow agendado na **Fatia 2 (`backups-pqc-orquestrador`)** |

## Risks / Trade-offs

- **[Inclusão dos `*_fake.ts` no gate LCOV de `testar-compartilhado-e-backups`]** → Garante aderência estrita ao Princípio V e à PMA-0058 §5 ("100% cobertura, zero allowlists"), exigindo que todo método auxiliar de falha dos 5 Fakes seja exercitado nos respectivos `*_fake_test.ts`.
- **[Isolamento OAuth por `--prefixo-env` sem fallback]** → Elimina o risco silencioso de criar `aresta-backups` sob o Client ID do robô climático em máquinas com ambos os conjuntos de variáveis configurados.
