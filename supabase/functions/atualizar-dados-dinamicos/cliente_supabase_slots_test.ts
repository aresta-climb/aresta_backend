// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import {
  chamarRotaRpcSupabase,
  deveVerificarSnapshotEstatico,
  INTERVALO_VERIFICACAO_SNAPSHOTS_ESTATICOS_MS,
  lerAltimetriaExistenteSupabase,
  lerHistoricoChuvaRecenteSupabase,
  lerVersaoMalhaViariaSupabase,
} from "./cliente_supabase_slots.ts";

async function iniciarServidor(
  manipulador: http.RequestListener,
): Promise<{ base: string; fechar: () => void }> {
  const servidor = http.createServer(manipulador);
  await new Promise<void>((resolve) => servidor.listen(0, "127.0.0.1", resolve));
  return {
    base: `http://127.0.0.1:${(servidor.address() as { port: number }).port}`,
    fechar: () => servidor.close(),
  };
}

test(
  "Leituras de slots falham explicitamente em erro HTTP (ex.: 403 sem GRANT) em vez de fingir que não há dados",
  async () => {
    let modo: "negado" | "vazio" | "com_dados" = "negado";
    const { base, fechar } = await iniciarServidor((req, res) => {
      if (modo === "negado") {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ code: "42501", message: "permission denied for table" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      if (modo === "vazio") {
        res.end("[]");
        return;
      }
      const url = req.url ?? "";
      res.end(
        JSON.stringify(
          url.includes("snapshots_altimetria_picos")
            ? [{ altimetria_por_pico: { cipo: { grade_dem_m: [1, 2, 3] } } }]
            : [{ versao_hash: "abc123" }],
        ),
      );
    });

    try {
      await assert.rejects(
        lerAltimetriaExistenteSupabase(base, "chave"),
        /snapshots_altimetria_picos.*403/,
      );
      await assert.rejects(
        lerVersaoMalhaViariaSupabase(base, "chave"),
        /snapshots_malha_viaria_picos.*403/,
      );

      // Tabela legitimamente vazia continua sendo "sem dados", não erro
      modo = "vazio";
      assert.deepEqual(await lerAltimetriaExistenteSupabase(base, "chave"), {});
      assert.equal(await lerVersaoMalhaViariaSupabase(base, "chave"), null);

      modo = "com_dados";
      const alt = await lerAltimetriaExistenteSupabase(base, "chave");
      assert.deepEqual(Object.keys(alt), ["cipo"]);
      assert.equal(await lerVersaoMalhaViariaSupabase(base, "chave"), "abc123");
    } finally {
      fechar();
    }
  },
);

test(
  "lerHistoricoChuvaRecenteSupabase filtra pela data mínima, normaliza colunas nulas e falha explicitamente em erro HTTP",
  async () => {
    let urlRecebida = "";
    let negar = false;
    const { base, fechar } = await iniciarServidor((req, res) => {
      urlRecebida = req.url ?? "";
      if (negar) {
        res.writeHead(500, { "content-type": "text/plain" });
        res.end("erro interno");
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify([
          {
            pico_id: "cipo",
            data: "2026-12-15",
            status: "sem_pluviometro",
            mm: null,
            estacao_id: null,
            estacao_nome: null,
            distancia_km: null,
            leitura_em: null,
            registrado_em: "2026-12-16T03:05:00+00:00",
          },
        ]),
      );
    });

    try {
      const linhas = await lerHistoricoChuvaRecenteSupabase(base, "chave", "2026-12-11");
      assert.match(urlRecebida, /historico_chuva_picos\?data=gte\.2026-12-11/);
      assert.deepEqual(linhas, [
        {
          pico_id: "cipo",
          data: "2026-12-15",
          status: "sem_pluviometro",
          registrado_em: "2026-12-16T03:05:00+00:00",
        },
      ]);

      negar = true;
      await assert.rejects(
        lerHistoricoChuvaRecenteSupabase(base, "chave", "2026-12-11"),
        /historico_chuva_picos falhou: HTTP 500/,
      );
    } finally {
      fechar();
    }
  },
);

test("chamarRotaRpcSupabase envia o payload JSON autenticado e falha explicitamente em erro HTTP", async () => {
  let corpoRecebido = "";
  let autorizacao = "";
  let falhar = false;
  const { base, fechar } = await iniciarServidor((req, res) => {
    autorizacao = String(req.headers.authorization ?? "");
    const pedacos: Uint8Array[] = [];
    req.on("data", (c) => pedacos.push(c));
    req.on("end", () => {
      corpoRecebido = Buffer.concat(pedacos).toString("utf-8");
      res.writeHead(falhar ? 400 : 204);
      res.end(falhar ? "registro inválido" : "");
    });
  });

  try {
    await chamarRotaRpcSupabase(base, "chave-sr", "/rest/v1/rpc/teste", { p_registros: [] });
    assert.equal(autorizacao, "Bearer chave-sr");
    assert.deepEqual(JSON.parse(corpoRecebido), { p_registros: [] });

    falhar = true;
    await assert.rejects(
      chamarRotaRpcSupabase(base, "chave-sr", "/rest/v1/rpc/teste", {}),
      /RPC \/rest\/v1\/rpc\/teste falhou \(400\): registro inválido/,
    );
  } finally {
    fechar();
  }
});

test(
  "Leituras de slots executam 1 retry curto em falhas transitórias (timeout ou HTTP 503/429) e falham rápido em 4xx definitivo",
  async () => {
    let tentativasMalha = 0;
    let tentativasAlt = 0;
    let tentativasHist = 0;
    let tentativas403 = 0;
    let modo:
      | "timeout_uma_vez"
      | "timeout_sempre"
      | "503_uma_vez"
      | "403_definitivo" = "timeout_uma_vez";

    const { base, fechar } = await iniciarServidor((req, res) => {
      const url = req.url ?? "";
      if (modo === "403_definitivo") {
        tentativas403++;
        res.writeHead(403, { "content-type": "text/plain" });
        res.end("proibido");
        return;
      }
      if (url.includes("snapshots_malha_viaria_picos")) {
        tentativasMalha++;
        if (
          modo === "timeout_sempre" ||
          (modo === "timeout_uma_vez" && tentativasMalha === 1)
        ) {
          // Simula travamento além do timeout para disparar AbortSignal.timeout
          setTimeout(() => {
            if (!res.writableEnded) res.destroy();
          }, 200);
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify([{ versao_hash: "osm-br-v6-32-ok" }]));
        return;
      }
      if (url.includes("snapshots_altimetria_picos")) {
        tentativasAlt++;
        if (modo === "503_uma_vez" && tentativasAlt === 1) {
          res.writeHead(503, { "content-type": "text/plain" });
          res.end("temporariamente indisponivel");
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify([{
            altimetria_por_pico: { cipo: { grade_dem_m: [1100] } },
          }]),
        );
        return;
      }
      tentativasHist++;
      if (modo === "503_uma_vez" && tentativasHist === 1) {
        res.writeHead(429, { "content-type": "text/plain" });
        res.end("rate limit transitorio");
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end("[]");
    });

    try {
      // Timeout na 1ª tentativa recupera automaticamente na 2ª tentativa
      modo = "timeout_uma_vez";
      const hash = await lerVersaoMalhaViariaSupabase(base, "chave", {
        timeoutMs: 60,
        atrasoRetryMs: 1,
      });
      assert.equal(hash, "osm-br-v6-32-ok");
      assert.equal(tentativasMalha, 2);

      // HTTP 503 e 429 transitórios recuperam na 2ª tentativa
      modo = "503_uma_vez";
      const alt = await lerAltimetriaExistenteSupabase(base, "chave", {
        atrasoRetryMs: 1,
      });
      assert.deepEqual(Object.keys(alt), ["cipo"]);
      assert.equal(tentativasAlt, 2);

      const hist = await lerHistoricoChuvaRecenteSupabase(
        base,
        "chave",
        "2026-12-20",
        { atrasoRetryMs: 1 },
      );
      assert.deepEqual(hist, []);
      assert.equal(tentativasHist, 2);

      // Timeout persistente em todas as tentativas falha explicitamente após esgotar retry
      modo = "timeout_sempre";
      tentativasMalha = 0;
      await assert.rejects(
        lerVersaoMalhaViariaSupabase(base, "chave", {
          timeoutMs: 40,
          atrasoRetryMs: 1,
        }),
      );
      assert.equal(tentativasMalha, 2);

      // Erro 4xx definitivo (403) NÃO faz retry (fail-fast imediato em 1 tentativa)
      modo = "403_definitivo";
      await assert.rejects(
        lerVersaoMalhaViariaSupabase(base, "chave", { atrasoRetryMs: 1 }),
        /403/,
      );
      assert.equal(tentativas403, 1);
    } finally {
      fechar();
    }
  },
);

test(
  "deveVerificarSnapshotEstatico pula leituras dentro de 24h com mesmo catálogo saudável e dispara ao vencer 24h, mudar catálogo ou após falha",
  () => {
    const t0 = new Date("2026-12-22T00:00:00.000Z");
    const t10m = new Date("2026-12-22T00:10:00.000Z");
    const t23h59 = new Date(
      t0.getTime() + INTERVALO_VERIFICACAO_SNAPSHOTS_ESTATICOS_MS - 60_000,
    );
    const t24h = new Date(
      t0.getTime() + INTERVALO_VERIFICACAO_SNAPSHOTS_ESTATICOS_MS,
    );

    // Boot inicial sem verificação prévia -> precisa verificar
    assert.equal(
      deveVerificarSnapshotEstatico({
        agora: t0,
        hashCatalogoAtual: "hash-32",
      }),
      true,
    );

    // Dentro de 24h, mesmo catálogo, saúde ok e cache válido -> pula leitura
    assert.equal(
      deveVerificarSnapshotEstatico({
        agora: t10m,
        verificadoEmIso: t0.toISOString(),
        hashCatalogoAnterior: "hash-32",
        hashCatalogoAtual: "hash-32",
        saudeAnteriorStatus: "ok",
        dadosEmCacheValidos: true,
      }),
      false,
    );
    assert.equal(
      deveVerificarSnapshotEstatico({
        agora: t23h59,
        verificadoEmIso: t0.toISOString(),
        hashCatalogoAnterior: "hash-32",
        hashCatalogoAtual: "hash-32",
        saudeAnteriorStatus: "ok",
        dadosEmCacheValidos: true,
      }),
      false,
    );

    // Ao completar 24h -> reconsulta periódica obrigatória
    assert.equal(
      deveVerificarSnapshotEstatico({
        agora: t24h,
        verificadoEmIso: t0.toISOString(),
        hashCatalogoAnterior: "hash-32",
        hashCatalogoAtual: "hash-32",
        saudeAnteriorStatus: "ok",
        dadosEmCacheValidos: true,
      }),
      true,
    );

    // Mudança no catálogo de picos (novo pico / coordenada alterada) -> reconsulta imediata
    assert.equal(
      deveVerificarSnapshotEstatico({
        agora: t10m,
        verificadoEmIso: t0.toISOString(),
        hashCatalogoAnterior: "hash-32",
        hashCatalogoAtual: "hash-33",
        saudeAnteriorStatus: "ok",
        dadosEmCacheValidos: true,
      }),
      true,
    );

    // Falha anterior -> reconsulta imediata no próximo tick (não espera 24h)
    assert.equal(
      deveVerificarSnapshotEstatico({
        agora: t10m,
        verificadoEmIso: t0.toISOString(),
        hashCatalogoAnterior: "hash-32",
        hashCatalogoAtual: "hash-32",
        saudeAnteriorStatus: "falha",
        dadosEmCacheValidos: true,
      }),
      true,
    );

    // Cache ausente/incompleto, timestamp ausente ou data inválida -> reconsulta imediata
    assert.equal(
      deveVerificarSnapshotEstatico({
        agora: t10m,
        verificadoEmIso: t0.toISOString(),
        hashCatalogoAnterior: "hash-32",
        hashCatalogoAtual: "hash-32",
        saudeAnteriorStatus: "ok",
        dadosEmCacheValidos: false,
      }),
      true,
    );
    assert.equal(
      deveVerificarSnapshotEstatico({
        agora: t10m,
        hashCatalogoAnterior: "hash-32",
        hashCatalogoAtual: "hash-32",
        saudeAnteriorStatus: "ok",
        dadosEmCacheValidos: true,
      }),
      true,
    );
    assert.equal(
      deveVerificarSnapshotEstatico({
        agora: t10m,
        verificadoEmIso: "data-invalida",
        hashCatalogoAnterior: "hash-32",
        hashCatalogoAtual: "hash-32",
        saudeAnteriorStatus: "ok",
        dadosEmCacheValidos: true,
      }),
      true,
    );
  },
);
