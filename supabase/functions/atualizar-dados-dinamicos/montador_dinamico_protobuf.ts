// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Montador determinístico dos payloads binários Protobuf da PEA-0017 (`IndiceDinamico` e
 * `PrevisaoPicoDetalhada`), importando exclusivamente os serializadores gerados em `aresta_api`.
 *
 * Regras de integridade (Princípio XI):
 * - Nenhuma ausência vira `0`: floats ausentes usam `Number.NaN`, `codigo_wmo` ausente usa `-1`
 *   e variáveis não fornecidas por uma fonte são codificadas como vetor vazio `[]`.
 * - Consenso diário (`D+0..D+4`) usa pesos iguais, limiar `>= 1,0 mm/dia` e fuso local do pico,
 *   filtrando em `D+0` apenas horas `>= truncarParaHoraUtc(agora)`.
 */

import {
  ROTA_OBTER_COMUNIDADE_PICO,
  ROTA_OBTER_PREVISAO_PICO,
  type SeriePrevisaoHistoricoR2,
} from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import { aplicarAjusteAltitudeSrtmNaSerie } from "./grade_celulas_clima.ts";
import {
  type AlertaOficialInmet,
  type ArtefatoDinamicoPico,
  type BolhaChuvaDinamica,
  type BolhaIncendioDinamica,
  type Chuva24hPicoDinamico,
  codificarIndiceDinamico,
  codificarPrevisaoPicoDetalhada,
  FonteDeslocamentoChuva_Enum,
  type IndiceDinamico,
  type PrevisaoPicoDetalhada,
  type ResumoDiaPrevisao,
  type ResumoDinamicoPico,
  type SaudeFonteDinamica,
  type SeriePrevisaoFonte,
  StatusMedicaoChuvaDinamico_Enum,
  StatusSaudeFonteDinamica_Enum,
  TipoArtefatoDinamico_Enum,
} from "../../../aresta_api/proto/generated/ts/dinamico.ts";
import type { EstadoPicoPersistido } from "./cliente_estado_orquestrador.ts";
import { calcularNivelMaximoAlertaInmet } from "./coletor_alertas_inmet.ts";
import { arredondar } from "./geometria_contornos.ts";
import { deslocarDataIso } from "./historico_chuva_cemaden.ts";
import { calcularSha256Hex } from "./publicador_r2_sigv4.ts";
import { ehFontePublicaDinamica } from "./registro_fontes_clima.ts";
import {
  type AcumuladorAnomaliasFisicas,
  sanitizarSerieParaFronteiraPublica,
  sanitizarValorChuvaMm,
} from "./sanitizador_fisico_previsao.ts";
import { limparCarimboAlertaSentry } from "./saude_fontes.ts";
import {
  validarIndiceDinamicoParaPublicacao,
  validarPrevisaoPicoParaPublicacao,
} from "./validador_contrato_dinamico.ts";
import type {
  BolhaChuvaJson,
  BolhaIncendioJson,
  Chuva24hPicoJson,
  EstadoFonteJson,
  ParLonLat,
  PicoCoordenada,
} from "./tipos_clima.ts";

export const LIMIAR_CHUVA_CONSENSO_DIA_MM = 1.0;
/** Janela pública máxima servida ao aplicativo móvel em `PrevisaoPicoDetalhada` e `estado_picos` (5 dias). */
export const HORIZONTE_PUBLICO_MAX_HORAS = 120;
const DIAS_RESUMO_CONSENSO = 5;

const FUSO_POR_UF: Readonly<Record<string, string>> = {
  ac: "America/Rio_Branco",
  am: "America/Manaus",
  ro: "America/Manaus",
  rr: "America/Manaus",
  mt: "America/Cuiaba",
  ms: "America/Campo_Grande",
  fn: "America/Noronha",
};

/** Resolve o fuso horário IANA do pico a partir do prefixo UF de `pico_id` (`br_<uf>_*`), padrão `America/Sao_Paulo`. */
export function resolverFusoHorarioPico(picoId: string): string {
  const match = /^br_([a-z]{2})_/i.exec(picoId.trim());
  if (!match) return "America/Sao_Paulo";
  return FUSO_POR_UF[match[1].toLowerCase()] ?? "America/Sao_Paulo";
}

const CACHE_FORMATADORES_DATA = new Map<string, Intl.DateTimeFormat>();

