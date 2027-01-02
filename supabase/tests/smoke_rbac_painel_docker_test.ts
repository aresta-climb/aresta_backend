// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0
//
// Smoke Test End-to-End (Presubmit Docker — PEA-0044 Fatia 1)
// Valida contra PostgreSQL + PostgREST + GoTrue reais (`supabase start`):
// 1. Bloqueio RLS para `anon` e `authenticated` em `papeis_painel`, `autores_croquis_painel`,
//    `auditoria_painel_acesso` e nas 4 RPCs `service_role`.
// 2. Fluxo completo de pré-cadastro -> primeiro login confirmado -> auditoria -> gestão de contas.
// 3. Proteção contra account takeover pós-exclusão (`ON DELETE SET NULL` -> trigger `ativo=false`,
//    `ja_vinculado=true`) e negação quando `perfis.exclusao_agendada_em IS NOT NULL`.
// 4. Re-convite com novo e-mail após revogação sem colisão `23505`.
// 5. Proteção anti-lockout (`ULTIMO_ADMIN_ATIVO`) exigindo `>= 1` admin ativo com `user_id IS NOT NULL`.
// 6. Snapshot `obter_snapshot_saude_banco_painel()`.

import { assert, assertEquals } from "@std/assert";
import { ROTA_TROCAR_TOKEN_AUTH } from "../../aresta_api/openapi/generated/ts/perfil.ts";

const ROTA_TESTE_USUARIOS_ADMIN_GOTRUE = "/auth/v1/admin/users";

function exigirEnv(nome: string): string {
  const valor = (Deno.env.get(nome) ?? "").trim();
  if (!valor) {
    throw new Error(
      `Variável de ambiente obrigatória ausente para o smoke test RBAC Docker: ${nome}.`,
    );
  }
  return valor;
}

