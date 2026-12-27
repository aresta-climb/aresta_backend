# Design

## Abordagem Arquitetural

1. **Zero Novas Dependências npm**: Cada Worker já declara `wrangler: ^4.177.0`, que inclui `miniflare` (`5.x`) e `workerd` no seu `node_modules`. A biblioteca `scripts/workerd/executor_workerd.mjs` resolve `miniflare` diretamente do `node_modules` do Worker alvo via `createRequire`, evitando duplicar `package.json` na raiz.
2. **Isolamento Fora de `cloudflare/*`**: Como `validador_arquitetura_testes.ts` exige que todo subdiretório sob `cloudflare/` seja um Worker completo (`package.json` + `wrangler.*`), o harness de integração `workerd` vive em `scripts/workerd/` com cabeçalhos SPDX MPL-2.0 e teste unitário espelhado (`executor_workerd_test.mjs`).
3. **Execução Paralela na Matriz de CI**: No job `testar-cloudflare-workers` (matriz de 8 Workers), cada runner:
   - Restaura cache npm via `actions/setup-node` (pinado por SHA);
   - Executa `npm ci` e `npm audit --audit-level=high`;
   - Executa `npx --no-install wrangler deploy --dry-run --outdir="${RUNNER_TEMP}/dist-wk-${{ matrix.worker }}"`;
   - Executa `ARESTA_WORKER_ALVO="${{ matrix.worker }}" ARESTA_WORKERD_BUNDLE_DIR="${RUNNER_TEMP}/dist-wk-${{ matrix.worker }}" node --test scripts/workerd/executor_workerd_test.mjs scripts/workerd/integracao_workers_workerd_test.mjs`.
4. **Fidelidade de Bindings e Esquemas**:
   - `catalogo`: D1 SQLite inicializado com `aresta_api/sql/catalogo_d1.sql` testando Delta Squash real via SQL.
   - `app-links`: D1 SQLite inicializado com `aresta_api/sql/catalogo.sql` + R2 `SERVING_BUCKET` testando `/croquis/indice-busca.json`, `.well-known/*`, `robots.txt` e mídia R2.
   - `fixalog`: D1 SQLite inicializado com `aresta_api/sql/fixalog_d1.sql` + R2 `LAUDOS_BUCKET` testando `/health`, `/sitemap.xml`, `/v/:id` SSR com CSP, `/v/:id/epub` via R2 e fail-closed 401.
   - `alertas`: Durable Object SQLite (`CoordenadorAlertasDurableObject`) + KV `FILA_RETENTATIVAS_ALERTAS` testando `/health`, rejeição HMAC 401 e persistência SQLite/KV real.
   - `previa`: Durable Object SQLite (`SessaoDurableObject`) testando `/health`, fail-closed 401 e consulta de sessão via DO real.
   - `feedback`: Cache API (`caches.default`) testando `/health`, redirecionamento `/diagnostico/:id`, bloqueio de path traversal em `/anexos/` e 405.
   - `cemaden-proxy`: Runtime `workerd` testando `/health`, fail-closed 401 sem/com token inválido e 405.
   - `painel-api`: R2 real (`CLIMA_HISTORICO_BUCKET`, `SERVING_BUCKET`, `DINAMICO_BUCKET`) testando `/health`, `/robots.txt`, fail-closed 401 em `/api/v1/sessao` e ingestão autenticada `POST /api/v1/operacao/vm-gcp` persistindo NDJSON no R2.
