// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import type {
  InterfacePublicadorR2,
  RequisicaoPublicarObjetoR2,
  RespostaPublicarObjetoR2,
} from "./publicador_r2_fake.ts";

export type {
  InterfacePublicadorR2,
  RequisicaoPublicarObjetoR2,
  RespostaPublicarObjetoR2,
};

const ENCODER_UTF8 = new TextEncoder();
const REGIAO_R2 = "auto";
const SERVICO_S3 = "s3";
/** Timeout HTTP padrão para `PutObject` no R2 (folga para arquivos diários `.json.gz` do Data Lake). */
export const TIMEOUT_R2_PADRAO_MS = 20_000;

export interface OpcoesPublicadorR2SigV4 {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Sobrescrita opcional da URL base (ex.: servidor `node:http` local em testes de fronteira). */
  urlBaseSobrescrita?: string;
  relogio?: () => Date;
  fetchFn?: typeof fetch;
  /** Timeout HTTP por operação `PutObject` (padrão `20_000 ms`). */
  timeoutMs?: number;
}

/**
 * Codifica um segmento de caminho conforme RFC 3986 exigido pelo AWS Signature Version 4
 * (incluindo `=` -> `%3D` e `!'()*`, evitando `SignatureDoesNotMatch` nas chaves particionadas `ano=AAAA/...`).
 */