function obterFormatadorDataCivil(fusoIana: string): Intl.DateTimeFormat {
  let fmt = CACHE_FORMATADORES_DATA.get(fusoIana);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-CA", { timeZone: fusoIana });
    CACHE_FORMATADORES_DATA.set(fusoIana, fmt);
  }
  return fmt;
}

function dataCivilNoFusoMs(
  instanteMs: number,
  fusoIana: string,
  cacheDatas?: Map<string, string>,
): string {
  const chave = `${fusoIana}:${instanteMs}`;
  const emCache = cacheDatas?.get(chave);
  if (emCache !== undefined) return emCache;
  const formatada = obterFormatadorDataCivil(fusoIana).format(instanteMs);
  cacheDatas?.set(chave, formatada);
  return formatada;
}

function truncarParaHoraUtcMs(instante: Date): number {
  return Math.floor(instante.getTime() / 3_600_000) * 3_600_000;
}

function achatarAnel(anel: ReadonlyArray<ParLonLat>): number[] {
  const out: number[] = [];
  for (const pt of anel) {
    if (pt.length >= 2) {
      out.push(pt[0], pt[1]);
    }
  }
  return out;
}

function paraVetorFloatProto(
  vetor: ReadonlyArray<number | null> | undefined,
  limite: number,
): number[] {
  if (!vetor || vetor.length === 0) return [];
  return vetor.slice(0, limite).map((v) =>
    typeof v === "number" && Number.isFinite(v) ? v : Number.NaN
  );
}

function paraVetorWmoProto(
  vetor: ReadonlyArray<number | null> | undefined,
  limite: number,
): number[] {
  if (!vetor || vetor.length === 0) return [];
  return vetor.slice(0, limite).map((v) =>
    typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : -1
  );
}

function validarFontePublicaPermitida(
  chaveMapa: string,
  serie: SeriePrevisaoHistoricoR2,
): void {
  if (chaveMapa !== serie.fonte_id) {
    throw new Error(
      `Violação de integridade pública: chave '${chaveMapa}' diverge de serie.fonte_id '${serie.fonte_id}'.`,
    );
  }
  if (!ehFontePublicaDinamica(serie.fonte_id)) {
    throw new Error(
      `Fonte '${serie.fonte_id}' não autorizada para exposição pública (exige exposicao=PUBLICO_DINAMICO).`,
    );
  }
}

/**
 * Recorta uma série de fonte pública para no máximo `120 h`, sanitiza grandezas físicas na
 * fronteira pública e mantém apenas os campos suportados pelo contrato público (`PrevisaoPicoDetalhada`),
 * preservando a série original intacta para o Data Lake privado.
 */
export function recortarSerieParaPublicacaoPublica(
  serie: SeriePrevisaoHistoricoR2,
  contexto?: { acumulador?: AcumuladorAnomaliasFisicas; picoId?: string },
): SeriePrevisaoHistoricoR2 {
  validarFontePublicaPermitida(serie.fonte_id, serie);
  return sanitizarSerieParaFronteiraPublica(
    serie,
    HORIZONTE_PUBLICO_MAX_HORAS,
    contexto,
  );
}

function normalizarAlertasOrdenados(
  alertas: ReadonlyArray<AlertaOficialInmet>,
): AlertaOficialInmet[] {
  return [...alertas]
    .map((a) => ({
      id_aviso: a.id_aviso,
      nivel: a.nivel,
      evento: a.evento,
      inicio_utc: a.inicio_utc,
      fim_utc: a.fim_utc,
      descricao: a.descricao,
      riscos: [...a.riscos],
    }))
    .sort((a, b) => a.id_aviso.localeCompare(b.id_aviso));
}

/** Verifica igualdade estrutural entre dois conjuntos de alertas INMET de um pico (para evitar invalidação espúria do SHA-256). */
export function alertasInmetIguais(
  a: ReadonlyArray<AlertaOficialInmet>,
  b: ReadonlyArray<AlertaOficialInmet>,
): boolean {
  return (
    JSON.stringify(normalizarAlertasOrdenados(a)) ===
    JSON.stringify(normalizarAlertasOrdenados(b))
  );
}

/** Série de previsão com metadado opcional de altitude do modelo para ajuste SRTM local na fronteira pública. */
export type SeriePrevisaoEntradaPublica = SeriePrevisaoHistoricoR2 & {
  altitude_modelo_m?: number | null;
};

