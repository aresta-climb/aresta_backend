// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  construirPrefixoR2MidiaPerfil,
} from "../../../aresta_api/openapi/generated/ts/identidade_perfil.ts";
import type { RespostaRemocaoMidiaPerfil } from "../../../aresta_api/openapi/generated/ts/midia_perfil.ts";

const ENCODER_UTF8 = new TextEncoder();
const REGIAO_R2 = "auto";
const SERVICO_S3 = "s3";
/** Digest SHA-256 canônico de payload vazio exigido em `GET` e `DELETE` AWS SigV4. */
const SHA256_PAYLOAD_VAZIO =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

export const BUCKET_PERFIL_PADRAO = "aresta-perfil";
export const TIMEOUT_MIDIA_R2_PADRAO_MS = 15_000;

export interface InterfaceClienteMidiaR2 {
  removerMidiaPerfil(autorIdPublico: string): Promise<RespostaRemocaoMidiaPerfil>;
  verificarSaude(): Promise<void>;
}

export interface OpcoesClienteMidiaR2SigV4 {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket?: string;
  /** Sobrescrita opcional da URL base S3 (exclusivo para testes locais e smoke Docker). */
  urlEndpointSobrescrita?: string;
  relogio?: () => Date;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

function codificarRfc3986(valor: string): string {
  return encodeURIComponent(valor).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function montarCaminhoObjetoS3(bucket: string, chave: string): string {
  const segmentos = chave
    .replace(/^\/+/, "")
    .split("/")
    .filter((s) => s.length > 0)
    .map(codificarRfc3986);
  return `/${codificarRfc3986(bucket)}/${segmentos.join("/")}`;
}

function montarQueryCanonica(parametros: Array<[string, string]>): string {
  return parametros
    .map(([k, v]) => [codificarRfc3986(k), codificarRfc3986(v)] as const)
    .sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
}

function bytesParaHex(bytes: Uint8Array): string {
  let hex = "";
  for (const b of bytes) {
    hex += b.toString(16).padStart(2, "0");
  }
  return hex;
}

async function calcularSha256Hex(dados: Uint8Array): Promise<string> {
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

function formatarDataAmz(agora: Date): { amzDate: string; dataCurta: string } {
  const iso = agora.toISOString().replace(/[:-]|\.\d{3}/g, "");
  return {
    amzDate: iso,
    dataCurta: iso.slice(0, 8),
  };
}

function decodificarEntidadesXml(texto: string): string {
  return texto
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

interface ResultadoListagemXmlS3 {
  chaves: string[];
  truncado: boolean;
  proximoToken: string | null;
}

/**
 * Extrai `<Key>`, `<IsTruncated>` e `<NextContinuationToken>` da resposta XML S3
 * `ListObjectsV2` (Fail-Fast se o XML não for um `<ListBucketResult>` válido).
 */
export function analisarRespostaListObjectsV2Xml(
  xml: string,
): ResultadoListagemXmlS3 {
  if (!/<ListBucketResult[\s>]/.test(xml)) {
    throw new Error("Resposta XML inválida da API S3 ListObjectsV2 no R2.");
  }

  const chaves: string[] = [];
  const regexChave = /<Key>([\s\S]*?)<\/Key>/g;
  for (const correspondencia of xml.matchAll(regexChave)) {
    chaves.push(decodificarEntidadesXml(correspondencia[1]));
  }

  const matchTruncado = xml.match(/<IsTruncated>(true|false)<\/IsTruncated>/i);
  const truncado = matchTruncado !== null &&
    matchTruncado[1].toLowerCase() === "true";

  const matchToken = xml.match(
    /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/,
  );
  const proximoToken = matchToken
    ? decodificarEntidadesXml(matchToken[1])
    : null;

  if (truncado && !proximoToken) {
    throw new Error(
      "Resposta ListObjectsV2 truncada sem NextContinuationToken no R2.",
    );
  }

  return { chaves, truncado, proximoToken };
}

/**
 * Cliente S3 privado (AWS Signature Version 4 via Web Crypto API nativa) para remoção
 * de mídias de perfil em `{autor_id_publico}/` e verificação somente-leitura de
 * saúde diretamente no bucket Cloudflare R2 dedicado `aresta-perfil`, sem expor rotas `/admin`
 * públicas em Cloudflare Workers.
 */
export class ClienteMidiaR2SigV4 implements InterfaceClienteMidiaR2 {
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;
  private readonly bucket: string;
  private readonly urlBase: string;
  private readonly host: string;
  private readonly relogio: () => Date;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly cacheChaveAssinatura = new Map<string, CryptoKey>();

  constructor(opcoes: OpcoesClienteMidiaR2SigV4) {
    const accountId = opcoes.accountId.trim();
    const accessKeyId = opcoes.accessKeyId.trim();
    const secretAccessKey = opcoes.secretAccessKey.trim();
    const bucket = (opcoes.bucket ?? BUCKET_PERFIL_PADRAO).trim();

    if (!accountId || !accessKeyId || !secretAccessKey || !bucket) {
      throw new Error(
        "Credenciais R2 incompletas: R2_PERFIL_ACCOUNT_ID, R2_PERFIL_ACCESS_KEY_ID, R2_PERFIL_SECRET_ACCESS_KEY e R2_BUCKET_PERFIL são obrigatórios.",
      );
    }

    this.accessKeyId = accessKeyId;
    this.secretAccessKey = secretAccessKey;
    this.bucket = bucket;
    const baseBruta =
      opcoes.urlEndpointSobrescrita?.trim() ||
      `https://${accountId}.r2.cloudflarestorage.com`;
    this.urlBase = baseBruta.replace(/\/+$/, "");
    this.host = new URL(this.urlBase).host;
    this.relogio = opcoes.relogio ?? (() => new Date());
    this.fetchFn = opcoes.fetchFn ?? fetch;
    this.timeoutMs = opcoes.timeoutMs ?? TIMEOUT_MIDIA_R2_PADRAO_MS;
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

  private async enviarRequisicaoAssinada(opcoes: {
    metodo: "GET" | "DELETE";
    caminhoCanonico: string;
    queryCanonica?: string;
  }): Promise<Response> {
    const { amzDate, dataCurta } = formatarDataAmz(this.relogio());
    const queryCanonica = opcoes.queryCanonica ?? "";
    const cabecalhosAssinados: Array<[string, string]> = [
      ["host", this.host],
      ["x-amz-content-sha256", SHA256_PAYLOAD_VAZIO],
      ["x-amz-date", amzDate],
    ];
    const linhasCabecalhos = cabecalhosAssinados
      .map(([k, v]) => `${k}:${v}\n`)
      .join("");
    const nomesCabecalhos = cabecalhosAssinados.map(([k]) => k).join(";");

    const requisicaoCanonica = [
      opcoes.metodo,
      opcoes.caminhoCanonico,
      queryCanonica,
      linhasCabecalhos,
      nomesCabecalhos,
      SHA256_PAYLOAD_VAZIO,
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

    const urlCompleta = queryCanonica
      ? `${this.urlBase}${opcoes.caminhoCanonico}?${queryCanonica}`
      : `${this.urlBase}${opcoes.caminhoCanonico}`;

    return await this.fetchFn(urlCompleta, {
      method: opcoes.metodo,
      headers: {
        "x-amz-content-sha256": SHA256_PAYLOAD_VAZIO,
        "x-amz-date": amzDate,
        Authorization:
          `AWS4-HMAC-SHA256 Credential=${this.accessKeyId}/${escopo}, SignedHeaders=${nomesCabecalhos}, Signature=${assinaturaHex}`,
      },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
  }

  private async listarObjetosPorPrefixo(
    prefixo: string,
    opcoes: { continuationToken?: string; maxKeys?: number } = {},
  ): Promise<ResultadoListagemXmlS3> {
    const parametros: Array<[string, string]> = [
      ["list-type", "2"],
    ];
    if (prefixo.length > 0) {
      parametros.push(["prefix", prefixo]);
    }
    if (opcoes.continuationToken !== undefined) {
      parametros.push(["continuation-token", opcoes.continuationToken]);
    }
    if (opcoes.maxKeys !== undefined) {
      parametros.push(["max-keys", String(opcoes.maxKeys)]);
    }

    const resposta = await this.enviarRequisicaoAssinada({
      metodo: "GET",
      caminhoCanonico: `/${codificarRfc3986(this.bucket)}`,
      queryCanonica: montarQueryCanonica(parametros),
    });
    if (!resposta.ok) {
      const corpoErro = await resposta.text();
      const alvo = prefixo.length > 0 ? `${this.bucket}/${prefixo}` : this.bucket;
      throw new Error(
        `ListObjectsV2 R2 (${alvo}) falhou: HTTP ${resposta.status} ${corpoErro}`,
      );
    }
    const xml = await resposta.text();
    return analisarRespostaListObjectsV2Xml(xml);
  }

  private async removerObjeto(chave: string): Promise<void> {
    const resposta = await this.enviarRequisicaoAssinada({
      metodo: "DELETE",
      caminhoCanonico: montarCaminhoObjetoS3(this.bucket, chave),
    });
    if (resposta.status === 404 || resposta.ok) {
      await resposta.body?.cancel();
      return;
    }
    const corpoErro = await resposta.text();
    throw new Error(
      `DeleteObject R2 (${this.bucket}/${chave}) falhou: HTTP ${resposta.status} ${corpoErro}`,
    );
  }

  public async removerMidiaPerfil(
    autorIdPublico: string,
  ): Promise<RespostaRemocaoMidiaPerfil> {
    const prefixo = construirPrefixoR2MidiaPerfil(autorIdPublico);
    let continuationToken: string | undefined = undefined;
    let totalRemovidos = 0;

    while (true) {
      const pagina = await this.listarObjetosPorPrefixo(prefixo, {
        continuationToken,
      });
      for (const chave of pagina.chaves) {
        // Defesa em profundidade: jamais remove objeto fora de `{autor_id_publico}/`
        if (!chave.startsWith(prefixo)) {
          throw new Error(
            `Chave S3 inesperada fora do prefixo autorizado (${prefixo}): ${chave}`,
          );
        }
        await this.removerObjeto(chave);
        totalRemovidos++;
      }
      if (!pagina.truncado) {
        break;
      }
      continuationToken = pagina.proximoToken as string;
    }

    return {
      autor_id_publico: autorIdPublico,
      arquivos_removidos: totalRemovidos,
    };
  }

  public async verificarSaude(): Promise<void> {
    await this.listarObjetosPorPrefixo("", {
      maxKeys: 1,
    });
  }
}
