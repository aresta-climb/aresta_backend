// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  Croqui,
  decodificarCroqui,
} from "../../../aresta_api/proto/generated/ts/croqui.ts";
import { decodificarIndice } from "../../../aresta_api/proto/generated/ts/indice.ts";

/** Objeto binário retornado pela leitura de uma chave no Cloudflare R2. */
export interface ObjetoBucketR2 {
  arrayBuffer(): Promise<ArrayBuffer>;
}

/** Subconjunto de leitura do binding `R2Bucket` do Cloudflare Workers. */
export interface BucketR2Leitura {
  get(chave: string): Promise<ObjetoBucketR2 | null>;
}

/** Interface mínima do cache programático do Cloudflare Workers (`ctx.cache`). */
export interface CacheWorkersPurga {
  purge(opcoes: { tags: string[] }): Promise<void>;
}

export const PREFIXO_VERSAO_SERVING_R2 = "v4";
export const CHAVE_INDICE_SERVING_R2 = `${PREFIXO_VERSAO_SERVING_R2}/indice.binarypb`;

/** Constrói a chave canônica do pacote `compilado.binarypb` de um croqui no R2. */
export function construirChavePacoteCroquiR2(idSlug: string): string {
  return `${PREFIXO_VERSAO_SERVING_R2}/${idSlug}/compilado.binarypb`;
}

/**
 * Lê e decodifica `v4/<id_slug>/compilado.binarypb` diretamente do bucket R2.
 * Retorna `null` quando `idSlug` é vazio ou o objeto ainda não existe no bucket.
 */
export async function carregarPacoteCroquiR2(
  bucket: BucketR2Leitura,
  idSlug: string
): Promise<Croqui | null> {
  const slugLimpo = idSlug.trim();
  if (!slugLimpo) {
    return null;
  }
  const objeto = await bucket.get(construirChavePacoteCroquiR2(slugLimpo));
  if (!objeto) {
    return null;
  }
  const buffer = await objeto.arrayBuffer();
  return decodificarCroqui(new Uint8Array(buffer));
}

/**
 * Lê `v4/indice.binarypb` no R2 e extrai o mapa `croqui_uid -> YYYY-MM-DD` (UTC)
 * a partir de `timestamp_update` para alimentar `<lastmod>` no `sitemap.xml`.
 */
export async function carregarMapaLastmodIndiceR2(
  bucket: BucketR2Leitura
): Promise<ReadonlyMap<string, string>> {
  const mapa = new Map<string, string>();
  const objeto = await bucket.get(CHAVE_INDICE_SERVING_R2);
  if (!objeto) {
    return mapa;
  }

  const indice = decodificarIndice(new Uint8Array(await objeto.arrayBuffer()));
  for (const resumo of indice.croquis) {
    const uid = resumo.croqui_uid.trim();
    const segundos = resumo.timestamp_update?.seconds ?? 0;
    if (uid && segundos > 0) {
      const dataIso = new Date(segundos * 1000).toISOString().slice(0, 10);
      mapa.set(uid, dataIso);
    }
  }
  return mapa;
}
