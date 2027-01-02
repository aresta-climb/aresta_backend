// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Montador determinístico do payload binário Protobuf `IndiceDinamico` (PMA-0068),
 * compondo os sinais de tempo real/alertas/comunidade da Edge Function com os
 * metadados e resumos de mapa do consenso climático ONNX (`EstadoConsensoClima`)
 * nas variantes `com_wn3` (`v1/indice.binarypb`) e `sem_wn3` (`v1/sem_wn3/indice.binarypb`).
 */

import { ROTA_OBTER_COMUNIDADE_PICO } from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import {
  type AlertaOficialInmet,
  type ArtefatoDinamicoPico,
  type BolhaChuvaDinamica,
  type BolhaIncendioDinamica,
  type Chuva24hPicoDinamico,
  codificarIndiceDinamico,
  type EstadoConsensoClima,
  FonteDeslocamentoChuva_Enum,
  type IndiceDinamico,
  type ResumoDinamicoPico,
  type SaudeFonteDinamica,
  StatusMedicaoChuvaDinamico_Enum,
  StatusSaudeFonteDinamica_Enum,
  TipoArtefatoDinamico_Enum,
} from "../../../aresta_api/proto/generated/ts/dinamico.ts";
import type { EstadoPicoPersistido } from "./cliente_estado_orquestrador.ts";
import { calcularNivelMaximoAlertaInmet } from "./coletor_alertas_inmet.ts";
import {
  validarEstadoConsensoClima,
  type VarianteConsensoClima,
} from "./leitor_estado_consenso_r2.ts";
import { limparCarimboAlertaSentry } from "./saude_fontes.ts";
import type {
  BolhaChuvaJson,
  BolhaIncendioJson,
  Chuva24hPicoJson,
  EstadoFonteJson,
  ParLonLat,
  PicoCoordenada,
} from "./tipos_clima.ts";
import { validarIndiceDinamicoParaPublicacao } from "./validador_contrato_dinamico.ts";

function achatarAnel(anel: ReadonlyArray<ParLonLat>): number[] {
  const out: number[] = [];
  for (const pt of anel) {
    if (pt.length >= 2) {
      out.push(pt[0], pt[1]);
    }
  }
  return out;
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

/** Verifica igualdade estrutural entre dois conjuntos de alertas INMET de um pico. */
export function alertasInmetIguais(
  a: ReadonlyArray<AlertaOficialInmet>,
  b: ReadonlyArray<AlertaOficialInmet>,
): boolean {
  return (
    JSON.stringify(normalizarAlertasOrdenados(a)) ===
    JSON.stringify(normalizarAlertasOrdenados(b))
  );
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
  picos: ReadonlyArray<PicoCoordenada>;
  bolhasChuva: ReadonlyArray<BolhaChuvaJson>;
  bolhasIncendio: ReadonlyArray<BolhaIncendioJson>;
  chuva24hPorPico: Readonly<Record<string, Chuva24hPicoJson>>;
  picosSobRadar: ReadonlyArray<string>;
  saudeFontes: Readonly<Record<string, EstadoFonteJson>>;
  ultimaAtualizacaoPorFonte: Readonly<Record<string, string>>;
  estadoPicos: Readonly<Record<string, EstadoPicoPersistido>>;
  estadoConsenso?: EstadoConsensoClima | null;
  variante?: VarianteConsensoClima;
}

/**
 * Monta o índice global `IndiceDinamico` combinando tempo real, comunidade ODbL 1.0,
 * alertas INMET embutidos e o manifesto de consenso climático ONNX (`com_wn3` ou `sem_wn3`),
 * retornando tanto a mensagem estruturada quanto os bytes Protobuf validados Fail-Fast.
 */
export function montarIndiceDinamicoCompleto(
  entrada: EntradaMontarIndiceDinamico,
): { bytes: Uint8Array; mensagem: IndiceDinamico } {
  const variante: VarianteConsensoClima = entrada.variante ?? "com_wn3";
  const estadoConsenso = entrada.estadoConsenso ?? null;
  if (estadoConsenso) {
    validarEstadoConsensoClima(estadoConsenso, variante);
  }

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

  // Mescla saúde: pilares do consenso como base; Edge Function tem precedência sobre suas fontes.
  // Na variante sem_wn3, aplica barreira defensiva removendo qualquer menção a weathernext_3.
  const mapaSaude = new Map<string, SaudeFonteDinamica>();
  for (const fonte of estadoConsenso?.saude_fontes ?? []) {
    if (variante === "sem_wn3" && fonte.fonte_id === "weathernext_3") continue;
    mapaSaude.set(fonte.fonte_id, {
      fonte_id: fonte.fonte_id,
      status: fonte.status,
      verificado_em: fonte.verificado_em,
      ultima_coleta_valida_em: fonte.ultima_coleta_valida_em,
      detalhe: limparCarimboAlertaSentry(fonte.detalhe),
    });
  }
  for (const [fonteId, estado] of Object.entries(entrada.saudeFontes)) {
    const ultimaValida = estado.status === "ok"
      ? estado.verificado_em
      : (entrada.ultimaAtualizacaoPorFonte[fonteId] ?? "");
    mapaSaude.set(fonteId, {
      fonte_id: fonteId,
      status: mapearStatusSaudeProto(estado.status, ultimaValida),
      verificado_em: estado.verificado_em,
      ultima_coleta_valida_em: ultimaValida,
      detalhe: limparCarimboAlertaSentry(estado.detalhe),
    });
  }
  const saudeFontes = Array.from(mapaSaude.values()).sort((a, b) =>
    a.fonte_id.localeCompare(b.fonte_id)
  );

  const resumosPicos: ResumoDinamicoPico[] = [...entrada.picos]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((pico) => {
      const estadoPico = entrada.estadoPicos[pico.id];
      const alertas = normalizarAlertasOrdenados(estadoPico?.alertas_inmet ?? []);
      const checksumComunidade =
        estadoPico?.checksum_sha256_comunidade_publicado ?? "";
      const arquivos: ArtefatoDinamicoPico[] = [];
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
        arquivos,
        alertas_inmet: alertas,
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
    consenso_gerado_em: estadoConsenso ? estadoConsenso.gerado_em : "",
    consenso_data_inicial_local: estadoConsenso
      ? estadoConsenso.data_inicial_local
      : "",
    consenso_degradado: estadoConsenso ? estadoConsenso.degradado : false,
    shards_consenso: estadoConsenso
      ? [...estadoConsenso.shards].sort((a, b) => a.shard_id - b.shard_id)
      : [],
    consensos_picos: estadoConsenso
      ? [...estadoConsenso.resumos_picos].sort((a, b) =>
        a.croqui_uid.localeCompare(b.croqui_uid)
      )
      : [],
  };

  validarIndiceDinamicoParaPublicacao(mensagem);
  return { bytes: codificarIndiceDinamico(mensagem), mensagem };
}

/** Monta e serializa o índice binário global `IndiceDinamico` (`v1/{,sem_wn3/}indice.binarypb`). */
export function montarIndiceDinamicoBinario(
  entrada: EntradaMontarIndiceDinamico,
): Uint8Array {
  return montarIndiceDinamicoCompleto(entrada).bytes;
}
