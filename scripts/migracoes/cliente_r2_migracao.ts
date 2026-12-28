// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Cliente S3 SigV4 para utilitários de migração one-off em Cloudflare R2 (`scripts/migracoes/`),
 * suportando `ListObjectsV2` paginado, `GetObject` com `Accept-Encoding: identity` preservando
 * os metadados HTTP exatos (`Content-Type` e `Cache-Control`), `PutObject` e `DeleteObject`.
 */

import {
  calcularSha256Hex,
  codificarCaminhoRfc3986,
  PublicadorR2SigV4,
  TIMEOUT_R2_PADRAO_MS,
} from "../../supabase/functions/atualizar-dados-dinamicos/publicador_r2_sigv4.ts";

/** Metadado leve retornado para cada chave listada via S3 `ListObjectsV2`. */
export interface ObjetoListadoR2Migracao {
  chave: string;
  tamanhoBytes: number;
  modificadoEm: string;
}

/** Bytes brutos e metadados HTTP exatos retornados por `GetObject` (`Accept-Encoding: identity`). */
export interface ObjetoBaixadoR2Migracao {
  corpo: Uint8Array;
  contentType: string | null;
  cacheControl: string | null;
}

/** Parâmetros para gravar um objeto preservando metadados HTTP no bucket de destino. */
export interface OpcoesGravarObjetoR2Migracao {
  bucket: string;
  chave: string;
  corpo: Uint8Array;
  contentType: string;
  cacheControl?: string;
}

/** Contrato de fronteira R2 para operações idempotentes de migração de storage. */
export interface InterfaceClienteR2Migracao {
  listarObjetos(bucket: string, prefixo: string): Promise<ObjetoListadoR2Migracao[]>;
  baixarObjeto(bucket: string, chave: string): Promise<ObjetoBaixadoR2Migracao | null>;
  gravarObjeto(req: OpcoesGravarObjetoR2Migracao): Promise<void>;
  removerObjeto(bucket: string, chave: string): Promise<void>;
}

