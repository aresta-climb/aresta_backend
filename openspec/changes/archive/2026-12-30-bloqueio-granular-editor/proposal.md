# Proposal

## Why

Todo o ecossistema Aresta (`aresta_app`, `fixalog` e Aresta Editor Desktop) compartilha a mesma base de identidades `auth.users` no Supabase Auth. Utilizar o banimento global `banned_until` do Supabase para restringir o uso do Aresta Editor por um ex-colaborador ou usuário moderado impede essa pessoa de criar conta, autenticar-se ou sincronizar sua caderneta pessoal como escalador comum no aplicativo móvel (`aresta_app`). Precisamos de um bloqueio granular exclusivo para as superfícies de colaboração e prévia do Editor no servidor (`git-proxy`, `create-pr` e `previa`), controlado via `raw_app_meta_data.editor_bloqueado` (gravável apenas por `service_role`/administrador), que barre inclusive executáveis antigos do Editor sem afetar o uso normal do aplicativo móvel.

> **Governança PMA:** Dispensa explícita de PMA aprovada diretamente pelo mantenedor (`Renato Utsch`) por tratar-se de ajuste interno de segurança e moderação operacional sem alteração de esquemas SQL/Protobuf e sem impacto nos clientes consumidores (`aresta_app` e `fixalog`).

## What Changes

- Introduzir verificação server-side de `app_metadata.editor_bloqueado === true` na camada compartilhada de autenticação das Supabase Edge Functions de colaboração (`supabase/functions/compartilhado/cliente_supabase_controle.ts`), diferenciando token ausente/inválido/expirado (`401`) de conta autenticada com restrição explícita ao Editor (`403`).
- Bloquear com HTTP `403` e mensagem clara em português brasileiro qualquer requisição autenticada de conta com `app_metadata.editor_bloqueado === true` em `supabase/functions/git-proxy` (`GET /info/refs` e `POST /git-receive-pack`) e em `supabase/functions/create-pr` (`POST /functions/v1/create-pr`), antes de qualquer operação no banco `sugestoes_branches` ou na API do GitHub.
- Estender o validador de JWT do Cloudflare Worker `cloudflare/previa` (`cloudflare/previa/src/validador_jwt.ts` e `cloudflare/previa/src/index.ts`) para recusar com HTTP `403` a criação ou reconexão autenticada de sessões de prévia remota (`POST /sessoes` e `GET /ws` com JWT) quando `app_metadata.editor_bloqueado === true` na resposta de `/auth/v1/user`.
- Atualizar os Fakes determinísticos (`ClienteSupabaseControleFake` e testes HTTP do Worker `previa`) e seus testes espelhados 1:1 para cobrir fielmente o payload `app_metadata` do Supabase GoTrue.

## Capabilities

### New Capabilities
- `autorizacao-colaboracao-editor`: Controle granular de permissão de uso dos serviços exclusivos do Aresta Editor Desktop (`git-proxy`, `create-pr` e `previa`) baseado em `app_metadata.editor_bloqueado` do Supabase Auth, preservando o acesso normal da conta aos aplicativos consumidores.

### Modified Capabilities
<!-- Nenhuma capability existente teve seus requisitos alterados; trata-se de nova camada de autorização granular sobre os endpoints do Editor. -->

## Impact

- **Código afetado (`aresta_backend`)**:
  - `supabase/functions/compartilhado/cliente_supabase_controle.ts` (+ `_test.ts`, `_fake.ts`, `_fake_test.ts`)
  - `supabase/functions/git-proxy/index.ts` (+ `index_test.ts`)
  - `supabase/functions/create-pr/index.ts` (+ `index_test.ts`)
  - `cloudflare/previa/src/validador_jwt.ts` (+ `validador_jwt.test.ts` / `index.ts` / `index.test.ts`)
  - Documentação local (`README.md` pertinentes)
- **Banco de dados e contratos**: Zero migrations SQL novas (utiliza `auth.users.raw_app_meta_data` nativo do Supabase GoTrue, imutável pelo usuário final) e compatível com os payloads de erro HTTP `403` já previstos nos clientes do Editor.
- **Outros clientes**: Zero impacto em `aresta_app`, `fixalog`, `app-feedback` ou `midia_perfil`.
