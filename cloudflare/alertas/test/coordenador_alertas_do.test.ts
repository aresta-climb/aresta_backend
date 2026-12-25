// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import { RelatorSentryFake } from "../../../supabase/functions/compartilhado/relator_sentry_fake.ts";
import {
  CoordenadorAlertasDurableObject,
  deveSincronizarFechamentoParaSentry,
  RepositorioIssuesCoordenadorSql,
  resolverChaveCoordenacaoWebhook,
  selecionarIssueCanonicaElegivel,
} from "../src/coordenador_alertas_do.ts";
import {
  EstadoDurableObjectSqlFake,
  NamespaceCoordenadorAlertasFake,
} from "../src/coordenador_alertas_fake.ts";

Deno.test("RepositorioIssuesCoordenadorSql: inicializa tabela, persiste, atualiza e remove registros canônicos", () => {
  const estado = new EstadoDurableObjectSqlFake();
  const repo = new RepositorioIssuesCoordenadorSql(estado.storage.sql);

  assertEquals(estado.sql.tabelaCriada, true);
  assertEquals(repo.obter("sentry:aresta-climb/aresta_db:7916645167"), null);

  repo.salvar({
    chave: "sentry:aresta-climb/aresta_db:7916645167",
    repositorio: "aresta-climb/aresta_db",
    numeroIssue: 172,
    urlIssue: "https://github.com/aresta-climb/aresta_db/issues/172",
    atualizadaEmMs: 1_700_000_000_000,
  });

  assertEquals(repo.obter("sentry:aresta-climb/aresta_db:7916645167"), {
    chave: "sentry:aresta-climb/aresta_db:7916645167",
    repositorio: "aresta-climb/aresta_db",
    numeroIssue: 172,
    urlIssue: "https://github.com/aresta-climb/aresta_db/issues/172",
    atualizadaEmMs: 1_700_000_000_000,
  });

  repo.salvar({
    chave: "sentry:aresta-climb/aresta_db:7916645167",
    repositorio: "aresta-climb/aresta_db",
    numeroIssue: 172,
    urlIssue: "https://github.com/aresta-climb/aresta_db/issues/172",
    atualizadaEmMs: 1_700_000_005_000,
  });
  assertEquals(
    repo.obter("sentry:aresta-climb/aresta_db:7916645167")?.atualizadaEmMs,
    1_700_000_005_000,
  );

  repo.remover("sentry:aresta-climb/aresta_db:7916645167");
  assertEquals(repo.obter("sentry:aresta-climb/aresta_db:7916645167"), null);
});

Deno.test("resolverChaveCoordenacaoWebhook: deriva chave deterministica para Sentry, metric_alert, issues com Sentry e CI/Deploy", () => {
  // Sentry issue.created e event_alert.triggered compartilham exatamente a mesma chave
  assertEquals(
    resolverChaveCoordenacaoWebhook(
      "/webhook/sentry",
      new Headers({ "sentry-hook-resource": "issue" }),
      { action: "created", data: { issue: { id: "7916645167" } } },
    ),
    "sentry:7916645167",
  );
  assertEquals(
    resolverChaveCoordenacaoWebhook(
      "/webhook/sentry",
      new Headers({ "sentry-hook-resource": "event_alert" }),
      { action: "triggered", data: { event: { issue_id: "7916645167" } } },
    ),
    "sentry:7916645167",
  );

  // Sentry metric_alert
  assertEquals(
    resolverChaveCoordenacaoWebhook(
      "/webhook/sentry",
      new Headers({ "sentry-hook-resource": "metric_alert" }),
      { action: "critical", data: { description_title: "Spike de Erros 5xx" } },
    ),
    "metrica:spike de erros 5xx",
  );
  assertEquals(
    resolverChaveCoordenacaoWebhook(
      "/webhook/sentry",
      new Headers({ "sentry-hook-resource": "metric_alert" }),
      { action: "resolved", data: { description_title: "Spike" } },
    ),
    null,
  );

  // GitHub issues com link Sentry compartilha a mesma chave sentry:<id>
  assertEquals(
    resolverChaveCoordenacaoWebhook(
      "/webhook/github",
      new Headers({ "x-github-event": "issues" }),
      {
        action: "closed",
        issue: {
          body: "- **Investigação Sentry:** https://aresta-climb.sentry.io/issues/7916645167/",
        },
      },
    ),
    "sentry:7916645167",
  );
  // GitHub issues sem link Sentry (feedback comunitário) não precisa de DO
  assertEquals(
    resolverChaveCoordenacaoWebhook(
      "/webhook/github",
      new Headers({ "x-github-event": "issues" }),
      { action: "opened", issue: { body: "Sugestão de novo croqui na Serra do Cipó" } },
    ),
    null,
  );

  // GitHub CI / Deploy (workflow_run, check_run, status)
  assertEquals(
    resolverChaveCoordenacaoWebhook(
      "/webhook/github",
      new Headers({ "x-github-event": "workflow_run" }),
      {
        action: "completed",
        repository: { full_name: "aresta-climb/aresta_db" },
        workflow_run: { name: "Monitor de Release do Editor", head_branch: "main" },
      },
    ),
    "ci:aresta-climb/aresta_db:monitor de release do editor:main",
  );
  assertEquals(
    resolverChaveCoordenacaoWebhook(
      "/webhook/github",
      new Headers({ "x-github-event": "check_run" }),
      {
        action: "completed",
        repository: { full_name: "aresta-climb/arestaclimb.com" },
        check_run: { name: "Cloudflare Pages", check_suite: { head_branch: "main" } },
      },
    ),
    "check:aresta-climb/arestaclimb.com:cloudflare pages:main",
  );
  assertEquals(
    resolverChaveCoordenacaoWebhook(
      "/webhook/github",
      new Headers({ "x-github-event": "status" }),
      {
        repository: { full_name: "aresta-climb/arestaclimb.com" },
        context: "Vercel",
      },
    ),
    "status:aresta-climb/arestaclimb.com:vercel",
  );

  assertEquals(
    resolverChaveCoordenacaoWebhook(
      "/webhook/github",
      new Headers({ "x-github-event": "workflow_run" }),
      { action: "completed", repository: { full_name: "aresta-climb/aresta_db" }, workflow_run: {} },
    ),
    null,
  );
  assertEquals(
    resolverChaveCoordenacaoWebhook(
      "/webhook/github",
      new Headers({ "x-github-event": "check_run" }),
      { action: "completed", repository: { full_name: "aresta-climb/arestaclimb.com" }, check_run: {} },
    ),
    null,
  );
  assertEquals(
    resolverChaveCoordenacaoWebhook(
      "/webhook/github",
      new Headers({ "x-github-event": "status" }),
      { repository: { full_name: "aresta-climb/arestaclimb.com" } },
    ),
    null,
  );

  // Rota ou evento não coordenado retorna null
  assertEquals(
    resolverChaveCoordenacaoWebhook("/webhook/github", new Headers({ "x-github-event": "pull_request" }), {
      action: "opened",
    }),
    null,
  );
  assertEquals(resolverChaveCoordenacaoWebhook("/health", new Headers(), {}), null);
});

