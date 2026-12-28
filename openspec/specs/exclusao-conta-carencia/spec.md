# exclusao-conta-carencia Specification

## Purpose

Define o ciclo completo da carência fixa de 7 dias na exclusão de conta no `aresta_backend` (`PEA-0036`): integridade de `public.perfis`, RPCs de agendamento/cancelamento/purga em corte limpo, ocultação imediata e reversível via funções `SECURITY DEFINER` no schema privado `interno`, bloqueio `403` no Worker Cloudflare R2 (`app-links`, sem rotas `/admin` públicas), rotina diária `processar-exclusoes-agendadas` via `pg_cron` + Vault + API S3 privada do R2 (AWS SigV4) + Resend nos 9 idiomas sem vazamento de PII e smoke tests presubmit (Docker) e pós-deploy somente-leitura.

## Requirements

### Requirement: Integridade de `public.perfis` (carência, idioma preferido e imutabilidade de `autor_id_publico`)
O sistema SHALL adicionar `exclusao_agendada_em TIMESTAMPTZ` e `idioma_preferido VARCHAR(10)` (`CHECK ^[a-z]{2}(-[A-Za-z0-9]{2,8})?$`) com índice parcial em `public.perfis`, revogar `DELETE` de `authenticated` em `public.perfis`, proibir `'00000000000000'` em `autor_id_publico` e bloquear via trigger mutações de `exclusao_agendada_em` ou `autor_id_publico` quando `current_user NOT IN ('service_role', 'postgres')` (`42501`).

#### Scenario: Usuário autenticado tenta adulterar exclusao_agendada_em ou autor_id_publico via PostgREST
- **WHEN** um usuário autenticado tenta inserir `exclusao_agendada_em` não nulo, alterar `exclusao_agendada_em` ou alterar `autor_id_publico` fora das RPCs `SECURITY DEFINER`
- **THEN** o trigger SHALL rejeitar a operação imediatamente com `ERRCODE = '42501'` sem alterar a linha

#### Scenario: Proibição do sentinela de sistema e validação de idioma_preferido
- **WHEN** um cliente tenta gravar `autor_id_publico = '00000000000000'` ou `idioma_preferido` inválido (`'pt_BR'`, `''`)
- **THEN** o banco SHALL rejeitar via constraints CHECK; e quando grava `idioma_preferido = 'pt-BR'` ou `'ar'`, SHALL persistir normalmente

### Requirement: RPCs de agendamento e cancelamento em corte limpo (sem no-op silencioso)
O sistema SHALL remover `public.excluir_minha_conta()` em corte limpo e expor exclusivamente `public.agendar_exclusao_minha_conta() RETURNS JSONB` (retornando `{"exclusao_agendada_em": "<ISO-8601 UTC>"}`, idempotente em `+7 dias`, `42501` sem sessão e `PT404` sem perfil) e `public.cancelar_exclusao_minha_conta() RETURNS VOID` (`42501` sem sessão e `PT404` se 0 linhas atualizadas).

#### Scenario: Agendamento idempotente e cancelamento após purga concorrente falha com PT404
- **WHEN** o titular agenda duas vezes e recebe o mesmo JSONB `{"exclusao_agendada_em": "..."}`, ou chama `cancelar_exclusao_minha_conta()` depois que a purga já removeu a linha em `public.perfis`
- **THEN** o agendamento duplicado SHALL preservar o prazo original; e o cancelamento sem linha em `public.perfis` SHALL lançar `ERRCODE = 'PT404'` (HTTP 404 no PostgREST)

### Requirement: Bloqueio de escrita e ocultação reversível via funções `SECURITY DEFINER` em schema não exposto
O sistema SHALL criar `interno.autor_em_carencia` e `interno.alerta_exclusivo_de_autor_em_carencia` (`SECURITY DEFINER STABLE` no schema privado `interno`, fora do PostgREST), criar índice parcial `idx_fila_alerta_seguranca_por_uid`, bloquear escritas durante carência em `perfis`, `cadenas` e `fila_interacoes` (e `SELECT` em `cadenas`) e ocultar no `SELECT` de `fila_interacoes` contribuições em carência e `+1`s em alertas exclusivos em carência, preservando `alerta_ativo = false`.

#### Scenario: Leitura como anon e como terceiro autenticado oculta contribuições em carência e restaura ao cancelar
- **WHEN** o autor B agenda exclusão possuindo voto, comentário, alerta criado (com `+1` de A), `+1` em alerta de A e encerramento `alerta_ativo = false` em outro alerta de A
- **THEN** consultas `SELECT` executadas como `anon` e como usuário autenticado A SHALL retornar sem erro de permissão, ocultando voto, comentário, alerta de B, `+1` de A no alerta de B e `+1` de B no alerta de A, mantendo visível apenas o encerramento `alerta_ativo = false` no alerta de A; ao B cancelar, tudo SHALL voltar a ficar visível

#### Scenario: Funções internas não ficam expostas como RPCs no PostgREST
- **WHEN** um cliente `anon` ou `authenticated` envia `POST /rest/v1/rpc/autor_em_carencia`, `POST /rest/v1/rpc/alerta_exclusivo_de_autor_em_carencia` ou `POST /rest/v1/rpc/disparar_processar_exclusoes_agendadas`
- **THEN** o PostgREST SHALL responder `HTTP 404` (nunca expor helpers internos nem permitir disparo externo do cron)

