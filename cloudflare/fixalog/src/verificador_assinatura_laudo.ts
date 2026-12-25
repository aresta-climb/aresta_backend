// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { URL_SERVIDOR_PADRAO as URL_SUPABASE_PADRAO } from "../../../aresta_api/openapi/generated/ts/perfil.ts";
import {
  extrairArquivoDoEpub,
  extrairIndiceZipEpub,
  MapaIndiceZipEpub,
} from "./extrator_indice_epub.ts";

const TIMEOUT_HTTP_VERIFICACAO_MS = 10_000;
const TTL_CACHE_JWKS_MS = 60 * 60 * 1000;

export const URL_JWKS_FIREBASE_APP_CHECK =
  "https://firebaseappcheck.googleapis.com/v1/jwks";
export const URL_JWKS_GOOGLE_OIDC =
  "https://www.googleapis.com/oauth2/v3/certs";
export const URL_JWKS_APPLE_OIDC = "https://appleid.apple.com/auth/keys";

const CHAVE_PUBLICA_SUPABASE_PADRAO =
  "sb_publishable_dHPpa5I1hOmKQ9RiNcaXWA_TP5edNam";

const ISSUERS_APP_CHECK_PERMITIDOS = new Set<string>([
  "https://firebaseappcheck.googleapis.com/1025411452942",
  "https://firebaseappcheck.googleapis.com/737982062809",
]);

const AUDIENCES_APP_CHECK_PERMITIDAS = new Set<string>([
  "projects/1025411452942",
  "projects/fixalog",
  "projects/737982062809",
  "projects/app-escalada-croquis",
]);

const AUDIENCES_OIDC_GOOGLE_PERMITIDAS = new Set<string>([
  "1025411452942-l2dbk6vrt52di1ql7lm4u65i0ndvodes.apps.googleusercontent.com",
  "1025411452942-eimt7ppo50n2ctur5r8ag4trk1mlo999.apps.googleusercontent.com",
  "1025411452942-b7j9cpg7oe1jmp16nkufmjrca4hmkfoe.apps.googleusercontent.com",
]);

const AUDIENCES_OIDC_APPLE_PERMITIDAS = new Set<string>([
  "com.arestaclimb.fixalog",
  "app.escalada.croquis",
]);

interface EntradaCacheJwks {
  expiraEmMs: number;
  chaves: Record<string, unknown>[];
}

const cacheJwksGlobal = new Map<string, EntradaCacheJwks>();

export interface ResultadoVerificacaoAssinaturaLaudo {
  valido: boolean;
  motivoErro?: string;
  fingerprintChave: string;
  chavePublicaPem: string;
  certificadoX509Pem: string;
  atestadoOidcJwt: string;
  provedorOidc: "google" | "apple";
  emailOidc: string;
  nomeMantenedor: string;
  clubeMantenedor: string | null;
}

export interface OpcoesValidacaoAppCheck {
  fetchFn?: (url: string, init?: RequestInit) => Promise<Response>;
  firebaseProjectId?: string;
  agoraSegundos?: number;
}

export interface OpcoesValidacaoJwtSupabase {
  supabaseUrl?: string;
  supabasePublishableKey?: string;
  fetchFn?: (url: string, init?: RequestInit) => Promise<Response>;
}

export interface OpcoesVerificacaoAssinaturaEpub {
  fetchFn?: (url: string, init?: RequestInit) => Promise<Response>;
  verificarChaveConfiavelNoBanco?: (params: {
    fingerprintSha256: string;
    chavePublicaPem: string;
    atestadoOidcJwt: string;
  }) => Promise<boolean>;
}

/**
 * Calcula o hash SHA-256 em hexadecimal de uma string ou Uint8Array.
 */
