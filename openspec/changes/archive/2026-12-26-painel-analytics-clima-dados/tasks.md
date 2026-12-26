# Tasks

## 1. Autenticação Google Web Crypto e Analytics Live (GA4 `/v1beta/` + Umami)

- [x] 1.1 Implementar em TDD (Red → Green → 100%) `cloudflare/painel-api/src/autenticacao_google.ts` + `test/autenticacao_google_test.ts` (assinatura JWT RS256 real via Web Crypto API `crypto.subtle` com par RSA real gerado em teste, troca por access token com cache em memória ~50 min, troca OAuth 2.0 `refresh_token` e `AbortSignal.timeout`); verificar via `deno test`.
- [x] 1.2 Implementar em TDD `src/cliente_ga4_umami_fake.ts`, `test/cliente_ga4_umami_fake_test.ts`, `src/cliente_ga4_umami.ts` e `test/cliente_ga4_umami_test.ts` (`ehVersaoDuplicadaGa4`, `batchRunReports` `/v1beta/` fatiado em lotes de `<= 5` relatórios isolando `duracao_ms`/`tier_dispositivo` para `latencia_pendente_cadastro_ga4`, normalização `2x → 1x` nos 5 eventos em `0.6.*`/`0.7.0–0.7.3`, escopo de sessão corrigido por croqui, contingência OAuth explícita com reporte ao Sentry, parser Umami v2.x/v2.15+ com `umami_erro` explícito e cache volátil `max-age=300` apenas em respostas sem falha parcial); verificar via `deno test`.

## 2. Feedbacks `[Croqui]` do GitHub e Explorador de Dados Abertos R2

- [x] 2.1 Implementar em TDD `src/cliente_github_feedbacks_fake.ts`, `test/cliente_github_feedbacks_fake_test.ts`, `src/cliente_github_feedbacks.ts` e `test/cliente_github_feedbacks_test.ts` (exigência Fail-Fast de `GITHUB_READ_TOKEN`, truncamento `sanitizarLabel` em 50 chars idêntico a `app-feedback`, paginação completa `Link: rel="next"`, descarte de `pull_request`, normalização de `labels`, casamento exato delimitado `[Croqui | ${croqui_id}]` / `- **Pico / Croqui:** \`${croqui_id}\``, fixture fixa de 250 issues paginadas e cache volátil 300 s); verificar via `deno test`.
- [x] 2.2 Implementar em TDD `src/explorador_dados_abertos.ts` + `test/explorador_dados_abertos_test.ts` (validação anti-path-traversal e rejeição de pasta em `/objeto`, listagem por `delimiter: "/"` + `cursor` e streaming bruto `application/octet-stream` sobre `SERVING_BUCKET` e `DINAMICO_BUCKET`); verificar via `deno test`.

## 3. Saúde Climática das 13 Fontes e Explorador de Epochs 3 Camadas (`atual` / `hot` / `cold`)

- [x] 3.1 Estender em TDD `src/cliente_supabase_painel(_fake).ts` + testes espelhados com `obterEstadoOrquestradorClima()` projetando exclusivamente `ultima_atualizacao_por_fonte,saude_fontes,cache_estado_tempo_real,atualizado_em` em `estado_orquestrador_clima`; verificar via `deno test`.
- [x] 3.2 Implementar em TDD `src/cliente_google_drive_fake.ts`, `test/cliente_google_drive_fake_test.ts`, `src/cliente_google_drive.ts` e `test/cliente_google_drive_test.ts` (fronteira externa Google Drive `GET Range` validando estritamente `HTTP 206`, cancelando body e falhando Fail-Fast se `!== 206`); verificar via `deno test`.
- [x] 3.3 Implementar em TDD `src/cliente_clima_epochs.ts` + `test/cliente_clima_epochs_test.ts` (paridade 1:1 dos 13 `fonte_id` com `FONTES_CLIMA_REGISTRADAS`, limpeza de marcadores Sentry em `detalhe_atual`, paginação R2 completa `while (truncated && cursor)` testada com 1.250 objetos, catálogos `v2/catalogo/` e `v2/calibracao/catalogo/`, filtro pré-`get` em `v2/meta/indices_frio/`, validação `sha256` 64 hex / `offset_dados >= 0` / `tamanho_bytes > 0`, decodificação `.binarypb` de `camada=atual` via `aresta_api/proto/generated/ts/dinamico.ts`, e verificação de `celula_id` em `previsoes_por_celula` com fallback determinístico `previsoes ↔ calibracao` em `hot` e `cold`); verificar via `deno test`.

## 4. Integração no Roteador, Documentação, Jornada E2E e Conformidade

- [x] 4.1 Estender em TDD `src/roteador_painel.ts` + `test/roteador_painel_test.ts` com as 9 novas rotas (`/analytics/panorama`, `/analytics/croquis/{croqui_id}`, `/croquis/{croqui_id}/feedbacks`, `/clima/saude`, `/clima/epochs`, `/clima/epochs/conteudo`, `/dados-abertos/listar`, `/dados-abertos/objeto`, `/ingestao/saude-clima`), validações estritas `HTTP 400` (`ErroDominioPainel`, `URIError`, `croqui_id`, `normalizar_historico`, janela até `730` dias em analytics e `365` dias em epochs, schema completo de `ingestao/saude-clima`), enforcement de `croquis_permitidos` para `autor_croqui` antes do cache e reporte Sentry; atualizar `cloudflare/painel-api/README.md`; verificar via `deno test`.
- [x] 4.2 Criar teste de jornada ponta a ponta `cloudflare/painel-api/test/jornada_analytics_clima_dados_test.ts` exercitando o fluxo real dos 3 papéis (`admin`, `dev`, `autor_croqui`) sem mocks internos em `cliente_clima_epochs.ts`/`explorador_dados_abertos.ts`; verificar **100.0%** de cobertura de linhas e funções em `cloudflare/painel-api/src/`, `validador_cabecalhos_spdx_test.ts` e `npm clean-install --dry-run`.

## Workflow follow-up

- Conduzir revisão adversarial no Portão 1 (plano) e Portão 2 (código) via Swarm até `CODIGO_APROVADO`.
- Arquivar a change OpenSpec (`openspec archive`) sincronizando delta specs para `openspec/specs/`.
- Abrir Draft PR assinado com DCO (`git commit -s`) empilhado sobre a Fatia 1 (`aresta-climb/aresta_backend#87`) e aguardar CI 100% verde.
