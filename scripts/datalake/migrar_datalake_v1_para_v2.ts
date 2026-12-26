// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Script *one-off* auditável e idempotente de migração do Data Lake climático `v1 -> v2`
 * (`PEA-0040` Anexo Técnico §7).
 *
 * Fluxo transacional em 4 fases globais:
 * 1. Backup intacto de 100% dos arquivos `v1/` (e eventual drenagem somente-leitura de
 *    `public.buffer_historico_clima_diario`) para `backup_v1/` no Google Drive com validação
 *    estrita `sha256Checksum === sha256Local`.
 * 2. Conversão global para micro-arquivos `v2/` (`migrado_de_v1: true`), preservando arquivos
 *    `v2/` nativos da Fatia 1 (`migrado_de_v1 !== true`), tratando transbordo de partição
 *    (`18Z` coletado às `01Z` -> gera `catalogo_picos` também em `dia=D-1`), ordenando `pico_id`
 *    deterministicamente e agrupando `alertas_inmet` pela chave destino.
 * 3. Auditoria global estrita relendo e descomprimindo o mapa exato de chaves `v2/` do R2.
 * 4. Corte limpo: remoção dos arquivos `v1/` no R2 somente após backup + auditoria 100% OK.
 */

import type {
  AlertaInmetHistoricoR2,
  ArquivoDiarioObservacoesR2,
  ArquivoDiarioPrevisoesR2,
  CatalogoPontosDiaR2,
  CoordenadaPicoSnapshotR2,
  MicroArquivoAvisosInmetR2,
  MicroArquivoPardigR2,
  MicroArquivoPrevisaoR2,
  MicroArquivoTempoRealR2,
  PontoCatalogoDiaR2,
  QuadroPardigObservacaoR2,
  RodadaPrevisaoPicoR2,
  SerieCelulaPrevisaoR2,
  SnapshotCemadenNacionalR2,
  TickTempoRealObservacaoR2,
} from "../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import {
  calcularHashAvisosInmetV2,
  chaveCatalogoPontosV2,
  chaveMicroArquivoAvisosInmetV2,
  chaveMicroArquivoPardigV2,
  chaveMicroArquivoPrevisaoV2,
  chaveMicroArquivoTempoRealV2,
  comprimirJsonGzip,
  type FontePrevisaoDataLakeV2,
  VERSAO_SCHEMA_DATALAKE_R2,
} from "../../supabase/functions/atualizar-dados-dinamicos/arquivador_datalake_r2.ts";
import {
  arredondarNaGrade,
  deduplicarPontosPorGrade,
  gerarChaveCelula,
} from "../../supabase/functions/atualizar-dados-dinamicos/grade_celulas_clima.ts";
import { calcularSha256Hex } from "../../supabase/functions/atualizar-dados-dinamicos/publicador_r2_sigv4.ts";
import {
  FONTES_PREVISAO_TODAS,
  obterDefinicaoFonte,
} from "../../supabase/functions/atualizar-dados-dinamicos/registro_fontes_clima.ts";
import {
  type InterfaceRelatorSentry,
  obterDsnSentryPadrao,
  relatarErroSentry,
} from "../../supabase/functions/compartilhado/relator_sentry.ts";
import { BUCKET_HISTORICO_PADRAO } from "./arquivar_datalake_google_drive.ts";
import {
  ClienteGoogleDriveOAuth,
  type InterfaceClienteGoogleDrive,
} from "./cliente_google_drive.ts";
import {
  ClienteR2DataLakeSigV4,
  type InterfaceClienteR2DataLake,
} from "./cliente_r2_s3_datalake.ts";

export const SERVICO_SENTRY_MIGRAR_V1_V2 = "aresta-backend-migrar-datalake-v2";

const DECODER_UTF8 = new TextDecoder();

/** Representação somente-leitura de uma linha residual de `public.buffer_historico_clima_diario`. */
export interface LinhaBufferPostgresResidual {
  data_utc: string;
  picos_coordenadas: CoordenadaPicoSnapshotR2[];
  rodadas: RodadaPrevisaoPicoR2[];
  ticks_tempo_real: TickTempoRealObservacaoR2[];
  quadros_pardig: QuadroPardigObservacaoR2[];
  alertas_inmet: AlertaInmetHistoricoR2[];
}

export interface OpcoesMigracaoV1ParaV2 {
  clienteR2: InterfaceClienteR2DataLake;
  clienteDrive: InterfaceClienteGoogleDrive;
  bucketHistorico?: string;
  pastaRaizDriveId: string;
  dryRun?: boolean;
  agora?: Date;
  lerLinhasBufferPostgres?: () => Promise<LinhaBufferPostgresResidual[]>;
  relatorSentry?: InterfaceRelatorSentry;
  dsnSentry?: string;
  ambienteSentry?: string;
}

export interface ResumoMigracaoV1ParaV2 {
  dryRun: boolean;
  arquivosV1Encontrados: number;
  linhasBufferDrenadas: number;
  arquivosV2Gravados: number;
  arquivosV2NativosPreservados: number;
  arquivosV1Removidos: number;
  contagemRodadasPorFonte: Record<string, number>;
  totalTicksTempoReal: number;
  totalQuadrosPardig: number;
  totalAlertasInmet: number;
}

