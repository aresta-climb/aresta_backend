// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Coletor de quadros de 15 minutos do dataset público PARDIG-NRT (Google DeepMind)
 * em formato Zarr v3 comprimido com `zstd` (`float32`, grade global `1801 × 3600`,
 * `lat -90..90`, `lon 0..359.9`, unidade `m h**-1` convertida para acumulado de 15 min em `mm`).
 *
 * Processa estritamente de forma sequencial no máximo `2` quadros por tick para manter o pico
 * de memória (~30 MB) dentro do teto de `256 MB` da Edge Function.
 */

import { decompress } from "fzstd";
import type { QuadroPardigObservacaoR2 } from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import {
  type InterfaceRelatorSentry,
  relatarErroSentry,
} from "../compartilhado/relator_sentry.ts";
import { arredondar } from "./geometria_contornos.ts";
import type { PontoGeograficoGrade } from "./grade_celulas_clima.ts";
import type { RegistroSaudeFontes } from "./saude_fontes.ts";
import type { PicoCoordenada } from "./tipos_clima.ts";

export const URL_BASE_PARDIG_NRT =
  "https://storage.googleapis.com/pardig_1/NRT/zarr/2026_to_present";
export const PARDIG_TOTAL_LATS = 1801;
export const PARDIG_TOTAL_LONS = 3600;
export const PARDIG_TOTAL_BYTES = PARDIG_TOTAL_LATS * PARDIG_TOTAL_LONS * 4;
export const MAX_QUADROS_PARDIG_POR_TICK = 2;
export const JANELA_LACUNA_PERMANENTE_PARDIG_MS = 12 * 60 * 60 * 1000;
export const MAX_TENTATIVAS_HTTP_PARDIG = 2;
export const ATRASO_RETRY_PARDIG_MS = 500;
export const TETO_RETRY_AFTER_PARDIG_MS = 3_000;
const PASSO_QUADRO_PARDIG_MS = 15 * 60 * 1000;
const ATRASO_INICIAL_BOOT_PARDIG_MS = 6 * 60 * 60 * 1000;
/** `1 m h**-1` durante `15 min` (`0,25 h`) = `1000 * 0,25 = 250 mm`. */
const FATOR_MH_PARA_MM_15M = 250;

export interface OpcoesColetaPardig {
  picos: ReadonlyArray<PicoCoordenada>;
  /** Pontos privados de calibração extraídos na mesma descompressão Zstd em mapa separado. */
  pontosCalibracao?: ReadonlyArray<PontoGeograficoGrade>;
  ultimoQuadroPardigUtc: string | null;
  agora: Date;
  urlBase?: string;
  saude?: RegistroSaudeFontes;
  maxQuadrosPorTick?: number;
  timeoutMs?: number;
  maxTentativasHttp?: number;
  atrasoRetryMs?: number;
  tetoRetryAfterMs?: number;
  fetchFn?: typeof fetch;
  relatorSentry?: InterfaceRelatorSentry;
  dsnSentry?: string;
  ambienteSentry?: string;
}

/**
 * Interpreta o cabeçalho HTTP `Retry-After` (segundos inteiros ou data HTTP RFC 9110)
 * retornando o tempo de espera em milissegundos, ou `null` quando ausente ou inválido.
 */
export function calcularAtrasoRetryAfterMs(
  cabecalho: string | null,
  agoraMs: number,
): number | null {
  if (!cabecalho) return null;
  const limpo = cabecalho.trim();
  if (!limpo) return null;
  if (/^\d+$/.test(limpo)) {
    return Number(limpo) * 1000;
  }
  const alvoMs = Date.parse(limpo);
  if (!Number.isFinite(alvoMs)) return null;
  return Math.max(0, alvoMs - agoraMs);
}

function statusHttpTransitorioPardig(status: number): boolean {
  return status === 429 || status >= 500;
}

/**
 * Executa requisição HTTP GET/HEAD idempotente no bucket PARDIG-NRT com retry curto
 * para falhas transitórias (`HTTP 429`, `>= 500` ou erro de rede/timeout), respeitando
 * `Retry-After` até `tetoRetryAfterMs` e falhando rápido em `4xx` definitivos ou `Retry-After` longo.
 */
async function buscarPardigComRetryCurto(
  fetchFn: typeof fetch,
  url: string,
  opcoes: {
    method?: string;
    timeoutMs: number;
    maxTentativas: number;
    atrasoRetryMs: number;
    tetoRetryAfterMs: number;
  },
): Promise<Response> {
  for (let tentativa = 1;; tentativa++) {
    try {
      const resp = await fetchFn(url, {
        method: opcoes.method,
        signal: AbortSignal.timeout(opcoes.timeoutMs),
      });
      if (
        !resp.ok &&
        statusHttpTransitorioPardig(resp.status) &&
        tentativa < opcoes.maxTentativas
      ) {
        const retryAfterMs = calcularAtrasoRetryAfterMs(
          resp.headers.get("retry-after"),
          Date.now(),
        );
        if (retryAfterMs !== null && retryAfterMs > opcoes.tetoRetryAfterMs) {
          return resp;
        }
        await resp.body?.cancel();
        const esperaMs = Math.max(opcoes.atrasoRetryMs, retryAfterMs ?? 0);
        await new Promise((resolve) => setTimeout(resolve, esperaMs));
        continue;
      }
      return resp;
    } catch (erro) {
      if (tentativa >= opcoes.maxTentativas) throw erro;
      await new Promise((resolve) => setTimeout(resolve, opcoes.atrasoRetryMs));
    }
  }
}