Deno.test("selecionarIssueCanonicaElegivel: exclui PRs e duplicatas fechadas como not_planned/duplicate e prioriza aberta canonica", () => {
  const candidatas = [
    { number: 170, state: "open", pull_request: {} },
    { number: 173, state: "closed", state_reason: "not_planned" },
    { number: 174, state: "closed", state_reason: "duplicate" },
    { number: 175, state: "open" },
    { number: 172, state: "open" },
  ];

  // Sem preferida: escolhe a aberta de menor número (#172)
  assertEquals(selecionarIssueCanonicaElegivel(candidatas)?.number, 172);

  // Com preferida aberta (#175): respeita a preferida aberta
  assertEquals(selecionarIssueCanonicaElegivel(candidatas, 175)?.number, 175);

  // Com preferida descartada (#173 not_planned): ignora #173 e escolhe #172
  assertEquals(selecionarIssueCanonicaElegivel(candidatas, 173)?.number, 172);

  // Somente issues fechadas: ignora not_planned/duplicate e escolhe completed (preferindo numeroPreferido)
  const fechadas = [
    { number: 173, state: "closed", state_reason: "not_planned" },
    { number: 174, state: "closed", state_reason: "duplicate" },
    { number: 172, state: "closed", state_reason: "completed" },
    { number: 176, state: "closed", state_reason: null },
  ];
  assertEquals(selecionarIssueCanonicaElegivel(fechadas)?.number, 172);
  assertEquals(selecionarIssueCanonicaElegivel(fechadas, 176)?.number, 176);

  // Apenas duplicatas descartadas: retorna undefined (permite criar nova issue limpa)
  assertEquals(
    selecionarIssueCanonicaElegivel([
      { number: 173, state: "closed", state_reason: "not_planned" },
      { number: 174, state: "closed", state_reason: "duplicate" },
    ]),
    undefined,
  );
});

Deno.test("deveSincronizarFechamentoParaSentry: bloqueia not_planned, duplicate e fechamento com outra issue aberta", () => {
  assertEquals(deveSincronizarFechamentoParaSentry("not_planned", false), {
    sincronizar: false,
    motivoIgnorado: "fechamento_nao_concluido",
  });
  assertEquals(deveSincronizarFechamentoParaSentry("duplicate", false), {
    sincronizar: false,
    motivoIgnorado: "fechamento_nao_concluido",
  });
  assertEquals(deveSincronizarFechamentoParaSentry("completed", true), {
    sincronizar: false,
    motivoIgnorado: "outra_issue_aberta",
  });
  assertEquals(deveSincronizarFechamentoParaSentry("completed", false), {
    sincronizar: true,
  });
  assertEquals(deveSincronizarFechamentoParaSentry(null, false), {
    sincronizar: true,
  });
});

