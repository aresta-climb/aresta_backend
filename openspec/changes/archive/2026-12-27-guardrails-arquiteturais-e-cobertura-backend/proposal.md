# Proposal

## Why

A auditoria do `aresta_backend` frente ao `AGENTS.md` revelou lacunas estruturais de qualidade que hoje escapam ao CI: (1) nenhum job de `.github/workflows/pr-code-validator.yml` executa `--coverage` (permitindo módulos em produção como `altimetria_srtm.ts` com 0% de funções testadas); (2) 17 arquivos de produção importam `*_fake.ts` (incluindo 2 imports de valor em runtime e 4 Fakes dentro de `src/`); (3) 26 testes ainda importam `deno.land/std@0.192.0`/`0.224.0`, 6 de 7 Workers têm script local `"test"` divergente do CI (sem `--config ../../supabase/functions/deno.json`) e omitem `"preview_urls": false` nos arquivos Wrangler; e (4) não há teste arquitetural automatizado barrando imports de Fakes em produção, `globalThis.fetch =`, tags sintéticas `service` em `event_alert` ou quebra de espelhamento 1:1.

**Governança PEA — Dispensa Técnica Explícita:** esta mudança introduz guardrails arquiteturais de testes, relatório de cobertura no CI e higiene de configuração (`deno.json`, `package.json`, `wrangler.*`, `@std/assert`), sem alterar rotas ou contratos em `aresta_api` (Via Rápida — Princípio X do `AGENTS.md`).

## What Changes

- Criar o módulo `supabase/functions/compartilhado/validador_arquitetura_testes.ts` (e `validador_arquitetura_testes_test.ts`, com 100% de cobertura) auditando estaticamente todo o repositório:
  - Proibição de imports de `*_fake.ts` (valor ou `import type`) a partir de arquivos de produção.
  - Proibição de arquivos `*_fake.ts` dentro de `cloudflare/*/src/`.
  - Obrigatoriedade de espelhamento 1:1 para módulos de lógica/handler e Fakes.
  - Proibição de `vi.mock`/`vi.spyOn`/`vi.fn`, `globalThis.fetch =`, `deno.land/std@`, acesso a campos privados `(gerenciador as any).sessoes` e tags sintéticas `["service", ...]` em testes de `event_alert`.
  - Listas fechadas e transitórias apenas para os débitos legados já catalogados para os PRs 4, 5 e 6 — falhando imediatamente em qualquer regressão nova **ou** entrada obsoleta já saneada.
- Unificar os 26 imports legados de `deno.land/std@0.192.0`/`0.224.0` para `@std/assert` (já zerando esse débito neste PR).
- Alinhar `"test"` nos `package.json` e `deno.json` dos 6 Workers (`alertas`, `app-links`, `catalogo`, `feedback`, `fixalog`, `previa`) ao comando oficial do CI (`deno test -A --config ../../supabase/functions/deno.json test/`).
- Configurar `"preview_urls": false` / `preview_urls = false` nos 6 arquivos Wrangler sem bloco `previews` e alinhar a nomenclatura (`preview_urls: false`) no `AGENTS.md`.
- Habilitar medição de cobertura (`--coverage` + `deno coverage`) nos jobs do `.github/workflows/pr-code-validator.yml`.

## Capabilities

### New Capabilities

- `qualidade-testes-backend`: Guardrails arquiteturais executáveis de isolamento produção-fake, espelhamento 1:1, proibição de mocks/mutações globais e medição de cobertura no CI do `aresta_backend`.

### Modified Capabilities

## Impact

- `supabase/functions/compartilhado/validador_arquitetura_testes.ts` + `_test.ts`.
- `.github/workflows/pr-code-validator.yml` e `AGENTS.md`.
- `cloudflare/*/{package.json,deno.json,wrangler.jsonc,wrangler.toml}` e os 26 testes migrados para `@std/assert`.
- Nenhum impacto em rotas de produção, migrações SQL ou contratos em `aresta_api`.
