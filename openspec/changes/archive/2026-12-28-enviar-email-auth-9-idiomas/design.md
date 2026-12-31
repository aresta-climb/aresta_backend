# Design Técnico: Edge Function `enviar-email-auth` (`PMA-0055` — PR 3a)

## Contexto e Arquitetura Modular
Seguindo os Princípios II, III, IV, V, VIII, IX e XIII do `AGENTS.md` de `aresta_backend`, a Edge Function `supabase/functions/enviar-email-auth/` é decomposta em 5 bibliotecas autocontidas (cada qual com teste espelhado 1:1 e Fakes determinísticos testados nas fronteiras externas) consumindo exclusivamente tipos e rotas gerados de `aresta_api/openapi/generated/ts/{idiomas_oficiais,perfil,perfil_admin}.ts`:

```mermaid
flowchart TD
    Req["HTTP Request (POST Hook ou GET Saúde)"] --> Idx["index.ts (Manipulador HTTP + Validação + Sentry)"]
    Idx -- "Método != GET/POST" --> R400M["HTTP 400 ErroEnviarEmailAuth"]
    Idx -- "GET + Bearer service_role" --> Health["Valida RESEND_API_KEY + SEND_EMAIL_HOOK_SECRET + verificarSaudeBanco()"]
    Idx -- "POST + Headers Standard Webhooks" --> Hmac["verificador_webhook_auth.ts (HMAC-SHA256 + janela ±300s)"]
    Hmac -- "Inválido" --> R401["HTTP 401 ErroEnviarEmailAuth"]
    Hmac -- "Válido" --> Parse["Valida UUID user.id + EventoHookEnviarEmailAuth + Ação/Destinatários"]
    Parse -- "Inválido" --> R400["HTTP 400 ErroEnviarEmailAuth"]
    Parse --> Perfil["cliente_perfil_auth.ts (GET ROTA_CONSULTAR_PERFIS <= 1200ms, Fail-Fast em !ok)"]
    Perfil --> Cascata["Cascata Idioma: perfis -> user_metadata -> pt-BR"]
    Cascata --> Tpl["templates_email_auth.ts (9 idiomas + RTL Gmail + OTP vs Link + Secure Email Change)"]
    Tpl --> Resend["cliente_resend_auth.ts (POST api.resend.com/emails <= 1500ms, max 1 retry 250ms, Promise.all)"]
    Resend -- "Sucesso" --> R200["HTTP 200 {}"]
    Resend -- "Falha" --> Sentry["relator_sentry.ts (zero PII + webhook-signature redatado) -> HTTP 500"]
```

## Decisões Técnicas Principais

1. **Verificação Standard Webhooks em Web Crypto puro (`verificador_webhook_auth.ts`)**:
   - Sem dependência npm externa de terceiros: usa `crypto.subtle.importKey("raw", chaveBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"])`.
   - `extrairChaveSegredoWebhook(segredoBruto)`: **exige** prefixo obrigatório `v1,whsec_` ou `whsec_`, valida Base64 estrito e exige **`>= 16` bytes** decodificados (impedindo que segredos curtos em texto plano passem na sonda `GET`). Reutilizada tanto no `POST` quanto na sonda `GET`.
   - Mensagem assinada: `${webhookId}.${webhookTimestamp}.${corpoBruto}`.
   - Janela anti-replay: `|agoraSegundos - timestamp| <= 300` (injetando `agoraMs` nos testes para 100% de determinismo sem `sleep`/wall-clock).
   - Suporte a rotação de segredo: itera sobre todas as entradas `v1,<base64>` separadas por espaço em `webhook-signature` e compara cada assinatura em tempo constante (XOR sobre bytes com verificação de tamanho).

2. **Orçamento de Tempo Compatível com o Timeout de `5000 ms` do GoTrue (`GOTRUE_HOOK_MAX_WAIT`)**:
   - Orçamento total de pior caso **`< 4500 ms`**:
     - `cliente_perfil_auth.ts`: `TIMEOUT_PERFIL_AUTH_MS = 1_200` ms (sem retry).
     - `cliente_resend_auth.ts`: `TIMEOUT_RESEND_AUTH_MS = 1_500` ms por tentativa e `ATRASOS_RETENTATIVA_AUTH_MS = [250]` (no máximo 1 retentativa rápida em `429`/`5xx`/rede: `1200 + 1500 + 250 + 1500 = 4450 ms < 5000 ms`).
     - Em `email_change` duplo (*Secure Email Change*), os dois envios ao Resend são despachados **concorrentemente via `Promise.all`** (mantendo o mesmo teto de latência de um único envio).