Deno.test("CoordenadorAlertasDurableObject: serializa requisicoes da mesma chave em FIFO, permite paralelismo entre chaves e reporta falha ao Sentry sem deadlock", async () => {
  const ordemEventos: string[] = [];
  let liberarPrimeira!: () => void;
  const barreiraPrimeira = new Promise<void>((resolve) => {
    liberarPrimeira = resolve;
  });

  const relatorFake = new RelatorSentryFake();

  const ns = new NamespaceCoordenadorAlertasFake((estado) => {
    return new CoordenadorAlertasDurableObject(
      estado,
      { SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1", relatorSentry: relatorFake },
      async (req, envComRepo) => {
        const idReq = req.headers.get("x-req-id") || "desconhecida";
        ordemEventos.push(`inicio:${idReq}`);

        if (idReq === "req-1") {
          await barreiraPrimeira;
          envComRepo.repositorioIssuesCoordenador.salvar({
            chave: "sentry:aresta-climb/aresta_db:7916645167",
            repositorio: "aresta-climb/aresta_db",
            numeroIssue: 172,
            urlIssue: "https://github.com/aresta-climb/aresta_db/issues/172",
            atualizadaEmMs: 123456,
          });
        }

        if (idReq === "req-erro") {
          throw new Error("falha simulada no coordenador");
        }

        const salvo = envComRepo.repositorioIssuesCoordenador.obter(
          "sentry:aresta-climb/aresta_db:7916645167",
        );
        ordemEventos.push(`fim:${idReq}`);
        return new Response(JSON.stringify({ idReq, numeroSalvo: salvo?.numeroIssue ?? null }), {
          status: 200,
        });
      },
    );
  });

  const stubChave1 = ns.get(ns.idFromName("sentry:7916645167"));
  const stubChave2 = ns.get(ns.idFromName("sentry:9999999999"));

  // Dispara req-1 (bloqueada) e req-2 (mesma chave -> deve aguardar req-1)
  const p1 = stubChave1.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      headers: { "x-req-id": "req-1" },
    }),
  );
  const p2 = stubChave1.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      headers: { "x-req-id": "req-2" },
    }),
  );

  // Chave distinta executa em paralelo sem ser bloqueada por req-1!
  const resOutraChave = await stubChave2.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      headers: { "x-req-id": "outra-chave" },
    }),
  );
  assertEquals((await resOutraChave.json()).idReq, "outra-chave");

  // Enquanto req-1 não liberou, req-2 ainda não pode ter iniciado
  assertEquals(ordemEventos.includes("inicio:req-2"), false);

  liberarPrimeira();
  const [res1, res2] = await Promise.all([p1, p2]);
  assertEquals((await res1.json()).numeroSalvo, 172);
  assertEquals((await res2.json()).numeroSalvo, 172);

  // Ordem estrita para mesma chave: inicio:req-1 -> fim:req-1 -> inicio:req-2 -> fim:req-2
  const idxInicio1 = ordemEventos.indexOf("inicio:req-1");
  const idxFim1 = ordemEventos.indexOf("fim:req-1");
  const idxInicio2 = ordemEventos.indexOf("inicio:req-2");
  const idxFim2 = ordemEventos.indexOf("fim:req-2");
  assertEquals(idxInicio1 < idxFim1 && idxFim1 < idxInicio2 && idxInicio2 < idxFim2, true);

  // Falha inesperada reporta ao Sentry (Fail-Fast), propaga erro e não trava a fila subsequente
  await assertRejects(
    () =>
      stubChave1.fetch(
        new Request("https://alertas.arestaclimb.com/webhook/sentry", {
          method: "POST",
          headers: { "x-req-id": "req-erro" },
        }),
      ),
    Error,
    "falha simulada no coordenador",
  );
  assertEquals(relatorFake.eventos.length, 1);

  const resPosErro = await stubChave1.fetch(
    new Request("https://alertas.arestaclimb.com/webhook/sentry", {
      method: "POST",
      headers: { "x-req-id": "req-pos-erro" },
    }),
  );
  assertEquals((await resPosErro.json()).numeroSalvo, 172);

  // Compatibilidade com EstadoDurableObjectSqlCompativel sem blockConcurrencyWhile explícito
  const estadoSimples = new EstadoDurableObjectSqlFake();
  const doSemBlock = new CoordenadorAlertasDurableObject(
    { storage: estadoSimples.storage },
    { relatorSentry: relatorFake },
    () => Promise.resolve(new Response("ok", { status: 200 })),
  );
  assertEquals(
    (await doSemBlock.fetch(new Request("https://alertas.arestaclimb.com/webhook/sentry"))).status,
    200,
  );
});
