# Design

## Context

Consultar `proposal.md` para a motivação completa. Atualmente:
- `supabase/functions/compartilhado/cliente_supabase_controle.ts` expõe `validarTokenJwt(token, clientePersonalizado)` retornando `DadosUsuarioAutenticado | null`. Quando retorna `null`, `git-proxy` e `create-pr` respondem `401 Unauthorized` indistintamente.
- `cloudflare/previa/src/validador_jwt.ts` expõe `validarTokenJwt(tokenOuCabecalho, ambiente)` consultando `GET ${supabaseUrl}/auth/v1/user`, verificando `banned_until` e retornando `DadosUsuarioAutenticado | null` (mapeado para `401` em `cloudflare/previa/src/index.ts`).
- `auth.users.raw_app_meta_data` no Supabase Postgres é exposto pelo GoTrue como `user.app_metadata` nas respostas de `/auth/v1/user` e `supabase.auth.getUser(jwt)`, sendo protegido nativamente pelo GoTrue contra escrita pelo próprio usuário (`PUT /auth/v1/user` com JWT de usuário só altera `user_metadata`, jamais `app_metadata`).

## Goals / Non-Goals

**Goals:**
- Garantir bloqueio server-side determinístico (`HTTP 403`) em 100% dos endpoints exclusivos do Aresta Editor Desktop (`git-proxy`, `create-pr` e `previa`), cobrindo inclusive versões antigas do Editor já instaladas em máquinas de usuários ou clientes modificados.
- Preservar `HTTP 401` estritamente para falha de autenticação (token ausente, malformado, expirado ou banido globalmente) e usar `HTTP 403` para conta autenticada porém bloqueada no Editor (`app_metadata.editor_bloqueado === true`).
- Exigir zero migrations SQL e zero impacto nas rotas consumidas por `aresta_app` e `fixalog` (`public.perfis`, `public.cadenas`, `app-feedback`, `midia_perfil`, `fixalog`).

**Non-Goals:**
- Criar interface administrativa visual de bloqueio no Painel Aresta nesta mudança (a marcação administrativa é aplicada diretamente via `raw_app_meta_data` no Supabase).
- Bloquear envio de feedbacks de escalador no aplicativo móvel (`app-feedback`) ou leitura pública de catálogos/croquis (`catalogo`, `serving`).

## Decisions

### 1. Uso de `auth.users.raw_app_meta_data.editor_bloqueado` em vez de nova tabela/coluna em `public.perfis`
- **Decisão**: Ler `user.app_metadata?.editor_bloqueado === true` diretamente do objeto `user` já retornado por `auth.getUser(jwt)` / `GET /auth/v1/user`.
- **Alternativas consideradas**:
  - *Coluna `editor_bloqueado` em `public.perfis`*: exigiria migration SQL, atualização de RLS/contratos OpenAPI de `perfil.yaml`, e falharia para usuários que ainda não criaram linha em `public.perfis` (onboarding pendente) ou exigiria query extra no Worker `previa` (que hoje não consulta `public.perfis`).
- **Racional**: `raw_app_meta_data` já trafega na mesma chamada `/auth/v1/user` que `git-proxy`, `create-pr` e `previa` já executam em toda requisição autenticada (custo zero de latência e zero I/O adicional), funciona mesmo antes do onboarding em `public.perfis` e não pode ser adulterado pelo cliente.

