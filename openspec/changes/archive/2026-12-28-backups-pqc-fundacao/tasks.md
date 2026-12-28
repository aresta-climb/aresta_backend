# Tasks

## 1. Promoção e Extensão em `scripts/compartilhado/` (TDD)

- [x] 1.1 Promover `scripts/datalake/cliente_google_drive{,_fake,_test,_fake_test}.ts` → `scripts/compartilhado/`, neutralizando a mensagem de erro do construtor e adicionando em TDD (Red → Green) `listarArquivosEmPasta` (`fields=nextPageToken,files(id,name,size,sha256Checksum)`), `baixarArquivo` (`Accept-Encoding: identity`), `moverArquivo` e `excluirArquivoDefinitivamente` (`DELETE` sem Lixeira) no cliente real e no Fake com 100% de cobertura.
- [x] 1.2 Promover e renomear `scripts/datalake/cliente_r2_s3_datalake{,_fake,_test,_fake_test}.ts` → `scripts/compartilhado/cliente_r2_s3{,_fake,_test,_fake_test}.ts` (`InterfaceClienteR2S3`, `ClienteR2S3SigV4`, `ClienteR2S3Fake`), adicionando `etag` em `ObjetoListadoR2` (XML `<ETag>` e hash determinístico no Fake) e atualizando todos os imports e README em `scripts/datalake/`.
- [x] 1.3 Promover `scripts/datalake/configurar_oauth_google_drive{,_test}.ts` → `scripts/compartilhado/` parametrizando `--pasta <nome>` e `--prefixo-env <GOOGLE_DRIVE|GOOGLE_DRIVE_BACKUP>` sem fallback cruzado (Fail-Fast se `GOOGLE_DRIVE` for combinado com `aresta-backups`).

## 2. Bibliotecas de Fronteira e Domínio Puro em `scripts/backups/` (TDD)

- [x] 2.1 Implementar em TDD `scripts/backups/cliente_d1_export{,_fake,_test,_fake_test}.ts` (wire Cloudflare D1 `output_format: "polling"`, `result.at_bookmark`, `result.result.signed_url`, `maxTentativasPolling`, redação de query string em erros e validação SQLite `:memory:` usando `DDL_COMPLETO` gerado de `aresta_api` nas fixtures).
- [x] 2.2 Implementar em TDD `scripts/backups/cliente_storage_supabase{,_fake,_test,_fake_test}.ts` (resolução dinâmica `sb_secret_*` via Management API sem fallback `service_role`, cabeçalhos duplos `apikey` + `Authorization: Bearer`, listagem recursiva com `sortBy` lendo `metadata.size`/`metadata.eTag`, download `Accept-Encoding: identity` e upload `x-upsert: "true"` com `Content-Type` compatível).
- [x] 2.3 Implementar em TDD `scripts/backups/criptografador_age{,_test}.ts` (validação estrita `^age1pq1[a-z0-9]+$` com erro redigido sem ecoar a chave/linha, `zstd -3 -c`/`-d -c`, `age --encrypt`/`--decrypt` multi-destinatário).
- [x] 2.4 Implementar em TDD `scripts/backups/manifesto_backup{,_test}.ts` (schema `versao_schema: 1` sem PII, `${sha256(chave)}.age`, trava Fail-Fast de bucket vazio, separação de `substituidosParaQuarentena` (`motivo: "substituido_na_origem"`) e `removidosParaQuarentena` (`motivo: "removido_na_origem"`), quarentena 30d, alertas calibrados por alvo e rotação de snapshots 30d com piso 7).
- [x] 2.5 Implementar em TDD `scripts/backups/cliente_sentry_crons{,_fake,_test,_fake_test}.ts` (protocolo Sentry Envelope `type: "check_in"` com `monitor_config`, reutilizando `extrairConfiguracaoDsn`).

## 3. Integração CI, SPDX, Mutation Testing, Documentação e Validação Completa

- [x] 3.1 Atualizar `.github/workflows/pr-code-validator.yml` (`lint-deno`, novo job `testar-compartilhado-e-backups` com LCOV cobrindo módulos e `*_fake.ts` + `RES_BACKUPS` em `validacao-geral`), `supabase/functions/compartilhado/validador_cabecalhos_spdx_test.ts`, `supabase/functions/compartilhado/auditor_mutacao.ts` (`ALVOS_MUTACAO_CRITICOS` + `resolverAlvosModificados` para `scripts/compartilhado/` e `scripts/backups/`), `supabase/functions/compartilhado/auditor_mutacao_test.ts` e `README.md` raiz.
- [x] 3.2 Executar `deno lint`, `validador_cabecalhos_spdx_test.ts`, `auditor_mutacao_test.ts`, suítes com LCOV em `scripts/datalake/`, `scripts/compartilhado/` e `scripts/backups/` (incluindo Fakes), e `auditor_mutacao.ts` nos novos alvos críticos, confirmando 100% verde.
