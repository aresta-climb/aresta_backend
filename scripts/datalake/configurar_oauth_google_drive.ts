// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Utilitário único de configuração OAuth 2.0 (`drive.file` em modo `In Production`) para a
 * camada fria do Data Lake no Google Drive (`PEA-0040` Anexo Técnico §5.1).
 *
 * Gera a URL de consentimento, troca o `authorization_code` por `refresh_token` e cria a pasta
 * raiz `aresta-clima-historico` sob o próprio aplicativo (evitando `HTTP 404` do escopo
 * restrito `drive.file`), imprimindo `GOOGLE_DRIVE_REFRESH_TOKEN` e `GOOGLE_DRIVE_PASTA_RAIZ_ID`.
 */

import {
  ClienteGoogleDriveOAuth,
  type InterfaceClienteGoogleDrive,
  URL_OAUTH_TOKEN_GOOGLE,
} from "./cliente_google_drive.ts";

export const ESCOPO_GOOGLE_DRIVE_FILE =
  "https://www.googleapis.com/auth/drive.file";
export const URL_AUTORIZACAO_GOOGLE_OAUTH =
  "https://accounts.google.com/o/oauth2/v2/auth";
export const NOME_PASTA_RAIZ_DATALAKE_DRIVE = "aresta-clima-historico";

export interface OpcoesUrlAutorizacaoDrive {
  clientId: string;
  redirectUri: string;
  state: string;
}

export interface OpcoesTrocaCodigoOAuth {
  clientId: string;
  clientSecret: string;
  code: string;
  redirectUri: string;
  urlTokenOAuth?: string;
  fetchFn?: typeof fetch;
}

export interface TokensOAuthDrive {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  scope: string;
}

/** Monta a URL OAuth 2.0 com escopo mínimo `drive.file`, `access_type=offline` e `prompt=consent`. */
export function gerarUrlAutorizacaoGoogleDrive(
  opcoes: OpcoesUrlAutorizacaoDrive,
): string {
  const clientId = opcoes.clientId.trim();
  const redirectUri = opcoes.redirectUri.trim();
  if (!clientId || !redirectUri) {
    throw new Error(
      "clientId e redirectUri são obrigatórios para gerar a URL OAuth do Google Drive.",
    );
  }
  const url = new URL(URL_AUTORIZACAO_GOOGLE_OAUTH);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", ESCOPO_GOOGLE_DRIVE_FILE);
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("state", opcoes.state);
  return url.toString();
}

/** Troca o `authorization_code` por `refresh_token` sob Fail-Fast (nunca vaza segredos). */
export async function trocarCodigoPorTokensOAuth(
  opcoes: OpcoesTrocaCodigoOAuth,
): Promise<TokensOAuthDrive> {
  const fetchFn = opcoes.fetchFn ?? fetch;
  const corpo = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: opcoes.clientId.trim(),
    client_secret: opcoes.clientSecret.trim(),
    code: opcoes.code.trim(),
    redirect_uri: opcoes.redirectUri.trim(),
  });
  const resp = await fetchFn(opcoes.urlTokenOAuth ?? URL_OAUTH_TOKEN_GOOGLE, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: corpo.toString(),
    signal: AbortSignal.timeout(30_000),
  });
  if (!resp.ok) {
    await resp.body?.cancel();
    throw new Error(
      `Falha ao trocar authorization_code no Google OAuth 2.0: HTTP ${resp.status}.`,
    );
  }
  const json = (await resp.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
  };
  if (!json.access_token || !json.refresh_token) {
    throw new Error(
      "Resposta OAuth 2.0 do Google não retornou refresh_token (verifique access_type=offline e prompt=consent).",
    );
  }
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token,
    expiresIn: typeof json.expires_in === "number" ? json.expires_in : 3600,
    scope: json.scope ?? ESCOPO_GOOGLE_DRIVE_FILE,
  };
}

/** Cria ou localiza idempotentemente a pasta raiz `aresta-clima-historico` no Meu Drive. */
export async function inicializarPastaRaizDataLakeDrive(
  clienteDrive: InterfaceClienteGoogleDrive,
  nomePasta: string = NOME_PASTA_RAIZ_DATALAKE_DRIVE,
): Promise<{ pastaRaizId: string; pastaRaizNome: string }> {
  const pasta = await clienteDrive.criarPastaRaiz(nomePasta);
  return { pastaRaizId: pasta.id, pastaRaizNome: pasta.name };
}

export interface OpcoesCliConfigurarOAuth {
  obterEnv?: (nome: string) => string | undefined;
  criarClienteDrive?: (
    opcoes: { clientId: string; clientSecret: string; refreshToken: string },
  ) => InterfaceClienteGoogleDrive;
  urlTokenOAuth?: string;
  fetchFn?: typeof fetch;
  gerarState?: () => string;
}

export type ResultadoCliConfigurarOAuth =
  | { modo: "gerar_url"; urlConsentimento: string }
  | {
    modo: "concluido";
    refreshToken: string;
    pastaRaizId: string;
    pastaRaizNome: string;
  };

/** Entrypoint CLI testável do setup único OAuth 2.0 do Google Drive (`drive.file`). */
export async function executarCliConfigurarOAuthDrive(
  opcoes: OpcoesCliConfigurarOAuth = {},
): Promise<ResultadoCliConfigurarOAuth> {
  const obterEnv = opcoes.obterEnv ?? ((k) => Deno.env.get(k));
  const clientId = (obterEnv("GOOGLE_DRIVE_CLIENT_ID") ?? "").trim();
  const clientSecret = (obterEnv("GOOGLE_DRIVE_CLIENT_SECRET") ?? "").trim();
  const redirectUri = (
    obterEnv("GOOGLE_DRIVE_REDIRECT_URI") ?? "http://127.0.0.1:8787/callback"
  ).trim();
  const code = (obterEnv("GOOGLE_DRIVE_AUTH_CODE") ?? "").trim();

  if (!clientId || !clientSecret) {
    throw new Error(
      "Defina GOOGLE_DRIVE_CLIENT_ID e GOOGLE_DRIVE_CLIENT_SECRET no ambiente.",
    );
  }

  if (!code) {
    const state = (opcoes.gerarState ?? (() => crypto.randomUUID()))();
    const urlConsentimento = gerarUrlAutorizacaoGoogleDrive({
      clientId,
      redirectUri,
      state,
    });
    return { modo: "gerar_url", urlConsentimento };
  }

  const tokens = await trocarCodigoPorTokensOAuth({
    clientId,
    clientSecret,
    code,
    redirectUri,
    urlTokenOAuth: opcoes.urlTokenOAuth,
    fetchFn: opcoes.fetchFn,
  });
  const drive = (opcoes.criarClienteDrive ??
    ((cfg) => new ClienteGoogleDriveOAuth(cfg)))({
      clientId,
      clientSecret,
      refreshToken: tokens.refreshToken,
    });
  const pasta = await inicializarPastaRaizDataLakeDrive(drive);
  return {
    modo: "concluido",
    refreshToken: tokens.refreshToken,
    pastaRaizId: pasta.pastaRaizId,
    pastaRaizNome: pasta.pastaRaizNome,
  };
}

if (import.meta.main) {
  console.log(JSON.stringify(await executarCliConfigurarOAuthDrive(), null, 2));
}