function converterSerieParaProto(
  serie: SeriePrevisaoEntradaPublica,
  contexto?: {
    acumulador?: AcumuladorAnomaliasFisicas;
    picoId?: string;
    altitudePicoM?: number | null;
  },
): SeriePrevisaoFonte {
  const ajustada = aplicarAjusteAltitudeSrtmNaSerie(
    serie,
    contexto?.altitudePicoM,
  );
  const saneada = sanitizarSerieParaFronteiraPublica(
    ajustada,
    HORIZONTE_PUBLICO_MAX_HORAS,
    contexto,
  );
  const horizonte = saneada.horizonte_horas;
  return {
    fonte_id: saneada.fonte_id,
    nome_fonte: saneada.nome_fonte,
    coletado_em: saneada.coletado_em,
    rodada_modelo_utc: saneada.rodada_modelo_utc,
    inicio_utc: saneada.inicio_utc,
    passo_horas: saneada.passo_horas,
    horizonte_horas: horizonte,
    resolucao_nativa_horas: saneada.resolucao_nativa_horas,
    temp_c: paraVetorFloatProto(saneada.temp_c, horizonte),
    ponto_orvalho_c: paraVetorFloatProto(saneada.ponto_orvalho_c, horizonte),
    umidade_pct: paraVetorFloatProto(saneada.umidade_pct, horizonte),
    chuva_mm: paraVetorFloatProto(saneada.chuva_mm, horizonte),
    prob_chuva_pct: paraVetorFloatProto(saneada.prob_chuva_pct, horizonte),
    vento_kmh: paraVetorFloatProto(saneada.vento_kmh, horizonte),
    rajada_kmh: paraVetorFloatProto(saneada.rajada_kmh, horizonte),
    vento_dir_graus: paraVetorFloatProto(saneada.vento_dir_graus, horizonte),
    radiacao_solar_wm2: paraVetorFloatProto(saneada.radiacao_solar_wm2, horizonte),
    codigo_wmo: paraVetorWmoProto(saneada.codigo_wmo, horizonte),
    indice_uv: paraVetorFloatProto(saneada.indice_uv, horizonte),
    indice_uv_ceu_limpo: paraVetorFloatProto(saneada.indice_uv_ceu_limpo, horizonte),
    neblina_pct: paraVetorFloatProto(saneada.neblina_pct, horizonte),
  };
}

export interface EntradaMontarPrevisaoPico {
  picoId: string;
  seriesPorFonte: Readonly<Record<string, SeriePrevisaoEntradaPublica>>;
  altitudePicoM?: number | null;
  alertasInmet: ReadonlyArray<AlertaOficialInmet>;
  alertasAtualizadosEm: string;
  acumuladorAnomalias?: AcumuladorAnomaliasFisicas;
}

export interface PrevisaoPicoSerializada {
  mensagem: PrevisaoPicoDetalhada;
  bytes: Uint8Array;
  checksumSha256: string;
}

/**
 * Monta e serializa `PrevisaoPicoDetalhada` de forma 100% determinística (séries ordenadas por
 * `fonte_id`, alertas ordenados por `id_aviso`, `gerado_em` derivado do maior timestamp efetivo),
 * aplica correção local de altitude SRTM + sanitização física + guarda pré-publicação Fail-Fast
 * e calcula seu digest SHA-256 canônico.
 */
export async function montarPrevisaoPicoDetalhadaBinario(
  entrada: EntradaMontarPrevisaoPico,
): Promise<PrevisaoPicoSerializada> {
  const seriesOrdenadas = Object.entries(entrada.seriesPorFonte)
    .map(([chave, serie]) => {
      validarFontePublicaPermitida(chave, serie);
      return serie;
    })
    .sort((a, b) => a.fonte_id.localeCompare(b.fonte_id))
    .map((serie) =>
      converterSerieParaProto(serie, {
        acumulador: entrada.acumuladorAnomalias,
        picoId: entrada.picoId,
        altitudePicoM: entrada.altitudePicoM,
      })
    );
  const alertasOrdenados = normalizarAlertasOrdenados(entrada.alertasInmet);

  const candidatosTimestamp = [
    entrada.alertasAtualizadosEm,
    ...seriesOrdenadas.map((s) => s.coletado_em),
  ].filter((t) => typeof t === "string" && t.length > 0);
  candidatosTimestamp.sort();
  const geradoEm = candidatosTimestamp[candidatosTimestamp.length - 1] ?? "";

  const mensagem: PrevisaoPicoDetalhada = {
    pico_id: entrada.picoId,
    gerado_em: geradoEm,
    alertas_inmet: alertasOrdenados,
    series: seriesOrdenadas,
  };
  validarPrevisaoPicoParaPublicacao(mensagem);
  const bytes = codificarPrevisaoPicoDetalhada(mensagem);
  const checksumSha256 = await calcularSha256Hex(bytes);
  return { mensagem, bytes, checksumSha256 };
}

