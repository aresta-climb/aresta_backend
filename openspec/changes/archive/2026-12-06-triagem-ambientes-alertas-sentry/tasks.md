# Tasks

## 1. Ícones WebP e Identidade Visual dos 3 Canais

- [x] 1.1 Gerar 3 ícones WebP `256x256` distintos para os canais (`incidentes_prod`, `bugs_pre_prod` e `comunidade_prs`), atualizar `cloudflare/alertas/src/icones_alertas_webp.ts` e validar a integridade dos cabeçalhos RIFF/WEBP e tamanhos com `deno test -A cloudflare/alertas/test/icones_alertas_webp.test.ts`

## 2. Verificador de Publicação nas Lojas Mobile (Google Play + App Store Connect + Cache KV)

- [x] 2.1 Implementar o Fake determinístico `cloudflare/alertas/src/verificador_lojas_publicacao_fake.ts` e seu teste espelhado 1:1 `cloudflare/alertas/test/verificador_lojas_publicacao_fake.test.ts`, verificando com `deno test -A cloudflare/alertas/test/verificador_lojas_publicacao_fake.test.ts`
- [x] 2.2 Implementar `cloudflare/alertas/src/verificador_lojas_publicacao.ts` (assinatura JWT RS256 Google Play API v3, JWT ES256 App Store Connect API v1 via `crypto.subtle` e cache de 15 min no KV) com TDD em `cloudflare/alertas/test/verificador_lojas_publicacao.test.ts`, verificando 100% de cobertura do módulo

## 3. Classificador de Ambiente, Severidade e Promoção Monotônica (High-Water Mark)

- [x] 3.1 Implementar `cloudflare/alertas/src/classificador_ambiente_sentry.ts` (regras `dev`/`caos`, `simulador`/`robo_loja`, `canal` do `aresta_db`, integração com verificador de lojas, formatação dos 6 títulos/labels/cores/prioridades e cálculo monotônico *High-Water Mark*) com TDD em `cloudflare/alertas/test/classificador_ambiente_sentry.test.ts`, verificando 100% de cobertura do módulo

## 4. Clientes Sentry e GitHub App e Roteamento em 3 Canais no Worker

- [x] 4.1 Estender `cloudflare/alertas/src/cliente_notificacao_fake.ts` (e seu teste espelhado `cloudflare/alertas/test/cliente_notificacao_fake.test.ts`) para suportar consulta do último evento de Issue no Sentry, sincronização idempotente de paleta de labels no GitHub, upsert/promoção monotônica por `ID_SENTRY` e fila de retentativas com 3 categorias de canal, verificando com `deno test -A cloudflare/alertas/test/cliente_notificacao_fake.test.ts`
- [x] 4.2 Atualizar `cloudflare/alertas/src/index.ts`, `cloudflare/alertas/wrangler.jsonc` e `cloudflare/alertas/test/index.test.ts` para enriquecer webhooks do Sentry com o último evento, aplicar promoção monotônica na abertura/reabertura/recorrência, servir os 3 ícones WebP e rotear notificações entre `incidentes-prod`, `bugs-pre-prod` e `comunidade-e-prs` sem duplicidade, validando 100% de cobertura comportamental em `cloudflare/alertas/`

## 5. Documentação de Acompanhamento Móvel e Deploy Operacional

- [x] 5.1 Criar `docs/acompanhamento_alertas_celular.md` com instruções completas para assinar e configurar os 3 tópicos no `ntfy` (`ntfy.arestaclimb.com`) e acompanhar os 3 canais no Discord, referenciando o guia em `README.md` e verificando que os links e caminhos existem
- [x] 5.2 Garantir conformidade de cabeçalhos SPDX MPL-2.0 em todo o repositório, executar a suíte completa de testes e cobertura do `aresta_backend` e publicar o secret `DISCORD_WEBHOOK_COMUNIDADE_URL` e o deploy do `aresta-alertas-worker` na Cloudflare

## Workflow follow-up

- Sincronizar a spec delta para `openspec/specs/roteamento-alertas-ambientes/spec.md` e arquivar a change com `openspec-archive-change`.
- Realizar commit assinado (`-s`) e `git push` para `origin/main` garantindo ausência absoluta de segredos versionados.
