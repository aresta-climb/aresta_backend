// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Autenticação Google em tempo de execução de borda (Cloudflare Workers / Deno) via
 * Web Crypto API nativa (`RS256` PKCS#8) para Service Accounts e fluxo OAuth 2.0 `refresh_token`,
 * com cache volátil de access tokens em memória (~50 min) e `AbortSignal.timeout`.
 */

export const URL_TOKEN_GOOGLE_PADRAO = "https://oauth2.googleapis.com/token";
export const ESCOPO_GA4_READONLY =
  "https://www.googleapis.com/auth/analytics.readonly";
export const ESCOPO_GOOGLE_DRIVE_READONLY =
  "https://www.googleapis.com/auth/drive.readonly";
export const TIMEOUT_TOKEN_GOOGLE_MS = 8_000;
const TTL_MAXIMO_CACHE_TOKEN_MS = 50 * 60 * 1000;
const MARGEM_EXPIRACAO_SEGUNDOS = 300;

export interface CredencialServiceAccountGoogle {
  client_email: string;
  private_key: string;
  token_uri: string;
}

export interface CredencialOAuthGoogle {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  tokenUri?: string;
}

export interface OpcoesProvedorTokenGoogle {
  fetchFn?: typeof fetch;
  agora?: () => Date;
  timeoutMs?: number;
}

function codificarBase64UrlBytes(bytes: Uint8Array): string {
  let binario = "";
  for (const b of bytes) {
    binario += String.fromCharCode(b);
  }
  let codificado = btoa(binario).replace(/\+/g, "-").replace(/\//g, "_");
  while (codificado.endsWith("=")) {
    codificado = codificado.slice(0, -1);
  }
  return codificado;
}

function codificarBase64UrlJson(valor: unknown): string {
  return codificarBase64UrlBytes(new TextEncoder().encode(JSON.stringify(valor)));
}

function decodificarPemPkcs8ParaDer(pem: string): Uint8Array {
  const normalizado = pem.replace(/\\n/g, "\n").trim();
  const inicio = "-----BEGIN PRIVATE KEY-----";
  const fim = "-----END PRIVATE KEY-----";
  if (!normalizado.includes(inicio) || !normalizado.includes(fim)) {
    throw new Error(
      "Chave privada da Service Account Google deve estar no formato PEM PKCS#8.",
    );
  }
  const corpoBase64 = normalizado
    .slice(normalizado.indexOf(inicio) + inicio.length, normalizado.indexOf(fim))
    .replace(/\s+/g, "");
  const binario = atob(corpoBase64);
  const bytes = new Uint8Array(binario.length);
  for (let i = 0; i < binario.length; i++) {
    bytes[i] = binario.charCodeAt(i);
  }
  return bytes;
}

/**
 * Analisa e valida em Fail-Fast o JSON de credencial de Service Account Google.
 */
export function analisarCredencialServiceAccount(
  jsonBruto: string,
): CredencialServiceAccountGoogle {
  let obj: unknown;
  try {
    obj = JSON.parse(jsonBruto);
  } catch {
    throw new Error("Credencial de Service Account Google não contém JSON válido.");
  }
  const reg = (obj ?? {}) as Record<string, unknown>;
  const clientEmail = typeof reg.client_email === "string"
    ? reg.client_email.trim()
    : "";
  const privateKey = typeof reg.private_key === "string" ? reg.private_key : "";
  const tokenUri = typeof reg.token_uri === "string" && reg.token_uri.trim().length > 0
    ? reg.token_uri.trim()
    : URL_TOKEN_GOOGLE_PADRAO;

  if (!clientEmail) {
    throw new Error(
      "Credencial de Service Account Google inválida: campo client_email ausente.",
    );
  }
  // Valida antecipadamente o formato PEM PKCS#8
  decodificarPemPkcs8ParaDer(privateKey);

  return {
    client_email: clientEmail,
    private_key: privateKey,
    token_uri: tokenUri,
  };
}

/**
 * Assina um JWT `RS256` (`RSASSA-PKCS1-v1_5` + `SHA-256`) usando Web Crypto API nativa.
 */
export async function assinarJwtServiceAccountRs256(
  credencial: CredencialServiceAccountGoogle,
  escopo: string,
  agora: Date = new Date(),
): Promise<string> {
  const iat = Math.floor(agora.getTime() / 1000);
  const exp = iat + 3600;
  const cabecalho = codificarBase64UrlJson({ alg: "RS256", typ: "JWT" });
  const payload = codificarBase64UrlJson({
    iss: credencial.client_email,
    scope: escopo,
    aud: credencial.token_uri,
    exp,
    iat,
  });
  const entradaAssinatura = `${cabecalho}.${payload}`;
  const bytesDer = decodificarPemPkcs8ParaDer(credencial.private_key);
  const chaveCrypto = await crypto.subtle.importKey(
    "pkcs8",
    bytesDer as unknown as BufferSource,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const assinatura = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    chaveCrypto,
    new TextEncoder().encode(entradaAssinatura),
  );
  const assinaturaB64 = codificarBase64UrlBytes(new Uint8Array(assinatura));
  return `${entradaAssinatura}.${assinaturaB64}`;
}

interface EntradaCacheToken {
  accessToken: string;
  expiraEmMs: number;
}

/**
 * Provedor de tokens OAuth2 Google com cache em memória (~50 min) por escopo/credencial.
 */
export class ProvedorTokenGoogle {
  private readonly fetchFn: typeof fetch;
  private readonly agora: () => Date;
  private readonly timeoutMs: number;
  private readonly cacheMemoria = new Map<string, EntradaCacheToken>();

  constructor(opcoes: OpcoesProvedorTokenGoogle = {}) {
    this.fetchFn = opcoes.fetchFn ?? fetch;
    this.agora = opcoes.agora ?? (() => new Date());
    this.timeoutMs = opcoes.timeoutMs ?? TIMEOUT_TOKEN_GOOGLE_MS;
  }

  public async obterTokenServiceAccount(
    credencialJson: string,
    escopo: string,
  ): Promise<string> {
    const credencial = analisarCredencialServiceAccount(credencialJson);
    const chaveCache = `sa:${credencial.client_email}:${escopo}`;
    const agoraData = this.agora();
    const emCache = this.cacheMemoria.get(chaveCache);
    if (emCache && agoraData.getTime() < emCache.expiraEmMs) {
      return emCache.accessToken;
    }

    const assertion = await assinarJwtServiceAccountRs256(
      credencial,
      escopo,
      agoraData,
    );
    const corpoForm = new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    });
    return await this.requisitarECachearToken(
      chaveCache,
      credencial.token_uri,
      corpoForm,
      agoraData.getTime(),
    );
  }

  public async obterTokenOAuthRefresh(
    credencial: CredencialOAuthGoogle,
  ): Promise<string> {
    const tokenUri = credencial.tokenUri?.trim() || URL_TOKEN_GOOGLE_PADRAO;
    const chaveCache = `oauth:${credencial.clientId}:${credencial.refreshToken}`;
    const agoraMs = this.agora().getTime();
    const emCache = this.cacheMemoria.get(chaveCache);
    if (emCache && agoraMs < emCache.expiraEmMs) {
      return emCache.accessToken;
    }

    const corpoForm = new URLSearchParams({
      grant_type: "refresh_token",
      client_id: credencial.clientId,
      client_secret: credencial.clientSecret,
      refresh_token: credencial.refreshToken,
    });
    return await this.requisitarECachearToken(
      chaveCache,
      tokenUri,
      corpoForm,
      agoraMs,
    );
  }

  private async requisitarECachearToken(
    chaveCache: string,
    tokenUri: string,
    corpoForm: URLSearchParams,
    agoraMs: number,
  ): Promise<string> {
    const resp = await this.fetchFn(tokenUri, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: corpoForm.toString(),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!resp.ok) {
      const texto = await resp.text();
      throw new Error(
        `Falha ao obter access token Google OAuth2 (HTTP ${resp.status}): ${texto}`,
      );
    }

    const dados = (await resp.json()) as {
      access_token?: unknown;
      expires_in?: unknown;
    };
    if (typeof dados.access_token !== "string" || dados.access_token.trim().length === 0) {
      throw new Error("Resposta OAuth2 Google sem campo access_token válido.");
    }

    const expiraSegundos = typeof dados.expires_in === "number" && dados.expires_in > 0
      ? dados.expires_in
      : 3600;
    const ttlMs = Math.min(
      TTL_MAXIMO_CACHE_TOKEN_MS,
      Math.max(60, expiraSegundos - MARGEM_EXPIRACAO_SEGUNDOS) * 1000,
    );
    this.cacheMemoria.set(chaveCache, {
      accessToken: dados.access_token,
      expiraEmMs: agoraMs + ttlMs,
    });
    return dados.access_token;
  }
}
