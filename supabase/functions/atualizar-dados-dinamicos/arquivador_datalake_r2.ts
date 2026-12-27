// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Gravador direto de micro-arquivos `v2/` (`.json.gz`) no Data Lake histórico privado
 * em Cloudflare R2 (`aresta-clima-historico`, PEA-0040).
 *
 * Regras estruturais:
 * - Zero buffering em PostgreSQL: cada rodada, tick de 10 min, quadro PARDIG, alteração de
 *   avisos INMET, snapshot diário do cadastro CEMADEN e catálogo diário de pontos é comprimido
 *   em gzip e gravado diretamente sob `v2/...`.
 * - Derivação sem colisão de chaves:
 *   - `weathernext_3`: `data_utc` e `{AAAAMMDDTHHMMSSZ}` derivam de `rodada_modelo_utc`.
 *   - `open_meteo_*` / `met_norway`: `{AAAAMMDDTHHMMSSZ}` deriva de `coletado_em` e
 *     `data_utc` deriva de `rodada_modelo_utc` quando presente, senão `coletado_em`.
 *   - `pardig`: `data_utc` e `{AAAAMMDDTHHMMZ}` (sem segundos) derivam de `quadro_utc`.
 * - Hashes canônicos de deduplicação excluem timestamps voláteis (`coletado_em`, `gerado_em`, `data_utc`).
 */

import type {
  AlertaInmetHistoricoR2,
  CatalogoPontosDiaR2,
  EstacaoCadastroCemadenR2,
  MicroArquivoAvisosInmetR2,
  MicroArquivoPardigR2,
  MicroArquivoPrevisaoR2,
  MicroArquivoRadarCalibracaoR2,
  MicroArquivoTempoRealR2,
  ObservacaoRadarPicoR2,
  PontoCatalogoDiaR2,
  ResumoBolhasIncendioR2,
  SerieCelulaPrevisaoR2,
  SnapshotCadastroCemadenR2,
  SnapshotCemadenNacionalR2,
} from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import {
  type InterfaceRelatorSentry,
  relatarErroSentry,
} from "../compartilhado/relator_sentry.ts";
import type { EstacaoPluviometricaCemaden } from "./pluviometros_cemaden.ts";
import type { InterfacePublicadorR2 } from "./publicador_r2_sigv4.ts";
import { calcularSha256Hex } from "./publicador_r2_sigv4.ts";

export const VERSAO_SCHEMA_DATALAKE_R2 = 2;
const ENCODER_UTF8 = new TextEncoder();
const NOME_SERVICO_SENTRY = "supabase-atualizar-dados-dinamicos";

export type FontePrevisaoDataLakeV2 = MicroArquivoPrevisaoR2["fonte_id"];
export type EscopoDataLakeV2 = "publico" | "calibracao";

/** Formata a partição Hive `ano=AAAA/mes=MM/dia=DD` a partir de `YYYY-MM-DD`. */
export function particaoDataUtc(dataUtc: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dataUtc.trim());
  if (!m) {
    throw new Error(`Data UTC inválida para partição Data Lake v2: '${dataUtc}'.`);
  }
  return `ano=${m[1]}/mes=${m[2]}/dia=${m[3]}`;
}

