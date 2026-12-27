// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import {
  calcularHashCatalogoViario,
  coletarMalhaViariaHierarquicaOsm,
} from "./malha_viaria_osm.ts";
import { RegistroSaudeFontes } from "./saude_fontes.ts";
import type { PicoCoordenada } from "./tipos_clima.ts";

const PICOS_MG: PicoCoordenada[] = [
  { id: "serra_cipo", latitude: -19.34, longitude: -43.62 },
];

Deno.test("malha_viaria_osm: faz failover entre espelhos Overpass, costura fragmentos BR-xxx bidirecionalmente e filtra classes excluídas", async () => {
  let requisicoesTimeout = 0;
  let requisicoesValido = 0;
  let queryRecebida = "";

  const ac = new AbortController();
  const espelhoTimeout = Deno.serve(
    { port: 0, hostname: "127.0.0.1", signal: ac.signal, onListen: () => {} },
    () => {
      requisicoesTimeout++;
      return new Response(
        JSON.stringify({
          remark: 'runtime error: Query timed out in "query" at line 4 after 60 seconds.',
          elements: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
  );

  const espelhoValido = Deno.serve(
    { port: 0, hostname: "127.0.0.1", signal: ac.signal, onListen: () => {} },
    async (req) => {
      requisicoesValido++;
      const texto = await req.text();
      queryRecebida = new URLSearchParams(texto).get("data") ?? "";
      return new Response(
        JSON.stringify({
          elements: [
            {
              type: "relation",
              id: 9001,
              tags: { type: "route", route: "road", ref: "BR-040" },
              members: [
                { type: "way", ref: 101, role: "" },
                { type: "way", ref: 102, role: "" },
                { type: "way", ref: 103, role: "" },
              ],
            },
            {
              type: "way",
              id: 101,
              tags: { highway: "trunk", ref: "BR-040" },
              geometry: [
                { lon: -43.95, lat: -19.92 },
                { lon: -43.8, lat: -20.15 },
              ],
            },
            {
              type: "way",
              id: 102,
              // Sem tags.ref próprio: herda BR-040 da relation pai em highway=primary e costura para frente
              tags: { highway: "primary" },
              geometry: [
                { lon: -43.8, lat: -20.15 },
                { lon: -43.65, lat: -20.38 },
              ],
            },
            {
              type: "way",
              id: 103,
              // Segmento em direção invertida conectado ao início de 101 (costura para trás)
              tags: { highway: "primary" },
              geometry: [
                { lon: -43.95, lat: -19.92 },
                { lon: -44.1, lat: -19.7 },
              ],
            },
            {
              type: "way",
              id: 104,
              // Classe excluída (_link / service) deve ser ignorada
              tags: { highway: "trunk_link", ref: "BR-040" },
              geometry: [
                { lon: -43.9, lat: -19.9 },
                { lon: -43.91, lat: -19.91 },
              ],
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
  );

  // Servidor 502 simula falha HTTP no primeiro espelho
  const espelho502 = Deno.serve(
    { port: 0, hostname: "127.0.0.1", signal: ac.signal, onListen: () => {} },
    () => new Response("Bad Gateway", { status: 502 }),
  );

  try {
    const url502 = `http://127.0.0.1:${espelho502.addr.port}/api/interpreter`;
    const urlTimeout = `http://127.0.0.1:${espelhoTimeout.addr.port}/api/interpreter`;
    const urlValida = `http://127.0.0.1:${espelhoValido.addr.port}/api/interpreter`;

    const saude = new RegistroSaudeFontes();
    const rodovias = await coletarMalhaViariaHierarquicaOsm(PICOS_MG, {
      endpointsOverpass: [url502, urlTimeout, urlValida],
      saude,
    });

    assertEquals(requisicoesTimeout, 1);
    assertEquals(requisicoesValido, 1);
    assertEquals(calcularHashCatalogoViario(PICOS_MG).startsWith("osm-br-v6-"), true);
    assertEquals(queryRecebida.includes('relation["route"="road"]["ref"~"BR-"]'), true);
    assertEquals(rodovias.length, 1);
    assertEquals(rodovias[0].codigo, "BR-040");
    assertEquals(rodovias[0].poligono[0], [-44.1, -19.7]);
    assertEquals(rodovias[0].poligono[rodovias[0].poligono.length - 1], [-43.65, -20.38]);
    assertEquals(saude.paraJson()["overpass_osm"]?.status, "ok");

    // Todos os espelhos falhando -> lança erro Fail-Fast e registra falha em saude
    const saudeFalha = new RegistroSaudeFontes();
    await assertRejects(
      () =>
        coletarMalhaViariaHierarquicaOsm(PICOS_MG, {
          endpointsOverpass: [url502, urlTimeout],
          saude: saudeFalha,
        }),
      Error,
      "Falha ao consultar espelhos Overpass",
    );
    assertEquals(saudeFalha.possuiFalha("overpass_osm"), true);
  } finally {
    ac.abort();
    await Promise.all([espelho502.finished, espelhoTimeout.finished, espelhoValido.finished]);
  }
});
