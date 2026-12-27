// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals } from "@std/assert";
import { processarRequisicao, cabecalhosCors } from "../src/index.ts";
import { RelatorSentryFake } from "../../../supabase/functions/compartilhado/relator_sentry_fake.ts";

Deno.test("feedback-gateway: responde a OPTIONS com status 204 e cabecalhos CORS", async () => {
  const req = new Request("https://feedback.arestaclimb.com/anexos/uuid/screenshot.png", {
    method: "OPTIONS",
  });
  const res = await processarRequisicao(req);

  assertEquals(res.status, 204);
  assertEquals(res.headers.get("Access-Control-Allow-Origin"), "*");
});

Deno.test("feedback-gateway: rejeita metodos POST, PUT e DELETE com 405", async () => {
  for (const metodo of ["POST", "PUT", "DELETE"]) {
    const req = new Request("https://feedback.arestaclimb.com/health", { method: metodo });
    const res = await processarRequisicao(req);

    assertEquals(res.status, 405);
    assertEquals(res.headers.get("Allow"), "GET, HEAD, OPTIONS");
  }
});

Deno.test("feedback-gateway: rota de healthcheck (/ e /health) retorna 200 operacional", async () => {
  for (const path of ["/", "/health"]) {
    const req = new Request(`https://feedback.arestaclimb.com${path}`);
    const res = await processarRequisicao(req);

    assertEquals(res.status, 200);
    assertEquals(res.headers.get("X-Robots-Tag"), "noindex, nofollow");
    const texto = await res.text();
    assertEquals(texto.includes("operacional"), true);
  }
});

Deno.test("feedback-gateway: redireciona /diagnostico/:id e /diagnosticos/:id com 307 para o Supabase Dashboard", async () => {
  const uuidTeste = "e70d7e05-c998-4100-9091-cb5275a34833";

  for (const rota of [`/diagnostico/${uuidTeste}`, `/diagnosticos/${uuidTeste}`]) {
    const req = new Request(`https://feedback.arestaclimb.com${rota}`);
    const res = await processarRequisicao(req);

    assertEquals(res.status, 307);
    const location = res.headers.get("Location");
    assertEquals(
      location,
      `https://supabase.com/dashboard/project/yzkhiaoqtxvvcyyuwmqg/editor/42715?filter=id%3Aeq%3A${uuidTeste}`
    );
  }
});

Deno.test("feedback-gateway: redireciona respeitando SUPABASE_DASHBOARD_URL customizado", async () => {
  const req = new Request("https://feedback.arestaclimb.com/diagnostico/uuid-custom");
  const res = await processarRequisicao(req, {
    SUPABASE_DASHBOARD_URL: "https://custom-admin.arestaclimb.com/feedback",
  });

  assertEquals(res.status, 307);
  assertEquals(
    res.headers.get("Location"),
    "https://custom-admin.arestaclimb.com/feedback?filter=id%3Aeq%3Auuid-custom"
  );
});

Deno.test("feedback-gateway: repassa anexo com streaming, CORS e cache imutavel", async () => {
  const originalFetch = globalThis.fetch;
  let urlChamada = "";
  let headerIfNoneMatchEnviado = "";

  globalThis.fetch = (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    urlChamada = url.toString();
    const headers = new Headers(init?.headers);
    headerIfNoneMatchEnviado = headers.get("if-none-match") || "";

    return Promise.resolve(
      new Response(new Uint8Array([137, 80, 78, 71]), {
        status: 200,
        headers: {
          "Content-Type": "image/png",
          "ETag": '"hash-12345"',
        },
      })
    );
  };

  const req = new Request(
    "https://feedback.arestaclimb.com/anexos/e70d7e05-c998-4100-9091-cb5275a34833/screenshot.png",
    {
      headers: { "if-none-match": '"hash-12345"' },
    }
  );
  const res = await processarRequisicao(req);

  assertEquals(res.status, 200);
  assertEquals(
    urlChamada,
    "https://yzkhiaoqtxvvcyyuwmqg.supabase.co/storage/v1/object/public/feedback_anexos/e70d7e05-c998-4100-9091-cb5275a34833/screenshot.png"
  );
  assertEquals(headerIfNoneMatchEnviado, '"hash-12345"');
  assertEquals(res.headers.get("Access-Control-Allow-Origin"), "*");
  assertEquals(res.headers.get("X-Content-Type-Options"), "nosniff");
  assertEquals(
    res.headers.get("Content-Security-Policy"),
    "default-src 'none'; sandbox",
  );
  assertEquals(
    res.headers.get("Cache-Control"),
    "public, max-age=31536000, s-maxage=31536000, immutable"
  );
  assertEquals(res.headers.get("Content-Type"), "image/png");

  const bytes = new Uint8Array(await res.arrayBuffer());
  assertEquals(bytes[0], 137);

  globalThis.fetch = originalFetch;
});

