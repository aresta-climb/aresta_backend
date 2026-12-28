# Proposta: Edge Function `enviar-email-auth` — E-mails de Autenticação OTP em 9 Idiomas (`PMA-0055`)

## Governança PMA
- **PMA Aprovada**: `PMA-0055` (`aresta_api/pmas/PMA-0055-internacionalizacao-web-emails-lojas-ecossistema.md` e `aresta_api/pmas/anexos/PMA-0055-anexo-tecnico.md`, §3.1 — Fatia **PR 3a**).
- **Dependência de contrato**: `aresta-climb/aresta_api#66` (catálogo `CATALOGO_IDIOMAS_OFICIAIS_ARESTA` e contrato OpenAPI `perfil_admin.yaml` para `GET`/`POST /functions/v1/enviar-email-auth`).

## Por quê
Atualmente o Supabase Auth dispara e-mails de login OTP (código de 6 dígitos), confirmação de cadastro, recuperação, reautenticação e alteração de e-mail usando um template estático único em português (`pt-BR`) via SMTP, ignorando o idioma do escalador. Para concluir a paridade global nos **9 idiomas oficiais** (`pt`, `en`, `es`, `fr`, `de`, `it`, `nl`, `ja`, `ar`), o Supabase *Send Email Auth Hook* deve delegar o disparo a uma Edge Function dedicada autenticada por HMAC (`standardwebhooks`) que resolve o idioma do usuário e envia o e-mail localizado pela API oficial do Resend dentro do orçamento rígido de 5 segundos do GoTrue.

## O que muda
1. **Nova Supabase Edge Function `supabase/functions/enviar-email-auth/`**:
   - **`verificador_webhook_auth.ts`**: verificação criptográfica Standard Webhooks (HMAC-SHA256 sobre `webhook-id.webhook-timestamp.rawBody` via Web Crypto `crypto.subtle`), exigindo prefixo obrigatório `v1,whsec_` ou `whsec_` em `SEND_EMAIL_HOOK_SECRET` com entropia mínima de `>= 16` bytes decodificados, janela anti-replay ±300 s, rotação de múltiplas assinaturas `v1,` e comparação em tempo constante.
   - **`templates_email_auth.ts`**: templates HTML + texto puro nos **9 idiomas oficiais** (`IDIOMAS_OFICIAIS_ARESTA` de `aresta_api`) com `<html lang="<bcp47>" dir="ltr|rtl">` e wrapper raiz `<div lang="<bcp47>" dir="ltr|rtl" style="...">` interno ao `<body>` (compatibilidade RTL no Gmail Web, sem `letter-spacing` em texto árabe; código OTP numérico isolado em `dir="ltr"`), separando estritamente:
     - **Ações somente-OTP** (`magiclink`, `email`, `signup`, `reauthentication`): exigem `token` não vazio e renderizam **exclusivamente o código numérico OTP** (sem link `/auth/v1/verify`, impedindo pré-consumo por scanners de e-mail e vazamento de `#access_token` em URL).
     - **Ações com link de confirmação** (`email_change`, `invite`, `recovery`): emitem link explícito `${supabaseUrl}${ROTA_VERIFICAR_OTP_AUTH}?token=<hash>&type=<email_change|invite|recovery>` (anexando `&redirect_to=` apenas quando `email_data.redirect_to` explícito for URL `http:`/`https:` válida), cobrindo *Secure Email Change* duplo (`token`+`token_hash_new` para `user.email` atual e `token_new`+`token_hash` para `user.new_email`).
     - **Fallback obrigatório de idioma**: `"pt"` (`pt-BR`) tanto para valor ausente quanto para idioma fora dos 9 oficiais.
   - **`cliente_perfil_auth.ts`**: consulta somente-leitura de `public.perfis.idioma_preferido` por `user_id` via `ROTA_CONSULTAR_PERFIS` (`aresta_api`, `timeoutMs <= 1200`), retornando `null` **exclusivamente** em `HTTP 200` com `[]` (ou `idioma_preferido == null`) e lançando erro higienizado Fail-Fast em **qualquer** `!resposta.ok` (`4xx`/`5xx`) ou erro de rede; também expõe `verificarSaudeBanco()` somente-leitura para a sonda `GET`.
   - **`cliente_resend_auth.ts`**: envio via `POST https://api.resend.com/emails` com remetente canônico `Aresta Climb <conta@arestaclimb.com>`, `reply_to: contato@arestaclimb.com`, `Idempotency-Key` derivado de `webhook-id`, orçamento compatível com o timeout de 5 s do GoTrue (`timeoutMs <= 1500` por tentativa, no máximo 1 retentativa curta de `250 ms` em `429`/`5xx`/rede, despacho concorrente via `Promise.all` em `email_change` duplo) e erro higienizado com **zero PII**.
   - **`index.ts`**: manipulador `POST` (Send Email Hook: valida HMAC antes de tudo, valida UUID estrito de `user.id`, payload, ação e destinatários/tokens retornando `400` `ErroEnviarEmailAuth` antes de chamar PostgREST/Resend, responde `{}` `200` no sucesso e `500` Fail-Fast + Sentry em falha de dependência), `GET` (sonda somente-leitura autenticada por `SUPABASE_SERVICE_ROLE_KEY` validando `RESEND_API_KEY`, `SEND_EMAIL_HOOK_SECRET` com prefixo+entropia e `verificarSaudeBanco()`, retornando `200` `RespostaSaudeEnviarEmailAuth` ou `503` `ErroEnviarEmailAuth`) e `400` `ErroEnviarEmailAuth` para métodos HTTP não suportados (conforme `perfil_admin.yaml`).
