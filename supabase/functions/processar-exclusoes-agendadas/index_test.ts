// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals } from "@std/assert";
import { ROTA_CONSULTAR_PERFIS } from "../../../aresta_api/openapi/generated/ts/perfil.ts";
import {
  ROTA_OBTER_SCHEMA_OPENAPI_POSTGREST,
  ROTA_PROCESSAR_EXCLUSOES_AGENDADAS,
  ROTA_PURGAR_CONTA_AGENDADA,
} from "../../../aresta_api/openapi/generated/ts/perfil_admin.ts";
import { RelatorSentryFake } from "../compartilhado/relator_sentry_fake.ts";
import { RelatorSentryCronsFake } from "../compartilhado/sentry_crons_fake.ts";
import { ClienteExclusoesSupabaseFake } from "./cliente_exclusoes_supabase_fake.ts";
import { ClienteMidiaR2Fake } from "./cliente_midia_r2_fake.ts";
import { ErroEnvioEmailResend } from "./cliente_resend.ts";
import { ClienteResendFake } from "./cliente_resend_fake.ts";
import { criarManipuladorProcessarExclusoes } from "./index.ts";

const CHAVE_SERVICE_ROLE = "srk-chave-service-role-teste-muito-secreta-1234";
const DSN_SENTRY_TESTE = "https://public@o1.ingest.sentry.io/42";
const URL_FUNCAO = `https://teste.supabase.co${ROTA_PROCESSAR_EXCLUSOES_AGENDADAS}`;

function criarEnvPadrao(
  sobrescritas: Record<string, string | undefined> = {},
): (chave: string) => string | undefined {
  const mapa: Record<string, string | undefined> = {
    SUPABASE_URL: "https://teste.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: CHAVE_SERVICE_ROLE,
    R2_SERVING_ACCOUNT_ID: "conta-r2-serving-teste",
    R2_SERVING_ACCESS_KEY_ID: "ak-r2-serving-teste",
    R2_SERVING_SECRET_ACCESS_KEY: "sk-r2-serving-secreta-teste",
    RESEND_API_KEY: "re_chave_dedicada_teste",
    SENTRY_DSN: DSN_SENTRY_TESTE,
    ...sobrescritas,
  };
  return (chave: string) => mapa[chave];
}

