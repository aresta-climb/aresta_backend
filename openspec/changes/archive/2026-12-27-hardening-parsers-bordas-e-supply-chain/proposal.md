# Proposal

## Why

A auditoria de segurança do `aresta_backend` identificou brechas concretas de defesa em profundidade e higiene de artefatos de produção:
1. `cloudflare/fixalog/src/extrator_indice_epub.ts` usa objeto com protótipo padrão no mapa de entradas ZIP (suscetível a chaves como `__proto__`), aceita caminhos com `..`/barra inicial e descomprime streams `deflate-raw` sem teto de bytes descomprimidos nem razão máxima de compressão (risco de ZIP bomb em Worker de 128 MB).
2. `supabase/functions/compartilhado/validador_escopo_arquivos.ts` verifica apenas `startsWith("database/")`, deixando passar path traversal (`database/../.github/workflows/evil.yml`) e caracteres de controle.
3. `supabase/functions/git-proxy/index.ts` repassa query strings arbitrárias no `GET /info/refs` (além de `service=git-receive-pack`), lê o pack `POST` sem teto de tamanho e vaza `erro?.message` interno no HTTP 500 (assim como `create-pr/index.ts`).
4. `gcp/vm-servicos/Dockerfile.monitor` e `.github/workflows/deploy-gcp.yml` ainda empacotam e copiam `cliente_sentry_vm_fake.ts` para o ambiente de produção, e falta `.github/dependabot.yml` + gate `npm audit --audit-level=high` no CI dos 7 Workers.

**Dispensa explícita de PEA (Princípio X):** trata-se de endurecimento de segurança (*hardening*), testes adversariais, limpeza de artefato `test-only` em produção e cadeia de suprimentos, sem funcionalidade nova de produto. O endurecimento do parâmetro `service` (`enum: [git-receive-pack]`) no `aresta_api/openapi/colaboracao.yaml` apenas alinha o contrato ao comportamento já exclusivo de push do Editor Desktop.

## What Changes

- **Hardening EPUB (`cloudflare/fixalog/src/extrator_indice_epub.ts`)**:
  - Construir `MapaIndiceZipEpub` via `Object.create(null)` e rejeitar nomes de entrada inválidos (`__proto__`, `constructor`, `prototype`, segmentos `..`, caminho absoluto ou caracteres de controle).
  - Impor teto máximo de bytes descomprimidos (`LIMITE_BYTES_DESCOMPRIMIDOS_EPUB = 32 MiB`) e razão máxima de expansão (`RAZAO_MAXIMA_DESCOMPRESSAO_EPUB = 100`) durante leitura incremental de `DecompressionStream("deflate-raw")` em `extrairArquivoDoEpub` e `lerBytesEntradaDoR2`, abortando imediatamente em ZIP bomb.
- **Hardening `validador_escopo_arquivos.ts`**:
  - Rejeitar segmentos `..`, `.`, barras duplas `//`, barra inicial/final inválida, bytes nulos e caracteres de controle em caminhos, além de exigir prefixo `database/` com testes adversariais.
- **Hardening `git-proxy` e `create-pr` (+ aperto OpenAPI `colaboracao.yaml` em `aresta_api`)**:
  - Restringir `GET /info/refs` estritamente a `service=git-receive-pack` (rejeitando `git-upload-pack`, serviço ausente ou parâmetros extras com HTTP 400).
  - Impor limite explícito de tamanho no `POST /git-receive-pack` (`LIMITE_BYTES_RECEIVE_PACK = 50 MiB`, retornando HTTP 413).
  - Não vazar `erro?.message` interno no corpo de respostas HTTP 500 em `git-proxy` e `create-pr` (mantendo o detalhe completo exclusivamente no Sentry).
  - Ajustar `aresta_api/openapi/colaboracao.yaml` definindo `enum: [git-receive-pack]` no parâmetro `service` e atualizar o ponteiro do submódulo `aresta_api`.
- **Remoção de Fake em produção GCP e reforço do guardrail arquitetural**:
  - Remover `cliente_sentry_vm_fake.ts` de `gcp/vm-servicos/Dockerfile.monitor` e `.github/workflows/deploy-gcp.yml`.
  - Estender `validador_arquitetura_testes.ts` para proibir referências a `*_fake.ts` em `Dockerfile*` e `.github/workflows/deploy-*.yml`.
- **Cadeia de suprimentos**:
  - Criar `.github/dependabot.yml` cobrindo `github-actions`, os 7 Workers `npm` em `cloudflare/*` e `docker` em `gcp/vm-servicos`.
  - Adicionar `npm audit --audit-level=high` no job `testar-cloudflare-workers` de `.github/workflows/pr-code-validator.yml`.

## Capabilities

### New Capabilities
- `seguranca-parsers-e-bordas`: Defesa em profundidade contra ZIP bomb, prototype pollution, path traversal, proxy de serviços Git não autorizados, vazamento de erros internos 500, empacotamento de Fakes em deploy e vulnerabilidades de dependências no CI.

### Modified Capabilities
- `qualidade-testes-backend`: Estende o validador arquitetural para bloquear referências a `*_fake.ts` em `Dockerfile*` e workflows de deploy.

## Impact

- `cloudflare/fixalog/src/extrator_indice_epub.ts`, `cloudflare/fixalog/test/extrator_indice_epub.test.ts`
- `supabase/functions/compartilhado/validador_escopo_arquivos.ts`, `validador_escopo_arquivos_test.ts`
- `supabase/functions/git-proxy/index.ts`, `index_test.ts`
- `supabase/functions/create-pr/index.ts`, `index_test.ts`
- `supabase/functions/compartilhado/validador_arquitetura_testes.ts`, `validador_arquitetura_testes_test.ts`
- `gcp/vm-servicos/Dockerfile.monitor`, `.github/workflows/deploy-gcp.yml`
- `.github/dependabot.yml`, `.github/workflows/pr-code-validator.yml`
- Submódulo `aresta_api` (`openapi/colaboracao.yaml`)