2. **Higienização compartilhada (`supabase/functions/compartilhado/relator_sentry.ts`)**:
   - Incluir `"webhook-signature"` em `CABECALHOS_SENSIVEIS` para impedir vazamento da assinatura HMAC do hook no Sentry.
3. **Integração em CI, Deploy, Smoke Diário e Configuração**:
   - Registrar `[functions.enviar-email-auth]` (`verify_jwt = false`) em `supabase/config.toml`.
   - Adicionar `enviar-email-auth` às matrizes de `.github/workflows/pr-code-validator.yml` (com `--critico verificador_webhook_auth.ts:100`) e `.github/workflows/deploy-functions.yml` + job `smoke-pos-deploy-enviar-email-auth` (somente leitura via `GET` com chave `sb_secret_*` resolvida pela Supabase Management API).
   - Adicionar verificação `GET /functions/v1/enviar-email-auth` no smoke sintético diário `.github/workflows/smoke-pos-deploy-borda.yml`.
   - Atualizar `supabase/functions/compartilhado/validador_cabecalhos_spdx_test.ts` e `README.md` (incluindo roteiro operacional com pré-provisionamento de `SEND_EMAIL_HOOK_SECRET` antes do merge e ativação do *Send Email Hook* após o smoke pós-deploy verde).
   - Adicionar jornada de integração ponta a ponta em `supabase/functions/integracao_enviar_email_auth_test.ts` com micro-servidores HTTP locais (PostgREST + Resend + Sentry) e assinatura HMAC real.

## Capacidades
### Novas Capacidades
- `enviar-email-auth-9-idiomas`: Edge Function Supabase *Send Email Auth Hook* nos 9 idiomas oficiais via Resend com autenticação Standard Webhooks HMAC, cascata de idioma (`public.perfis` → `user_metadata` → `pt-BR`), orçamento `< 4500 ms`, observabilidade Sentry sem PII e sonda de saúde somente-leitura.

### Capacidades Modificadas
- Nenhuma capability existente alterada em contrato de domínio (apenas adição de `webhook-signature` na redação de cabeçalhos sensíveis do `relator_sentry.ts`).

## Fora de Escopo
- Workers `cloudflare/fixalog` (PR 3b) e `cloudflare/app-links` (PR 3c).
- Pré-provisionamento manual de `SEND_EMAIL_HOOK_SECRET` e ativação do *Send Email Hook* no Dashboard do Supabase (documentados no `README.md` e no relatório final para execução pelo mantenedor).
