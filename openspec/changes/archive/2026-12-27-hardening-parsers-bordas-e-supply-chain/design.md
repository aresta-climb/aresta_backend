# Design

## Context

Ver `proposal.md` para motivação. Todas as alterações reforçam fronteiras de entrada já existentes no `aresta_backend` sem alterar o fluxo legítimo dos clientes oficiais (Aresta App, Fixalog e Aresta Editor Desktop).

## Goals / Non-Goals

**Goals:**
- Eliminar riscos de ZIP bomb, prototype pollution e path traversal no parser EPUB do Fixalog e no validador de escopo do `create-pr`.
- Restringir `git-proxy` exclusivamente a `git-receive-pack` (espelhado em `aresta_api/openapi/colaboracao.yaml`), impor teto de payload e sanitizar mensagens de HTTP 500.
- Impedir definitivamente que `*_fake.ts` seja copiado em `Dockerfile*` ou workflows `deploy-*.yml`.
- Configurar `.github/dependabot.yml` e `npm audit --audit-level=high` no CI dos Workers.

**Non-Goals:**
- Remover o alias `github_user_token` do `create-pr` (mantido conforme `aresta_api/openapi/colaboracao.yaml`).
- Executar `wrangler deploy --dry-run` ou Miniflare (escopo do PR 5).

## Decisions

1. **Descompressão streaming com guarda de bytes e razão (`descomprimirDeflateSeguro`)**:
   - Em vez de `new Response(stream).arrayBuffer()` (que acumula ilimitadamente em RAM até OOM do Worker), lê chunks via `ReadableStream.getReader()`, somando bytes e abortando imediatamente (`reader.cancel()`) assim que exceder `limiteBytes` (padrão 32 MiB) ou `tamanhoComprimido * razaoMaxima` (padrão 100x para entradas comprimidas > 1 KiB, evitando falso positivo em arquivos texto minúsculos como 30 bytes comprimidos).
   - Valida também o `tamanhoDescomprimido` declarado no cabeçalho central ZIP antes mesmo de descomprimir.
2. **Parâmetros opcionais de limite para testes determinísticos rápidos**:
   - `extrairArquivoDoEpub` e `lerBytesEntradaDoR2` aceitam `limiteBytesDescomprimidos` opcional (padrão 32 MiB) e `git-proxy` aceita `limiteBytesReceivePack` opcional no contexto (padrão 50 MiB), permitindo testes adversariais instantâneos sem alocar 50 MB em RAM.
3. **Alinhamento do OpenAPI em `aresta_api/openapi/colaboracao.yaml`**:
   - Adicionar `enum: [git-receive-pack]` no parâmetro `service` e documentar respostas `400` e `413`, via PR em `aresta-climb/aresta_api` + atualização do ponteiro de submódulo.

## Risks / Trade-offs

- [Falso positivo da razão de compressão em arquivos texto muito pequenos (ex.: CSS/XML de 100 bytes)] → Mitigado aplicando a verificação de razão apenas quando o resultado descomprimido ultrapassar 64 KiB, mantendo o teto absoluto sempre ativo.