function calcularMediana(ordenados: ReadonlyArray<number>): number {
  const n = ordenados.length;
  const meio = Math.floor(n / 2);
  return n % 2 === 1
    ? ordenados[meio]
    : (ordenados[meio - 1] + ordenados[meio]) / 2;
}

/** Calcula os 5 resumos diários (`D+0..D+4`) de consenso multimodelo em pesos iguais no fuso do pico, com ajuste SRTM local. */
export function calcularResumoDiasPrevisao(
  picoId: string,
  seriesPorFonte: Readonly<Record<string, SeriePrevisaoEntradaPublica>>,
  agora: Date,
  cacheDatas: Map<string, string> = new Map(),
  acumuladorAnomalias?: AcumuladorAnomaliasFisicas,
  altitudePicoM?: number | null,
): ResumoDiaPrevisao[] {
  const fuso = resolverFusoHorarioPico(picoId);
  const dataHoje = dataCivilNoFusoMs(agora.getTime(), fuso, cacheDatas);
  const horaAtualUtcMs = truncarParaHoraUtcMs(agora);

  const datasAlvo: string[] = [];
  for (let d = 0; d < DIAS_RESUMO_CONSENSO; d++) {
    datasAlvo.push(deslocarDataIso(dataHoje, d));
  }

  const chuvasPorDia = new Map<string, number[]>(datasAlvo.map((d) => [d, []]));
  const tempsPorDia = new Map<string, number[]>(datasAlvo.map((d) => [d, []]));

  for (const [chave, serieBruta] of Object.entries(seriesPorFonte)) {
    validarFontePublicaPermitida(chave, serieBruta);
    const serie = aplicarAjusteAltitudeSrtmNaSerie(serieBruta, altitudePicoM);
    const inicioMs = Date.parse(serie.inicio_utc);
    if (!Number.isFinite(inicioMs)) continue;
    const passoMs = Math.max(1, serie.passo_horas) * 3_600_000;
    const limiteHoras = Math.min(HORIZONTE_PUBLICO_MAX_HORAS, serie.horizonte_horas);

    const somaChuvaModeloPorDia = new Map<string, number>();
    const possuiChuvaModeloPorDia = new Set<string>();

    for (let i = 0; i < limiteHoras; i++) {
      const instanteMs = inicioMs + i * passoMs;
      const dataLocal = dataCivilNoFusoMs(instanteMs, fuso, cacheDatas);
      if (!chuvasPorDia.has(dataLocal)) continue;
      // Em D+0, compara apenas horas restantes (>= hora atual UTC) entre modelos coletados em slots distintos
      if (dataLocal === dataHoje && instanteMs < horaAtualUtcMs) continue;

      const c = sanitizarValorChuvaMm(serie.chuva_mm?.[i], {
        acumulador: acumuladorAnomalias,
        fonteId: serie.fonte_id,
        picoId,
      });
      if (c !== null) {
        possuiChuvaModeloPorDia.add(dataLocal);
        somaChuvaModeloPorDia.set(
          dataLocal,
          (somaChuvaModeloPorDia.get(dataLocal) ?? 0) + c,
        );
      }

      const t = serie.temp_c?.[i];
      if (typeof t === "number" && Number.isFinite(t)) {
        tempsPorDia.get(dataLocal)!.push(t);
      }
    }

    for (const dataLocal of possuiChuvaModeloPorDia) {
      chuvasPorDia.get(dataLocal)!.push(
        arredondar(somaChuvaModeloPorDia.get(dataLocal) ?? 0, 2),
      );
    }
  }

  return datasAlvo.map((dataLocal) => {
    const chuvas = [...(chuvasPorDia.get(dataLocal) ?? [])].sort(
      (a, b) => a - b,
    );
    const temps = tempsPorDia.get(dataLocal) ?? [];
    const totalModelos = chuvas.length;
    const modelosComChuva = chuvas.filter(
      (mm) => mm >= LIMIAR_CHUVA_CONSENSO_DIA_MM,
    ).length;

    return {
      data_local: dataLocal,
      modelos_com_chuva: modelosComChuva,
      total_modelos: totalModelos,
      chuva_min_mm: totalModelos > 0 ? chuvas[0] : Number.NaN,
      chuva_mediana_mm: totalModelos > 0
        ? arredondar(calcularMediana(chuvas), 2)
        : Number.NaN,
      chuva_max_mm: totalModelos > 0 ? chuvas[totalModelos - 1] : Number.NaN,
      temp_min_c: temps.length > 0 ? arredondar(Math.min(...temps), 1) : Number.NaN,
      temp_max_c: temps.length > 0 ? arredondar(Math.max(...temps), 1) : Number.NaN,
    };
  });
}

