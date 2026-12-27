// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  LinhaChavesUsuarioFixalog,
  LinhaLaudosFixalog,
  LinhaVersoesLaudoFixalog,
} from "../../../aresta_api/sql/generated/ts/fixalog_d1_sql.ts";
import type {
  AmbienteFixalog,
  BancoD1Fixalog,
  BucketR2Fixalog,
  CacheBordaFixalog,
  ContextoExecucaoFixalog,
  DeclaracaoPreparadaD1Fixalog,
  ListaObjetosR2Fixalog,
  ObjetoR2Fixalog,
  OpcoesRangeR2,
  ServicoWorkerFixalog,
  WorkersAiFixalog,
} from "../src/tipos.ts";

export type {
  AmbienteFixalog,
  BancoD1Fixalog,
  BucketR2Fixalog,
  CacheBordaFixalog,
  ContextoExecucaoFixalog,
  DeclaracaoPreparadaD1Fixalog,
  ListaObjetosR2Fixalog,
  ObjetoR2Fixalog,
  OpcoesRangeR2,
  ServicoWorkerFixalog,
  WorkersAiFixalog,
};

/**
 * Fake determinístico em memória do banco D1 compartilhado `aresta-catalogo`
 * para as tabelas `chaves_usuario_fixalog`, `laudos_fixalog` e `versoes_laudo_fixalog`.
 */
export class BancoD1FixalogFake implements BancoD1Fixalog {
  readonly chaves = new Map<string, LinhaChavesUsuarioFixalog>();
  readonly laudos = new Map<string, LinhaLaudosFixalog>();
  readonly versoes = new Map<string, LinhaVersoesLaudoFixalog>();
  deveFalhar = false;

  private static chaveVersao(idSessao: string, versao: number): string {
    return `${idSessao}#v${versao}`;
  }

