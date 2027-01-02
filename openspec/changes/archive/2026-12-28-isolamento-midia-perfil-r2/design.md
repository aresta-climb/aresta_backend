# Design

## Context

Veja `proposal.md` para a motivação de produto e escopo governado pela **PMA-0057** e seu Anexo Técnico (`aresta_api/pmas/anexos/PMA-0057-anexo-tecnico.md`).

No estado atual do `aresta_backend`:
- O Worker `cloudflare/app-links` tem um único binding R2 (`SERVING_BUCKET` → `aresta-serving`), despacha `ehRotaMidiaPerfil(caminho)` sem filtrar `url.hostname`, atende `serving.arestaclimb.com/api/v1/perfil/midia*` e retorna `Disallow: /perfil/` em `serving.arestaclimb.com/robots.txt`.
- O Worker `cloudflare/painel-api` importa `URL_SERVIDOR_PADRAO as URL_SERVING_CANONICA` de `aresta_api/openapi/generated/ts/midia_perfil.ts` em `src/sonda_uptime_backends.ts` para sondar `HEAD https://serving.arestaclimb.com/v4/indice.binarypb`.
- A Edge Function `supabase/functions/processar-exclusoes-agendadas` consome `R2_SERVING_ACCOUNT_ID`, `R2_SERVING_ACCESS_KEY_ID`, `R2_SERVING_SECRET_ACCESS_KEY`, `R2_BUCKET_SERVING` (`aresta-serving`) e `R2_SERVING_ENDPOINT_URL`, removendo chaves sob `perfil/{autor_id_publico}/` e sondando saúde com `prefix=perfil/`.
- O submódulo `aresta_api` atualizado (PR #67, commit `f1d68d5`) removeu em corte limpo `URL_CDN_SERVING_PERFIL` e `PREFIXO_PASTA_MIDIA_PERFIL`, substituiu por `URL_CDN_MIDIA_PERFIL = "https://perfil.arestaclimb.com"`, atualizou `URL_SERVIDOR_PADRAO` em `midia_perfil.ts` para `"https://perfil.arestaclimb.com"` e mudou `construirChaveR2MidiaPerfil` / `construirPrefixoR2MidiaPerfil` para chaves de 2 segmentos (`{autor_id_publico}/{arquivo}` e `{autor_id_publico}/`).

## Goals / Non-Goals

**Goals:**
- Concluir o corte limpo no `aresta_backend` sem nenhum fallback para `R2_SERVING_*`, `urlEndpointR2Serving`, `SERVING_BUCKET` (no `app-links`) ou prefixo `perfil/` nas rotas vivas.
- Garantir que o Worker `aresta-app-links` não possua nenhum acesso ao bucket `aresta-serving` e restrinja o roteamento de `/api/v1/perfil/midia*` estritamente ao hostname `perfil.arestaclimb.com`.
- Preservar a integridade da sonda `cdn-serving` em `cloudflare/painel-api` desacoplando-a de `midia_perfil.ts`.
- Entregar uma migração SQL idempotente que reescreve URLs legadas tanto em `public.perfis.avatar_url` quanto em `public.interacoes_comunidade.autor_avatar_url`, enfileirando via `UNION` todos os `pico_id` afetados em `public.picos_comunidade_pendentes`.
- Entregar o utilitário *one-off* `scripts/migracoes/migrar_midia_perfil_r2.ts` modularizado (`cliente_r2_migracao.ts` + fake testado + orquestrador CLI) com suporte a credenciais isoladas de origem e destino, validação estrita Fail-Fast (3 segmentos, `image/webp`, assinatura WebP, releitura `Accept-Encoding: identity` com SHA-256 e metadados) e precedência de `--dry-run` sobre `--limpar-origem`, totalmente integrado ao CI (`pr-code-validator.yml`, `validacao-geral`, `validador_cabecalhos_spdx_test.ts` e `auditor_mutacao.ts`).

**Non-Goals:**
- Não cria o sistema de backups PQC para Google Drive (escopo da PMA-0058).
- Não remove nem altera o binding `SERVING_BUCKET` (`aresta-serving`) de `cloudflare/painel-api` (leitura legítima de croquis/catálogo).
- Não executa a migração *one-off* nem provisiona recursos Cloudflare em produção durante o PR (etapas manuais operacionais documentadas no relatório final).

## Decisions

### 1. Reuso e isolamento da camada S3 SigV4 e validações Fail-Fast em `scripts/migracoes/`
- **Decisão**: Criar `scripts/migracoes/cliente_r2_migracao.ts` (reutilizando `PublicadorR2SigV4`, `calcularSha256Hex` e `codificarCaminhoRfc3986` de `supabase/functions/atualizar-dados-dinamicos/publicador_r2_sigv4.ts`) que implementa `ListObjectsV2` paginado, `GetObject` com `Accept-Encoding: identity` retornando `{ corpo, contentType, cacheControl }` (preservando os metadados HTTP exatos sem fallback silencioso), `PutObject` e `DeleteObject`, além de `ClienteR2MigracaoFake` testado 1:1.
- **Invariantes Fail-Fast obrigatórias em `migrar_midia_perfil_r2.ts`**:
  1. **Validação estrita de 3 segmentos**: cada chave listada sob `perfil/` é dividida por `/`; exige `segmentos.length === 3 && segmentos[0] === "perfil"`, seguido de `validarAutorIdPublico(segmentos[1])` e `validarNomeArquivoMidiaPerfil(segmentos[2])`. Qualquer chave fora desse formato (ex.: `perfil/`, `perfil/{id}`, `perfil/{id}/avatar.webp/extra.webp`) lança erro imediato.
  2. **Validação de mídia na origem (sem fallback silencioso)**: `GetObject` na origem envia `Accept-Encoding: identity`, exige que `Content-Type` normalizado (sem parâmetros opcionais após `;`, em minúsculas) seja exatamente `image/webp` e que os bytes passem em `validarAssinaturaWebp(bytes)`. Caso contrário, aborta em Fail-Fast.
  3. **Releitura de confirmação no destino (`Accept-Encoding: identity`)**: após o `PutObject` preservando `Content-Type` e `Cache-Control`, executa `GetObject` no destino com `Accept-Encoding: identity`, recalculando o SHA-256 dos bytes relidos e comparando: (a) igualdade exata do digest SHA-256 bit a bit; (b) preservação de `Content-Type` normalizado (`image/webp`); e (c) igualdade de `Cache-Control` quando presente na origem. Qualquer divergência lança erro imediato sem remover nenhum objeto da origem.
  4. **Precedência de `--dry-run` sobre `--limpar-origem`**: quando `--dry-run` está ativo (mesmo se `--limpar-origem` também for passado), a rotina lista e valida em Fail-Fast todas as chaves na origem, mas executa zero `PutObject` e zero `DeleteObject`. Sem `--dry-run`, `--limpar-origem` só remove as chaves `perfil/{autor_id}/{arquivo}` de `aresta-serving` em uma segunda passagem após 100% do lote ter sido gravado e confirmado no destino.
- **Privilégio mínimo**: A CLI exige explicitamente os dois conjuntos de credenciais (`R2_ORIGEM_ACCOUNT_ID`, `R2_ORIGEM_ACCESS_KEY_ID`, `R2_ORIGEM_SECRET_ACCESS_KEY` e `R2_DESTINO_ACCOUNT_ID`, `R2_DESTINO_ACCESS_KEY_ID`, `R2_DESTINO_SECRET_ACCESS_KEY`), com buckets padrão `aresta-serving` / `aresta-perfil` e endpoints opcionais de teste local `R2_ORIGEM_ENDPOINT_URL` / `R2_DESTINO_ENDPOINT_URL`.

### 2. Restrição explícita de hostname no roteador principal do Worker `app-links`
- **Decisão**: Em `cloudflare/app-links/src/index.ts`, despachar para `processarRequisicaoMidiaPerfil` apenas quando `url.hostname === "perfil.arestaclimb.com" && ehRotaMidiaPerfil(caminho)`.
- **Justificativa**: `app-links` atende múltiplos hosts (`aresta.cc`, `www.aresta.cc`, `app.arestaclimb.com`, `www.arestaclimb.com`, `serving.arestaclimb.com`, `perfil.arestaclimb.com`). Sem checar `url.hostname`, um `PUT`/`DELETE` enviado para `aresta.cc/api/v1/perfil/midia/avatar.webp` ou `serving.arestaclimb.com/api/v1/perfil/midia` alcançaria `PERFIL_BUCKET`. Manter `processarRequisicaoMidiaPerfil` agnóstico de host preserva o `Deno.serve` local (`127.0.0.1`) no smoke test Docker.

### 3. Desacoplamento da sonda `cdn-serving` em `cloudflare/painel-api/src/sonda_uptime_backends.ts`
- **Decisão**: Substituir o import acoplado `URL_SERVIDOR_PADRAO as URL_SERVING_CANONICA` (de `midia_perfil.ts`, que agora é `https://perfil.arestaclimb.com`) por uma constante local explícita `const URL_SERVING_CANONICA = "https://serving.arestaclimb.com";` (mesmo padrão adotado em `cloudflare/app-links/src/cliente_serving_cdn.ts` e `supabase/functions/atualizar-dados-dinamicos/tipos_clima.ts`).

### 4. Verificação de saúde (`verificarSaude`) em `ClienteMidiaR2SigV4`
- **Decisão**: Como `aresta-perfil` é um bucket exclusivo de mídia de perfil sem subpasta `perfil/`, `verificarSaude()` executa `ListObjectsV2` com `max-keys=1` na raiz do bucket (omitindo o query param `prefix` quando vazio), validando conectividade e escopo do token `R2_PERFIL_*` sem criar/modificar nenhum objeto.

### 5. Migração SQL reescrevendo `perfis.avatar_url` e `interacoes_comunidade.autor_avatar_url`
- **Decisão**: A migração `supabase/migrations/20261228170000_migrar_avatar_url_perfil_r2.sql` executa em uma única instrução CTE atômica:
  1. `perfis_migrados`: `UPDATE public.perfis SET avatar_url = regexp_replace(avatar_url, '^https://serving\.arestaclimb\.com/perfil/', 'https://perfil.arestaclimb.com/') WHERE avatar_url LIKE 'https://serving.arestaclimb.com/perfil/%' RETURNING autor_id_publico`
  2. `interacoes_migradas`: `UPDATE public.interacoes_comunidade SET autor_avatar_url = regexp_replace(autor_avatar_url, '^https://serving\.arestaclimb\.com/perfil/', 'https://perfil.arestaclimb.com/') WHERE autor_avatar_url LIKE 'https://serving.arestaclimb.com/perfil/%' RETURNING pico_id`
  3. `INSERT INTO public.picos_comunidade_pendentes (pico_id, marcado_em)` alimentado pelo `UNION` explícito entre `SELECT i.pico_id FROM public.interacoes_comunidade i JOIN perfis_migrados pm ON pm.autor_id_publico = i.autor_id_publico` e `SELECT im.pico_id FROM interacoes_migradas im`, com `ON CONFLICT (pico_id) DO UPDATE SET marcado_em = now()`.
- **Justificativa**: Garante enfileiramento mesmo para autores cujo `perfis.avatar_url` era legado mas cujas interações antigas tinham `autor_avatar_url IS NULL`, além de eliminar URLs mortas hidratadas lidas em "Meus Alertas".

### 6. Integração completa de `scripts/migracoes/` nos gates de CI e mutação
- **Decisão**:
  - Adicionar `scripts/migracoes` ao `lint-deno` de `.github/workflows/pr-code-validator.yml`.
  - Criar job `testar-migracoes-r2` em `pr-code-validator.yml` com cobertura LCOV `--min-linhas 99 --min-branches 98 --critico cliente_r2_migracao.ts:100` (100% de todas as linhas/branches alcançáveis; o único bloco não executado em testes unitários é o guarda `if (import.meta.main)` de 2 linhas, seguindo o padrão de `validador_cobertura_lcov.ts:98`), encadeando `testar-migracoes-r2` em `validacao-geral` (`needs` + `RES_MIGRACOES`).
  - Adicionar `--critico servico_midia_perfil_r2.ts:100` (em `testar-cloudflare-workers`) e `--critico cliente_midia_r2_sigv4.ts:100` (em `testar-supabase-functions`) em `pr-code-validator.yml`.
  - Adicionar teste de escopo `scripts/migracoes` e verificação de `RES_MIGRACOES` em `validador_cabecalhos_spdx_test.ts`.
  - Adicionar `caminho.startsWith("scripts/migracoes/")` em `resolverAlvosModificados` de `supabase/functions/compartilhado/auditor_mutacao.ts` (+ teste em `auditor_mutacao_test.ts`).

## Matriz de Integração Transversal

| Ponto de Integração no Repositório | Estado Atual | Ação Obrigatória neste PR |
| :--- | :--- | :--- |
| `aresta_api` (submódulo) | Aponta para `63bcad0` (`URL_CDN_SERVING_PERFIL`) | Atualizar ponteiro para `f1d68d5` (PR #67 da PMA-0057) |
| `cloudflare/app-links/wrangler.jsonc` | `SERVING_BUCKET` (`aresta-serving`), rota `serving.../api/v1/perfil/midia*` | Trocar para `PERFIL_BUCKET` (`aresta-perfil`), rotas `perfil.arestaclimb.com/api/v1/perfil/midia*` e `perfil.arestaclimb.com/robots.txt`, manter `preview_urls: false` |
| `cloudflare/app-links/src/index.ts` | Despacha `ehRotaMidiaPerfil` sem validar host; `HOSTS_INTERNOS_ROBOTS_BLOQUEADO` sem `perfil.`; `CONTEUDO_ROBOTS_TXT_SERVING` com `Disallow: /perfil/` | Restringir despacho de mídia a `url.hostname === "perfil.arestaclimb.com"`; adicionar `"perfil.arestaclimb.com"` ao `Set` bloqueado; remover `"Disallow: /perfil/"` de `serving.` |
| `cloudflare/app-links/src/servico_midia_perfil_r2.ts` | Usa `SERVING_BUCKET` e `URL_CDN_SERVING_PERFIL` | Trocar para `PERFIL_BUCKET` e `URL_CDN_MIDIA_PERFIL` (100% linhas e branches) |
| `cloudflare/app-links/test/*` | Testa `SERVING_BUCKET`, `perfil/{id}/...` e `Disallow: /perfil/` | Atualizar todos os testes para `PERFIL_BUCKET`, `{id}/...`, host exclusivo `perfil.arestaclimb.com` (rejeitando `serving.arestaclimb.com` e `aresta.cc`), `perfil.arestaclimb.com/robots.txt` e ausência de `Disallow: /perfil/` em `serving.` |
| `cloudflare/painel-api/src/sonda_uptime_backends.ts` | Importa `URL_SERVIDOR_PADRAO as URL_SERVING_CANONICA` de `midia_perfil.ts` | Definir `const URL_SERVING_CANONICA = "https://serving.arestaclimb.com";` preservando a sonda `cdn-serving` (`HEAD https://serving.arestaclimb.com/v4/indice.binarypb`) e mantendo o binding `SERVING_BUCKET` do painel intacto |
| `scripts/workerd/integracao_workers_workerd_test.mjs` | Sobe `app-links` com `r2Buckets: ["SERVING_BUCKET"]` e testa `serving.../api/v1/perfil/midia/avatar.webp` | Atualizar para `r2Buckets: ["PERFIL_BUCKET"]`, testar `perfil.arestaclimb.com/api/v1/perfil/midia/avatar.webp` (`401`), `serving.arestaclimb.com/api/v1/perfil/midia/avatar.webp` (`405`), `perfil.arestaclimb.com/robots.txt` (`Disallow: /` + `X-Robots-Tag`) e `serving.arestaclimb.com/robots.txt` (sem `/perfil/`) |
| `supabase/functions/processar-exclusoes-agendadas/*` | `BUCKET_SERVING_PADRAO`, `R2_SERVING_*`, `urlEndpointR2Serving`, `PREFIXO_PASTA_MIDIA_PERFIL` | Corte limpo para `BUCKET_PERFIL_PADRAO = "aresta-perfil"`, `R2_PERFIL_*`, `R2_BUCKET_PERFIL`, `R2_PERFIL_ENDPOINT_URL`, `urlEndpointR2Perfil` e `verificarSaude()` na raiz do bucket (`max-keys=1`) |
| `supabase/migrations/` | Sem migração de rewrite de `avatar_url` | Nova migração `20261228170000_migrar_avatar_url_perfil_r2.sql` (SPDX MPL-2.0) com CTE + `UNION` em `picos_comunidade_pendentes` |
| `supabase/tests/smoke_exclusao_conta_docker_test.ts` | Sobe Worker com `SERVING_BUCKET`, S3 local em `/aresta-serving`, chaves `perfil/{id}/...`, env `R2_SERVING_*`, `urlEndpointR2Serving` | Atualizar para `PERFIL_BUCKET`, `/aresta-perfil`, `{id}/...`, `R2_PERFIL_*`, `urlEndpointR2Perfil` e adicionar verificação real da migração SQL contra linhas com URL legada no Postgres Docker |
| `scripts/migracoes/` | Não existe | Criar `cliente_r2_migracao.ts` + fake + testes 1:1 + `migrar_midia_perfil_r2.ts` + testes 1:1 (100% linhas e branches + jornada E2E contra servidores HTTP S3 locais) + `scripts/migracoes/README.md` |
| `.github/workflows/pr-code-validator.yml` e `validador_cabecalhos_spdx_test.ts` | Não cobrem `scripts/migracoes/` nem travam críticos `servico_midia_perfil_r2.ts` / `cliente_midia_r2_sigv4.ts` | Incluir `scripts/migracoes` no `lint-deno`, job `testar-migracoes-r2` (LCOV 100%/100%) encadeado em `validacao-geral` (`RES_MIGRACOES`), travar críticos `:100` e atualizar `validador_cabecalhos_spdx_test.ts` |
| `supabase/functions/compartilhado/auditor_mutacao.ts` e `auditor_mutacao_test.ts` | `resolverAlvosModificados` cobre apenas `supabase/functions/`, `gcp/vm-servicos/` e `scripts/datalake/` | Incluir `scripts/migracoes/` em `resolverAlvosModificados` + teste unitário espelhado |
| `supabase/functions/compartilhado/verificador_smoke_borda.ts` | Monitora `arestaclimb.com` e Workers existentes | **N/A para este PR** (o domínio `perfil.arestaclimb.com` só responde em produção após o passo manual de criação do bucket e Custom Domain; incluir antes derrubaria o cron diário `smoke-pos-deploy-borda.yml` antes do provisionamento — registrado como etapa pós-provisionamento) |
| `supabase/functions/compartilhado/validador_arquitetura_testes_test.ts` | Audita espelhamento 1:1, isolamento de Fakes e `preview_urls: false` | Manter 0 violações e 0 débitos legados |
| `README.md` e `cloudflare/app-links/README.md` | Documentam `R2_SERVING_*` e `serving.arestaclimb.com/api/v1/perfil/midia*` | Atualizar documentação de variáveis (`README.md:20,41,97-98,111`), rotas e comandos de teste (incluindo `scripts/migracoes/`) |

### Verificação Ponta a Ponta e Harnesses
- **Jornada Ponta a Ponta (Workers em `workerd`/Miniflare 5)**: `wrangler deploy --dry-run` + `node --test scripts/workerd/executor_workerd_test.mjs scripts/workerd/integracao_workers_workerd_test.mjs` para `app-links` e `painel-api`.
- **Jornada Ponta a Ponta (Migração R2)**: teste em `migrar_midia_perfil_r2_test.ts` exercitando `executarCliMigracaoMidiaPerfil` contra micro-servidores HTTP S3 reais (`Deno.serve`) simulando origem `aresta-serving` e destino `aresta-perfil` com verificação SigV4, `Accept-Encoding: identity` (origem e destino), validação Fail-Fast de 3 segmentos + MIME/WebP, preservação de `Content-Type`/`Cache-Control`, SHA-256, `--dry-run` prevalecendo sobre `--limpar-origem`, divergência Fail-Fast e `--limpar-origem`.
- **Smoke Test Pós-Build / Docker**: `supabase/tests/smoke_exclusao_conta_docker_test.ts` validando Worker `app-links` (`PERFIL_BUCKET`) + `processar-exclusoes-agendadas` (`R2_PERFIL_*`) + migração SQL real no Postgres Docker.
- **Harnesses de caos/escala UI**: `N/A` — alteração exclusivamente de infraestrutura serverless/CLI sem componentes de UI ou processamento sobre coleções grandes em memória na interface.

## Risks / Trade-offs

- **[Janela de transição no deploy de `processar-exclusoes-agendadas`]** → O workflow `deploy-functions.yml` executa `smoke-pos-deploy-exclusao` (`dry_run: true`) imediatamente após o merge na `main`. Portanto, **antes** do merge deste PR na `main`, o operador deve provisionar o bucket `aresta-perfil`, o Custom Domain `perfil.arestaclimb.com`, o R2 API Token restrito e configurar os secrets `R2_PERFIL_ACCOUNT_ID`, `R2_PERFIL_ACCESS_KEY_ID` e `R2_PERFIL_SECRET_ACCESS_KEY` no Supabase Secrets (documentado claramente nos passos manuais de infraestrutura do relatório final).
- **[Remoção acidental antes da migração SQL]** → O script `migrar_midia_perfil_r2.ts` nunca remove objetos da origem por padrão e dá precedência absoluta a `--dry-run`; exige a flag explícita `--limpar-origem` sem `--dry-run`, que só executa após 100% dos objetos terem sido copiados e validados bit a bit via releitura SHA-256 + metadados no destino.
- **[Deploy prematuro de `verificador_smoke_borda.ts`]** → Não adicionamos `https://perfil.arestaclimb.com/robots.txt` em `ALVOS_SMOKE_BORDA_OFICIAIS` neste PR para evitar falso negativo no cron diário antes do DNS/Custom Domain estar propagado; documentamos como verificação pós-deploy.

## Migration Plan

1. **Pré-requisito manual antes do merge na `main`**:
   - Criar bucket R2 `aresta-perfil` e conectar Custom Domain `perfil.arestaclimb.com`.
   - Criar R2 API Token (`Object Read & Write`) restrito apenas ao bucket `aresta-perfil`.
   - Configurar secrets `R2_PERFIL_ACCOUNT_ID`, `R2_PERFIL_ACCESS_KEY_ID` e `R2_PERFIL_SECRET_ACCESS_KEY` nas Supabase Edge Functions (e posteriormente remover os antigos `R2_SERVING_*`).
2. **Migração *one-off* de mídia existente**:
   - Executar `deno run --allow-net --allow-env --config supabase/functions/deno.json scripts/migracoes/migrar_midia_perfil_r2.ts --dry-run` e depois sem `--dry-run` (sem `--limpar-origem`) para copiar e verificar 100% dos objetos por SHA-256.
3. **Merge e deploy**:
   - Mergear `aresta_api#67` → atualizar submódulo → mergear PR do `aresta_backend` (aplica migration SQL e deploy da Edge Function) → publicar `cloudflare/app-links` (`npx wrangler deploy`) → mergear PRs dos clientes (`aresta_db`, `aresta_app`, `fixalog`).
4. **Limpeza pós-validação**:
   - Após confirmar operação normal em produção e republicação comunitária (~10 min), executar `migrar_midia_perfil_r2.ts --limpar-origem` e revogar o R2 API Token antigo de `aresta-serving`.