function codificarSegmentoRfc3986(segmento: string): string {
  return encodeURIComponent(segmento).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** Monta o `CanonicalURI` path-style `/<bucket>/<chave>` codificado segmento a segmento em RFC 3986. */
export function codificarCaminhoRfc3986(bucket: string, chave: string): string {
  const segmentosChave = chave
    .replace(/^\/+/, "")
    .split("/")
    .filter((s) => s.length > 0)
    .map(codificarSegmentoRfc3986);
  return `/${codificarSegmentoRfc3986(bucket)}/${segmentosChave.join("/")}`;
}

/** Calcula o digest SHA-256 em hexadecimal minúsculo usando Web Crypto API nativa. */
export async function calcularSha256Hex(dados: Uint8Array): Promise<string> {
  const copia = new Uint8Array(dados);
  const hash = await crypto.subtle.digest("SHA-256", copia);
  return bytesParaHex(new Uint8Array(hash));
}

async function hmacSha256(
  chave: Uint8Array,
  dados: string,
): Promise<Uint8Array> {
  const copiaChave = new Uint8Array(chave);
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    copiaChave,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const assinatura = await crypto.subtle.sign(
    "HMAC",
    cryptoKey,
    ENCODER_UTF8.encode(dados),
  );
  return new Uint8Array(assinatura);
}

function bytesParaHex(bytes: Uint8Array): string {
  let hex = "";
  for (const b of bytes) {
    hex += b.toString(16).padStart(2, "0");
  }
  return hex;
}

function formatarDataAmz(agora: Date): { amzDate: string; dataCurta: string } {
  const iso = agora.toISOString().replace(/[:-]|\.\d{3}/g, "");
  return {
    amzDate: iso,
    dataCurta: iso.slice(0, 8),
  };
}

/**
 * Cliente S3 `PutObject` para Cloudflare R2 assinado com AWS Signature Version 4
 * usando exclusivamente a Web Crypto API nativa do Deno (zero SDK externo pesado).
 */
export class PublicadorR2SigV4 implements InterfacePublicadorR2 {
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;
  private readonly urlBase: string;
  private readonly host: string;
  private readonly relogio: () => Date;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly cacheChaveAssinatura = new Map<string, CryptoKey>();

  constructor(opcoes: OpcoesPublicadorR2SigV4) {
    const accountId = opcoes.accountId.trim();
    const accessKeyId = opcoes.accessKeyId.trim();
    const secretAccessKey = opcoes.secretAccessKey.trim();
    if (!accountId || !accessKeyId || !secretAccessKey) {
      throw new Error(
        "Credenciais R2 incompletas: R2_DINAMICO_ACCOUNT_ID, R2_DINAMICO_ACCESS_KEY_ID e R2_DINAMICO_SECRET_ACCESS_KEY são obrigatórias.",
      );
    }

    this.accessKeyId = accessKeyId;
    this.secretAccessKey = secretAccessKey;
    const baseBruta =
      opcoes.urlBaseSobrescrita?.trim() ||
      `https://${accountId}.r2.cloudflarestorage.com`;
    this.urlBase = baseBruta.replace(/\/+$/, "");
    this.host = new URL(this.urlBase).host;
    this.relogio = opcoes.relogio ?? (() => new Date());
    this.fetchFn = opcoes.fetchFn ?? fetch;
    this.timeoutMs = opcoes.timeoutMs ?? TIMEOUT_R2_PADRAO_MS;
  }

  private async obterChaveAssinatura(dataCurta: string): Promise<CryptoKey> {
    const emCache = this.cacheChaveAssinatura.get(dataCurta);
    if (emCache) return emCache;

    const kData = await hmacSha256(
      ENCODER_UTF8.encode(`AWS4${this.secretAccessKey}`),
      dataCurta,
    );
    const kRegiao = await hmacSha256(kData, REGIAO_R2);
    const kServico = await hmacSha256(kRegiao, SERVICO_S3);
    const kAssinatura = await hmacSha256(kServico, "aws4_request");
    const chaveCrypto = await crypto.subtle.importKey(
      "raw",
      new Uint8Array(kAssinatura),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    if (this.cacheChaveAssinatura.size >= 2) {
      this.cacheChaveAssinatura.clear();
    }
    this.cacheChaveAssinatura.set(dataCurta, chaveCrypto);
    return chaveCrypto;
  }

  public async publicarObjeto(
    req: RequisicaoPublicarObjetoR2,
  ): Promise<RespostaPublicarObjetoR2> {
    const caminhoCanonico = codificarCaminhoRfc3986(req.bucket, req.chave);
    const hashCorpo = await calcularSha256Hex(req.corpo);
    const { amzDate, dataCurta } = formatarDataAmz(this.relogio());

    const cabecalhosAssinados: Array<[string, string]> = [
      ["content-type", req.contentType],
      ["host", this.host],
      ["x-amz-content-sha256", hashCorpo],
      ["x-amz-date", amzDate],
    ];
    if (req.cacheControl) {
      cabecalhosAssinados.push(["cache-control", req.cacheControl]);
    }
    if (req.contentEncoding) {
      cabecalhosAssinados.push(["content-encoding", req.contentEncoding]);
    }
    cabecalhosAssinados.sort((a, b) => a[0].localeCompare(b[0]));

    const linhasCabecalhos = cabecalhosAssinados
      .map(([k, v]) => `${k}:${v.trim()}\n`)
      .join("");
    const nomesCabecalhos = cabecalhosAssinados.map(([k]) => k).join(";");

    const requisicaoCanonica = [
      "PUT",
      caminhoCanonico,
      "",
      linhasCabecalhos,
      nomesCabecalhos,
      hashCorpo,
    ].join("\n");

    const hashRequisicaoCanonica = await calcularSha256Hex(
      ENCODER_UTF8.encode(requisicaoCanonica),
    );
    const escopo = `${dataCurta}/${REGIAO_R2}/${SERVICO_S3}/aws4_request`;
    const textoAssinar = [
      "AWS4-HMAC-SHA256",
      amzDate,
      escopo,
      hashRequisicaoCanonica,
    ].join("\n");

    const chaveAssinatura = await this.obterChaveAssinatura(dataCurta);
    const assinaturaBruta = await crypto.subtle.sign(
      "HMAC",
      chaveAssinatura,
      ENCODER_UTF8.encode(textoAssinar),
    );
    const assinaturaHex = bytesParaHex(new Uint8Array(assinaturaBruta));

    const headersEnvio: Record<string, string> = {
      "Content-Type": req.contentType,
      "x-amz-content-sha256": hashCorpo,
      "x-amz-date": amzDate,
      Authorization:
        `AWS4-HMAC-SHA256 Credential=${this.accessKeyId}/${escopo}, SignedHeaders=${nomesCabecalhos}, Signature=${assinaturaHex}`,
    };
    if (req.cacheControl) headersEnvio["Cache-Control"] = req.cacheControl;
    if (req.contentEncoding) {
      headersEnvio["Content-Encoding"] = req.contentEncoding;
    }

    const resp = await this.fetchFn(`${this.urlBase}${caminhoCanonico}`, {
      method: "PUT",
      headers: headersEnvio,
      body: new Uint8Array(req.corpo),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!resp.ok) {
      const corpoErro = await resp.text();
      throw new Error(
        `PutObject R2 (${req.bucket}/${req.chave}) falhou: HTTP ${resp.status} ${corpoErro}`,
      );
    }
    const etag = resp.headers.get("etag") ?? undefined;
    await resp.body?.cancel();
    return { statusHttp: resp.status, etag };
  }
}
