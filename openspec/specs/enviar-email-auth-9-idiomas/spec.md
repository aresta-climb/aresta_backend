# enviar-email-auth-9-idiomas Specification

## Purpose

Define o contrato da Supabase Edge Function `enviar-email-auth` (`PMA-0055`): autenticação criptográfica Standard Webhooks (HMAC-SHA256 com `SEND_EMAIL_HOOK_SECRET`), cascata fechada de resolução de idioma (`public.perfis.idioma_preferido` → `user_metadata.idioma_preferido` → `pt-BR`), templates localizados nos 9 idiomas oficiais (com wrapper RTL interno ao `<body>` para Gmail Web, separação estrita somente-OTP vs link de confirmação e suporte a *Secure Email Change* duplo concorrente), orçamento de execução `< 4500 ms` compatível com o GoTrue, observabilidade Sentry sem PII e sonda de saúde `GET` somente-leitura.

## Requirements

### Requirement: Autenticação Criptográfica Standard Webhooks (HMAC-SHA256) no Hook de E-mail
A Edge Function `enviar-email-auth` MUST autenticar exclusivamente requisições `POST` por verificação criptográfica HMAC-SHA256 no padrão Standard Webhooks (`webhook-id`, `webhook-timestamp`, `webhook-signature` contra `SEND_EMAIL_HOOK_SECRET`), exigindo prefixo obrigatório `v1,whsec_` ou `whsec_` e ao menos `16` bytes decodificados, validando janela anti-replay de ±300 segundos, suportando múltiplas assinaturas `v1,` separadas por espaço e executando comparação em tempo constante.

#### Scenario: Requisição assinada corretamente é aceita e assinatura inválida ou expirada retorna 401
- **WHEN** o GoTrue envia `POST /functions/v1/enviar-email-auth` com `webhook-id`, `webhook-timestamp` dentro da janela de ±300 s e `webhook-signature` válida gerada a partir de `SEND_EMAIL_HOOK_SECRET`
- **THEN** o verificador aprova a assinatura e prossegue com a validação do payload, resolução de idioma e envio do e-mail
- **AND** qualquer assinatura adulterada, segredo divergente, cabeçalho ausente ou timestamp fora da janela de ±300 s SHALL ser rejeitado com `HTTP 401` (`ErroEnviarEmailAuth`) sem vazar o segredo nem acionar PostgREST/Resend

### Requirement: Resolução Determinística de Idioma em Cascata com Fallback Obrigatório `pt-BR`
A Edge Function `enviar-email-auth` MUST validar `user.id` como UUID antes de consultar o banco, consultar `public.perfis.idioma_preferido` via PostgREST (`ROTA_CONSULTAR_PERFIS`), retornar `null` somente em `HTTP 200 []` (lançando erro Fail-Fast em qualquer `!resposta.ok` `4xx`/`5xx`), aplicar a cascata fechada `public.perfis.idioma_preferido` → `user.user_metadata.idioma_preferido` → `"pt"` (`pt-BR`) normalizando a tag base contra `IDIOMAS_OFICIAIS_ARESTA`.

#### Scenario: Prioridade do perfil sobre user_metadata, fallback pt-BR e erro Fail-Fast em HTTP 4xx/5xx do PostgREST
- **WHEN** `public.perfis` possui `idioma_preferido = "ja"` e `user_metadata.idioma_preferido = "en"`
- **THEN** o e-mail SHALL ser renderizado em japonês (`lang="ja"`, `dir="ltr"`)
- **AND** quando o PostgREST retorna `HTTP 200 []` mas `user_metadata.idioma_preferido = "ar-SA"`, o e-mail SHALL ser renderizado em árabe (`lang="ar"`, `dir="rtl"`) com wrapper RTL interno ao `<body>`
- **AND** quando ambos estiverem ausentes ou contiverem idioma fora dos 9 oficiais (ex.: `"zh-CN"` ou `"ko"`), o e-mail SHALL ser renderizado em português brasileiro (`lang="pt-BR"`, `dir="ltr"`)
- **AND** quando o PostgREST retornar qualquer erro HTTP (`400`, `401`, `403`, `404`, `500`, `503`), a consulta SHALL falhar ruidosamente (jamais degradando silenciosamente para `null`) e acionar `relatarErroSentry` + `HTTP 500`

