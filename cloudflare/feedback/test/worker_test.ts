// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals } from "@std/assert";
import { RelatorSentryFake } from "../../../supabase/functions/compartilhado/relator_sentry_fake.ts";
import { processarRequisicao } from "../src/index.ts";
import { CacheBordaFeedbackFake } from "./cache_borda_fake.ts";

Deno.test("feedback-gateway: responde OPTIONS (204), rejeita métodos inválidos (405), responde /health e 404", async () => {
  const resOpt = await processarRequisicao(
    new Request("https://feedback.arestaclimb.com/anexos/uuid/screenshot.png", {
      method: "OPTIONS",
    }),
  );
  assertEquals(resOpt.status, 204);
  assertEquals(resOpt.headers.get("Access-Control-Allow-Origin"), "*");

  for (const metodo of ["POST", "PUT", "DELETE"]) {
    const res = await processarRequisicao(
      new Request("https://feedback.arestaclimb.com/health", { method: metodo }),
    );
    assertEquals(res.status, 405);
    assertEquals(res.headers.get("Allow"), "GET, HEAD, OPTIONS");
  }

  for (const path of ["/", "/health"]) {
    const res = await processarRequisicao(new Request(`https://feedback.arestaclimb.com${path}`));
    assertEquals(res.status, 200);
    assertEquals(res.headers.get("X-Robots-Tag"), "noindex, nofollow");
    assertEquals((await res.text()).includes("operacional"), true);
  }

  assertEquals(
    (await processarRequisicao(new Request("https://feedback.arestaclimb.com/rota-desconhecida"))).status,
    404,
  );
});

Deno.test("feedback-gateway: redireciona /diagnostico/:id e /diagnosticos/:id com 307 (padrão e SUPABASE_DASHBOARD_URL)", async () => {
  const uuidTeste = "e70d7e05-c998-4100-9091-cb5275a34833";
  for (const rota of [`/diagnostico/${uuidTeste}`, `/diagnosticos/${uuidTeste}`]) {
    const res = await processarRequisicao(new Request(`https://feedback.arestaclimb.com${rota}`));
    assertEquals(res.status, 307);
    assertEquals(
      res.headers.get("Location"),
      `https://supabase.com/dashboard/project/yzkhiaoqtxvvcyyuwmqg/editor/42715?filter=id%3Aeq%3A${uuidTeste}`,
    );
  }

  const resCustom = await processarRequisicao(
    new Request("https://feedback.arestaclimb.com/diagnostico/uuid-custom"),
    { SUPABASE_DASHBOARD_URL: "https://custom-admin.arestaclimb.com/feedback" },
  );
  assertEquals(resCustom.status, 307);
  assertEquals(
    resCustom.headers.get("Location"),
    "https://custom-admin.arestaclimb.com/feedback?filter=id%3Aeq%3Auuid-custom",
  );
});