/** Formata um instante ISO-8601 UTC como `AAAAMMDDTHHMMSSZ` (16 caracteres). */
export function formatarCarimboIsoCompacto(isoUtc: string): string {
  const ms = Date.parse(isoUtc);
  if (!Number.isFinite(ms)) {
    throw new Error(`Timestamp ISO UTC inválido para Data Lake v2: '${isoUtc}'.`);
  }
  const iso = new Date(ms).toISOString();
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}T${
    iso.slice(11, 13)
  }${iso.slice(14, 16)}${iso.slice(17, 19)}Z`;
}

/** Formata um instante ISO-8601 UTC como `AAAAMMDDTHHMMZ` (sem segundos, padrão PARDIG v2). */
export function formatarCarimboIsoSemSegundos(isoUtc: string): string {
  const compacto = formatarCarimboIsoCompacto(isoUtc);
  return `${compacto.slice(0, 13)}Z`;
}

/**
 * Gera `{ dataUtc, chave }` para um micro-arquivo de previsão `v2/` (público ou calibração).
 * Em `weathernext_3`, `data_utc` e carimbo derivam de `rodadaModeloUtc` (evita colisão entre
 * 2 rodadas coletadas no mesmo tick); nos modelos abertos, o carimbo deriva de `coletadoEm`.
 */
export function chaveMicroArquivoPrevisaoV2(entrada: {
  escopo: EscopoDataLakeV2;
  fonteId: FontePrevisaoDataLakeV2;
  rodadaModeloUtc: string;
  coletadoEm: string;
}): { dataUtc: string; chave: string } {
  const prefixo = entrada.escopo === "publico"
    ? "v2/previsoes"
    : "v2/calibracao/previsoes";
  const rodadaValida = Number.isFinite(Date.parse(entrada.rodadaModeloUtc));
  if (entrada.fonteId === "weathernext_3") {
    if (!rodadaValida) {
      throw new Error(
        "weathernext_3 exige rodadaModeloUtc ISO-8601 válida para gerar chave R2 v2.",
      );
    }
    const isoRodada = new Date(Date.parse(entrada.rodadaModeloUtc))
      .toISOString();
    const dataUtc = isoRodada.slice(0, 10);
    const carimbo = formatarCarimboIsoCompacto(isoRodada);
    return {
      dataUtc,
      chave: `${prefixo}/${particaoDataUtc(dataUtc)}/${entrada.fonteId}_${carimbo}.json.gz`,
    };
  }

  const carimbo = formatarCarimboIsoCompacto(entrada.coletadoEm);
  const dataUtc = rodadaValida
    ? new Date(Date.parse(entrada.rodadaModeloUtc)).toISOString().slice(0, 10)
    : new Date(Date.parse(entrada.coletadoEm)).toISOString().slice(0, 10);
  return {
    dataUtc,
    chave: `${prefixo}/${particaoDataUtc(dataUtc)}/${entrada.fonteId}_${carimbo}.json.gz`,
  };
}

/** Gera `{ dataUtc, chave }` para `v2/observacoes/tempo_real/.../tempo_real_{AAAAMMDDTHHMMSSZ}.json.gz`. */
export function chaveMicroArquivoTempoRealV2(
  coletadoEm: string,
): { dataUtc: string; chave: string } {
  const carimbo = formatarCarimboIsoCompacto(coletadoEm);
  const dataUtc = new Date(Date.parse(coletadoEm)).toISOString().slice(0, 10);
  return {
    dataUtc,
    chave: `v2/observacoes/tempo_real/${particaoDataUtc(dataUtc)}/tempo_real_${carimbo}.json.gz`,
  };
}

/** Gera `{ dataUtc, chave }` para `v2/calibracao/observacoes/tempo_real/.../radar_{AAAAMMDDTHHMMSSZ}.json.gz`. */
export function chaveMicroArquivoRadarCalibracaoV2(
  coletadoEm: string,
): { dataUtc: string; chave: string } {
  const carimbo = formatarCarimboIsoCompacto(coletadoEm);
  const dataUtc = new Date(Date.parse(coletadoEm)).toISOString().slice(0, 10);
  return {
    dataUtc,
    chave: `v2/calibracao/observacoes/tempo_real/${particaoDataUtc(dataUtc)}/radar_${carimbo}.json.gz`,
  };
}

/** Gera `{ dataUtc, chave }` para PARDIG `v2/` (público ou calibração) usando `quadroUtc` sem segundos. */
export function chaveMicroArquivoPardigV2(entrada: {
  escopo: EscopoDataLakeV2;
  quadroUtc: string;
}): { dataUtc: string; chave: string } {
  const carimbo = formatarCarimboIsoSemSegundos(entrada.quadroUtc);
  const dataUtc = new Date(Date.parse(entrada.quadroUtc)).toISOString().slice(0, 10);
  const prefixo = entrada.escopo === "publico"
    ? "v2/observacoes/pardig"
    : "v2/calibracao/observacoes/pardig";
  return {
    dataUtc,
    chave: `${prefixo}/${particaoDataUtc(dataUtc)}/pardig_${carimbo}.json.gz`,
  };
}

/** Gera `{ dataUtc, chave }` para `v2/observacoes/inmet_avisos/.../avisos_{AAAAMMDDTHHMMSSZ}.json.gz`. */
export function chaveMicroArquivoAvisosInmetV2(
  coletadoEm: string,
): { dataUtc: string; chave: string } {
  const carimbo = formatarCarimboIsoCompacto(coletadoEm);
  const dataUtc = new Date(Date.parse(coletadoEm)).toISOString().slice(0, 10);
  return {
    dataUtc,
    chave: `v2/observacoes/inmet_avisos/${particaoDataUtc(dataUtc)}/avisos_${carimbo}.json.gz`,
  };
}

/** Gera a chave diária do snapshot completo do cadastro CEMADEN (`v2/observacoes/cemaden_cadastro/.../cadastro_AAAA-MM-DD.json.gz`). */
export function chaveSnapshotCadastroCemadenV2(dataUtc: string): string {
  return `v2/observacoes/cemaden_cadastro/${particaoDataUtc(dataUtc)}/cadastro_${dataUtc}.json.gz`;
}

/** Gera a chave diária do catálogo de pontos (`v2/catalogo/` ou `v2/calibracao/catalogo/`). */
export function chaveCatalogoPontosV2(entrada: {
  escopo: EscopoDataLakeV2;
  dataUtc: string;
}): string {
  if (entrada.escopo === "publico") {
    return `v2/catalogo/${particaoDataUtc(entrada.dataUtc)}/catalogo_picos_${entrada.dataUtc}.json.gz`;
  }
  return `v2/calibracao/catalogo/${particaoDataUtc(entrada.dataUtc)}/catalogo_calibracao_${entrada.dataUtc}.json.gz`;
}

/** Comprime qualquer objeto JSON serializável em gzip binário UTF-8. */
export async function comprimirJsonGzip(objeto: unknown): Promise<Uint8Array> {
  const bytesUtf8 = ENCODER_UTF8.encode(JSON.stringify(objeto));
  const comprimido = await new Response(
    new Blob([bytesUtf8]).stream().pipeThrough(new CompressionStream("gzip")),
  ).arrayBuffer();
  return new Uint8Array(comprimido);
}

/**
 * Monta o `SnapshotCemadenNacionalR2` colunar determinístico (ordenado por `idestacao`)
 * preservando `null` estrito em todos os 9 acumulados ausentes e normalizando `ufs_falhas`.
 */
export function montarSnapshotCemadenNacionalV2(
  estacoesValidas: ReadonlyArray<EstacaoPluviometricaCemaden>,
  ufsFalhas: ReadonlyArray<string>,
): SnapshotCemadenNacionalR2 {
  const ordenadas = [...estacoesValidas].sort(
    (a, b) => a.idEstacao - b.idEstacao,
  );
  const idestacao: number[] = [];
  const mm_10m: (number | null)[] = [];
  const acc_1h: (number | null)[] = [];
  const acc_3h: (number | null)[] = [];
  const acc_6h: (number | null)[] = [];
  const acc_12h: (number | null)[] = [];
  const acc_24h: (number | null)[] = [];
  const acc_48h: (number | null)[] = [];
  const acc_72h: (number | null)[] = [];
  const acc_96h: (number | null)[] = [];
  const idade_min: (number | null)[] = [];
  const leitura_em: (string | null)[] = [];

  for (const e of ordenadas) {
    idestacao.push(e.idEstacao);
    mm_10m.push(typeof e.ultimos10mMm === "number" ? e.ultimos10mMm : null);
    acc_1h.push(e.acumulado1hBrutoMm ?? null);
    acc_3h.push(e.acumulado3hMm ?? null);
    acc_6h.push(e.acumulado6hMm ?? null);
    acc_12h.push(e.acumulado12hMm ?? null);
    acc_24h.push(e.acumulado24hMm ?? null);
    acc_48h.push(e.acumulado48hMm ?? null);
    acc_72h.push(e.acumulado72hMm ?? null);
    acc_96h.push(e.acumulado96hMm ?? null);
    idade_min.push(Number.isFinite(e.idadeMinutos) ? e.idadeMinutos : null);
    leitura_em.push(e.leituraEm.length > 0 ? e.leituraEm : null);
  }

  const ufsLimpas = Array.from(
    new Set(
      ufsFalhas
        .map((u) => u.trim().toUpperCase())
        .filter((u) => /^[A-Z]{2}$/.test(u)),
    ),
  ).sort();

  return {
    idestacao,
    mm_10m,
    acc_1h,
    acc_3h,
    acc_6h,
    acc_12h,
    acc_24h,
    acc_48h,
    acc_72h,
    acc_96h,
    idade_min,
    leitura_em,
    ufs_falhas: ufsLimpas,
  };
}

/**
 * Calcula hash SHA-256 canônico dos avisos INMET **excluindo `coletado_em`** para deduplicar
 * gravações em `v2/observacoes/inmet_avisos/` somente quando o conteúdo dos avisos mudar.
 */
export async function calcularHashAvisosInmetV2(
  alertas: ReadonlyArray<AlertaInmetHistoricoR2>,
): Promise<string> {
  const canonico = [...alertas]
    .map((a) => ({
      id_aviso: a.id_aviso,
      nivel: a.nivel,
      evento: a.evento,
      inicio_utc: a.inicio_utc,
      fim_utc: a.fim_utc,
      descricao: a.descricao ?? null,
      riscos: [...(a.riscos ?? [])],
      picos_afetados: [...a.picos_afetados].sort(),
    }))
    .sort((a, b) => a.id_aviso.localeCompare(b.id_aviso));
  return await calcularSha256Hex(ENCODER_UTF8.encode(JSON.stringify(canonico)));
}

function ordenarObjetoRecord<T>(
  rec: Readonly<Record<string, T>> | undefined,
): Record<string, T> | undefined {
  if (!rec) return undefined;
  const out: Record<string, T> = {};
  for (const k of Object.keys(rec).sort()) {
    out[k] = rec[k];
  }
  return out;
}

/**
 * Calcula hash SHA-256 canônico do conjunto de pontos de catálogo (`público` ou `calibração`)
 * **excluindo `gerado_em` e `data_utc`** para só regravar no mesmo dia se o mapeamento mudar.
 */
export async function calcularHashPontosCatalogoV2(
  pontos: ReadonlyArray<PontoCatalogoDiaR2>,
): Promise<string> {
  const canonico = [...pontos]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((p) => ({
      id: p.id,
      tipo: p.tipo,
      rotulo: p.rotulo ?? null,
      uf: p.uf ?? null,
      latitude: p.latitude,
      longitude: p.longitude,
      altitude_m: p.altitude_m,
      estacao_cemaden_id: p.estacao_cemaden_id ?? null,
      estacao_inmet_codigo: p.estacao_inmet_codigo ?? null,
      celulas_por_fonte: ordenarObjetoRecord(p.celulas_por_fonte) ?? {},
      escopo_por_fonte: ordenarObjetoRecord(p.escopo_por_fonte) ?? null,
    }));
  return await calcularSha256Hex(ENCODER_UTF8.encode(JSON.stringify(canonico)));
}

export interface ContextoPublicacaoDataLakeV2 {
  bucketHistorico: string;
  publicadorR2: InterfacePublicadorR2;
  relatorSentry?: InterfaceRelatorSentry;
  dsnSentry?: string;
  ambienteSentry?: string;
}

/**
 * Comprime e grava um micro-arquivo JSON `.json.gz` no bucket privado R2.
 * Em falha de upload, reporta imediatamente ao Sentry (Fail-Fast) e relança a exceção.
 */
export async function publicarMicroArquivoJsonGzipR2(
  ctx: ContextoPublicacaoDataLakeV2,
  chave: string,
  categoria: string,
  payload: unknown,
): Promise<number> {
  try {
    const corpo = await comprimirJsonGzip(payload);
    // Objetos `.json.gz` do Data Lake privado usam apenas `Content-Type: application/gzip`
    // (sem `Content-Encoding: gzip`) para evitar auto-descompressão transparente por clientes HTTP/fetch.
    await ctx.publicadorR2.publicarObjeto({
      bucket: ctx.bucketHistorico,
      chave,
      corpo,
      contentType: "application/gzip",
    });
    return corpo.byteLength;
  } catch (erro) {
    await relatarErroSentry(
      erro,
      {
        dsn: ctx.dsnSentry,
        servico: NOME_SERVICO_SENTRY,
        ambiente: ctx.ambienteSentry,
        nivel: "error",
        fingerprint: ["datalake-r2-v2-falha-upload", categoria],
        tags: { fonte: "datalake_r2_v2", categoria },
        extras: { chave },
      },
      ctx.relatorSentry,
    );
    throw erro;
  }
}

/** Grava um `MicroArquivoPrevisaoR2` (`v2/previsoes/` ou `v2/calibracao/previsoes/`). */
export async function publicarMicroArquivoPrevisaoV2(
  ctx: ContextoPublicacaoDataLakeV2,
  entrada: {
    escopo: EscopoDataLakeV2;
    fonteId: FontePrevisaoDataLakeV2;
    gradeGraus: number;
    coletadoEm: string;
    rodadaModeloUtc: string;
    previsoesPorCelula: Record<string, SerieCelulaPrevisaoR2>;
  },
): Promise<{ chave: string; bytesGzip: number }> {
  const { dataUtc, chave } = chaveMicroArquivoPrevisaoV2({
    escopo: entrada.escopo,
    fonteId: entrada.fonteId,
    rodadaModeloUtc: entrada.rodadaModeloUtc,
    coletadoEm: entrada.coletadoEm,
  });
  const payload: MicroArquivoPrevisaoR2 = {
    versao_schema: VERSAO_SCHEMA_DATALAKE_R2,
    data_utc: dataUtc,
    coletado_em: entrada.coletadoEm,
    fonte_id: entrada.fonteId,
    grade_graus: entrada.gradeGraus,
    escopo: entrada.escopo,
    previsoes_por_celula: entrada.previsoesPorCelula,
  };
  const bytesGzip = await publicarMicroArquivoJsonGzipR2(
    ctx,
    chave,
    `previsao_${entrada.escopo}`,
    payload,
  );
  return { chave, bytesGzip };
}

/** Grava um `MicroArquivoTempoRealR2` em `v2/observacoes/tempo_real/`. */
export async function publicarMicroArquivoTempoRealV2(
  ctx: ContextoPublicacaoDataLakeV2,
  entrada: {
    coletadoEm: string;
    cemadenNacional: SnapshotCemadenNacionalR2;
    radarPorPico: Record<string, ObservacaoRadarPicoR2>;
    bolhasIncendioResumo: ResumoBolhasIncendioR2 | null;
  },
): Promise<{ chave: string; bytesGzip: number }> {
  const { dataUtc, chave } = chaveMicroArquivoTempoRealV2(entrada.coletadoEm);
  const payload: MicroArquivoTempoRealR2 = {
    versao_schema: VERSAO_SCHEMA_DATALAKE_R2,
    data_utc: dataUtc,
    coletado_em: entrada.coletadoEm,
    cemaden_nacional: entrada.cemadenNacional,
    radar_por_pico: entrada.radarPorPico,
    bolhas_incendio_resumo: entrada.bolhasIncendioResumo,
  };
  const bytesGzip = await publicarMicroArquivoJsonGzipR2(
    ctx,
    chave,
    "tempo_real",
    payload,
  );
  return { chave, bytesGzip };
}

/** Grava um `MicroArquivoRadarCalibracaoR2` em `v2/calibracao/observacoes/tempo_real/`. */
export async function publicarMicroArquivoRadarCalibracaoV2(
  ctx: ContextoPublicacaoDataLakeV2,
  entrada: {
    coletadoEm: string;
    radarPorPonto: Record<string, ObservacaoRadarPicoR2>;
  },
): Promise<{ chave: string; bytesGzip: number }> {
  const { dataUtc, chave } = chaveMicroArquivoRadarCalibracaoV2(
    entrada.coletadoEm,
  );
  const payload: MicroArquivoRadarCalibracaoR2 = {
    versao_schema: VERSAO_SCHEMA_DATALAKE_R2,
    data_utc: dataUtc,
    coletado_em: entrada.coletadoEm,
    radar_por_ponto: entrada.radarPorPonto,
  };
  const bytesGzip = await publicarMicroArquivoJsonGzipR2(
    ctx,
    chave,
    "radar_calibracao",
    payload,
  );
  return { chave, bytesGzip };
}

/** Grava um `MicroArquivoPardigR2` em `v2/observacoes/pardig/` ou `v2/calibracao/observacoes/pardig/`. */
export async function publicarMicroArquivoPardigV2(
  ctx: ContextoPublicacaoDataLakeV2,
  entrada: {
    escopo: EscopoDataLakeV2;
    quadroUtc: string;
    coletadoEm: string;
    precipitacaoMmPorPonto: Record<string, number | null>;
  },
): Promise<{ chave: string; bytesGzip: number }> {
  const { dataUtc, chave } = chaveMicroArquivoPardigV2({
    escopo: entrada.escopo,
    quadroUtc: entrada.quadroUtc,
  });
  const payload: MicroArquivoPardigR2 = {
    versao_schema: VERSAO_SCHEMA_DATALAKE_R2,
    data_utc: dataUtc,
    quadro_utc: entrada.quadroUtc,
    coletado_em: entrada.coletadoEm,
    escopo: entrada.escopo,
    precipitacao_mm_por_ponto: entrada.precipitacaoMmPorPonto,
  };
  const bytesGzip = await publicarMicroArquivoJsonGzipR2(
    ctx,
    chave,
    `pardig_${entrada.escopo}`,
    payload,
  );
  return { chave, bytesGzip };
}

/** Grava um `MicroArquivoAvisosInmetR2` em `v2/observacoes/inmet_avisos/`. */
export async function publicarMicroArquivoAvisosInmetV2(
  ctx: ContextoPublicacaoDataLakeV2,
  entrada: {
    coletadoEm: string;
    hashAvisos: string;
    alertas: AlertaInmetHistoricoR2[];
  },
): Promise<{ chave: string; bytesGzip: number }> {
  const { dataUtc, chave } = chaveMicroArquivoAvisosInmetV2(entrada.coletadoEm);
  const payload: MicroArquivoAvisosInmetR2 = {
    versao_schema: VERSAO_SCHEMA_DATALAKE_R2,
    data_utc: dataUtc,
    coletado_em: entrada.coletadoEm,
    hash_avisos: entrada.hashAvisos,
    alertas: entrada.alertas,
  };
  const bytesGzip = await publicarMicroArquivoJsonGzipR2(
    ctx,
    chave,
    "inmet_avisos",
    payload,
  );
  return { chave, bytesGzip };
}

/** Grava o `SnapshotCadastroCemadenR2` diário em `v2/observacoes/cemaden_cadastro/`. */
export async function publicarSnapshotCadastroCemadenV2(
  ctx: ContextoPublicacaoDataLakeV2,
  entrada: {
    dataUtc: string;
    coletadoEm: string;
    estacoes: EstacaoCadastroCemadenR2[];
  },
): Promise<{ chave: string; bytesGzip: number }> {
  const chave = chaveSnapshotCadastroCemadenV2(entrada.dataUtc);
  const payload: SnapshotCadastroCemadenR2 = {
    versao_schema: VERSAO_SCHEMA_DATALAKE_R2,
    data_utc: entrada.dataUtc,
    coletado_em: entrada.coletadoEm,
    total_estacoes: entrada.estacoes.length,
    estacoes: entrada.estacoes,
  };
  const bytesGzip = await publicarMicroArquivoJsonGzipR2(
    ctx,
    chave,
    "cemaden_cadastro",
    payload,
  );
  return { chave, bytesGzip };
}

/** Grava o `CatalogoPontosDiaR2` (`v2/catalogo/` ou `v2/calibracao/catalogo/`). */
export async function publicarCatalogoPontosV2(
  ctx: ContextoPublicacaoDataLakeV2,
  entrada: {
    escopo: EscopoDataLakeV2;
    dataUtc: string;
    geradoEm: string;
    pontos: PontoCatalogoDiaR2[];
  },
): Promise<{ chave: string; bytesGzip: number }> {
  const chave = chaveCatalogoPontosV2({
    escopo: entrada.escopo,
    dataUtc: entrada.dataUtc,
  });
  const payload: CatalogoPontosDiaR2 = {
    versao_schema: VERSAO_SCHEMA_DATALAKE_R2,
    data_utc: entrada.dataUtc,
    gerado_em: entrada.geradoEm,
    escopo: entrada.escopo,
    pontos: entrada.pontos,
  };
  const bytesGzip = await publicarMicroArquivoJsonGzipR2(
    ctx,
    chave,
    `catalogo_${entrada.escopo}`,
    payload,
  );
  return { chave, bytesGzip };
}
