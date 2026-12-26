# Design — Camada Fria no Google Drive, Sincronização INMET e Migração `v1 -> v2` (`PEA-0040` — Fatia 2)

## Context

A Fatia 1 (`aresta-climb/aresta_backend#86`) passou a Edge Function `atualizar-dados-dinamicos` para gravação direta de micro-arquivos `.json.gz` imutáveis (`versao_schema: 2`) no Cloudflare R2 Privado (`aresta-clima-historico`). Esta Fatia 2 entrega a segunda metade da **PEA-0040** operando fora da Edge Function (em workflows diários no GitHub Actions e utilitários CLI em Deno sob `scripts/datalake/`):
1. Drenagem diária `D-14` do R2 Privado para o Google Drive em pacotes `.tar` POSIX `ustar` indexáveis por byte via HTTP `Range` (`IndiceTarArquivoFrio` salvo no Drive e em `v2/meta/indices_frio/` no R2);
2. Sincronização diária (`HEAD` 24h) dos ZIPs históricos oficiais do INMET para o Google Drive;
3. Migração *one-off* idempotente e auditada dos arquivos legados `v1/` (e linhas residuais opcionais de `public.buffer_historico_clima_diario`) para `v2/`, com backup verificado por `SHA-256` em `backup_v1/` no Drive antes de qualquer exclusão;
4. Script de setup único OAuth 2.0 (`drive.file`), atualização do `README.md` raiz e integração completa da nova suíte no CI (`pr-code-validator.yml` e `validador_cabecalhos_spdx_test.ts`).

Todos os contratos de transporte (`IndiceTarArquivoFrio`, `PacoteTarArquivoFrio`, `EntradaTarArquivoFrio`, `EstadoArquivamentoFrioR2`, `EstadoSincronizacaoInmetAnoR2`, `MicroArquivo*R2`, `ArquivoDiario*R2`) são importados diretamente de `aresta_api/openapi/generated/ts/clima_dinamico.ts`, sem duplicação de DTOs.

## Goals / Non-Goals

**Goals:**
- Manter o bucket R2 Privado (`aresta-clima-historico`) estável em `~1,2–1,6 GB` (janela quente de 14 dias) drenando 100% dos dias maduros para o Google Drive (`28 TB` livres) com prova criptográfica `SHA-256` e proteção contra sobrescrita destrutiva em retentativas parciais antes de qualquer `DeleteObject`.
- Permitir leitura parcial direta por HTTP `Range` de qualquer micro-arquivo `.json.gz` dentro dos `.tar` no Google Drive preservando a chave R2 completa `v2/...` em `EntradaTarArquivoFrio.caminho` (paridade 1:1 com `PEA-0044`).
- Garantir zero vazamento de segredos OAuth/R2 em logs ou exceções, roteamento compatível com `cloudflare/alertas` (`servico` com prefixo `"aresta-backend-..."`) e observabilidade obrigatória via `relatarErroSentry` com `StackTrace` completo.
- Garantir 100% de cobertura comportamental em TDD, espelhamento 1:1 `*_test.ts`, Fakes determinísticos testados (`*_fake.ts` + `*_fake_test.ts`) e execução obrigatória no CI `pr-code-validator.yml` (`validacao-geral`).

**Non-Goals:**
- Alteração na Edge Function `atualizar-dados-dinamicos` ou nas migrations SQL já entregues na Fatia 1.
- Remoção física da tabela legada `public.buffer_historico_clima_diario` e suas RPCs (etapa diferida pós-release após migração `v1 -> v2` + 48h estáveis em `v2`).
- Provisionamento manual de credenciais GCP/OAuth ou cadastro de GitHub Secrets (passos operacionais documentados em `scripts/datalake/README.md`, `README.md` raiz e relatório final).

## Decisions

