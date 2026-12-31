# Tasks

## 1. Camada Compartilhada de Autenticação das Edge Functions (`compartilhado`)

- [x] 1.1 Estender `UsuarioAuthFake` em `supabase/functions/compartilhado/cliente_supabase_controle_fake.ts` com suporte a `app_metadata` e adicionar testes comportamentais espelhados em `cliente_supabase_controle_fake_test.ts`, verificando com `deno test supabase/functions/compartilhado/cliente_supabase_controle_fake_test.ts`.
- [x] 1.2 Escrever testes TDD (*Red* → *Green*) em `supabase/functions/compartilhado/cliente_supabase_controle_test.ts` e implementar `possuiBloqueioEditor`, `MENSAGEM_CONTA_BLOQUEADA_EDITOR` e o campo `editorBloqueado` em `validarTokenJwt` (`cliente_supabase_controle.ts`) sem consultar `public.perfis` quando `editor_bloqueado === true`, verificando 100% de cobertura comportamental do módulo via `deno test --coverage`.

## 2. Bloqueio HTTP 403 em `git-proxy` e `create-pr`

- [x] 2.1 Adicionar testes TDD (*Red* → *Green*) em `supabase/functions/git-proxy/index_test.ts` (cobrindo `GET /info/refs`, `POST /git-receive-pack` e ausência de reporte ao Sentry) e implementar a recusa HTTP `403` imediata para `usuario.editorBloqueado` em `supabase/functions/git-proxy/index.ts`, verificando aprovação e cobertura com `deno test supabase/functions/git-proxy/index_test.ts`.
- [x] 2.2 Adicionar testes TDD (*Red* → *Green*) em `supabase/functions/create-pr/index_test.ts` (cobrindo corpo JSON `ErroColaboracao` com status `403`, ausência de chamadas ao GitHub/`sugestoes_branches` e zero reporte ao Sentry) e implementar a recusa HTTP `403` em `supabase/functions/create-pr/index.ts`, atualizando documentação pertinente em `README.md` se aplicável e verificando com `deno test supabase/functions/create-pr/index_test.ts`.

## 3. Bloqueio HTTP 403 no Worker Cloudflare `previa`

- [x] 3.1 Adicionar testes TDD (*Red* → *Green*) para `app_metadata.editor_bloqueado === true` no validador JWT e nas rotas autenticadas (`POST /sessoes` e `GET /ws` com `Authorization`) de `cloudflare/previa/src/` e implementar o retorno `editorBloqueado: true` em `cloudflare/previa/src/validador_jwt.ts` (`tipos.ts`) e status HTTP `403` em `cloudflare/previa/src/index.ts`, verificando 100% dos testes e thresholds de cobertura do Worker `previa`.

## 4. Verificação Integrada de Qualidade e Guardrails do Repositório

- [x] 4.1 Executar a suíte completa das Edge Functions, validadores arquiteturais (`validador_cabecalhos_spdx_test.ts`, `validador_arquitetura_testes_test.ts`, `validador_cobertura_lcov_test.ts`) e testes do Worker `previa`, confirmando 100% de aprovação e zero regressões antes da abertura do Pull Request.

## Workflow follow-up

- Abrir Pull Request em `aresta-climb/aresta_backend` com commits assinados via DCO (`git commit -s`) e seção `## Governança PMA` contendo literalmente `- [x] **Dispensa PMA**`.
- Arquivar a mudança OpenSpec (`openspec archive bloqueio-granular-editor`) conforme o fluxo do repositório e aguardar confirmação do mantenedor para merge e posterior atualização de `raw_app_meta_data` no Supabase.
