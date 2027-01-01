// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { generateKeyPairSync } from "node:crypto";
import { assertEquals, assertRejects } from "@std/assert";
import {
  ClienteGithubFeedbacksHttp,
  extrairProximaUrlLink,
  issueCorrespondeAoCroqui,
  sanitizarLabelGithubFeedback,
} from "../src/cliente_github_feedbacks.ts";
import { CacheVolatilPainelFake } from "./cliente_sentry_api_fake.ts";

function criarCredencialGithubAppTeste() {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs1", format: "pem" },
  });
  return {
    clientId: "Iv23liPainelBot",
    privateKey,
    installationId: "424242",
  };
}

Deno.test("cliente_github_feedbacks: sanitizarLabel reproduz truncamento de 50 chars de app-feedback e exige casamento exato delimitado", () => {
  const slugLongoA = "br_mg_ouro_preto_setor_muito_extenso_com_slug_acima_50_a";
  const slugLongoB = "br_mg_ouro_preto_setor_muito_extenso_com_slug_acima_50_b";
  assertEquals(
    sanitizarLabelGithubFeedback(`pico:${slugLongoA}`).length,
    50,
  );
  assertEquals(
    sanitizarLabelGithubFeedback("pico:br_mg,cipo\r\n"),
    "pico:br_mgcipo",
  );

  // Slugs parecidos com prefixo comum jamais colidem
  assertEquals(
    issueCorrespondeAoCroqui(
      "[Croqui | br_mg_ouro_preto_ouroboulder] Erro na via",
      "",
      "br_mg_ouro_preto_ouroboulder",
    ),
    true,
  );
  assertEquals(
    issueCorrespondeAoCroqui(
      "[Croqui | br_mg_ouro_preto_ouroboulder_sunset] Erro na via",
      "- **Pico / Croqui:** `br_mg_ouro_preto_ouroboulder_sunset`",
      "br_mg_ouro_preto_ouroboulder",
    ),
    false,
  );
  assertEquals(
    issueCorrespondeAoCroqui(
      "[Croqui] Feedback sem prefixo no titulo",
      `- **Pico / Croqui:** \`${slugLongoA}\`\nDescricao`,
      slugLongoA,
    ),
    true,
  );
  assertEquals(
    issueCorrespondeAoCroqui(
      "[Croqui] Feedback do outro slug longo",
      `- **Pico / Croqui:** \`${slugLongoB}\``,
      slugLongoA,
    ),
    false,
  );
  assertEquals(
    extrairProximaUrlLink(
      '<https://api.github.com/repos/aresta-climb/aresta_db/issues?page=2>; title="next"; rel="next", <https://api.github.com/repos/aresta-climb/aresta_db/issues?page=3>; rel="last"',
    ),
    "https://api.github.com/repos/aresta-climb/aresta_db/issues?page=2",
  );
  // Bloqueia origem fora de https://api.github.com e links malformados
  assertEquals(
    extrairProximaUrlLink('<https://atacante.example/roubar>; rel="next"'),
    null,
  );
  assertEquals(extrairProximaUrlLink('<url-invalida>; rel="next"'), null);
  assertEquals(
    extrairProximaUrlLink(
      '<https://api.github.com/repos/aresta-climb/aresta_db/issues?page=3>; rel="last"',
    ),
    null,
  );
  assertEquals(extrairProximaUrlLink("sem-colchetes"), null);
  assertEquals(extrairProximaUrlLink(null), null);
});

Deno.test("cliente_github_feedbacks: exige credenciais do GitHub App em Fail-Fast", async () => {
  await assertRejects(
    () =>
      Promise.resolve().then(() =>
        new ClienteGithubFeedbacksHttp({
          credencialGithubApp: {
            clientId: "   ",
            privateKey: "",
            installationId: "",
          },
        })
      ),
    Error,
    "PAINEL_GITHUB_APP_CLIENT_ID",
  );
});

