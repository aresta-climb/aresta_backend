// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { decodificarIndice } from "../../../aresta_api/proto/generated/ts/indice.ts";
import type { PicoCoordenada } from "./tipos_clima.ts";

export const TIMEOUT_INDICE_CATALOGO_MS = 8_000;

/**
 * Baixa `indice.binarypb` do servidor de catálogo Aresta e extrai todos os picos
 * com coordenadas geográficas válidas usando o decodificador gerado por `aresta_api`.
 */
export async function buscarPicosDoIndiceProtobuf(
  urlIndice: string,
  timeoutMs: number = TIMEOUT_INDICE_CATALOGO_MS,
): Promise<PicoCoordenada[]> {
  const resp = await fetch(urlIndice, {
    headers: { "User-Agent": "ArestaSupabaseClimaSync/2.0" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!resp.ok) {
    throw new Error(`Falha HTTP ${resp.status} ao baixar ${urlIndice}`);
  }
  const bytes = new Uint8Array(await resp.arrayBuffer());
  return extrairPicosDoIndiceBinaryPb(bytes);
}

/** Projeta os registros `ResumoCroqui` com localização válida de `indice.binarypb` em `PicoCoordenada[]`. */
export function extrairPicosDoIndiceBinaryPb(
  bytes: Uint8Array,
): PicoCoordenada[] {
  const indice = decodificarIndice(bytes);
  const picos: PicoCoordenada[] = [];
  for (const resumo of indice.croquis) {
    const loc = resumo.localizacao;
    if (
      resumo.id.length > 0 &&
      loc !== undefined &&
      (loc.latitude !== 0 || loc.longitude !== 0)
    ) {
      picos.push({
        id: resumo.id,
        latitude: loc.latitude / 1e7,
        longitude: loc.longitude / 1e7,
      });
    }
  }
  return picos;
}
