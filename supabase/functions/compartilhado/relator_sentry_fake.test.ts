// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals } from "@std/assert";
import { RelatorSentryFake } from "./relator_sentry_fake.ts";

Deno.test("RelatorSentryFake: armazena evento com cabecalhos sanitizados e agenda em waitUntil", async () => {
  const fake = new RelatorSentryFake();
  const promessasWaitUntil: Promise<unknown>[] = [];

  const req = new Request("https://catalogo.arestaclimb.com/sync", {
    method: "GET",
    headers: {
      "Authorization": "Bearer token-secreto",
      "Cookie": "sessao=123",
      "x-api-key": "chave-privada",
      "User-Agent": "ArestaApp/0.5.6",
    },
  });

  const enviou = await fake.relatarErro(new Error("Falha no banco D1"), {
    dsn: "https://public@o1.ingest.sentry.io/123",
    servico: "catalogo-worker",
    ambiente: "teste",
    requisicao: req,
    tags: { regiao: "gru" },
    extras: { tentativa: 2 },
    contextoExecucao: {
      waitUntil(p) {
        promessasWaitUntil.push(p);
      },
    },
  });

  assertEquals(enviou, true);
  assertEquals(promessasWaitUntil.length, 1);
  assertEquals(fake.eventos.length, 1);

  const ev = fake.eventos[0];
  assertEquals(ev.mensagem, "Falha no banco D1");
  assertEquals(ev.servico, "catalogo-worker");
  assertEquals(ev.ambiente, "teste");
  assertEquals(ev.urlRequisicao, "https://catalogo.arestaclimb.com/sync");
  assertEquals(ev.metodoRequisicao, "GET");
  assertEquals(ev.cabecalhosSanitizados?.["authorization"], "[REDACTED]");
  assertEquals(ev.cabecalhosSanitizados?.["cookie"], "[REDACTED]");
  assertEquals(ev.cabecalhosSanitizados?.["x-api-key"], "[REDACTED]");
  assertEquals(ev.cabecalhosSanitizados?.["user-agent"], "ArestaApp/0.5.6");
  assertEquals(ev.tags, { servico: "catalogo-worker", regiao: "gru" });
  assertEquals(ev.extras, { tentativa: 2 });
  assertEquals(ev.nivel, "error");
});

Deno.test("RelatorSentryFake: preserva os niveis warning e fatal quando informados nas opcoes", async () => {
  const fake = new RelatorSentryFake();
  await fake.relatarErro(new Error("Fonte externa em contingencia"), {
    dsn: "https://public@o1.ingest.sentry.io/123",
    servico: "supabase-sincronizar-clima-picos",
    nivel: "warning",
  });
  await fake.relatarErro(new Error("Emergencia fatal"), {
    dsn: "https://public@o1.ingest.sentry.io/123",
    servico: "fixalog-worker",
    nivel: "fatal",
  });
  assertEquals(fake.eventos[0].nivel, "warning");
  assertEquals(fake.eventos[1].nivel, "fatal");
});

Deno.test("RelatorSentryFake: preserva fingerprint customizado quando informado nas opcoes", async () => {
  const fake = new RelatorSentryFake();
  await fake.relatarErro(new Error("Subfonte degradada"), {
    dsn: "https://public@o1.ingest.sentry.io/123",
    servico: "supabase-sincronizar-clima-picos",
    nivel: "warning",
    fingerprint: ["saude-fonte", "supabase-sincronizar-clima-picos", "cemaden_pluviometros"],
  });
  assertEquals(fake.eventos[0].fingerprint, [
    "saude-fonte",
    "supabase-sincronizar-clima-picos",
    "cemaden_pluviometros",
  ]);
});

Deno.test("RelatorSentryFake: ignora envio quando DSN esta vazio e respeita simularFalhaRede e limpar", async () => {
  const fake = new RelatorSentryFake();

  const semDsn = await fake.relatarErro("Erro texto simples", {
    dsn: "   ",
    servico: "git-proxy",
  });
  assertEquals(semDsn, false);
  const dsnMalformado = await fake.relatarErro("Erro texto simples", {
    dsn: "https://o1.ingest.sentry.io/123",
    servico: "git-proxy",
  });
  assertEquals(dsnMalformado, false);
  const dsnInvalido = await fake.relatarErro("Erro texto simples", {
    dsn: "nao-e-uma-url",
    servico: "git-proxy",
  });
  assertEquals(dsnInvalido, false);
  assertEquals(fake.eventos.length, 0);

  fake.simularFalhaRede = true;
  const comFalha = await fake.relatarErro("Erro texto simples", {
    dsn: "https://public@o1.ingest.sentry.io/123",
    servico: "git-proxy",
  });
  assertEquals(comFalha, false);
  assertEquals(fake.eventos.length, 0);

  fake.limpar();
  const aposLimpar = await fake.relatarErro("Erro texto simples", {
    dsn: "https://public@o1.ingest.sentry.io/123",
    servico: "git-proxy",
  });
  assertEquals(aposLimpar, true);
  assertEquals(fake.eventos.length, 1);
  assertEquals(fake.eventos[0].mensagem, "Erro texto simples");
  assertEquals(fake.eventos[0].ambiente, "producao");
});
