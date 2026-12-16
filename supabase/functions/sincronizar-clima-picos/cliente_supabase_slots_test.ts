// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import {
  chamarRotaRpcSupabase,
  lerAltimetriaExistenteSupabase,
  lerHistoricoChuvaRecenteSupabase,
  lerSaudeFontesAnteriorSupabase,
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
            : url.includes("estado_clima_picos")
            ? [{
              saude_fontes: {
                radar_rainviewer: {
                  status: "ok",
                  verificado_em: "2026-12-06T20:00:00.000Z",
                  detalhe: "24 tiles z=7",
                },
              },
            }]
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
      await assert.rejects(
        lerSaudeFontesAnteriorSupabase(base, "chave"),
        /estado_clima_picos.*403/,
      );

      // Tabela legitimamente vazia continua sendo "sem dados", não erro
      modo = "vazio";
      assert.deepEqual(await lerAltimetriaExistenteSupabase(base, "chave"), {});
      assert.equal(await lerVersaoMalhaViariaSupabase(base, "chave"), null);
      assert.deepEqual(await lerSaudeFontesAnteriorSupabase(base, "chave"), {});

      modo = "com_dados";
      const alt = await lerAltimetriaExistenteSupabase(base, "chave");
      assert.deepEqual(Object.keys(alt), ["cipo"]);
      assert.equal(await lerVersaoMalhaViariaSupabase(base, "chave"), "abc123");
      assert.deepEqual(await lerSaudeFontesAnteriorSupabase(base, "chave"), {
        radar_rainviewer: {
          status: "ok",
          verificado_em: "2026-12-06T20:00:00.000Z",
          detalhe: "24 tiles z=7",
        },
      });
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