  prepare(query: string): DeclaracaoPreparadaD1Fixalog {
    const sqlNormalizado = query.replace(/\s+/g, " ").trim();
    let params: unknown[] = [];

    const executarMutacao = (): { success: boolean } => {
      if (this.deveFalhar) {
        throw new Error("Falha simulada no D1.");
      }
      const sqlUpper = sqlNormalizado.toUpperCase();

      if (sqlUpper.includes("INSERT") && sqlUpper.includes("CHAVES_USUARIO_FIXALOG")) {
        const linha: LinhaChavesUsuarioFixalog = {
          fingerprint_sha256: String(params[0]),
          user_id: String(params[1]),
          chave_publica_pem: String(params[2]),
          certificado_x509_pem: String(params[3]),
          atestado_oidc_jwt: String(params[4]),
          provedor_oidc: String(params[5]),
          nome_declarado: String(params[6]),
          clube_declarado: params[7] == null ? null : String(params[7]),
          criado_em: String(params[8]),
        };
        this.chaves.set(linha.fingerprint_sha256, linha);
        return { success: true };
      }

      if (sqlUpper.includes("INSERT") && sqlUpper.includes("LAUDOS_FIXALOG")) {
        const linha: LinhaLaudosFixalog = {
          id_sessao: String(params[0]),
          user_id: String(params[1]),
          categoria: String(params[2]),
          id_protocolo: String(params[3]),
          titulo: String(params[4]),
          escalada_uid: params[5] == null ? null : String(params[5]),
          latitude: params[6] == null ? null : Number(params[6]),
          longitude: params[7] == null ? null : Number(params[7]),
          versao_atual: Number(params[8]),
          criado_em: String(params[9]),
          atualizado_em: String(params[10]),
        };
        this.laudos.set(linha.id_sessao, linha);
        return { success: true };
      }

      if (sqlUpper.includes("UPDATE LAUDOS_FIXALOG")) {
        const idSessao = String(params[params.length - 1]);
        const existente = this.laudos.get(idSessao);
        if (existente) {
          existente.titulo = String(params[0]);
          existente.escalada_uid = params[1] == null ? null : String(params[1]);
          existente.latitude = params[2] == null ? null : Number(params[2]);
          existente.longitude = params[3] == null ? null : Number(params[3]);
          existente.versao_atual = Number(params[4]);
          existente.atualizado_em = String(params[5]);
        }
        return { success: true };
      }

      if (sqlUpper.includes("INSERT") && sqlUpper.includes("VERSOES_LAUDO_FIXALOG")) {
        const possuiColunasProgresso = params.length >= 15;
        const linha: LinhaVersoesLaudoFixalog = {
          id_sessao: String(params[0]),
          versao: Number(params[1]),
          r2_key: String(params[2]),
          tamanho_bytes: Number(params[3]),
          hash_epub_sha256: String(params[4]),
          fingerprint_chave: String(params[5]),
          nome_mantenedor: String(params[6]),
          clube_mantenedor: params[7] == null ? null : String(params[7]),
          indices_zip_json: String(params[8]),
          materiais_referenciados_json: String(params[9]),
          status_moderacao: String(params[10]),
          motivo_moderacao: params[11] == null ? null : String(params[11]),
          verificacao_concluida: possuiColunasProgresso ? Number(params[12]) : 0,
          verificacao_total: possuiColunasProgresso ? Number(params[13]) : 1,
          criado_em: String(possuiColunasProgresso ? params[14] : params[12]),
        };
        this.versoes.set(
          BancoD1FixalogFake.chaveVersao(linha.id_sessao, linha.versao),
          linha,
        );
        return { success: true };
      }

      if (
        sqlUpper.includes(
          "UPDATE VERSOES_LAUDO_FIXALOG SET VERIFICACAO_CONCLUIDA",
        )
      ) {
        const concluida = Number(params[0]);
        const total = Number(params[1]);
        const idSessao = String(params[2]);
        const versao = Number(params[3]);
        const existente = this.versoes.get(
          BancoD1FixalogFake.chaveVersao(idSessao, versao),
        );
        if (existente) {
          existente.verificacao_concluida = concluida;
          existente.verificacao_total = total;
        }
        return { success: true };
      }

      if (sqlUpper.includes("UPDATE VERSOES_LAUDO_FIXALOG SET STATUS_MODERACAO")) {
        const novoStatus = String(params[0]);
        const motivo = params[1] == null ? null : String(params[1]);
        const possuiProgresso = params.length >= 6;
        const idSessao = String(params[possuiProgresso ? 4 : 2]);
        const versao = Number(params[possuiProgresso ? 5 : 3]);
        const existente = this.versoes.get(
          BancoD1FixalogFake.chaveVersao(idSessao, versao),
        );
        if (existente) {
          existente.status_moderacao = novoStatus;
          existente.motivo_moderacao = motivo;
          if (possuiProgresso) {
            existente.verificacao_concluida = Number(params[2]);
            existente.verificacao_total = Number(params[3]);
          }
        }
        return { success: true };
      }

      if (sqlUpper.includes("DELETE FROM VERSOES_LAUDO_FIXALOG WHERE ID_SESSAO = ? AND VERSAO = ?")) {
        const idSessao = String(params[0]);
        const versao = Number(params[1]);
        this.versoes.delete(BancoD1FixalogFake.chaveVersao(idSessao, versao));
        return { success: true };
      }

      if (sqlUpper.includes("DELETE FROM VERSOES_LAUDO_FIXALOG WHERE ID_SESSAO = ?")) {
        const idSessao = String(params[0]);
        for (const k of Array.from(this.versoes.keys())) {
          if (k.startsWith(`${idSessao}#v`)) {
            this.versoes.delete(k);
          }
        }
        return { success: true };
      }

      if (sqlUpper.includes("DELETE FROM LAUDOS_FIXALOG WHERE ID_SESSAO = ?")) {
        const idSessao = String(params[0]);
        this.laudos.delete(idSessao);
        return { success: true };
      }

      return { success: true };
    };

    const executarSelecao = <T>(): T[] => {
      if (this.deveFalhar) {
        throw new Error("Falha simulada no D1.");
      }
      const sqlUpper = sqlNormalizado.toUpperCase();

      if (sqlUpper.includes("FROM CHAVES_USUARIO_FIXALOG WHERE FINGERPRINT_SHA256")) {
        const fp = String(params[0]);
        const encontrado = this.chaves.get(fp);
        return (encontrado ? [encontrado] : []) as unknown as T[];
      }

      if (sqlUpper.includes("COUNT(DISTINCT ID_SESSAO)") && sqlUpper.includes("VERSOES_LAUDO_FIXALOG")) {
        const fp = String(params[0]);
        const sessoesDistintas = new Set<string>();
        for (const v of this.versoes.values()) {
          if (v.fingerprint_chave === fp) {
            sessoesDistintas.add(v.id_sessao);
          }
        }
        return [{ total: sessoesDistintas.size }] as unknown as T[];
      }

      if (sqlUpper.includes("INNER JOIN VERSOES_LAUDO_FIXALOG") && sqlUpper.includes("STATUS_MODERACAO = 'ATIVO'")) {
        const ativos: Array<{ id_sessao: string; atualizado_em: string }> = [];
        for (const l of this.laudos.values()) {
          const v = this.versoes.get(
            BancoD1FixalogFake.chaveVersao(l.id_sessao, l.versao_atual ?? 1),
          );
          if (v && v.status_moderacao === "ativo") {
            ativos.push({
              id_sessao: l.id_sessao,
              atualizado_em: l.atualizado_em,
            });
          }
        }
        return ativos as unknown as T[];
      }

      if (sqlUpper.includes("FROM LAUDOS_FIXALOG WHERE ID_SESSAO")) {
        const id = String(params[0]);
        const encontrado = this.laudos.get(id);
        return (encontrado ? [encontrado] : []) as unknown as T[];
      }

      if (sqlUpper.includes("FROM LAUDOS_FIXALOG WHERE USER_ID")) {
        const userId = String(params[0]);
        const lista = Array.from(this.laudos.values()).filter(
          (l) => l.user_id === userId,
        );
        return lista as unknown as T[];
      }

      if (
        sqlUpper.includes(
          "FROM VERSOES_LAUDO_FIXALOG WHERE ID_SESSAO = ? AND HASH_EPUB_SHA256 = ?",
        )
      ) {
        const id = String(params[0]);
        const hash = String(params[1]).toLowerCase();
        const encontrado = Array.from(this.versoes.values()).find(
          (v) =>
            v.id_sessao === id && v.hash_epub_sha256.toLowerCase() === hash,
        );
        return (encontrado ? [encontrado] : []) as unknown as T[];
      }

      if (
        sqlUpper.includes("FROM VERSOES_LAUDO_FIXALOG WHERE ID_SESSAO = ? AND VERSAO = ?")
      ) {
        const id = String(params[0]);
        const versao = Number(params[1]);
        const encontrado = this.versoes.get(
          BancoD1FixalogFake.chaveVersao(id, versao),
        );
        return (encontrado ? [encontrado] : []) as unknown as T[];
      }

      if (sqlUpper.includes("FROM VERSOES_LAUDO_FIXALOG WHERE ID_SESSAO = ?")) {
        const id = String(params[0]);
        const lista = Array.from(this.versoes.values())
          .filter((v) => v.id_sessao === id)
          .sort((a, b) => a.versao - b.versao);
        return lista as unknown as T[];
      }

      if (
        sqlUpper.includes(
          "FROM VERSOES_LAUDO_FIXALOG WHERE STATUS_MODERACAO = 'EM_ANALISE'",
        )
      ) {
        const pendentes = Array.from(this.versoes.values()).filter(
          (v) => v.status_moderacao === "em_analise",
        );
        return pendentes as unknown as T[];
      }

      return [];
    };

    const statement: DeclaracaoPreparadaD1Fixalog = {
      bind(...valores: unknown[]) {
        params = valores;
        return statement;
      },
      async run() {
        return executarMutacao();
      },
      async first<T = Record<string, unknown>>() {
        const itens = executarSelecao<T>();
        return itens.length > 0 ? itens[0] : null;
      },
      async all<T = Record<string, unknown>>() {
        return { results: executarSelecao<T>() };
      },
    };
    return statement;
  }
}

