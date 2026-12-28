# Proposal

## Why

A **PMA-0058** aprovada na `main` do `aresta_api` (*Backups Diários Automáticos Criptografados Pós-Quânticos para o Google Drive*) exige que o `aresta_backend` execute backups diários isolados e criptografados com `age` pós-quântico (X-Wing `ML-KEM-768` + `X25519`) para 5 alvos (Supabase PostgreSQL, Cloudflare D1, R2 `aresta-perfil`, R2 `fixalog-laudos` e Supabase Storage `feedback_anexos`). Seguindo a diretriz anti-PR monolítica de `/implementar-pma`, fatiaremos a entrega do `aresta_backend` em 2 PRs coesos:

- **Fatia 1 (este PR — `backups-pqc-fundacao`)**: promove os clientes compartilhados de Google Drive e Cloudflare R2 S3 para `scripts/compartilhado/` (estendendo o Drive com listagem paginada com `nextPageToken`, download `Accept-Encoding: identity`, movimentação e exclusão definitiva sem Lixeira, e o R2 com `etag`), isola os namespaces OAuth em `configurar_oauth_google_drive.ts`, implementa todas as bibliotecas de fronteira e domínio puro de `scripts/backups/` (`cliente_d1_export`, `cliente_storage_supabase`, `criptografador_age`, `manifesto_backup`, `cliente_sentry_crons`) com Fakes determinísticos testados 1:1 (cobertos no gate LCOV sem exclusão de `_fake.ts`), atualiza `README.md` raiz e integra `scripts/compartilhado/` e `scripts/backups/` ao `pr-code-validator.yml`, `validador_cabecalhos_spdx_test.ts` e `auditor_mutacao.ts` + `auditor_mutacao_test.ts`.
- **Fatia 2 (PR seguinte — `backups-pqc-orquestrador`)**: construirá sobre esta fundação o orquestrador dos 5 alvos (`orquestrador_backups_drive.ts`), os utilitários locais (`restaurar_objetos_backup.ts`, `purgar_emergencia_drive.ts`), o runbook (`scripts/backups/README.md`), o workflow agendado `.github/workflows/backup-diario-google-drive.yml` e o teste E2E real de restauração Postgres/SQLite no CI.

## What Changes

- **Promoção para `scripts/compartilhado/` (corte limpo, zero duplicação e zero compartilhamento de credenciais)**:
  - Move `scripts/datalake/cliente_google_drive{,_fake,_test,_fake_test}.ts` → `scripts/compartilhado/`, neutraliza a mensagem de erro do construtor (sem hardcodear `GOOGLE_DRIVE_CLIENT_ID`) e estende `InterfaceClienteGoogleDrive`, `ClienteGoogleDriveOAuth` e `ClienteGoogleDriveFake` com `listarArquivosEmPasta` (`fields=nextPageToken,files(id,name,size,sha256Checksum)`), `baixarArquivo` (`Accept-Encoding: identity`), `moverArquivo` e `excluirArquivoDefinitivamente` (`DELETE` sem Lixeira).
  - Move `scripts/datalake/cliente_r2_s3_datalake{,_fake,_test,_fake_test}.ts` → `scripts/compartilhado/cliente_r2_s3{,_fake,_test,_fake_test}.ts` (`InterfaceClienteR2S3`, `ClienteR2S3SigV4`, `ClienteR2S3Fake`), expondo `etag` em `ObjetoListadoR2` e preservando `Accept-Encoding: identity`.
  - Move `scripts/datalake/configurar_oauth_google_drive{,_test}.ts` → `scripts/compartilhado/`, parametrizando `--pasta <nome>` e `--prefixo-env <GOOGLE_DRIVE|GOOGLE_DRIVE_BACKUP>` sem nenhum fallback cruzado (bloqueando Fail-Fast uso de `GOOGLE_DRIVE` para `aresta-backups`).
  - Atualiza todos os imports e documentação em `scripts/datalake/` e no `README.md` raiz.