### Requirement: Templates Localizados nos 9 Idiomas, Separação Somente-OTP vs Link e Secure Email Change
Os templates de `enviar-email-auth` MUST possuir paridade 1:1 com `CATALOGO_IDIOMAS_OFICIAIS_ARESTA`, renderizar HTML escapado com wrapper raiz `<div lang="..." dir="rtl|ltr">` dentro de `<body>` (código OTP isolado em `dir="ltr"`), omitir links `/auth/v1/verify` em ações somente-OTP (`magiclink`, `email`, `signup`, `reauthentication`), emitir link explícito apenas em `email_change`, `invite` e `recovery`, e respeitar o mapeamento invertido no *Secure Email Change*.

#### Scenario: Ações somente-OTP renderizam apenas o código numérico sem link `/auth/v1/verify`
- **WHEN** `email_data.email_action_type` é `"magiclink"`, `"email"`, `"signup"` ou `"reauthentication"` com `token` de 6 dígitos (mesmo com `token_hash` preenchido pelo GoTrue)
- **THEN** o HTML e o texto puro SHALL destacar o código OTP sem incluir qualquer link `/auth/v1/verify`

#### Scenario: Troca de e-mail com Secure Email Change dispara dois e-mails concorrentes com tokens corretos
- **WHEN** `email_data.email_action_type` é `"email_change"` com `user.email`, `user.new_email`, `token`, `token_hash`, `token_new` e `token_hash_new` preenchidos
- **THEN** a Edge Function SHALL disparar concorrentemente (`Promise.all`) dois e-mails localizados via Resend com `Idempotency-Key` distintos: o primeiro para `user.email` contendo `token` e link `type=email_change` com `token_hash_new`, e o segundo para `user.new_email` contendo `token_new` e link `type=email_change` com `token_hash`

#### Scenario: Método inválido, UUID inválido, ação desconhecida ou payload malformado retornam HTTP 400
- **WHEN** a requisição usa método diferente de `GET`/`POST`, ou o `POST` assinado contém JSON inválido, `user.id` fora do formato UUID, ausência de destinatário/código obrigatório ou `email_action_type` desconhecido
- **THEN** a Edge Function SHALL responder `HTTP 400` (`ErroEnviarEmailAuth`) sem acionar PostgREST ou Resend

### Requirement: Entrega Resend no Orçamento `< 4500 ms`, Zero PII no Sentry e Sonda de Saúde Somente-Leitura
A Edge Function `enviar-email-auth` MUST operar dentro do orçamento rígido de 5 segundos do GoTrue (`cliente_perfil_auth` `<= 1200 ms`, `cliente_resend_auth` `<= 1500 ms` com no máximo 1 retentativa de `250 ms` e `Promise.all` em `email_change`), usar `REMETENTE_EMAIL_CONTA_ARESTA` e `Idempotency-Key`, relatar falhas ao Sentry sem PII retornando `HTTP 500`, e expor `GET /functions/v1/enviar-email-auth` autenticada por `SUPABASE_SERVICE_ROLE_KEY`.

#### Scenario: Falha definitiva do Resend ou PostgREST retorna HTTP 500 e relata ao Sentry sem PII
- **WHEN** o PostgREST retorna erro HTTP ou o Resend falha após a retentativa curta (`429`/`5xx`/rede)
- **THEN** a Edge Function SHALL relatar o erro ao Sentry via `relatarErroSentry` (com `webhook-signature` redatado e sem jamais incluir e-mail do usuário, código OTP ou `token_hash`) e responder `HTTP 500` (`ErroEnviarEmailAuth`)

#### Scenario: Sonda GET autenticada valida segredos obrigatórios (incluindo formato Standard Webhooks) e PostgREST
- **WHEN** `GET /functions/v1/enviar-email-auth` é chamada com `Authorization: Bearer <SUPABASE_SERVICE_ROLE_KEY>`
- **THEN** SHALL retornar `HTTP 200` com `RespostaSaudeEnviarEmailAuth` (`modo: "saude"`, `resend_configurado: true`, `hook_secret_configurado: true`) somente quando `RESEND_API_KEY`, `SEND_EMAIL_HOOK_SECRET` (prefixo `v1,whsec_`/`whsec_` e `>= 16` bytes) e `verificarSaudeBanco()` estiverem íntegros
- **AND** SHALL retornar `HTTP 503` (`ErroEnviarEmailAuth`) relatando ao Sentry quando qualquer segredo estiver ausente/malformado ou o PostgREST falhar, e `HTTP 401` quando o Bearer for ausente ou inválido