interface ArtefatoPlanejadoV2 {
  chave: string;
  tipo: "previsao" | "tempo_real" | "pardig" | "avisos" | "catalogo";
  fonteId?: string;
  totalAlertasEsperado?: number;
  origens: Set<string>;
  payload:
    | MicroArquivoPrevisaoR2
    | MicroArquivoTempoRealR2
    | MicroArquivoPardigR2
    | MicroArquivoAvisosInmetR2
    | CatalogoPontosDiaR2;
}

interface EntradaPrevisaoComOrigem {
  origem: string;
  arquivo: ArquivoDiarioPrevisoesR2;
}

interface EntradaObservacaoComOrigem {
  origem: string;
  arquivo: ArquivoDiarioObservacoesR2;
}

function deveSubstituirSerieCelula(
  existente: SerieCelulaPrevisaoR2 | undefined,
  candidata: SerieCelulaPrevisaoR2,
): boolean {
  if (!existente) return true;
  if (candidata.horizonte_horas !== existente.horizonte_horas) {
    return candidata.horizonte_horas > existente.horizonte_horas;
  }
  return candidata.coletado_em > existente.coletado_em;
}

function mesclarSnapshotsCemaden(
  base: SnapshotCemadenNacionalR2,
  extra: SnapshotCemadenNacionalR2,
): SnapshotCemadenNacionalR2 {
  const porId = new Map<
    number,
    {
      mm_10m: number | null;
      acc_1h: number | null;
      acc_24h: number | null;
      idade_min: number | null;
      leitura_em: string | null;
    }
  >();
  for (const snap of [base, extra]) {
    for (let i = 0; i < snap.idestacao.length; i++) {
      const id = snap.idestacao[i];
      if (!porId.has(id)) {
        porId.set(id, {
          mm_10m: snap.mm_10m[i] ?? null,
          acc_1h: snap.acc_1h[i] ?? null,
          acc_24h: snap.acc_24h[i] ?? null,
          idade_min: snap.idade_min[i] ?? null,
          leitura_em: snap.leitura_em[i] ?? null,
        });
      }
    }
  }
  const ids = [...porId.keys()].sort((a, b) => a - b);
  return {
    idestacao: ids,
    mm_10m: ids.map((id) => porId.get(id)!.mm_10m),
    acc_1h: ids.map((id) => porId.get(id)!.acc_1h),
    acc_3h: ids.map(() => null),
    acc_6h: ids.map(() => null),
    acc_12h: ids.map(() => null),
    acc_24h: ids.map((id) => porId.get(id)!.acc_24h),
    acc_48h: ids.map(() => null),
    acc_72h: ids.map(() => null),
    acc_96h: ids.map(() => null),
    idade_min: ids.map((id) => porId.get(id)!.idade_min),
    leitura_em: ids.map((id) => porId.get(id)!.leitura_em),
    ufs_falhas: [],
  };
}

async function descomprimirGzipJson<T>(
  bytes: Uint8Array,
  chaveContexto: string,
): Promise<T> {
  if (bytes.byteLength < 2 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) {
    throw new Error(
      `Objeto '${chaveContexto}' sem cabeçalho gzip válido (0x1f 0x8b; recebido ${bytes.byteLength} bytes).`,
    );
  }
  const buf = await new Response(
    new Blob([new Uint8Array(bytes)]).stream().pipeThrough(
      new DecompressionStream("gzip"),
    ),
  ).arrayBuffer();
  return JSON.parse(DECODER_UTF8.decode(buf)) as T;
}

function construirCatalogoV2(
  dataUtc: string,
  geradoEm: string,
  picos: ReadonlyArray<CoordenadaPicoSnapshotR2>,
): CatalogoPontosDiaR2 {
  const picosOrdenados = [...picos].sort((a, b) =>
    a.pico_id.localeCompare(b.pico_id)
  );
  const picosGrade = picosOrdenados.map((p) => ({
    id: p.pico_id,
    latitude: p.latitude,
    longitude: p.longitude,
  }));
  const dedupPorFonte = new Map<string, Record<string, string>>();
  for (const fonteId of FONTES_PREVISAO_TODAS) {
    const def = obterDefinicaoFonte(fonteId)!;
    const dedup = deduplicarPontosPorGrade({
      picosPublicos: picosGrade,
      passoGraus: def.gradeDeduplicacaoGraus!,
    });
    dedupPorFonte.set(fonteId, dedup.mapaPicoParaCelula);
  }
  const pontos: PontoCatalogoDiaR2[] = picosOrdenados.map((p) => {
    const celulasPorFonte: Record<string, string> = {};
    for (const fonteId of FONTES_PREVISAO_TODAS) {
      const cid = dedupPorFonte.get(fonteId)?.[p.pico_id];
      if (cid) celulasPorFonte[fonteId] = cid;
    }
    return {
      id: p.pico_id,
      tipo: "pico_publico",
      latitude: p.latitude,
      longitude: p.longitude,
      altitude_m: p.altitude_m,
      celulas_por_fonte: celulasPorFonte,
    };
  });
  return {
    versao_schema: VERSAO_SCHEMA_DATALAKE_R2,
    data_utc: dataUtc,
    gerado_em: geradoEm,
    escopo: "publico",
    migrado_de_v1: true,
    pontos,
  };
}