3. **Validação Prévia e Fail-Fast (`index.ts` + `cliente_perfil_auth.ts`)**:
   - Métodos HTTP diferentes de `GET` e `POST` retornam `HTTP 400` (`ErroEnviarEmailAuth` com `codigo: "metodo_invalido"` e cabeçalho `Allow: GET, POST`), aderente a `perfil_admin.yaml`.
   - Em `POST`, antes de chamar PostgREST ou Resend, `index.ts` valida:
     - JSON objeto válido com `user` e `email_data`;
     - `user.id` no formato UUID estrito (`/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i`), evitando `HTTP 400 22P02` falso-positivo no PostgREST virando `500` no Sentry;
     - `email_data.email_action_type` contido no conjunto fechado `{magiclink, email, signup, recovery, email_change, reauthentication, invite}`;
     - Destinatários e credenciais (`token` / `token_hash` / `token_new` / `token_hash_new`) obrigatórios para a respectiva ação.
   - `cliente_perfil_auth.ts` retorna `null` **exclusivamente** quando o PostgREST responde `HTTP 200` com array vazio `[]` ou `idioma_preferido` nulo/vazio. Qualquer `!resposta.ok` (`4xx` ou `5xx`) ou falha de rede/JSON lança erro higienizado (Fail-Fast, Princípio VIII), acionando `relatarErroSentry` + `HTTP 500`.

4. **Resolução de Idioma, Separação Somente-OTP vs Link e RTL Gmail (`templates_email_auth.ts`)**:
   - Cascata fechada conforme `PMA-0055` §3.1:
     1. `idiomaPerfil` (`public.perfis.idioma_preferido`) — se não vazio, extrai tag base (`valor.split(/[-_]/)[0].toLowerCase()`) e verifica `IDIOMAS_OFICIAIS_ARESTA`; se não suportado, cai para `"pt"` (perfil explícito vence `user_metadata`).
     2. `idiomaMetadados` (`user.user_metadata.idioma_preferido`) — mesma normalização contra `IDIOMAS_OFICIAIS_ARESTA`.
     3. **Fallback obrigatório**: `"pt"` (`pt-BR`) — nunca `"en"`.
   - **Separação estrita de renderização**:
     - **Somente-OTP** (`magiclink`, `email`, `signup`, `reauthentication`): exige `email_data.token` não vazio e renderiza **exclusivamente o código numérico OTP** (sem link `/auth/v1/verify`), protegendo o token de uso único contra scanners corporativos de e-mail e impedindo `#access_token` em URLs sem callback web.
     - **Com link de confirmação** (`email_change`, `invite`, `recovery`): exige `token` ou `tokenHash` (pelo menos um presente); quando o hash correspondente existir, monta `${supabaseUrl}${ROTA_VERIFICAR_OTP_AUTH}?token=${encodeURIComponent(tokenHash)}&type=${tipoVerificacao}` (com `tipoVerificacao` explícito `"email_change" | "invite" | "recovery"`), anexando `&redirect_to=${encodeURIComponent(redirectTo)}` **apenas** quando `email_data.redirect_to` explícito for uma URL `http:`/`https:` válida (sem usar `site_url` como fallback).
     - ***Secure Email Change* (`email_change`)**:
       - Duplo (quando `user.email`, `user.new_email` e (`token_new` ou `token_hash_new`) estão presentes): gera 2 despachos com `Idempotency-Key` `${webhookId}-atual` (`user.email`, `token`, `token_hash_new`) e `${webhookId}-novo` (`user.new_email`, `token_new`, `token_hash`).
       - Simples: gera 1 despacho (`webhookId`) para `user.new_email || user.email` (`token`, `token_hash`).
   - **Compatibilidade RTL no Gmail Web**:
     - Emite `<html lang="<codigo_bcp47>" dir="<dir>">` **e** replica `lang`, `dir` e `style="direction:rtl;text-align:right;..."` (para `ar`) ou `direction:ltr;text-align:left;` em um `<div role="presentation">` raiz dentro de `<body>`.
     - Código OTP numérico isolado em bloco `<div dir="ltr" style="direction:ltr;unicode-bidi:isolate;...">`; zero `letter-spacing > 0` em texto árabe.
     - 100% dos campos interpolados escapados via `escaparHtml`.

5. **Zero PII no Sentry e Higienização (`relator_sentry.ts` + `cliente_resend_auth.ts`)**:
   - `CABECALHOS_SENSIVEIS` em `supabase/functions/compartilhado/relator_sentry.ts` passa a incluir `"webhook-signature"`.
   - `ErroEnvioEmailAuthResend` registra apenas `userId`, `acao`, `statusHttp` e `tentativas` — jamais e-mail, `token` ou `token_hash`.

