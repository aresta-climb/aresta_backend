// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Repositório de logs operacionais diários (`.ndjson` e `.ndjson.gz`) no bucket privado
 * Cloudflare R2 (`aresta-clima-historico/logs_saude/`), sem uso de D1.
 *
 * Garante compactação não-destrutiva de `D-1` (mesclando com eventual `.ndjson.gz`
 * pré-existente antes de remover `.ndjson`) e leitura unificada deduplicada por `ts`.
 */

import type {
  LinhaLogUptimeBackends,
  ResumoDisponibilidadeAlvo,
} from "../../../aresta_api/openapi/generated/ts/painel.ts";
export interface ObjetoLeituraR2 {
  key: string;
  size: number;
  etag: string;
  uploaded: Date;
  body: ReadableStream<Uint8Array> | null;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface MetadadosObjetoListadoR2 {
  key: string;
  size: number;
  etag: string;
  uploaded: Date;
}

export interface ResultadoListagemR2 {
  objects: MetadadosObjetoListadoR2[];
  delimitedPrefixes?: string[];
  truncated: boolean;
  cursor?: string;
}

export interface BucketR2Compativel {
  get(chave: string): Promise<ObjetoLeituraR2 | null>;
  put(
    chave: string,
    valor: string | Uint8Array | ArrayBuffer,
    opcoes?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
  delete(chaves: string | string[]): Promise<void>;
  list(opcoes?: {
    prefix?: string;
    delimiter?: string;
    cursor?: string;
    limit?: number;
  }): Promise<ResultadoListagemR2>;
}

export type SerieLogSaude = "uptime_backends" | "vm_gcp" | "saude_clima";

const PREFIXO_ARQUIVO_POR_SERIE: Record<SerieLogSaude, string> = {
  uptime_backends: "uptime",
  vm_gcp: "vm_gcp",
  saude_clima: "saude_clima",
};

const TODAS_AS_SERIES: readonly SerieLogSaude[] = [
  "uptime_backends",
  "vm_gcp",
  "saude_clima",
];

/** Constrói a chave canônica no R2 Privado para um dia UTC (`AAAA-MM-DD`). */
export function construirChaveLogSaude(
  serie: SerieLogSaude,
  dataUtc: string,
  compactado = false,
): string {
  const [ano, mes] = dataUtc.split("-");
  const prefixoArquivo = PREFIXO_ARQUIVO_POR_SERIE[serie];
  const extensao = compactado ? "ndjson.gz" : "ndjson";
  return `logs_saude/${serie}/ano=${ano}/mes=${mes}/${prefixoArquivo}_${dataUtc}.${extensao}`;
}

async function comprimirTextoGzip(texto: string): Promise<Uint8Array> {
  const stream = new Blob([texto])
    .stream()
    .pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function descomprimirBytesGzip(bytes: ArrayBuffer): Promise<string> {
  const stream = new Blob([bytes])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"));
  return await new Response(stream).text();
}

function analisarLinhasNdjson<T extends { ts: string }>(conteudo: string): T[] {
  const linhas: T[] = [];
  for (const linhaBruta of conteudo.split(/\r?\n/)) {
    const limpa = linhaBruta.trim();
    if (!limpa) continue;
    linhas.push(JSON.parse(limpa) as T);
  }
  return linhas;
}

function mesclarEDeduplicarPorTs<T extends { ts: string }>(
  itens: readonly T[],
): T[] {
  const mapaPorTs = new Map<string, T>();
  for (const item of itens) {
    mapaPorTs.set(item.ts, item);
  }
  return [...mapaPorTs.values()].sort((a, b) => a.ts.localeCompare(b.ts));
}

function serializarNdjson<T>(itens: readonly T[]): string {
  return itens.map((item) => JSON.stringify(item)).join("\n") + "\n";
}

/**
 * Anexa um registro JSON como nova linha no arquivo `.ndjson` do dia UTC correspondente a `registro.ts`.
 */
export async function anexarLinhaNdjsonR2<T extends { ts: string }>(
  bucket: BucketR2Compativel,
  serie: SerieLogSaude,
  registro: T,
): Promise<string> {
  const dataUtc = registro.ts.slice(0, 10);
  const chave = construirChaveLogSaude(serie, dataUtc, false);
  const existente = await bucket.get(chave);
  const conteudoAnterior = existente ? await existente.text() : "";
  const novaLinha = `${JSON.stringify(registro)}\n`;
  const conteudoFinal = conteudoAnterior.length > 0 && !conteudoAnterior.endsWith("\n")
    ? `${conteudoAnterior}\n${novaLinha}`
    : `${conteudoAnterior}${novaLinha}`;

  await bucket.put(chave, conteudoFinal, {
    httpMetadata: { contentType: "application/x-ndjson; charset=utf-8" },
  });
  return chave;
}

async function lerLinhasDiaR2<T extends { ts: string }>(
  bucket: BucketR2Compativel,
  serie: SerieLogSaude,
  dataUtc: string,
): Promise<T[]> {
  const [objGz, objBruto] = await Promise.all([
    bucket.get(construirChaveLogSaude(serie, dataUtc, true)),
    bucket.get(construirChaveLogSaude(serie, dataUtc, false)),
  ]);

  const acumulados: T[] = [];
  if (objGz) {
    const textoGz = await descomprimirBytesGzip(await objGz.arrayBuffer());
    acumulados.push(...analisarLinhasNdjson<T>(textoGz));
  }
  if (objBruto) {
    const textoBruto = await objBruto.text();
    acumulados.push(...analisarLinhasNdjson<T>(textoBruto));
  }
  return mesclarEDeduplicarPorTs(acumulados);
}

/**
 * Lê e consolida todas as linhas de uma série de log para o intervalo de datas UTC,
 * suportando transparentemente `.ndjson.gz`, `.ndjson` ou coexistência de ambos.
 */
export async function lerLinhasPeriodoR2<T extends { ts: string }>(
  bucket: BucketR2Compativel,
  serie: SerieLogSaude,
  datasUtc: readonly string[],
): Promise<T[]> {
  const porDia = await Promise.all(
    datasUtc.map((dataUtc) => lerLinhasDiaR2<T>(bucket, serie, dataUtc)),
  );
  return mesclarEDeduplicarPorTs(porDia.flat());
}

/**
 * Compacta de forma não-destrutiva os arquivos `.ndjson` de `D-1` de todas as 3 séries
 * operacionais (`uptime_backends`, `vm_gcp`, `saude_clima`) para `.ndjson.gz`:
 * caso já exista `.ndjson.gz` de `D-1`, mescla e deduplica por `ts` antes de gravar o novo `.gz`
 * e só remove o `.ndjson` bruto após confirmação de escrita.
 */
export async function compactarLogsDiaAnteriorR2(
  bucket: BucketR2Compativel,
  dataAnteriorUtc: string,
): Promise<string[]> {
  const chavesCompactadas: string[] = [];

  for (const serie of TODAS_AS_SERIES) {
    const chaveBruta = construirChaveLogSaude(serie, dataAnteriorUtc, false);
    const objBruto = await bucket.get(chaveBruta);
    if (!objBruto) {
      continue;
    }

    const chaveGz = construirChaveLogSaude(serie, dataAnteriorUtc, true);
    const objGzExistente = await bucket.get(chaveGz);
    const linhasCombinadas: Array<{ ts: string }> = [];

    if (objGzExistente) {
      const textoGz = await descomprimirBytesGzip(await objGzExistente.arrayBuffer());
      linhasCombinadas.push(...analisarLinhasNdjson<{ ts: string }>(textoGz));
    }
    linhasCombinadas.push(...analisarLinhasNdjson<{ ts: string }>(await objBruto.text()));

    const deduplicadas = mesclarEDeduplicarPorTs(linhasCombinadas);
    const bytesGz = await comprimirTextoGzip(serializarNdjson(deduplicadas));

    await bucket.put(chaveGz, bytesGz, {
      httpMetadata: { contentType: "application/gzip" },
    });
    await bucket.delete(chaveBruta);
    chavesCompactadas.push(chaveGz);
  }

  return chavesCompactadas;
}

/**
 * Agrega disponibilidade (`uptime_pct`), latência média, latência P95 e estado mais recente
 * por alvo a partir de uma lista cronológica de linhas `LinhaLogUptimeBackends`.
 */
export function agregarDisponibilidadeAlvos(
  logs: readonly LinhaLogUptimeBackends[],
): ResumoDisponibilidadeAlvo[] {
  const porAlvo = new Map<
    string,
    {
      total: number;
      ok: number;
      latenciasOk: number[];
      ultimoOk: boolean | null;
      ultimoStatus: number | null;
      ultimoTs: string | null;
    }
  >();

  for (const linha of logs) {
    for (const [alvo, sonda] of Object.entries(linha.alvos)) {
      let acc = porAlvo.get(alvo);
      if (!acc) {
        acc = {
          total: 0,
          ok: 0,
          latenciasOk: [],
          ultimoOk: null,
          ultimoStatus: null,
          ultimoTs: null,
        };
        porAlvo.set(alvo, acc);
      }
      acc.total += 1;
      if (sonda.ok) {
        acc.ok += 1;
        acc.latenciasOk.push(sonda.ms);
      }
      if (acc.ultimoTs === null || linha.ts >= acc.ultimoTs) {
        acc.ultimoTs = linha.ts;
        acc.ultimoOk = sonda.ok;
        acc.ultimoStatus = sonda.status;
      }
    }
  }

  return [...porAlvo.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([alvo, acc]) => {
      const uptimePct = Math.round((acc.ok / acc.total) * 10_000) / 100;
      const latenciasOrdenadas = [...acc.latenciasOk].sort((a, b) => a - b);
      const latenciaMedia = latenciasOrdenadas.length > 0
        ? Math.round(
          (latenciasOrdenadas.reduce((soma, v) => soma + v, 0) /
            latenciasOrdenadas.length) * 10,
        ) / 10
        : null;
      const indiceP95 = latenciasOrdenadas.length > 0
        ? Math.min(
          latenciasOrdenadas.length - 1,
          Math.ceil(latenciasOrdenadas.length * 0.95) - 1,
        )
        : -1;
      const latenciaP95 = indiceP95 >= 0 ? latenciasOrdenadas[indiceP95] : null;

      return {
        alvo,
        uptime_pct: uptimePct,
        latencia_media_ms: latenciaMedia,
        latencia_p95_ms: latenciaP95,
        total_sondas: acc.total,
        sondas_ok: acc.ok,
        ultimo_ok: acc.ultimoOk,
        ultimo_status: acc.ultimoStatus,
        ultimo_ts: acc.ultimoTs,
      };
    });
}
