// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Cliente S3 SigV4 compartilhado para buckets Cloudflare R2 (`aresta-clima-historico`,
 * `aresta-perfil`, `fixalog-laudos`), estendendo `PublicadorR2SigV4` com `ListObjectsV2`
 * paginado (`ContinuationToken` + RFC 3986 + `<ETag>`) e `GetObject` assinado (`404 -> null`,
 * `Accept-Encoding: identity`) via Web Crypto API nativa do Deno.
 */

import {
  calcularSha256Hex,
  codificarCaminhoRfc3986,
  type InterfacePublicadorR2,
  type OpcoesPublicadorR2SigV4,
  PublicadorR2SigV4,
  type RequisicaoPublicarObjetoR2,
  type RequisicaoRemoverObjetoR2,
  type RespostaPublicarObjetoR2,
  type RespostaRemoverObjetoR2,
  TIMEOUT_R2_PADRAO_MS,
} from "../../supabase/functions/atualizar-dados-dinamicos/publicador_r2_sigv4.ts";

/** Metadado leve retornado para cada chave listada via S3 `ListObjectsV2`. */
export interface ObjetoListadoR2 {
  chave: string;
  tamanhoBytes: number;
  etag: string;
  modificadoEm: string;
}

/** Contrato completo de leitura, escrita, listagem e remoção em buckets Cloudflare R2 via S3. */
export interface InterfaceClienteR2S3 extends InterfacePublicadorR2 {
  listarObjetos(bucket: string, prefixo: string): Promise<ObjetoListadoR2[]>;
  baixarObjeto(bucket: string, chave: string): Promise<Uint8Array | null>;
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
  // Decodifica &amp; por último para evitar duplo-unescape (ex.: &amp;lt; -> &lt;, nunca <)
  return texto
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function extrairTagXml(xml: string, tag: string): string | null {
  const m = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml);
  return m ? decodificarXml(m[1]) : null;
}

function extrairObjetosListBucketXml(xml: string): {
  objetos: ObjetoListadoR2[];
  truncado: boolean;
  proximoToken: string | null;
} {
  if (!/<ListBucketResult[\s>]/.test(xml)) {
    throw new Error(
      "Resposta ListObjectsV2 R2 inválida: tag raiz <ListBucketResult> ausente.",
    );
  }
  const objetos: ObjetoListadoR2[] = [];
  const regexContents = /<Contents>([\s\S]*?)<\/Contents>/g;
  let match: RegExpExecArray | null;
  while ((match = regexContents.exec(xml)) !== null) {
    const bloco = match[1];
    const chave = extrairTagXml(bloco, "Key") ?? "";
    const tamanho = Number(extrairTagXml(bloco, "Size") ?? "0");
    const etag = extrairTagXml(bloco, "ETag") ?? "";
    const modificadoEm = extrairTagXml(bloco, "LastModified") ?? "";
    objetos.push({
      chave,
      tamanhoBytes: Number.isFinite(tamanho) ? tamanho : 0,
      etag,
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
  const sig = await crypto.subtle.sign(
    "HMAC",
    cryptoKey,
    ENCODER_UTF8.encode(dados),
  );
  return new Uint8Array(sig);
}

function bytesParaHex(bytes: Uint8Array): string {
  let hex = "";
  for (const b of bytes) hex += b.toString(16).padStart(2, "0");
  return hex;
}

/**
 * Cliente S3 SigV4 compartilhado para operações batch em buckets Cloudflare R2 (`scripts/`).
 * Reutiliza `PublicadorR2SigV4` para `PUT` e `DELETE` e implementa `GET` assinado com
 * `CanonicalQueryString` RFC 3986 para `ListObjectsV2` e `GetObject`.
 */
export class ClienteR2S3SigV4 implements InterfaceClienteR2S3 {
  private readonly publicador: PublicadorR2SigV4;
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;
  private readonly urlBase: string;
  private readonly host: string;
  private readonly relogio: () => Date;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(opcoes: OpcoesPublicadorR2SigV4) {
    this.publicador = new PublicadorR2SigV4(opcoes);
    this.accessKeyId = opcoes.accessKeyId.trim();
    this.secretAccessKey = opcoes.secretAccessKey.trim();
    const baseBruta = opcoes.urlBaseSobrescrita?.trim() ||
      `https://${opcoes.accountId.trim()}.r2.cloudflarestorage.com`;
    this.urlBase = baseBruta.replace(/\/+$/, "");
    this.host = new URL(this.urlBase).host;
    this.relogio = opcoes.relogio ?? (() => new Date());
    this.fetchFn = opcoes.fetchFn ?? fetch;
    this.timeoutMs = opcoes.timeoutMs ?? TIMEOUT_R2_PADRAO_MS;
  }

  private async assinarGet(
    caminhoCanonico: string,
    queryParams: ReadonlyArray<[string, string]> = [],
  ): Promise<{ url: string; headers: Record<string, string> }> {
    const iso = this.relogio().toISOString().replace(/[:-]|\.\d{3}/g, "");
    const dataCurta = iso.slice(0, 8);
    const paresCodificados = queryParams
      .map(([k, v]): [string, string] => [codificarRfc3986(k), codificarRfc3986(v)])
      .sort((a, b) =>
        a[0] === b[0]
          ? a[1].localeCompare(b[1])
          : a[0].localeCompare(b[0])
      );
    const queryCanonica = paresCodificados.map(([k, v]) => `${k}=${v}`).join(
      "&",
    );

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
  ): Promise<ObjetoListadoR2[]> {
    const caminhoBucket = `/${codificarRfc3986(bucket)}`;
    const todos: ObjetoListadoR2[] = [];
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
      if (!pagina.truncado) break;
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
  ): Promise<Uint8Array | null> {
    const caminhoCanonico = codificarCaminhoRfc3986(bucket, chave);
    const { url, headers } = await this.assinarGet(caminhoCanonico);
    // Accept-Encoding: identity desativa auto-descompressão do Deno fetch para objetos
    // armazenados no R2 com metadado Content-Encoding: gzip (ex.: arquivos v1/*.json.gz),
    // preservando os bytes brutos exatos armazenados no bucket.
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
    return new Uint8Array(await resp.arrayBuffer());
  }

  public publicarObjeto(
    req: RequisicaoPublicarObjetoR2,
  ): Promise<RespostaPublicarObjetoR2> {
    return this.publicador.publicarObjeto(req);
  }

  public removerObjeto(
    req: RequisicaoRemoverObjetoR2,
  ): Promise<RespostaRemoverObjetoR2> {
    return this.publicador.removerObjeto(req);
  }
}