6. **Sonda `GET` Somente-Leitura, Smoke Pós-Deploy e Smoke Diário**:
   - `GET /functions/v1/enviar-email-auth` autentica `Authorization: Bearer <SUPABASE_SERVICE_ROLE_KEY>` (comparação SHA-256 em tempo constante), verifica `RESEND_API_KEY`, `extrairChaveSegredoWebhook(SEND_EMAIL_HOOK_SECRET)` e `clientePerfil.verificarSaudeBanco()`.
   - Retorna `HTTP 200` com `RespostaSaudeEnviarEmailAuth` ou `HTTP 503` com `ErroEnviarEmailAuth` (+ Sentry).
   - Pré-requisito operacional documentado no `README.md` e relatório final: cadastrar `SEND_EMAIL_HOOK_SECRET` nos secrets do Supabase **antes** do merge do PR 3a, e ativar o *Send Email Hook* no Dashboard **após** o smoke pós-deploy ficar verde.

## Matriz de Integração Transversal

| Dimensão | Ponto de Integração no `aresta_backend` | Ação nesta Mudança |
|---|---|---|
| **Contratos `aresta_api`** | `aresta_api/openapi/generated/ts/{idiomas_oficiais,perfil,perfil_admin}.ts` | Submódulo no commit do PR `aresta_api#66`; importação exclusiva de `CATALOGO_IDIOMAS_OFICIAIS_ARESTA`, `ROTA_CONSULTAR_PERFIS`, `ROTA_VERIFICAR_OTP_AUTH` e DTOs de `perfil_admin.ts`. |
| **Configuração Supabase CLI** | `supabase/config.toml` | Bloco `[functions.enviar-email-auth]` (`enabled = true`, `verify_jwt = false`, `import_map`, `entrypoint`). |
| **CI Presubmit (PR)** | `.github/workflows/pr-code-validator.yml` | Inclusão de `enviar-email-auth` na matriz + `--critico verificador_webhook_auth.ts:100`. |
| **CD & Smoke Pós-Deploy** | `.github/workflows/deploy-functions.yml` | Inclusão de `enviar-email-auth` na matriz + job `smoke-pos-deploy-enviar-email-auth` (`GET` com chave `sb_secret_*` via Management API). |
| **Smoke Diário na Borda** | `.github/workflows/smoke-pos-deploy-borda.yml` | Verificação `GET /functions/v1/enviar-email-auth` reaproveitando `CHAVE_SECRETA` no job diário `11:00 UTC`. |
| **Guardrails SPDX & Arquitetura** | `supabase/functions/compartilhado/validador_cabecalhos_spdx_test.ts` e `validador_arquitetura_testes_test.ts` | Adição de `"enviar-email-auth"` no loop de funções + asserções sobre `deploy-functions.yml`, `pr-code-validator.yml`, `smoke-pos-deploy-borda.yml` e `supabase/config.toml`; SPDX MPL-2.0 em todos `.ts`/`.yaml`; espelhamento 1:1. |
| **Observabilidade Sentry** | `supabase/functions/compartilhado/relator_sentry.ts` + `relator_sentry.test.ts` | Adição de `"webhook-signature"` em `CABECALHOS_SENSIVEIS` e teste cobrindo redação. |
| **Documentação** | `README.md` | Documentação da Edge Function `enviar-email-auth`, pré-provisionamento de `SEND_EMAIL_HOOK_SECRET` antes do merge e ativação do *Send Email Hook* pós-deploy. |
| **Jornada Ponta a Ponta** | `supabase/functions/integracao_enviar_email_auth_test.ts` | Micro-servidores HTTP locais reais (PostgREST, Resend e Sentry) com assinatura HMAC real: login OTP (sem link `/auth/v1/verify`), `email_change` duplo concorrente com mapeamento invertido, fallback `pt-BR`, árabe RTL com wrapper Gmail, falhas `401`/`400`/`500` sem PII (nem `webhook-signature`) e `GET` saúde (`200`/`401`/`503`). |
| **Caos / Fuzzing / Escala** | `verificador_webhook_auth_test.ts`, `templates_email_auth_test.ts`, `integracao_enviar_email_auth_test.ts` | Entradas malformadas (secret sem prefixo ou `< 16` bytes, base64 corrompido, headers truncados, UUID inválido, XSS em `redirect_to: javascript:...`, `401`/`403`/`503` do PostgREST, `429`/`503` transitórios do Resend dentro do orçamento `< 4500 ms`). Sem UI (`N/A` para benchmark de renderização UI). |
