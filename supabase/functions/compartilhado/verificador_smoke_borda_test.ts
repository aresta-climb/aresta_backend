// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  ALVOS_SMOKE_BORDA_OFICIAIS,
  avaliarRespostaAlvoSmoke,
  type DefinicaoAlvoSmokeBorda,
  executarCliSmokeBorda,
  executarSmokeBorda,
  formatarRelatorioSmokeBorda,
} from "./verificador_smoke_borda.ts";

Deno.test("verificador_smoke_borda: aprova alvo quando status, cabecalhos e trecho de corpo cumprem contrato", () => {
  const alvo: DefinicaoAlvoSmokeBorda = {
    id: "portal-home",
    url: "https://arestaclimb.com/",
    metodo: "GET",
    statusEsperado: 200,
    cabecalhosObrigatorios: {
      "content-security-policy": "default-src 'self'",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
    },
    trechoCorpoObrigatorio: "Aresta Climb",
  };

  const resp = new Response("<html><title>Aresta Climb</title></html>", {
    status: 200,
    headers: {
      "Content-Security-Policy": "default-src 'self'; object-src 'none'",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
    },
  });

  const resultado = avaliarRespostaAlvoSmoke(alvo, resp, "<html><title>Aresta Climb</title></html>", 42);
  assertEquals(resultado.ok, true);
  assertEquals(resultado.falhas, []);
  assertEquals(resultado.latenciaMs, 42);
});

Deno.test("verificador_smoke_borda: denuncia status divergente, cabecalho ausente/invalido e corpo sem marcador SSG", () => {
  const alvo: DefinicaoAlvoSmokeBorda = {
    id: "portal-termos",
    url: "https://arestaclimb.com/termos-de-uso",
    metodo: "GET",
    statusEsperado: 200,
    cabecalhosObrigatorios: {
      "content-security-policy": "default-src 'self'",
      "x-content-type-options": "nosniff",
    },
    trechoCorpoObrigatorio: 'data-prerenderizado="true"',
  };

  const resp = new Response("<main>loader</main>", {
    status: 503,
    headers: {
      "X-Content-Type-Options": "invalido",
    },
  });

  const resultado = avaliarRespostaAlvoSmoke(alvo, resp, "<main>loader</main>", 80);
  assertEquals(resultado.ok, false);
  assertEquals(resultado.falhas.length, 4);
  assertStringIncludes(resultado.falhas.join(" | "), "HTTP 503");
  assertStringIncludes(resultado.falhas.join(" | "), "content-security-policy");
  assertStringIncludes(resultado.falhas.join(" | "), "x-content-type-options");
  assertStringIncludes(resultado.falhas.join(" | "), 'data-prerenderizado="true"');
});

Deno.test("verificador_smoke_borda: executa sondas concorrentes com AbortSignal, headers opcionais e captura erro de rede", async () => {
  const sinais: Array<AbortSignal | undefined> = [];
  const cabecalhosRecebidos: Record<string, string | null> = {};

  const alvos: DefinicaoAlvoSmokeBorda[] = [
    {
      id: "worker-ok",
      url: "https://catalogo.arestaclimb.com/health",
      metodo: "GET",
      statusEsperado: 200,
      cabecalhosObrigatorios: { "x-robots-tag": "noindex" },
    },
    {
      id: "worker-cf-access",
      url: "https://cemaden-proxy.arestaclimb.com/health",
      metodo: "GET",
      statusEsperado: 200,
      cabecalhosObrigatorios: { "cache-control": "no-store" },
    },
    {
      id: "worker-rede-erro",
      url: "https://indisponivel.arestaclimb.com/health",
      metodo: "HEAD",
      statusEsperado: 200,
    },
    {
      id: "portal-ssg",
      url: "https://arestaclimb.com/termos-de-uso",
      metodo: "GET",
      statusEsperado: 200,
      trechoCorpoObrigatorio: 'data-prerenderizado="true"',
    },
    {
      id: "worker-erro-string",
      url: "https://erro-string.arestaclimb.com/health",
      metodo: "GET",
      statusEsperado: 200,
    },
  ];

  const fetchFake: typeof fetch = (input, init) => {
    const url = String(input);
    sinais.push(init?.signal ?? undefined);
    if (url.includes("indisponivel")) {
      return Promise.reject(new Error("DNS SERVFAIL simulado"));
    }
    if (url.includes("erro-string")) {
      return Promise.reject("falha bruta");
    }
    if (url.includes("termos-de-uso")) {
      return Promise.resolve(
        new Response('<main data-prerenderizado="true"></main>', { status: 200 }),
      );
    }
    if (url.includes("cemaden-proxy")) {
      const headers = new Headers(init?.headers);
      cabecalhosRecebidos["cf-access-client-id"] = headers.get("CF-Access-Client-Id");
      return Promise.resolve(
        new Response("ok", { status: 200, headers: { "Cache-Control": "no-store" } }),
      );
    }
    return Promise.resolve(
      new Response("ok", { status: 200, headers: { "X-Robots-Tag": "noindex, nofollow" } }),
    );
  };

  const relatorio = await executarSmokeBorda({
    alvos,
    fetchFn: fetchFake,
    timeoutMs: 3_000,
    cabecalhosPorAlvo: {
      "worker-cf-access": { "CF-Access-Client-Id": "id-teste" },
    },
  });

  assertEquals(sinais.length, 5);
  assert(sinais.every((s) => s instanceof AbortSignal));
  assertEquals(cabecalhosRecebidos["cf-access-client-id"], "id-teste");
  assertEquals(relatorio.sucessoGeral, false);
  assertEquals(relatorio.aprovados, 3);
  assertEquals(relatorio.reprovados, 2);

  const texto = formatarRelatorioSmokeBorda(relatorio);
  assertStringIncludes(texto, "[OK] worker-ok");
  assertStringIncludes(texto, "[FALHA] worker-rede-erro");
  assertStringIncludes(texto, "DNS SERVFAIL simulado");
});