### Requirement: Purga transacional definitiva segura contra abuso de alerta compartilhado
O sistema SHALL expor `public.purgar_conta_agendada(p_user_id UUID) RETURNS BOOLEAN` apenas para `service_role`, falhando com `22004` se `p_user_id IS NULL`, travando com `FOR UPDATE` e retornando `FALSE` se não vencida; se vencida, SHALL remover confirmações de alertas exclusivos do autor, desvincular `alerta_ativo = false` em alertas alheios para `('00000000000000', 'Sistema', NULL)`, apagar demais interações e `auth.users` (sem `DELETE FROM storage.objects`).

#### Scenario: Purga definitiva remove contribuições, protege alerta compartilhado e desvincula encerramento alheio
- **WHEN** `purgar_conta_agendada(user_b)` executa após o vencimento dos 7 dias
- **THEN** o banco SHALL apagar `auth.users`, `public.perfis`, `public.cadenas`, confirmações órfãs de alertas exclusivos de B e demais interações de B, SHALL preservar confirmações de `alerta_alvo_uid` onde outro autor também tenha `ALERTA_SEGURANCA`, SHALL desvincular o `alerta_ativo = false` de B em alerta de A para `('00000000000000', 'Sistema', NULL)` e SHALL retornar `TRUE`

#### Scenario: Cancelamento concorrente antes do lock aborta a purga
- **WHEN** o usuário cancela a exclusão antes de `purgar_conta_agendada` adquirir `FOR UPDATE`
- **THEN** a RPC SHALL retornar `FALSE` sem apagar nenhum dado

### Requirement: Agendamento `pg_cron` incondicional em schema privado com segredos no Supabase Vault
A migration SHALL habilitar `pg_cron` e `pg_net` (`CREATE EXTENSION IF NOT EXISTS`), criar `interno.disparar_processar_exclusoes_agendadas()` (restrita a `postgres`/`service_role`, fora do PostgREST) lendo `supabase_url` e `service_role_key` de `vault.decrypted_secrets` (Fail-Fast se ausentes, `timeout_milliseconds := 120000`) e agendar `'processar-exclusoes-agendadas-diario'` em `'15 4 * * *'`.

#### Scenario: Job diário agendado e proteção Fail-Fast contra segredo ausente no Vault
- **WHEN** a migration é aplicada em Postgres Supabase com `pg_cron`/`pg_net`
- **THEN** `cron.job` SHALL conter `'processar-exclusoes-agendadas-diario'` (`15 4 * * *`), e invocar `interno.disparar_processar_exclusoes_agendadas()` sem `service_role_key` ou `supabase_url` no Vault SHALL lançar exceção explícita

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

### Requirement: Duas camadas de smoke tests no CI com Supabase/Postgres+PostgREST reais em Docker
O repositório `aresta_backend` SHALL manter em `pr-code-validator.yml` um smoke presubmit em Supabase/Postgres + PostgREST reais em Docker com todas as migrations aplicadas (testando `anon`, A, B e Edge Function contra servidores locais de R2/Resend) e, em `deploy-functions.yml`, um smoke pós-deploy somente-leitura (`dry_run: true`) exigindo `HTTP 200`.

#### Scenario: Smoke test presubmit exercita todas as migrations, RLS real e Edge Function sem tocar produção
- **WHEN** o workflow de Pull Request executa o job `smoke-exclusao-conta-docker`
- **THEN** todas as migrations de `supabase/migrations/` SHALL ser aplicadas em Postgres+PostgREST reais em Docker e toda a jornada (inclusive `cron.job`, leituras como `anon` e usuário A, bloqueio RLS, purga e adiamento R2) SHALL passar com zero acesso à base de produção

### Requirement: Corte Limpo de `interacoes_comunidade`, Fechamento de Leitura Pública e Gatilhos de Republicação
O banco SHALL renomear `fila_interacoes` para `interacoes_comunidade` com `pico_id` obrigatório (`^[A-Za-z0-9_-]{1,128}$`) imutável, remover `status`, revogar `anon`, restringir `SELECT` de `authenticated` às próprias linhas e confirmações sobre alertas criados pelo titular (via `interno.alerta_criado_pelo_usuario`) e alimentar `public.picos_comunidade_pendentes` em mutações, trocas de perfil, carência e `purgar_conta_agendada`.

#### Scenario: Acesso anon bloqueado e SELECT autenticado restrito às próprias interações e Meus Alertas
- **WHEN** um cliente `anon` consulta `GET /rest/v1/interacoes_comunidade` e um usuário autenticado A consulta a mesma rota com interações de A, B e C no banco
- **THEN** `anon` SHALL ser rejeitado por falta de privilégio e A SHALL receber exclusivamente suas próprias interações ativas e confirmações sobre alertas criados por A (ocultando `+1` de B em carência e mantendo `alerta_ativo = false`)

#### Scenario: Carência, edição de perfil e purga marcam automaticamente os picos afetados em `picos_comunidade_pendentes`
- **WHEN** um usuário cria/edita/exclui interação, altera nome/avatar, agenda/cancela exclusão ou é purgado via `purgar_conta_agendada`
- **THEN** os triggers e a RPC SHALL inserir os `pico_id` impactados em `public.picos_comunidade_pendentes` (acessível exclusivamente a `service_role`)
