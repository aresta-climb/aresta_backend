# autorizacao-colaboracao-editor Specification

## Purpose

Controlar de forma granular, no servidor, a permissão de contas autenticadas no Supabase Auth para utilizar os serviços exclusivos de submissão colaborativa e prévia ao vivo do Aresta Editor Desktop (`git-proxy`, `create-pr` e `previa`), sem restringir o uso normal da mesma conta nos aplicativos consumidores do ecossistema.

## Requirements

### Requirement: Bloqueio granular server-side por `app_metadata.editor_bloqueado` nas Edge Functions de colaboração
Os endpoints de colaboração do Aresta Editor Desktop (`git-proxy` e `create-pr`) MUST inspecionar `app_metadata.editor_bloqueado` retornado pela validação server-side do Supabase Auth e SHALL rejeitar a operação com HTTP `403` em português brasileiro sempre que seu valor for estritamente `true`, antes de acessar `sugestoes_branches` ou a API do GitHub.

#### Scenario: Conta com `editor_bloqueado: true` é barrada com HTTP 403 no `git-proxy`
- **WHEN** um usuário autenticado com JWT válido cujo registro no Supabase Auth contém `app_metadata.editor_bloqueado = true` envia `GET /functions/v1/git-proxy/info/refs?service=git-receive-pack` ou `POST /functions/v1/git-proxy/git-receive-pack`
- **THEN** o serviço SHALL retornar HTTP `403` com mensagem em português informando que a conta não está habilitada para utilizar o Aresta Editor, sem registrar branch e sem encaminhar tráfego ao GitHub

#### Scenario: Conta com `editor_bloqueado: true` é barrada com HTTP 403 no `create-pr`
- **WHEN** um usuário autenticado com JWT válido cujo registro no Supabase Auth contém `app_metadata.editor_bloqueado = true` envia `POST /functions/v1/create-pr`
- **THEN** o serviço SHALL retornar HTTP `403` com corpo JSON `{"erro": ...}` em português informando a restrição de acesso ao Aresta Editor, sem consultar o GitHub e sem abrir ou atualizar Pull Request

#### Scenario: Conta sem `editor_bloqueado` ou com valor diferente de `true` mantém fluxo normal
- **WHEN** um usuário autenticado com JWT válido não possui a chave `editor_bloqueado` em `app_metadata` (ou possui `editor_bloqueado = false`)
- **THEN** `git-proxy` e `create-pr` SHALL autorizar a identidade normalmente, mantendo HTTP `401` exclusivamente para tokens ausentes, inválidos, expirados ou globalmente revogados

### Requirement: Bloqueio granular server-side por `app_metadata.editor_bloqueado` no retransmissor de prévia remota
O serviço de prévia ao vivo (`previa`) MUST recusar com HTTP `403` e corpo JSON de erro em português qualquer tentativa autenticada de criação de sessão (`POST /sessoes`) ou abertura/restauração de túnel WebSocket autenticado do Editor (`GET /ws` com cabeçalho `Authorization`) quando a validação server-side em `/auth/v1/user` retornar usuário com `app_metadata.editor_bloqueado = true`, sem impedir o consumo público de sessões legítimas de outros autores por código/ticket no aplicativo móvel.

#### Scenario: Criação de sessão ou conexão WebSocket do Editor é negada com HTTP 403 para conta bloqueada no Editor
- **WHEN** um cliente envia `POST /sessoes` ou `GET /ws` autenticado com JWT válido pertencente a uma conta com `app_metadata.editor_bloqueado = true`
- **THEN** o retransmissor `previa` SHALL retornar HTTP `403` em português sem criar sessão no Durable Object e sem registrar sessão ativa de auditoria

### Requirement: Ausência de ruído de erro interno no Sentry para recusas de moderação granular
Recusas esperadas de autorização por `app_metadata.editor_bloqueado = true` (`HTTP 403`) em `git-proxy`, `create-pr` e `previa` representam decisão deliberada de controle de acesso e MUST NOT ser reportadas como exceção ou falha interna (`500`) ao Sentry.

#### Scenario: Tentativa de envio por conta bloqueada no Editor não gera alerta de bug no Sentry
- **WHEN** uma requisição válida é recusada com HTTP `403` exclusivamente devido a `app_metadata.editor_bloqueado = true`
- **THEN** nenhum evento de erro interno SHALL ser emitido ao Sentry pelo serviço
