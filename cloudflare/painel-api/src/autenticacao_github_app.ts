// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Autenticação de GitHub App em tempo de execução de borda (Cloudflare Workers `nodejs_compat`
 * e Deno) via `node:crypto` (`RS256`), suportando chaves PEM PKCS#1 (padrão baixado do GitHub)
 * e PKCS#8, com troca pelo Installation Access Token efêmero e cache volátil em memória (~50 min).
 */

import { Buffer } from "node:buffer";
import { createSign } from "node:crypto";

export const TIMEOUT_TOKEN_GITHUB_APP_MS = 8_000;
const TTL_MAXIMO_CACHE_TOKEN_MS = 50 * 60 * 1000;
const MARGEM_EXPIRACAO_MS = 5 * 60 * 1000;
const REGEX_INSTALLATION_ID_NUMERICO = /^\d+$/;

export interface CredencialGithubApp {
  clientId: string;
  privateKey: string;
  installationId: string;
}

export interface OpcoesProvedorTokenGithubApp {
  fetchFn?: typeof fetch;
  agora?: () => Date;
  timeoutMs?: number;
}

interface EntradaCacheTokenGithub {
  token: string;
  expiraEmMs: number;
}

function normalizarChavePemGithub(pemBruto: string): string {
  return pemBruto.replace(/\\n/g, "\n").trim();
}

/**
 * Valida e normaliza em Fail-Fast as credenciais de um GitHub App (`CLIENT_ID`, `PRIVATE_KEY`
 * e `INSTALLATION_ID`).
 */
export function validarCredencialGithubApp(
  credencial: CredencialGithubApp,
): CredencialGithubApp {
  const clientId = credencial.clientId.trim();
  if (!clientId) {
    throw new Error(
      "Segredo PAINEL_GITHUB_APP_CLIENT_ID obrigatório para autenticar o GitHub App do painel.",
    );
  }
  const privateKey = normalizarChavePemGithub(credencial.privateKey);
  if (
    !privateKey.includes("-----BEGIN ") ||
    !privateKey.includes("PRIVATE KEY-----") ||
    !privateKey.includes("-----END ")
  ) {
    throw new Error(
      "Segredo PAINEL_GITHUB_APP_PRIVATE_KEY deve conter uma chave privada RSA válida em formato PEM.",
    );
  }
  const installationId = credencial.installationId.trim();
  if (!REGEX_INSTALLATION_ID_NUMERICO.test(installationId)) {
    throw new Error(
      "Segredo PAINEL_GITHUB_APP_INSTALLATION_ID deve conter o identificador numérico da instalação do GitHub App.",
    );
  }
  return { clientId, privateKey, installationId };
}

function codificarBase64UrlJson(valor: unknown): string {
  return Buffer.from(JSON.stringify(valor), "utf8").toString("base64url");
}

/**
 * Assina um JWT `RS256` de curta duração (9 min, com margem de -60 s para skew de relógio)
 * para autenticar o GitHub App na troca por um Installation Access Token.
 */
export function assinarJwtGithubAppRs256(
  credencial: CredencialGithubApp,
  agora: Date = new Date(),
): string {
  const validada = validarCredencialGithubApp(credencial);
  const agoraSeg = Math.floor(agora.getTime() / 1000);
  const cabecalho = codificarBase64UrlJson({ alg: "RS256", typ: "JWT" });
  const payload = codificarBase64UrlJson({
    iat: agoraSeg - 60,
    exp: agoraSeg + 540,
    iss: validada.clientId,
  });
  const entrada = `${cabecalho}.${payload}`;
  const assinador = createSign("RSA-SHA256");
  assinador.update(entrada);
  assinador.end();
  const assinatura = assinador.sign(validada.privateKey, "base64url");
  return `${entrada}.${assinatura}`;
}

/**
 * Gerenciador de Installation Access Tokens efêmeros (1 h) de GitHub App com cache em memória.
 */
export class ProvedorTokenGithubApp {
  private readonly fetchFn: typeof fetch;
  private readonly agora: () => Date;
  private readonly timeoutMs: number;
  private readonly cache = new Map<string, EntradaCacheTokenGithub>();

  constructor(opcoes: OpcoesProvedorTokenGithubApp = {}) {
    this.fetchFn = opcoes.fetchFn ?? fetch;
    this.agora = opcoes.agora ?? (() => new Date());
    this.timeoutMs = opcoes.timeoutMs ?? TIMEOUT_TOKEN_GITHUB_APP_MS;
  }

  public async obterTokenInstalacao(
    credencial: CredencialGithubApp,
  ): Promise<string> {
    const validada = validarCredencialGithubApp(credencial);
    const chaveCache = `${validada.clientId}:${validada.installationId}`;
    const agoraMs = this.agora().getTime();
    const emCache = this.cache.get(chaveCache);
    if (emCache && agoraMs < emCache.expiraEmMs) {
      return emCache.token;
    }

    const jwtApp = assinarJwtGithubAppRs256(validada, new Date(agoraMs));
    const url =
      `https://api.github.com/app/installations/${validada.installationId}/access_tokens`;
    const resp = await this.fetchFn(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${jwtApp}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "aresta-painel-api",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!resp.ok) {
      const texto = await resp.text();
      throw new Error(
        `GitHub App retornou HTTP ${resp.status} ao emitir token de instalação: ${texto}`,
      );
    }

    const corpo = (await resp.json()) as {
      token?: unknown;
      expires_at?: unknown;
    };
    const token = typeof corpo.token === "string" ? corpo.token.trim() : "";
    if (!token) {
      throw new Error(
        "Resposta do GitHub App não incluiu campo 'token' de instalação.",
      );
    }

    const expiraApiMs = typeof corpo.expires_at === "string"
      ? Date.parse(corpo.expires_at)
      : Number.NaN;
    const ttlMs = Number.isFinite(expiraApiMs)
      ? Math.max(
        0,
        Math.min(expiraApiMs - agoraMs - MARGEM_EXPIRACAO_MS, TTL_MAXIMO_CACHE_TOKEN_MS),
      )
      : TTL_MAXIMO_CACHE_TOKEN_MS;

    this.cache.set(chaveCache, { token, expiraEmMs: agoraMs + ttlMs });
    return token;
  }
}
