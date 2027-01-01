// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import { CacheVolatilPainelFake } from "./cliente_sentry_api_fake.ts";
import { ErroDominioPainel } from "../src/cliente_supabase_painel.ts";
import {
  ClienteSentryApiHttp,
  expandirAmbientesSentry,
} from "../src/cliente_sentry_api.ts";

Deno.test("cliente_sentry_api: expande ambientes canonicos para cobrir clientes mobile, desktop e backend", () => {
  assertEquals(expandirAmbientesSentry("producao"), ["producao", "production", "prod"]);
  assertEquals(
    expandirAmbientesSentry("teste"),
    ["teste", "test", "beta", "staging", "pre_launch_report", "internal"],
  );
  assertEquals(
    expandirAmbientesSentry("dev"),
    ["dev", "development", "debug", "robo_caotico", "smoke_ci"],
  );
  assertEquals(expandirAmbientesSentry(null), []);
});

Deno.test("cliente_sentry_api: resolve slug->id numerico via /projects/, aplica category=error&outcome=accepted e cacheia 180s", async () => {
  const urlsChamadas: string[] = [];
  const fetchFn: typeof fetch = (entrada) => {
    const url = new URL(String(entrada));
    urlsChamadas.push(url.toString());

    // Fidelidade real do Sentry (região US da organização aresta-climb)
    if (url.origin !== "https://us.sentry.io") {
      return Promise.resolve(
        new Response(JSON.stringify({ detail: "Invalid token" }), { status: 401 }),
      );
    }

    // Fidelidade real do Sentry: project deve ser estritamente numérico
    const projParam = url.searchParams.get("project");
    if (projParam !== null && !/^\d+$/.test(projParam)) {
      return Promise.resolve(new Response("Invalid project id", { status: 400 }));
    }

    if (url.pathname === "/api/0/organizations/aresta-climb/projects/") {
      return Promise.resolve(
        new Response(
          JSON.stringify([
            { id: "4512313384239104", slug: "aresta-backend" },
            { id: "4512313345966080", slug: "aresta-app" },
          ]),
          { status: 200 },
        ),
      );
    }

    if (url.pathname === "/api/0/organizations/aresta-climb/stats_v2/") {
      if (url.searchParams.get("category") !== "error") {
        return Promise.resolve(new Response("category obrigatoria", { status: 400 }));
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            intervals: ["2026-12-26T00:00:00Z", "2026-12-26T01:00:00Z"],
            groups: [
              {
                by: { project: 4512313384239104, outcome: "accepted" },
                series: { "sum(quantity)": [4, 6] },
              },
              {
                by: { project: 4512313384239104, outcome: "rate_limited" },
                series: { "sum(quantity)": [99, 99] },
              },
            ],
          }),
          { status: 200 },
        ),
      );
    }

    if (url.pathname === "/api/0/organizations/aresta-climb/issues/") {
      return Promise.resolve(
        new Response(
          JSON.stringify([
            {
              id: "9001",
              shortId: "ARESTA-BACKEND-1",
              title: "Timeout no R2",
              project: { slug: "aresta-backend" },
              level: "error",
              count: "10",
              userCount: 3,
              firstSeen: "2026-12-25T10:00:00Z",
              lastSeen: "2026-12-26T01:00:00Z",
              permalink: "https://sentry.io/issues/9001/",
              tags: [{ key: "servico", value: "painel-api" }, { key: "environment", value: "producao" }],
              annotations: ['<a href="https://github.com/aresta-climb/aresta_backend/issues/77">#77</a>'],
            },
          ]),
          { status: 200 },
        ),
      );
    }

    return Promise.resolve(new Response("not found", { status: 404 }));
  };

  const cache = new CacheVolatilPainelFake();
  const cliente = new ClienteSentryApiHttp({
    organizacao: "aresta-climb",
    tokenApi: "sntrys_token_teste",
    fetchFn,
    cache,
    agoraIso: () => "2026-12-26T01:05:00Z",
  });

  const resp1 = await cliente.consultarErros({
    periodo: "24h",
    projeto: "aresta-backend",
  });

  assertEquals(resp1.total_eventos, 10);
  assertEquals(resp1.serie, [
    { ts: "2026-12-26T00:00:00Z", projeto: "aresta-backend", quantidade: 4 },
    { ts: "2026-12-26T01:00:00Z", projeto: "aresta-backend", quantidade: 6 },
  ]);
  assertEquals(resp1.issues_abertas[0].servico, "painel-api");
  assertEquals(
    resp1.issues_abertas[0].github_issue_url,
    "https://github.com/aresta-climb/aresta_backend/issues/77",
  );
  assertEquals(resp1.projetos_disponiveis, ["aresta-app", "aresta-backend"]);

  // Segunda chamada idêntica usa cache interno (sem bater novamente na rede)
  const chamadasAntes = urlsChamadas.length;
  const resp2 = await cliente.consultarErros({
    periodo: "24h",
    projeto: "aresta-backend",
  });
  assertEquals(urlsChamadas.length, chamadasAntes);
  assertEquals(resp2.total_eventos, 10);
});

