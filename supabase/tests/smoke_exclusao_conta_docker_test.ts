// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0
//
// Smoke Test End-to-End (Presubmit Docker — PEA-0036 + PEA-0037)
// Executa contra uma instância efêmera do Supabase CLI (`supabase start`) com
// PostgreSQL + PostgREST + GoTrue + Storage reais e 100% das migrations aplicadas,
// acoplada a micro-servidores HTTP locais para o Worker Cloudflare R2 real e Resend.

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  ROTA_OBTER_COMUNIDADE_PICO,
  ROTA_OBTER_COMUNIDADE_PICO_YAML,
  ROTA_OBTER_LICENCA_DINAMICO,
} from "../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import {
  AUTOR_ID_SISTEMA_DESVINCULADO,
  AUTOR_NOME_SISTEMA_DESVINCULADO,
  CODIGO_ERRO_CONTA_EXCLUSAO_AGENDADA,
} from "../../aresta_api/openapi/generated/ts/identidade_perfil.ts";
import {
  ROTA_ENVIAR_AVATAR_MIDIA_PERFIL,
  ROTA_REMOVER_MIDIA_PERFIL,
} from "../../aresta_api/openapi/generated/ts/midia_perfil.ts";
import { ROTA_LISTAR_CADENAS } from "../../aresta_api/openapi/generated/ts/caderneta.ts";
import {
  ROTA_LISTAR_INTERACOES_COMUNIDADE,
} from "../../aresta_api/openapi/generated/ts/interacoes_comunidade.ts";
import {
  ROTA_AGENDAR_EXCLUSAO_MINHA_CONTA,
  ROTA_CANCELAR_EXCLUSAO_MINHA_CONTA,
  ROTA_CONSULTAR_PERFIS,
  ROTA_TROCAR_TOKEN_AUTH,
} from "../../aresta_api/openapi/generated/ts/perfil.ts";
import { ROTA_PROCESSAR_EXCLUSOES_AGENDADAS } from "../../aresta_api/openapi/generated/ts/perfil_admin.ts";
import {
  decodificarComunidadePico,
} from "../../aresta_api/proto/generated/ts/dinamico.ts";

/** Rota GoTrue Admin usada exclusivamente no setup de usuários de teste contra o container Docker. */
const ROTA_TESTE_CRIAR_USUARIO_ADMIN_GOTRUE = "/auth/v1/admin/users";
import { processarRequisicaoMidiaPerfil } from "../../cloudflare/app-links/src/servico_midia_perfil_r2.ts";
import { BucketR2MidiaFake } from "../../cloudflare/app-links/test/bucket_r2_midia_fake.ts";
import {
  criarEstadoOrquestradorVazio,
  lerPontosCalibracaoPrivadosSupabase,
  ROTA_PONTOS_CALIBRACAO_PRIVADOS,
} from "../functions/atualizar-dados-dinamicos/cliente_estado_orquestrador.ts";
import { gerarChaveCelula } from "../functions/atualizar-dados-dinamicos/grade_celulas_clima.ts";

/** Rotas PostgREST privadas usadas exclusivamente na seção 7 do smoke Docker (RLS/backfill SQL). */
const ROTA_ESTADO_CELULAS_CLIMA = "/rest/v1/estado_celulas_clima";
const ROTA_RPC_UPSERT_ESTADO_CELULAS = "/rest/v1/rpc/upsert_estado_celulas_clima";
const ROTA_RPC_LIMPAR_CELULAS_ORFAS = "/rest/v1/rpc/limpar_celulas_orfas_clima";

interface LinhaEstadoCelulaSmoke {
  fonte_id: string;
  celula_id: string;
  grade_graus: number;
  latitude_celula: number;
  longitude_celula: number;
  altitude_modelo_m: number | null;
  rodada_modelo_utc: string | null;
  serie_120h: Record<string, unknown>;
}

async function upsertEstadoCelulasSmoke(
  supabaseUrl: string,
  chaveSecreta: string,
  linhas: ReadonlyArray<LinhaEstadoCelulaSmoke>,
): Promise<number> {
  const res = await fetch(`${supabaseUrl}${ROTA_RPC_UPSERT_ESTADO_CELULAS}`, {
    method: "POST",
    headers: {
      apikey: chaveSecreta,
      Authorization: `Bearer ${chaveSecreta}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ p_linhas: linhas }),
  });
  assertEquals(res.status, 200, `Falha em upsert_estado_celulas_clima: ${await res.clone().text()}`);
  return Number(await res.json());
}

async function lerEstadoCelulasSmoke(
  supabaseUrl: string,
  chaveSecreta: string,
): Promise<Record<string, Record<string, Record<string, unknown> & { altitude_modelo_m: number | null }>>> {
  const res = await fetch(
    `${supabaseUrl}${ROTA_ESTADO_CELULAS_CLIMA}?select=fonte_id,celula_id,altitude_modelo_m,serie_120h`,
    {
      headers: {
        apikey: chaveSecreta,
        Authorization: `Bearer ${chaveSecreta}`,
        Accept: "application/json",
      },
    },
  );
  assertEquals(res.status, 200, `Falha em estado_celulas_clima: ${await res.clone().text()}`);
  const linhas = (await res.json()) as Array<{
    fonte_id: string;
    celula_id: string;
    altitude_modelo_m: number | null;
    serie_120h: Record<string, unknown>;
  }>;
  const mapa: Record<string, Record<string, Record<string, unknown> & { altitude_modelo_m: number | null }>> = {};
  for (const l of linhas) {
    mapa[l.fonte_id] ??= {};
    mapa[l.fonte_id][l.celula_id] = {
      ...l.serie_120h,
      altitude_modelo_m: l.altitude_modelo_m,
    };
  }
  return mapa;
}

async function limparCelulasOrfasSmoke(
  supabaseUrl: string,
  chaveSecreta: string,
  fonteId: string,
  celulasValidas: ReadonlyArray<string>,
): Promise<number> {
  const res = await fetch(`${supabaseUrl}${ROTA_RPC_LIMPAR_CELULAS_ORFAS}`, {
    method: "POST",
    headers: {
      apikey: chaveSecreta,
      Authorization: `Bearer ${chaveSecreta}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ p_fonte_id: fonteId, p_celulas_validas: celulasValidas }),
  });
  assertEquals(res.status, 200, `Falha em limpar_celulas_orfas_clima: ${await res.clone().text()}`);
  return Number(await res.json());
}
import {
  garantirLicencaDinamicoPublicada,
  limparPicosComunidadeConfirmados,
  publicarComunidadePicosPendentes,
} from "../functions/atualizar-dados-dinamicos/publicador_comunidade_dinamico.ts";
import { PublicadorR2Fake } from "../functions/atualizar-dados-dinamicos/publicador_r2_fake.ts";
import { GuardaOrcamentoExecucao } from "../functions/atualizar-dados-dinamicos/registro_fontes_clima.ts";
import { RelatorSentryFake } from "../functions/compartilhado/relator_sentry_fake.ts";
import { RelatorSentryCronsFake } from "../functions/compartilhado/sentry_crons_fake.ts";
import {
  REMETENTE_EMAIL_CONTA_ARESTA,
  RESPONDER_PARA_EMAIL_ARESTA,
} from "../functions/processar-exclusoes-agendadas/cliente_resend.ts";
import { criarManipuladorProcessarExclusoes } from "../functions/processar-exclusoes-agendadas/index.ts";

const PICO_ID_SMOKE = "br_mg_smoke_cipo";

interface UsuarioTeste {
  id: string;
  email: string;
  accessToken: string;
  autorIdPublico: string;
}

function exigirEnv(nome: string): string {
  const valor = (Deno.env.get(nome) ?? "").trim();
  if (!valor) {
    throw new Error(
      `Variável de ambiente obrigatória ausente para o smoke test Docker: ${nome}.`,
    );
  }
  return valor;
}

async function executarSqlPsql(
  dbUrl: string,
  sql: string,
): Promise<{ sucesso: boolean; stdout: string; stderr: string }> {
  const comando = new Deno.Command("psql", {
    args: [dbUrl, "-v", "ON_ERROR_STOP=1", "-tA", "-c", sql],
    stdout: "piped",
    stderr: "piped",
  });
  const saida = await comando.output();
  return {
    sucesso: saida.success,
    stdout: new TextDecoder().decode(saida.stdout).trim(),
    stderr: new TextDecoder().decode(saida.stderr).trim(),
  };
}

