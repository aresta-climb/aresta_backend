# seguranca-parsers-e-bordas Specification

## Purpose

Garantir defesa em profundidade nos parsers de entrada (EPUB/ZIP, caminhos de arquivos Git, protocolo Git Smart HTTP), evitar vazamento de detalhes internos em respostas HTTP 500 e bloquear dependências vulneráveis no CI do `aresta_backend`.

## Requirements

### Requirement: Proteção contra ZIP Bomb, Path Traversal e Prototype Pollution no Extrator EPUB
O módulo `cloudflare/fixalog/src/extrator_indice_epub.ts` MUST armazenar índices em mapa sem protótipo (`Object.create(null)`), rejeitar nomes de entradas contendo `..`, barra inicial, caracteres de controle ou chaves reservadas (`__proto__`, `constructor`, `prototype`), e interromper a descompressão `DEFLATE` caso exceda o teto máximo de bytes descomprimidos ou a razão máxima de expansão configurada.

#### Scenario: Entradas ZIP maliciosas ou ZIP bomb são rejeitadas explicitamente
- **WHEN** um pacote EPUB contém entrada com nome `../segredo`, `__proto__` ou stream DEFLATE que expande além do limite permitido
- **THEN** `extrairIndiceZipEpub` ou `extrairArquivoDoEpub` / `lerBytesEntradaDoR2` lança erro explícito sem consumir memória ilimitada nem poluir `Object.prototype`

### Requirement: Validação Estrita de Escopo de Arquivos Contra Path Traversal
`validarEscopoArquivos` SHALL rejeitar qualquer caminho que contenha segmentos `..`, `.`, barras duplicadas `//`, bytes nulos, caracteres de controle ou que não esteja estritamente contido sob `database/`.

#### Scenario: Caminho com `database/../.github/workflows/evil.yml` é rejeitado
- **WHEN** `validarEscopoArquivos` recebe caminhos com traversal (`database/../...`), caracteres de controle ou barras duplicadas
- **THEN** retorna `valido: false` listando todos os caminhos inválidos em `arquivosForaDoEscopo`

### Requirement: Restrição do Git Proxy a `git-receive-pack`, Limite de Payload e Respostas 500 Sanitizadas
`git-proxy` MUST aceitar em `GET /info/refs` apenas o parâmetro exato `service=git-receive-pack` (retornando HTTP 400 para `git-upload-pack`, ausência ou parâmetros extras) e impor limite máximo de tamanho no `POST /git-receive-pack` (HTTP 413); tanto `git-proxy` quanto `create-pr` SHALL retornar mensagem genérica em HTTP 500 sem expor `erro.message` interno ao cliente (mantendo o erro completo no Sentry).

#### Scenario: Tentativa de `git-upload-pack`, payload excedente ou exceção interna em `git-proxy` / `create-pr`
- **WHEN** um cliente solicita `GET /info/refs?service=git-upload-pack`, envia `POST` acima do limite ou dispara erro inesperado no servidor
- **THEN** `git-proxy` retorna HTTP 400 para serviço proibido e HTTP 413 para payload excedente, e ambos `git-proxy` e `create-pr` retornam HTTP 500 com mensagem genérica sem vazar stack/detalhes internos enquanto reportam a exceção original ao Sentry

### Requirement: Auditoria de Vulnerabilidades e Atualização Contínua de Dependências
O repositório SHALL manter `.github/dependabot.yml` configurado para `github-actions`, os 7 diretórios `cloudflare/*` (`npm`) e `gcp/vm-servicos` (`docker`), e `.github/workflows/pr-code-validator.yml` MUST executar `npm audit --audit-level=high` nos Cloudflare Workers.

#### Scenario: Workflow de PR bloqueia dependências com vulnerabilidades high/critical nos Workers
- **WHEN** `.github/workflows/pr-code-validator.yml` executa o job dos Cloudflare Workers
- **THEN** `npm audit --audit-level=high` é executado para o Worker validado