Deno.test("feedback-gateway: retorna resposta direto da Cache API sem consultar a origem (Cache HIT)", async () => {
  let fetchChamado = false;
  const originalFetch = globalThis.fetch;
  const descOriginal = Object.getOwnPropertyDescriptor(globalThis, "caches")!;

  globalThis.fetch = (): Promise<Response> => {
    fetchChamado = true;
    return Promise.resolve(new Response("Nao deveria chamar"));
  };

  const respostaEmCache = new Response("conteudo-em-cache", {
    status: 200,
    headers: { "Content-Type": "text/plain", "CF-Cache-Status": "HIT" },
  });

  const cacheFake = {
    match: (_request: Request) => Promise.resolve(respostaEmCache),
    put: (_request: Request, _response: Response) => Promise.resolve(),
  };

  Object.defineProperty(globalThis, "caches", {
    value: { default: cacheFake },
    configurable: true,
  });

  try {
    const req = new Request("https://feedback.arestaclimb.com/anexos/e70d7e05-c998-4100-9091-cb5275a34833/screenshot.webp");
    const res = await processarRequisicao(req);

    assertEquals(res.status, 200);
    assertEquals(res.headers.get("CF-Cache-Status"), "HIT");
    assertEquals(await res.text(), "conteudo-em-cache");
    assertEquals(fetchChamado, false);
  } finally {
    Object.defineProperty(globalThis, "caches", descOriginal);
    globalThis.fetch = originalFetch;
  }
});

Deno.test("feedback-gateway: grava no Edge Cache via ctx.waitUntil se nao estiver em cache (Cache MISS)", async () => {
  const originalFetch = globalThis.fetch;
  const descOriginal = Object.getOwnPropertyDescriptor(globalThis, "caches")!;

  globalThis.fetch = (): Promise<Response> => {
    return Promise.resolve(
      new Response("dados-novos-da-origem", {
        status: 200,
        headers: { "Content-Type": "text/plain" },
      })
    );
  };

  let cachePutChamado = false;
  let waitUntilChamado = false;

  const cacheFake = {
    match: (_request: Request) => Promise.resolve(null),
    put: (_request: Request, _response: Response) => {
      cachePutChamado = true;
      return Promise.resolve();
    },
  };

  Object.defineProperty(globalThis, "caches", {
    value: { default: cacheFake },
    configurable: true,
  });

  const ctxFake = {
    waitUntil: (promessa: Promise<unknown>) => {
      waitUntilChamado = true;
      promessa.catch(() => {});
    },
  };

  try {
    const req = new Request("https://feedback.arestaclimb.com/anexos/e70d7e05-c998-4100-9091-cb5275a34833/indice.binarypb");
    const res = await processarRequisicao(req, {}, ctxFake);

    assertEquals(res.status, 200);
    assertEquals(await res.text(), "dados-novos-da-origem");
    assertEquals(waitUntilChamado, true);
    assertEquals(cachePutChamado, true);
  } finally {
    Object.defineProperty(globalThis, "caches", descOriginal);
    globalThis.fetch = originalFetch;
  }
});

Deno.test("feedback-gateway: retorna 502 e reporta ao Sentry se o fetch para o storage de origem falhar", async () => {
  const originalFetch = globalThis.fetch;
  const relatorFake = new RelatorSentryFake();

  globalThis.fetch = (): Promise<Response> => {
    return Promise.reject(new Error("Conexao recusada na origem"));
  };

  const req = new Request("https://feedback.arestaclimb.com/anexos/e70d7e05-c998-4100-9091-cb5275a34833/screenshot.png");
  const res = await processarRequisicao(req, {
    SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
    relatorSentry: relatorFake,
  });

  assertEquals(res.status, 502);
  const texto = await res.text();
  assertEquals(texto.includes("Erro ao buscar anexo no storage de origem"), true);
  assertEquals(relatorFake.eventos.length, 1);
  assertEquals(relatorFake.eventos[0].servico, "cloudflare-feedback");
  assertEquals(relatorFake.eventos[0].mensagem, "Conexao recusada na origem");

  globalThis.fetch = originalFetch;
});