### 1. Organização em `scripts/datalake/`, Reuso e Roteamento Sentry (`cloudflare/alertas`)
- **Decisão:** Centralizar os 7 módulos da camada fria em `scripts/datalake/` (com `scripts/datalake/README.md` e atualização do `README.md` raiz), executados com `deno run -A --config supabase/functions/deno.json ...` e testados em novo job `testar-datalake-arquivo-frio` no `.github/workflows/pr-code-validator.yml` (adicionado em `validacao-geral.needs`, em `env.RES_DATALAKE` e na checagem bash `if [ "$RES_DATALAKE" != "success" ]`).
- **Roteamento Sentry compatível com `cloudflare/alertas/src/classificador_ambiente_sentry.ts:173-209,466-480`:** toda chamada a `relatarErroSentry` em `scripts/datalake/` DEVE usar `servico` com prefixo `"aresta-backend-..."` (sem a substring `"db"`):
  - `aresta-backend-arquivar-datalake-drive`
  - `aresta-backend-sincronizar-inmet`
  - `aresta-backend-migrar-datalake-v2`
- **Reuso sem duplicação:** `scripts/datalake/` importa diretamente:
  - DTOs canônicos de `aresta_api/openapi/generated/ts/clima_dinamico.ts`;
  - `PublicadorR2SigV4`, `calcularSha256Hex`, `codificarCaminhoRfc3986` de `supabase/functions/atualizar-dados-dinamicos/publicador_r2_sigv4.ts`;
  - `relatarErroSentry` / `obterDsnSentryPadrao` de `supabase/functions/compartilhado/relator_sentry.ts`;
  - `chaveMicroArquivo*V2`, `chaveCatalogoPontosV2`, `comprimirJsonGzip`, `calcularHashAvisosInmetV2`, `particaoDataUtc` de `supabase/functions/atualizar-dados-dinamicos/arquivador_datalake_r2.ts`;
  - `deduplicarPontosPorGrade`, `gerarChaveCelula` de `supabase/functions/atualizar-dados-dinamicos/grade_celulas_clima.ts` e `FONTES_PREVISAO_TODAS`, `obterDefinicaoFonte` de `registro_fontes_clima.ts`.

### 2. Formato `.tar` POSIX.1-1988 (`ustar`) determinístico e `EntradaTarArquivoFrio.caminho` canônico
- **Decisão:** Implementar escritor e leitor POSIX `ustar` puros em `empacotador_tar_ustar.ts`:
  - **Cabeçalho 512 B:** `name` (0..99), `mode` (`0000644\0`), `uid`/`gid` (`0000000\0`), `size` (11 octais + `\0`), `mtime` (timestamp determinístico da `data_utc` ou `0`, garantindo idempotência de `SHA-256`), `chksum` (6 octais + `\0` + espaço), `typeflag` (`'0'`), `magic` (`"ustar\0"`), `version` (`"00"`), `uname`/`gname` (`"aresta"`), `prefix` (345..499, até 155 bytes).
  - **Regra canônica de `EntradaTarArquivoFrio.caminho`:** preserva **exatamente a chave R2 completa** (`v2/.../ano=AAAA/mes=MM/dia=DD/...`) dentro de cada `.tar`, assegurando paridade 1:1 com a camada quente (`camada=hot`) consumida pela `PEA-0044` e partições Hive intactas ao extrair múltiplos `.tar` em Colab/DuckDB.
  - **Validação Fail-Fast:** rejeita entradas vazias (0 entradas), caminhos duplicados, vazios, absolutos (`/...`), com travessia (`..`), caractere NUL ou que excedam o limite `prefix (155 B) + name (100 B)` UTF-8.
  - **Alinhamento e índice exato:** entradas ordenadas lexicograficamente por `caminho` (ASCII); `offset_dados = inicioHeader + 512`, dados brutos sem recompressão, padding zero até múltiplo de 512 B, encerramento com `1.024 bytes` nulos.