/**
 * Fake determinístico em memória do Cloudflare R2 (`fixalog-laudos`) com
 * suporte real a fatiamento parcial de bytes (`range: { offset, length }`),
 * listagem por prefixo e exclusão de objetos temporários de staging.
 */
export class BucketR2FixalogFake implements BucketR2Fixalog {
  readonly objetos = new Map<string, Uint8Array>();
  readonly datasUpload = new Map<string, Date>();

  async put(chave: string, valor: Uint8Array): Promise<void> {
    this.objetos.set(chave, new Uint8Array(valor));
    this.datasUpload.set(chave, new Date());
  }

  definirDataUpload(chave: string, data: Date): void {
    this.datasUpload.set(chave, data);
  }

  async get(
    chave: string,
    opcoes?: OpcoesRangeR2,
  ): Promise<ObjetoR2Fixalog | null> {
    const completo = this.objetos.get(chave);
    if (!completo) {
      return null;
    }

    let fatia = completo;
    if (opcoes?.range) {
      const inicio = Math.max(0, opcoes.range.offset);
      const fim = Math.min(completo.byteLength, inicio + opcoes.range.length);
      fatia = completo.slice(inicio, fim);
    }

    return {
      size: completo.byteLength,
      async arrayBuffer(): Promise<ArrayBuffer> {
        return fatia.buffer.slice(
          fatia.byteOffset,
          fatia.byteOffset + fatia.byteLength,
        ) as ArrayBuffer;
      },
    };
  }

