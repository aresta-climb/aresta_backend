# Design

## 1. Smoke Docker de Colaboração e Feedback (`supabase/tests/smoke_colaboracao_feedback_docker_test.ts`)

- Reutiliza a instância efêmera do Supabase CLI (`supabase start`) já iniciada no job `smoke-exclusao-conta-docker` do `pr-code-validator.yml`, evitando custo adicional de bootstrap Docker.
- Para **`app-feedback`**:
  - Gera par RS256 real em memória (`jose.generateKeyPair` + `createLocalJWKSet`) para assinar JWTs válidos do Firebase App Check (`iss: https://firebaseappcheck.googleapis.com/737982062809`).
  - Injeta `fetchFn` de borda que intercepta apenas `https://api.github.com/...` e repassa 100% das chamadas ao `SUPABASE_URL` real.
  - Verifica persistência real em `processed_feedbacks` (com colisão PK `23505` idempotente), `feedback_diagnosticos` (validando RLS com usuário comum vs membro da equipe), upload/leitura real no bucket `feedback_anexos` e bloqueio HTTP 400 para imagem com assinatura adulterada.
- Para **`git-proxy` e `create-pr`**:
  - Cria dois usuários reais via GoTrue Admin (`autorA` e `autorB`) e instancia `createClient(supabaseUrl, chaveSecreta)` apontado ao Supabase Docker.
  - Exercita `GET /info/refs?service=git-upload-pack` (400), `GET /info/refs?service=git-receive-pack` (200 com validação JWT real no GoTrue), `POST /git-receive-pack` criando `sugestao-*` em `sugestoes_branches`, validação RLS (autorA vê, autorB não vê), bloqueio 403 de push/PR por `autorB` (fail-closed antes do GitHub), criação de PR e idempotência por `autorA`.
  - Limpa todos os registros, objetos de Storage e usuários criados em bloco `finally`.

## 2. Verificador Sintético Read-Only Pós-Deploy (`verificador_smoke_borda.ts`)

- Segue Library-First (`AGENTS.md` II/III/IV): funções puras exportadas (`avaliarRespostaAlvoSmoke`, `executarSmokeBorda`, `formatarRelatorioSmokeBorda`) com injeção de `fetchFn`, `AbortSignal.timeout(10_000)` e 100% de cobertura comportamental em `verificador_smoke_borda_test.ts`.
- Sonda alvos públicos somente-leitura (`GET`/`HEAD`): `arestaclimb.com/` (CSP + `nosniff` + `DENY`), `arestaclimb.com/termos-de-uso` (SSG `data-prerenderizado="true"`), `catalogo.arestaclimb.com/health`, `aresta.cc/health`, `aresta.cc/.well-known/assetlinks.json`, `feedback.arestaclimb.com/health`, `fixalog.app/health`, `alertas.arestaclimb.com/health`, `previa.arestaclimb.com/health` e `cemaden-proxy.arestaclimb.com/health` (com cabeçalhos opcionais CF Access quando configurados via secrets).
- Workflow `.github/workflows/smoke-pos-deploy-borda.yml` com cabeçalho SPDX MPL-2.0, actions pinadas por SHA, acionado em `workflow_dispatch`, agenda diária (`0 11 * * *`) e `workflow_run` após conclusão do `Deploy Supabase Functions & Migrations`.