### 3. Cliente R2 S3 Data Lake (`cliente_r2_s3_datalake.ts`) e Cliente Google Drive (`cliente_google_drive.ts`)
- **R2 S3 (`ClienteR2DataLakeSigV4`):**
  - `listarObjetos` usa `GET /{bucket}?continuation-token=...&list-type=2&prefix=...` com `CanonicalQueryString` ordenada e codificada em RFC 3986, drena `NextContinuationToken` até `IsTruncated === false` e decodifica entidades XML (`&amp;`, `&lt;`, `&gt;`, `&quot;`, `&apos;`).
  - `baixarObjeto` retorna `null` exclusivamente em `HTTP 404` e lança erro Fail-Fast em qualquer outro status `!= 200`.
  - `publicarObjeto` e `removerObjeto` delegam diretamente ao `PublicadorR2SigV4` existente.
- **Google Drive API v3 (`ClienteGoogleDriveOAuth`):**
  - Troca `refresh_token` por `access_token` em `https://oauth2.googleapis.com/token` (injetável para testes) com cache renovado `60 s` antes de `expires_in`.
  - **Consultas seguras `files.list`:** sempre escapam `\` e `'` no nome, incluem obrigatoriamente **`and trashed = false`** e filtro explícito de `mimeType` (`mimeType = 'application/vnd.google-apps.folder'` em pastas; `mimeType != 'application/vnd.google-apps.folder'` em arquivos). Se a API retornar `> 1` item ativo homônimo na mesma pasta, lança erro **Fail-Fast** de ambiguidade (nunca escolhe silenciosamente o primeiro).
  - **`enviarArquivoResumable`:** consulta `buscarArquivoPorNome(pastaPaiId, nomeArquivo)`:
    - Se existir 1 arquivo ativo com `sha256Checksum === sha256Esperado.toLowerCase()` → retorna metadados existentes sem re-upload (idempotente);
    - Se existir 1 arquivo ativo com `sha256Checksum` diferente → inicia sessão `PATCH /upload/drive/v3/files/{id}?uploadType=resumable&fields=id,name,size,sha256Checksum` **sem enviar `parents` no body** (apenas `{ name }`, em estrita conformidade com Drive API v3);
    - Se não existir → inicia sessão `POST /upload/drive/v3/files?uploadType=resumable&fields=id,name,size,sha256Checksum` com `{ name, parents: [pastaPaiId] }`;
    - Envia os bytes em blocos múltiplos de `256 KiB` (padrão `8 MiB`, injetável em testes) com `Content-Range: bytes ini-fim/total`, **`redirect: "manual"`** (impedindo `fetch` de tratar `308 Resume Incomplete` como redirect!) e `AbortSignal.timeout`;
    - **Fail-Fast SHA-256:** se `sha256Checksum` vier ausente ou diferente de `sha256Esperado.toLowerCase()`, lança erro imediatamente (sem vazar segredos OAuth).
  - **`ClienteGoogleDriveFake`:** implementa em memória lixeira (`trashed`), validação de `mimeType`, erro em duplicata ativa homônima, rejeição de `parents` em `PATCH` e simulação determinística de falha/corrupção de `sha256Checksum`, com testes 1:1 em `cliente_google_drive_fake_test.ts`.

### 4. Arquivamento `D-14`, Proteção Anti-Sobrescrita em Retomada e `concurrency`
- **Classificação exaustiva sob `v2/`:**
  - `v2/meta/...` → **sempre ignorado** pelo arquivamento/expurgo (jamais empacotado, jamais deletado).
  - `v2/calibracao/...` → pacote `calibracao` (`calibracao_AAAA-MM-DD.tar`).
  - `v2/previsoes/...` e `v2/catalogo/...` → pacote `previsoes` (`previsoes_AAAA-MM-DD.tar`).
  - `v2/observacoes/...` → pacote `observacoes` (`observacoes_AAAA-MM-DD.tar`).
  - Pacotes com `0` arquivos são **omitidos** de `IndiceTarArquivoFrio.pacotes` (jamais gera `.tar` vazio).
  - Qualquer outra chave sob `v2/` fora de `v2/meta/` sem partição `ano=AAAA/mes=MM/dia=DD` ou fora dos prefixos canônicos lança erro Fail-Fast.
