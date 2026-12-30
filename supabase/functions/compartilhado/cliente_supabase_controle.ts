// SPDX-License-Identifier: MPL-2.0
// Copyright (C) 2026 Aresta Contributors

import { createClient, SupabaseClient } from "@supabase/supabase-js";

export const MENSAGEM_CONTA_BLOQUEADA_EDITOR =
  "Acesso negado: esta conta não está habilitada para utilizar o Aresta Editor.";

export interface DadosUsuarioAutenticado {
  idUsuario: string;
  email: string;
  nomeCompleto: string;
  editorBloqueado?: boolean;
}

/**
 * Verifica se os metadados administrativos (`app_metadata` / `raw_app_meta_data`)
 * marcam explicitamente a conta como bloqueada para uso do Aresta Editor Desktop.
 */
export function possuiBloqueioEditor(appMetadata: unknown): boolean {
  if (typeof appMetadata !== "object" || appMetadata === null) {
    return false;
  }
  return (appMetadata as Record<string, unknown>).editor_bloqueado === true;
}

export interface RegistroBranchSugestao {
  id: string;
  branch_name: string;
  author_id: string | null;
  author_email: string;
  author_name: string;
  pr_number: number | null;
  pr_url: string | null;
  status: string;
}

export function extrairChaveSecretaSupabase(): string {
  const chavesSecretas = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (!chavesSecretas) {
    return "";
  }
  try {
    const analisado = JSON.parse(chavesSecretas);
    if (typeof analisado === "object" && analisado !== null) {
      if (typeof analisado.default === "string" && analisado.default.trim()) {
        return analisado.default;
      }
      const entradaAlternativa = Object.entries(analisado).find(
        ([chave, valor]) =>
          chave !== "service_role" &&
          typeof valor === "string" &&
          valor.trim().length > 0,
      );
      return entradaAlternativa ? String(entradaAlternativa[1]) : "";
    }
    return typeof analisado === "string" ? analisado : "";
  } catch {
    return chavesSecretas;
  }
}

export function obterClienteSupabaseAdmin(): SupabaseClient {
  const urlSupabase = Deno.env.get("SUPABASE_URL") ?? "";
  const chaveSecreta = extrairChaveSecretaSupabase();
  return createClient(urlSupabase, chaveSecreta);
}

export function extrairJwtDeCabecalho(cabecalho: string): string {
  if (!cabecalho) return "";
  const limpo = cabecalho.trim();
  if (limpo.toLowerCase().startsWith("basic ")) {
    try {
      const b64 = limpo.substring(6).trim();
      const decodificado = atob(b64);
      const partes = decodificado.split(":");
      if (partes.length >= 2) {
        if (
          partes[0].toLowerCase() === "bearer" ||
          partes[0].toLowerCase() === "x-access-token"
        ) {
          return partes.slice(1).join(":");
        }
        return partes[1] || partes[0];
      }
      return decodificado;
    } catch {
      return "";
    }
  }
  return limpo.replace(/^Bearer\s+/i, "").trim();
}

export async function validarTokenJwt(
  token: string,
  clientePersonalizado?: SupabaseClient,
): Promise<DadosUsuarioAutenticado | null> {
  const cliente = clientePersonalizado ?? obterClienteSupabaseAdmin();
  const tokenLimpo = extrairJwtDeCabecalho(token);

  if (!tokenLimpo) {
    return null;
  }

  const { data, error } = await cliente.auth.getUser(tokenLimpo);
  if (error || !data?.user) {
    return null;
  }

  const usuario = data.user;
  const email = usuario.email ?? "";
  if (possuiBloqueioEditor(usuario.app_metadata)) {
    return {
      idUsuario: usuario.id,
      email,
      nomeCompleto: email,
      editorBloqueado: true,
    };
  }

  let nomePerfilPublico = "";
  const { data: perfilData, error: perfilErro } = await cliente
    .from("perfis")
    .select("autor_nome_publico")
    .eq("user_id", usuario.id)
    .maybeSingle();
  if (!perfilErro && perfilData && typeof perfilData.autor_nome_publico === "string") {
    nomePerfilPublico = perfilData.autor_nome_publico.trim();
  }

  const nomeCompleto =
    nomePerfilPublico ||
    usuario.user_metadata?.autor_nome_publico ||
    usuario.user_metadata?.full_name ||
    usuario.user_metadata?.name ||
    email.split("@")[0] ||
    "Colaborador Aresta";

  return {
    idUsuario: usuario.id,
    email,
    nomeCompleto,
    editorBloqueado: false,
  };
}

export async function obterRegistroBranch(
  nomeBranch: string,
  clientePersonalizado?: SupabaseClient,
): Promise<RegistroBranchSugestao | null> {
  const cliente = clientePersonalizado ?? obterClienteSupabaseAdmin();

  const { data, error } = await cliente
    .from("sugestoes_branches")
    .select("*")
    .eq("branch_name", nomeBranch)
    .maybeSingle();

  if (error || !data) {
    return null;
  }

  return data as RegistroBranchSugestao;
}

export async function registrarNovaBranch(
  dados: {
    branchName: string;
    authorId: string | null;
    authorEmail: string;
    authorName: string;
  },
  clientePersonalizado?: SupabaseClient,
): Promise<RegistroBranchSugestao | null> {
  const cliente = clientePersonalizado ?? obterClienteSupabaseAdmin();

  const { data, error } = await cliente
    .from("sugestoes_branches")
    .insert({
      branch_name: dados.branchName,
      author_id: dados.authorId,
      author_email: dados.authorEmail,
      author_name: dados.authorName,
      status: "aberta",
    })
    .select()
    .single();

  if (error) {
    return null;
  }

  return data as RegistroBranchSugestao;
}

export async function atualizarMetadadosPr(
  nomeBranch: string,
  dadosPr: { prNumber: number; prUrl: string },
  clientePersonalizado?: SupabaseClient,
): Promise<boolean> {
  const cliente = clientePersonalizado ?? obterClienteSupabaseAdmin();

  const { error } = await cliente
    .from("sugestoes_branches")
    .update({
      pr_number: dadosPr.prNumber,
      pr_url: dadosPr.prUrl,
      updated_at: new Date().toISOString(),
    })
    .eq("branch_name", nomeBranch);

  return !error;
}