  async delete(chave: string | string[]): Promise<void> {
    const lista = Array.isArray(chave) ? chave : [chave];
    for (const item of lista) {
      this.objetos.delete(item);
      this.datasUpload.delete(item);
    }
  }

  async list(opcoes?: { prefix?: string }): Promise<ListaObjetosR2Fixalog> {
    const prefixo = opcoes?.prefix ?? "";
    const objects: Array<{ key: string; size: number; uploaded?: Date }> = [];
    for (const [key, bytes] of this.objetos.entries()) {
      if (key.startsWith(prefixo)) {
        objects.push({
          key,
          size: bytes.byteLength,
          uploaded: this.datasUpload.get(key) ?? new Date(),
        });
      }
    }
    objects.sort((a, b) => a.key.localeCompare(b.key));
    return { objects };
  }
}

/**
 * Fake determinístico do Cloudflare Workers AI (`@cf/meta/llama-3.2-11b-vision-instruct`).
 */
export class WorkersAiFixalogFake implements WorkersAiFixalog {
  respostasConfiguradas: string[] = [];
  respostaPadrao = "SAFE";
  deveFalhar = false;
  exigirAgreeNaPrimeiraChamada = false;
  licencaAceita = false;
  readonly chamadas: Array<{ modelo: string; entrada: Record<string, unknown> }> = [];

  async run(
    modelo: string,
    entrada: Record<string, unknown>,
  ): Promise<{ response?: string; description?: string }> {
    this.chamadas.push({ modelo, entrada });
    if (entrada.prompt === "agree") {
      this.licencaAceita = true;
      throw new Error(
        "5016: Thank you for agreeing to this model's terms. You may now use the model.",
      );
    }
    if (this.exigirAgreeNaPrimeiraChamada && !this.licencaAceita) {
      throw new Error(
        "AiError: 5016: Prior to using this model, you must submit the prompt 'agree'.",
      );
    }
    if (this.deveFalhar) {
      throw new Error("Falha simulada no Workers AI.");
    }
    const proxima =
      this.respostasConfiguradas.length > 0
        ? this.respostasConfiguradas.shift()!
        : this.respostaPadrao;
    return { response: proxima };
  }
}

/**
 * Fake determinístico em memória do Cache de Borda (`caches.default`) da Cloudflare.
 */
export class CacheBordaFixalogFake implements CacheBordaFixalog {
  readonly entradas = new Map<string, { status: number; headers: Array<[string, string]>; body: Uint8Array }>();
   leiturasHit = 0;

  async match(chaveUrl: string): Promise<Response | undefined> {
    const item = this.entradas.get(chaveUrl);
    if (!item) {
      return undefined;
    }
    this.leiturasHit++;
    return new Response(new Uint8Array(item.body), {
      status: item.status,
      headers: item.headers,
    });
  }

  async put(chaveUrl: string, resposta: Response): Promise<void> {
    const clone = resposta.clone();
    const body = new Uint8Array(await clone.arrayBuffer());
    const headers: Array<[string, string]> = [];
    clone.headers.forEach((v, k) => headers.push([k, v]));
    this.entradas.set(chaveUrl, {
      status: clone.status,
      headers,
      body,
    });
  }

  async delete(chaveUrl: string): Promise<boolean> {
    return this.entradas.delete(chaveUrl);
  }
}

