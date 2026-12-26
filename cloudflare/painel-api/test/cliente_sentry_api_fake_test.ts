// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import {
  CacheVolatilPainelFake,
  ClienteSentryApiFake,
} from "../src/cliente_sentry_api_fake.ts";

Deno.test("cliente_sentry_api_fake: filtra por projeto, servico e ambiente e simula falhas deterministicas", async () => {
  const fake = new ClienteSentryApiFake();
  const todos = await fake.consultarErros({ periodo: "7d" });
  assertEquals(todos.total_eventos > 0, true);
  assertEquals(todos.projetos_disponiveis.includes("aresta-backend"), true);
  assertEquals(todos.issues_abertas.length > 0, true);

  const filtrados = await fake.consultarErros({
    periodo: "24h",
    projeto: "aresta-backend",
    servico: "painel-api",
    ambiente: "producao",
  });
  assertEquals(filtrados.projeto, "aresta-backend");
  assertEquals(filtrados.servico, "painel-api");
  assertEquals(filtrados.ambiente, "producao");
  assertEquals(
    filtrados.issues_abertas.every(
      (i) => i.projeto === "aresta-backend" && i.servico === "painel-api",
    ),
    true,
  );

  const semMatchTeste = await fake.consultarErros({ ambiente: "teste" });
  assertEquals(semMatchTeste.issues_abertas.length, 0);
  const semMatchDev = await fake.consultarErros({ ambiente: "dev" });
  assertEquals(semMatchDev.issues_abertas.length, 0);
  const semMatchServico = await fake.consultarErros({ servico: "outro-servico" });
  assertEquals(semMatchServico.issues_abertas.length, 0);
  fake.issuesBase.push({
    ...fake.issuesBase[0],
    id: "1003",
    ambiente: "dev",
  });
  const semMatchProd = await fake.consultarErros({ projeto: "aresta-backend", ambiente: "producao" });
  assertEquals(semMatchProd.issues_abertas.length, 1);

  fake.erroForcado = "Sentry HTTP 503";
  await assertRejects(() => fake.consultarErros({}), Error, "Sentry HTTP 503");
});

Deno.test("cliente_sentry_api_fake: CacheVolatilPainelFake armazena apenas respostas com Cache-Control public/max-age (rejeitando no-store como Cloudflare)", async () => {
  const cache = new CacheVolatilPainelFake();
  await cache.put(
    "https://cache.interno/no-store",
    new Response("{}", { headers: { "Cache-Control": "no-store" } }),
  );
  assertEquals(await cache.match("https://cache.interno/no-store"), undefined);

  await cache.put(
    "https://cache.interno/ok",
    new Response('{"ok":true}', { headers: { "Cache-Control": "public, max-age=180" } }),
  );
  const hit = await cache.match("https://cache.interno/ok");
  assertEquals(await hit?.text(), '{"ok":true}');
});
