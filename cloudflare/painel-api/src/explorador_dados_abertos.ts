// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Explorador read-only de buckets públicos R2 (`aresta-serving` e `aresta-dinamico`)
 * com proteção estrita contra path traversal e streaming binário puro (`application/octet-stream`).
 */

import type {
  ObjetoDadosAbertos,
  RespostaListarDadosAbertos,
} from "../../../aresta_api/openapi/generated/ts/painel.ts";
import { ErroDominioPainel } from "./cliente_supabase_painel.ts";
import type { BucketR2Compativel } from "./repositorio_logs_r2.ts";
import {
  CABECALHOS_SEGURANCA_PAINEL,
  removerBarrasFinais,
} from "./seguranca.ts";

export type NomeBucketDadosAbertos = "serving" | "dinamico";

const LIMITE_PAGINA_PADRAO_R2 = 200;
const LIMITE_TAMANHO_CURSOR_R2 = 1024;

function contemCaractereControle(texto: string): boolean {
  for (let i = 0; i < texto.length; i++) {
    const codigo = texto.charCodeAt(i);
    if (codigo < 32 || codigo === 127) {
      return true;
    }
  }
  return false;
}

/** Valida o identificador de bucket permitido (`serving` ou `dinamico`). */
export function validarBucketDadosAbertos(
  bucketBruto: string | null,
): NomeBucketDadosAbertos {
  const limpo = bucketBruto?.trim() ?? "";
  if (limpo === "serving" || limpo === "dinamico") {
    return limpo;
  }
  throw new ErroDominioPainel(
    "BUCKET_INVALIDO",
    400,
    "Parâmetro bucket deve ser 'serving' ou 'dinamico'.",
  );
}

function contemSegmentoInseguro(caminho: string): boolean {
  if (
    caminho.startsWith("/") ||
    caminho.includes("\\") ||
    caminho.includes("//") ||
    contemCaractereControle(caminho)
  ) {
    return true;
  }
  return caminho.split("/").some((seg) => seg === "..");
}

/** Valida o prefixo de pasta opcional para listagem hierárquica no R2. */
export function validarPrefixoDadosAbertos(prefixoBruto: string | null): string {
  const limpo = prefixoBruto?.trim() ?? "";
  if (limpo.length === 0) return "";
  if (contemSegmentoInseguro(limpo)) {
    throw new ErroDominioPainel(
      "PREFIXO_INVALIDO",
      400,
      "Prefixo inválido para listagem no R2.",
    );
  }
  return limpo;
}

/** Valida a chave de arquivo obrigatória (rejeitando pastas terminadas em `/`). */
export function validarChaveObjetoDadosAbertos(chaveBruta: string | null): string {
  const limpa = chaveBruta?.trim() ?? "";
  if (limpa.length === 0 || limpa.endsWith("/") || contemSegmentoInseguro(limpa)) {
    throw new ErroDominioPainel(
      "CHAVE_INVALIDA",
      400,
      "Chave de objeto inválida ou apontando para diretório.",
    );
  }
  return limpa;
}

function extrairNomePasta(prefixoCompleto: string, prefixoPai: string): string {
  const relativo = prefixoCompleto.startsWith(prefixoPai)
    ? prefixoCompleto.slice(prefixoPai.length)
    : prefixoCompleto;
  return removerBarrasFinais(relativo);
}

/** Valida o cursor de paginação opcional (sem caracteres de controle nem tamanho excessivo). */
export function validarCursorDadosAbertos(
  cursorBruto: string | null,
): string | undefined {
  const limpo = cursorBruto?.trim() ?? "";
  if (limpo.length === 0) return undefined;
  if (limpo.length > LIMITE_TAMANHO_CURSOR_R2 || contemCaractereControle(limpo)) {
    throw new ErroDominioPainel(
      "CURSOR_INVALIDO",
      400,
      "Parâmetro cursor inválido para paginação no R2.",
    );
  }
  return limpo;
}

/**
 * Lista pastas (`delimitedPrefixes`) e arquivos de um prefixo no bucket R2 público informado.
 */
export async function listarObjetosDadosAbertos(
  bucket: BucketR2Compativel,
  nomeBucket: NomeBucketDadosAbertos,
  prefixoBruto: string | null,
  cursorBruto: string | null,
  limite = LIMITE_PAGINA_PADRAO_R2,
): Promise<RespostaListarDadosAbertos> {
  const prefixo = validarPrefixoDadosAbertos(prefixoBruto);
  const cursor = validarCursorDadosAbertos(cursorBruto);
  const resultado = await bucket.list({
    prefix: prefixo,
    delimiter: "/",
    cursor,
    limit: limite,
  });

  const pastas: ObjetoDadosAbertos[] = (resultado.delimitedPrefixes ?? []).map(
    (pref) => ({
      chave: pref,
      nome: extrairNomePasta(pref, prefixo),
      eh_pasta: true,
      tamanho_bytes: null,
      atualizado_em: null,
      etag: null,
    }),
  );

  const arquivos: ObjetoDadosAbertos[] = resultado.objects
    .filter((obj) => obj.key !== prefixo)
    .map((obj) => ({
      chave: obj.key,
      nome: obj.key.slice(prefixo.length),
      eh_pasta: false,
      tamanho_bytes: obj.size,
      atualizado_em: obj.uploaded.toISOString(),
      etag: obj.etag,
    }));

  return {
    bucket: nomeBucket,
    prefixo,
    proximo_cursor: resultado.truncated ? (resultado.cursor ?? null) : null,
    itens: [...pastas, ...arquivos],
  };
}

/**
 * Faz streaming bruto (`application/octet-stream`) de um objeto do bucket R2 público,
 * mantendo cabeçalhos privados anti-indexação e zero bufferização desnecessária no Worker.
 */
export async function obterObjetoDadosAbertos(
  bucket: BucketR2Compativel,
  chaveBruta: string | null,
): Promise<Response> {
  const chave = validarChaveObjetoDadosAbertos(chaveBruta);
  const objeto = await bucket.get(chave);
  if (!objeto) {
    throw new ErroDominioPainel(
      "OBJETO_NAO_ENCONTRADO",
      404,
      `Objeto '${chave}' não encontrado no bucket informado.`,
    );
  }

  return new Response(objeto.body, {
    status: 200,
    headers: {
      ...CABECALHOS_SEGURANCA_PAINEL,
      "Content-Type": "application/octet-stream",
      "Content-Length": String(objeto.size),
      ETag: objeto.etag,
    },
  });
}