/**
 * Par de chaves RSA-2048 efêmero em memória para assinar e validar JWTs RS256 (JWKS) em testes.
 */
interface ParChavesJwksTeste {
  kid: string;
  privateKey: CryptoKey;
  jwkPublico: Record<string, unknown>;
}

interface ConjuntoJwksTesteFixalog {
  google: ParChavesJwksTeste;
  apple: ParChavesJwksTeste;
  appCheck: ParChavesJwksTeste;
}

let cacheConjuntoJwksTeste: Promise<ConjuntoJwksTesteFixalog> | null = null;

function codificarBase64UrlBytes(bytes: Uint8Array): string {
  let binario = "";
  for (const b of bytes) {
    binario += String.fromCharCode(b);
  }
  return btoa(binario).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function codificarBase64PadraoBytes(bytes: Uint8Array): string {
  let binario = "";
  for (const b of bytes) {
    binario += String.fromCharCode(b);
  }
  return btoa(binario);
}

async function calcularSha256HexTeste(entrada: string | Uint8Array): Promise<string> {
  const bytes = typeof entrada === "string" ? new TextEncoder().encode(entrada) : entrada;
  const buf = await crypto.subtle.digest("SHA-256", bytes as unknown as BufferSource);
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function gerarParRsaJwksTeste(kid: string): Promise<ParChavesJwksTeste> {
  const par = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const jwk = (await crypto.subtle.exportKey("jwk", par.publicKey)) as Record<string, unknown>;
  return {
    kid,
    privateKey: par.privateKey,
    jwkPublico: {
      kty: jwk.kty,
      n: jwk.n,
      e: jwk.e,
      alg: "RS256",
      use: "sig",
      kid,
    },
  };
}

/**
 * Retorna o conjunto cacheado de chaves RSA-2048 (Google OIDC, Apple OIDC e Firebase App Check)
 * usado pelo `AmbienteFixalogFake` para servir endpoints JWKS reais em testes determinísticos.
 */
export function obterConjuntoJwksTesteFixalog(): Promise<ConjuntoJwksTesteFixalog> {
  if (!cacheConjuntoJwksTeste) {
    cacheConjuntoJwksTeste = Promise.all([
      gerarParRsaJwksTeste("google-oidc-kid-teste-1"),
      gerarParRsaJwksTeste("apple-oidc-kid-teste-1"),
      gerarParRsaJwksTeste("firebase-appcheck-kid-teste-1"),
    ]).then(([google, apple, appCheck]) => ({ google, apple, appCheck }));
  }
  return cacheConjuntoJwksTeste;
}

/**
 * Assina um JWT RS256 real usando uma chave privada RSA de teste.
 */
export async function assinarJwtRs256Teste(
  par: ParChavesJwksTeste,
  payload: Record<string, unknown>,
  headerExtra?: Record<string, unknown>,
): Promise<string> {
  const encoder = new TextEncoder();
  const headerB64 = codificarBase64UrlBytes(
    encoder.encode(
      JSON.stringify({
        alg: "RS256",
        typ: "JWT",
        kid: par.kid,
        ...(headerExtra ?? {}),
      }),
    ),
  );
  const payloadB64 = codificarBase64UrlBytes(encoder.encode(JSON.stringify(payload)));
  const entrada = `${headerB64}.${payloadB64}`;
  const sigBuf = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    par.privateKey,
    encoder.encode(entrada),
  );
  return `${entrada}.${codificarBase64UrlBytes(new Uint8Array(sigBuf))}`;
}

/**
 * Converte assinatura ECDSA P-256 em formato IEEE P1363 (64 bytes `r || s`) para ASN.1 DER
 * (`SEQUENCE { INTEGER r, INTEGER s }`), idêntico ao formato emitido pelo app Flutter (`basic_utils`).
 */
export function converterP1363ParaAsn1DerTeste(assinaturaP1363: Uint8Array): Uint8Array {
  if (assinaturaP1363.byteLength !== 64) {
    throw new Error("Assinatura ECDSA P-256 P1363 deve conter exatamente 64 bytes.");
  }
  const codificarInteiroAsn1 = (parte: Uint8Array): Uint8Array => {
    let inicio = 0;
    while (inicio < parte.length - 1 && parte[inicio] === 0x00) {
      inicio++;
    }
    const semZeros = parte.slice(inicio);
    const precisaPrefixoZero = (semZeros[0] & 0x80) !== 0;
    const corpo = precisaPrefixoZero
      ? new Uint8Array([0x00, ...semZeros])
      : semZeros;
    return new Uint8Array([0x02, corpo.length, ...corpo]);
  };

  const rDer = codificarInteiroAsn1(assinaturaP1363.slice(0, 32));
  const sDer = codificarInteiroAsn1(assinaturaP1363.slice(32, 64));
  const tamanhoSeq = rDer.length + sDer.length;
  return new Uint8Array([0x30, tamanhoSeq, ...rDer, ...sDer]);
}

/**
 * Identidade criptográfica completa gerada com Web Crypto real (ECDSA P-256 + OIDC RS256 + App Check RS256)
 * para testes comportamentais do Fixalog Worker.
 */
export interface TokensAssinadosTesteFixalog {
  userId: string;
  email: string;
  nome: string;
  jwtSupabase: string;
  tokenAppCheck: string;
  atestadoOidcJwt: string;
  chavePublicaPem: string;
  certificadoX509Base64: string;
  certificadoX509Pem: string;
  fingerprintSha256: string;
  chavePrivadaEcdsa: CryptoKey;
  assinarSignedInfoXml(signedInfoXml: string, formato?: "der" | "p1363"): Promise<string>;
}

/**
 * Utilitário `test-only` para construir tokens JWT reais (App Check RS256, OIDC OpenPubkey RS256),
 * par de chaves ECDSA P-256 real e assinador XML-DSig compatível com o aplicativo Fixalog.
 */
export async function construirTokensAssinadosTeste(opcoes?: {
  userId?: string;
  email?: string;
  nome?: string;
  provedor?: "google" | "apple";
  audienceOidc?: string;
  parChavesEcdsa?: CryptoKeyPair;
  expAppCheckSegundos?: number;
  audienceAppCheck?: string[];
  env?: AmbienteFixalogFake;
}): Promise<TokensAssinadosTesteFixalog> {
  const userId = opcoes?.userId ?? "usr_teste_1";
  const email = opcoes?.email ?? "renato@arestaclimb.com";
  const nome = opcoes?.nome ?? "Renato Ferreira";
  const provedor = opcoes?.provedor ?? "google";

  const parEcdsa =
    opcoes?.parChavesEcdsa ??
    (await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    ));

  const spkiBytes = new Uint8Array(
    await crypto.subtle.exportKey("spki", parEcdsa.publicKey),
  );
  const spkiB64 = codificarBase64PadraoBytes(spkiBytes);
  const linhasSpki = spkiB64.match(/.{1,64}/g) ?? [spkiB64];
  const chavePublicaPem = `-----BEGIN PUBLIC KEY-----\n${linhasSpki.join("\n")}\n-----END PUBLIC KEY-----`;

  // Monta bloco DER contendo cabeçalho X.509 sintético + SPKI P-256 (91 bytes) real + sufixo
  const certDer = new Uint8Array(40 + spkiBytes.byteLength + 64);
  certDer.set([0x30, 0x82, 0x01, 0x20], 0);
  certDer.set(spkiBytes, 40);
  certDer.set([0x03, 0x40, 0x00], 40 + spkiBytes.byteLength);
  const certificadoX509Base64 = codificarBase64PadraoBytes(certDer);
  const certificadoX509Pem = `-----BEGIN CERTIFICATE-----\n${certificadoX509Base64}\n-----END CERTIFICATE-----`;

  const fingerprintSha256 = await calcularSha256HexTeste(chavePublicaPem.trim());
  const hashNonce = await calcularSha256HexTeste(fingerprintSha256);

  const jwks = await obterConjuntoJwksTesteFixalog();
  const agoraSegundos = Math.floor(Date.now() / 1000);

  const issOidc =
    provedor === "apple"
      ? "https://appleid.apple.com"
      : "https://accounts.google.com";
  const audOidc =
    opcoes?.audienceOidc ??
    (provedor === "apple"
      ? "com.arestaclimb.fixalog"
      : "1025411452942-l2dbk6vrt52di1ql7lm4u65i0ndvodes.apps.googleusercontent.com");

  const atestadoOidcJwt = await assinarJwtRs256Teste(
    provedor === "apple" ? jwks.apple : jwks.google,
    {
      iss: issOidc,
      aud: audOidc,
      sub: `oidc_${userId}`,
      email,
      name: nome,
      nonce: hashNonce,
      iat: agoraSegundos - 60,
      exp: agoraSegundos + 3600,
    },
  );

  const tokenAppCheck = await assinarJwtRs256Teste(jwks.appCheck, {
    iss: "https://firebaseappcheck.googleapis.com/1025411452942",
    aud: opcoes?.audienceAppCheck ?? ["projects/1025411452942", "projects/fixalog"],
    sub: "1:1025411452942:android:3161d968aec1b093d92c5f",
    iat: agoraSegundos - 30,
    exp: opcoes?.expAppCheckSegundos ?? agoraSegundos + 3600,
  });

  const jwtSupabase = await assinarJwtRs256Teste(jwks.google, {
    sub: userId,
    email,
    role: "authenticated",
    iat: agoraSegundos - 30,
    exp: agoraSegundos + 3600,
  });

  if (opcoes?.env) {
    opcoes.env.registrarUsuarioSupabase(jwtSupabase, { id: userId, email });
  }

  return {
    userId,
    email,
    nome,
    jwtSupabase,
    tokenAppCheck,
    atestadoOidcJwt,
    chavePublicaPem,
    certificadoX509Base64,
    certificadoX509Pem,
    fingerprintSha256,
    chavePrivadaEcdsa: parEcdsa.privateKey,
    async assinarSignedInfoXml(
      signedInfoXml: string,
      formato: "der" | "p1363" = "der",
    ): Promise<string> {
      const p1363Buf = await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        parEcdsa.privateKey,
        new TextEncoder().encode(signedInfoXml),
      );
      const p1363 = new Uint8Array(p1363Buf);
      const bytesFinal =
        formato === "der" ? converterP1363ParaAsn1DerTeste(p1363) : p1363;
      return codificarBase64PadraoBytes(bytesFinal);
    },
  };
}

