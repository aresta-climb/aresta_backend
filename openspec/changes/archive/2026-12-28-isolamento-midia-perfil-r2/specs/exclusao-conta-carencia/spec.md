## MODIFIED Requirements

### Requirement: Worker Cloudflare R2 (`app-links`) com bloqueio 403 em carência e sem rotas administrativas públicas
O Worker `cloudflare/app-links` SHALL expor exclusivamente as rotas autenticadas do titular (`perfil.arestaclimb.com/api/v1/perfil/midia*`) operando sobre o binding dedicado `PERFIL_BUCKET` (`aresta-perfil`) sem nenhuma rota `/api/v1/admin/perfil/*`, retornar `403` (`CONTA_EXCLUSAO_AGENDADA`) em escrita ou remoção durante carência (propagando `5xx` do Supabase como `502` + Sentry) e paginar `list({ prefix, cursor })`.

#### Scenario: Bloqueio 403 durante carência e propagação de 5xx do Supabase como 502 + Sentry
- **WHEN** um usuário em carência envia `PUT https://perfil.arestaclimb.com/api/v1/perfil/midia/avatar.webp` ou o Supabase responde `503` ao verificador de perfil
- **THEN** o Worker SHALL responder `HTTP 403` (`CONTA_EXCLUSAO_AGENDADA`) no primeiro caso e `HTTP 502` reportando ao Sentry no segundo

#### Scenario: Ausência de rotas administrativas destrutivas no Worker
- **WHEN** uma requisição tenta acessar `/api/v1/admin/perfil/saude` ou `/api/v1/admin/perfil/{id}/midia`
- **THEN** `ehRotaMidiaPerfil` SHALL retornar `false` e o Worker SHALL não rotear nem expor endpoints administrativos públicos

### Requirement: Edge Function `processar-exclusoes-agendadas` com limpeza privada R2 via S3 SigV4, Resend em 9 idiomas, guarda de tempo e zero PII no Sentry
A Edge Function `processar-exclusoes-agendadas` SHALL autenticar `service_role` em tempo constante, validar `R2_PERFIL_*` e `RESEND_API_KEY` (Fail-Fast), aceitar apenas `dry_run` no corpo (auditoria somente-leitura em `aresta-perfil` retornando `200`/`503`), e em `execucao` (com guarda de tempo e Sentry Crons) purgar contas isoladamente removendo `{autor_id_publico}/` via S3 SigV4 e enviando Resend nos 9 idiomas oficiais sem vazar e-mail no Sentry.

#### Scenario: Falha no R2 S3 adia somente a conta afetada e cancelamento na janela pós-R2 limpa avatar_url
- **WHEN** no lote há uma conta cujo R2 responde `500`, uma conta purgada normalmente e uma conta que cancelou entre a limpeza do R2 e o lock `FOR UPDATE`
- **THEN** a primeira SHALL ser adiada (`adiadas_erro_r2 = 1`) com relato Sentry sem purga, a segunda SHALL ser purgada com e-mail enviado, e a terceira SHALL contabilizar `canceladas_antes_purga = 1`, zerar `avatar_url` no perfil e reportar aviso ao Sentry sem enviar e-mail

#### Scenario: Falha do Resend realiza retentativas rápidas sem vazar o endereço de e-mail no Sentry
- **WHEN** o Resend responde `429` e depois `503` em todas as tentativas para um usuário recém-purgado
- **THEN** a Edge Function SHALL executar 2 retentativas (`500 ms`, `1500 ms`), incrementar `emails_com_falha = 1`, continuar o restante do lote e enviar ao Sentry erro contendo apenas `autor_id_publico` e status HTTP (nenhuma ocorrência do endereço de e-mail)

#### Scenario: Modo saúde Fail-Fast valida colunas, RPCs no PostgREST e R2 via S3 SigV4 retornando 200 ou 503
- **WHEN** `POST /functions/v1/processar-exclusoes-agendadas` recebe `{"dry_run": true}`
- **THEN** a Edge Function SHALL retornar `HTTP 200` somente se segredos `R2_PERFIL_*` e `RESEND_API_KEY`, listagem somente-leitura na raiz do bucket `aresta-perfil` via S3 SigV4 (`max-keys=1`), colunas em `public.perfis`, catálogo OpenAPI das RPCs (sem `excluir_minha_conta`) e `purgar_conta_agendada(00000000-0000-0000-0000-000000000000) == false` passarem; caso contrário SHALL reportar ao Sentry e responder `HTTP 503`
