# Design Técnico: Saneamento de `feedback`, `catalogo` e `atualizar-dados-dinamicos`

## 1. `cloudflare/feedback`: Fronteira de Cache e Origem HTTP
- `AmbienteFeedback` passa a declarar `fetchFn?: typeof fetch` e `cacheBorda?: CacheBordaFeedback`, onde `CacheBordaFeedback` expõe `match(req: Request)` e `put(req: Request, res: Response)`.
- `test/cache_borda_fake.ts` implementa `CacheBordaFeedback` em memória (com clonagem fiel de `Response`, contadores de hit/miss e flag `simularFalhaMatch`), coberto por `test/cache_borda_fake_test.ts`.
- `test/worker_test.ts` usa um servidor `Deno.serve` local efêmero (porta 0) apontado via `SUPABASE_STORAGE_URL` para testar streaming real, ETag (`If-None-Match`), `200`, `404` (`no-store`), `500` (`no-store` + Sentry), `502` (erro de rede) e `CacheBordaFake` (HIT/MISS/erro de cache) — zero mutação em `globalThis`.

## 2. `cloudflare/catalogo`: `BancoD1CatalogoFake` com Validação de `.bind()`
- `test/banco_d1_fake.ts` implementa `BancoD1` armazenando registros `RegistroDeltaD1[]` ordenados por `id`, executando filtragem real sobre os parâmetros recebidos em `.bind(...)`:
  - `WHERE versao_hash IN (?, ?)` filtra os registros cujo `versao_hash` bate com `params[0]` ou `params[1]`.
  - `WHERE id > ? AND id <= ?` filtra os registros com `id > Number(params[0]) && id <= Number(params[1])` ordenados por `id ASC`.
  - Falha explicitamente em consultas SQL não suportadas ou quando `erroSimulado` está configurado.
- Coberto 1:1 por `test/banco_d1_fake_test.ts`.

## 3. `atualizar-dados-dinamicos`: Espelhamento 1:1 Completo e Cobertura de `altimetria_srtm.ts`
- `altimetria_srtm.ts`: `extrairCotasSrtm30m(picos, opcoes?)` recebe `opcoes?: { urlBaseTerrarium?: string; fetchFn?: typeof fetch }`.
- `altimetria_srtm_test.ts` gera PNGs Terrarium `256x256` reais comprimidos com `CompressionStream("deflate")` testando todos os 5 filtros PNG (0..4), RGB/RGBA, decodificação de altitudes `R*256 + G + B/256 - 32768`, interpolação bilinear, cache de tile, grade 13×13, erros HTTP e assinatura/dimensão/bits inválidos.
- `geometria_contornos_test.ts` testa `agruparRegioesSinoticas`, `extrairContornosMarchingSquares` (todos os casos de célula incluindo sela ambígua 5 e 10), `suavizarChaikin`, `simplificarAnelUniforme`, `calcularAreaAssinada`, `calcularCentroideAnel`, `pontoEmPoligono` e `arredondar`.
- `malha_viaria_osm_test.ts` consolida os testes de failover Overpass + costura de rodovias BR + filtro de classes + simplificação RDP em `Deno.test`.
- Os cenários de incêndios de `malha_e_incendios_test.ts` e `precisao_chuva_radar_test.ts` são incorporados a `incendios_satelite_test.ts` e os de precisão radar/cobertura/deslocamento a `fusao_contornos_chuva_test.ts`, removendo os dois arquivos monolíticos fora do espelhamento 1:1.