function converterTickTempoRealV1(
  tick: TickTempoRealObservacaoR2,
): { dataUtc: string; chave: string; payload: MicroArquivoTempoRealR2 } {
  const { dataUtc, chave } = chaveMicroArquivoTempoRealV2(tick.coletado_em);
  // Extrai estações medidas únicas ordenadas por estacao_id sem fabricar zeros em acc_3h..acc_96h
  const estacoes = new Map<
    number,
    {
      mm_10m: number | null;
      acc_1h: number | null;
      acc_24h: number | null;
      idade_min: number | null;
      leitura_em: string | null;
    }
  >();
  for (
    const picoId of Object.keys(tick.cemaden_por_pico ?? {}).sort()
  ) {
    const obs = tick.cemaden_por_pico[picoId];
    if (!obs || obs.status !== "medido" || typeof obs.estacao_id !== "number") {
      continue;
    }
    if (!estacoes.has(obs.estacao_id)) {
      estacoes.set(obs.estacao_id, {
        mm_10m: obs.mm_10m ?? null,
        acc_1h: obs.acc_1h ?? null,
        acc_24h: obs.acc_24h ?? null,
        idade_min: obs.idade_min ?? null,
        leitura_em: obs.leitura_em ?? null,
      });
    }
  }
  const idsOrdenados = [...estacoes.keys()].sort((a, b) => a - b);
  const cemadenNacional: SnapshotCemadenNacionalR2 = {
    idestacao: idsOrdenados,
    mm_10m: idsOrdenados.map((id) => estacoes.get(id)!.mm_10m),
    acc_1h: idsOrdenados.map((id) => estacoes.get(id)!.acc_1h),
    acc_3h: idsOrdenados.map(() => null),
    acc_6h: idsOrdenados.map(() => null),
    acc_12h: idsOrdenados.map(() => null),
    acc_24h: idsOrdenados.map((id) => estacoes.get(id)!.acc_24h),
    acc_48h: idsOrdenados.map(() => null),
    acc_72h: idsOrdenados.map(() => null),
    acc_96h: idsOrdenados.map(() => null),
    idade_min: idsOrdenados.map((id) => estacoes.get(id)!.idade_min),
    leitura_em: idsOrdenados.map((id) => estacoes.get(id)!.leitura_em),
    ufs_falhas: [],
  };
  return {
    dataUtc,
    chave,
    payload: {
      versao_schema: VERSAO_SCHEMA_DATALAKE_R2,
      data_utc: dataUtc,
      coletado_em: tick.coletado_em,
      migrado_de_v1: true,
      cemaden_nacional: cemadenNacional,
      radar_por_pico: tick.radar_por_pico ?? {},
      bolhas_incendio_resumo: null,
    },
  };
}

function extrairRodadaRepresentativaV1(rodada: RodadaPrevisaoPicoR2): string {
  for (const picoId of Object.keys(rodada.previsoes_por_pico).sort()) {
    const r = rodada.previsoes_por_pico[picoId]?.rodada_modelo_utc;
    if (r && r.length > 0) return r;
  }
  return "";
}

function escolherCoordenadasParaData(
  dataAlvo: string,
  coordsPorData: Map<string, Map<string, CoordenadaPicoSnapshotR2>>,
): CoordenadaPicoSnapshotR2[] {
  const direto = coordsPorData.get(dataAlvo);
  if (direto && direto.size > 0) return [...direto.values()];
  const datasDisponiveis = [...coordsPorData.keys()].filter((d) =>
    (coordsPorData.get(d)?.size ?? 0) > 0
  ).sort();
  if (datasDisponiveis.length === 0) return [];
  // Escolhe a data mais próxima (ex.: D_0 para partição de transbordo D_0 - 1)
  const alvoMs = Date.parse(`${dataAlvo}T00:00:00Z`);
  datasDisponiveis.sort((a, b) =>
    Math.abs(Date.parse(`${a}T00:00:00Z`) - alvoMs) -
    Math.abs(Date.parse(`${b}T00:00:00Z`) - alvoMs)
  );
  return [...coordsPorData.get(datasDisponiveis[0])!.values()];
}

/**
 * Lê linhas residuais da tabela legada `public.buffer_historico_clima_diario` (somente leitura)
 * quando credenciais Supabase opcionais forem fornecidas durante a janela de corte.
 */
