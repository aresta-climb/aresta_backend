// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0
//
// Auditoria Executável de Segurança PostgreSQL / RLS / Storage (Presubmit Docker)
// 1. Security Advisor SQL sobre o catálogo real do PostgreSQL com 100% das migrations aplicadas.
// 2. Matriz Red-Team PostgREST (anon, usuarioA, usuarioB, membroEquipe) validando isolamento RLS.
// 3. Red-Team Supabase Storage validando bloqueio de listagem pública, escrita não autorizada e MIME proibido.

import { assert, assertEquals } from "@std/assert";
import { ROTA_TROCAR_TOKEN_AUTH } from "../../aresta_api/openapi/generated/ts/perfil.ts";

const ROTA_ADMIN_CRIAR_USUARIO = "/auth/v1/admin/users";

interface UsuarioAuditoria {
  id: string;
  email: string;
  accessToken: string;
}

function exigirEnv(nome: string): string {
  const valor = (Deno.env.get(nome) ?? "").trim();
  if (!valor) {
    throw new Error(`Variável de ambiente obrigatória ausente: ${nome}`);
  }
  return valor;
}

async function executarSql(
  dbUrl: string,
  sql: string,
): Promise<{ sucesso: boolean; stdout: string; stderr: string }> {
  const cmd = new Deno.Command("psql", {
    args: [dbUrl, "-v", "ON_ERROR_STOP=1", "-tA", "-c", sql],
    stdout: "piped",
    stderr: "piped",
  });
  const saida = await cmd.output();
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
  appMetadata?: Record<string, unknown>;
}): Promise<UsuarioAuditoria> {
  const resCriar = await fetch(`${opcoes.supabaseUrl}${ROTA_ADMIN_CRIAR_USUARIO}`, {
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
      ...(opcoes.appMetadata ? { app_metadata: opcoes.appMetadata } : {}),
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
      body: JSON.stringify({ email: opcoes.email, password: opcoes.senha }),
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
  };
}

async function removerUsuarioAdmin(
  supabaseUrl: string,
  chaveSecreta: string,
  userId: string,
): Promise<void> {
  const res = await fetch(`${supabaseUrl}${ROTA_ADMIN_CRIAR_USUARIO}/${userId}`, {
    method: "DELETE",
    headers: {
      apikey: chaveSecreta,
      Authorization: `Bearer ${chaveSecreta}`,
    },
  });
  await res.body?.cancel();
}

async function afirmarLeituraBloqueadaOuVazia(
  url: string,
  headers: Record<string, string>,
  contexto: string,
): Promise<void> {
  const res = await fetch(url, { method: "GET", headers });
  if (res.status === 401 || res.status === 403) {
    await res.body?.cancel();
    return;
  }
  const corpoTexto = await res.text();
  assertEquals(
    res.status,
    200,
    `${contexto}: esperado 401/403 ou 200 [], recebido HTTP ${res.status}: ${corpoTexto}`,
  );
  const dados = JSON.parse(corpoTexto);
  assertEquals(
    dados,
    [],
    `${contexto}: vazamento detectado — esperado [] mas retornou ${corpoTexto}`,
  );
}

Deno.test("auditoria_seguranca_postgres_docker: Security Advisor SQL valida RLS, SECURITY DEFINER, grants, pg_net e buckets Storage", async () => {
  const dbUrl = exigirEnv("SUPABASE_DB_URL");

  // 1. 100% das tabelas em public devem ter RLS habilitado
  const resSemRls = await executarSql(
    dbUrl,
    `SELECT tablename
     FROM pg_tables
     WHERE schemaname = 'public'
       AND rowsecurity = false
     ORDER BY tablename;`,
  );
  assert(resSemRls.sucesso, `Erro ao consultar pg_tables: ${resSemRls.stderr}`);
  assertEquals(
    resSemRls.stdout,
    "",
    `Tabelas em public sem RLS habilitado: ${resSemRls.stdout}`,
  );

  // 2. Toda função SECURITY DEFINER autoral em public/interno deve fixar search_path explícito
  const resSemSearchPath = await executarSql(
    dbUrl,
    `SELECT n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')'
     FROM pg_proc p
     JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname IN ('public', 'interno')
       AND p.prosecdef = true
       AND NOT EXISTS (
         SELECT 1 FROM pg_depend d
         WHERE d.objid = p.oid AND d.deptype = 'e'
       )
       AND NOT EXISTS (
         SELECT 1 FROM unnest(COALESCE(p.proconfig, ARRAY[]::text[])) cfg
         WHERE cfg LIKE 'search_path=%'
       )
     ORDER BY 1;`,
  );
  assert(resSemSearchPath.sucesso, `Erro ao consultar pg_proc: ${resSemSearchPath.stderr}`);
  assertEquals(
    resSemSearchPath.stdout,
    "",
    `Funções SECURITY DEFINER sem search_path fixo: ${resSemSearchPath.stdout}`,
  );

  // 3. Zero privilégios TRUNCATE, TRIGGER ou REFERENCES em tabelas de public para anon/authenticated
  const resGrantsPerigosos = await executarSql(
    dbUrl,
    `SELECT grantee || ':' || table_name || ':' || privilege_type
     FROM information_schema.role_table_grants
     WHERE table_schema = 'public'
       AND grantee IN ('anon', 'authenticated')
       AND privilege_type IN ('TRUNCATE', 'TRIGGER', 'REFERENCES')
     ORDER BY 1;`,
  );
  assert(resGrantsPerigosos.sucesso, `Erro ao consultar role_table_grants: ${resGrantsPerigosos.stderr}`);
  assertEquals(
    resGrantsPerigosos.stdout,
    "",
    `Privilégios residuais perigosos encontrados: ${resGrantsPerigosos.stdout}`,
  );

  // 4. Funções internas/triggers SECURITY DEFINER não podem conceder EXECUTE a anon/authenticated
  const resExecIndevido = await executarSql(
    dbUrl,
    `SELECT n.nspname || '.' || p.proname || ':' || r.rolname
     FROM pg_proc p
     JOIN pg_namespace n ON n.oid = p.pronamespace
     CROSS JOIN (VALUES ('anon'), ('authenticated')) AS r(rolname)
     WHERE n.nspname = 'public'
       AND p.proname IN (
         'limpar_auditoria_sessoes_antigas',
         'hidratar_avatar_interacoes_comunidade',
         'validar_contribuicao_unica_alerta'
       )
       AND has_function_privilege(r.rolname, p.oid, 'EXECUTE')
     ORDER BY 1;`,
  );
  assert(resExecIndevido.sucesso, `Erro ao auditar EXECUTE em funções internas: ${resExecIndevido.stderr}`);
  assertEquals(
    resExecIndevido.stdout,
    "",
    `Funções internas com EXECUTE liberado para anon/authenticated: ${resExecIndevido.stdout}`,
  );

  // 5. Extensão pg_net não pode residir no schema public
  const resPgNet = await executarSql(
    dbUrl,
    `SELECT n.nspname
     FROM pg_extension e
     JOIN pg_namespace n ON n.oid = e.extnamespace
     WHERE e.extname = 'pg_net';`,
  );
  assert(resPgNet.sucesso, `Erro ao consultar pg_extension: ${resPgNet.stderr}`);
  if (resPgNet.stdout !== "") {
    assert(
      resPgNet.stdout !== "public",
      "A extensão pg_net não pode estar instalada no schema public.",
    );
  }

  // 6. Bucket feedback_anexos sem listagem pública irrestrita e com limites de tamanho e MIME
  const resPoliticaListagem = await executarSql(
    dbUrl,
    `SELECT policyname
     FROM pg_policies
     WHERE schemaname = 'storage'
       AND tablename = 'objects'
       AND policyname = 'Leitura pública de anexos de feedback';`,
  );
  assert(resPoliticaListagem.sucesso);
  assertEquals(
    resPoliticaListagem.stdout,
    "",
    "Política de listagem pública irrestrita em feedback_anexos não deve existir.",
  );

  const resBucketFeedback = await executarSql(
    dbUrl,
    `SELECT file_size_limit::text || '|' || array_to_string(allowed_mime_types, ',')
     FROM storage.buckets
     WHERE id = 'feedback_anexos';`,
  );
  assert(resBucketFeedback.sucesso);
  const [limiteStr, mimesStr] = resBucketFeedback.stdout.split("|");
  assertEquals(limiteStr, "26214400");
  const mimes = (mimesStr ?? "").split(",");
  assert(mimes.includes("image/png"));
  assert(mimes.includes("image/webp"));
  assert(mimes.includes("image/jpeg"));
  assert(mimes.includes("application/octet-stream"));
  assert(!mimes.includes("text/html"));
  assert(!mimes.includes("image/svg+xml"));
});

Deno.test("auditoria_seguranca_postgres_docker: matriz Red-Team valida isolamento PostgREST e Storage entre anon, usuários comuns e equipe", async () => {
  const supabaseUrl = exigirEnv("SUPABASE_URL").replace(/\/+$/, "");
  const chavePublicavel = exigirEnv("SUPABASE_PUBLISHABLE_KEY");
  const chaveSecreta = exigirEnv("SUPABASE_SECRET_KEY");

  const sufixo = crypto.randomUUID().slice(0, 8);
  const branchA = `sugestao-sec-a-${sufixo}`;
  const branchB = `sugestao-sec-b-${sufixo}`;
  const codigoPreviaA = `PRVA${sufixo.slice(0, 6)}`;
  const codigoPreviaB = `PRVB${sufixo.slice(0, 6)}`;
  const feedbackDiagId = crypto.randomUUID();
  const processedId = crypto.randomUUID();
  const objetoPngPath = `auditoria-${sufixo}/teste.png`;

  const headersAnon = {
    apikey: chavePublicavel,
    Accept: "application/json",
  };
  const headersSecreta = {
    apikey: chaveSecreta,
    Authorization: `Bearer ${chaveSecreta}`,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  const headersUsuario = (jwt: string) => ({
    apikey: chavePublicavel,
    Authorization: `Bearer ${jwt}`,
    "Content-Type": "application/json",
    Accept: "application/json",
  });

  const usuarioA = await criarELogarUsuario({
    supabaseUrl,
    chavePublicavel,
    chaveSecreta,
    email: `sec.a.${sufixo}@arestaclimb.com`,
    senha: `SenhaSecA#${sufixo}`,
  });
  const usuarioB = await criarELogarUsuario({
    supabaseUrl,
    chavePublicavel,
    chaveSecreta,
    email: `sec.b.${sufixo}@arestaclimb.com`,
    senha: `SenhaSecB#${sufixo}`,
  });
  const membroEquipe = await criarELogarUsuario({
    supabaseUrl,
    chavePublicavel,
    chaveSecreta,
    email: `sec.equipe.${sufixo}@arestaclimb.com`,
    senha: `SenhaSecEq#${sufixo}`,
    appMetadata: { equipe_aresta: true },
  });

  try {
    // Semear registros reais via service_role
    const resSeedBranches = await fetch(`${supabaseUrl}/rest/v1/sugestoes_branches`, {
      method: "POST",
      headers: headersSecreta,
      body: JSON.stringify([
        {
          branch_name: branchA,
          author_id: usuarioA.id,
          author_email: usuarioA.email,
          author_name: "Autor A",
        },
        {
          branch_name: branchB,
          author_id: usuarioB.id,
          author_email: usuarioB.email,
          author_name: "Autor B",
        },
      ]),
    });
    assertEquals(resSeedBranches.status, 201, await resSeedBranches.clone().text());
    await resSeedBranches.body?.cancel();

    const resSeedPrevia = await fetch(`${supabaseUrl}/rest/v1/auditoria_sessoes_previa`, {
      method: "POST",
      headers: headersSecreta,
      body: JSON.stringify([
        {
          usuario_id: usuarioA.id,
          usuario_email: usuarioA.email,
          codigo: codigoPreviaA,
          url_previa: "https://previa.arestaclimb.com/a",
        },
        {
          usuario_id: usuarioB.id,
          usuario_email: usuarioB.email,
          codigo: codigoPreviaB,
          url_previa: "https://previa.arestaclimb.com/b",
        },
      ]),
    });
    assertEquals(resSeedPrevia.status, 201, await resSeedPrevia.clone().text());
    await resSeedPrevia.body?.cancel();

    const resSeedDiag = await fetch(`${supabaseUrl}/rest/v1/feedback_diagnosticos`, {
      method: "POST",
      headers: headersSecreta,
      body: JSON.stringify({
        id: feedbackDiagId,
        tipo_feedback: "app",
        device_model: "Pixel Auditoria",
      }),
    });
    assertEquals(resSeedDiag.status, 201, await resSeedDiag.clone().text());
    await resSeedDiag.body?.cancel();

    const resSeedProc = await fetch(`${supabaseUrl}/rest/v1/processed_feedbacks`, {
      method: "POST",
      headers: headersSecreta,
      body: JSON.stringify({ id: processedId }),
    });
    assertEquals(resSeedProc.status, 201, await resSeedProc.clone().text());
    await resSeedProc.body?.cancel();

    // 1. anon bloqueado em todas as tabelas restritas
    for (const tabela of [
      "sugestoes_branches",
      "auditoria_sessoes_previa",
      "feedback_diagnosticos",
      "processed_feedbacks",
    ]) {
      await afirmarLeituraBloqueadaOuVazia(
        `${supabaseUrl}/rest/v1/${tabela}?select=*`,
        headersAnon,
        `anon em ${tabela}`,
      );
    }

    // 2. Isolamento em sugestoes_branches: usuarioA vê apenas branchA e não altera/deleta branchB
    const resBranchesA = await fetch(
      `${supabaseUrl}/rest/v1/sugestoes_branches?branch_name=in.(${branchA},${branchB})`,
      { headers: headersUsuario(usuarioA.accessToken) },
    );
    assertEquals(resBranchesA.status, 200);
    const linhasBranchesA = (await resBranchesA.json()) as Array<{ branch_name: string }>;
    assertEquals(linhasBranchesA.map((l) => l.branch_name), [branchA]);

    const resPatchBranchB = await fetch(
      `${supabaseUrl}/rest/v1/sugestoes_branches?branch_name=eq.${branchB}`,
      {
        method: "PATCH",
        headers: { ...headersUsuario(usuarioA.accessToken), Prefer: "return=representation" },
        body: JSON.stringify({ status: "rejeitada" }),
      },
    );
    const textoPatchB = await resPatchBranchB.text();
    assert(
      resPatchBranchB.status === 401 ||
        resPatchBranchB.status === 403 ||
        (resPatchBranchB.status === 200 && textoPatchB === "[]"),
      `usuarioA não deveria alterar branchB: HTTP ${resPatchBranchB.status} ${textoPatchB}`,
    );

    // 3. Isolamento em auditoria_sessoes_previa: usuarioA vê apenas codigoPreviaA
    const resPreviaA = await fetch(
      `${supabaseUrl}/rest/v1/auditoria_sessoes_previa?codigo=in.(${codigoPreviaA},${codigoPreviaB})`,
      { headers: headersUsuario(usuarioA.accessToken) },
    );
    assertEquals(resPreviaA.status, 200);
    const linhasPreviaA = (await resPreviaA.json()) as Array<{ codigo: string }>;
    assertEquals(linhasPreviaA.map((l) => l.codigo), [codigoPreviaA]);

    // 4. feedback_diagnosticos: usuarioA bloqueado, membroEquipe autorizado
    await afirmarLeituraBloqueadaOuVazia(
      `${supabaseUrl}/rest/v1/feedback_diagnosticos?id=eq.${feedbackDiagId}`,
      headersUsuario(usuarioA.accessToken),
      "usuarioA em feedback_diagnosticos",
    );

    const resDiagEquipe = await fetch(
      `${supabaseUrl}/rest/v1/feedback_diagnosticos?id=eq.${feedbackDiagId}`,
      { headers: headersUsuario(membroEquipe.accessToken) },
    );
    assertEquals(resDiagEquipe.status, 200);
    const linhasDiagEquipe = (await resDiagEquipe.json()) as Array<{ id: string }>;
    assertEquals(linhasDiagEquipe.map((l) => l.id), [feedbackDiagId]);

    // 5. processed_feedbacks: invisível para usuarioA e membroEquipe
    await afirmarLeituraBloqueadaOuVazia(
      `${supabaseUrl}/rest/v1/processed_feedbacks?id=eq.${processedId}`,
      headersUsuario(usuarioA.accessToken),
      "usuarioA em processed_feedbacks",
    );
    await afirmarLeituraBloqueadaOuVazia(
      `${supabaseUrl}/rest/v1/processed_feedbacks?id=eq.${processedId}`,
      headersUsuario(membroEquipe.accessToken),
      "membroEquipe em processed_feedbacks",
    );

    // 6. RPC interna limpar_auditoria_sessoes_antigas bloqueada para anon e authenticated
    for (const [papel, hdrs] of [
      ["anon", { apikey: chavePublicavel, "Content-Type": "application/json" }],
      ["authenticated", headersUsuario(usuarioA.accessToken)],
    ] as const) {
      const resRpc = await fetch(
        `${supabaseUrl}/rest/v1/rpc/limpar_auditoria_sessoes_antigas`,
        { method: "POST", headers: hdrs, body: "{}" },
      );
      await resRpc.body?.cancel();
      assert(
        resRpc.status === 401 || resRpc.status === 403 || resRpc.status === 404,
        `Esperava 401/403/404 para ${papel} em limpar_auditoria_sessoes_antigas, recebeu ${resRpc.status}`,
      );
    }

    // 7. Red-Team Supabase Storage (feedback_anexos): MIME proibido, escrita bloqueada e sem listagem pública
    const bytesPngMinimo = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
    const resUploadPng = await fetch(
      `${supabaseUrl}/storage/v1/object/feedback_anexos/${objetoPngPath}`,
      {
        method: "POST",
        headers: {
          apikey: chaveSecreta,
          Authorization: `Bearer ${chaveSecreta}`,
          "Content-Type": "image/png",
        },
        body: bytesPngMinimo,
      },
    );
    assertEquals(resUploadPng.status, 200, await resUploadPng.clone().text());
    await resUploadPng.body?.cancel();

    // Upload de MIME proibido (text/html e image/svg+xml) rejeitado mesmo com service_role
    for (const [ext, mime, corpo] of [
      ["xss.html", "text/html", "<script>alert(1)</script>"],
      ["xss.svg", "image/svg+xml", "<svg onload='alert(1)'/>"],
    ] as const) {
      const resMimeProibido = await fetch(
        `${supabaseUrl}/storage/v1/object/feedback_anexos/auditoria-${sufixo}/${ext}`,
        {
          method: "POST",
          headers: {
            apikey: chaveSecreta,
            Authorization: `Bearer ${chaveSecreta}`,
            "Content-Type": mime,
          },
          body: corpo,
        },
      );
      await resMimeProibido.body?.cancel();
      assert(
        resMimeProibido.status >= 400 && resMimeProibido.status < 500,
        `Esperava 4xx ao enviar ${mime} para feedback_anexos, recebeu ${resMimeProibido.status}`,
      );
    }

    // Escrita não autorizada como anon e usuarioA rejeitada
    for (const [papel, hdrs] of [
      ["anon", { apikey: chavePublicavel, "Content-Type": "image/png" }],
      [
        "usuarioA",
        {
          apikey: chavePublicavel,
          Authorization: `Bearer ${usuarioA.accessToken}`,
          "Content-Type": "image/png",
        },
      ],
    ] as const) {
      const resEscrita = await fetch(
        `${supabaseUrl}/storage/v1/object/feedback_anexos/auditoria-${sufixo}/indevido-${papel}.png`,
        { method: "POST", headers: hdrs, body: bytesPngMinimo },
      );
      await resEscrita.body?.cancel();
      assert(
        resEscrita.status >= 400 && resEscrita.status < 500,
        `Escrita de ${papel} em feedback_anexos deveria falhar com 4xx, recebeu ${resEscrita.status}`,
      );
    }

    // Listagem pública via anon bloqueada ou vazia (não enumera o objeto enviado)
    const resListaAnon = await fetch(
      `${supabaseUrl}/storage/v1/object/list/feedback_anexos`,
      {
        method: "POST",
        headers: { apikey: chavePublicavel, "Content-Type": "application/json" },
        body: JSON.stringify({ prefix: `auditoria-${sufixo}` }),
      },
    );
    if (resListaAnon.status === 200) {
      const itens = (await resListaAnon.json()) as unknown[];
      assertEquals(itens, [], "Listagem anônima de feedback_anexos não deve expor objetos.");
    } else {
      await resListaAnon.body?.cancel();
      assert(resListaAnon.status === 400 || resListaAnon.status === 401 || resListaAnon.status === 403);
    }
  } finally {
    await fetch(`${supabaseUrl}/storage/v1/object/feedback_anexos/${objetoPngPath}`, {
      method: "DELETE",
      headers: { apikey: chaveSecreta, Authorization: `Bearer ${chaveSecreta}` },
    }).then((r) => r.body?.cancel()).catch(() => {});

    for (const filtro of [
      `/rest/v1/sugestoes_branches?branch_name=in.(${branchA},${branchB})`,
      `/rest/v1/auditoria_sessoes_previa?codigo=in.(${codigoPreviaA},${codigoPreviaB})`,
      `/rest/v1/feedback_diagnosticos?id=eq.${feedbackDiagId}`,
      `/rest/v1/processed_feedbacks?id=eq.${processedId}`,
    ]) {
      await fetch(`${supabaseUrl}${filtro}`, {
        method: "DELETE",
        headers: headersSecreta,
      }).then((r) => r.body?.cancel()).catch(() => {});
    }

    await removerUsuarioAdmin(supabaseUrl, chaveSecreta, usuarioA.id);
    await removerUsuarioAdmin(supabaseUrl, chaveSecreta, usuarioB.id);
    await removerUsuarioAdmin(supabaseUrl, chaveSecreta, membroEquipe.id);
  }
});
