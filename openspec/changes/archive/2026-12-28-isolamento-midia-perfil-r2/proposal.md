# Proposal

## Why

Atualmente as fotos de perfil dos escaladores compartilham o mesmo bucket Cloudflare R2 (`aresta-serving`) e o mesmo domínio (`serving.arestaclimb.com`) usados para distribuir croquis, mapas e instaladores do Editor Desktop. Isso amplia indevidamente o raio de impacto das credenciais do Worker `aresta-app-links` e da Edge Function `processar-exclusoes-agendadas` sobre o catálogo público reconstruível pelo Git, além de dificultar o isolamento dos backups diários criptografados (PMA-0058). A **PMA-0057** aprovada na `main` do `aresta_api` determina o corte limpo imediato — antes do lançamento público de perfis — isolando toda mídia de perfil no bucket dedicado `aresta-perfil` servido em `perfil.arestaclimb.com`.

## What Changes

- **Submódulo `aresta_api`**: atualiza o ponteiro do submódulo para o commit canônico da PMA-0057 (`URL_CDN_MIDIA_PERFIL = "https://perfil.arestaclimb.com"`, chaves R2 em 2 segmentos `{autor_id_publico}/{arquivo}` sem prefixo `perfil/`, e `openapi/midia_perfil.yaml` v2.0.0).
- **BREAKING — Worker `cloudflare/app-links`**:
  - Substitui o binding R2 `SERVING_BUCKET` (`aresta-serving`) por `PERFIL_BUCKET` (`aresta-perfil`), deixando o Worker com zero bindings para `aresta-serving`.
  - Remove a rota `serving.arestaclimb.com/api/v1/perfil/midia*` e adiciona `perfil.arestaclimb.com/api/v1/perfil/midia*` e `perfil.arestaclimb.com/robots.txt` em `wrangler.jsonc`.
  - Restringe o despacho de `/api/v1/perfil/midia*` em `src/index.ts` exclusivamente ao host `url.hostname === "perfil.arestaclimb.com"`, bloqueando acesso a `PERFIL_BUCKET` por hosts irmãos (`aresta.cc`, `serving.arestaclimb.com`, `www.arestaclimb.com`).
  - Inclui `perfil.arestaclimb.com` em `HOSTS_INTERNOS_ROBOTS_BLOQUEADO` (`User-agent: *\nDisallow: /\n` + `X-Robots-Tag: noindex, nofollow`) e remove a diretiva obsoleta `Disallow: /perfil/` de `serving.arestaclimb.com/robots.txt`.
  - Atualiza `servico_midia_perfil_r2.ts` para usar `PERFIL_BUCKET`, `URL_CDN_MIDIA_PERFIL` e chaves `{autor_id_publico}/avatar.webp`.
- **Correção transversal no Worker `cloudflare/painel-api`**:
  - Desacopla `URL_SERVING_CANONICA` em `cloudflare/painel-api/src/sonda_uptime_backends.ts` de `aresta_api/openapi/generated/ts/midia_perfil.ts` (que agora aponta para `https://perfil.arestaclimb.com`), mantendo a sonda `cdn-serving` apontando para `https://serving.arestaclimb.com/v4/indice.binarypb` e preservando o binding `SERVING_BUCKET` legítimo de leitura de croquis.
- **BREAKING — Edge Function `supabase/functions/processar-exclusoes-agendadas`**:
  - Substitui em corte limpo `BUCKET_SERVING_PADRAO` por `BUCKET_PERFIL_PADRAO = "aresta-perfil"`, `urlEndpointR2Serving` por `urlEndpointR2Perfil`, e as variáveis `R2_SERVING_*`/`R2_BUCKET_SERVING` por `R2_PERFIL_ACCOUNT_ID`, `R2_PERFIL_ACCESS_KEY_ID`, `R2_PERFIL_SECRET_ACCESS_KEY`, `R2_BUCKET_PERFIL` e `R2_PERFIL_ENDPOINT_URL`.
  - Atualiza `verificarSaude()` para listar a raiz de `aresta-perfil` (`ListObjectsV2`, `max-keys=1`, sem prefixo `perfil/`) e `removerMidiaPerfil()` para remover chaves sob `{autor_id_publico}/`.
- **Migração SQL idempotente (`supabase/migrations/`)**:
  - Reescreve `public.perfis.avatar_url` e `public.interacoes_comunidade.autor_avatar_url` de `https://serving.arestaclimb.com/perfil/` para `https://perfil.arestaclimb.com/` e enfileira os `pico_id` afetados em `public.picos_comunidade_pendentes`.
- **Script idempotente *one-off* de migração verificada (`scripts/migracoes/`)**:
  - Implementa `cliente_r2_migracao.ts` (+ fake e testes 1:1) e `migrar_midia_perfil_r2.ts` (+ testes 1:1 com `--dry-run` prevalecendo sobre `--limpar-origem`, `Accept-Encoding: identity` na origem e na releitura de destino, validação Fail-Fast de 3 segmentos + `autor_id_publico` + `.webp` + `Content-Type: image/webp` + assinatura WebP, cópia preservando `Content-Type` e `Cache-Control`, verificação bit a bit SHA-256 na releitura e remoção na origem apenas com `--limpar-origem` após 100% de confirmação).
  - Integra `scripts/migracoes` ao `pr-code-validator.yml` (`lint-deno`, job `testar-migracoes-r2` com LCOV 100% encadeado em `validacao-geral`), ao `validador_cabecalhos_spdx_test.ts` e ao `auditor_mutacao.ts`.
- **Harnesses de integração e documentação**:
  - Atualiza `scripts/workerd/integracao_workers_workerd_test.mjs`, `supabase/tests/smoke_exclusao_conta_docker_test.ts`, `cloudflare/app-links/README.md`, `scripts/migracoes/README.md` e `README.md`.

## Capabilities

### New Capabilities
- `isolamento-midia-perfil-r2`: Isolamento físico da mídia de perfil em `aresta-perfil` (`perfil.arestaclimb.com`), restrição por hostname, bloqueio total de robôs de busca na raiz de `perfil.arestaclimb.com`, limpeza de `serving.arestaclimb.com/robots.txt`, migração SQL idempotente de URLs de avatar com enfileiramento comunitário e utilitário *one-off* de migração R2 verificada por SHA-256.

### Modified Capabilities
- `exclusao-conta-carencia`: Atualiza o contrato operacional do Worker `app-links` (host exclusivo `perfil.arestaclimb.com`, binding `PERFIL_BUCKET`) e da Edge Function `processar-exclusoes-agendadas` (credenciais `R2_PERFIL_*`, bucket `aresta-perfil`, prefixo `{autor_id_publico}/` sem pasta `perfil/` e auditoria de saúde na raiz do bucket).

## Impact

- **Governança**: Implementa a **PMA-0057** aprovada na `main` de `aresta_api` (dependente do merge de `aresta-climb/aresta_api#67`).
- **Infraestrutura afetada**: Cloudflare Worker `aresta-app-links`, sonda `cdn-serving` de `cloudflare/painel-api`, bucket R2 `aresta-perfil` (novo), domínio `perfil.arestaclimb.com`, token S3 dedicado da Edge Function `processar-exclusoes-agendadas`, tabela `public.perfis`, `public.interacoes_comunidade`, `public.picos_comunidade_pendentes`, e esteira CI (`pr-code-validator.yml`, `auditor_mutacao.ts`).
- **Inalterados intencionalmente**: o binding `SERVING_BUCKET` (`aresta-serving`) de `cloudflare/painel-api` permanece para leitura do catálogo de croquis; demais Workers e Edge Functions permanecem intocados.