function mapearFonteDeslocamento(
  fonte?: BolhaChuvaJson["fonte_deslocamento"],
): FonteDeslocamentoChuva_Enum {
  if (fonte === "radar") return FonteDeslocamentoChuva_Enum.RADAR;
  return FonteDeslocamentoChuva_Enum.INDISPONIVEL;
}

function mapearStatusChuva24h(
  status: Chuva24hPicoJson["status"],
): StatusMedicaoChuvaDinamico_Enum {
  if (status === "medido") return StatusMedicaoChuvaDinamico_Enum.MEDIDO;
  if (status === "sem_pluviometro") {
    return StatusMedicaoChuvaDinamico_Enum.SEM_PLUVIOMETRO;
  }
  return StatusMedicaoChuvaDinamico_Enum.SEM_MEDICAO;
}

function mapearStatusSaudeProto(
  status: EstadoFonteJson["status"],
  ultimaColetaValidaEm: string,
): StatusSaudeFonteDinamica_Enum {
  if (status === "ok") return StatusSaudeFonteDinamica_Enum.OK;
  if (status === "parcial") return StatusSaudeFonteDinamica_Enum.PARCIAL;
  return ultimaColetaValidaEm.length > 0
    ? StatusSaudeFonteDinamica_Enum.DEGRADADA
    : StatusSaudeFonteDinamica_Enum.INDISPONIVEL;
}

export interface EntradaMontarIndiceDinamico {
  geradoEm: string;
  agora: Date;
  picos: ReadonlyArray<PicoCoordenada>;
  bolhasChuva: ReadonlyArray<BolhaChuvaJson>;
  bolhasIncendio: ReadonlyArray<BolhaIncendioJson>;
  chuva24hPorPico: Readonly<Record<string, Chuva24hPicoJson>>;
  picosSobRadar: ReadonlyArray<string>;
  saudeFontes: Readonly<Record<string, EstadoFonteJson>>;
  ultimaAtualizacaoPorFonte: Readonly<Record<string, string>>;
  estadoPicos: Readonly<Record<string, EstadoPicoPersistido>>;
  /** Séries públicas (`120 h`) resolvidas por pico a partir de `estado_celulas_clima`. */
  seriesPorPico: Readonly<
    Record<string, Readonly<Record<string, SeriePrevisaoEntradaPublica>>>
  >;
  /** Altitudes SRTM (m) por pico para ajuste térmico individual no consenso diário. */
  altitudesPorPico?: Readonly<Record<string, number | null>>;
  acumuladorAnomalias?: AcumuladorAnomaliasFisicas;
}

