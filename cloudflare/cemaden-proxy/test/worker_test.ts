// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertStringIncludes } from "@std/assert";
import {
  ROTA_COLETAR_LOTE_UFS_CEMADEN,
  ROTA_OBTER_CADASTRO_CEMADEN,
  ROTA_VERIFICAR_SAUDE_CEMADEN_PROXY,
  URL_SERVIDOR_PADRAO,
} from "../../../aresta_api/openapi/generated/ts/cemaden_proxy.ts";
import { RelatorSentryFake } from "../../../supabase/functions/compartilhado/relator_sentry_fake.ts";
import {
  type AmbienteCemadenProxy,
  type ContextoExecucaoProxy,
  processarRequisicao,
  resolverConfiguracaoLoteCemaden,
} from "../src/index.ts";

function criarContextoTeste(): {
  ctx: ContextoExecucaoProxy;
  aguardarTodas: () => Promise<void>;
} {
  const promessas: Promise<unknown>[] = [];
  return {
    ctx: {
      waitUntil(p: Promise<unknown>) {
        promessas.push(p);
      },
    },
    async aguardarTodas() {
      await Promise.all(promessas);
    },
  };
}

Deno.test("cemaden-proxy: GET /health retorna 200 operacional com noindex e no-store", async () => {
  const req = new Request(`${URL_SERVIDOR_PADRAO}${ROTA_VERIFICAR_SAUDE_CEMADEN_PROXY}`);
  const res = await processarRequisicao(req, {});

  assertEquals(res.status, 200);
  assertEquals(res.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assertEquals(res.headers.get("Cache-Control"), "no-store");
  assertEquals(await res.json(), {
    status: "ok",
    servico: "aresta-cemaden-proxy",
  });
});

Deno.test("cemaden-proxy: rejeita metodos diferentes de GET e HEAD com 405 e rotas desconhecidas com 404", async () => {
  const resPost = await processarRequisicao(
    new Request(`${URL_SERVIDOR_PADRAO}${ROTA_COLETAR_LOTE_UFS_CEMADEN}?ufs=MG`, {
      method: "POST",
    }),
    { CEMADEN_PROXY_TOKEN: "segredo" },
  );
  assertEquals(resPost.status, 405);
  assertEquals(resPost.headers.get("Allow"), "GET, HEAD");

  const res404 = await processarRequisicao(
    new Request(`${URL_SERVIDOR_PADRAO}/desconhecida`),
    { CEMADEN_PROXY_TOKEN: "segredo" },
  );
  assertEquals(res404.status, 404);
});

Deno.test("cemaden-proxy: falha Fail-Fast (500 + Sentry) quando CEMADEN_PROXY_TOKEN nao esta configurado e retorna 401 para token invalido", async () => {
  const relator = new RelatorSentryFake();
  const { ctx, aguardarTodas } = criarContextoTeste();

  const res500 = await processarRequisicao(
    new Request(`${URL_SERVIDOR_PADRAO}${ROTA_COLETAR_LOTE_UFS_CEMADEN}?ufs=MG`, {
      headers: { Authorization: "Bearer qualquer" },
    }),
    { relatorSentry: relator, SENTRY_DSN: "https://fake@sentry.io/1" },
    ctx,
  );
  await aguardarTodas();

  assertEquals(res500.status, 500);
  assertEquals(relator.eventos.length, 1);
  assertStringIncludes(relator.eventos[0].mensagem, "CEMADEN_PROXY_TOKEN");

  // Sem ctx.waitUntil também despacha diretamente o relato de configuração
  const res500SemCtx = await processarRequisicao(
    new Request(`${URL_SERVIDOR_PADRAO}${ROTA_COLETAR_LOTE_UFS_CEMADEN}?ufs=MG`, {
      headers: { Authorization: "Bearer qualquer" },
    }),
    { relatorSentry: relator, SENTRY_DSN: "https://fake@sentry.io/1" },
  );
  assertEquals(res500SemCtx.status, 500);
  assertEquals(relator.eventos.length, 2);

  const res401 = await processarRequisicao(
    new Request(`${URL_SERVIDOR_PADRAO}${ROTA_COLETAR_LOTE_UFS_CEMADEN}?ufs=MG`, {
      headers: { Authorization: "Bearer errado" },
    }),
    { CEMADEN_PROXY_TOKEN: "segredo-correto", relatorSentry: relator },
    ctx,
  );
  assertEquals(res401.status, 401);
});

Deno.test("cemaden-proxy: retorna 400 para query ufs ausente, invalida ou acima de 15 UFs", async () => {
  const env: AmbienteCemadenProxy = { CEMADEN_PROXY_TOKEN: "segredo" };
  const headers = { Authorization: "Bearer segredo" };

  const r1 = await processarRequisicao(
    new Request(`${URL_SERVIDOR_PADRAO}${ROTA_COLETAR_LOTE_UFS_CEMADEN}`, { headers }),
    env,
  );
  assertEquals(r1.status, 400);

  const r2 = await processarRequisicao(
    new Request(`${URL_SERVIDOR_PADRAO}${ROTA_COLETAR_LOTE_UFS_CEMADEN}?ufs=MG,ZZ`, { headers }),
    env,
  );
  assertEquals(r2.status, 400);

  const r3 = await processarRequisicao(
    new Request(
      `${URL_SERVIDOR_PADRAO}${ROTA_COLETAR_LOTE_UFS_CEMADEN}?ufs=AC,AL,AM,AP,BA,CE,DF,ES,GO,MA,MG,MS,MT,PA,PB,PE`,
      { headers },
    ),
    env,
  );
  assertEquals(r3.status, 400);
});

Deno.test("cemaden-proxy: coleta lote de UFs em servidor HTTP real com retentativa, falha parcial e preservacao de payloads brutos", async () => {
  const tentativasPorUf = new Map<string, number>();
  const servidor = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen: () => {} }, (req) => {
    const url = new URL(req.url);
    if (url.pathname === "/getJson2.php") {
      const uf = url.searchParams.get("uf") ?? "";
      const n = (tentativasPorUf.get(uf) ?? 0) + 1;
      tentativasPorUf.set(uf, n);

      if (uf === "MG") {
        return new Response(
          JSON.stringify([{ idestacao: 9410, cidade: "Santa Luzia", ultimovalor: 0.4 }]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (uf === "SP") {
        // Falha 503 na 1a tentativa e recupera na 2a (retentativa curta)
        if (n === 1) return new Response("indisponivel", { status: 503 });
        return new Response(
          JSON.stringify([{ idestacao: 8154, cidade: "Pedra Bela", ultimovalor: 0.0 }]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (uf === "RJ") {
        // Simula pagina HTML de erro/WAF do gov.br
        return new Response("<html><body>Manutencao</body></html>", { status: 200 });
      }
      return new Response("erro", { status: 502 });
    }
    return new Response("not found", { status: 404 });
  });

  try {
    const base = `http://127.0.0.1:${servidor.addr.port}`;
    const relator = new RelatorSentryFake();
    const { ctx, aguardarTodas } = criarContextoTeste();

    const res = await processarRequisicao(
      new Request(`${URL_SERVIDOR_PADRAO}${ROTA_COLETAR_LOTE_UFS_CEMADEN}?ufs=MG,SP,RJ,BA`, {
        headers: { Authorization: "Bearer token-ok" },
      }),
      {
        CEMADEN_PROXY_TOKEN: "token-ok",
        CEMADEN_URL_LEITURAS_UF_BASE: `${base}/getJson2.php`,
        CEMADEN_ATRASO_RETENTATIVA_MS: "0",
        relatorSentry: relator,
        SENTRY_DSN: "https://fake@sentry.io/1",
      },
      ctx,
    );
    await aguardarTodas();

    assertEquals(res.status, 200);
    assertEquals(res.headers.get("Cache-Control"), "no-store");
    const corpo = await res.json();
    assertEquals(corpo.ok, {
      MG: [{ idestacao: 9410, cidade: "Santa Luzia", ultimovalor: 0.4 }],
      SP: [{ idestacao: 8154, cidade: "Pedra Bela", ultimovalor: 0.0 }],
    });
    assertEquals(Object.keys(corpo.erros).sort(), ["BA", "RJ"]);
    assertEquals(tentativasPorUf.get("SP"), 2);
    // Falha parcial nao dispara alerta de falha total no Worker (o orquestrador consolida)
    assertEquals(relator.eventos.length, 0);
  } finally {
    await servidor.shutdown();
  }
});

Deno.test("cemaden-proxy: retorna HTTP 502 com envelope de erros quando todas as UFs do lote falham sem duplicar alerta de upstream no Sentry (Issue #121)", async () => {
  const configPadrao = resolverConfiguracaoLoteCemaden({});
  assertEquals(configPadrao.timeoutMs, 8_000);
  assertEquals(configPadrao.orcamentoLoteMs, 20_000);
  const servidor = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen: () => {} }, () => {
    return new Response("indisponivel", { status: 503 });
  });

  try {
    const base = `http://127.0.0.1:${servidor.addr.port}`;
    const relator = new RelatorSentryFake();
    const { ctx, aguardarTodas } = criarContextoTeste();

    const res = await processarRequisicao(
      new Request(`${URL_SERVIDOR_PADRAO}${ROTA_COLETAR_LOTE_UFS_CEMADEN}?ufs=AC,AL`, {
        headers: { Authorization: "Bearer token-ok" },
      }),
      {
        CEMADEN_PROXY_TOKEN: "token-ok",
        CEMADEN_URL_LEITURAS_UF_BASE: `${base}/getJson2.php`,
        CEMADEN_ATRASO_RETENTATIVA_MS: "0",
        relatorSentry: relator,
        SENTRY_DSN: "https://fake@sentry.io/1",
      },
      ctx,
    );
    await aguardarTodas();

    assertEquals(res.status, 502);
    const corpo = await res.json();
    assertEquals(corpo.ok, {});
    assertEquals(Object.keys(corpo.erros).sort(), ["AC", "AL"]);
    // Oscilações do upstream gov.br são consolidadas sob o limiar de 3 ciclos em saude_fontes.ts
    assertEquals(relator.eventos.length, 0);
  } finally {
    await servidor.shutdown();
  }
});

Deno.test("cemaden-proxy: GET /v1/cemaden/cadastro faz streaming do 311_24.json e retorna 502 em falha de upstream sem duplicar alerta no Sentry", async () => {
  let modoFalha = false;
  const jsonpFake = 'jsonCallback({"estacao":[{"idestacao":9410,"uf":"MG"}]})';
  const servidor = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen: () => {} }, () => {
    if (modoFalha) return new Response("erro", { status: 500 });
    return new Response(jsonpFake, {
      status: 200,
      headers: { "Content-Type": "application/javascript; charset=utf-8" },
    });
  });

  try {
    const base = `http://127.0.0.1:${servidor.addr.port}`;
    const relator = new RelatorSentryFake();
    const { ctx, aguardarTodas } = criarContextoTeste();

    const resOk = await processarRequisicao(
      new Request(`${URL_SERVIDOR_PADRAO}${ROTA_OBTER_CADASTRO_CEMADEN}`, {
        headers: { Authorization: "Bearer token-ok" },
      }),
      {
        CEMADEN_PROXY_TOKEN: "token-ok",
        CEMADEN_URL_CADASTRO_JSONP: `${base}/311_24.json`,
        CEMADEN_ATRASO_RETENTATIVA_MS: "0",
        relatorSentry: relator,
        SENTRY_DSN: "https://fake@sentry.io/1",
      },
      ctx,
    );
    assertEquals(resOk.status, 200);
    assertEquals(await resOk.text(), jsonpFake);
    assertEquals(relator.eventos.length, 0);

    modoFalha = true;
    const resErro = await processarRequisicao(
      new Request(`${URL_SERVIDOR_PADRAO}${ROTA_OBTER_CADASTRO_CEMADEN}`, {
        headers: { Authorization: "Bearer token-ok" },
      }),
      {
        CEMADEN_PROXY_TOKEN: "token-ok",
        CEMADEN_URL_CADASTRO_JSONP: `${base}/311_24.json`,
        CEMADEN_ATRASO_RETENTATIVA_MS: "0",
        relatorSentry: relator,
        SENTRY_DSN: "https://fake@sentry.io/1",
      },
      ctx,
    );
    await aguardarTodas();

    assertEquals(resErro.status, 502);
    assertEquals(relator.eventos.length, 0);
  } finally {
    await servidor.shutdown();
  }
});

Deno.test("cemaden-proxy: trata timeout real de upstream no lote e no cadastro com retentativa curta sem duplicar alerta no Sentry", async () => {
  const encerramentos: Array<() => void> = [];
  const servidorLento = Deno.serve(
    { port: 0, hostname: "127.0.0.1", onListen: () => {} },
    () =>
      new Promise<Response>((resolve) => {
        let resolvido = false;
        const finalizar = () => {
          if (resolvido) return;
          resolvido = true;
          clearTimeout(id);
          resolve(new Response("[]", { status: 200 }));
        };
        const id = setTimeout(finalizar, 300);
        encerramentos.push(finalizar);
      }),
  );

  try {
    const base = `http://127.0.0.1:${servidorLento.addr.port}`;
    const relator = new RelatorSentryFake();

    const resLote = await processarRequisicao(
      new Request(`${URL_SERVIDOR_PADRAO}${ROTA_COLETAR_LOTE_UFS_CEMADEN}?ufs=AC`, {
        headers: { Authorization: "Bearer token-ok" },
      }),
      {
        CEMADEN_PROXY_TOKEN: "token-ok",
        CEMADEN_URL_LEITURAS_UF_BASE: `${base}/getJson2.php`,
        CEMADEN_TIMEOUT_UF_MS: "35",
        CEMADEN_ATRASO_RETENTATIVA_MS: "5",
        relatorSentry: relator,
        SENTRY_DSN: "https://fake@sentry.io/1",
      },
    );
    assertEquals(resLote.status, 502);

    const resCad = await processarRequisicao(
      new Request(`${URL_SERVIDOR_PADRAO}${ROTA_OBTER_CADASTRO_CEMADEN}`, {
        headers: { Authorization: "Bearer token-ok" },
      }),
      {
        CEMADEN_PROXY_TOKEN: "token-ok",
        CEMADEN_URL_CADASTRO_JSONP: `${base}/311_24.json`,
        CEMADEN_TIMEOUT_CADASTRO_MS: "35",
        CEMADEN_ATRASO_RETENTATIVA_MS: "5",
        relatorSentry: relator,
        SENTRY_DSN: "https://fake@sentry.io/1",
      },
    );
    assertEquals(resCad.status, 502);
    assertEquals(relator.eventos.length, 0);
  } finally {
    for (const finalizar of encerramentos) finalizar();
    await servidorLento.shutdown();
  }
});

Deno.test("cemaden-proxy: circuit-breaker intra-lote aborta imediatamente em falha de transporte no 1o mini-lote e apos retentativa em 503", async () => {
  const encerramentos: Array<() => void> = [];
  const ufsChamadasTimeout: string[] = [];
  const servidorTravado = Deno.serve(
    { port: 0, hostname: "127.0.0.1", onListen: () => {} },
    (req) => {
      const uf = new URL(req.url).searchParams.get("uf") ?? "";
      ufsChamadasTimeout.push(uf);
      return new Promise<Response>((resolve) => {
        let resolvido = false;
        const finalizar = () => {
          if (resolvido) return;
          resolvido = true;
          clearTimeout(id);
          resolve(new Response("[]", { status: 200 }));
        };
        const id = setTimeout(finalizar, 1500);
        encerramentos.push(finalizar);
      });
    },
  );

  const ufsChamadas503: string[] = [];
  const servidor503 = Deno.serve(
    { port: 0, hostname: "127.0.0.1", onListen: () => {} },
    (req) => {
      const uf = new URL(req.url).searchParams.get("uf") ?? "";
      ufsChamadas503.push(uf);
      return new Response("indisponivel", { status: 503 });
    },
  );

  try {
    const relator = new RelatorSentryFake();

    // 1. Timeout total no 1o mini-lote (AC,AL,AM): pula retentativa e aborta as outras 6 UFs sem chama-las
    const resTimeout = await processarRequisicao(
      new Request(
        `${URL_SERVIDOR_PADRAO}${ROTA_COLETAR_LOTE_UFS_CEMADEN}?ufs=AC,AL,AM,AP,BA,CE,DF,ES,GO`,
        { headers: { Authorization: "Bearer token-ok" } },
      ),
      {
        CEMADEN_PROXY_TOKEN: "token-ok",
        CEMADEN_URL_LEITURAS_UF_BASE:
          `http://127.0.0.1:${servidorTravado.addr.port}/getJson2.php`,
        CEMADEN_TIMEOUT_UF_MS: "40",
        CEMADEN_ATRASO_RETENTATIVA_MS: "0",
        relatorSentry: relator,
        SENTRY_DSN: "https://fake@sentry.io/1",
      },
    );
    assertEquals(resTimeout.status, 502);
    const corpoTimeout = await resTimeout.json();
    assertEquals(corpoTimeout.ok, {});
    assertEquals(Object.keys(corpoTimeout.erros).sort(), [
      "AC",
      "AL",
      "AM",
      "AP",
      "BA",
      "CE",
      "DF",
      "ES",
      "GO",
    ]);
    // Apenas 1 tentativa das 3 primeiras UFs (sem retry e sem tocar nos mini-lotes 2 e 3)
    assertEquals(ufsChamadasTimeout.sort(), ["AC", "AL", "AM"]);
    assertStringIncludes(corpoTimeout.erros.GO, "circuit-breaker");

    // 2. HTTP 503 total no 1o mini-lote: tenta 2x no mini-lote 1 (6 reqs) e aborta mini-lotes 2 e 3
    const res503 = await processarRequisicao(
      new Request(
        `${URL_SERVIDOR_PADRAO}${ROTA_COLETAR_LOTE_UFS_CEMADEN}?ufs=AC,AL,AM,AP,BA,CE,DF,ES,GO`,
        { headers: { Authorization: "Bearer token-ok" } },
      ),
      {
        CEMADEN_PROXY_TOKEN: "token-ok",
        CEMADEN_URL_LEITURAS_UF_BASE:
          `http://127.0.0.1:${servidor503.addr.port}/getJson2.php`,
        CEMADEN_TIMEOUT_UF_MS: "200",
        CEMADEN_ATRASO_RETENTATIVA_MS: "0",
        relatorSentry: relator,
        SENTRY_DSN: "https://fake@sentry.io/1",
      },
    );
    assertEquals(res503.status, 502);
    const corpo503 = await res503.json();
    assertEquals(corpo503.ok, {});
    assertEquals(ufsChamadas503.length, 6);
    assertEquals(
      ufsChamadas503.every((uf) => ["AC", "AL", "AM"].includes(uf)),
      true,
    );
    assertStringIncludes(corpo503.erros.GO, "circuit-breaker");
  } finally {
    for (const finalizar of encerramentos) finalizar();
    await servidorTravado.shutdown();
    await servidor503.shutdown();
  }
});

Deno.test("cemaden-proxy: respeita orcamento total do lote (CEMADEN_ORCAMENTO_LOTE_MS) devolvendo 200 parcial antes do cliente expirar", async () => {
  const encerramentos: Array<() => void> = [];
  const ufsChamadas: string[] = [];
  const servidor = Deno.serve(
    { port: 0, hostname: "127.0.0.1", onListen: () => {} },
    (req) => {
      const uf = new URL(req.url).searchParams.get("uf") ?? "";
      ufsChamadas.push(uf);
      if (uf === "AC") {
        return new Response(
          JSON.stringify([{ idestacao: 1, cidade: "Rio Branco", ultimovalor: 0 }]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Promise<Response>((resolve) => {
        let resolvido = false;
        const finalizar = () => {
          if (resolvido) return;
          resolvido = true;
          clearTimeout(id);
          resolve(new Response("[]", { status: 200 }));
        };
        const id = setTimeout(finalizar, 1500);
        encerramentos.push(finalizar);
      });
    },
  );

  try {
    const res = await processarRequisicao(
      new Request(
        `${URL_SERVIDOR_PADRAO}${ROTA_COLETAR_LOTE_UFS_CEMADEN}?ufs=AC,AL,AM,AP,BA,CE`,
        { headers: { Authorization: "Bearer token-ok" } },
      ),
      {
        CEMADEN_PROXY_TOKEN: "token-ok",
        CEMADEN_URL_LEITURAS_UF_BASE: `http://127.0.0.1:${servidor.addr.port}/getJson2.php`,
        CEMADEN_TIMEOUT_UF_MS: "80",
        CEMADEN_ORCAMENTO_LOTE_MS: "90",
        CEMADEN_ATRASO_RETENTATIVA_MS: "5",
      },
    );

    assertEquals(res.status, 200);
    const corpo = await res.json();
    assertEquals(Object.keys(corpo.ok), ["AC"]);
    assertEquals(Object.keys(corpo.erros).sort(), ["AL", "AM", "AP", "BA", "CE"]);
    // Mini-lote 2 nao deve nem ser disparado depois que o orcamento ja esgotou
    assertEquals(
      ufsChamadas.every((uf) => ["AC", "AL", "AM"].includes(uf)),
      true,
    );
    assertStringIncludes(corpo.erros.CE, "Orçamento de tempo");
  } finally {
    for (const finalizar of encerramentos) finalizar();
    await servidor.shutdown();
  }
});
