// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Autenticação OAuth2 JWT `RS256` nativa via Web Crypto API (`crypto.subtle`) para
 * Service Accounts do Google Cloud (BigQuery REST API), sem dependências de SDKs pesados
 * e com cache de `access_token` em memória até `exp - 60 s`.
 */

export const URL_TOKEN_OAUTH_GOOGLE_PADRAO =
  "https://oauth2.googleapis.com/token";
/** Escopo obrigatório para `bigquery.jobs.create` em `POST /queries`; leitura restrita pelo IAM. */
export const ESCOPO_OAUTH_BIGQUERY = "https://www.googleapis.com/auth/bigquery";
const MARGEM_EXPIRACAO_CACHE_MS = 60_000;
const VALIDADE_JWT_SEGUNDOS = 3600;
const ENCODER_UTF8 = new TextEncoder();

export interface CredenciaisServiceAccountGoogle {
  client_email: string;
  private_key: string;
  token_uri: string;
}

export interface TokenOAuthGoogleEmCache {
  accessToken: string;
  expiraEmMs: number;
}

export interface OpcoesObterAccessTokenGoogle {
  credenciais: CredenciaisServiceAccountGoogle;
  agora: Date;
  escopo?: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  cacheTokens?: Map<string, TokenOAuthGoogleEmCache>;
}

const CACHE_TOKENS_OAUTH_GLOBAL = new Map<string, TokenOAuthGoogleEmCache>();

function codificarBase64Url(bytes: Uint8Array): string {
  let binario = "";
  for (let i = 0; i < bytes.length; i++) {
    binario += String.fromCharCode(bytes[i]);
  }
  return btoa(binario).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodificarPemPkcs8(pem: string): ArrayBuffer {
  const corpoBase64 = pem
    .replace(/-----BEGIN [^-]+-----/g, "")
    .replace(/-----END [^-]+-----/g, "")
    .replace(/\s+/g, "");
  const binario = atob(corpoBase64);
  const saida = new Uint8Array(binario.length);
  for (let i = 0; i < binario.length; i++) {
    saida[i] = binario.charCodeAt(i);
  }
  return saida.buffer;
}

/** Valida e analisa o JSON da chave de Service Account do Google Cloud sob Fail-Fast. */
export function parsearCredenciaisServiceAccountGoogle(
  jsonBruto: string,
): CredenciaisServiceAccountGoogle {
  const texto = jsonBruto.trim();
  if (!texto) {
    throw new Error("Credencial GCP_WEATHERNEXT_SA_JSON ausente ou vazia.");
  }
  let dados: Record<string, unknown>;
  try {
    dados = JSON.parse(texto) as Record<string, unknown>;
  } catch {
    throw new Error("Credencial GCP_WEATHERNEXT_SA_JSON não é um JSON válido.");
  }
  const clientEmail = typeof dados.client_email === "string"
    ? dados.client_email.trim()
    : "";
  const privateKey = typeof dados.private_key === "string"
    ? dados.private_key.trim()
    : "";
  const tokenUri = typeof dados.token_uri === "string" &&
      dados.token_uri.trim().length > 0
    ? dados.token_uri.trim()
    : URL_TOKEN_OAUTH_GOOGLE_PADRAO;

  if (!clientEmail || !privateKey || !privateKey.includes("BEGIN PRIVATE KEY")) {
    throw new Error(
      "Credencial GCP_WEATHERNEXT_SA_JSON incompleta: client_email ou private_key PKCS#8 ausente.",
    );
  }
  return {
    client_email: clientEmail,
    private_key: privateKey,
    token_uri: tokenUri,
  };
}

/** Gera e assina um JWT `RS256` pronto para troca via `urn:ietf:params:oauth:grant-type:jwt-bearer`. */
export async function assinarJwtServiceAccountGoogle(
  credenciais: CredenciaisServiceAccountGoogle,
  agora: Date,
  escopo: string = ESCOPO_OAUTH_BIGQUERY,
): Promise<string> {
  const iat = Math.floor(agora.getTime() / 1000);
  const exp = iat + VALIDADE_JWT_SEGUNDOS;
  const cabecalho = codificarBase64Url(
    ENCODER_UTF8.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })),
  );
  const reivindicacoes = codificarBase64Url(
    ENCODER_UTF8.encode(
      JSON.stringify({
        iss: credenciais.client_email,
        scope: escopo,
        aud: credenciais.token_uri,
        iat,
        exp,
      }),
    ),
  );
  const entradaAssinatura = `${cabecalho}.${reivindicacoes}`;
  const chaveCripto = await crypto.subtle.importKey(
    "pkcs8",
    decodificarPemPkcs8(credenciais.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const assinatura = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    chaveCripto,
    ENCODER_UTF8.encode(entradaAssinatura),
  );
  return `${entradaAssinatura}.${codificarBase64Url(new Uint8Array(assinatura))}`;
}

/**
 * Obtém um `access_token` OAuth2 válido para a API REST do BigQuery reutilizando o cache
 * em memória enquanto `agora < exp - 60 s`.
 */
export async function obterAccessTokenGoogleBigQuery(
  opcoes: OpcoesObterAccessTokenGoogle,
): Promise<string> {
  const agoraMs = opcoes.agora.getTime();
  const escopo = opcoes.escopo ?? ESCOPO_OAUTH_BIGQUERY;
  const cache = opcoes.cacheTokens ?? CACHE_TOKENS_OAUTH_GLOBAL;
  const chaveCache =
    `${opcoes.credenciais.client_email}|${opcoes.credenciais.token_uri}|${escopo}`;

  const emCache = cache.get(chaveCache);
  if (emCache && agoraMs < emCache.expiraEmMs - MARGEM_EXPIRACAO_CACHE_MS) {
    return emCache.accessToken;
  }

  const assertion = await assinarJwtServiceAccountGoogle(
    opcoes.credenciais,
    opcoes.agora,
    escopo,
  );
  const fetchFn = opcoes.fetchFn ?? fetch;
  const timeoutMs = opcoes.timeoutMs ?? 10_000;
  const corpo = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion,
  });

  const resp = await fetchFn(opcoes.credenciais.token_uri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: corpo.toString(),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!resp.ok) {
    await resp.body?.cancel();
    throw new Error(`Troca de token OAuth2 Google falhou: HTTP ${resp.status}`);
  }
  const dados = (await resp.json()) as {
    access_token?: unknown;
    expires_in?: unknown;
  };
  if (
    typeof dados.access_token !== "string" ||
    dados.access_token.trim().length === 0
  ) {
    throw new Error("Resposta OAuth2 Google sem access_token válido.");
  }
  if (
    typeof dados.expires_in !== "number" ||
    !Number.isFinite(dados.expires_in) ||
    dados.expires_in <= 0
  ) {
    throw new Error("Resposta OAuth2 Google sem expires_in numérico válido.");
  }
  cache.set(chaveCache, {
    accessToken: dados.access_token,
    expiraEmMs: agoraMs + dados.expires_in * 1000,
  });
  return dados.access_token;
}