Deno.test("feedback-gateway: retorna 404 para rotas desconhecidas", async () => {
  const req = new Request("https://feedback.arestaclimb.com/rota-desconhecida");
  const res = await processarRequisicao(req);

  assertEquals(res.status, 404);
});

Deno.test("feedback-gateway: bloqueia path traversal, non-UUID e arquivos nao permitidos em /anexos/* com 400", async () => {
  for (const caminhoInvalido of [
    "/anexos/..%2Favatars/foto.png",
    "/anexos/nao-eh-uuid/screenshot.png",
    "/anexos/e70d7e05-c998-4100-9091-cb5275a34833/malicioso.html",
    "/anexos/e70d7e05-c998-4100-9091-cb5275a34833/sub/screenshot.png",
  ]) {
    const res = await processarRequisicao(
      new Request(`https://feedback.arestaclimb.com${caminhoInvalido}`),
    );
    assertEquals(res.status, 400);
  }
});

Deno.test("feedback-gateway: aplica Cache-Control no-store em 404/5xx e reporta 5xx da origem e falha de cache ao Sentry", async () => {
  const originalFetch = globalThis.fetch;
  const descOriginal = Object.getOwnPropertyDescriptor(globalThis, "caches")!;
  const relatorFake = new RelatorSentryFake();

  try {
    // 1. 404 da origem -> no-store, sem evento no Sentry
    globalThis.fetch = () => Promise.resolve(new Response("Not found", { status: 404 }));
    const res404 = await processarRequisicao(
      new Request("https://feedback.arestaclimb.com/anexos/e70d7e05-c998-4100-9091-cb5275a34833/screenshot.png"),
      { SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1", relatorSentry: relatorFake },
    );
    assertEquals(res404.status, 404);
    assertEquals(res404.headers.get("Cache-Control"), "no-store");
    assertEquals(relatorFake.eventos.length, 0);

    // 2. 500 da origem -> no-store + reporta erro ao Sentry
    globalThis.fetch = () => Promise.resolve(new Response("Storage error", { status: 500 }));
    const res500 = await processarRequisicao(
      new Request("https://feedback.arestaclimb.com/anexos/e70d7e05-c998-4100-9091-cb5275a34833/screenshot.png"),
      { SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1", relatorSentry: relatorFake },
    );
    assertEquals(res500.status, 500);
    assertEquals(res500.headers.get("Cache-Control"), "no-store");
    assertEquals(relatorFake.eventos.length, 1);
    assertEquals(relatorFake.eventos[0].tags.etapa, "origem_storage_5xx");
    assertEquals(relatorFake.eventos[0].tags.status_origem, "500");

    // 3. Falha na Cache API -> reporta warning ao Sentry e busca origem normalmente
    relatorFake.limpar();
    Object.defineProperty(globalThis, "caches", {
      value: {
        default: {
          match: () => Promise.reject(new Error("Cache API corrompida")),
          put: () => Promise.resolve(),
        },
      },
      configurable: true,
    });
    globalThis.fetch = () => Promise.resolve(new Response("ok", { status: 200 }));
    const resCacheErro = await processarRequisicao(
      new Request("https://feedback.arestaclimb.com/anexos/e70d7e05-c998-4100-9091-cb5275a34833/screenshot.png"),
      { SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1", relatorSentry: relatorFake },
    );
    assertEquals(resCacheErro.status, 200);
    assertEquals(relatorFake.eventos.length, 1);
    assertEquals(relatorFake.eventos[0].nivel, "warning");
    assertEquals(relatorFake.eventos[0].tags.etapa, "cache_borda_match");
  } finally {
    Object.defineProperty(globalThis, "caches", descOriginal);
    globalThis.fetch = originalFetch;
  }
});