Deno.test("cliente_github_feedbacks: autentica via GitHub App, pagina 250 issues via Link rel=next, descarta PRs e usa cache 300s", async () => {
  const croquiAlvo = "br_mg_ouro_preto_ouroboulder";
  const cache = new CacheVolatilPainelFake();
  const urlsRequisitadas: string[] = [];
  const credencialGithubApp = criarCredencialGithubAppTeste();

  // Fixture determinística de 250 itens em 3 páginas (100 + 100 + 50):
  // - 10 PRs disfarçados em /issues (devem ser descartados)
  // - 20 issues de slug parecido `br_mg_ouro_preto_ouroboulder_sunset` (devem ser descartadas)
  // - 220 issues legítimas do croquiAlvo
  const todosItens = Array.from({ length: 250 }, (_, idx) => {
    const numero = idx + 1;
    if (idx < 10) {
      return {
        number: numero,
        title: `[Croqui | ${croquiAlvo}] PR #${numero}`,
        body: `- **Pico / Croqui:** \`${croquiAlvo}\``,
        created_at: "2026-12-20T10:00:00Z",
        labels: ["feedback:croqui"],
        html_url: `https://github.com/aresta-climb/aresta_db/pull/${numero}`,
        comments: 0,
        pull_request: { url: "https://api.github.com/pulls/1" },
      };
    }
    if (idx < 30) {
      return {
        number: numero,
        title: `[Croqui | ${croquiAlvo}_sunset] Issue de outro pico #${numero}`,
        body: `- **Pico / Croqui:** \`${croquiAlvo}_sunset\``,
        created_at: "2026-12-21T10:00:00Z",
        labels: [{ name: "feedback:croqui" }],
        html_url: `https://github.com/aresta-climb/aresta_db/issues/${numero}`,
        comments: 1,
      };
    }
    return {
      number: numero,
      title: `[Croqui | ${croquiAlvo}] Issue valida #${numero}`,
      body: `- **Pico / Croqui:** \`${croquiAlvo}\``,
      created_at: `2026-12-${String(1 + (idx % 25)).padStart(2, "0")}T12:00:00Z`,
      labels: idx === 30
        ? null
        : idx % 2 === 0
        ? ["feedback:croqui", { name: `pico:${croquiAlvo}` }]
        : [{ name: "feedback:croqui" }, { name: "" }],
      html_url: `https://github.com/aresta-climb/aresta_db/issues/${numero}`,
      comments: idx === 30 ? undefined : idx % 5,
    };
  });

  let trocasToken = 0;
  const fetchMock: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url === "https://api.github.com/app/installations/424242/access_tokens") {
      trocasToken += 1;
      return Promise.resolve(
        new Response(
          JSON.stringify({
            token: "ghs_instalacao_teste",
            expires_at: "2026-12-26T06:00:00Z",
          }),
          { status: 201 },
        ),
      );
    }
    urlsRequisitadas.push(url);
    const headers = new Headers(init?.headers);
    assertEquals(headers.get("Authorization"), "Bearer ghs_instalacao_teste");

    const parsed = new URL(url);
    const pagina = Number(parsed.searchParams.get("page") ?? "1");
    const inicio = (pagina - 1) * 100;
    const fatia = todosItens.slice(inicio, inicio + 100);
    const respHeaders: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (pagina < 3) {
      respHeaders["Link"] =
        `<https://api.github.com/repos/aresta-climb/aresta_db/issues?state=open&per_page=100&page=${pagina + 1}>; rel="next"`;
    }
    return Promise.resolve(new Response(JSON.stringify(fatia), { status: 200, headers: respHeaders }));
  };

  const cliente = new ClienteGithubFeedbacksHttp({
    credencialGithubApp,
    cache,
    fetchFn: fetchMock,
    agora: () => new Date("2026-12-26T05:00:00Z"),
  });

  const resultado = await cliente.listarFeedbacksAbertosCroqui(croquiAlvo);
  assertEquals(trocasToken, 1);
  assertEquals(urlsRequisitadas.length, 3);
  assertEquals(resultado.croqui_id, croquiAlvo);
  assertEquals(resultado.total_abertos, 220);
  assertEquals(resultado.itens.length, 220);
  assertEquals(resultado.consultado_em, "2026-12-26T05:00:00.000Z");

  // Segunda consulta deve vir do cache volátil (sem novas chamadas HTTP)
  const resultadoCache = await cliente.listarFeedbacksAbertosCroqui(croquiAlvo);
  assertEquals(resultadoCache.total_abertos, 220);
  assertEquals(urlsRequisitadas.length, 3);

  // Erro HTTP na GitHub API propaga Fail-Fast
  const clienteErro = new ClienteGithubFeedbacksHttp({
    credencialGithubApp,
    fetchFn: (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/access_tokens")) {
        return Promise.resolve(
          new Response(JSON.stringify({ token: "ghs_ok" }), { status: 201 }),
        );
      }
      return Promise.resolve(new Response("rate limit", { status: 403 }));
    },
  });
  await assertRejects(
    () => clienteErro.listarFeedbacksAbertosCroqui(croquiAlvo),
    Error,
    "HTTP 403",
  );
});