async function criarUsuarioAuth(opcoes: {
  supabaseUrl: string;
  chavePublicavel: string;
  chaveSecreta: string;
  email: string;
  senha: string;
  emailConfirmado: boolean;
}): Promise<{ id: string; email: string; accessToken: string }> {
  const resCriar = await fetch(
    `${opcoes.supabaseUrl}${ROTA_TESTE_USUARIOS_ADMIN_GOTRUE}`,
    {
      method: "POST",
      headers: {
        apikey: opcoes.chaveSecreta,
        Authorization: `Bearer ${opcoes.chaveSecreta}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: opcoes.email,
        password: opcoes.senha,
        email_confirm: opcoes.emailConfirmado,
      }),
    },
  );
  assertEquals(
    resCriar.status,
    200,
    `Falha ao criar usuário de teste (${opcoes.email}): ${await resCriar.clone().text()}`,
  );
  const criado = (await resCriar.json()) as { id: string; email: string };

  let accessToken = "";
  if (opcoes.emailConfirmado) {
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
    accessToken = sessao.access_token;
  }

  return { id: criado.id, email: criado.email, accessToken };
}

async function deletarUsuarioAuth(
  supabaseUrl: string,
  chaveSecreta: string,
  userId: string,
): Promise<void> {
  const res = await fetch(
    `${supabaseUrl}${ROTA_TESTE_USUARIOS_ADMIN_GOTRUE}/${userId}`,
    {
      method: "DELETE",
      headers: {
        apikey: chaveSecreta,
        Authorization: `Bearer ${chaveSecreta}`,
      },
    },
  );
  await res.body?.cancel();
  assertEquals(res.status, 200, `Falha ao deletar auth.users/${userId}`);
}

async function chamarRpc(
  supabaseUrl: string,
  chaveApi: string,
  tokenBearer: string,
  nomeRpc: string,
  payload: Record<string, unknown>,
): Promise<{ status: number; corpo: unknown }> {
  const res = await fetch(`${supabaseUrl}/rest/v1/rpc/${nomeRpc}`, {
    method: "POST",
    headers: {
      apikey: chaveApi,
      Authorization: `Bearer ${tokenBearer}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const texto = await res.text();
  let corpo: unknown = texto;
  try {
    corpo = texto ? JSON.parse(texto) : null;
  } catch {
    // Mantém texto bruto em erro não-JSON
  }
  return { status: res.status, corpo };
}

Deno.test("smoke_rbac_painel_docker: valida RLS, trigger pós-exclusão, carência, re-convite, guarda 409 e snapshot de saúde em Postgres real", async () => {
  const supabaseUrl = exigirEnv("SUPABASE_URL").replace(/\/+$/, "");
  const chavePublicavel = exigirEnv("SUPABASE_PUBLISHABLE_KEY");
  const chaveSecreta = exigirEnv("SUPABASE_SECRET_KEY");
  const sufixo = crypto.randomUUID().slice(0, 8);

  const admin1 = await criarUsuarioAuth({
    supabaseUrl,
    chavePublicavel,
    chaveSecreta,
    email: `admin-painel-${sufixo}@arestaclimb.test`,
    senha: `SenhaForte!${sufixo}1`,
    emailConfirmado: true,
  });
  const dev1 = await criarUsuarioAuth({
    supabaseUrl,
    chavePublicavel,
    chaveSecreta,
    email: `dev-painel-${sufixo}@arestaclimb.test`,
    senha: `SenhaForte!${sufixo}2`,
    emailConfirmado: true,
  });
  const usuarioExcluido = await criarUsuarioAuth({
    supabaseUrl,
    chavePublicavel,
    chaveSecreta,
    email: `reciclado-${sufixo}@arestaclimb.test`,
    senha: `SenhaForte!${sufixo}3`,
    emailConfirmado: true,
  });

  // 1. anon e authenticated DEVEM ser bloqueados nas 3 tabelas e nas RPCs
  for (const tabela of ["papeis_painel", "autores_croquis_painel", "auditoria_painel_acesso"]) {
    const resAnon = await fetch(`${supabaseUrl}/rest/v1/${tabela}?select=*`, {
      headers: { apikey: chavePublicavel, Authorization: `Bearer ${chavePublicavel}` },
    });
    await resAnon.body?.cancel();
    assert(
      resAnon.status === 401 || resAnon.status === 403,
      `anon deveria ser bloqueado em ${tabela}, recebeu ${resAnon.status}`,
    );

    const resAuth = await fetch(`${supabaseUrl}/rest/v1/${tabela}?select=*`, {
      headers: { apikey: chavePublicavel, Authorization: `Bearer ${admin1.accessToken}` },
    });
    await resAuth.body?.cancel();
    assert(
      resAuth.status === 401 || resAuth.status === 403,
      `authenticated deveria ser bloqueado em ${tabela}, recebeu ${resAuth.status}`,
    );
  }

  const rpcNegadaAuth = await chamarRpc(
    supabaseUrl,
    chavePublicavel,
    admin1.accessToken,
    "obter_snapshot_saude_banco_painel",
    {},
  );
  assert(
    rpcNegadaAuth.status === 401 || rpcNegadaAuth.status === 403,
    `authenticated não pode executar obter_snapshot_saude_banco_painel (${rpcNegadaAuth.status})`,
  );

  // 2. Pré-cadastro de admin1 + tentativa sem e-mail confirmado (fail-closed) + primeiro login confirmado
  const resCriarAdmin = await chamarRpc(
    supabaseUrl,
    chaveSecreta,
    chaveSecreta,
    "salvar_conta_painel",
    {
      p_ator_user_id: admin1.id,
      p_email: admin1.email.toUpperCase(),
      p_papel: "admin",
      p_croquis_permitidos: [],
      p_ativo: true,
    },
  );
  assertEquals(resCriarAdmin.status, 200);
  const contaAdmin = resCriarAdmin.corpo as { id: string; user_id: string | null };
  assertEquals(contaAdmin.user_id, null);

  const sessaoNaoConfirmada = await chamarRpc(
    supabaseUrl,
    chaveSecreta,
    chaveSecreta,
    "resolver_sessao_painel",
    {
      p_user_id: admin1.id,
      p_email: admin1.email,
      p_email_confirmado: false,
    },
  );
  assertEquals(sessaoNaoConfirmada.status, 200);
  assertEquals((sessaoNaoConfirmada.corpo as { autorizado: boolean }).autorizado, false);

  const sessaoConfirmada = await chamarRpc(
    supabaseUrl,
    chaveSecreta,
    chaveSecreta,
    "resolver_sessao_painel",
    {
      p_user_id: admin1.id,
      p_email: admin1.email,
      p_email_confirmado: true,
    },
  );
  assertEquals(sessaoConfirmada.status, 200);
  assertEquals((sessaoConfirmada.corpo as { autorizado: boolean; papel: string }).autorizado, true);
  assertEquals((sessaoConfirmada.corpo as { papel: string }).papel, "admin");

  // 3. Pré-cadastro de admin2 com e-mail errado (user_id NULL) NÃO libera revogação do único admin vinculado
  const resAdminErroDigitacao = await chamarRpc(
    supabaseUrl,
    chaveSecreta,
    chaveSecreta,
    "salvar_conta_painel",
    {
      p_ator_user_id: admin1.id,
      p_email: `admin-errado-${sufixo}@arestaclimb.test`,
      p_papel: "admin",
      p_croquis_permitidos: [],
      p_ativo: true,
    },
  );
  assertEquals(resAdminErroDigitacao.status, 200);
  const contaAdminNaoVinculado = resAdminErroDigitacao.corpo as { id: string };

  const resLockout = await chamarRpc(
    supabaseUrl,
    chaveSecreta,
    chaveSecreta,
    "revogar_conta_painel",
    {
      p_ator_user_id: admin1.id,
      p_conta_id: contaAdmin.id,
    },
  );
  assertEquals(resLockout.status, 400);
  assert(
    JSON.stringify(resLockout.corpo).includes("ULTIMO_ADMIN_ATIVO"),
    `Esperado ULTIMO_ADMIN_ATIVO, recebido: ${JSON.stringify(resLockout.corpo)}`,
  );

  // Mas revogar o pré-cadastro admin ainda sem user_id DEVE funcionar
  const resRevogarPreCadastro = await chamarRpc(
    supabaseUrl,
    chaveSecreta,
    chaveSecreta,
    "revogar_conta_painel",
    {
      p_ator_user_id: admin1.id,
      p_conta_id: contaAdminNaoVinculado.id,
    },
  );
  assertEquals(resRevogarPreCadastro.status, 200);

  // 3b. Admin fundador protegido (`protegido = true`): vincula no primeiro login, mas bloqueia
  // revogação, rebaixamento, desativação de `protegido` e DELETE direto mesmo com outro admin ativo
  const adminProtegidoAuth = await criarUsuarioAuth({
    supabaseUrl,
    chavePublicavel,
    chaveSecreta,
    email: `admin-protegido-${sufixo}@arestaclimb.test`,
    senha: `SenhaForte!${sufixo}9`,
    emailConfirmado: true,
  });
  const resCriarProtegido = await chamarRpc(
    supabaseUrl,
    chaveSecreta,
    chaveSecreta,
    "salvar_conta_painel",
    {
      p_ator_user_id: admin1.id,
      p_email: adminProtegidoAuth.email,
      p_papel: "admin",
      p_croquis_permitidos: [],
      p_ativo: true,
    },
  );
  assertEquals(resCriarProtegido.status, 200);
  const contaProtegida = resCriarProtegido.corpo as { id: string; protegido: boolean };
  assertEquals(contaProtegida.protegido, false);

  const resMarcarProtegido = await fetch(
    `${supabaseUrl}/rest/v1/papeis_painel?id=eq.${contaProtegida.id}`,
    {
      method: "PATCH",
      headers: {
        apikey: chaveSecreta,
        Authorization: `Bearer ${chaveSecreta}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ protegido: true }),
    },
  );
  await resMarcarProtegido.body?.cancel();
  assert(
    resMarcarProtegido.status === 200 || resMarcarProtegido.status === 204,
    `Falha ao marcar admin como protegido (${resMarcarProtegido.status})`,
  );

  // Primeiro login confirmado de admin protegido pré-cadastrado DEVE vincular user_id normalmente
  const sessaoProtegido = await chamarRpc(
    supabaseUrl,
    chaveSecreta,
    chaveSecreta,
    "resolver_sessao_painel",
    {
      p_user_id: adminProtegidoAuth.id,
      p_email: adminProtegidoAuth.email,
      p_email_confirmado: true,
    },
  );
  assertEquals(sessaoProtegido.status, 200);
  assertEquals((sessaoProtegido.corpo as { autorizado: boolean; papel: string }).autorizado, true);
  assertEquals((sessaoProtegido.corpo as { papel: string }).papel, "admin");

  // Mesmo havendo 2 admins ativos vinculados (admin1 + adminProtegido), revogar/rebaixar/deletar falha com ADMIN_PROTEGIDO
  const resRevogarProtegido = await chamarRpc(
    supabaseUrl,
    chaveSecreta,
    chaveSecreta,
    "revogar_conta_painel",
    {
      p_ator_user_id: admin1.id,
      p_conta_id: contaProtegida.id,
    },
  );
  assertEquals(resRevogarProtegido.status, 400);
  assert(
    JSON.stringify(resRevogarProtegido.corpo).includes("ADMIN_PROTEGIDO"),
    `Esperado ADMIN_PROTEGIDO em revogar_conta_painel, recebido: ${JSON.stringify(resRevogarProtegido.corpo)}`,
  );

  const resRebaixarProtegido = await chamarRpc(
    supabaseUrl,
    chaveSecreta,
    chaveSecreta,
    "salvar_conta_painel",
    {
      p_ator_user_id: admin1.id,
      p_email: adminProtegidoAuth.email,
      p_papel: "dev",
      p_croquis_permitidos: [],
      p_ativo: true,
    },
  );
  assertEquals(resRebaixarProtegido.status, 400);
  assert(
    JSON.stringify(resRebaixarProtegido.corpo).includes("ADMIN_PROTEGIDO"),
    `Esperado ADMIN_PROTEGIDO em salvar_conta_painel, recebido: ${JSON.stringify(resRebaixarProtegido.corpo)}`,
  );

  const resDesproteger = await fetch(
    `${supabaseUrl}/rest/v1/papeis_painel?id=eq.${contaProtegida.id}`,
    {
      method: "PATCH",
      headers: {
        apikey: chaveSecreta,
        Authorization: `Bearer ${chaveSecreta}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ protegido: false }),
    },
  );
  const textoDesproteger = await resDesproteger.text();
  assertEquals(resDesproteger.status, 400);
  assert(
    textoDesproteger.includes("ADMIN_PROTEGIDO"),
    `Esperado ADMIN_PROTEGIDO ao remover flag protegido, recebido: ${textoDesproteger}`,
  );

  const resDeleteProtegido = await fetch(
    `${supabaseUrl}/rest/v1/papeis_painel?id=eq.${contaProtegida.id}`,
    {
      method: "DELETE",
      headers: {
        apikey: chaveSecreta,
        Authorization: `Bearer ${chaveSecreta}`,
      },
    },
  );
  const textoDeleteProtegido = await resDeleteProtegido.text();
  assertEquals(resDeleteProtegido.status, 400);
  assert(
    textoDeleteProtegido.includes("ADMIN_PROTEGIDO"),
    `Esperado ADMIN_PROTEGIDO em DELETE direto, recebido: ${textoDeleteProtegido}`,
  );

  // Salvar mantendo papel admin e ativo=true retorna protegido=true normalmente
  const resSalvarProtegidoOk = await chamarRpc(
    supabaseUrl,
    chaveSecreta,
    chaveSecreta,
    "salvar_conta_painel",
    {
      p_ator_user_id: admin1.id,
      p_email: adminProtegidoAuth.email,
      p_papel: "admin",
      p_croquis_permitidos: [],
      p_ativo: true,
    },
  );
  assertEquals(resSalvarProtegidoOk.status, 200);
  assertEquals((resSalvarProtegidoOk.corpo as { protegido: boolean }).protegido, true);

  // 4. Revogação + novo pré-cadastro com novo e-mail para o mesmo user_id (sem colisão 23505)
  const resDev1 = await chamarRpc(
    supabaseUrl,
    chaveSecreta,
    chaveSecreta,
    "salvar_conta_painel",
    {
      p_ator_user_id: admin1.id,
      p_email: dev1.email,
      p_papel: "autor_croqui",
      p_croquis_permitidos: ["br_mg_cipo", "br_mg_cipo", "  "],
      p_ativo: true,
    },
  );
  assertEquals(resDev1.status, 200);
  const contaDev1 = resDev1.corpo as { id: string; croquis_permitidos: string[] };
  assertEquals(contaDev1.croquis_permitidos, ["br_mg_cipo"]);

  const sessaoDev1 = await chamarRpc(
    supabaseUrl,
    chaveSecreta,
    chaveSecreta,
    "resolver_sessao_painel",
    { p_user_id: dev1.id, p_email: dev1.email, p_email_confirmado: true },
  );
  assertEquals((sessaoDev1.corpo as { croquis_permitidos: string[] }).croquis_permitidos, ["br_mg_cipo"]);

  const resRevogarDev1 = await chamarRpc(
    supabaseUrl,
    chaveSecreta,
    chaveSecreta,
    "revogar_conta_painel",
    { p_ator_user_id: admin1.id, p_conta_id: contaDev1.id },
  );
  assertEquals(resRevogarDev1.status, 200);

  const novoEmailDev = `dev-novo-${sufixo}@arestaclimb.test`;
  const resNovoConvite = await chamarRpc(
    supabaseUrl,
    chaveSecreta,
    chaveSecreta,
    "salvar_conta_painel",
    {
      p_ator_user_id: admin1.id,
      p_email: novoEmailDev,
      p_papel: "dev",
      p_croquis_permitidos: [],
      p_ativo: true,
    },
  );
  assertEquals(resNovoConvite.status, 200);

  const sessaoDevReconvidado = await chamarRpc(
    supabaseUrl,
    chaveSecreta,
    chaveSecreta,
    "resolver_sessao_painel",
    { p_user_id: dev1.id, p_email: novoEmailDev, p_email_confirmado: true },
  );
  assertEquals(sessaoDevReconvidado.status, 200);
  assertEquals((sessaoDevReconvidado.corpo as { autorizado: boolean; papel: string }).autorizado, true);
  assertEquals((sessaoDevReconvidado.corpo as { papel: string }).papel, "dev");

  // Reativar o e-mail antigo do mesmo user_id (agora ativo no novo e-mail) DEVE retornar USUARIO_JA_POSSUI_CONTA_ATIVA
  const resReativarConflito = await chamarRpc(
    supabaseUrl,
    chaveSecreta,
    chaveSecreta,
    "salvar_conta_painel",
    {
      p_ator_user_id: admin1.id,
      p_email: dev1.email,
      p_papel: "dev",
      p_croquis_permitidos: [],
      p_ativo: true,
    },
  );
  assertEquals(resReativarConflito.status, 400);
  assert(
    JSON.stringify(resReativarConflito.corpo).includes("USUARIO_JA_POSSUI_CONTA_ATIVA"),
    `Esperado USUARIO_JA_POSSUI_CONTA_ATIVA, recebido: ${JSON.stringify(resReativarConflito.corpo)}`,
  );

  // 5. Proteção anti-account-takeover pós-exclusão em auth.users (ON DELETE SET NULL -> trigger ativo=false)
  await chamarRpc(
    supabaseUrl,
    chaveSecreta,
    chaveSecreta,
    "salvar_conta_painel",
    {
      p_ator_user_id: admin1.id,
      p_email: usuarioExcluido.email,
      p_papel: "dev",
      p_croquis_permitidos: [],
      p_ativo: true,
    },
  );
  const sessaoAntesExclusao = await chamarRpc(
    supabaseUrl,
    chaveSecreta,
    chaveSecreta,
    "resolver_sessao_painel",
    {
      p_user_id: usuarioExcluido.id,
      p_email: usuarioExcluido.email,
      p_email_confirmado: true,
    },
  );
  assertEquals((sessaoAntesExclusao.corpo as { autorizado: boolean }).autorizado, true);

  await deletarUsuarioAuth(supabaseUrl, chaveSecreta, usuarioExcluido.id);

  // Novo usuário com o mesmo e-mail reciclado NÃO pode herdar o papel automaticamente
  const novoTitularReciclado = await criarUsuarioAuth({
    supabaseUrl,
    chavePublicavel,
    chaveSecreta,
    email: usuarioExcluido.email,
    senha: `SenhaForte!${sufixo}4`,
    emailConfirmado: true,
  });
  const sessaoReciclada = await chamarRpc(
    supabaseUrl,
    chaveSecreta,
    chaveSecreta,
    "resolver_sessao_painel",
    {
      p_user_id: novoTitularReciclado.id,
      p_email: novoTitularReciclado.email,
      p_email_confirmado: true,
    },
  );
  assertEquals(sessaoReciclada.status, 200);
  assertEquals((sessaoReciclada.corpo as { autorizado: boolean }).autorizado, false);

  // Re-provisionamento explícito por admin libera novamente o primeiro login confirmado
  const resReprovisionar = await chamarRpc(
    supabaseUrl,
    chaveSecreta,
    chaveSecreta,
    "salvar_conta_painel",
    {
      p_ator_user_id: admin1.id,
      p_email: novoTitularReciclado.email,
      p_papel: "dev",
      p_croquis_permitidos: [],
      p_ativo: true,
    },
  );
  assertEquals(resReprovisionar.status, 200);
  const sessaoAposReprovisionar = await chamarRpc(
    supabaseUrl,
    chaveSecreta,
    chaveSecreta,
    "resolver_sessao_painel",
    {
      p_user_id: novoTitularReciclado.id,
      p_email: novoTitularReciclado.email,
      p_email_confirmado: true,
    },
  );
  assertEquals((sessaoAposReprovisionar.corpo as { autorizado: boolean }).autorizado, true);

  // 5b. Conta em carência de exclusão (perfis.exclusao_agendada_em IS NOT NULL) DEVE ser negada fail-closed
  const resPerfilCarencia = await fetch(`${supabaseUrl}/rest/v1/perfis`, {
    method: "POST",
    headers: {
      apikey: chaveSecreta,
      Authorization: `Bearer ${chaveSecreta}`,
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates",
    },
    body: JSON.stringify({
      user_id: dev1.id,
      autor_nome_publico: "Dev Painel Smoke",
      exclusao_agendada_em: new Date().toISOString(),
    }),
  });
  await resPerfilCarencia.body?.cancel();
  assert(
    resPerfilCarencia.status === 200 || resPerfilCarencia.status === 201,
    `Falha ao marcar carência de exclusão em perfis (${resPerfilCarencia.status})`,
  );

  const sessaoEmCarencia = await chamarRpc(
    supabaseUrl,
    chaveSecreta,
    chaveSecreta,
    "resolver_sessao_painel",
    {
      p_user_id: dev1.id,
      p_email: novoEmailDev,
      p_email_confirmado: true,
    },
  );
  assertEquals(sessaoEmCarencia.status, 200);
  assertEquals((sessaoEmCarencia.corpo as { autorizado: boolean }).autorizado, false);

  // 6. Snapshot stateless de saúde do banco
  const resSnapshot = await chamarRpc(
    supabaseUrl,
    chaveSecreta,
    chaveSecreta,
    "obter_snapshot_saude_banco_painel",
    {},
  );
  assertEquals(resSnapshot.status, 200);
  const snap = resSnapshot.corpo as {
    tamanho_banco_bytes: number;
    falhas_http: unknown[];
    falhas_cron: unknown[];
    coletado_em: string;
  };
  assert(snap.tamanho_banco_bytes > 0, "tamanho_banco_bytes deve ser positivo");
  assert(Array.isArray(snap.falhas_http));
  assert(Array.isArray(snap.falhas_cron));
  assert(typeof snap.coletado_em === "string" && snap.coletado_em.length > 0);
});