- **Bibliotecas de fronteira e domínio puro em `scripts/backups/` (espelhamento 1:1 e Fakes 100% cobertos)**:
  - `cliente_d1_export.ts` (+ `_fake.ts`, `_test.ts`, `_fake_test.ts`): contrato wire real Cloudflare D1 Export (`output_format: "polling"`, `result.at_bookmark` → `current_bookmark`, `result.result.signed_url`, `maxTentativasPolling`, redação de query string da `signed_url` em erros) e validação SQLite `:memory:` usando `DDL_COMPLETO` gerado de `aresta_api` nas fixtures.
  - `cliente_storage_supabase.ts` (+ `_fake.ts`, `_test.ts`, `_fake_test.ts`): resolução dinâmica `sb_secret_*` via Management API (zero fallback `service_role`), ambos cabeçalhos `apikey` + `Authorization: Bearer`, listagem recursiva paginada com `sortBy: { column: "name", order: "asc" }` lendo `item.metadata?.size` e `item.metadata?.eTag`, download `Accept-Encoding: identity` e upload `x-upsert: "true"` respeitando `Content-Type` compatível com `allowed_mime_types`.
  - `criptografador_age.ts` (+ `_test.ts`): validação estrita `^age1pq1[a-z0-9]+$` para múltiplas chaves públicas PQC com mensagens redigidas (apenas número da linha, jamais ecoando segredo/chave em erro), wrappers Fail-Fast para `age` (`--encrypt`/`--decrypt`) e `zstd` (`-3 -c`/`-d -c`).
  - `manifesto_backup.ts` (+ `_test.ts`): schema `versao_schema: 1` sem PII, `${sha256(chave)}.age`, trava Fail-Fast contra bucket vazio, separação explícita entre substituições in-place (`motivo: "substituido_na_origem"`, mover antes do upload) e remoções (`motivo: "removido_na_origem"`), quarentena de 30 dias, alertas calibrados por alvo (incluindo alertas para qualquer remoção ou substituição em `r2_fixalog_laudos`/`supabase_storage_feedback`) e seleção de rotação de snapshots 30d com piso 7.
  - `cliente_sentry_crons.ts` (+ `_fake.ts`, `_test.ts`, `_fake_test.ts`): protocolo Sentry Envelope `type: "check_in"` com suporte a `monitor_config` (`crontab`, `checkin_margin`, `max_runtime`, `timezone: "Etc/UTC"`), reutilizando `extrairConfiguracaoDsn`.
- **CI, SPDX e Mutation Testing**: atualiza `.github/workflows/pr-code-validator.yml` (`lint-deno`, novo job `testar-compartilhado-e-backups` com LCOV cobrindo módulos e `*_fake.ts` + `RES_BACKUPS` em `validacao-geral`), `validador_cabecalhos_spdx_test.ts`, `auditor_mutacao.ts` (`ALVOS_MUTACAO_CRITICOS` + `resolverAlvosModificados()` incluindo `scripts/compartilhado/` e `scripts/backups/`) e `auditor_mutacao_test.ts`.

## Capabilities

### New Capabilities
- `backups-pqc-fundacao`: Bibliotecas compartilhadas de transporte (Google Drive OAuth estendido, setup OAuth isolado por namespace e R2 S3 SigV4 com `etag`) e módulos de fronteira/domínio de `scripts/backups/` (D1 Export, Supabase Storage moderno, criptografia `age` PQC + `zstd`, manifesto/quarentena/rotação e Sentry Crons) com Fakes determinísticos 100% cobertos e gates de CI/mutação.

### Modified Capabilities
<!-- Nenhuma capability existente em openspec/specs/ sofre alteração de requisitos comportamentais. -->

## Impact

- **Governança**: Implementa a **Fatia 1 de 2** da **PMA-0058** aprovada na `main` de `aresta_api` (empilhada sobre `feat/pma-0057-isolamento-midia-perfil-r2` / `aresta-climb/aresta_backend#124`).
- **Escopo**: `scripts/compartilhado/`, `scripts/datalake/` (imports e README), `scripts/backups/`, `README.md`, `.github/workflows/pr-code-validator.yml`, `supabase/functions/compartilhado/validador_cabecalhos_spdx_test.ts`, `auditor_mutacao.ts` e `auditor_mutacao_test.ts`. Zero impacto em Edge Functions, Cloudflare Workers ou migrations SQL.