Deno.test("cliente_sentry_api: usa events-stats ao filtrar por servico/ambiente e falha Fail-Fast em 5xx ou projeto desconhecido", async () => {
  const urlsChamadas: string[] = [];
  const fetchFn: typeof fetch = (entrada) => {
    const url = new URL(String(entrada));
    urlsChamadas.push(url.toString());

    if (url.pathname.endsWith("/projects/")) {
      return Promise.resolve(
        new Response(
          JSON.stringify([{ id: "4512313384239104", slug: "aresta-backend" }]),
          { status: 200 },
        ),
      );
    }
    if (url.pathname.endsWith("/events-stats/")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            data: [
              [1798243200, [{ count: 3 }]],
              [1798246800, [{ count: 5 }]],
            ],
          }),
          { status: 200 },
        ),
      );
    }
    if (url.pathname.endsWith("/issues/")) {
      return Promise.resolve(new Response(JSON.stringify([]), { status: 200 }));
    }
    return Promise.resolve(new Response("erro", { status: 502 }));
  };

  const cliente = new ClienteSentryApiHttp({
    organizacao: "aresta-climb",
    tokenApi: "sntrys_token_teste",
    fetchFn,
  });

  const resp = await cliente.consultarErros({
    periodo: "7d",
    projeto: "aresta-backend",
    servico: "painel-api",
    ambiente: "producao",
  });

  assertEquals(resp.total_eventos, 8);
  const urlEventsStats = urlsChamadas.find((u) => u.includes("/events-stats/"))!;
  assertEquals(urlEventsStats.includes("environment=producao"), true);
  assertEquals(urlEventsStats.includes("environment=production"), true);
  assertEquals(urlEventsStats.includes("servico%3Apainel-api"), true);

  const errProjeto = await assertRejects(
    () => cliente.consultarErros({ projeto: "projeto-inexistente" }),
    ErroDominioPainel,
    "Projeto Sentry desconhecido",
  );
  assertEquals(errProjeto.statusHttp, 400);

  const errServico = await assertRejects(
    () => cliente.consultarErros({ servico: "painel api OR is:resolved" }),
    ErroDominioPainel,
    "caracteres inválidos",
  );
  assertEquals(errServico.statusHttp, 400);

  // Filtro apenas por ambiente (sem servico) e issue sem tags/anotacoes
  const clienteSemTags = new ClienteSentryApiHttp({
    organizacao: "aresta-climb",
    tokenApi: "sntrys_token_teste",
    fetchFn: (entrada) => {
      const url = new URL(String(entrada));
      if (url.pathname.endsWith("/projects/")) {
        return Promise.resolve(new Response(JSON.stringify([{ id: "1", slug: "aresta-app" }]), { status: 200 }));
      }
      if (url.pathname.endsWith("/events-stats/")) {
        return Promise.resolve(new Response(JSON.stringify({ data: [] }), { status: 200 }));
      }
      return Promise.resolve(
        new Response(
          JSON.stringify([
            { id: "7", annotations: ["<span>sem-link</span>"] },
            { id: "8" },
          ]),
          { status: 200 },
        ),
      );
    },
  });
  const semTags = await clienteSemTags.consultarErros({ ambiente: "dev" });
  assertEquals(semTags.issues_abertas[0].github_issue_url, null);
  assertEquals(semTags.issues_abertas[0].servico, null);

  // Erro HTTP 500 da Sentry API propaga Fail-Fast
  const clienteErro500 = new ClienteSentryApiHttp({
    organizacao: "aresta-climb",
    tokenApi: "sntrys_token_teste",
    fetchFn: () => Promise.resolve(new Response("falha interna", { status: 500 })),
  });
  await assertRejects(() => clienteErro500.consultarErros({}), Error, "HTTP 500");
});