/** Opções de inicialização do cliente S3 SigV4 de migração. */
export interface OpcoesClienteR2MigracaoSigV4 {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  urlBaseSobrescrita?: string;
  relogio?: () => Date;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

const ENCODER_UTF8 = new TextEncoder();
const REGIAO_R2 = "auto";
const SERVICO_S3 = "s3";
const SHA256_PAYLOAD_VAZIO =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

function codificarRfc3986(valor: string): string {
  return encodeURIComponent(valor).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function decodificarXml(texto: string): string {
  // Decodifica &amp; por último para impedir duplo-unescape.
  return texto
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function extrairTagXml(xml: string, tag: string): string | null {
  const correspondencia = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml);
  return correspondencia ? decodificarXml(correspondencia[1]) : null;
}

function extrairObjetosListBucketXml(xml: string): {
  objetos: ObjetoListadoR2Migracao[];
  truncado: boolean;
  proximoToken: string | null;
} {
  if (!/<ListBucketResult[\s>]/.test(xml)) {
    throw new Error(
      "Resposta ListObjectsV2 R2 inválida: tag raiz <ListBucketResult> ausente.",
    );
  }
  const objetos: ObjetoListadoR2Migracao[] = [];
  const regexContents = /<Contents>([\s\S]*?)<\/Contents>/g;
  let match: RegExpExecArray | null;
  while ((match = regexContents.exec(xml)) !== null) {
    const bloco = match[1];
    const chave = extrairTagXml(bloco, "Key") ?? "";
    const tamanho = Number(extrairTagXml(bloco, "Size") ?? "0");
    const modificadoEm = extrairTagXml(bloco, "LastModified") ?? "";
    objetos.push({
      chave,
      tamanhoBytes: Number.isFinite(tamanho) ? tamanho : 0,
      modificadoEm,
    });
  }
  const truncado = extrairTagXml(xml, "IsTruncated") === "true";
  const proximoToken = extrairTagXml(xml, "NextContinuationToken");
  return { objetos, truncado, proximoToken };
}

async function hmacSha256(
  chave: Uint8Array,
  dados: string,
): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    new Uint8Array(chave),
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

/**
 * Cliente S3 AWS SigV4 (Web Crypto nativa) para cópia verificada de objetos entre buckets R2,
 * preservando bytes brutos (`Accept-Encoding: identity`), `Content-Type` e `Cache-Control`.
 */
export class ClienteR2MigracaoSigV4 implements InterfaceClienteR2Migracao {
  private readonly publicador: PublicadorR2SigV4;
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;
  private readonly urlBase: string;
  private readonly host: string;
  private readonly relogio: () => Date;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(opcoes: OpcoesClienteR2MigracaoSigV4) {
    const accountId = opcoes.accountId.trim();
    const accessKeyId = opcoes.accessKeyId.trim();
    const secretAccessKey = opcoes.secretAccessKey.trim();
    if (!accountId || !accessKeyId || !secretAccessKey) {
      throw new Error(
        "Credenciais R2 de migração incompletas: accountId, accessKeyId e secretAccessKey são obrigatórios.",
      );
    }

    this.publicador = new PublicadorR2SigV4({
      accountId,
      accessKeyId,
      secretAccessKey,
      urlBaseSobrescrita: opcoes.urlBaseSobrescrita,
      relogio: opcoes.relogio,
      fetchFn: opcoes.fetchFn,
      timeoutMs: opcoes.timeoutMs,
    });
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

  private async assinarGet(
    caminhoCanonico: string,
    queryParams: ReadonlyArray<[string, string]>,
  ): Promise<{ url: string; headers: Record<string, string> }> {
    const iso = this.relogio().toISOString().replace(/[:-]|\.\d{3}/g, "");
    const dataCurta = iso.slice(0, 8);
    const queryCanonica = queryParams
      .map(([k, v]): [string, string] => [codificarRfc3986(k), codificarRfc3986(v)])
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([k, v]) => `${k}=${v}`)
      .join("&");

    const cabecalhosAssinados: Array<[string, string]> = [
      ["host", this.host],
      ["x-amz-content-sha256", SHA256_PAYLOAD_VAZIO],
      ["x-amz-date", iso],
    ];
    const linhas = cabecalhosAssinados.map(([k, v]) => `${k}:${v}\n`).join("");
    const nomes = cabecalhosAssinados.map(([k]) => k).join(";");

    const reqCanonica = [
      "GET",
      caminhoCanonico,
      queryCanonica,
      linhas,
      nomes,
      SHA256_PAYLOAD_VAZIO,
    ].join("\n");
    const hashReq = await calcularSha256Hex(ENCODER_UTF8.encode(reqCanonica));
    const escopo = `${dataCurta}/${REGIAO_R2}/${SERVICO_S3}/aws4_request`;
    const textoAssinar = ["AWS4-HMAC-SHA256", iso, escopo, hashReq].join("\n");

    const kData = await hmacSha256(
      ENCODER_UTF8.encode(`AWS4${this.secretAccessKey}`),
      dataCurta,
    );
    const kRegiao = await hmacSha256(kData, REGIAO_R2);
    const kServico = await hmacSha256(kRegiao, SERVICO_S3);
    const kAssinatura = await hmacSha256(kServico, "aws4_request");
    const assinatura = bytesParaHex(await hmacSha256(kAssinatura, textoAssinar));

    const url = queryCanonica.length > 0
      ? `${this.urlBase}${caminhoCanonico}?${queryCanonica}`
      : `${this.urlBase}${caminhoCanonico}`;

    return {
      url,
      headers: {
        "x-amz-content-sha256": SHA256_PAYLOAD_VAZIO,
        "x-amz-date": iso,
        Authorization:
          `AWS4-HMAC-SHA256 Credential=${this.accessKeyId}/${escopo}, SignedHeaders=${nomes}, Signature=${assinatura}`,
      },
    };
  }

  public async listarObjetos(
    bucket: string,
    prefixo: string,
  ): Promise<ObjetoListadoR2Migracao[]> {
    const caminhoBucket = `/${codificarRfc3986(bucket)}`;
    const todos: ObjetoListadoR2Migracao[] = [];
    let continuationToken: string | null = null;

    while (true) {
      const params: Array<[string, string]> = [
        ["list-type", "2"],
        ["prefix", prefixo.replace(/^\/+/, "")],
      ];
      if (continuationToken) {
        params.push(["continuation-token", continuationToken]);
      }

      const { url, headers } = await this.assinarGet(caminhoBucket, params);
      const resp = await this.fetchFn(url, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!resp.ok) {
        const corpoErro = await resp.text();
        throw new Error(
          `ListObjectsV2 R2 (${bucket}/${prefixo}) falhou: HTTP ${resp.status} ${corpoErro}`,
        );
      }

      const xml = await resp.text();
      const pagina = extrairObjetosListBucketXml(xml);
      todos.push(...pagina.objetos);
      if (!pagina.truncado) {
        break;
      }
      if (!pagina.proximoToken) {
        throw new Error(
          `ListObjectsV2 R2 (${bucket}/${prefixo}) retornou IsTruncated=true sem NextContinuationToken.`,
        );
      }
      continuationToken = pagina.proximoToken;
    }

    return todos;
  }

  public async baixarObjeto(
    bucket: string,
    chave: string,
  ): Promise<ObjetoBaixadoR2Migracao | null> {
    const caminhoCanonico = codificarCaminhoRfc3986(bucket, chave);
    const { url, headers } = await this.assinarGet(caminhoCanonico, []);
    const resp = await this.fetchFn(url, {
      method: "GET",
      headers: {
        ...headers,
        "Accept-Encoding": "identity",
      },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (resp.status === 404) {
      await resp.body?.cancel();
      return null;
    }
    if (!resp.ok) {
      const corpoErro = await resp.text();
      throw new Error(
        `GetObject R2 (${bucket}/${chave}) falhou: HTTP ${resp.status} ${corpoErro}`,
      );
    }
    return {
      corpo: new Uint8Array(await resp.arrayBuffer()),
      contentType: resp.headers.get("content-type"),
      cacheControl: resp.headers.get("cache-control"),
    };
  }

  public async gravarObjeto(req: OpcoesGravarObjetoR2Migracao): Promise<void> {
    await this.publicador.publicarObjeto({
      bucket: req.bucket,
      chave: req.chave,
      corpo: req.corpo,
      contentType: req.contentType,
      cacheControl: req.cacheControl,
    });
  }

  public async removerObjeto(bucket: string, chave: string): Promise<void> {
    await this.publicador.removerObjeto({ bucket, chave });
  }
}