function criarRequisicaoAutorizada(corpo?: string): Request {
  return new Request(URL_FUNCAO, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${CHAVE_SERVICE_ROLE}`,
      "Content-Type": "application/json",
    },
    ...(corpo !== undefined ? { body: corpo } : {}),
  });
}

Deno.test("processar-exclusoes-agendadas: rejeita métodos diferentes de POST com HTTP 405", async () => {
  const manipulador = criarManipuladorProcessarExclusoes({
    obterVariavelAmbiente: criarEnvPadrao(),
  });

  const res = await manipulador(new Request(URL_FUNCAO, { method: "GET" }));

  assertEquals(res.status, 405);
  assertEquals(res.headers.get("Allow"), "POST");
});

Deno.test("processar-exclusoes-agendadas: retorna HTTP 500 via Deno.env padrão quando variáveis Supabase não estão definidas", async () => {
  const manipuladorPadrao = criarManipuladorProcessarExclusoes({
    relatorSentry: new RelatorSentryFake(),
  });

  const res = await manipuladorPadrao(new Request(URL_FUNCAO, { method: "POST" }));

  assertEquals(res.status, 500);
});

Deno.test("processar-exclusoes-agendadas: retorna HTTP 500 quando SUPABASE_URL ou SUPABASE_SERVICE_ROLE_KEY está ausente", async () => {
  const relatorSentry = new RelatorSentryFake();

  const resSemUrl = await criarManipuladorProcessarExclusoes({
    obterVariavelAmbiente: criarEnvPadrao({ SUPABASE_URL: undefined }),
    relatorSentry,
  })(new Request(URL_FUNCAO, { method: "POST" }));
  assertEquals(resSemUrl.status, 500);

  const resSemChave = await criarManipuladorProcessarExclusoes({
    obterVariavelAmbiente: criarEnvPadrao({ SUPABASE_SERVICE_ROLE_KEY: undefined }),
    relatorSentry,
  })(new Request(URL_FUNCAO, { method: "POST" }));
  assertEquals(resSemChave.status, 500);
  assertEquals(relatorSentry.eventos.length, 2);
});

Deno.test("processar-exclusoes-agendadas: rejeita token Bearer ausente ou incorreto com HTTP 401", async () => {
  const manipulador = criarManipuladorProcessarExclusoes({
    obterVariavelAmbiente: criarEnvPadrao(),
  });

  const resSemAuth = await manipulador(
    new Request(URL_FUNCAO, { method: "POST" }),
  );
  assertEquals(resSemAuth.status, 401);

  const resErrado = await manipulador(
    new Request(URL_FUNCAO, {
      method: "POST",
      headers: { Authorization: "Bearer token-invalido" },
    }),
  );
  assertEquals(resErrado.status, 401);
});

Deno.test("processar-exclusoes-agendadas: rejeita JSON malformado, array JSON ou dry_run não booleano com HTTP 400", async () => {
  const manipulador = criarManipuladorProcessarExclusoes({
    obterVariavelAmbiente: criarEnvPadrao(),
  });

  assertEquals((await manipulador(criarRequisicaoAutorizada("{invalido"))).status, 400);
  assertEquals((await manipulador(criarRequisicaoAutorizada("[]"))).status, 400);
  assertEquals(
    (await manipulador(criarRequisicaoAutorizada(JSON.stringify({ dry_run: "sim" }))))
      .status,
    400,
  );
});

Deno.test("processar-exclusoes-agendadas: falha em Fail-Fast (HTTP 500 + Sentry) quando credenciais R2 S3 ou RESEND_API_KEY faltam", async () => {
  const relatorSentry = new RelatorSentryFake();

  const resSemAccount = await criarManipuladorProcessarExclusoes({
    obterVariavelAmbiente: criarEnvPadrao({ R2_SERVING_ACCOUNT_ID: undefined }),
    relatorSentry,
  })(criarRequisicaoAutorizada());
  assertEquals(resSemAccount.status, 500);

  const resSemAccessKey = await criarManipuladorProcessarExclusoes({
    obterVariavelAmbiente: criarEnvPadrao({ R2_SERVING_ACCESS_KEY_ID: "   " }),
    relatorSentry,
  })(criarRequisicaoAutorizada());
  assertEquals(resSemAccessKey.status, 500);

  const resSemSecretKey = await criarManipuladorProcessarExclusoes({
    obterVariavelAmbiente: criarEnvPadrao({ R2_SERVING_SECRET_ACCESS_KEY: undefined }),
    relatorSentry,
  })(criarRequisicaoAutorizada());
  assertEquals(resSemSecretKey.status, 500);

  const resSemResend = await criarManipuladorProcessarExclusoes({
    obterVariavelAmbiente: criarEnvPadrao({ RESEND_API_KEY: undefined }),
    relatorSentry,
  })(criarRequisicaoAutorizada());
  assertEquals(resSemResend.status, 500);
  assertEquals(relatorSentry.eventos.length, 4);
});

Deno.test("processar-exclusoes-agendadas: dry_run true retorna HTTP 200 modo saude sem disparar check-in Crons", async () => {
  const clienteSupabase = new ClienteExclusoesSupabaseFake();
  const clienteMidiaR2 = new ClienteMidiaR2Fake();
  const relatorCrons = new RelatorSentryCronsFake();

  const manipulador = criarManipuladorProcessarExclusoes({
    obterVariavelAmbiente: criarEnvPadrao(),
    clienteSupabase,
    clienteMidiaR2,
    clienteResend: new ClienteResendFake(),
    relatorSentry: new RelatorSentryFake(),
    relatorSentryCrons: relatorCrons,
    relogio: () => new Date("2026-12-24T04:15:00.000Z"),
  });

  const res = await manipulador(
    criarRequisicaoAutorizada(JSON.stringify({ dry_run: true })),
  );

  assertEquals(res.status, 200);
  assertEquals(await res.json(), {
    modo: "saude",
    verificado_em: "2026-12-24T04:15:00.000Z",
    total_vencidas: 0,
    purgadas: 0,
    canceladas_antes_purga: 0,
    adiadas_erro_r2: 0,
    emails_enviados: 0,
    emails_com_falha: 0,
  });
  assertEquals(clienteMidiaR2.saudeVerificada, true);
  assertEquals(clienteSupabase.saudeBancoVerificada, true);
  assertEquals(relatorCrons.checkIns.length, 0);
});

Deno.test("processar-exclusoes-agendadas: dry_run true retorna HTTP 503 e relata ao Sentry quando Worker R2 ou banco falha", async () => {
  const clienteSupabase = new ClienteExclusoesSupabaseFake();
  const clienteMidiaR2 = new ClienteMidiaR2Fake();
  const relatorSentry = new RelatorSentryFake();

  const manipulador = criarManipuladorProcessarExclusoes({
    obterVariavelAmbiente: criarEnvPadrao(),
    clienteSupabase,
    clienteMidiaR2,
    clienteResend: new ClienteResendFake(),
    relatorSentry,
  });

  clienteMidiaR2.erroSaudeSimulado = new Error("Worker R2 fora do ar");
  const resR2 = await manipulador(
    criarRequisicaoAutorizada(JSON.stringify({ dry_run: true })),
  );
  assertEquals(resR2.status, 503);

  clienteMidiaR2.erroSaudeSimulado = null;
  clienteSupabase.erroSaudeBanco = new Error("RPC legada ainda presente");
  const resBanco = await manipulador(
    criarRequisicaoAutorizada(JSON.stringify({ dry_run: true })),
  );
  assertEquals(resBanco.status, 503);
  assertEquals(relatorSentry.eventos.length, 2);
});

Deno.test("processar-exclusoes-agendadas: purga conta vencida, envia e-mail localizado e conclui check-in Sentry Crons", async () => {
  const clienteSupabase = new ClienteExclusoesSupabaseFake();
  const clienteMidiaR2 = new ClienteMidiaR2Fake();
  const clienteResend = new ClienteResendFake();
  const relatorCrons = new RelatorSentryCronsFake();

  clienteSupabase.contasVencidas.push({
    user_id: "22222222-2222-2222-2222-222222222222",
    autor_id_publico: "PURGADA_OK1234",
    autor_nome_publico: "Kenji",
    exclusao_agendada_em: "2026-12-23T01:00:00Z",
    idioma_preferido: "ja-JP",
  });
  clienteSupabase.emailsPorUserId.set(
    "22222222-2222-2222-2222-222222222222",
    "kenji@exemplo.org",
  );

  const manipulador = criarManipuladorProcessarExclusoes({
    obterVariavelAmbiente: criarEnvPadrao({
      SENTRY_CRONS_MONITOR_SLUG: "monitor-custom-exclusoes",
    }),
    clienteSupabase,
    clienteMidiaR2,
    clienteResend,
    relatorSentry: new RelatorSentryFake(),
    relatorSentryCrons: relatorCrons,
    relogio: () => new Date("2026-12-24T04:15:00.000Z"),
  });

  const res = await manipulador(criarRequisicaoAutorizada("{}"));

  assertEquals(res.status, 200);
  assertEquals(await res.json(), {
    modo: "execucao",
    verificado_em: "2026-12-24T04:15:00.000Z",
    total_vencidas: 1,
    purgadas: 1,
    canceladas_antes_purga: 0,
    adiadas_erro_r2: 0,
    emails_enviados: 1,
    emails_com_falha: 0,
  });
  assertEquals(clienteMidiaR2.autoresRemovidos, ["PURGADA_OK1234"]);
  assertEquals(clienteResend.enviados[0].assunto.includes("完全に削除"), true);
  assertEquals(relatorCrons.checkIns.map((c) => c.status), ["in_progress", "ok"]);
  assertEquals(relatorCrons.checkIns[0].monitorSlug, "monitor-custom-exclusoes");
});

Deno.test("processar-exclusoes-agendadas: adia somente a conta cujo R2 falhou sem purgar o banco", async () => {
  const clienteSupabase = new ClienteExclusoesSupabaseFake();
  const clienteMidiaR2 = new ClienteMidiaR2Fake();
  const relatorSentry = new RelatorSentryFake();

  clienteSupabase.contasVencidas.push({
    user_id: "11111111-1111-1111-1111-111111111111",
    autor_id_publico: "ERRO_R2_123456",
    autor_nome_publico: "Erro R2",
    exclusao_agendada_em: "2026-12-23T00:00:00Z",
    idioma_preferido: "pt",
  });
  clienteMidiaR2.falhasPorAutor.set("ERRO_R2_123456", new Error("Worker R2 HTTP 500"));

  const res = await criarManipuladorProcessarExclusoes({
    obterVariavelAmbiente: criarEnvPadrao(),
    clienteSupabase,
    clienteMidiaR2,
    clienteResend: new ClienteResendFake(),
    relatorSentry,
    relatorSentryCrons: new RelatorSentryCronsFake(),
  })(criarRequisicaoAutorizada());

  assertEquals(res.status, 200);
  const corpo = await res.json();
  assertEquals(corpo.adiadas_erro_r2, 1);
  assertEquals(corpo.purgadas, 0);
  assertEquals(clienteSupabase.purgasExecutadas.length, 0);
  assertEquals(relatorSentry.eventos.length, 1);
});

Deno.test("processar-exclusoes-agendadas: limpa avatar_url e relata aviso ao Sentry em cancelamento pós-R2 sem enviar e-mail", async () => {
  const clienteSupabase = new ClienteExclusoesSupabaseFake();
  const clienteResend = new ClienteResendFake();
  const relatorSentry = new RelatorSentryFake();

  clienteSupabase.contasVencidas.push({
    user_id: "33333333-3333-3333-3333-333333333333",
    autor_id_publico: "CANCELADA12345",
    autor_nome_publico: "Maria",
    exclusao_agendada_em: "2026-12-23T02:00:00Z",
    idioma_preferido: "es",
  });
  clienteSupabase.resultadoPurgaPorUserId.set(
    "33333333-3333-3333-3333-333333333333",
    false,
  );

  const res = await criarManipuladorProcessarExclusoes({
    obterVariavelAmbiente: criarEnvPadrao(),
    clienteSupabase,
    clienteMidiaR2: new ClienteMidiaR2Fake(),
    clienteResend,
    relatorSentry,
    relatorSentryCrons: new RelatorSentryCronsFake(),
  })(criarRequisicaoAutorizada());

  assertEquals(res.status, 200);
  const corpo = await res.json();
  assertEquals(corpo.canceladas_antes_purga, 1);
  assertEquals(corpo.purgadas, 0);
  assertEquals(clienteSupabase.avataresLimpos, [
    "33333333-3333-3333-3333-333333333333",
  ]);
  assertEquals(clienteResend.enviados.length, 0);
  assertEquals(relatorSentry.eventos.length, 1);
  assertEquals(relatorSentry.eventos[0].nivel, "warning");
});

Deno.test("processar-exclusoes-agendadas: purga conta sem e-mail no GoTrue relatando aviso sem chamar Resend", async () => {
  const clienteSupabase = new ClienteExclusoesSupabaseFake();
  const clienteResend = new ClienteResendFake();
  const relatorSentry = new RelatorSentryFake();

  clienteSupabase.contasVencidas.push({
    user_id: "44444444-4444-4444-4444-444444444444",
    autor_id_publico: "SEMEMAIL123456",
    autor_nome_publico: "Sem Email",
    exclusao_agendada_em: "2026-12-23T03:00:00Z",
    idioma_preferido: null,
  });

  const res = await criarManipuladorProcessarExclusoes({
    obterVariavelAmbiente: criarEnvPadrao(),
    clienteSupabase,
    clienteMidiaR2: new ClienteMidiaR2Fake(),
    clienteResend,
    relatorSentry,
    relatorSentryCrons: new RelatorSentryCronsFake(),
  })(criarRequisicaoAutorizada());

  assertEquals(res.status, 200);
  const corpo = await res.json();
  assertEquals(corpo.purgadas, 1);
  assertEquals(corpo.emails_enviados, 0);
  assertEquals(corpo.emails_com_falha, 0);
  assertEquals(clienteResend.enviados.length, 0);
  assertEquals(relatorSentry.eventos[0].nivel, "warning");
});

Deno.test("processar-exclusoes-agendadas: falha no Resend incrementa emails_com_falha sem jamais vazar PII de e-mail no Sentry", async () => {
  const clienteSupabase = new ClienteExclusoesSupabaseFake();
  const clienteResend = new ClienteResendFake();
  const relatorSentry = new RelatorSentryFake();
  const emailSigiloso = "nao-pode-vazar@privaterelay.appleid.com";

  clienteSupabase.contasVencidas.push({
    user_id: "55555555-5555-5555-5555-555555555555",
    autor_id_publico: "FALHAEMAIL1234",
    autor_nome_publico: "Zara",
    exclusao_agendada_em: "2026-12-23T04:00:00Z",
    idioma_preferido: "ar",
  });
  clienteSupabase.emailsPorUserId.set(
    "55555555-5555-5555-5555-555555555555",
    emailSigiloso,
  );
  clienteResend.erroSimulado = new ErroEnvioEmailResend("FALHAEMAIL1234", 503, 3);

  const res = await criarManipuladorProcessarExclusoes({
    obterVariavelAmbiente: criarEnvPadrao(),
    clienteSupabase,
    clienteMidiaR2: new ClienteMidiaR2Fake(),
    clienteResend,
    relatorSentry,
    relatorSentryCrons: new RelatorSentryCronsFake(),
  })(criarRequisicaoAutorizada());

  assertEquals(res.status, 200);
  const corpo = await res.json();
  assertEquals(corpo.purgadas, 1);
  assertEquals(corpo.emails_com_falha, 1);
  assertEquals(relatorSentry.eventos.length, 1);
  const serializado = JSON.stringify(relatorSentry.eventos);
  assertEquals(serializado.includes(emailSigiloso), false);
  assertEquals(serializado.includes("FALHAEMAIL1234"), true);
});

Deno.test("processar-exclusoes-agendadas: isola erros individuais em GoTrue, purga, limpeza de avatar e erro genérico no Resend", async () => {
  const clienteSupabase = new ClienteExclusoesSupabaseFake();
  const clienteResend = new ClienteResendFake();
  const relatorSentry = new RelatorSentryFake();

  clienteSupabase.contasVencidas.push(
    {
      user_id: "88888888-8888-8888-8888-888888888888",
      autor_id_publico: "ERR_AUTH_12345",
      autor_nome_publico: "Auth",
      exclusao_agendada_em: "2026-12-23T00:00:00Z",
      idioma_preferido: "pt",
    },
    {
      user_id: "99999999-9999-9999-9999-999999999999",
      autor_id_publico: "ERR_PURGA_1234",
      autor_nome_publico: "Purga",
      exclusao_agendada_em: "2026-12-23T01:00:00Z",
      idioma_preferido: "pt",
    },
    {
      user_id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      autor_id_publico: "ERR_AVATAR_123",
      autor_nome_publico: "Avatar",
      exclusao_agendada_em: "2026-12-23T02:00:00Z",
      idioma_preferido: "pt",
    },
    {
      user_id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
      autor_id_publico: "ERR_RESEND_GEN",
      autor_nome_publico: "Gen",
      exclusao_agendada_em: "2026-12-23T03:00:00Z",
      idioma_preferido: "pt",
    },
  );
  clienteSupabase.erroEmailPorUserId.set(
    "88888888-8888-8888-8888-888888888888",
    new Error("GoTrue 500"),
  );
  clienteSupabase.erroPurgaPorUserId.set(
    "99999999-9999-9999-9999-999999999999",
    new Error("Postgres lock timeout"),
  );
  clienteSupabase.resultadoPurgaPorUserId.set(
    "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    false,
  );
  clienteSupabase.erroLimparAvatar = new Error("PATCH avatar 500");
  clienteSupabase.emailsPorUserId.set(
    "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
    "gen.sigiloso@exemplo.org",
  );
  clienteResend.erroSimulado = new Error("erro inesperado gen.sigiloso@exemplo.org");

  const res = await criarManipuladorProcessarExclusoes({
    obterVariavelAmbiente: criarEnvPadrao(),
    clienteSupabase,
    clienteMidiaR2: new ClienteMidiaR2Fake(),
    clienteResend,
    relatorSentry,
    relatorSentryCrons: new RelatorSentryCronsFake(),
  })(criarRequisicaoAutorizada());

  assertEquals(res.status, 200);
  const corpo = await res.json();
  assertEquals(corpo.purgadas, 1);
  assertEquals(corpo.canceladas_antes_purga, 1);
  assertEquals(corpo.emails_com_falha, 1);
  assertEquals(
    JSON.stringify(relatorSentry.eventos).includes("gen.sigiloso@exemplo.org"),
    false,
  );
});

Deno.test("processar-exclusoes-agendadas: interrompe lote ao atingir guarda de tempo relatando backlog ao Sentry", async () => {
  const clienteSupabase = new ClienteExclusoesSupabaseFake();
  const relatorSentry = new RelatorSentryFake();

  clienteSupabase.contasVencidas.push(
    {
      user_id: "66666666-6666-6666-6666-666666666666",
      autor_id_publico: "CONTA_UM_12345",
      autor_nome_publico: "Um",
      exclusao_agendada_em: "2026-12-23T00:00:00Z",
      idioma_preferido: "pt",
    },
    {
      user_id: "77777777-7777-7777-7777-777777777777",
      autor_id_publico: "CONTA_DOIS_123",
      autor_nome_publico: "Dois",
      exclusao_agendada_em: "2026-12-23T01:00:00Z",
      idioma_preferido: "pt",
    },
  );
  clienteSupabase.emailsPorUserId.set(
    "66666666-6666-6666-6666-666666666666",
    "um@exemplo.org",
  );

  const tempos = [0, 100, 50_000, 50_100];
  let idxTempo = 0;

  const res = await criarManipuladorProcessarExclusoes({
    obterVariavelAmbiente: criarEnvPadrao(),
    clienteSupabase,
    clienteMidiaR2: new ClienteMidiaR2Fake(),
    clienteResend: new ClienteResendFake(),
    relatorSentry,
    relatorSentryCrons: new RelatorSentryCronsFake(),
    limiteExecucaoMs: 40_000,
    agoraMs: () => tempos[Math.min(idxTempo++, tempos.length - 1)],
  })(criarRequisicaoAutorizada());

  assertEquals(res.status, 200);
  const corpo = await res.json();
  assertEquals(corpo.total_vencidas, 2);
  assertEquals(corpo.purgadas, 1);
  assertEquals(relatorSentry.eventos.length, 1);
  assertEquals(relatorSentry.eventos[0].nivel, "warning");
});

Deno.test("processar-exclusoes-agendadas: reporta HTTP 500 e Crons error quando falha fatal ocorre ao listar contas", async () => {
  const clienteSupabase = new ClienteExclusoesSupabaseFake();
  clienteSupabase.erroListar = new Error("PostgREST inacessível");
  const relatorSentry = new RelatorSentryFake();
  const relatorCrons = new RelatorSentryCronsFake();

  const res = await criarManipuladorProcessarExclusoes({
    obterVariavelAmbiente: criarEnvPadrao(),
    clienteSupabase,
    clienteMidiaR2: new ClienteMidiaR2Fake(),
    clienteResend: new ClienteResendFake(),
    relatorSentry,
    relatorSentryCrons: relatorCrons,
  })(criarRequisicaoAutorizada());

  assertEquals(res.status, 500);
  assertEquals(relatorSentry.eventos.length, 1);
  assertEquals(relatorCrons.checkIns.map((c) => c.status), ["in_progress", "error"]);
});

Deno.test("processar-exclusoes-agendadas: instancia clientes HTTP/SigV4 padrão usando R2_SERVING_ENDPOINT_URL e RESEND_API_URL do ambiente", async () => {
  const ac = new AbortController();
  const servidor = Deno.serve(
    { port: 0, hostname: "127.0.0.1", signal: ac.signal, onListen: () => {} },
    (req) => {
      const url = new URL(req.url);
      if (
        req.method === "GET" &&
        url.pathname === "/aresta-serving" &&
        url.searchParams.get("list-type") === "2"
      ) {
        return new Response(
          "<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>",
          { status: 200, headers: { "Content-Type": "application/xml" } },
        );
      }
      if (url.pathname === ROTA_OBTER_SCHEMA_OPENAPI_POSTGREST) {
        return new Response(
          JSON.stringify({
            paths: {
              "/interacoes_comunidade": {},
              "/rpc/agendar_exclusao_minha_conta": {},
              "/rpc/cancelar_exclusao_minha_conta": {},
              "/rpc/purgar_conta_agendada": {},
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.pathname === ROTA_CONSULTAR_PERFIS) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.pathname === ROTA_PURGAR_CONTA_AGENDADA) {
        return new Response(JSON.stringify(false), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("nao encontrado", { status: 404 });
    },
  );

  try {
    const baseLocal = `http://127.0.0.1:${servidor.addr.port}`;
    const manipulador = criarManipuladorProcessarExclusoes({
      obterVariavelAmbiente: criarEnvPadrao({
        SUPABASE_URL: baseLocal,
        R2_SERVING_ENDPOINT_URL: baseLocal,
        RESEND_API_URL: `${baseLocal}/emails`,
      }),
      relatorSentry: new RelatorSentryFake(),
      relatorSentryCrons: new RelatorSentryCronsFake(),
    });

    const res = await manipulador(
      new Request(`${baseLocal}${ROTA_PROCESSAR_EXCLUSOES_AGENDADAS}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${CHAVE_SERVICE_ROLE}` },
        body: JSON.stringify({ dry_run: true }),
      }),
    );

    assertEquals(res.status, 200);
    assertEquals((await res.json()).modo, "saude");
  } finally {
    ac.abort();
    await servidor.finished;
  }
});