export interface QuadroColetadoPardigV2 extends QuadroPardigObservacaoR2 {
  precipitacao_mm_por_calibracao: Record<string, number | null>;
}

export interface ResultadoColetaPardig {
  quadrosColetados: QuadroColetadoPardigV2[];
  ultimoQuadroPardigUtc: string | null;
  lacunasPuladas: string[];
  houveErroFatal: boolean;
}

/** Formata um instante UTC no carimbo de pasta do bucket `pardig_1` (`YYYYMMDDTHHMMSS`). */
export function formatarCarimboPardig(instante: Date): string {
  const ano = String(instante.getUTCFullYear()).padStart(4, "0");
  const mes = String(instante.getUTCMonth() + 1).padStart(2, "0");
  const dia = String(instante.getUTCDate()).padStart(2, "0");
  const hora = String(instante.getUTCHours()).padStart(2, "0");
  const min = String(instante.getUTCMinutes()).padStart(2, "0");
  const seg = String(instante.getUTCSeconds()).padStart(2, "0");
  return `${ano}${mes}${dia}T${hora}${min}${seg}`;
}

/**
 * Extrai a precipitação acumulada de 15 minutos (`mm`) para cada pico diretamente do buffer
 * descomprimido `float32` usando `DataView(buf.buffer, buf.byteOffset, buf.byteLength)` para
 * permanecer imune ao `byteOffset` não alinhado retornado pelo `fzstd`.
 */
export function extrairPrecipitacaoDeBufferPardig(
  descomprimido: Uint8Array,
  picos: ReadonlyArray<PontoGeograficoGrade>,
): Record<string, number | null> {
  if (descomprimido.byteLength !== PARDIG_TOTAL_BYTES) {
    throw new Error(
      `Chunk PARDIG com tamanho inesperado: ${descomprimido.byteLength} bytes (esperado ${PARDIG_TOTAL_BYTES}).`,
    );
  }
  const dv = new DataView(
    descomprimido.buffer,
    descomprimido.byteOffset,
    descomprimido.byteLength,
  );
  const saida: Record<string, number | null> = {};
  for (const pico of picos) {
    const idxLat = Math.max(
      0,
      Math.min(PARDIG_TOTAL_LATS - 1, Math.round((pico.latitude + 90) * 10)),
    );
    const lon360 = ((pico.longitude % 360) + 360) % 360;
    const idxLon = Math.round(lon360 * 10) % PARDIG_TOTAL_LONS;
    const offset = (idxLat * PARDIG_TOTAL_LONS + idxLon) * 4;
    const taxaMh = dv.getFloat32(offset, true);
    if (!Number.isFinite(taxaMh) || taxaMh < 0) {
      saida[pico.id] = null;
    } else {
      saida[pico.id] = arredondar(taxaMh * FATOR_MH_PARA_MM_15M, 4);
    }
  }
  return saida;
}

function calcularProximoQuadroInicialMs(
  ultimoQuadroPardigUtc: string | null,
  agoraMs: number,
): number {
  if (ultimoQuadroPardigUtc && Number.isFinite(Date.parse(ultimoQuadroPardigUtc))) {
    return Date.parse(ultimoQuadroPardigUtc) + PASSO_QUADRO_PARDIG_MS;
  }
  const alvoBoot = agoraMs - ATRASO_INICIAL_BOOT_PARDIG_MS;
  return Math.floor(alvoBoot / PASSO_QUADRO_PARDIG_MS) * PASSO_QUADRO_PARDIG_MS;
}

/**
 * Avança sequencialmente até `maxQuadrosPorTick` (padrão `2`) quadros PARDIG-NRT de 15 min,
 * respeitando marcador `success` e protegendo contra deadlock por lacuna permanente (`> 12 h`).
 */