- **Proteção obrigatória contra sobrescrita destrutiva em retomada pós-falha parcial de `DeleteObject`:**
  - Antes de empacotar um dia maduro `data_utc <= hojeUtc - 14 dias`, verifica se `v2/meta/indices_frio/ano=AAAA/mes=MM/indice_{data_utc}.json` já existe no R2:
    1. Se já existir: lê o índice existente, verifica no Google Drive (`buscarArquivoPorNome`) que **todos** os `.tar` listados em `indice.pacotes` e `indice_{data_utc}.json` existem ativos (`trashed = false`) com `sha256Checksum === sha256` do índice, e confirma que **100% das chaves remanescentes** daquele `data_utc` no R2 já constam em `entradas` de `indice.pacotes`.
    2. Se tudo bater: **pula** a remontagem e o upload (jamais sobrescreve `.tar` completo no Drive com um `.tar` truncado!), conclui apenas os `removerObjeto` pendentes no R2 e atualiza `v2/meta/estado_arquivamento_frio.json`.
    3. Se houver qualquer divergência no Drive ou se existir micro-arquivo tardio do dia no R2 que não consta em `entradas`: **aborta Fail-Fast** reportando ao Sentry sem deletar nenhum objeto no R2 nem sobrescrever o `.tar` no Drive!
- **Fluxo normal quando `indice_{data_utc}.json` ainda não existe no R2:** baixa micro-arquivos do dia → gera `.tar`s não vazios → sobe `.tar`s ao Drive validando `sha256Checksum` → monta e sobe `indice_{data_utc}.json` ao Drive validando `sha256Checksum` → grava `v2/meta/indices_frio/ano=AAAA/mes=MM/indice_{data_utc}.json` no R2 → somente após 100% confirmado executa `removerObjeto` nos micro-arquivos brutos do dia no R2 e atualiza `v2/meta/estado_arquivamento_frio.json`.
- **Serialização via `concurrency` nos Workflows GitHub Actions:** ambos `.github/workflows/arquivar-datalake-google-drive.yml` (`06:00 UTC`, `timeout-minutes: 30`) e `.github/workflows/sincronizar-inmet-historico.yml` (`07:00 UTC`, `timeout-minutes: 15`) declaram `permissions: { contents: read }` e `concurrency: { group: datalake-arquivo-frio-meta, cancel-in-progress: false }`, impedindo escrita concorrente em `v2/meta/estado_arquivamento_frio.json` mesmo em atraso do agendador do GitHub Actions.

### 5. Sincronização INMET (`HEAD` 24h) com Integridade ZIP Completa e Persistência por Ano
- Consulta `HEAD {urlBase}/{ano}.zip` para `[anoAtual]` (e `[anoAtual - 1, anoAtual]` em janeiro e fevereiro UTC).
- Rejeita `HEAD 200` que omita simultaneamente `Last-Modified`, `ETag` e `Content-Length` (Fail-Fast contra resposta vazia/malformada).
- Quando alterado em relação a `estado.inmet_por_ano[String(ano)]`: faz `GET`, valida `bytes.byteLength === contentLength` (quando `Content-Length` informado), valida assinatura inicial ZIP (`PK\x03\x04`) **e** assinatura final *End of Central Directory* (`PK\x05\x06` nos últimos `65.557` bytes, barrando downloads TCP truncados!), calcula `SHA-256`, sobe para `inmet/ano=AAAA/inmet_{ano}_{AAAAMMDD}.zip` validando `sha256Checksum`, e **persiste imediatamente `v2/meta/estado_arquivamento_frio.json` após cada ano concluído** (assim `{anoAtual - 1}.zip` fica salvo em janeiro mesmo se `{anoAtual}.zip` retornar `404` e disparar alerta no Sentry).