export async function lerBufferPostgresResidualSupabase(
  supabaseUrl: string,
  chaveSecreta: string,
  fetchFn: typeof fetch = fetch,
): Promise<LinhaBufferPostgresResidual[]> {
  const url = `${
    supabaseUrl.replace(/\/+$/, "")
  }/rest/v1/buffer_historico_clima_diario?select=data_utc,picos_coordenadas,rodadas,ticks_tempo_real,quadros_pardig,alertas_inmet&order=data_utc.asc`;
  const resp = await fetchFn(url, {
    method: "GET",
    headers: {
      apikey: chaveSecreta,
      Authorization: `Bearer ${chaveSecreta}`,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(30_000),
  });
  if (!resp.ok) {
    const txt = await resp.text();
    throw new Error(
      `Falha ao ler buffer_historico_clima_diario: HTTP ${resp.status} ${txt}`,
    );
  }
  const json = await resp.json();
  if (!Array.isArray(json)) {
    throw new Error("Resposta inválida de buffer_historico_clima_diario.");
  }
  return json as LinhaBufferPostgresResidual[];
}

/**
 * Executa a migração global *one-off* `v1 -> v2` com backup Drive validado por `SHA-256`,
 * preservação de arquivos `v2/` nativos da Fatia 1, auditoria global relendo `v2/` no R2 e
 * corte limpo de `v1/`.
 */
export async function migrarDataLakeV1ParaV2(
  opcoes: OpcoesMigracaoV1ParaV2,
): Promise<ResumoMigracaoV1ParaV2> {
  const bucketHistorico = opcoes.bucketHistorico ?? BUCKET_HISTORICO_PADRAO;
  const dryRun = Boolean(opcoes.dryRun);
  const agoraIso = (opcoes.agora ?? new Date()).toISOString();
  const dsnSentry = obterDsnSentryPadrao(opcoes.dsnSentry);
  const ambienteSentry = opcoes.ambienteSentry ?? "producao";

  try {
    const [objsPrevV1, objsObsV1] = await Promise.all([
      opcoes.clienteR2.listarObjetos(bucketHistorico, "v1/previsoes/"),
      opcoes.clienteR2.listarObjetos(bucketHistorico, "v1/observacoes/"),
    ]);
    const arquivosV1 = [...objsPrevV1, ...objsObsV1].sort((a, b) =>
      a.chave < b.chave ? -1 : a.chave > b.chave ? 1 : 0
    );
    const linhasBuffer = opcoes.lerLinhasBufferPostgres
      ? await opcoes.lerLinhasBufferPostgres()
      : [];

    const payloadsV1Brutos = new Map<string, Uint8Array>();
    const coordsPorData = new Map<string, Map<string, CoordenadaPicoSnapshotR2>>();
    const registrarCoords = (
      dataUtc: string,
      lista: ReadonlyArray<CoordenadaPicoSnapshotR2>,
    ) => {
      let mapa = coordsPorData.get(dataUtc);
      if (!mapa) {
        mapa = new Map();
        coordsPorData.set(dataUtc, mapa);
      }
      for (const c of lista ?? []) {
        mapa.set(c.pico_id, c);
      }
    };

    const previsoesDecodificadas: EntradaPrevisaoComOrigem[] = [];
    const observacoesDecodificadas: EntradaObservacaoComOrigem[] = [];

    for (const obj of arquivosV1) {
      const bytes = await opcoes.clienteR2.baixarObjeto(
        bucketHistorico,
        obj.chave,
      );
      if (!bytes) {
        throw new Error(`Objeto v1 '${obj.chave}' ausente durante leitura.`);
      }
      payloadsV1Brutos.set(obj.chave, bytes);
      if (obj.chave.startsWith("v1/previsoes/")) {
        const dec = await descomprimirGzipJson<ArquivoDiarioPrevisoesR2>(
          bytes,
          obj.chave,
        );
        registrarCoords(dec.data_utc, dec.picos_coordenadas);
        previsoesDecodificadas.push({ origem: obj.chave, arquivo: dec });
      } else {
        const dec = await descomprimirGzipJson<ArquivoDiarioObservacoesR2>(
          bytes,
          obj.chave,
        );
        registrarCoords(dec.data_utc, dec.picos_coordenadas);
        observacoesDecodificadas.push({ origem: obj.chave, arquivo: dec });
      }
    }

    for (const linha of linhasBuffer) {
      registrarCoords(linha.data_utc, linha.picos_coordenadas ?? []);
      const origemBuf = `buffer_postgres:${linha.data_utc}`;
      if ((linha.rodadas ?? []).length > 0) {
        previsoesDecodificadas.push({
          origem: origemBuf,
          arquivo: {
            versao_schema: 1,
            data_utc: linha.data_utc,
            gerado_em: agoraIso,
            picos_coordenadas: linha.picos_coordenadas ?? [],
            rodadas: linha.rodadas ?? [],
          },
        });
      }
      if (
        (linha.ticks_tempo_real ?? []).length > 0 ||
        (linha.quadros_pardig ?? []).length > 0 ||
        (linha.alertas_inmet ?? []).length > 0
      ) {
        observacoesDecodificadas.push({
          origem: origemBuf,
          arquivo: {
            versao_schema: 1,
            data_utc: linha.data_utc,
            gerado_em: agoraIso,
            pardig_completo: false,
            picos_coordenadas: linha.picos_coordenadas ?? [],
            ticks_tempo_real: linha.ticks_tempo_real ?? [],
            quadros_pardig: linha.quadros_pardig ?? [],
            alertas_inmet: linha.alertas_inmet ?? [],
          },
        });
      }
    }

    // FASE 1: Backup intacto no Google Drive validado por SHA-256 antes de qualquer escrita/remoção
    if (!dryRun) {
      for (const [chave, bytes] of payloadsV1Brutos.entries()) {
        const partes = chave.split("/");
        const nomeArquivo = partes[partes.length - 1];
        const subpastas = ["backup_v1", ...partes.slice(1, -1)];
        const pastaId = await opcoes.clienteDrive.garantirPasta(
          opcoes.pastaRaizDriveId,
          subpastas,
        );
        const sha = await calcularSha256Hex(bytes);
        await opcoes.clienteDrive.enviarArquivoResumable({
          pastaPaiId: pastaId,
          nomeArquivo,
          contentType: "application/gzip",
          bytes,
          sha256Esperado: sha,
        });
      }
      for (const linha of linhasBuffer) {
        const bytesBuf = await comprimirJsonGzip(linha);
        const sha = await calcularSha256Hex(bytesBuf);
        const pastaBufId = await opcoes.clienteDrive.garantirPasta(
          opcoes.pastaRaizDriveId,
          ["backup_v1", "buffer_postgres"],
        );
        await opcoes.clienteDrive.enviarArquivoResumable({
          pastaPaiId: pastaBufId,
          nomeArquivo: `buffer_${linha.data_utc}.json.gz`,
          contentType: "application/gzip",
          bytes: bytesBuf,
          sha256Esperado: sha,
        });
      }
    }

    // FASE 2: Conversão global para mapa determinístico de artefatos v2
    const planejados = new Map<string, ArtefatoPlanejadoV2>();
    const datasQuePrecisamCatalogo = new Set<string>(coordsPorData.keys());
    const contagemRodadasPorFonte: Record<string, number> = {};
    let totalTicksEsperado = 0;
    let totalPardigEsperado = 0;
    let totalAlertasEsperado = 0;

    for (const entradaPrev of previsoesDecodificadas) {
      const prevDia = entradaPrev.arquivo;
      const coordsDia = new Map<string, CoordenadaPicoSnapshotR2>(
        escolherCoordenadasParaData(prevDia.data_utc, coordsPorData).map((
          c,
        ) => [c.pico_id, c]),
      );
      for (const rodada of prevDia.rodadas ?? []) {
        const def = obterDefinicaoFonte(rodada.fonte_id);
        if (!def?.gradeDeduplicacaoGraus) {
          throw new Error(
            `Fonte de previsão desconhecida na migração v1 -> v2: '${rodada.fonte_id}'.`,
          );
        }
        const grade = def.gradeDeduplicacaoGraus;
        const fonteId = rodada.fonte_id as FontePrevisaoDataLakeV2;
        const rodadaRep = extrairRodadaRepresentativaV1(rodada);
        const { dataUtc, chave } = chaveMicroArquivoPrevisaoV2({
          escopo: "publico",
          fonteId,
          rodadaModeloUtc: rodadaRep,
          coletadoEm: rodada.coletado_em,
        });
        datasQuePrecisamCatalogo.add(dataUtc);

        const previsoesPorCelula: Record<string, SerieCelulaPrevisaoR2> = {};
        // Ordenação determinística de pico_id na redução pico -> célula
        for (const picoId of Object.keys(rodada.previsoes_por_pico).sort()) {
          const serie = rodada.previsoes_por_pico[picoId];
          const coord = coordsDia.get(picoId);
          if (!coord) {
            throw new Error(
              `Coordenada ausente para pico '${picoId}' em ${prevDia.data_utc}.`,
            );
          }
          const celulaId = gerarChaveCelula(
            grade,
            coord.latitude,
            coord.longitude,
          );
          const candidata: SerieCelulaPrevisaoR2 = {
            ...serie,
            fonte_id: fonteId,
            latitude_celula: arredondarNaGrade(coord.latitude, grade),
            longitude_celula: arredondarNaGrade(coord.longitude, grade),
            altitude_modelo_m: null,
          };
          if (deveSubstituirSerieCelula(previsoesPorCelula[celulaId], candidata)) {
            previsoesPorCelula[celulaId] = candidata;
          }
        }

        const existente = planejados.get(chave);
        if (existente) {
          if (existente.origens.has(entradaPrev.origem)) {
            throw new Error(
              `Colisão de rodadas distintas na mesma origem '${entradaPrev.origem}' para chave '${chave}'.`,
            );
          }
          // Sobreposição legítima entre origens distintas (ex.: R2 v1/ + buffer Postgres): mescla célula a célula sem descarte
          const payloadExistente = existente.payload as MicroArquivoPrevisaoR2;
          for (
            const [celulaId, serieNova] of Object.entries(previsoesPorCelula)
          ) {
            if (
              deveSubstituirSerieCelula(
                payloadExistente.previsoes_por_celula[celulaId],
                serieNova,
              )
            ) {
              payloadExistente.previsoes_por_celula[celulaId] = serieNova;
            }
          }
          existente.origens.add(entradaPrev.origem);
        } else {
          contagemRodadasPorFonte[fonteId] =
            (contagemRodadasPorFonte[fonteId] ?? 0) + 1;
          planejados.set(chave, {
            chave,
            tipo: "previsao",
            fonteId,
            origens: new Set([entradaPrev.origem]),
            payload: {
              versao_schema: VERSAO_SCHEMA_DATALAKE_R2,
              data_utc: dataUtc,
              coletado_em: rodada.coletado_em,
              fonte_id: fonteId,
              grade_graus: grade,
              escopo: "publico",
              migrado_de_v1: true,
              previsoes_por_celula: previsoesPorCelula,
            },
          });
        }
      }
    }

    // Agrupa e deduplica alertas_inmet globalmente pela chave destino v2 e id_aviso
    const alertasAgrupadosPorChave = new Map<
      string,
      {
        dataUtc: string;
        coletadoEm: string;
        alertasPorId: Map<string, AlertaInmetHistoricoR2>;
      }
    >();

    for (const entradaObs of observacoesDecodificadas) {
      const obsDia = entradaObs.arquivo;
      for (const tick of obsDia.ticks_tempo_real ?? []) {
        const conv = converterTickTempoRealV1(tick);
        datasQuePrecisamCatalogo.add(conv.dataUtc);
        const existente = planejados.get(conv.chave);
        if (existente) {
          if (existente.origens.has(entradaObs.origem)) {
            throw new Error(
              `Colisão de ticks tempo_real na mesma origem '${entradaObs.origem}' para chave '${conv.chave}'.`,
            );
          }
          const payloadAnt = existente.payload as MicroArquivoTempoRealR2;
          payloadAnt.cemaden_nacional = mesclarSnapshotsCemaden(
            payloadAnt.cemaden_nacional,
            conv.payload.cemaden_nacional,
          );
          payloadAnt.radar_por_pico = {
            ...payloadAnt.radar_por_pico,
            ...conv.payload.radar_por_pico,
          };
          existente.origens.add(entradaObs.origem);
        } else {
          totalTicksEsperado++;
          planejados.set(conv.chave, {
            chave: conv.chave,
            tipo: "tempo_real",
            origens: new Set([entradaObs.origem]),
            payload: conv.payload,
          });
        }
      }

      for (const quadro of obsDia.quadros_pardig ?? []) {
        const { dataUtc, chave } = chaveMicroArquivoPardigV2({
          escopo: "publico",
          quadroUtc: quadro.quadro_utc,
        });
        datasQuePrecisamCatalogo.add(dataUtc);
        const existente = planejados.get(chave);
        if (existente) {
          if (existente.origens.has(entradaObs.origem)) {
            throw new Error(
              `Colisão de quadros PARDIG na mesma origem '${entradaObs.origem}' para chave '${chave}'.`,
            );
          }
          const payloadAnt = existente.payload as MicroArquivoPardigR2;
          payloadAnt.precipitacao_mm_por_ponto = {
            ...payloadAnt.precipitacao_mm_por_ponto,
            ...quadro.precipitacao_mm_por_pico,
          };
          existente.origens.add(entradaObs.origem);
        } else {
          totalPardigEsperado++;
          planejados.set(chave, {
            chave,
            tipo: "pardig",
            origens: new Set([entradaObs.origem]),
            payload: {
              versao_schema: VERSAO_SCHEMA_DATALAKE_R2,
              data_utc: dataUtc,
              quadro_utc: quadro.quadro_utc,
              coletado_em: quadro.coletado_em,
              escopo: "publico",
              migrado_de_v1: true,
              precipitacao_mm_por_ponto: { ...quadro.precipitacao_mm_por_pico },
            },
          });
        }
      }

      for (const alerta of obsDia.alertas_inmet ?? []) {
        const { dataUtc, chave } = chaveMicroArquivoAvisosInmetV2(
          alerta.coletado_em,
        );
        datasQuePrecisamCatalogo.add(dataUtc);
        let grupo = alertasAgrupadosPorChave.get(chave);
        if (!grupo) {
          grupo = {
            dataUtc,
            coletadoEm: alerta.coletado_em,
            alertasPorId: new Map(),
          };
          alertasAgrupadosPorChave.set(chave, grupo);
        }
        const alertaPrev = grupo.alertasPorId.get(alerta.id_aviso);
        if (alertaPrev) {
          const picosUnidos = [
            ...new Set([
              ...(alertaPrev.picos_afetados ?? []),
              ...(alerta.picos_afetados ?? []),
            ]),
          ].sort();
          grupo.alertasPorId.set(alerta.id_aviso, {
            ...alertaPrev,
            picos_afetados: picosUnidos,
          });
        } else {
          grupo.alertasPorId.set(alerta.id_aviso, {
            ...alerta,
            picos_afetados: [...new Set(alerta.picos_afetados ?? [])].sort(),
          });
        }
      }
    }

    for (const [chave, grupo] of alertasAgrupadosPorChave.entries()) {
      const alertasOrdenados = [...grupo.alertasPorId.values()].sort((a, b) =>
        a.id_aviso.localeCompare(b.id_aviso)
      );
      totalAlertasEsperado += alertasOrdenados.length;
      const hashAvisos = await calcularHashAvisosInmetV2(alertasOrdenados);
      planejados.set(chave, {
        chave,
        tipo: "avisos",
        totalAlertasEsperado: alertasOrdenados.length,
        origens: new Set(["alertas_inmet"]),
        payload: {
          versao_schema: VERSAO_SCHEMA_DATALAKE_R2,
          data_utc: grupo.dataUtc,
          coletado_em: grupo.coletadoEm,
          hash_avisos: hashAvisos,
          migrado_de_v1: true,
          alertas: alertasOrdenados,
        },
      });
    }

    // Garante catalogo_picos em todas as datas cobertas (inclusive partições de transbordo D_0 - 1)
    for (const dataUtc of [...datasQuePrecisamCatalogo].sort()) {
      const picosData = escolherCoordenadasParaData(dataUtc, coordsPorData);
      if (picosData.length === 0) continue;
      const chaveCat = chaveCatalogoPontosV2({ escopo: "publico", dataUtc });
      planejados.set(chaveCat, {
        chave: chaveCat,
        tipo: "catalogo",
        origens: new Set(["catalogo"]),
        payload: construirCatalogoV2(dataUtc, agoraIso, picosData),
      });
    }

    if (dryRun) {
      return {
        dryRun: true,
        arquivosV1Encontrados: arquivosV1.length,
        linhasBufferDrenadas: linhasBuffer.length,
        arquivosV2Gravados: planejados.size,
        arquivosV2NativosPreservados: 0,
        arquivosV1Removidos: 0,
        contagemRodadasPorFonte,
        totalTicksTempoReal: totalTicksEsperado,
        totalQuadrosPardig: totalPardigEsperado,
        totalAlertasInmet: totalAlertasEsperado,
      };
    }

    // Gravação preservando arquivos v2/ nativos da Fatia 1 (migrado_de_v1 !== true)
    let arquivosV2Gravados = 0;
    const chavesNativasPreservadas = new Set<string>();
    for (const item of planejados.values()) {
      const existenteBytes = await opcoes.clienteR2.baixarObjeto(
        bucketHistorico,
        item.chave,
      );
      if (existenteBytes) {
        const existenteJson = await descomprimirGzipJson<
          { migrado_de_v1?: boolean }
        >(existenteBytes, item.chave);
        if (existenteJson.migrado_de_v1 !== true) {
          chavesNativasPreservadas.add(item.chave);
          continue;
        }
      }
      await opcoes.clienteR2.publicarObjeto({
        bucket: bucketHistorico,
        chave: item.chave,
        corpo: await comprimirJsonGzip(item.payload),
        contentType: "application/gzip",
      });
      arquivosV2Gravados++;
    }

    // FASE 3: Auditoria global estrita relendo o mapa exato de chaves v2 do R2
    const rodadasAuditadasPorFonte: Record<string, number> = {};
    let ticksAuditados = 0;
    let pardigAuditados = 0;
    let alertasAuditadosTotal = 0;

    for (const item of planejados.values()) {
      const bytesLidos = await opcoes.clienteR2.baixarObjeto(
        bucketHistorico,
        item.chave,
      );
      if (!bytesLidos) {
        throw new Error(
          `Auditoria v1 -> v2 falhou: artefato '${item.chave}' ausente no R2 pós-gravação.`,
        );
      }
      const dec = await descomprimirGzipJson<Record<string, unknown>>(
        bytesLidos,
        item.chave,
      );
      if (dec.versao_schema !== VERSAO_SCHEMA_DATALAKE_R2) {
        throw new Error(
          `Auditoria v1 -> v2 falhou: '${item.chave}' com versao_schema inválida.`,
        );
      }
      if (item.tipo === "previsao") {
        const f = String(dec.fonte_id ?? "");
        if (f !== item.fonteId) {
          throw new Error(
            `Auditoria v1 -> v2 falhou: fonte divergente em '${item.chave}'.`,
          );
        }
        rodadasAuditadasPorFonte[f] = (rodadasAuditadasPorFonte[f] ?? 0) + 1;
      } else if (item.tipo === "tempo_real") {
        ticksAuditados++;
      } else if (item.tipo === "pardig") {
        pardigAuditados++;
      } else if (item.tipo === "avisos") {
        if (!Array.isArray(dec.alertas)) {
          throw new Error(
            `Auditoria v1 -> v2 falhou: lista alertas inválida em '${item.chave}'.`,
          );
        }
        const ehNativo = chavesNativasPreservadas.has(item.chave);
        if (!ehNativo && dec.alertas.length !== item.totalAlertasEsperado) {
          throw new Error(
            `Auditoria v1 -> v2 falhou em '${item.chave}': esperado ${item.totalAlertasEsperado} alertas, auditado ${dec.alertas.length}.`,
          );
        }
        alertasAuditadosTotal += dec.alertas.length;
      }
    }

    // FASE 4: Corte limpo — remove objetos v1/ do R2 somente após backup + auditoria 100% aprovados
    let arquivosV1Removidos = 0;
    for (const obj of arquivosV1) {
      await opcoes.clienteR2.removerObjeto({
        bucket: bucketHistorico,
        chave: obj.chave,
      });
      arquivosV1Removidos++;
    }

    return {
      dryRun: false,
      arquivosV1Encontrados: arquivosV1.length,
      linhasBufferDrenadas: linhasBuffer.length,
      arquivosV2Gravados,
      arquivosV2NativosPreservados: chavesNativasPreservadas.size,
      arquivosV1Removidos,
      contagemRodadasPorFonte: rodadasAuditadasPorFonte,
      totalTicksTempoReal: ticksAuditados,
      totalQuadrosPardig: pardigAuditados,
      totalAlertasInmet: alertasAuditadosTotal,
    };
  } catch (erro) {
    await relatarErroSentry(
      erro,
      {
        dsn: dsnSentry,
        servico: SERVICO_SENTRY_MIGRAR_V1_V2,
        ambiente: ambienteSentry,
        nivel: "error",
        fingerprint: ["datalake-migracao-v1-v2-falha"],
        tags: { origem: "migrar_datalake_v1_para_v2" },
      },
      opcoes.relatorSentry,
    );
    throw erro;
  }
}

function exigirEnv(
  obterEnv: (nome: string) => string | undefined,
  nome: string,
): string {
  const valor = (obterEnv(nome) ?? "").trim();
  if (!valor) {
    throw new Error(`Variável de ambiente obrigatória ausente: ${nome}.`);
  }
  return valor;
}

export interface OpcoesCliMigrarV1ParaV2 {
  obterEnv?: (nome: string) => string | undefined;
  args?: ReadonlyArray<string>;
  criarClienteR2?: (
    opcoes: { accountId: string; accessKeyId: string; secretAccessKey: string },
  ) => InterfaceClienteR2DataLake;
  criarClienteDrive?: (
    opcoes: { clientId: string; clientSecret: string; refreshToken: string },
  ) => InterfaceClienteGoogleDrive;
  lerLinhasBufferPostgres?: (
    supabaseUrl: string,
    chaveSecreta: string,
  ) => Promise<LinhaBufferPostgresResidual[]>;
  relatorSentry?: InterfaceRelatorSentry;
  agora?: Date;
}

/**
 * Entrypoint CLI testável da migração *one-off* `v1 -> v2`, garantindo que credenciais
 * ausentes também disparem alerta Fail-Fast no Sentry.
 */
export async function executarCliMigrarV1ParaV2(
  opcoes: OpcoesCliMigrarV1ParaV2 = {},
): Promise<ResumoMigracaoV1ParaV2> {
  const obterEnv = opcoes.obterEnv ?? ((k) => Deno.env.get(k));
  const args = opcoes.args ?? Deno.args;
  const dsnSentry = obterDsnSentryPadrao(obterEnv("SENTRY_DSN"));
  const ambienteSentry = obterEnv("SENTRY_ENVIRONMENT") ?? "producao";

  let clienteR2: InterfaceClienteR2DataLake;
  let clienteDrive: InterfaceClienteGoogleDrive;
  let pastaRaizDriveId: string;
  try {
    clienteR2 = (opcoes.criarClienteR2 ??
      ((cfg) => new ClienteR2DataLakeSigV4(cfg)))({
        accountId: exigirEnv(obterEnv, "R2_DINAMICO_ACCOUNT_ID"),
        accessKeyId: exigirEnv(obterEnv, "R2_DINAMICO_ACCESS_KEY_ID"),
        secretAccessKey: exigirEnv(obterEnv, "R2_DINAMICO_SECRET_ACCESS_KEY"),
      });
    clienteDrive = (opcoes.criarClienteDrive ??
      ((cfg) => new ClienteGoogleDriveOAuth(cfg)))({
        clientId: exigirEnv(obterEnv, "GOOGLE_DRIVE_CLIENT_ID"),
        clientSecret: exigirEnv(obterEnv, "GOOGLE_DRIVE_CLIENT_SECRET"),
        refreshToken: exigirEnv(obterEnv, "GOOGLE_DRIVE_REFRESH_TOKEN"),
      });
    pastaRaizDriveId = exigirEnv(obterEnv, "GOOGLE_DRIVE_PASTA_RAIZ_ID");
  } catch (erroConfig) {
    await relatarErroSentry(
      erroConfig,
      {
        dsn: dsnSentry,
        servico: SERVICO_SENTRY_MIGRAR_V1_V2,
        ambiente: ambienteSentry,
        nivel: "error",
        fingerprint: ["datalake-migracao-v1-v2-config-invalida"],
        tags: { origem: "migrar_datalake_v1_para_v2" },
      },
      opcoes.relatorSentry,
    );
    throw erroConfig;
  }

  const dryRun = args.includes("--dry-run");
  const supabaseUrl = (obterEnv("SUPABASE_URL") ?? "").trim();
  const supabaseSecret = (
    obterEnv("SUPABASE_SECRET_KEY") ??
      obterEnv("SUPABASE_SERVICE_ROLE_KEY") ??
      ""
  ).trim();
  const leitorBuffer = opcoes.lerLinhasBufferPostgres ??
    lerBufferPostgresResidualSupabase;

  return await migrarDataLakeV1ParaV2({
    clienteR2,
    clienteDrive,
    bucketHistorico: (obterEnv("R2_BUCKET_HISTORICO") ?? "").trim() ||
      BUCKET_HISTORICO_PADRAO,
    pastaRaizDriveId,
    dryRun,
    agora: opcoes.agora,
    lerLinhasBufferPostgres: supabaseUrl && supabaseSecret
      ? () => leitorBuffer(supabaseUrl, supabaseSecret)
      : undefined,
    relatorSentry: opcoes.relatorSentry,
    dsnSentry,
    ambienteSentry,
  });
}

if (import.meta.main) {
  console.log(JSON.stringify(await executarCliMigrarV1ParaV2(), null, 2));
}