/**
 * Construtor utilitário de ambiente Fake completo para testes do Worker `fixalog`.
 */
export class AmbienteFixalogFake implements AmbienteFixalog {
  readonly DB = new BancoD1FixalogFake();
  readonly LAUDOS_BUCKET = new BucketR2FixalogFake();
  readonly AI = new WorkersAiFixalogFake();
  readonly cacheBorda = new CacheBordaFixalogFake();
  readonly ALERTA_URL = "https://alertas.arestaclimb.com/api/v1/alertas";
  ALERTAS_INTERNAL_TOKEN?: string = "token_interno_alertas_fixalog_teste_32b";
  FIXALOG_INTERNAL_HMAC_SECRET?: string = "segredo_hmac_interno_fixalog_teste_32b";
  FIREBASE_PROJECT_ID?: string = "fixalog";
  SUPABASE_URL?: string = "https://yzkhiaoqtxvvcyyuwmqg.supabase.co";
  SUPABASE_PUBLISHABLE_KEY?: string = "sb_publishable_teste_fixalog";
  SENTRY_DSN?: string = "https://chave_publica_fake@o1.ingest.us.sentry.io/4512313384239104";
  SELF?: ServicoWorkerFixalog;
  readonly requisicoesExternas: Array<{ url: string; init?: RequestInit }> = [];
  readonly promessasBackground: Promise<unknown>[] = [];
  readonly usuariosSupabase = new Map<
    string,
    { id: string; email?: string; banned_until?: string | null }
  >();
  statusSubrequisicaoCsam = 200;
  statusWebhookAlerta = 200;
  erroRedeWebhookAlerta = false;

