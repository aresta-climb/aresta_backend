// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import http from "node:http";
import {
  acumularBufferHistoricoClimaSupabase,
  criarEstadoOrquestradorVazio,
  lerBufferHistoricoDiaSupabase,
  lerEstadoOrquestradorSupabase,
  listarDatasBufferHistoricoSupabase,
  removerDatasBufferHistoricoSupabase,
  salvarEstadoOrquestradorSupabase,
} from "./cliente_estado_orquestrador.ts";

Deno.test("cliente_estado_orquestrador: lê/salva estado privado, lista datas leves, lê 1 dia por vez e aciona RPCs do buffer", async () => {
  let estadoArmazenado: Record<string, unknown> | null = null;
  const buffers = new Map<string, Record<string, unknown>>();
  const caminhos: string[] = [];
  let falharProximo = false;

  const servidor = http.createServer(async (req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    caminhos.push(`${req.method} ${u.pathname}${u.search}`);
    if (falharProximo) {
      falharProximo = false;
      res.writeHead(500).end("erro simulado");
      return;
    }
    const pedacos: Uint8Array[] = [];
    for await (const c of req) pedacos.push(c as Uint8Array);
    const texto = Buffer.concat(pedacos).toString("utf-8");

    if (u.pathname === "/rest/v1/estado_orquestrador_clima" && req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(estadoArmazenado ? [estadoArmazenado] : []));
      return;
    }
    if (u.pathname === "/rest/v1/rpc/salvar_estado_orquestrador_clima") {
      const p = JSON.parse(texto);
      estadoArmazenado = {
        chave: "principal",
        ultima_atualizacao_por_fonte: p.p_ultima_atualizacao_por_fonte,
        ultimo_quadro_pardig_utc: p.p_ultimo_quadro_pardig_utc,
        ultima_data_arquivada_utc: p.p_ultima_data_arquivada_utc,
        backoff_por_fonte: p.p_backoff_por_fonte,
        saude_fontes: p.p_saude_fontes,
        cache_met_norway_por_pico: p.p_cache_met_norway_por_pico,
        cache_estado_tempo_real: p.p_cache_estado_tempo_real,
        estado_picos: p.p_estado_picos,
      };
      res.writeHead(204).end();
      return;
    }
    if (u.pathname === "/rest/v1/rpc/acumular_buffer_historico_clima_diario") {
      const p = JSON.parse(texto);
      buffers.set(p.p_data_utc, {
        data_utc: p.p_data_utc,
        picos_coordenadas: p.p_picos_coordenadas,
        rodadas: p.p_rodadas,
        ticks_tempo_real: p.p_ticks_tempo_real,
        quadros_pardig: p.p_quadros_pardig,
        alertas_inmet: p.p_alertas_inmet,
      });
      res.writeHead(204).end();
      return;
    }
    if (u.pathname === "/rest/v1/buffer_historico_clima_diario" && req.method === "GET") {
      const select = u.searchParams.get("select");
      const filtroData = u.searchParams.get("data_utc");
      res.writeHead(200, { "content-type": "application/json" });
      if (select === "data_utc") {
        const datas = [...buffers.keys()].sort().map((d) => ({ data_utc: d }));
        res.end(JSON.stringify(datas));
        return;
      }
      if (filtroData?.startsWith("eq.")) {
        const d = filtroData.slice(3);
        const item = buffers.get(d);
        res.end(JSON.stringify(item ? [item] : []));
        return;
      }
    }
    if (u.pathname === "/rest/v1/rpc/remover_buffer_historico_clima_diario") {
      const p = JSON.parse(texto);
      for (const d of p.p_datas_utc as string[]) buffers.delete(d);
      res.writeHead(204).end();
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;

  try {
    const inicial = await lerEstadoOrquestradorSupabase(base, "sr");
    assertEquals(inicial, criarEstadoOrquestradorVazio());

    estadoArmazenado = { chave: "principal" };
    const parcial = await lerEstadoOrquestradorSupabase(base, "sr");
    assertEquals(parcial, criarEstadoOrquestradorVazio());

    const novoEstado = {
      ...criarEstadoOrquestradorVazio(),
      ultima_data_arquivada_utc: "2026-12-17",
      ultimo_quadro_pardig_utc: "2026-12-18T12:00:00.000Z",
    };
    await salvarEstadoOrquestradorSupabase(base, "sr", novoEstado);
    const relido = await lerEstadoOrquestradorSupabase(base, "sr");
    assertEquals(relido.ultima_data_arquivada_utc, "2026-12-17");
    assertEquals(relido.ultimo_quadro_pardig_utc, "2026-12-18T12:00:00.000Z");

    await acumularBufferHistoricoClimaSupabase(base, "sr", {
      data_utc: "2026-12-18",
      picos_coordenadas: [
        { pico_id: "p1", latitude: -19.3, longitude: -43.6, altitude_m: 1100 },
      ],
      rodadas: [],
      ticks_tempo_real: [],
      quadros_pardig: [],
      alertas_inmet: [],
    });
    assertEquals(await listarDatasBufferHistoricoSupabase(base, "sr"), ["2026-12-18"]);
    const dia = await lerBufferHistoricoDiaSupabase(base, "sr", "2026-12-18");
    assertEquals(dia?.picos_coordenadas.length, 1);
    assertEquals(await lerBufferHistoricoDiaSupabase(base, "sr", "2026-12-10"), null);

    await removerDatasBufferHistoricoSupabase(base, "sr", []);
    await removerDatasBufferHistoricoSupabase(base, "sr", ["2026-12-18"]);
    assertEquals(await listarDatasBufferHistoricoSupabase(base, "sr"), []);

    // Falhas HTTP explícitas em todas as operações (Fail-Fast)
    falharProximo = true;
    await assertRejects(() => lerEstadoOrquestradorSupabase(base, "sr"), Error, "HTTP 500");
    falharProximo = true;
    await assertRejects(() => salvarEstadoOrquestradorSupabase(base, "sr", novoEstado), Error, "500");
    falharProximo = true;
    await assertRejects(
      () =>
        acumularBufferHistoricoClimaSupabase(base, "sr", {
          data_utc: "2026-12-18",
          picos_coordenadas: [],
          rodadas: [],
          ticks_tempo_real: [],
          quadros_pardig: [],
          alertas_inmet: [],
        }),
      Error,
      "500",
    );
    falharProximo = true;
    await assertRejects(() => listarDatasBufferHistoricoSupabase(base, "sr"), Error, "HTTP 500");
    falharProximo = true;
    await assertRejects(() => lerBufferHistoricoDiaSupabase(base, "sr", "2026-12-18"), Error, "HTTP 500");
    falharProximo = true;
    await assertRejects(() => removerDatasBufferHistoricoSupabase(base, "sr", ["2026-12-18"]), Error, "500");
  } finally {
    servidor.close();
  }
});