Deno.test("feedback-gateway: repassa anexo com streaming real via Deno.serve, aplica cache HIT/MISS via CacheBordaFeedbackFake e bloqueia path traversal", async () => {
  let caminhoRecebido = "";
  let etagRecebido = "";
  let statusSimulado = 200;

  const ac = new AbortController();
  const servidorOrigem = Deno.serve(
    { port: 0, hostname: "127.0.0.1", signal: ac.signal, onListen: () => {} },
    (req) => {
      caminhoRecebido = new URL(req.url).pathname;
      etagRecebido = req.headers.get("if-none-match") || "";
      if (statusSimulado === 404) {
        return new Response("Not found", { status: 404 });
      }
      if (statusSimulado === 500) {
        return new Response("Storage error", { status: 500 });
      }
      return new Response(new Uint8Array([137, 80, 78, 71]), {
        status: 200,
        headers: { "Content-Type": "image/png", ETag: '"hash-12345"' },
      });
    },
  );

  try {
    const baseStorage = `http://127.0.0.1:${servidorOrigem.addr.port}/storage`;
    const cacheFake = new CacheBordaFeedbackFake();
    const promessasWaitUntil: Promise<unknown>[] = [];
    const ctxFake = {
      waitUntil: (p: Promise<unknown>) => {
        promessasWaitUntil.push(p);
      },
    };
    const relatorFake = new RelatorSentryFake();

    // 1. Cache MISS -> busca origem real via HTTP, aplica headers imutáveis e grava no cache via waitUntil
    const urlAnexo =
      "https://feedback.arestaclimb.com/anexos/e70d7e05-c998-4100-9091-cb5275a34833/screenshot.png";
    const resMiss = await processarRequisicao(
      new Request(urlAnexo, { headers: { "if-none-match": '"hash-12345"' } }),
      { SUPABASE_STORAGE_URL: baseStorage, cacheBorda: cacheFake },
      ctxFake,
    );
    await Promise.all(promessasWaitUntil);

    assertEquals(resMiss.status, 200);
    assertEquals(
      caminhoRecebido,
      "/storage/e70d7e05-c998-4100-9091-cb5275a34833/screenshot.png",
    );
    assertEquals(etagRecebido, '"hash-12345"');
    assertEquals(resMiss.headers.get("X-Content-Type-Options"), "nosniff");
    assertEquals(resMiss.headers.get("Content-Security-Policy"), "default-src 'none'; sandbox");
    assertEquals(
      resMiss.headers.get("Cache-Control"),
      "public, max-age=31536000, s-maxage=31536000, immutable",
    );
    assertEquals((new Uint8Array(await resMiss.arrayBuffer()))[0], 137);
    assertEquals(cacheFake.gravacoes, 1);

    // 2. Cache HIT -> responde direto do cache sem chamar fetchFn
    let fetchChamadoNoHit = false;
    const resHit = await processarRequisicao(new Request(urlAnexo), {
      SUPABASE_STORAGE_URL: baseStorage,
      cacheBorda: cacheFake,
      fetchFn: () => {
        fetchChamadoNoHit = true;
        return Promise.resolve(new Response("nao deveria chamar"));
      },
    });
    assertEquals(resHit.status, 200);
    assertEquals((new Uint8Array(await resHit.arrayBuffer()))[0], 137);
    assertEquals(fetchChamadoNoHit, false);
    assertEquals(cacheFake.leiturasHit, 1);

    // 3. 404 da origem -> no-store, sem evento no Sentry
    cacheFake.limpar();
    statusSimulado = 404;
    const res404 = await processarRequisicao(new Request(urlAnexo), {
      SUPABASE_STORAGE_URL: baseStorage,
      cacheBorda: cacheFake,
      SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
      relatorSentry: relatorFake,
    });
    assertEquals(res404.status, 404);
    assertEquals(res404.headers.get("Cache-Control"), "no-store");
    assertEquals(relatorFake.eventos.length, 0);

    // 4. 500 da origem -> no-store + reporta ao Sentry
    statusSimulado = 500;
    const res500 = await processarRequisicao(new Request(urlAnexo), {
      SUPABASE_STORAGE_URL: baseStorage,
      cacheBorda: cacheFake,
      SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
      relatorSentry: relatorFake,
    });
    assertEquals(res500.status, 500);
    assertEquals(res500.headers.get("Cache-Control"), "no-store");
    assertEquals(relatorFake.eventos.length, 1);
    assertEquals(relatorFake.eventos[0].tags.etapa, "origem_storage_5xx");

    // 5. Falha na Cache API -> reporta warning ao Sentry e recupera da origem
    statusSimulado = 200;
    relatorFake.limpar();
    cacheFake.erroSimuladoMatch = new Error("Cache API corrompida");
    const resCacheErro = await processarRequisicao(new Request(urlAnexo), {
      SUPABASE_STORAGE_URL: baseStorage,
      cacheBorda: cacheFake,
      SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
      relatorSentry: relatorFake,
    });
    assertEquals(resCacheErro.status, 200);
    assertEquals(relatorFake.eventos.length, 1);
    assertEquals(relatorFake.eventos[0].nivel, "warning");
    assertEquals(relatorFake.eventos[0].tags.etapa, "cache_borda_match");

    // 6. Erro de rede no fetch -> 502 + reporta ao Sentry
    relatorFake.limpar();
    cacheFake.limpar();
    const res502 = await processarRequisicao(new Request(urlAnexo), {
      SUPABASE_STORAGE_URL: baseStorage,
      cacheBorda: cacheFake,
      fetchFn: () => Promise.reject(new Error("Conexao recusada na origem")),
      SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
      relatorSentry: relatorFake,
    });
    assertEquals(res502.status, 502);
    assertEquals((await res502.text()).includes("Erro ao buscar anexo no storage de origem"), true);
    assertEquals(relatorFake.eventos.length, 1);
    assertEquals(relatorFake.eventos[0].servico, "cloudflare-feedback");

    // 7. Bloqueia path traversal, non-UUID e arquivos não permitidos -> 400
    for (const caminhoInvalido of [
      "/anexos/..%2Favatars/foto.png",
      "/anexos/nao-eh-uuid/screenshot.png",
      "/anexos/e70d7e05-c998-4100-9091-cb5275a34833/malicioso.html",
      "/anexos/e70d7e05-c998-4100-9091-cb5275a34833/sub/screenshot.png",
    ]) {
      assertEquals(
        (await processarRequisicao(new Request(`https://feedback.arestaclimb.com${caminhoInvalido}`)))
          .status,
        400,
      );
    }
  } finally {
    ac.abort();
    await servidorOrigem.finished;
  }
});