export async function calcularSha256Hex(
  entrada: string | Uint8Array,
): Promise<string> {
  const bytes =
    typeof entrada === "string" ? new TextEncoder().encode(entrada) : entrada;
  const buffer = await crypto.subtle.digest(
    "SHA-256",
    bytes as unknown as BufferSource,
  );
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Calcula o hash SHA-256 em Base64 padrão (formato XML-DSig `<DigestValue>`).
 */
export async function calcularSha256Base64(
  entrada: Uint8Array,
): Promise<string> {
  const buffer = await crypto.subtle.digest(
    "SHA-256",
    entrada as unknown as BufferSource,
  );
  let binario = "";
  for (const byte of new Uint8Array(buffer)) {
    binario += String.fromCharCode(byte);
  }
  return btoa(binario);
}

function decodificarBase64UrlParaBytes(valor: string): Uint8Array | null {
  try {
    const base64 = valor.replace(/-/g, "+").replace(/_/g, "/");
    const pad = base64.length % 4 === 0 ? "" : "=".repeat(4 - (base64.length % 4));
    const bin = atob(base64 + pad);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function decodificarBase64PadraoParaBytes(valor: string): Uint8Array | null {
  try {
    const limpo = valor.replace(/\s+/g, "");
    if (!limpo) return null;
    const bin = atob(limpo);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

interface JwtDecodificadoCompleto {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  entradaAssinada: string;
  assinaturaBytes: Uint8Array;
}

function decodificarJwtCompleto(jwt: string): JwtDecodificadoCompleto | null {
  const partes = jwt.trim().split(".");
  if (partes.length !== 3 || partes.some((p) => p.length === 0)) {
    return null;
  }
  const headerBytes = decodificarBase64UrlParaBytes(partes[0]);
  const payloadBytes = decodificarBase64UrlParaBytes(partes[1]);
  const assinaturaBytes = decodificarBase64UrlParaBytes(partes[2]);
  if (!headerBytes || !payloadBytes || !assinaturaBytes) {
    return null;
  }
  try {
    const decoder = new TextDecoder();
    const header = JSON.parse(decoder.decode(headerBytes));
    const payload = JSON.parse(decoder.decode(payloadBytes));
    if (
      typeof header !== "object" ||
      header === null ||
      typeof payload !== "object" ||
      payload === null
    ) {
      return null;
    }
    return {
      header: header as Record<string, unknown>,
      payload: payload as Record<string, unknown>,
      entradaAssinada: `${partes[0]}.${partes[1]}`,
      assinaturaBytes,
    };
  } catch {
    return null;
  }
}

/**
 * Decodifica o payload JSON de um token JWT sem lançar exceções não tratadas.
 */
export function decodificarPayloadJwt(
  jwt: string,
): Record<string, unknown> | null {
  return decodificarJwtCompleto(jwt)?.payload ?? null;
}

async function obterChavesJwks(
  urlJwks: string,
  fetchFn?: (url: string, init?: RequestInit) => Promise<Response>,
  forcarRecarga = false,
): Promise<Record<string, unknown>[]> {
  const agoraMs = Date.now();
  if (!fetchFn && !forcarRecarga) {
    const emCache = cacheJwksGlobal.get(urlJwks);
    if (emCache && emCache.expiraEmMs > agoraMs) {
      return emCache.chaves;
    }
  }

  const executorFetch = fetchFn ?? fetch;
  try {
    const res = await executorFetch(urlJwks, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_HTTP_VERIFICACAO_MS),
    });
    if (!res.ok) {
      return [];
    }
    const json = (await res.json()) as { keys?: unknown };
    if (!Array.isArray(json.keys)) {
      return [];
    }
    const chaves = json.keys.filter(
      (k): k is Record<string, unknown> => typeof k === "object" && k !== null,
    );
    if (!fetchFn) {
      cacheJwksGlobal.set(urlJwks, {
        expiraEmMs: agoraMs + TTL_CACHE_JWKS_MS,
        chaves,
      });
    }
    return chaves;
  } catch {
    return [];
  }
}

async function verificarAssinaturaJwtRs256ComJwks(params: {
  jwtDecodificado: JwtDecodificadoCompleto;
  urlJwks: string;
  fetchFn?: (url: string, init?: RequestInit) => Promise<Response>;
}): Promise<boolean> {
  const { jwtDecodificado, urlJwks, fetchFn } = params;
  if (jwtDecodificado.header.alg !== "RS256") {
    return false;
  }
  const kid =
    typeof jwtDecodificado.header.kid === "string"
      ? jwtDecodificado.header.kid.trim()
      : "";

  const selecionarCandidatas = (
    chaves: Record<string, unknown>[],
  ): Record<string, unknown>[] => {
    if (kid) {
      return chaves.filter((k) => String(k.kid ?? "") === kid);
    }
    return chaves.filter((k) => k.kty === "RSA");
  };

  let chaves = await obterChavesJwks(urlJwks, fetchFn, false);
  let candidatas = selecionarCandidatas(chaves);
  if (candidatas.length === 0 && !fetchFn) {
    chaves = await obterChavesJwks(urlJwks, fetchFn, true);
    candidatas = selecionarCandidatas(chaves);
  }
  if (candidatas.length === 0) {
    return false;
  }

  const dadosAssinados = new TextEncoder().encode(
    jwtDecodificado.entradaAssinada,
  );

  for (const jwk of candidatas) {
    try {
      const chavePublica = await crypto.subtle.importKey(
        "jwk",
        jwk as JsonWebKey,
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["verify"],
      );
      const valido = await crypto.subtle.verify(
        "RSASSA-PKCS1-v1_5",
        chavePublica,
        jwtDecodificado.assinaturaBytes as unknown as BufferSource,
        dadosAssinados as unknown as BufferSource,
      );
      if (valido) {
        return true;
      }
    } catch {
      // Tenta próxima chave candidata caso exista
    }
  }
  return false;
}

/**
 * Valida criptograficamente o cabeçalho `X-Firebase-AppCheck` na borda do Worker
 * contra o JWKS oficial do Firebase App Check (`RS256`), verificando `iss`, `aud`,
 * `sub` e expiração (`exp`).
 */
export async function validarTokenAppCheck(
  token: string | null | undefined,
  opcoes?: OpcoesValidacaoAppCheck,
): Promise<boolean> {
  if (!token) return false;
  const limpo = token.trim();
  if (!limpo) return false;

  const decodificado = decodificarJwtCompleto(limpo);
  if (!decodificado) return false;

  const { payload } = decodificado;
  const iss = typeof payload.iss === "string" ? payload.iss.trim() : "";
  const projetoExtra = opcoes?.firebaseProjectId?.trim();
  const issuerValido =
    ISSUERS_APP_CHECK_PERMITIDOS.has(iss) ||
    Boolean(
      projetoExtra &&
        iss === `https://firebaseappcheck.googleapis.com/${projetoExtra}`,
    );
  if (!issuerValido) {
    return false;
  }

  const audiencesRecebidas = Array.isArray(payload.aud)
    ? payload.aud.map((a) => String(a))
    : typeof payload.aud === "string"
    ? [payload.aud]
    : [];
  const audienceValida = audiencesRecebidas.some(
    (a) =>
      AUDIENCES_APP_CHECK_PERMITIDAS.has(a) ||
      Boolean(projetoExtra && a === `projects/${projetoExtra}`),
  );
  if (!audienceValida) {
    return false;
  }

  if (typeof payload.sub !== "string" || payload.sub.trim().length === 0) {
    return false;
  }

  const agoraSegundos =
    opcoes?.agoraSegundos ?? Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp <= agoraSegundos) {
    return false;
  }
  if (typeof payload.iat === "number" && payload.iat > agoraSegundos + 300) {
    return false;
  }

  return await verificarAssinaturaJwtRs256ComJwks({
    jwtDecodificado: decodificado,
    urlJwks: URL_JWKS_FIREBASE_APP_CHECK,
    fetchFn: opcoes?.fetchFn,
  });
}

/**
 * Valida o JWT do Supabase junto ao endpoint oficial `/auth/v1/user` (fail-closed)
 * garantindo autenticidade criptográfica, sessão ativa e ausência de banimento.
 */
export async function extrairUsuarioJwtSupabase(
  cabecalhoAuthorization: string | null | undefined,
  opcoes?: OpcoesValidacaoJwtSupabase,
): Promise<{ userId: string; email?: string } | null> {
  if (!cabecalhoAuthorization) return null;
  const match = cabecalhoAuthorization.trim().match(/^Bearer\s+([^\s]+)$/i);
  if (!match) return null;

  const token = match[1].trim();
  if (token.length < 16) return null;

  const baseSupabase = (opcoes?.supabaseUrl?.trim() || URL_SUPABASE_PADRAO)
    .replace(/\/+$/, "");
  const chavePublica =
    opcoes?.supabasePublishableKey?.trim() || CHAVE_PUBLICA_SUPABASE_PADRAO;
  const executorFetch = opcoes?.fetchFn ?? fetch;

  try {
    const res = await executorFetch(`${baseSupabase}/auth/v1/user`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        apikey: chavePublica,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(TIMEOUT_HTTP_VERIFICACAO_MS),
    });
    if (!res.ok) {
      return null;
    }
    const dados = (await res.json()) as {
      id?: unknown;
      email?: unknown;
      banned_until?: unknown;
    };
    if (typeof dados.id !== "string" || dados.id.trim().length === 0) {
      return null;
    }
    if (typeof dados.banned_until === "string" && dados.banned_until.trim()) {
      const banidoAteMs = Date.parse(dados.banned_until);
      if (!Number.isNaN(banidoAteMs) && banidoAteMs > Date.now()) {
        return null;
      }
    }
    return {
      userId: dados.id.trim(),
      email: typeof dados.email === "string" ? dados.email : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Valida o `atestado_oidc_jwt` (Google ou Apple) verificando:
 * 1. Emissor (`iss`) e audiência (`aud`) oficiais do ecossistema Fixalog/Aresta
 * 2. Compromisso criptográfico OpenPubkey (`nonce == sha256(pubKey)` ou `sha256(sha256(pubKey))`)
 * 3. Assinatura RS256 real contra o JWKS oficial da Google ou Apple (salvo quando o vínculo
 *    exato `(fingerprint, pubKey, atestado)` já tiver sido validado e persistido no D1).
 */
export async function validarAtestadoOidcOpenPubkey(params: {
  atestadoOidcJwt: string;
  chavePublicaPem: string;
  chaveJaVerificadaNoBanco?: boolean;
  fetchFn?: (url: string, init?: RequestInit) => Promise<Response>;
}): Promise<{
  valido: boolean;
  motivoErro?: string;
  provedorOidc: "google" | "apple";
  emailOidc: string;
  nomeOidc: string;
  fingerprintSha256: string;
}> {
  const fingerprintSha256 = await calcularSha256Hex(
    params.chavePublicaPem.trim(),
  );
  const hashDoRawNonce = await calcularSha256Hex(fingerprintSha256);

  const decodificado = decodificarJwtCompleto(params.atestadoOidcJwt);
  if (!decodificado) {
    return {
      valido: false,
      motivoErro: "atestado_oidc_jwt malformado.",
      provedorOidc: "google",
      emailOidc: "",
      nomeOidc: "",
      fingerprintSha256,
    };
  }

  const { payload } = decodificado;
  const iss = String(payload.iss ?? "");
  let provedorOidc: "google" | "apple";
  let urlJwks: string;
  let audiencesPermitidas: Set<string>;

  if (iss === "https://accounts.google.com" || iss === "accounts.google.com") {
    provedorOidc = "google";
    urlJwks = URL_JWKS_GOOGLE_OIDC;
    audiencesPermitidas = AUDIENCES_OIDC_GOOGLE_PERMITIDAS;
  } else if (iss === "https://appleid.apple.com") {
    provedorOidc = "apple";
    urlJwks = URL_JWKS_APPLE_OIDC;
    audiencesPermitidas = AUDIENCES_OIDC_APPLE_PERMITIDAS;
  } else {
    return {
      valido: false,
      motivoErro: `Emissor OIDC não autorizado: ${iss}`,
      provedorOidc: "google",
      emailOidc: "",
      nomeOidc: "",
      fingerprintSha256,
    };
  }

  const audiencesRecebidas = Array.isArray(payload.aud)
    ? payload.aud.map((a) => String(a))
    : typeof payload.aud === "string"
    ? [payload.aud]
    : [];
  if (!audiencesRecebidas.some((a) => audiencesPermitidas.has(a))) {
    return {
      valido: false,
      motivoErro: "Audiência (aud) do atestado_oidc_jwt não pertence ao Fixalog.",
      provedorOidc,
      emailOidc: "",
      nomeOidc: "",
      fingerprintSha256,
    };
  }

  const nonce = String(payload.nonce ?? "");
  if (nonce !== fingerprintSha256 && nonce !== hashDoRawNonce) {
    return {
      valido: false,
      motivoErro:
        "O claim nonce do atestado_oidc_jwt não corresponde ao hash SHA-256 da chave pública ECDSA.",
      provedorOidc,
      emailOidc: "",
      nomeOidc: "",
      fingerprintSha256,
    };
  }

  if (!params.chaveJaVerificadaNoBanco) {
    const assinaturaOidcValida = await verificarAssinaturaJwtRs256ComJwks({
      jwtDecodificado: decodificado,
      urlJwks,
      fetchFn: params.fetchFn,
    });
    if (!assinaturaOidcValida) {
      return {
        valido: false,
        motivoErro:
          "Assinatura RS256 do atestado_oidc_jwt inválida perante o JWKS oficial do provedor OIDC.",
        provedorOidc,
        emailOidc: "",
        nomeOidc: "",
        fingerprintSha256,
      };
    }
  }

  return {
    valido: true,
    provedorOidc,
    emailOidc: typeof payload.email === "string" ? payload.email : "",
    nomeOidc: typeof payload.name === "string" ? payload.name : "",
    fingerprintSha256,
  };
}

const CABECALHO_SPKI_P256_DER = new Uint8Array([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01,
  0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
]);

/**
 * Extrai o bloco ASN.1 SubjectPublicKeyInfo (SPKI, 91 bytes para ECDSA P-256)
 * diretamente dos bytes DER de um `<X509Certificate>` Base64 e o formata como
 * `-----BEGIN PUBLIC KEY-----`, garantindo paridade exata com `CryptoService.getPublicKeyPem()`
 * do app Flutter mesmo quando `<PublicKeyPem>` não estiver explícito no XML.
 */
export function extrairPublicKeyPemDeCertificadoX509(
  certBase64: string,
): string | null {
  const der = decodificarBase64PadraoParaBytes(certBase64);
  if (!der || der.length < 91) return null;

  for (let i = 0; i <= der.length - 91; i++) {
    let coincide = true;
    for (let j = 0; j < CABECALHO_SPKI_P256_DER.length; j++) {
      if (der[i + j] !== CABECALHO_SPKI_P256_DER[j]) {
        coincide = false;
        break;
      }
    }
    if (coincide) {
      const spki = der.slice(i, i + 91);
      let spkiBin = "";
      for (const b of spki) {
        spkiBin += String.fromCharCode(b);
      }
      const spkiB64 = btoa(spkiBin);
      const linhas = spkiB64.match(/.{1,64}/g) ?? [spkiB64];
      return `-----BEGIN PUBLIC KEY-----\n${linhas.join("\n")}\n-----END PUBLIC KEY-----`;
    }
  }
  return null;
}

/**
 * Converte uma assinatura ECDSA P-256 em formato ASN.1 DER (emitida pelo app Flutter)
 * ou IEEE P1363 bruto (64 bytes) para IEEE P1363 (64 bytes `r || s`) esperado por Web Crypto.
 */
export function converterAssinaturaEcdsaParaP1363(
  bytes: Uint8Array,
): Uint8Array | null {
  if (bytes.byteLength === 64) {
    return bytes;
  }
  if (bytes.byteLength < 8 || bytes[0] !== 0x30) {
    return null;
  }

  let offset = 1;
  const seqLen = bytes[offset++];
  if ((seqLen & 0x80) !== 0 || offset + seqLen !== bytes.byteLength) {
    return null;
  }

  const lerInteiro32 = (): Uint8Array | null => {
    if (offset + 2 > bytes.byteLength || bytes[offset++] !== 0x02) {
      return null;
    }
    const len = bytes[offset++];
    if (len === 0 || offset + len > bytes.byteLength) {
      return null;
    }
    let fatia = bytes.slice(offset, offset + len);
    offset += len;
    if (fatia[0] === 0x00 && fatia.length > 1) {
      fatia = fatia.slice(1);
    }
    if (fatia.length > 32) {
      return null;
    }
    const normalizado = new Uint8Array(32);
    normalizado.set(fatia, 32 - fatia.length);
    return normalizado;
  };

  const r = lerInteiro32();
  const s = lerInteiro32();
  if (!r || !s || offset !== bytes.byteLength) {
    return null;
  }

  const p1363 = new Uint8Array(64);
  p1363.set(r, 0);
  p1363.set(s, 32);
  return p1363;
}

/**
 * Verifica criptograficamente via Web Crypto API a assinatura ECDSA P-256 (`SHA-256`)
 * de `<SignatureValue>` sobre o bloco exato `<SignedInfo>...</SignedInfo>`.
 */
export async function verificarAssinaturaEcdsaSignedInfo(params: {
  signedInfoXml: string;
  signatureValueBase64: string;
  chavePublicaPem: string;
}): Promise<boolean> {
  const pemLimpo = params.chavePublicaPem
    .replace(/-----BEGIN PUBLIC KEY-----/g, "")
    .replace(/-----END PUBLIC KEY-----/g, "")
    .replace(/\s+/g, "");
  const spkiBytes = decodificarBase64PadraoParaBytes(pemLimpo);
  if (!spkiBytes) return false;

  const sigBruta = decodificarBase64PadraoParaBytes(params.signatureValueBase64);
  if (!sigBruta) return false;
  const sigP1363 = converterAssinaturaEcdsaParaP1363(sigBruta);
  if (!sigP1363) return false;

  try {
    const chavePublica = await crypto.subtle.importKey(
      "spki",
      spkiBytes as unknown as BufferSource,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    const bytesSignedInfo = new TextEncoder().encode(params.signedInfoXml);
    return await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      chavePublica,
      sigP1363 as unknown as BufferSource,
      bytesSignedInfo as unknown as BufferSource,
    );
  } catch {
    return false;
  }
}

/**
 * Verifica a integridade criptográfica completa de um pacote `.epub` do Fixalog:
 * 1. Existência de `META-INF/signatures.xml` e do elemento `<SignedInfo>...</SignedInfo>`
 * 2. Cobertura obrigatória de `OEBPS/relatorio.xhtml` (e `OEBPS/estilo.css` se presente) e
 *    correspondência exata de todos os `<DigestValue>` SHA-256 dos recursos internos
 * 3. Consistência entre `<X509Certificate>` e `<PublicKeyPem>` e verificação criptográfica
 *    ECDSA P-256 real de `<SignatureValue>` sobre `<SignedInfo>`
 * 4. Validação criptográfica do `<OidcIdToken>` OpenPubkey contra o JWKS oficial Google/Apple
 */
export async function verificarAssinaturaEpubXmlDsig(
  epubBytes: Uint8Array,
  indicePreCalculado?: MapaIndiceZipEpub,
  opcoes?: OpcoesVerificacaoAssinaturaEpub,
): Promise<ResultadoVerificacaoAssinaturaLaudo> {
  const falha = (
    motivoErro: string,
    parcial?: Partial<ResultadoVerificacaoAssinaturaLaudo>,
  ): ResultadoVerificacaoAssinaturaLaudo => ({
    valido: false,
    motivoErro,
    fingerprintChave: parcial?.fingerprintChave ?? "",
    chavePublicaPem: parcial?.chavePublicaPem ?? "",
    certificadoX509Pem: parcial?.certificadoX509Pem ?? "",
    atestadoOidcJwt: parcial?.atestadoOidcJwt ?? "",
    provedorOidc: parcial?.provedorOidc ?? "google",
    emailOidc: parcial?.emailOidc ?? "",
    nomeMantenedor: parcial?.nomeMantenedor ?? "",
    clubeMantenedor: null,
  });

  const indice = indicePreCalculado ?? extrairIndiceZipEpub(epubBytes);
  const sigBytes = await extrairArquivoDoEpub(
    epubBytes,
    "META-INF/signatures.xml",
    indice,
  );
  if (!sigBytes) {
    return falha("Arquivo META-INF/signatures.xml ausente no pacote EPUB 3.");
  }

  const xml = new TextDecoder().decode(sigBytes);
  const matchSignedInfo = xml.match(/<SignedInfo\b[^>]*>[\s\S]*?<\/SignedInfo>/);
  if (!matchSignedInfo) {
    return falha("Elemento <SignedInfo> ausente em META-INF/signatures.xml.");
  }
  const signedInfoXml = matchSignedInfo[0];

  const regexRef =
    /<Reference\s+URI="([^"]+)"[\s\S]*?<DigestValue>\s*([^<\s]+)\s*<\/DigestValue>[\s\S]*?<\/Reference>/g;
  const referencias: Array<{ uri: string; digestBase64: string }> = [];
  let matchRef: RegExpExecArray | null;
  while ((matchRef = regexRef.exec(signedInfoXml)) !== null) {
    referencias.push({
      uri: matchRef[1],
      digestBase64: matchRef[2].trim(),
    });
  }

  if (referencias.length === 0) {
    return falha(
      "Nenhuma referência assinada encontrada em META-INF/signatures.xml.",
    );
  }

  const urisAssinadas = new Set(referencias.map((r) => r.uri));
  if (!urisAssinadas.has("OEBPS/relatorio.xhtml")) {
    return falha(
      "O documento principal OEBPS/relatorio.xhtml não está coberto pela assinatura XML-DSig.",
    );
  }
  if (indice["OEBPS/estilo.css"] && !urisAssinadas.has("OEBPS/estilo.css")) {
    return falha(
      "A folha de estilos OEBPS/estilo.css presente no EPUB não está coberta pela assinatura XML-DSig.",
    );
  }

  for (const ref of referencias) {
    const bytesRecurso = await extrairArquivoDoEpub(epubBytes, ref.uri, indice);
    if (!bytesRecurso) {
      return falha(`Recurso assinado ausente no container EPUB: ${ref.uri}`);
    }
    const digestCalculado = await calcularSha256Base64(bytesRecurso);
    if (digestCalculado !== ref.digestBase64) {
      return falha(`Divergência de hash SHA-256 no recurso ${ref.uri}.`);
    }
  }

  const matchSigVal = xml.match(
    /<SignatureValue>\s*([^<\s]+)\s*<\/SignatureValue>/,
  );
  if (!matchSigVal || matchSigVal[1].trim().length < 16) {
    return falha(
      "SignatureValue ECDSA ausente ou inválido em META-INF/signatures.xml.",
    );
  }
  const signatureValueBase64 = matchSigVal[1].trim();

  const matchCert = xml.match(
    /<X509Certificate>\s*([\s\S]*?)\s*<\/X509Certificate>/,
  );
  const certBase64 = matchCert ? matchCert[1].trim() : "";
  const matchPubKey = xml.match(
    /<PublicKeyPem>\s*([\s\S]*?)\s*<\/PublicKeyPem>/,
  );

  const certificadoX509Pem = certBase64
    ? `-----BEGIN CERTIFICATE-----\n${certBase64}\n-----END CERTIFICATE-----`
    : "";
  const chavePublicaExtraidaX509 = certBase64
    ? extrairPublicKeyPemDeCertificadoX509(certBase64)
    : null;
  const pubKeyExplicita = matchPubKey ? matchPubKey[1].trim() : "";

  if (
    pubKeyExplicita &&
    chavePublicaExtraidaX509 &&
    pubKeyExplicita !== chavePublicaExtraidaX509
  ) {
    return falha(
      "Divergência entre <PublicKeyPem> e a chave pública ECDSA embutida em <X509Certificate>.",
    );
  }

  const chavePublicaPem = pubKeyExplicita || chavePublicaExtraidaX509 || "";
  if (!chavePublicaPem.includes("BEGIN PUBLIC KEY")) {
    return falha(
      "Chave pública ECDSA P-256 (SPKI PEM) ausente ou malformada em META-INF/signatures.xml.",
    );
  }

  const assinaturaEcdsaValida = await verificarAssinaturaEcdsaSignedInfo({
    signedInfoXml,
    signatureValueBase64,
    chavePublicaPem,
  });
  if (!assinaturaEcdsaValida) {
    return falha(
      "Assinatura criptográfica ECDSA P-256 (<SignatureValue>) inválida para o <SignedInfo> do pacote.",
      { chavePublicaPem, certificadoX509Pem },
    );
  }

  const matchOidc = xml.match(/<OidcIdToken>\s*([^<\s]+)\s*<\/OidcIdToken>/);
  if (!matchOidc) {
    return falha(
      "Atestado OIDC (<OidcIdToken>) ausente em META-INF/signatures.xml.",
      { chavePublicaPem, certificadoX509Pem },
    );
  }

  const atestadoOidcJwt = matchOidc[1].trim();
  const fingerprintCalculado = await calcularSha256Hex(chavePublicaPem.trim());
  const chaveJaVerificadaNoBanco = opcoes?.verificarChaveConfiavelNoBanco
    ? await opcoes.verificarChaveConfiavelNoBanco({
        fingerprintSha256: fingerprintCalculado,
        chavePublicaPem,
        atestadoOidcJwt,
      })
    : false;

  const resultadoOidc = await validarAtestadoOidcOpenPubkey({
    atestadoOidcJwt,
    chavePublicaPem,
    chaveJaVerificadaNoBanco,
    fetchFn: opcoes?.fetchFn,
  });

  if (!resultadoOidc.valido) {
    return falha(resultadoOidc.motivoErro ?? "Atestado OIDC inválido.", {
      fingerprintChave: resultadoOidc.fingerprintSha256,
      chavePublicaPem,
      certificadoX509Pem,
      atestadoOidcJwt,
      provedorOidc: resultadoOidc.provedorOidc,
      emailOidc: resultadoOidc.emailOidc,
      nomeMantenedor: resultadoOidc.nomeOidc,
    });
  }

  return {
    valido: true,
    fingerprintChave: resultadoOidc.fingerprintSha256,
    chavePublicaPem,
    certificadoX509Pem: certificadoX509Pem || chavePublicaPem,
    atestadoOidcJwt,
    provedorOidc: resultadoOidc.provedorOidc,
    emailOidc: resultadoOidc.emailOidc,
    nomeMantenedor: resultadoOidc.nomeOidc || "Mantenedor Verificado",
    clubeMantenedor: null,
  };
}