async function criarELogarUsuario(opcoes: {
  supabaseUrl: string;
  chavePublicavel: string;
  chaveSecreta: string;
  email: string;
  senha: string;
  autorIdPublico: string;
}): Promise<UsuarioTeste> {
  const resCriar = await fetch(`${opcoes.supabaseUrl}${ROTA_TESTE_CRIAR_USUARIO_ADMIN_GOTRUE}`, {
    method: "POST",
    headers: {
      apikey: opcoes.chaveSecreta,
      Authorization: `Bearer ${opcoes.chaveSecreta}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      email: opcoes.email,
      password: opcoes.senha,
      email_confirm: true,
    }),
  });
  assertEquals(
    resCriar.status,
    200,
    `Falha ao criar usuário ${opcoes.email}: ${await resCriar.clone().text()}`,
  );
  const criado = (await resCriar.json()) as { id: string };

  const resLogin = await fetch(
    `${opcoes.supabaseUrl}${ROTA_TROCAR_TOKEN_AUTH}?grant_type=password`,
    {
      method: "POST",
      headers: {
        apikey: opcoes.chavePublicavel,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: opcoes.email,
        password: opcoes.senha,
      }),
    },
  );
  assertEquals(
    resLogin.status,
    200,
    `Falha ao autenticar usuário ${opcoes.email}: ${await resLogin.clone().text()}`,
  );
  const sessao = (await resLogin.json()) as { access_token: string };

  return {
    id: criado.id,
    email: opcoes.email,
    accessToken: sessao.access_token,
    autorIdPublico: opcoes.autorIdPublico,
  };
}

function criarBytesWebpMinimo(): Uint8Array<ArrayBuffer> {
  return new Uint8Array([
    0x52, 0x49, 0x46, 0x46,
    0x10, 0x00, 0x00, 0x00,
    0x57, 0x45, 0x42, 0x50,
    0x56, 0x50, 0x38, 0x20,
  ]);
}

Deno.test("smoke_exclusao_conta_docker: valida jornada completa de carência de 7 dias, RLS, Worker R2, purga total e e-mail localizado", async () => {
  const supabaseUrl = exigirEnv("SUPABASE_URL").replace(/\/+$/, "");
  const chavePublicavel = exigirEnv("SUPABASE_PUBLISHABLE_KEY");
  const chaveSecreta = exigirEnv("SUPABASE_SECRET_KEY");
  const chaveLegadaServiceRole = (
    Deno.env.get("SUPABASE_LEGACY_SERVICE_ROLE_KEY") ?? ""
  ).trim() || "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.legado.assinatura";
  const dbUrl = exigirEnv("SUPABASE_DB_URL");

  assert(
    chavePublicavel.startsWith("sb_publishable_"),
    "O smoke Docker deve exercitar a chave moderna SUPABASE_PUBLISHABLE_KEY (sb_publishable_*).",
  );
  assert(
    chaveSecreta.startsWith("sb_secret_"),
    "O smoke Docker deve exercitar a chave moderna SUPABASE_SECRET_KEY (sb_secret_*), espelhando o runtime de produção.",
  );

  const bucketR2 = new BucketR2MidiaFake();
  bucketR2.tamanhoPaginaListagem = 2;
  const relatorSentryWorker = new RelatorSentryFake();

  const acWorker = new AbortController();
  const servidorWorker = Deno.serve(
    { port: 0, hostname: "127.0.0.1", signal: acWorker.signal, onListen: () => {} },
    (req) =>
      processarRequisicaoMidiaPerfil(req, {
        PERFIL_BUCKET: bucketR2,
        SUPABASE_URL: supabaseUrl,
        SUPABASE_PUBLISHABLE_KEY: chavePublicavel,
        SENTRY_DSN: "https://public@o1.ingest.sentry.io/99",
        relatorSentry: relatorSentryWorker,
      }),
  );

  // Micro-servidor S3/R2 local acoplado ao MESMO `bucketR2`, exigindo assinatura AWS SigV4
  const acS3R2 = new AbortController();
  const servidorS3R2 = Deno.serve(
    { port: 0, hostname: "127.0.0.1", signal: acS3R2.signal, onListen: () => {} },
    async (req) => {
      const auth = req.headers.get("Authorization") ?? "";
      if (!auth.startsWith("AWS4-HMAC-SHA256 Credential=ak-smoke-r2/")) {
        return new Response("AccessDenied", { status: 403 });
      }
      const url = new URL(req.url);
      try {
        if (req.method === "GET" && url.pathname === "/aresta-perfil") {
          const prefixo = url.searchParams.get("prefix") ?? "";
          const cursor = url.searchParams.get("continuation-token") ?? undefined;
          const maxKeys = Number(url.searchParams.get("max-keys") ?? "1000");
          const listagem = await bucketR2.list(
            cursor === undefined ? { prefix: prefixo } : { prefix: prefixo, cursor },
          );
          const objetos = maxKeys === 1
            ? listagem.objects.slice(0, 1)
            : listagem.objects;
          const truncado = maxKeys === 1 ? false : Boolean(listagem.truncated);
          const xmlItens = objetos
            .map((o) => `<Contents><Key>${o.key}</Key></Contents>`)
            .join("");
          const xmlToken = truncado && listagem.cursor
            ? `<NextContinuationToken>${listagem.cursor}</NextContinuationToken>`
            : "";
          return new Response(
            `<ListBucketResult><IsTruncated>${truncado}</IsTruncated>${xmlToken}${xmlItens}</ListBucketResult>`,
            { status: 200, headers: { "Content-Type": "application/xml" } },
          );
        }
        if (req.method === "DELETE" && url.pathname.startsWith("/aresta-perfil/")) {
          const chave = decodeURIComponent(
            url.pathname.slice("/aresta-perfil/".length),
          );
          await bucketR2.delete(chave);
          return new Response(null, { status: 204 });
        }
        return new Response("NotFound", { status: 404 });
      } catch (erro: unknown) {
        return new Response(String(erro), { status: 500 });
      }
    },
  );

  const emailsCapturados: Array<{
    auth: string | null;
    idempotencyKey: string | null;
    corpo: Record<string, unknown>;
  }> = [];
  const acResend = new AbortController();
  const servidorResend = Deno.serve(
    { port: 0, hostname: "127.0.0.1", signal: acResend.signal, onListen: () => {} },
    async (req) => {
      const corpo = (await req.json()) as Record<string, unknown>;
      emailsCapturados.push({
        auth: req.headers.get("Authorization"),
        idempotencyKey: req.headers.get("Idempotency-Key"),
        corpo,
      });
      return new Response(JSON.stringify({ id: `smoke_email_${emailsCapturados.length}` }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  );

  const urlWorkerLocal = `http://127.0.0.1:${servidorWorker.addr.port}`;
  const urlS3R2Local = `http://127.0.0.1:${servidorS3R2.addr.port}`;
  const urlResendLocal = `http://127.0.0.1:${servidorResend.addr.port}/emails`;

  try {
    // -------------------------------------------------------------------------
    // 1. Validar pg_cron, Vault Fail-Fast e não-exposição de interno.* / RPC legada
    // -------------------------------------------------------------------------
    const resCron = await executarSqlPsql(
      dbUrl,
      "SELECT schedule FROM cron.job WHERE jobname = 'processar-exclusoes-agendadas-diario';",
    );
    assert(resCron.sucesso, `Falha ao consultar cron.job: ${resCron.stderr}`);
    assertEquals(resCron.stdout, "15 4 * * *");

    const resCronDinamico = await executarSqlPsql(
      dbUrl,
      "SELECT schedule FROM cron.job WHERE jobname = 'atualizar-dados-dinamicos-10m';",
    );
    assert(
      resCronDinamico.sucesso,
      `Falha ao consultar cron.job dinâmico: ${resCronDinamico.stderr}`,
    );
    assertEquals(resCronDinamico.stdout, "3-59/10 * * * *");

    const resCronLegado = await executarSqlPsql(
      dbUrl,
      "SELECT COUNT(*) FROM cron.job WHERE jobname LIKE '%sincronizar-clima%';",
    );
    assert(resCronLegado.sucesso);
    assertEquals(resCronLegado.stdout, "0");

    const resVaultSemSegredo = await executarSqlPsql(
      dbUrl,
      "SELECT interno.disparar_processar_exclusoes_agendadas();",
    );
    assertEquals(resVaultSemSegredo.sucesso, false);
    assertStringIncludes(resVaultSemSegredo.stderr, "Vault");

    const resVaultDinamicoSemSegredo = await executarSqlPsql(
      dbUrl,
      "SELECT interno.disparar_atualizar_dados_dinamicos();",
    );
    assertEquals(resVaultDinamicoSemSegredo.sucesso, false);
    assertStringIncludes(resVaultDinamicoSemSegredo.stderr, "Vault");

    // Auditar RPC `auditar_saude_infra_clima` (corte limpo 2 args: pg_net >= 400 e cron.job_run_details failed)
    const resAuditoriaAnon = await fetch(
      `${supabaseUrl}/rest/v1/rpc/auditar_saude_infra_clima`,
      {
        method: "POST",
        headers: { apikey: chavePublicavel, "Content-Type": "application/json" },
        body: JSON.stringify({ p_ultimo_id_auditado: 0, p_ultimo_runid_cron: 0 }),
      },
    );
    await resAuditoriaAnon.body?.cancel();
    assert(
      resAuditoriaAnon.status === 401 || resAuditoriaAnon.status === 403,
      `Esperava 401/403 para anon em auditar_saude_infra_clima, recebeu ${resAuditoriaAnon.status}`,
    );

    const resAuditoriaInfra = await fetch(
      `${supabaseUrl}/rest/v1/rpc/auditar_saude_infra_clima`,
      {
        method: "POST",
        headers: {
          apikey: chaveSecreta,
          Authorization: `Bearer ${chaveSecreta}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ p_ultimo_id_auditado: 0, p_ultimo_runid_cron: null }),
      },
    );
    assertEquals(
      resAuditoriaInfra.status,
      200,
      `RPC auditar_saude_infra_clima falhou: ${await resAuditoriaInfra.clone().text()}`,
    );
    const corpoAuditoriaInfra = (await resAuditoriaInfra.json()) as {
      tamanho_banco_bytes: number;
      maior_id_http_response: number;
      falhas_http: unknown[];
      maior_runid_cron: number;
      falhas_cron: unknown[];
    };
    assert(corpoAuditoriaInfra.tamanho_banco_bytes > 0);
    assertEquals(Array.isArray(corpoAuditoriaInfra.falhas_http), true);
    assertEquals(Array.isArray(corpoAuditoriaInfra.falhas_cron), true);
    assertEquals(corpoAuditoriaInfra.falhas_cron, []);
    assertEquals(typeof corpoAuditoriaInfra.maior_runid_cron, "number");

    for (const rpcProibida of [
      "/rest/v1/rpc/autor_em_carencia",
      "/rest/v1/rpc/alerta_exclusivo_de_autor_em_carencia",
      "/rest/v1/rpc/alerta_criado_pelo_usuario",
      "/rest/v1/rpc/disparar_processar_exclusoes_agendadas",
      "/rest/v1/rpc/disparar_atualizar_dados_dinamicos",
      "/rest/v1/rpc/excluir_minha_conta",
      "/rest/v1/fila_interacoes",
    ]) {
      const resRpc = await fetch(`${supabaseUrl}${rpcProibida}`, {
        method: rpcProibida.includes("/rpc/") ? "POST" : "GET",
        headers: {
          apikey: chavePublicavel,
          "Content-Type": "application/json",
        },
        body: rpcProibida.includes("/rpc/") ? "{}" : undefined,
      });
      await resRpc.body?.cancel();
      assertEquals(
        resRpc.status,
        404,
        `Esperava 404 para ${rpcProibida}, recebeu ${resRpc.status}`,
      );
    }

    // Leitura anônima em interacoes_comunidade bloqueada (REVOKE ALL FROM anon — PEA-0037)
    const resAnonInteracoes = await fetch(
      `${supabaseUrl}${ROTA_LISTAR_INTERACOES_COMUNIDADE}?select=*`,
      {
        method: "GET",
        headers: { apikey: chavePublicavel, Accept: "application/json" },
      },
    );
    await resAnonInteracoes.body?.cancel();
    assert(
      resAnonInteracoes.status === 401 || resAnonInteracoes.status === 403,
      `Esperava 401/403 para anon em interacoes_comunidade, recebeu ${resAnonInteracoes.status}`,
    );

    // -------------------------------------------------------------------------
    // 2. Criar usuários A, B e C no GoTrue real e validar constraints de public.perfis
    // -------------------------------------------------------------------------
    const usuarioA = await criarELogarUsuario({
      supabaseUrl,
      chavePublicavel,
      chaveSecreta,
      email: "smoke.a@arestaclimb.com",
      senha: "SenhaSmokeA#2026",
      autorIdPublico: "AUTORSMOKEAAA1",
    });
    const usuarioB = await criarELogarUsuario({
      supabaseUrl,
      chavePublicavel,
      chaveSecreta,
      email: "smoke.b@arestaclimb.com",
      senha: "SenhaSmokeB#2026",
      autorIdPublico: "AUTORSMOKEBBB2",
    });
    const usuarioC = await criarELogarUsuario({
      supabaseUrl,
      chavePublicavel,
      chaveSecreta,
      email: "smoke.c@arestaclimb.com",
      senha: "SenhaSmokeC#2026",
      autorIdPublico: "AUTORSMOKECCC3",
    });

    const headersUsuario = (jwt: string) => ({
      apikey: chavePublicavel,
      Authorization: `Bearer ${jwt}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    });

    // Rejeita sentinela 00000000000000, idioma inválido e exclusao_agendada_em direto
    for (const payloadInvalido of [
      {
        user_id: usuarioB.id,
        autor_id_publico: AUTOR_ID_SISTEMA_DESVINCULADO,
        autor_nome_publico: "Invalido Sentinela",
      },
      {
        user_id: usuarioB.id,
        autor_id_publico: usuarioB.autorIdPublico,
        autor_nome_publico: "Invalido Idioma",
        idioma_preferido: "pt_BR",
      },
      {
        user_id: usuarioB.id,
        autor_id_publico: usuarioB.autorIdPublico,
        autor_nome_publico: "Invalido Exclusao",
        exclusao_agendada_em: "2026-12-31T00:00:00Z",
      },
    ]) {
      const resInv = await fetch(`${supabaseUrl}${ROTA_CONSULTAR_PERFIS}`, {
        method: "POST",
        headers: headersUsuario(usuarioB.accessToken),
        body: JSON.stringify(payloadInvalido),
      });
      await resInv.body?.cancel();
      assert(
        resInv.status >= 400 && resInv.status < 500,
        `Esperava 4xx para payload inválido em perfis, recebeu ${resInv.status}`,
      );
    }

    // Cria perfis válidos para A, B e C
    for (
      const [usuario, nome, idioma] of [
        [usuarioA, "Escalador A", "en-US"],
        [usuarioB, "Kenji B", "ja-JP"],
        [usuarioC, "Escalador C", "pt-BR"],
      ] as const
    ) {
      const resPerfil = await fetch(`${supabaseUrl}${ROTA_CONSULTAR_PERFIS}`, {
        method: "POST",
        headers: headersUsuario(usuario.accessToken),
        body: JSON.stringify({
          user_id: usuario.id,
          autor_id_publico: usuario.autorIdPublico,
          autor_nome_publico: nome,
          idioma_preferido: idioma,
        }),
      });
      assertEquals(
        resPerfil.status,
        201,
        `Falha ao criar perfil ${nome}: ${await resPerfil.clone().text()}`,
      );
      await resPerfil.body?.cancel();
    }

    // B não pode adulterar autor_id_publico, exclusao_agendada_em nem executar DELETE em perfis
    const resAlterarAutorId = await fetch(
      `${supabaseUrl}${ROTA_CONSULTAR_PERFIS}?user_id=eq.${usuarioB.id}`,
      {
        method: "PATCH",
        headers: headersUsuario(usuarioB.accessToken),
        body: JSON.stringify({ autor_id_publico: "OUTROID1234567" }),
      },
    );
    await resAlterarAutorId.body?.cancel();
    assertEquals(resAlterarAutorId.status, 403);

    const resAlterarExclusao = await fetch(
      `${supabaseUrl}${ROTA_CONSULTAR_PERFIS}?user_id=eq.${usuarioB.id}`,
      {
        method: "PATCH",
        headers: headersUsuario(usuarioB.accessToken),
        body: JSON.stringify({ exclusao_agendada_em: "2026-12-31T00:00:00Z" }),
      },
    );
    await resAlterarExclusao.body?.cancel();
    assertEquals(resAlterarExclusao.status, 403);

    const resDeletePerfil = await fetch(
      `${supabaseUrl}${ROTA_CONSULTAR_PERFIS}?user_id=eq.${usuarioB.id}`,
      {
        method: "DELETE",
        headers: headersUsuario(usuarioB.accessToken),
      },
    );
    await resDeletePerfil.body?.cancel();
    assertEquals(resDeletePerfil.status, 403);

    // Upload de avatar real para B via Worker R2 + 2 arquivos extras para testar paginação
    const resUploadB = await fetch(`${urlWorkerLocal}${ROTA_ENVIAR_AVATAR_MIDIA_PERFIL}`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${usuarioB.accessToken}` },
      body: criarBytesWebpMinimo(),
    });
    assertEquals(resUploadB.status, 200);
    await resUploadB.body?.cancel();
    await bucketR2.put(`${usuarioB.autorIdPublico}/extra1.webp`, criarBytesWebpMinimo());
    await bucketR2.put(`${usuarioB.autorIdPublico}/extra2.webp`, criarBytesWebpMinimo());

    // -------------------------------------------------------------------------
    // 3. Popular cadena e interações comunitárias de A, B e C
    // -------------------------------------------------------------------------
    const resCadenaB = await fetch(`${supabaseUrl}${ROTA_LISTAR_CADENAS}`, {
      method: "POST",
      headers: headersUsuario(usuarioB.accessToken),
      body: JSON.stringify({
        user_id: usuarioB.id,
        escalada_uid: "ESCALASMOKE001",
        data_ascensao: "2026-12-20",
        tipo_ascensao: 1,
        tipo_escalada: 1,
        tentativas: 1,
      }),
    });
    assertEquals(resCadenaB.status, 201);
    await resCadenaB.body?.cancel();

    // Inserção sem pico_id deve ser rejeitada (NOT NULL / CHECK — PEA-0037)
    const resSemPicoId = await fetch(
      `${supabaseUrl}${ROTA_LISTAR_INTERACOES_COMUNIDADE}`,
      {
        method: "POST",
        headers: headersUsuario(usuarioB.accessToken),
        body: JSON.stringify({
          autor_id_publico: usuarioB.autorIdPublico,
          autor_nome_publico: "Kenji B",
          escalada_uid: "ESCALASMOKE001",
          tipo: "VOTO_GRAU",
          grau_sugerido: 7,
        }),
      },
    );
    await resSemPicoId.body?.cancel();
    assertEquals(resSemPicoId.status, 400);

    const inserirInteracao = async (
      usuario: UsuarioTeste,
      nome: string,
      dados: Record<string, unknown>,
    ) => {
      const res = await fetch(
        `${supabaseUrl}${ROTA_LISTAR_INTERACOES_COMUNIDADE}`,
        {
          method: "POST",
          headers: headersUsuario(usuario.accessToken),
          body: JSON.stringify({
            pico_id: PICO_ID_SMOKE,
            autor_id_publico: usuario.autorIdPublico,
            autor_nome_publico: nome,
            ...dados,
          }),
        },
      );
      assertEquals(
        res.status,
        201,
        `Falha ao inserir interação (${JSON.stringify(dados)}): ${await res.clone().text()}`,
      );
      await res.body?.cancel();
    };

    // Contribuições de B: voto, comentário, alerta exclusivo, alerta compartilhado com A
    await inserirInteracao(usuarioB, "Kenji B", {
      escalada_uid: "ESCALASMOKE001",
      tipo: "VOTO_GRAU",
      grau_sugerido: 7,
    });
    await inserirInteracao(usuarioB, "Kenji B", {
      escalada_uid: "ESCALASMOKE001",
      tipo: "COMENTARIO",
      texto_comentario: "Via excelente com crux técnico.",
    });
    await inserirInteracao(usuarioB, "Kenji B", {
      escalada_uid: "ESCALASMOKE001",
      tipo: "ALERTA_SEGURANCA",
      categoria_alerta: "FAUNA",
      alerta_alvo_uid: "ALERTAEXCLUSB1",
      texto_comentario: "Abelhas na parada.",
    });

    // Contribuições de A: +1 no alerta exclusivo de B, dois alertas próprios e alerta compartilhado
    await inserirInteracao(usuarioA, "Escalador A", {
      escalada_uid: "ESCALASMOKE001",
      tipo: "CONFIRMACAO_ALERTA",
      alerta_alvo_uid: "ALERTAEXCLUSB1",
      alerta_ativo: true,
    });
    await inserirInteracao(usuarioA, "Escalador A", {
      escalada_uid: "ESCALASMOKE001",
      tipo: "ALERTA_SEGURANCA",
      categoria_alerta: "PROTECAO_PRECARIA",
      alerta_alvo_uid: "ALERTADEA00001",
    });
    await inserirInteracao(usuarioA, "Escalador A", {
      escalada_uid: "ESCALASMOKE001",
      tipo: "ALERTA_SEGURANCA",
      categoria_alerta: "EXPOSICAO_E4_MAIS",
      alerta_alvo_uid: "ALERTADEA00002",
    });
    await inserirInteracao(usuarioA, "Escalador A", {
      escalada_uid: "ESCALASMOKE002",
      tipo: "ALERTA_SEGURANCA",
      categoria_alerta: "ROCHA_AGARRA_INSTAVEL",
      alerta_alvo_uid: "ALERTACOMPART1",
    });

    // B contribui nos alertas de A (+1 no 1, encerramento no 2) e compartilha UID ALERTACOMPART1
    await inserirInteracao(usuarioB, "Kenji B", {
      escalada_uid: "ESCALASMOKE001",
      tipo: "CONFIRMACAO_ALERTA",
      alerta_alvo_uid: "ALERTADEA00001",
      alerta_ativo: true,
    });
    await inserirInteracao(usuarioB, "Kenji B", {
      escalada_uid: "ESCALASMOKE001",
      tipo: "CONFIRMACAO_ALERTA",
      alerta_alvo_uid: "ALERTADEA00002",
      alerta_ativo: false,
    });
    await inserirInteracao(usuarioB, "Kenji B", {
      escalada_uid: "ESCALASMOKE002",
      tipo: "ALERTA_SEGURANCA",
      categoria_alerta: "ROCHA_AGARRA_INSTAVEL",
      alerta_alvo_uid: "ALERTACOMPART1",
    });

    // C dá +1 no alerta compartilhado (não deve sumir nem ser purgado quando B sair)
    await inserirInteracao(usuarioC, "Escalador C", {
      escalada_uid: "ESCALASMOKE002",
      tipo: "CONFIRMACAO_ALERTA",
      alerta_alvo_uid: "ALERTACOMPART1",
      alerta_ativo: true,
    });

    // -------------------------------------------------------------------------
    // 4. B agenda exclusão (+7 dias, idempotente) -> bloqueio imediato + ocultação RLS
    // -------------------------------------------------------------------------
    const resAgendar1 = await fetch(
      `${supabaseUrl}${ROTA_AGENDAR_EXCLUSAO_MINHA_CONTA}`,
      {
        method: "POST",
        headers: headersUsuario(usuarioB.accessToken),
        body: "{}",
      },
    );
    assertEquals(resAgendar1.status, 200);
    const corpoAgendar1 = (await resAgendar1.json()) as {
      exclusao_agendada_em: string;
    };
    assert(typeof corpoAgendar1.exclusao_agendada_em === "string");

    const resAgendar2 = await fetch(
      `${supabaseUrl}${ROTA_AGENDAR_EXCLUSAO_MINHA_CONTA}`,
      {
        method: "POST",
        headers: headersUsuario(usuarioB.accessToken),
        body: "{}",
      },
    );
    assertEquals(resAgendar2.status, 200);
    assertEquals(await resAgendar2.json(), corpoAgendar1);

    // Bloqueio imediato de escrita em interacoes_comunidade, cadenas e perfis + leitura de cadenas vazia
    const resBloqInteracao = await fetch(
      `${supabaseUrl}${ROTA_LISTAR_INTERACOES_COMUNIDADE}`,
      {
        method: "POST",
        headers: headersUsuario(usuarioB.accessToken),
        body: JSON.stringify({
          pico_id: PICO_ID_SMOKE,
          autor_id_publico: usuarioB.autorIdPublico,
          autor_nome_publico: "Kenji B",
          escalada_uid: "ESCALASMOKE001",
          tipo: "VOTO_GRAU",
          grau_sugerido: 8,
        }),
      },
    );
    await resBloqInteracao.body?.cancel();
    assertEquals(resBloqInteracao.status, 403);

    const resBloqCadena = await fetch(`${supabaseUrl}${ROTA_LISTAR_CADENAS}`, {
      method: "GET",
      headers: headersUsuario(usuarioB.accessToken),
    });
    assertEquals(resBloqCadena.status, 200);
    assertEquals(await resBloqCadena.json(), []);

    const resBloqPerfilPatch = await fetch(
      `${supabaseUrl}${ROTA_CONSULTAR_PERFIS}?user_id=eq.${usuarioB.id}`,
      {
        method: "PATCH",
        headers: {
          ...headersUsuario(usuarioB.accessToken),
          Prefer: "return=representation",
        },
        body: JSON.stringify({ autor_nome_publico: "Novo Nome" }),
      },
    );
    assertEquals(resBloqPerfilPatch.status, 200);
    assertEquals(await resBloqPerfilPatch.json(), []);

    // Worker R2 bloqueia PUT e DELETE com 403 CONTA_EXCLUSAO_AGENDADA
    const resPutBloqR2 = await fetch(
      `${urlWorkerLocal}${ROTA_ENVIAR_AVATAR_MIDIA_PERFIL}`,
      {
        method: "PUT",
        headers: { Authorization: `Bearer ${usuarioB.accessToken}` },
        body: criarBytesWebpMinimo(),
      },
    );
    assertEquals(resPutBloqR2.status, 403);
    assertEquals((await resPutBloqR2.json()).erro, CODIGO_ERRO_CONTA_EXCLUSAO_AGENDADA);

    const resDelBloqR2 = await fetch(`${urlWorkerLocal}${ROTA_REMOVER_MIDIA_PERFIL}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${usuarioB.accessToken}` },
    });
    assertEquals(resDelBloqR2.status, 403);
    assertEquals((await resDelBloqR2.json()).erro, CODIGO_ERRO_CONTA_EXCLUSAO_AGENDADA);

    // RLS Meus Alertas em interacoes_comunidade: apenas authenticated vê próprias linhas + confirmações em alertas próprios
    const listarInteracoesAutenticadas = async (jwt: string) => {
      const res = await fetch(
        `${supabaseUrl}${ROTA_LISTAR_INTERACOES_COMUNIDADE}?select=*`,
        {
          method: "GET",
          headers: {
            apikey: chavePublicavel,
            Authorization: `Bearer ${jwt}`,
            Accept: "application/json",
          },
        },
      );
      assertEquals(res.status, 200);
      return (await res.json()) as Array<{
        pico_id: string;
        autor_id_publico: string;
        autor_nome_publico: string;
        autor_avatar_url: string | null;
        tipo: string;
        alerta_alvo_uid: string | null;
        alerta_ativo: boolean | null;
      }>;
    };

    // Durante carência de B, A vê apenas encerramento de B em ALERTADEA00002, zero linhas sobre ALERTAEXCLUSB1 e +1 de C em ALERTACOMPART1
    const linhasAEmCarencia = await listarInteracoesAutenticadas(
      usuarioA.accessToken,
    );
    const deBEmA = linhasAEmCarencia.filter(
      (l) => l.autor_id_publico === usuarioB.autorIdPublico,
    );
    assertEquals(deBEmA.length, 1);
    assertEquals(deBEmA[0].tipo, "CONFIRMACAO_ALERTA");
    assertEquals(deBEmA[0].alerta_alvo_uid, "ALERTADEA00002");
    assertEquals(deBEmA[0].alerta_ativo, false);
    assertEquals(
      linhasAEmCarencia.some((l) => l.alerta_alvo_uid === "ALERTAEXCLUSB1"),
      false,
    );
    assertEquals(
      linhasAEmCarencia.some(
        (l) =>
          l.autor_id_publico === usuarioC.autorIdPublico &&
          l.alerta_alvo_uid === "ALERTACOMPART1",
      ),
      true,
    );

    // Publicador comunitário ODbL 1.0 (PEA-0037) contra o Postgres real durante carência de B
    const r2DinamicoFake = new PublicadorR2Fake();
    const estadoDinamico = criarEstadoOrquestradorVazio();
    const bucketDinamico = "aresta-dinamico";
    const chaveLicenca = ROTA_OBTER_LICENCA_DINAMICO.replace(/^\//, "");
    const chaveComBin = ROTA_OBTER_COMUNIDADE_PICO
      .replace("{pico_id}", PICO_ID_SMOKE)
      .replace(/^\//, "");
    const chaveComYaml = ROTA_OBTER_COMUNIDADE_PICO_YAML
      .replace("{pico_id}", PICO_ID_SMOKE)
      .replace(/^\//, "");

    const publicouLicenca = await garantirLicencaDinamicoPublicada({
      bucketDinamico,
      estadoOrq: estadoDinamico,
      publicadorR2: r2DinamicoFake,
    });
    assertEquals(publicouLicenca, true);
    assert(r2DinamicoFake.obterObjeto(bucketDinamico, chaveLicenca) !== undefined);

    const resComCarencia = await publicarComunidadePicosPendentes({
      supabaseUrl,
      chaveServiceRole: chaveSecreta,
      bucketDinamico,
      geradoEm: "2026-12-24T04:00:00.000Z",
      picosOficiais: new Set([PICO_ID_SMOKE]),
      estadoOrq: estadoDinamico,
      publicadorR2: r2DinamicoFake,
      guardaOrcamento: new GuardaOrcamentoExecucao(),
    });
    assertEquals(resComCarencia.picosPublicados, 1);
    assertEquals(resComCarencia.falhas, 0);
    await limparPicosComunidadeConfirmados({
      supabaseUrl,
      chaveServiceRole: chaveSecreta,
      picosConfirmados: resComCarencia.picosConfirmadosParaLimparFila,
    });

    const comCarenciaDec = decodificarComunidadePico(
      r2DinamicoFake.obterObjeto(bucketDinamico, chaveComBin)!.corpo,
    );
    assert(r2DinamicoFake.obterObjeto(bucketDinamico, chaveComYaml) !== undefined);
    const esc1Carencia = comCarenciaDec.escaladas.find(
      (e) => e.escalada_uid === "ESCALASMOKE001",
    )!;
    assertEquals(esc1Carencia.votos_grau.length, 0);
    assertEquals(esc1Carencia.comentarios.length, 0);
    assertEquals(
      esc1Carencia.alertas_ativos.map((a) => a.uid),
      ["ALERTADEA00001"],
    );
    assertEquals(esc1Carencia.alertas_ativos[0].confirmadores_uids, [
      usuarioA.autorIdPublico,
    ]);
    const esc2Carencia = comCarenciaDec.escaladas.find(
      (e) => e.escalada_uid === "ESCALASMOKE002",
    )!;
    assertEquals(esc2Carencia.alertas_ativos[0].uid, "ALERTACOMPART1");
    assertEquals(esc2Carencia.alertas_ativos[0].confirmadores_uids, [
      usuarioA.autorIdPublico,
      usuarioC.autorIdPublico,
    ]);

    // -------------------------------------------------------------------------
    // 5. B cancela exclusão -> trigger marca picos_comunidade_pendentes e comunidade restaura B
    // -------------------------------------------------------------------------
    const resCancelar = await fetch(
      `${supabaseUrl}${ROTA_CANCELAR_EXCLUSAO_MINHA_CONTA}`,
      {
        method: "POST",
        headers: headersUsuario(usuarioB.accessToken),
        body: "{}",
      },
    );
    assertEquals(resCancelar.status, 204);
    await resCancelar.body?.cancel();

    const linhasAAposCancelar = await listarInteracoesAutenticadas(
      usuarioA.accessToken,
    );
    assertEquals(
      linhasAAposCancelar.some(
        (l) =>
          l.autor_id_publico === usuarioA.autorIdPublico &&
          l.alerta_alvo_uid === "ALERTAEXCLUSB1",
      ),
      true,
    );
    assertEquals(
      linhasAAposCancelar.some(
        (l) =>
          l.autor_id_publico === usuarioB.autorIdPublico &&
          l.alerta_alvo_uid === "ALERTADEA00001" &&
          l.alerta_ativo === true,
      ),
      true,
    );
    // RLS Meus Alertas continua isolando voto/comentário/alerta próprio de B da leitura PostgREST de A
    assertEquals(
      linhasAAposCancelar.some(
        (l) =>
          l.autor_id_publico === usuarioB.autorIdPublico &&
          (l.tipo === "VOTO_GRAU" || l.tipo === "COMENTARIO" || l.tipo === "ALERTA_SEGURANCA"),
      ),
      false,
    );

    const resComRestaurado = await publicarComunidadePicosPendentes({
      supabaseUrl,
      chaveServiceRole: chaveSecreta,
      bucketDinamico,
      geradoEm: "2026-12-24T04:10:00.000Z",
      picosOficiais: new Set([PICO_ID_SMOKE]),
      estadoOrq: estadoDinamico,
      publicadorR2: r2DinamicoFake,
      guardaOrcamento: new GuardaOrcamentoExecucao(),
    });
    assertEquals(resComRestaurado.picosPublicados, 1);
    await limparPicosComunidadeConfirmados({
      supabaseUrl,
      chaveServiceRole: chaveSecreta,
      picosConfirmados: resComRestaurado.picosConfirmadosParaLimparFila,
    });
    const comRestauradoDec = decodificarComunidadePico(
      r2DinamicoFake.obterObjeto(bucketDinamico, chaveComBin)!.corpo,
    );
    const esc1Restaurado = comRestauradoDec.escaladas.find(
      (e) => e.escalada_uid === "ESCALASMOKE001",
    )!;
    assertEquals(esc1Restaurado.votos_grau.length, 1);
    assertEquals(esc1Restaurado.comentarios.length, 1);
    assert(
      esc1Restaurado.alertas_ativos.some((a) => a.uid === "ALERTAEXCLUSB1"),
    );
    const alertaA1Restaurado = esc1Restaurado.alertas_ativos.find(
      (a) => a.uid === "ALERTADEA00001",
    )!;
    assertEquals(alertaA1Restaurado.confirmadores_uids, [
      usuarioA.autorIdPublico,
      usuarioB.autorIdPublico,
    ]);

    // -------------------------------------------------------------------------
    // 6. Reagendar + vencer prazo + Edge Function (dry_run, erro R2 adia, purga final)
    // -------------------------------------------------------------------------
    const resReagendar = await fetch(
      `${supabaseUrl}${ROTA_AGENDAR_EXCLUSAO_MINHA_CONTA}`,
      {
        method: "POST",
        headers: headersUsuario(usuarioB.accessToken),
        body: "{}",
      },
    );
    assertEquals(resReagendar.status, 200);
    await resReagendar.body?.cancel();

    const resVencer = await fetch(
      `${supabaseUrl}${ROTA_CONSULTAR_PERFIS}?user_id=eq.${usuarioB.id}`,
      {
        method: "PATCH",
        headers: {
          apikey: chaveSecreta,
          Authorization: `Bearer ${chaveSecreta}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ exclusao_agendada_em: "2026-01-01T00:00:00Z" }),
      },
    );
    assertEquals(resVencer.status, 204);
    await resVencer.body?.cancel();

    const relatorSentryFn = new RelatorSentryFake();
    const relatorCronsFn = new RelatorSentryCronsFake();
    const manipuladorFn = criarManipuladorProcessarExclusoes({
      obterVariavelAmbiente: (chave) =>
        ({
          SUPABASE_URL: supabaseUrl,
          SUPABASE_SERVICE_ROLE_KEY: chaveSecreta,
          R2_PERFIL_ACCOUNT_ID: "conta-smoke-r2",
          R2_PERFIL_ACCESS_KEY_ID: "ak-smoke-r2",
          R2_PERFIL_SECRET_ACCESS_KEY: "sk-smoke-r2-secreta",
          RESEND_API_KEY: "re_chave_smoke_docker",
          SENTRY_DSN: "https://public@o1.ingest.sentry.io/99",
        })[chave],
      urlEndpointR2Perfil: urlS3R2Local,
      urlApiResend: urlResendLocal,
      relatorSentry: relatorSentryFn,
      relatorSentryCrons: relatorCronsFn,
    });

    // 6a. JWT legado rejeitado com 401; chave moderna sb_secret_* retorna 200 modo saude
    const resDryRunLegado = await manipuladorFn(
      new Request(`${supabaseUrl}${ROTA_PROCESSAR_EXCLUSOES_AGENDADAS}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${chaveLegadaServiceRole}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ dry_run: true }),
      }),
    );
    assertEquals(resDryRunLegado.status, 401);
    assertEquals((await resDryRunLegado.json()).erro, "nao_autorizado");

    const resDryRun = await manipuladorFn(
      new Request(`${supabaseUrl}${ROTA_PROCESSAR_EXCLUSOES_AGENDADAS}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${chaveSecreta}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ dry_run: true }),
      }),
    );
    assertEquals(resDryRun.status, 200);
    assertEquals((await resDryRun.json()).modo, "saude");

    // 6b. Falha simulada no R2 adia B sem purgar banco
    bucketR2.erroSimulado = new Error("Falha simulada R2 smoke");
    const resAdiado = await manipuladorFn(
      new Request(`${supabaseUrl}${ROTA_PROCESSAR_EXCLUSOES_AGENDADAS}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${chaveSecreta}` },
        body: "{}",
      }),
    );
    assertEquals(resAdiado.status, 200);
    const corpoAdiado = await resAdiado.json();
    assertEquals(corpoAdiado.adiadas_erro_r2, 1);
    assertEquals(corpoAdiado.purgadas, 0);
    bucketR2.erroSimulado = null;

    // 6c. Execução normal limpa R2 paginado, purga DB e envia e-mail em japonês
    relatorSentryFn.limpar();
    const resPurga = await manipuladorFn(
      new Request(`${supabaseUrl}${ROTA_PROCESSAR_EXCLUSOES_AGENDADAS}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${chaveSecreta}` },
        body: "{}",
      }),
    );
    assertEquals(resPurga.status, 200);
    const corpoPurga = await resPurga.json();
    assertEquals(corpoPurga.total_vencidas, 1);
    assertEquals(corpoPurga.purgadas, 1);
    assertEquals(corpoPurga.adiadas_erro_r2, 0);
    assertEquals(corpoPurga.emails_enviados, 1);
    assertEquals(corpoPurga.emails_com_falha, 0);

    // R2 esvaziado completamente
    assertEquals(
      (await bucketR2.list({ prefix: `${usuarioB.autorIdPublico}/` })).objects
        .length,
      0,
    );

    // Verifica banco pós-purga via chave secreta
    const resPerfisB = await fetch(
      `${supabaseUrl}${ROTA_CONSULTAR_PERFIS}?user_id=eq.${usuarioB.id}`,
      {
        headers: {
          apikey: chaveSecreta,
          Authorization: `Bearer ${chaveSecreta}`,
        },
      },
    );
    assertEquals(await resPerfisB.json(), []);

    const resCadenasB = await fetch(
      `${supabaseUrl}${ROTA_LISTAR_CADENAS}?user_id=eq.${usuarioB.id}`,
      {
        headers: {
          apikey: chaveSecreta,
          Authorization: `Bearer ${chaveSecreta}`,
        },
      },
    );
    assertEquals(await resCadenasB.json(), []);

    const resFilaFinal = await fetch(
      `${supabaseUrl}${ROTA_LISTAR_INTERACOES_COMUNIDADE}?select=*`,
      {
        headers: {
          apikey: chaveSecreta,
          Authorization: `Bearer ${chaveSecreta}`,
        },
      },
    );
    const filaFinal = (await resFilaFinal.json()) as Array<{
      autor_id_publico: string;
      autor_nome_publico: string;
      autor_avatar_url: string | null;
      tipo: string;
      alerta_alvo_uid: string | null;
      alerta_ativo: boolean | null;
    }>;

    // Zero contribuições de B e zero órfãs do alerta exclusivo de B
    assertEquals(
      filaFinal.some((l) => l.autor_id_publico === usuarioB.autorIdPublico),
      false,
    );
    assertEquals(
      filaFinal.some((l) => l.alerta_alvo_uid === "ALERTAEXCLUSB1"),
      false,
    );

    // Encerramento de B no alerta de A preservado sob sentinela neutro Sistema
    const resolucaoDesvinculada = filaFinal.find(
      (l) =>
        l.tipo === "CONFIRMACAO_ALERTA" &&
        l.alerta_alvo_uid === "ALERTADEA00002" &&
        l.alerta_ativo === false,
    );
    assert(resolucaoDesvinculada !== undefined);
    assertEquals(
      resolucaoDesvinculada.autor_id_publico,
      AUTOR_ID_SISTEMA_DESVINCULADO,
    );
    assertEquals(
      resolucaoDesvinculada.autor_nome_publico,
      AUTOR_NOME_SISTEMA_DESVINCULADO,
    );
    assertEquals(resolucaoDesvinculada.autor_avatar_url, null);

    // +1 de C no alerta compartilhado sobreviveu à purga de B
    assertEquals(
      filaFinal.some(
        (l) =>
          l.autor_id_publico === usuarioC.autorIdPublico &&
          l.alerta_alvo_uid === "ALERTACOMPART1",
      ),
      true,
    );

    // purgar_conta_agendada marcou picos_comunidade_pendentes; republicação remove 100% de B do R2
    const resComPosPurga = await publicarComunidadePicosPendentes({
      supabaseUrl,
      chaveServiceRole: chaveSecreta,
      bucketDinamico,
      geradoEm: "2026-12-24T04:20:00.000Z",
      picosOficiais: new Set([PICO_ID_SMOKE]),
      estadoOrq: estadoDinamico,
      publicadorR2: r2DinamicoFake,
      guardaOrcamento: new GuardaOrcamentoExecucao(),
    });
    assertEquals(resComPosPurga.picosPublicados, 1);
    await limparPicosComunidadeConfirmados({
      supabaseUrl,
      chaveServiceRole: chaveSecreta,
      picosConfirmados: resComPosPurga.picosConfirmadosParaLimparFila,
    });
    const comPosPurgaDec = decodificarComunidadePico(
      r2DinamicoFake.obterObjeto(bucketDinamico, chaveComBin)!.corpo,
    );
    const esc1PosPurga = comPosPurgaDec.escaladas.find(
      (e) => e.escalada_uid === "ESCALASMOKE001",
    )!;
    assertEquals(esc1PosPurga.votos_grau.length, 0);
    assertEquals(esc1PosPurga.comentarios.length, 0);
    assertEquals(
      esc1PosPurga.alertas_ativos.map((a) => a.uid),
      ["ALERTADEA00001"],
    );

    // E-mail localizado recebido pelo servidor Resend com Idempotency-Key e zero PII no Sentry
    assertEquals(emailsCapturados.length, 1);
    assertEquals(
      emailsCapturados[0].idempotencyKey,
      `exclusao-conta-${usuarioB.id}`,
    );
    assertEquals(emailsCapturados[0].corpo.from, REMETENTE_EMAIL_CONTA_ARESTA);
    assertEquals(emailsCapturados[0].corpo.reply_to, RESPONDER_PARA_EMAIL_ARESTA);
    assertEquals(emailsCapturados[0].corpo.to, [usuarioB.email]);
    assertStringIncludes(String(emailsCapturados[0].corpo.subject), "完全に削除");
    assertEquals(
      JSON.stringify(relatorSentryFn.eventos).includes(usuarioB.email),
      false,
    );

    // Cancelar exclusão após purga definitiva falha com HTTP 404 (PT404)
    const resCancelarPosPurga = await fetch(
      `${supabaseUrl}${ROTA_CANCELAR_EXCLUSAO_MINHA_CONTA}`,
      {
        method: "POST",
        headers: headersUsuario(usuarioB.accessToken),
        body: "{}",
      },
    );
    const corpoPosPurga = await resCancelarPosPurga.text();
    assertEquals(
      resCancelarPosPurga.status,
      404,
      `Esperava 404 PT404 pós-purga, recebeu ${resCancelarPosPurga.status}: ${corpoPosPurga}`,
    );
    assertStringIncludes(corpoPosPurga, "PT404");

    // -------------------------------------------------------------------------
    // 7. Data Lake Climático v2 (PEA-0040): RLS estrito, CHECK das 7 fontes,
    //    RPCs granulares, rejeição de lista vazia e backfill SQL no Postgres real
    // -------------------------------------------------------------------------
    // 7a. anon e authenticated bloqueados em estado_celulas_clima e pontos_calibracao_privados
    for (
      const rotaPrivada of [
        ROTA_ESTADO_CELULAS_CLIMA,
        ROTA_PONTOS_CALIBRACAO_PRIVADOS,
      ]
    ) {
      const resAnon = await fetch(`${supabaseUrl}${rotaPrivada}?select=*`, {
        headers: { apikey: chavePublicavel, Accept: "application/json" },
      });
      await resAnon.body?.cancel();
      assert(
        resAnon.status === 401 || resAnon.status === 403,
        `Esperava 401/403 para anon em ${rotaPrivada}, recebeu ${resAnon.status}`,
      );

      const resAuth = await fetch(`${supabaseUrl}${rotaPrivada}?select=*`, {
        headers: headersUsuario(usuarioA.accessToken),
      });
      await resAuth.body?.cancel();
      assert(
        resAuth.status === 401 || resAuth.status === 403,
        `Esperava 401/403 para authenticated em ${rotaPrivada}, recebeu ${resAuth.status}`,
      );
    }

    // 7b. anon e authenticated bloqueados nas RPCs upsert_estado_celulas_clima e limpar_celulas_orfas_clima
    // (PostgREST 12+ retorna 401/403 ou 404 PGRST202 quando o role não possui EXECUTE na função)
    const rpcsPrivadas: ReadonlyArray<{ rota: string; corpo: unknown }> = [
      { rota: ROTA_RPC_UPSERT_ESTADO_CELULAS, corpo: { p_linhas: [] } },
      {
        rota: ROTA_RPC_LIMPAR_CELULAS_ORFAS,
        corpo: { p_fonte_id: "open_meteo_gfs", p_celulas_validas: ["g0.125:0.000,0.000"] },
      },
    ];
    for (const { rota, corpo } of rpcsPrivadas) {
      const resRpcAnon = await fetch(`${supabaseUrl}${rota}`, {
        method: "POST",
        headers: { apikey: chavePublicavel, "Content-Type": "application/json" },
        body: JSON.stringify(corpo),
      });
      await resRpcAnon.body?.cancel();
      assert(
        resRpcAnon.status === 401 || resRpcAnon.status === 403 || resRpcAnon.status === 404,
        `Esperava 401/403/404 para anon em ${rota}, recebeu ${resRpcAnon.status}`,
      );

      const resRpcAuth = await fetch(`${supabaseUrl}${rota}`, {
        method: "POST",
        headers: {
          ...headersUsuario(usuarioA.accessToken),
          "Content-Type": "application/json",
        },
        body: JSON.stringify(corpo),
      });
      await resRpcAuth.body?.cancel();
      assert(
        resRpcAuth.status === 401 || resRpcAuth.status === 403 || resRpcAuth.status === 404,
        `Esperava 401/403/404 para authenticated em ${rota}, recebeu ${resRpcAuth.status}`,
      );
    }

    // 7c. service_role grava via upsert_estado_celulas_clima (com DISTINCT ON), lê e limpa órfãs
    const serieSmoke = {
      fonte_id: "open_meteo_gfs",
      nome_fonte: "NOAA GFS Seamless",
      coletado_em: "2026-12-26T12:00:00.000Z",
      rodada_modelo_utc: "",
      inicio_utc: "2026-12-26T12:00:00Z",
      passo_horas: 1,
      horizonte_horas: 1,
      resolucao_nativa_horas: 1,
      temp_c: [24.0],
    };
    const totalUpsert = await upsertEstadoCelulasSmoke(
      supabaseUrl,
      chaveSecreta,
      [
        {
          fonte_id: "open_meteo_gfs",
          celula_id: "g0.25:-19.250,-43.500",
          grade_graus: 0.25,
          latitude_celula: -19.25,
          longitude_celula: -43.5,
          altitude_modelo_m: 1050,
          rodada_modelo_utc: null,
          serie_120h: serieSmoke,
        },
        {
          fonte_id: "open_meteo_gfs",
          celula_id: "g0.25:-19.250,-43.500", // duplicata resolvida por DISTINCT ON
          grade_graus: 0.25,
          latitude_celula: -19.25,
          longitude_celula: -43.5,
          altitude_modelo_m: 1080,
          rodada_modelo_utc: null,
          serie_120h: serieSmoke,
        },
        {
          fonte_id: "open_meteo_gfs",
          celula_id: "g0.25:-20.000,-44.000", // órfã para limpeza
          grade_graus: 0.25,
          latitude_celula: -20.0,
          longitude_celula: -44.0,
          altitude_modelo_m: null,
          rodada_modelo_utc: null,
          serie_120h: serieSmoke,
        },
      ],
    );
    assertEquals(totalUpsert, 2);

    const celulasLidas = await lerEstadoCelulasSmoke(
      supabaseUrl,
      chaveSecreta,
    );
    assertEquals(
      celulasLidas.open_meteo_gfs["g0.25:-19.250,-43.500"].altitude_modelo_m,
      1080,
    );
    assertEquals(
      celulasLidas.open_meteo_gfs["g0.25:-20.000,-44.000"].altitude_modelo_m,
      null,
    );

    // CHECK rejeita weathernext_3 no Postgres real
    const resCheckWn = await executarSqlPsql(
      dbUrl,
      `INSERT INTO public.estado_celulas_clima (fonte_id, celula_id, grade_graus, latitude_celula, longitude_celula, serie_120h)
       VALUES ('weathernext_3', 'g0.1:-19.300,-43.600', 0.1, -19.3, -43.6, '{}'::jsonb);`,
    );
    assertEquals(resCheckWn.sucesso, false);

    // limpar_celulas_orfas_clima rejeita array vazio no Postgres real e remove apenas a órfã quando válido
    const resLimparVazio = await fetch(
      `${supabaseUrl}${ROTA_RPC_LIMPAR_CELULAS_ORFAS}`,
      {
        method: "POST",
        headers: {
          apikey: chaveSecreta,
          Authorization: `Bearer ${chaveSecreta}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          p_fonte_id: "open_meteo_gfs",
          p_celulas_validas: [],
        }),
      },
    );
    await resLimparVazio.body?.cancel();
    assert(resLimparVazio.status >= 400);

    const removidasOrfas = await limparCelulasOrfasSmoke(
      supabaseUrl,
      chaveSecreta,
      "open_meteo_gfs",
      ["g0.25:-19.250,-43.500"],
    );
    assertEquals(removidasOrfas, 1);

    // pontos_calibracao_privados legível apenas via service_role e corte definitivo do legado v1
    // (tabela buffer_historico_clima_diario e RPCs acumular/remover fisicamente removidas)
    const resInsCal = await executarSqlPsql(
      dbUrl,
      `INSERT INTO public.pontos_calibracao_privados (ponto_id, rotulo, tipo, uf, latitude, longitude, altitude_m, estacao_cemaden_id)
       VALUES ('smoke_cemaden_bh', 'Smoke BH', 'estacao_cemaden', 'MG', -19.85, -43.97, 850, 3064)
       ON CONFLICT (ponto_id) DO NOTHING;`,
    );
    assert(resInsCal.sucesso, `Falha ao inserir ponto de calibração smoke: ${resInsCal.stderr}`);
    const pontosCalLidos = await lerPontosCalibracaoPrivadosSupabase(
      supabaseUrl,
      chaveSecreta,
    );
    assert(pontosCalLidos.some((p) => p.ponto_id === "smoke_cemaden_bh"));

    const resBufferRemovido = await executarSqlPsql(
      dbUrl,
      "SELECT to_regclass('public.buffer_historico_clima_diario') IS NULL;",
    );
    assert(resBufferRemovido.sucesso);
    assertEquals(resBufferRemovido.stdout, "t");

    const resRpcsLegadasRemovidas = await executarSqlPsql(
      dbUrl,
      `SELECT count(*) FROM pg_proc
       WHERE pronamespace = 'public'::regnamespace
         AND proname IN (
           'acumular_buffer_historico_clima_diario',
           'remover_buffer_historico_clima_diario'
         );`,
    );
    assert(resRpcsLegadasRemovidas.sucesso);
    assertEquals(resRpcsLegadasRemovidas.stdout.trim(), "0");

    // 7d. Backfill SQL real v1 -> v2 no PostgreSQL (simula tabela v1 antes da migration de limpeza,
    //     valida paridade exata de celula_id com calcularCelulaGrade inclusive perto de zero,
    //     vitória do maior coletado_em, altitude_modelo_m = NULL, exclusão de weathernext_3,
    //     remoção de series_por_fonte em estado_picos, reset de cache_met_norway_por_pico
    //     e reaplica a migration de corte do legado v1 comprovando idempotência)
    const celGfsEsperada = gerarChaveCelula(0.125, -19.30, -43.55);
    assertEquals(
      celGfsEsperada,
      gerarChaveCelula(0.125, -19.31, -43.54),
    );
    const celMetZeroEsperada = gerarChaveCelula(0.09, -0.04, -0.04);
    assertEquals(celMetZeroEsperada, "g0.09:0.000,0.000");

    const resPrepBackfill = await executarSqlPsql(
      dbUrl,
      `TRUNCATE TABLE public.estado_celulas_clima;
       CREATE TABLE IF NOT EXISTS public.buffer_historico_clima_diario (
         data_utc TEXT PRIMARY KEY,
         picos_coordenadas JSONB NOT NULL DEFAULT '[]'::jsonb
       );
       INSERT INTO public.buffer_historico_clima_diario (data_utc, picos_coordenadas)
       VALUES (
         '2026-12-25',
         '[
           {"pico_id": "br_mg_a", "latitude": -19.30, "longitude": -43.55},
           {"pico_id": "br_mg_b", "latitude": -19.31, "longitude": -43.54},
           {"pico_id": "br_ap_zero", "latitude": -0.04, "longitude": -0.04}
         ]'::jsonb
       )
       ON CONFLICT (data_utc) DO UPDATE SET picos_coordenadas = EXCLUDED.picos_coordenadas;

       INSERT INTO public.estado_orquestrador_clima (chave, estado_picos, cache_met_norway_por_pico)
       VALUES (
         'principal',
         '{
           "br_mg_a": {
             "atualizado_em": "2026-12-26T06:00:00Z",
             "checksum_sha256_previsao_publicado": "chk-a",
             "series_por_fonte": {
               "open_meteo_gfs": {
                 "fonte_id": "open_meteo_gfs",
                 "nome_fonte": "NOAA GFS Seamless",
                 "coletado_em": "2026-12-26T06:00:00Z",
                 "rodada_modelo_utc": "",
                 "inicio_utc": "2026-12-26T06:00:00Z",
                 "passo_horas": 1,
                 "horizonte_horas": 1,
                 "resolucao_nativa_horas": 1,
                 "temp_c": [21.0]
               },
               "weathernext_3": {
                 "fonte_id": "weathernext_3",
                 "coletado_em": "2026-12-26T06:00:00Z",
                 "temp_c": [99.0]
               }
             }
           },
           "br_mg_b": {
             "atualizado_em": "2026-12-26T12:00:00Z",
             "checksum_sha256_previsao_publicado": "chk-b",
             "series_por_fonte": {
               "open_meteo_gfs": {
                 "fonte_id": "open_meteo_gfs",
                 "nome_fonte": "NOAA GFS Seamless",
                 "coletado_em": "2026-12-26T12:00:00Z",
                 "rodada_modelo_utc": "",
                 "inicio_utc": "2026-12-26T12:00:00Z",
                 "passo_horas": 1,
                 "horizonte_horas": 1,
                 "resolucao_nativa_horas": 1,
                 "temp_c": [26.5]
               }
             }
           },
           "br_ap_zero": {
             "atualizado_em": "2026-12-26T12:00:00Z",
             "checksum_sha256_previsao_publicado": "chk-z",
             "series_por_fonte": {
               "met_norway": {
                 "fonte_id": "met_norway",
                 "nome_fonte": "MET Norway Locationforecast",
                 "coletado_em": "2026-12-26T12:00:00Z",
                 "rodada_modelo_utc": "2026-12-26T11:30:00Z",
                 "inicio_utc": "2026-12-26T12:00:00Z",
                 "passo_horas": 1,
                 "horizonte_horas": 1,
                 "resolucao_nativa_horas": 1,
                 "temp_c": [30.0]
               }
             }
           }
         }'::jsonb,
         '{"br_mg_a": {"expires_em": "2026-12-26T15:00:00Z"}}'::jsonb
       )
       ON CONFLICT (chave) DO UPDATE SET
         estado_picos = EXCLUDED.estado_picos,
         cache_met_norway_por_pico = EXCLUDED.cache_met_norway_por_pico;`,
    );
    assert(
      resPrepBackfill.sucesso,
      `Falha ao preparar cenário de backfill PEA-0040: ${resPrepBackfill.stderr}`,
    );

    const caminhoMigracaoPea0040 = new URL(
      "../migrations/20261226000000_datalake_v2_estado_celulas_e_calibracao.sql",
      import.meta.url,
    ).pathname.replace(/^\/([A-Za-z]:)/, "$1");
    const sqlMigracaoPea0040 = await Deno.readTextFile(caminhoMigracaoPea0040);
    const resExecBackfill = await executarSqlPsql(dbUrl, sqlMigracaoPea0040);
    assert(
      resExecBackfill.sucesso,
      `Reexecução da migration PEA-0040 (backfill real) falhou: ${resExecBackfill.stderr}`,
    );

    const celulasPosBackfill = await lerEstadoCelulasSmoke(
      supabaseUrl,
      chaveSecreta,
    );
    // 1. Paridade exata de celula_id, vitória do maior coletado_em (26.5°C) e altitude_modelo_m = NULL
    const serieGfsBackfill = celulasPosBackfill.open_meteo_gfs?.[celGfsEsperada];
    assert(serieGfsBackfill, `Esperava célula ${celGfsEsperada} populada pelo backfill SQL`);
    assertEquals(serieGfsBackfill.altitude_modelo_m, null);
    assertEquals(serieGfsBackfill.coletado_em, "2026-12-26T12:00:00Z");
    assertEquals(serieGfsBackfill.temp_c, [26.5]);

    // 2. Coordenada negativa perto de zero (-0.04, -0.04) normalizada sem -0.000
    const serieMetZeroBackfill = celulasPosBackfill.met_norway?.[celMetZeroEsperada];
    assert(
      serieMetZeroBackfill,
      `Esperava célula ${celMetZeroEsperada} sem -0.000 no backfill SQL`,
    );
    assertEquals(serieMetZeroBackfill.altitude_modelo_m, null);
    assertEquals(serieMetZeroBackfill.temp_c, [30.0]);

    // 3. Exclusão de weathernext_3, remoção de series_por_fonte e reset de cache_met_norway_por_pico
    assertEquals(
      (celulasPosBackfill as Record<string, unknown>).weathernext_3,
      undefined,
    );
    const resPosOrq = await executarSqlPsql(
      dbUrl,
      `SELECT
         (estado_picos->'br_mg_a' ? 'series_por_fonte') AS tem_a,
         (estado_picos->'br_mg_b' ? 'series_por_fonte') AS tem_b,
         (estado_picos->'br_mg_a'->>'checksum_sha256_previsao_publicado') AS chk_a,
         cache_met_norway_por_pico::text AS cache_met
       FROM public.estado_orquestrador_clima
       WHERE chave = 'principal';`,
    );
    assert(resPosOrq.sucesso, `Falha ao inspecionar estado_orquestrador_clima pós-backfill: ${resPosOrq.stderr}`);
    assertEquals(resPosOrq.stdout.trim(), "f|f|chk-a|{}");

    // 4. Reexecuta migration de corte do legado v1 confirmando remoção idempotente da tabela
    const caminhoMigracaoCorteV1 = new URL(
      "../migrations/20261226120000_remover_buffer_historico_clima_diario_legado.sql",
      import.meta.url,
    ).pathname.replace(/^\/([A-Za-z]:)/, "$1");
    const sqlMigracaoCorteV1 = await Deno.readTextFile(caminhoMigracaoCorteV1);
    const resCorteV1 = await executarSqlPsql(dbUrl, sqlMigracaoCorteV1);
    assert(
      resCorteV1.sucesso,
      `Reexecução da migration de corte do legado v1 falhou: ${resCorteV1.stderr}`,
    );
    const resBufferPosCorte = await executarSqlPsql(
      dbUrl,
      "SELECT to_regclass('public.buffer_historico_clima_diario') IS NULL;",
    );
    assert(resBufferPosCorte.sucesso);
    assertEquals(resBufferPosCorte.stdout, "t");

    // -------------------------------------------------------------------------
    // 8. Validar migração SQL idempotente PMA-0057 (avatar_url + picos pendentes)
    // -------------------------------------------------------------------------
    const hashAvatarTeste = "a".repeat(64);
    const urlLegadaA =
      `https://serving.arestaclimb.com/perfil/${usuarioA.autorIdPublico}/avatar.webp?v=${hashAvatarTeste}`;
    const urlNovaEsperadaA =
      `https://perfil.arestaclimb.com/${usuarioA.autorIdPublico}/avatar.webp?v=${hashAvatarTeste}`;
    const urlExternaC = "https://lh3.googleusercontent.com/a/avatar-oauth-externo";

    const resPrepPma57 = await executarSqlPsql(
      dbUrl,
      `UPDATE public.perfis SET avatar_url = '${urlLegadaA}' WHERE user_id = '${usuarioA.id}';
       UPDATE public.perfis SET avatar_url = '${urlExternaC}' WHERE user_id = '${usuarioC.id}';
       INSERT INTO public.interacoes_comunidade (
         pico_id, autor_id_publico, autor_nome_publico, autor_avatar_url, escalada_uid, tipo, grau_sugerido
       ) VALUES
         ('br_mg_migracao_pma57_legado', '${usuarioA.autorIdPublico}', 'Escalador A', '${urlLegadaA}', 'ESCALAPMA57001', 'VOTO_GRAU', 6),
         ('br_mg_migracao_pma57_nulo', '${usuarioA.autorIdPublico}', 'Escalador A', NULL, 'ESCALAPMA57002', 'VOTO_GRAU', 7);
       UPDATE public.interacoes_comunidade
       SET autor_avatar_url = NULL
       WHERE pico_id = 'br_mg_migracao_pma57_nulo';
       DELETE FROM public.picos_comunidade_pendentes
       WHERE pico_id IN ('br_mg_migracao_pma57_legado', 'br_mg_migracao_pma57_nulo');`,
    );
    assert(
      resPrepPma57.sucesso,
      `Falha ao preparar cenário SQL PMA-0057: ${resPrepPma57.stderr}`,
    );

    const caminhoMigracaoPma57 = new URL(
      "../migrations/20261228170000_migrar_avatar_url_perfil_r2.sql",
      import.meta.url,
    ).pathname.replace(/^\/([A-Za-z]:)/, "$1");
    const sqlMigracaoPma57 = await Deno.readTextFile(caminhoMigracaoPma57);
    const resExecPma57 = await executarSqlPsql(dbUrl, sqlMigracaoPma57);
    assert(
      resExecPma57.sucesso,
      `Execução da migration PMA-0057 falhou: ${resExecPma57.stderr}`,
    );

    // Reexecução idempotente não deve falhar nem corromper URLs
    const resExecPma57Idempotente = await executarSqlPsql(dbUrl, sqlMigracaoPma57);
    assert(
      resExecPma57Idempotente.sucesso,
      `Reexecução idempotente da migration PMA-0057 falhou: ${resExecPma57Idempotente.stderr}`,
    );

    const resPerfisPosPma57 = await executarSqlPsql(
      dbUrl,
      `SELECT autor_id_publico || '|' || COALESCE(avatar_url, '')
       FROM public.perfis
       WHERE user_id IN ('${usuarioA.id}', '${usuarioC.id}')
       ORDER BY autor_id_publico;`,
    );
    assert(resPerfisPosPma57.sucesso);
    assertEquals(resPerfisPosPma57.stdout.split("\n"), [
      `${usuarioA.autorIdPublico}|${urlNovaEsperadaA}`,
      `${usuarioC.autorIdPublico}|${urlExternaC}`,
    ]);

    const resInteracaoPosPma57 = await executarSqlPsql(
      dbUrl,
      `SELECT autor_avatar_url
       FROM public.interacoes_comunidade
       WHERE pico_id = 'br_mg_migracao_pma57_legado';`,
    );
    assert(resInteracaoPosPma57.sucesso);
    assertEquals(resInteracaoPosPma57.stdout, urlNovaEsperadaA);

    const resPendentesPma57 = await executarSqlPsql(
      dbUrl,
      `SELECT pico_id
       FROM public.picos_comunidade_pendentes
       WHERE pico_id IN ('br_mg_migracao_pma57_legado', 'br_mg_migracao_pma57_nulo')
       ORDER BY pico_id;`,
    );
    assert(resPendentesPma57.sucesso);
    assertEquals(resPendentesPma57.stdout.split("\n"), [
      "br_mg_migracao_pma57_legado",
      "br_mg_migracao_pma57_nulo",
    ]);
  } finally {
    acWorker.abort();
    acS3R2.abort();
    acResend.abort();
    await Promise.all([servidorWorker.finished, servidorS3R2.finished, servidorResend.finished]);
  }
});