### 2. Modelagem explícita do estado `editorBloqueado` sem quebrar assinaturas existentes desnecessariamente
- **Decisão**:
  - Em `supabase/functions/compartilhado/cliente_supabase_controle.ts`, adicionar `editorBloqueado?: boolean` em `DadosUsuarioAutenticado` (preenchido com `usuario.app_metadata?.editor_bloqueado === true`, além de função pura auxiliar `possuiBloqueioEditor(appMetadata)` e constante `MENSAGEM_CONTA_BLOQUEADA_EDITOR`). Assim `validarTokenJwt` continua retornando `null` para `401` e retorna `DadosUsuarioAutenticado` com `editorBloqueado: true` quando autenticado porém restrito; `git-proxy` e `create-pr` checam `if (usuario.editorBloqueado)` logo após `if (!usuario)` e retornam `403` imediatamente (sem consultar `perfis` desnecessariamente quando já bloqueado!).
  - Em `cloudflare/previa/src/tipos.ts` e `cloudflare/previa/src/validador_jwt.ts`, adicionar `editorBloqueado?: boolean` em `DadosUsuarioAutenticado` quando `userJson.app_metadata?.editor_bloqueado === true`, e em `cloudflare/previa/src/index.ts` retornar `criarRespostaJson({ erro: MENSAGEM_CONTA_BLOQUEADA_EDITOR }, 403)` nos dois pontos autenticados do Editor (`POST /sessoes` e `GET /ws` com `tokenHeader`).
- **Racional**: Mantém compatibilidade limpa com a injeção de dependência (`contexto?.validarJwt`) nos testes existentes de `git-proxy` e `create-pr`, evita qualquer query extra em `public.perfis` para contas bloqueadas no Editor e não reporta recusas `403` de moderação ao Sentry.

### 3. Matriz de Integração Transversal (`aresta_backend`)

| Superfície / Fluxo | Comportamento com `editor_bloqueado: true` | Impacto em não modificados |
| :--- | :--- | :--- |
| `git-proxy` (`GET /info/refs`, `POST /git-receive-pack`) | Retorna HTTP `403` texto em PT-BR antes de ler `pkt-line`, `sugestoes_branches` ou chamar GitHub. | Contas normais seguem fluxo idêntico. |
| `create-pr` (`POST /functions/v1/create-pr`) | Retorna HTTP `403` JSON `ErroColaboracao` antes de ler body/branch ou chamar GitHub. | Contas normais seguem fluxo idêntico. |
| `cloudflare/previa` (`POST /sessoes`, `GET /ws` com Bearer) | Retorna HTTP `403` JSON antes de criar Durable Object ou gravar auditoria. | Consumo de prévia pelo celular via código/ticket de outros autores permanece intacto. |
| `aresta_app` / `fixalog` / `app-feedback` / `midia_perfil` | Nenhum bloqueio: login OTP, perfil, caderneta PowerSync e feedbacks do app funcionam normalmente. | Zero arquivos alterados nessas superfícies. |
| Observabilidade Sentry | Recusa `403` de moderação não chama `relatarErroSentry`. | Erros `500` e falhas do GitHub continuam reportados normalmente. |

## Risks / Trade-offs

- **[Risco] Usuário já possui sessão ativa aberta em Editor antigo no momento da troca de `banned_until` para `editor_bloqueado`** → **Mitigação**: Como `git-proxy`, `create-pr` e `previa` consultam `auth.getUser` / `/auth/v1/user` em tempo real no Supabase GoTrue a cada requisição (e não apenas claims estáticas de JWT), o bloqueio entra em vigor instantaneamente mesmo para JWTs emitidos antes da alteração.
- **[Risco] Cabeçalhos SPDX obrigatórios no CI do `aresta_backend`** → **Mitigação**: Todos os arquivos `.ts` e `.yaml` (incluindo `.openspec.yaml`) mantêm cabeçalho SPDX `MPL-2.0` validado por `validador_cabecalhos_spdx_test.ts`.

## Migration Plan

1. Fazer merge e deploy das Edge Functions (`git-proxy`, `create-pr`) e do Worker `previa` com a validação de `app_metadata.editor_bloqueado`.
2. Somente **após** o deploy em produção estar ativo, executar no Supabase SQL Editor a transição atômica da conta moderada:
   ```sql
   UPDATE auth.users
   SET banned_until = NULL,
       raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb) || '{"editor_bloqueado": true}'::jsonb
   WHERE email = '<email_do_usuario>';
   ```
3. **Rollback**: Caso necessário, basta reaplicar `banned_until` na conta específica ou reverter o commit sem qualquer migração de banco a desfazer.