/** Monta o índice global `IndiceDinamico` retornando tanto a mensagem estruturada quanto os bytes Protobuf. */
export function montarIndiceDinamicoCompleto(
  entrada: EntradaMontarIndiceDinamico,
): { bytes: Uint8Array; mensagem: IndiceDinamico } {
  const bolhasChuva: BolhaChuvaDinamica[] = entrada.bolhasChuva.map((b) => ({
    id: b.id,
    lat: b.lat,
    lon: b.lon,
    intensidade_mm_h: b.intensidade_mm_h,
    deslocamento_rumo_graus: b.deslocamento_rumo_graus ?? 0,
    deslocamento_kmh: b.deslocamento_kmh ?? 0,
    fonte_deslocamento: mapearFonteDeslocamento(b.fonte_deslocamento),
    contorno_externo_lon_lat_graus: achatarAnel(b.contorno_externo),
    nucleos_intensos: (b.nucleos_intensos ?? []).map((n) => ({
      lon_lat_graus: achatarAnel(n),
    })),
    rastros_passados: (b.rastros_passados ?? []).map((r) => ({
      horas_atras: r.horas_atras,
      contorno_lon_lat_graus: achatarAnel(r.contorno),
    })),
  }));

  const bolhasIncendio: BolhaIncendioDinamica[] = entrada.bolhasIncendio.map(
    (b) => ({
      id: b.id,
      lat: b.lat,
      lon: b.lon,
      potencia_frp_mw: b.potencia_frp_mw,
      total_focos: b.total_focos,
      fonte_satelite: b.fonte_satelite,
      contorno_externo_lon_lat_graus: achatarAnel(b.contorno_externo),
      nucleos_intensos: (b.nucleos_intensos ?? []).map((n) => ({
        lon_lat_graus: achatarAnel(n),
      })),
    }),
  );

  const chuva24hPorPico: Chuva24hPicoDinamico[] = Object.entries(
    entrada.chuva24hPorPico,
  )
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([picoId, c]) => ({
      pico_id: picoId,
      status: mapearStatusChuva24h(c.status),
      mm: c.status === "medido" && typeof c.mm === "number" ? c.mm : Number.NaN,
      estacao_nome: c.estacao_nome ?? "",
      distancia_km: typeof c.distancia_km === "number"
        ? c.distancia_km
        : Number.NaN,
      leitura_em: c.leitura_em ?? "",
    }));

  const saudeFontes: SaudeFonteDinamica[] = Object.entries(entrada.saudeFontes)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([fonteId, estado]) => {
      const ultimaValida = estado.status === "ok"
        ? estado.verificado_em
        : (entrada.ultimaAtualizacaoPorFonte[fonteId] ?? "");
      return {
        fonte_id: fonteId,
        status: mapearStatusSaudeProto(estado.status, ultimaValida),
        verificado_em: estado.verificado_em,
        ultima_coleta_valida_em: ultimaValida,
        detalhe: limparCarimboAlertaSentry(estado.detalhe),
      };
    });

  const cacheDatasCivis = new Map<string, string>();
  const resumosPicos: ResumoDinamicoPico[] = [...entrada.picos]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((pico) => {
      const estadoPico = entrada.estadoPicos[pico.id];
      const series = entrada.seriesPorPico[pico.id] ?? {};
      const altitudePicoM = entrada.altitudesPorPico?.[pico.id] ?? null;
      const alertas = estadoPico?.alertas_inmet ?? [];
      const checksumPrevisao = estadoPico?.checksum_sha256_previsao_publicado ?? "";
      const checksumComunidade =
        estadoPico?.checksum_sha256_comunidade_publicado ?? "";
      const arquivos: ArtefatoDinamicoPico[] = [];
      if (checksumPrevisao.length > 0) {
        arquivos.push({
          tipo: TipoArtefatoDinamico_Enum.PREVISAO,
          caminho_relativo: ROTA_OBTER_PREVISAO_PICO
            .replace(/^\/+/, "")
            .replace("{pico_id}", pico.id),
          checksum_sha256: checksumPrevisao,
        });
      }
      if (checksumComunidade.length > 0) {
        arquivos.push({
          tipo: TipoArtefatoDinamico_Enum.COMUNIDADE,
          caminho_relativo: ROTA_OBTER_COMUNIDADE_PICO
            .replace(/^\/+/, "")
            .replace("{pico_id}", pico.id),
          checksum_sha256: checksumComunidade,
        });
      }
      return {
        pico_id: pico.id,
        atualizado_em: estadoPico?.atualizado_em ?? "",
        alerta_inmet_maximo: calcularNivelMaximoAlertaInmet(alertas),
        dias_previsao: calcularResumoDiasPrevisao(
          pico.id,
          series,
          entrada.agora,
          cacheDatasCivis,
          entrada.acumuladorAnomalias,
          altitudePicoM,
        ),
        arquivos,
      };
    });

  const mensagem: IndiceDinamico = {
    gerado_em: entrada.geradoEm,
    bolhas_chuva: bolhasChuva,
    bolhas_incendio: bolhasIncendio,
    chuva_24h_por_pico: chuva24hPorPico,
    picos_sob_radar: [...entrada.picosSobRadar].sort(),
    saude_fontes: saudeFontes,
    resumos_picos: resumosPicos,
  };

  validarIndiceDinamicoParaPublicacao(mensagem);
  return { bytes: codificarIndiceDinamico(mensagem), mensagem };
}

/** Monta e serializa o índice binário global `IndiceDinamico` (`v1/indice.binarypb`). */
export function montarIndiceDinamicoBinario(
  entrada: EntradaMontarIndiceDinamico,
): Uint8Array {
  return montarIndiceDinamicoCompleto(entrada).bytes;
}