### 6. Migração Global *One-Off* `v1 -> v2` (`migrar_datalake_v1_para_v2.ts`)
- **Entrada e drenagem opcional do buffer Postgres:** lista todos os `v1/previsoes/ano=.../*.json.gz` e `v1/observacoes/ano=.../*.json.gz` no R2 (suportando dias parciais com apenas um deles); opcionalmente, quando `SUPABASE_URL` + `SUPABASE_SECRET_KEY` (ou leitor injetado) forem fornecidos, lê linhas ainda abertas de `public.buffer_historico_clima_diario` (apenas `GET`, nunca altera nem remove a tabela) para não perder horas do dia de transição!
- **Fase 1 — Backup global obrigatório no Drive (`backup_v1/`):** antes de gravar qualquer objeto `v2/`, envia cópia intacta de 100% dos arquivos `v1/` (e eventual snapshot gzip das linhas drenadas do buffer em `backup_v1/buffer_postgres/`) para o Google Drive validando `sha256Checksum === sha256Local`. Qualquer falha aborta imediatamente.
- **Fase 2 — Conversão global para `v2/` (preservando `v2/` nativo da Fatia 1):**
  - Processa todos os dias `v1/` em memória e constrói o mapa global de arquivos `v2/` destino (tratando deterministicamente transbordo de partição `data_utc` quando uma rodada aberta coletada às `01Z` do dia `D` tem `rodada_modelo_utc` de `18Z` do dia `D-1`, e garantindo `catalogo_picos_{dataAlvo}.json.gz` também para partições de transbordo `D_0 - 1` sem catálogo próprio).
  - Ao reduzir `previsoes_por_pico -> previsoes_por_celula`, ordena `pico_id` lexicograficamente antes de selecionar a série representativa da célula (`altitude_modelo_m: null`).
  - Agrupa `alertas_inmet` por **`chaveMicroArquivoAvisosInmetV2(alerta.coletado_em).chave`** (eliminando colisão de 1 s quando dois alertas diferem apenas em milissegundos).
  - Para `ticks_tempo_real`, extrai estações medidas únicas em `SnapshotCemadenNacionalR2` colunar (`mm_10m`, `acc_1h`, `acc_24h`, `idade_min`, `leitura_em` preservados; `acc_3h..acc_96h` estritamente `null`), `radar_por_pico` preservado e `bolhas_incendio_resumo: null`.
  - **Preservação de `v2/` nativo da Fatia 1:** antes de gravar cada chave `v2/` no R2, verifica via `baixarObjeto` se a chave já existe; se existir com `migrado_de_v1 !== true` (dado nativo de maior fidelidade gravado pela Fatia 1), **preserva intacto** sem sobrescrever e registra a chave como reaproveitada para auditoria!
- **Fase 3 — Auditoria global estrita relendo `v2/` do R2:** relê e descomprime do R2 o mapa exato de todas as chaves `v2/` produzidas ou reaproveitadas (cobrindo inclusive partições de transbordo `dia=D-1`), comparando totais globais e por `fonte_id` de rodadas de previsão, ticks de tempo real, quadros PARDIG, alertas INMET e existência de `catalogo_picos` em todas as datas cobertas contra os arquivos `v1/` originais.
- **Fase 4 — Corte limpo global:** somente após backup Drive `SHA-256` + auditoria global 100% aprovados (e fora de `--dry-run`), remove os objetos `v1/` do R2 Privado.

## Matriz de Integração Transversal

