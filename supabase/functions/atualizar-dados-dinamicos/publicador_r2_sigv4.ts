// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/** Parâmetros para gravar um objeto em um bucket Cloudflare R2. */
export interface RequisicaoPublicarObjetoR2 {
  bucket: string;
  chave: string;
  corpo: Uint8Array;
  contentType: string;
  cacheControl?: string;
  contentEncoding?: string;
}

/** Resultado confirmado de um `PutObject` no Cloudflare R2. */
export interface RespostaPublicarObjetoR2 {
  statusHttp: number;
  etag?: string;
}

/** Parâmetros para remover um objeto de um bucket Cloudflare R2 (`DeleteObject`). */
export interface RequisicaoRemoverObjetoR2 {
  bucket: string;
  chave: string;
}

/** Resultado confirmado de um `DeleteObject` no Cloudflare R2 (`204` ou `404` idempotente). */
export interface RespostaRemoverObjetoR2 {
  statusHttp: number;
}

/** Parâmetros para baixar um objeto de um bucket Cloudflare R2 (`GetObject`). */
export interface RequisicaoBaixarObjetoR2 {
  bucket: string;
  chave: string;
}

/** Resultado confirmado de um `GetObject` (`HTTP 200`) no Cloudflare R2. */
export interface RespostaBaixarObjetoR2 {
  corpo: Uint8Array;
  statusHttp: number;
  etag?: string;
}

/** Contrato comum para leitura, publicação e remoção no Cloudflare R2 (produção SigV4 e fake determinístico). */
export interface InterfacePublicadorR2 {
  publicarObjeto(
    req: RequisicaoPublicarObjetoR2,
  ): Promise<RespostaPublicarObjetoR2>;
  removerObjeto(
    req: RequisicaoRemoverObjetoR2,
  ): Promise<RespostaRemoverObjetoR2>;
  baixarObjeto(
    req: RequisicaoBaixarObjetoR2,
  ): Promise<RespostaBaixarObjetoR2 | null>;
}

const ENCODER_UTF8 = new TextEncoder();
const REGIAO_R2 = "auto";
const SERVICO_S3 = "s3";
/** Digest SHA-256 canônico de payload vazio exigido em `DeleteObject` AWS SigV4. */
const SHA256_PAYLOAD_VAZIO =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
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

  private async assinarCabecalhosSigV4(entrada: {
    metodo: "PUT" | "DELETE" | "GET";
    caminhoCanonico: string;
    hashCorpo: string;
    cabecalhosExtras?: ReadonlyArray<[string, string]>;
  }): Promise<Record<string, string>> {
    const { amzDate, dataCurta } = formatarDataAmz(this.relogio());

    const cabecalhosAssinados: Array<[string, string]> = [
      ["host", this.host],
      ["x-amz-content-sha256", entrada.hashCorpo],
      ["x-amz-date", amzDate],
      ...(entrada.cabecalhosExtras ?? []).map((
        [k, v],
      ): [string, string] => [k.toLowerCase(), v]),
    ];
    cabecalhosAssinados.sort((a, b) => a[0].localeCompare(b[0]));

    const linhasCabecalhos = cabecalhosAssinados
      .map(([k, v]) => `${k}:${v.trim()}\n`)
      .join("");
    const nomesCabecalhos = cabecalhosAssinados.map(([k]) => k).join(";");

    const requisicaoCanonica = [
      entrada.metodo,
      entrada.caminhoCanonico,
      "",
      linhasCabecalhos,
      nomesCabecalhos,
      entrada.hashCorpo,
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
      "x-amz-content-sha256": entrada.hashCorpo,
      "x-amz-date": amzDate,
      Authorization:
        `AWS4-HMAC-SHA256 Credential=${this.accessKeyId}/${escopo}, SignedHeaders=${nomesCabecalhos}, Signature=${assinaturaHex}`,
    };
    for (const [nome, valor] of entrada.cabecalhosExtras ?? []) {
      headersEnvio[nome] = valor;
    }
    return headersEnvio;
  }

  public async publicarObjeto(
    req: RequisicaoPublicarObjetoR2,
  ): Promise<RespostaPublicarObjetoR2> {
    const caminhoCanonico = codificarCaminhoRfc3986(req.bucket, req.chave);
    const hashCorpo = await calcularSha256Hex(req.corpo);
    const cabecalhosExtras: Array<[string, string]> = [
      ["Content-Type", req.contentType],
    ];
    if (req.cacheControl) cabecalhosExtras.push(["Cache-Control", req.cacheControl]);
    if (req.contentEncoding) {
      cabecalhosExtras.push(["Content-Encoding", req.contentEncoding]);
    }

    const headersEnvio = await this.assinarCabecalhosSigV4({
      metodo: "PUT",
      caminhoCanonico,
      hashCorpo,
      cabecalhosExtras,
    });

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

  /** Remove um objeto no Cloudflare R2 via `DELETE` assinado (aceita `204` e `404` de forma idempotente). */
  public async removerObjeto(
    req: RequisicaoRemoverObjetoR2,
  ): Promise<RespostaRemoverObjetoR2> {
    const caminhoCanonico = codificarCaminhoRfc3986(req.bucket, req.chave);
    const headersEnvio = await this.assinarCabecalhosSigV4({
      metodo: "DELETE",
      caminhoCanonico,
      hashCorpo: SHA256_PAYLOAD_VAZIO,
    });

    const resp = await this.fetchFn(`${this.urlBase}${caminhoCanonico}`, {
      method: "DELETE",
      headers: headersEnvio,
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (resp.status !== 204 && resp.status !== 404) {
      const corpoErro = await resp.text();
      throw new Error(
        `DeleteObject R2 (${req.bucket}/${req.chave}) falhou: HTTP ${resp.status} ${corpoErro}`,
      );
    }
    await resp.body?.cancel();
    return { statusHttp: resp.status };
  }

  /** Baixa um objeto no Cloudflare R2 via `GET` assinado (retorna `null` em `404` e falha Fail-Fast em demais erros). */
  public async baixarObjeto(
    req: RequisicaoBaixarObjetoR2,
  ): Promise<RespostaBaixarObjetoR2 | null> {
    const caminhoCanonico = codificarCaminhoRfc3986(req.bucket, req.chave);
    const headersEnvio = await this.assinarCabecalhosSigV4({
      metodo: "GET",
      caminhoCanonico,
      hashCorpo: SHA256_PAYLOAD_VAZIO,
    });

    const resp = await this.fetchFn(`${this.urlBase}${caminhoCanonico}`, {
      method: "GET",
      headers: headersEnvio,
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (resp.status === 404) {
      await resp.body?.cancel();
      return null;
    }
    if (!resp.ok) {
      const corpoErro = await resp.text();
      throw new Error(
        `GetObject R2 (${req.bucket}/${req.chave}) falhou: HTTP ${resp.status} ${corpoErro}`,
      );
    }
    const etag = resp.headers.get("etag") ?? undefined;
    const corpo = new Uint8Array(await resp.arrayBuffer());
    return { corpo, statusHttp: resp.status, etag };
  }
}