export async function coletarQuadrosPardig(
  opcoes: OpcoesColetaPardig,
): Promise<ResultadoColetaPardig> {
  const urlBase = (opcoes.urlBase ?? URL_BASE_PARDIG_NRT).replace(/\/+$/, "");
  const fetchFn = opcoes.fetchFn ?? fetch;
  const timeoutMs = opcoes.timeoutMs ?? 12_000;
  const maxTentativas = Math.max(
    1,
    opcoes.maxTentativasHttp ?? MAX_TENTATIVAS_HTTP_PARDIG,
  );
  const atrasoRetryMs = Math.max(
    0,
    opcoes.atrasoRetryMs ?? ATRASO_RETRY_PARDIG_MS,
  );
  const tetoRetryAfterMs = Math.max(
    0,
    opcoes.tetoRetryAfterMs ?? TETO_RETRY_AFTER_PARDIG_MS,
  );
  const maxQuadros = Math.max(
    1,
    opcoes.maxQuadrosPorTick ?? MAX_QUADROS_PARDIG_POR_TICK,
  );
  const agoraMs = opcoes.agora.getTime();
  const coletadoEm = opcoes.agora.toISOString();

  const quadrosColetados: QuadroColetadoPardigV2[] = [];
  const lacunasPuladas: string[] = [];
  let ultimoQuadro = opcoes.ultimoQuadroPardigUtc;
  let proximoMs = calcularProximoQuadroInicialMs(ultimoQuadro, agoraMs);

  try {
    for (let passo = 0; passo < maxQuadros && proximoMs <= agoraMs; passo++) {
      const instanteQuadro = new Date(proximoMs);
      const quadroIso = instanteQuadro.toISOString();
      const carimbo = formatarCarimboPardig(instanteQuadro);

      const respSuccess = await buscarPardigComRetryCurto(
        fetchFn,
        `${urlBase}/${carimbo}/success`,
        {
          method: "HEAD",
          timeoutMs,
          maxTentativas,
          atrasoRetryMs,
          tetoRetryAfterMs,
        },
      );
      await respSuccess.body?.cancel();

      if (respSuccess.status === 404) {
        const idadeQuadroMs = agoraMs - proximoMs;
        if (idadeQuadroMs > JANELA_LACUNA_PERMANENTE_PARDIG_MS) {
          lacunasPuladas.push(quadroIso);
          ultimoQuadro = quadroIso;
          proximoMs += PASSO_QUADRO_PARDIG_MS;
          continue;
        }
        break;
      }

      if (!respSuccess.ok) {
        throw new Error(
          `PARDIG marcador success (${carimbo}) HTTP ${respSuccess.status}`,
        );
      }

      const respChunk = await buscarPardigComRetryCurto(
        fetchFn,
        `${urlBase}/${carimbo}/predictions.zarr/precipitation/c/0/0`,
        {
          timeoutMs,
          maxTentativas,
          atrasoRetryMs,
          tetoRetryAfterMs,
        },
      );
      if (!respChunk.ok) {
        await respChunk.body?.cancel();
        throw new Error(
          `PARDIG chunk precipitation (${carimbo}) HTTP ${respChunk.status}`,
        );
      }

      const comprimido = new Uint8Array(await respChunk.arrayBuffer());
      const descomprimido = decompress(comprimido);
      const precipitacaoPorPico = extrairPrecipitacaoDeBufferPardig(
        descomprimido,
        opcoes.picos,
      );
      const precipitacaoPorCalibracao =
        opcoes.pontosCalibracao && opcoes.pontosCalibracao.length > 0
          ? extrairPrecipitacaoDeBufferPardig(
            descomprimido,
            opcoes.pontosCalibracao,
          )
          : {};

      quadrosColetados.push({
        quadro_utc: quadroIso,
        coletado_em: coletadoEm,
        precipitacao_mm_por_pico: precipitacaoPorPico,
        precipitacao_mm_por_calibracao: precipitacaoPorCalibracao,
      });
      ultimoQuadro = quadroIso;
      proximoMs += PASSO_QUADRO_PARDIG_MS;
    }

    if (lacunasPuladas.length > 0) {
      const msgLacuna = `Lacuna permanente PARDIG (>12h) pulada: ${
        lacunasPuladas.join(", ")
      }`;
      opcoes.saude?.registrarParcial("pardig", msgLacuna);
      await relatarErroSentry(
        new Error(msgLacuna),
        {
          dsn: opcoes.dsnSentry,
          servico: "supabase-atualizar-dados-dinamicos",
          ambiente: opcoes.ambienteSentry,
          nivel: "warning",
          fingerprint: ["pardig-lacuna-permanente"],
          tags: { fonte: "pardig" },
          extras: { lacunas_puladas: lacunasPuladas },
        },
        opcoes.relatorSentry,
      );
    } else {
      opcoes.saude?.registrarSucesso(
        "pardig",
        quadrosColetados.length > 0
          ? `${quadrosColetados.length} quadros coletados até ${ultimoQuadro}`
          : `sem novo quadro publicado além de ${ultimoQuadro ?? "boot"}`,
      );
    }

    return {
      quadrosColetados,
      ultimoQuadroPardigUtc: ultimoQuadro,
      lacunasPuladas,
      houveErroFatal: false,
    };
  } catch (erro) {
    opcoes.saude?.registrarFalha("pardig", erro);
    return {
      quadrosColetados,
      ultimoQuadroPardigUtc: ultimoQuadro,
      lacunasPuladas,
      houveErroFatal: true,
    };
  }
}
