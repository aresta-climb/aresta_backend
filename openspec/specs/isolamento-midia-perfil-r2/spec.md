# isolamento-midia-perfil-r2 Specification

## Purpose

Define o isolamento físico das fotos de perfil dos escaladores no bucket Cloudflare R2 dedicado `aresta-perfil` (`perfil.arestaclimb.com`), separando-as do acervo reconstruível em `aresta-serving` (`serving.arestaclimb.com`), incluindo restrição de host, regras de `robots.txt`, migração SQL idempotente no Supabase e utilitário *one-off* de migração R2 verificada por SHA-256 (`PMA-0057`).

## Requirements

### Requirement: Isolamento físico e por host do Worker `app-links` no bucket dedicado `aresta-perfil`
O Worker `cloudflare/app-links` SHALL utilizar exclusivamente o binding `PERFIL_BUCKET` (`aresta-perfil`) sem nenhum binding para `aresta-serving`, despachando `/api/v1/perfil/midia*` apenas para `perfil.arestaclimb.com`, gravando em `{autor_id_publico}/avatar.webp` com URL sob `https://perfil.arestaclimb.com/` e removendo objetos apenas sob `{autor_id_publico}/`.

#### Scenario: Upload e remoção de avatar operam apenas em `PERFIL_BUCKET` com chaves de 2 segmentos
- **WHEN** um titular autenticado ativo envia `PUT https://perfil.arestaclimb.com/api/v1/perfil/midia/avatar.webp` com um WebP válido e depois envia `DELETE https://perfil.arestaclimb.com/api/v1/perfil/midia`
- **THEN** o Worker SHALL gravar em `{autor_id_publico}/avatar.webp` no binding `PERFIL_BUCKET`, responder `avatar_url` no host `https://perfil.arestaclimb.com/{autor_id_publico}/avatar.webp?v={sha256}` e, no `DELETE`, remover todos os objetos sob `{autor_id_publico}/` sem afetar outros autores

#### Scenario: Requisições de mídia em hosts fora de `perfil.arestaclimb.com` não acessam `PERFIL_BUCKET`
- **WHEN** uma requisição `PUT` ou `DELETE` para `/api/v1/perfil/midia/avatar.webp` ou `/api/v1/perfil/midia` chega no roteador principal com host `serving.arestaclimb.com`, `aresta.cc` ou `www.arestaclimb.com`
- **THEN** o Worker SHALL recusar o despacho para `processarRequisicaoMidiaPerfil` (retornando `HTTP 405`) sem gravar nem remover nenhum objeto em `PERFIL_BUCKET`

#### Scenario: Ausência de `PERFIL_BUCKET` falha em modo Fail-Fast com Sentry
- **WHEN** uma requisição autenticada de mídia chega ao Worker sem o binding `PERFIL_BUCKET` configurado
- **THEN** o Worker SHALL relatar erro fatal ao Sentry e responder `HTTP 503` com `erro: "bucket_indisponivel"`

### Requirement: Política dedicada de `robots.txt` em `perfil.arestaclimb.com` e limpeza de `serving.arestaclimb.com`
O Worker `cloudflare/app-links` SHALL responder `User-agent: *\nDisallow: /\n` acompanhado de `X-Robots-Tag: noindex, nofollow` para `GET https://perfil.arestaclimb.com/robots.txt`, e SHALL servir `GET https://serving.arestaclimb.com/robots.txt` sem a diretiva obsoleta `Disallow: /perfil/`.

#### Scenario: Bloqueio total a buscadores em `perfil.arestaclimb.com/robots.txt`
- **WHEN** um cliente solicita `GET https://perfil.arestaclimb.com/robots.txt`
- **THEN** o Worker SHALL responder `HTTP 200` com corpo `User-agent: *\nDisallow: /\n`, `X-Robots-Tag: noindex, nofollow` e `Cache-Control: private, max-age=86400`

#### Scenario: `serving.arestaclimb.com/robots.txt` não expõe diretiva legada de `/perfil/`
- **WHEN** um cliente solicita `GET https://serving.arestaclimb.com/robots.txt`
- **THEN** o Worker SHALL responder `HTTP 200` mantendo as diretivas de arquivos binários/instaladores e sem conter `Disallow: /perfil/`