Deno.test("verificador_smoke_borda: catalogo oficial inclui portal arestaclimb.com e Workers publicos da borda", () => {
  const ids = ALVOS_SMOKE_BORDA_OFICIAIS.map((a) => a.id);
  for (
    const esperado of [
      "portal-arestaclimb-home",
      "portal-arestaclimb-termos-ssg",
      "worker-catalogo-health",
      "worker-app-links-health",
      "worker-app-links-assetlinks",
      "worker-feedback-health",
      "worker-fixalog-health",
      "worker-alertas-health",
      "worker-previa-health",
      "worker-cemaden-proxy-health",
    ]
  ) {
    assert(ids.includes(esperado), `Alvo oficial ausente: ${esperado}`);
  }
});

Deno.test("verificador_smoke_borda: executarCliSmokeBorda retorna 0 com CF Access e 1 em falha", async () => {
  const saidas: string[] = [];
  let cabecalhoSecretRecebido: string | null = null;
  const alvoCemaden: DefinicaoAlvoSmokeBorda[] = [
    {
      id: "worker-cemaden-proxy-health",
      url: "https://cemaden-proxy.arestaclimb.com/health",
      metodo: "GET",
      statusEsperado: 200,
    },
  ];

  const codigoOk = await executarCliSmokeBorda({
    alvos: alvoCemaden,
    lerEnv: (k) =>
      k === "CEMADEN_PROXY_CF_ACCESS_CLIENT_ID"
        ? "cf-id"
        : (k === "CEMADEN_PROXY_CF_ACCESS_CLIENT_SECRET" ? "cf-secret" : undefined),
    fetchFn: (_input, init) => {
      cabecalhoSecretRecebido = new Headers(init?.headers).get("CF-Access-Client-Secret");
      return Promise.resolve(new Response("ok", { status: 200 }));
    },
    imprimir: (m) => saidas.push(m),
  });
  assertEquals(codigoOk, 0);
  assertEquals(cabecalhoSecretRecebido, "cf-secret");

  const codigoErro = await executarCliSmokeBorda({
    alvos: alvoCemaden,
    lerEnv: () => undefined,
    fetchFn: () => Promise.resolve(new Response("erro", { status: 500 })),
    imprimir: (m) => saidas.push(m),
  });
  assertEquals(codigoErro, 1);

  // Sem credenciais CF Access e sem alvos customizados: cemaden-proxy exige bloqueio Zero Trust (403)
  const codigoZeroTrust = await executarCliSmokeBorda({
    lerEnv: () => undefined,
    fetchFn: (input) => {
      const url = String(input);
      if (url.includes("cemaden-proxy")) {
        return Promise.resolve(new Response("Forbidden", { status: 403 }));
      }
      return Promise.resolve(
        new Response(
          'Aresta Climb data-prerenderizado="true" delegate_permission/common.handle_all_urls',
          {
            status: 200,
            headers: {
              "Content-Security-Policy": "default-src 'self'",
              "X-Content-Type-Options": "nosniff",
              "X-Frame-Options": "DENY",
              "X-Robots-Tag": "noindex, nofollow",
              "Content-Type": "application/json",
            },
          },
        ),
      );
    },
    imprimir: (m) => saidas.push(m),
  });
  assertEquals(codigoZeroTrust, 0);
  assertEquals(saidas.length, 3);
});
