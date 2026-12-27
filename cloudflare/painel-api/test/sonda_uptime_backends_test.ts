// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals } from "@std/assert";
import { ClienteSupabasePainelFake } from "./cliente_supabase_painel_fake.ts";
import {
  ALVOS_SONDA_HTTP_CANONICOS,
  executarSondasUptimeBackends,
} from "../src/sonda_uptime_backends.ts";

Deno.test("sonda_uptime_backends: sonda todos os 13 alvos canonicos (incluindo aresta-cemaden-proxy e CF Access), HEAD nas CDNs, timeout com status null e snapshot Supabase", async () => {
  assertEquals(ALVOS_SONDA_HTTP_CANONICOS.length, 12);

  const metodosPorUrl = new Map<string, string>();
  const cabecalhosPorUrl = new Map<string, Headers>();
  const clienteSupabase = new ClienteSupabasePainelFake();
  clienteSupabase.snapshotBanco.tamanho_banco_bytes = 60_000_000;

  const fetchFn: typeof fetch = (entrada, init) => {
    const url = String(entrada);
    const host = new URL(url).hostname;
    metodosPorUrl.set(url, init?.method ?? "GET");
    cabecalhosPorUrl.set(url, new Headers(init?.headers));

    if (host === "ntfy.arestaclimb.com") {
      return Promise.reject(new DOMException("Tempo esgotado", "TimeoutError"));
    }
    if (host === "analytics.arestaclimb.com") {
      return Promise.resolve(new Response("erro", { status: 503 }));
    }
    return Promise.resolve(new Response("ok", { status: 200 }));
  };

  let relogio = 1_000;
  const linha = await executarSondasUptimeBackends({
    clienteSupabase,
    fetchFn,
    cabecalhosPorAlvo: {
      "aresta-cemaden-proxy": {
        "CF-Access-Client-Id": "id-teste",
        "CF-Access-Client-Secret": "segredo-teste",
      },
    },
    agoraIso: () => "2026-12-26T00:05:00Z",
    agoraMs: () => {
      relogio += 12;
      return relogio;
    },
  });

  assertEquals(linha.ts, "2026-12-26T00:05:00Z");
  assertEquals(Object.keys(linha.alvos).length, 13);
  assertEquals(linha.db_bytes, 60_000_000);
  assertEquals(linha.alvos["aresta-catalogo"].ok, true);
  assertEquals(linha.alvos["aresta-catalogo"].status, 200);
  assertEquals(linha.alvos["aresta-cemaden-proxy"].ok, true);
  assertEquals(linha.alvos["aresta-cemaden-proxy"].status, 200);
  assertEquals(
    cabecalhosPorUrl.get("https://cemaden-proxy.arestaclimb.com/health")?.get(
      "cf-access-client-id",
    ),
    "id-teste",
  );
  assertEquals(linha.alvos["supabase-postgres"].ok, true);
  assertEquals(linha.alvos["supabase-postgres"].status, 200);

  // Timeout/rede grava status: null (jamais 0 sintético)
  assertEquals(linha.alvos["ntfy-vm"].ok, false);
  assertEquals(linha.alvos["ntfy-vm"].status, null);
  assertEquals(linha.alvos["ntfy-vm"].erro, "Tempo esgotado");

  // HTTP 503 grava status real 503
  assertEquals(linha.alvos["umami-web"].ok, false);
  assertEquals(linha.alvos["umami-web"].status, 503);

  // CDNs usam HEAD
  assertEquals(
    metodosPorUrl.get("https://serving.arestaclimb.com/v4/indice.binarypb"),
    "HEAD",
  );
  assertEquals(
    metodosPorUrl.get("https://dinamico.arestaclimb.com/v1/indice.binarypb"),
    "HEAD",
  );
});

Deno.test("sonda_uptime_backends: falha no snapshot Supabase marca alvo supabase-postgres como indisponivel sem abortar demais alvos", async () => {
  const clienteSupabase = new ClienteSupabasePainelFake();
  clienteSupabase.erroForcadoSnapshot = "Postgres timeout";

  const linha = await executarSondasUptimeBackends({
    clienteSupabase,
    fetchFn: () => Promise.resolve(new Response("ok", { status: 200 })),
    agoraIso: () => "2026-12-26T00:10:00Z",
  });

  assertEquals(linha.alvos["supabase-postgres"].ok, false);
  assertEquals(linha.alvos["supabase-postgres"].status, null);
  assertEquals(linha.alvos["supabase-postgres"].erro, "Postgres timeout");
  assertEquals(linha.db_bytes, null);
  assertEquals(linha.alvos["aresta-catalogo"].ok, true);
});