  registrarUsuarioSupabase(
    jwt: string,
    usuario: { id: string; email?: string; banned_until?: string | null },
  ): void {
    this.usuariosSupabase.set(jwt, usuario);
  }

  readonly fetchExterno = async (
    url: string,
    init?: RequestInit,
  ): Promise<Response> => {
    this.requisicoesExternas.push({ url, init });
    if (url.includes("/__csam_scan/")) {
      return new Response(
        this.statusSubrequisicaoCsam === 451 ? "CSAM Blocked" : "OK",
        { status: this.statusSubrequisicaoCsam },
      );
    }
    if (url === "https://firebaseappcheck.googleapis.com/v1/jwks") {
      const jwks = await obterConjuntoJwksTesteFixalog();
      return new Response(
        JSON.stringify({ keys: [jwks.appCheck.jwkPublico] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url === "https://www.googleapis.com/oauth2/v3/certs") {
      const jwks = await obterConjuntoJwksTesteFixalog();
      return new Response(
        JSON.stringify({ keys: [jwks.google.jwkPublico] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url === "https://appleid.apple.com/auth/keys") {
      const jwks = await obterConjuntoJwksTesteFixalog();
      return new Response(
        JSON.stringify({ keys: [jwks.apple.jwkPublico] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/auth/v1/user")) {
      const headers = new Headers(init?.headers);
      const apikey = headers.get("apikey") ?? "";
      const auth = headers.get("Authorization") ?? "";
      const match = auth.match(/^Bearer\s+(.+)$/i);
      const token = match ? match[1].trim() : "";
      const usuario = apikey && token ? this.usuariosSupabase.get(token) : undefined;
      if (!usuario) {
        return new Response(JSON.stringify({ error: "invalid_jwt" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify(usuario), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url === this.ALERTA_URL) {
      if (this.erroRedeWebhookAlerta) {
        throw new Error("Falha de rede simulada no webhook de alertas");
      }
      return new Response(JSON.stringify({ recebido: true }), {
        status: this.statusWebhookAlerta,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes(".sentry.io/api/") && url.endsWith("/envelope/")) {
      return new Response(JSON.stringify({ id: "fake-sentry-event" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw new Error(
      `AmbienteFixalogFake.fetchExterno: URL não registrada no fake: ${url}`,
    );
  };

  readonly contexto: ContextoExecucaoFixalog = {
    waitUntil: (promessa: Promise<unknown>) => {
      this.promessasBackground.push(promessa);
    },
  };

  async aguardarTarefasBackground(): Promise<void> {
    while (this.promessasBackground.length > 0) {
      const lote = this.promessasBackground.splice(
        0,
        this.promessasBackground.length,
      );
      await Promise.all(lote);
    }
  }
}

/**
 * Constrói um container `.mp4` sintético em memória contendo hierarquia real de átomos
 * `ftyp` -> `moov` -> `trak` -> `stbl` -> `stss` e `mdat` para testes determinísticos.
 */
export function construirMp4ComAtomosStssTeste(
  amostrasStss: number[],
  payloadMdat: Uint8Array = new Uint8Array(256),
): Uint8Array {
  const encoder = new TextEncoder();

  function criarAtomo(tipo: string, conteudo: Uint8Array): Uint8Array {
    const total = 8 + conteudo.byteLength;
    const buffer = new Uint8Array(total);
    const view = new DataView(buffer.buffer);
    view.setUint32(0, total, false);
    buffer.set(encoder.encode(tipo.slice(0, 4)), 4);
    buffer.set(conteudo, 8);
    return buffer;
  }

  const corpoStss = new Uint8Array(8 + amostrasStss.length * 4);
  const viewStss = new DataView(corpoStss.buffer);
  viewStss.setUint32(0, 0, false); // version + flags
  viewStss.setUint32(4, amostrasStss.length, false);
  amostrasStss.forEach((amostra, idx) => {
    viewStss.setUint32(8 + idx * 4, amostra, false);
  });

  const atomoStss = criarAtomo("stss", corpoStss);
  const atomoStbl = criarAtomo("stbl", atomoStss);
  const atomoTrak = criarAtomo("trak", atomoStbl);
  const atomoMoov = criarAtomo("moov", atomoTrak);
  const atomoFtyp = criarAtomo("ftyp", encoder.encode("isom0000"));
  const atomoMdat = criarAtomo("mdat", payloadMdat);

  const resultado = new Uint8Array(
    atomoFtyp.byteLength + atomoMoov.byteLength + atomoMdat.byteLength,
  );
  resultado.set(atomoFtyp, 0);
  resultado.set(atomoMoov, atomoFtyp.byteLength);
  resultado.set(atomoMdat, atomoFtyp.byteLength + atomoMoov.byteLength);
  return resultado;
}