| Dimensão / Fluxo | Comportamento Integrado e Verificação |
| :--- | :--- |
| **Interoperabilidade exata com a Fatia 1 (`atualizar-dados-dinamicos`)** | Usa exatamente as chaves canônicas de `arquivador_datalake_r2.ts` (`v2/previsoes/`, `v2/catalogo/`, `v2/observacoes/{tempo_real,pardig,inmet_avisos,cemaden_cadastro}/`, `v2/calibracao/{previsoes,observacoes/tempo_real,observacoes/pardig,catalogo}/`), reusa `PublicadorR2SigV4`, `grade_celulas_clima.ts`, `registro_fontes_clima.ts` e `relator_sentry.ts`, e na migração `v1 -> v2` jamais sobrescreve arquivos `v2/` nativos já gravados pela Fatia 1. |
| **Interoperabilidade com `cloudflare/alertas` (Sentry)** | Todos os eventos enviados ao Sentry usam `servico` com prefixo `"aresta-backend-..."` (`aresta-backend-arquivar-datalake-drive`, `aresta-backend-sincronizar-inmet`, `aresta-backend-migrar-datalake-v2`), reconhecido nativamente por `resolverRepositorioPorServicoSentry` sem lançar erro de serviço desconhecido. |
| **Interoperabilidade futura com `PEA-0044` (HTTP `Range`)** | `EntradaTarArquivoFrio.caminho` preserva a chave R2 completa (`v2/...`); `IndiceTarArquivoFrio` é salvo no Drive e em `v2/meta/indices_frio/` no R2; teste E2E sobe servidor `node:http` com suporte a `Range: bytes=...` (`206 Partial Content`) e descomprime diretamente um micro-arquivo `.json.gz` de dentro do `.tar` usando apenas `IndiceTarArquivoFrio`. |
| **Coexistência dos 2 workflows sobre `v2/meta/estado_arquivamento_frio.json`** | `concurrency: { group: datalake-arquivo-frio-meta, cancel-in-progress: false }` em ambos os workflows + separação de horário (`06:00 UTC` vs `07:00 UTC`) + *read-modify-write* preservando a seção da outra rotina. |
| **Conformidade SPDX, Pinning de Actions, `README.md` e CI (`pr-code-validator.yml`)** | Todos os `.ts` em `scripts/datalake/`, os 2 workflows novos e `.openspec.yaml` possuem cabeçalho SPDX `MPL-2.0`; actions pinadas por SHA 40-hex; `testar-datalake-arquivo-frio` entra em `validacao-geral.needs`, `env.RES_DATALAKE` e condição shell `if`; `validador_cabecalhos_spdx_test.ts` valida escopo `scripts/datalake`, ambos os workflows novos e `RES_DATALAKE`; `README.md` raiz e `scripts/datalake/README.md` documentam todos os secrets GitHub Actions. |
| **Jornada E2E real, Fakes fiéis e Anti-Deadlock Keep-Alive** | Servidores `node:http` reais (drenando `req` antes de respostas de erro/`308`, `Connection: close` e `closeAllConnections?.(); close();` no `finally`) testando S3 SigV4 `ListObjectsV2`/`GetObject`/`PutObject`/`DeleteObject`, OAuth2 + Drive API v3 (`trashed = false`, `PATCH` sem `parents`, `308 -> 200` com `redirect: "manual"`), INMET `HEAD`/`GET` (ZIP + EOCD) e HTTP `Range 206`; Fakes determinísticos com seus próprios `*_fake_test.ts`. |
| **Caos e integridade anti-perda de dados** | Caos: retomada após falha parcial de `DeleteObject` (jamais sobrescreve `.tar` completo no Drive e falha se houver arquivo tardio não indexado); `sha256Checksum` divergente/ausente no Drive em `.tar`, `indice`, ou `backup_v1/` aborta 100% das deleções no R2; ZIP INMET truncado (sem EOCD ou tamanho divergente) rejeitado; divergência na auditoria global `v1 -> v2` preserva 100% de `v1/`. |
| **Smoke Test Docker / Escala** | `smoke_exclusao_conta_docker_test.ts`: `N/A` nesta Fatia 2 (nenhuma migration SQL ou alteração de RLS/tabelas Supabase; cobertos na Fatia 1). Escala anti-flaky: fixture fixa de 200+ micro-arquivos `v2/` (1 dia completo) empacotados em `.tar` validando determinismo, offsets e leitura aleatória por `Range`. |

## Risks / Trade-offs

- **[Janela de `14 dias` vs. fuso UTC]** → Corte `data_utc <= hojeUtc - 14 dias` calculado estritamente em UTC (`YYYY-MM-DD`).
- **[Execução simultânea ou atrasada dos cron jobs do GitHub Actions]** → Mitigado por `concurrency: { group: datalake-arquivo-frio-meta, cancel-in-progress: false }` compartilhado entre os dois workflows.
- **[Arquivos ZIP do INMET ~90 MB em RAM no runner GitHub Actions]** → Runners `ubuntu-latest` têm `16 GB` RAM; upload *resumable* em blocos de `8 MiB` e busca de EOCD nos últimos `65.557` bytes evitam cópias desnecessárias.