### Requirement: Migração SQL idempotente de URLs de avatar e enfileiramento comunitário
Uma migração SQL em `supabase/migrations/` SHALL reescrever em corte limpo todas as URLs iniciadas por `https://serving.arestaclimb.com/perfil/` em `public.perfis.avatar_url` e `public.interacoes_comunidade.autor_avatar_url` para `https://perfil.arestaclimb.com/` e enfileirar os `pico_id` afetados em `public.picos_comunidade_pendentes`.

#### Scenario: Contas existentes com avatar legado são migradas e seus picos entram na fila de republicação
- **WHEN** a migração SQL é executada existindo perfis e interações com `https://serving.arestaclimb.com/perfil/{autor_id}/avatar.webp?v={hash}` (inclusive interações com `autor_avatar_url IS NULL`) e perfis com avatar externo OAuth
- **THEN** todas as URLs legadas SHALL ser reescritas para `https://perfil.arestaclimb.com/{autor_id}/avatar.webp?v={hash}`, avatares externos SHALL permanecer intocados e todos os `pico_id` associados aos autores ou interações migradas SHALL constar em `public.picos_comunidade_pendentes`

#### Scenario: Reexecução da migração SQL é idempotente
- **WHEN** a mesma migração SQL é reaplicada após já ter convertido as URLs
- **THEN** nenhuma linha SHALL ser corrompida ou modificada indevidamente e a instrução SHALL concluir sem erros

### Requirement: Utilitário idempotente *one-off* de migração R2 verificada por SHA-256
O utilitário `scripts/migracoes/migrar_midia_perfil_r2.ts` SHALL listar `perfil/` em `aresta-serving`, validar cada chave (`perfil/{autor_id}/{arquivo}.webp`) e conteúdo (`image/webp` + assinatura WebP) em Fail-Fast, copiar para `aresta-perfil` preservando `Content-Type` e `Cache-Control`, confirmar releitura (`Accept-Encoding: identity`) por SHA-256 e metadados, e só apagar a origem com `--limpar-origem` sem `--dry-run`.

#### Scenario: Cópia verificada por SHA-256 preserva metadados e não apaga origem sem `--limpar-origem`
- **WHEN** o utilitário executa sobre objetos válidos `perfil/{autor_id}/avatar.webp` sem `--limpar-origem`
- **THEN** cada objeto SHALL ser baixado com `Accept-Encoding: identity`, validado quanto a `Content-Type: image/webp` e assinatura WebP, copiado para `{autor_id}/avatar.webp` em `aresta-perfil` preservando `Content-Type` e `Cache-Control`, relido no destino com `Accept-Encoding: identity` confirmando igualdade SHA-256 bit a bit e metadados, mantendo intactos os objetos em `aresta-serving`

#### Scenario: Chave fora de 3 segmentos, MIME/WebP inválido ou divergência na releitura aborta em Fail-Fast
- **WHEN** o utilitário encontra chave com menos ou mais de 3 segmentos (como `perfil/` ou `perfil/{id}/avatar.webp/extra.webp`), `autor_id_publico` ou nome `.webp` inválido, `Content-Type` ausente/diferente de `image/webp`, bytes fora da assinatura WebP, ou divergência de SHA-256/metadados na releitura do destino
- **THEN** a execução SHALL falhar imediatamente (Fail-Fast) lançando erro explícito sem remover qualquer objeto da origem, mesmo se `--limpar-origem` tiver sido informado

#### Scenario: Precedência de `--dry-run` sobre `--limpar-origem` e limpeza segura pós-confirmação
- **WHEN** o utilitário executa com `--dry-run` (isolado ou combinado com `--limpar-origem`)
- **THEN** SHALL listar e validar todas as chaves em Fail-Fast sem executar nenhuma escrita ou remoção; e quando executa com `--limpar-origem` (sem `--dry-run`) e 100% das chaves são confirmadas no destino, SHALL remover todas as chaves `perfil/{autor_id}/{arquivo}` de `aresta-serving` apenas após a confirmação integral do lote
