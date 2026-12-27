// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Coletor de alertas meteorológicos oficiais do INMET (`apiprevmet3.inmet.gov.br/avisos/ativos`)
 * com cruzamento geométrico GeoJSON (`Polygon`/`MultiPolygon` incluindo furos internos) por pico.
 */

import type { AlertaInmetHistoricoR2 } from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import {
  type AlertaOficialInmet,
  NivelAlertaInmet_Enum,
} from "../../../aresta_api/proto/generated/ts/dinamico.ts";
import { pontoEmPoligono } from "./geometria_contornos.ts";
import type { RegistroSaudeFontes } from "./saude_fontes.ts";
import type { ParLonLat, PicoCoordenada } from "./tipos_clima.ts";

export const URL_INMET_AVISOS_ATIVOS =
  "https://apiprevmet3.inmet.gov.br/avisos/ativos";
/** Timeout padrão (`12 s`) para o payload GeoJSON nacional (~800 KB) do endpoint `avisos/ativos` do INMET. */
export const TIMEOUT_INMET_AVISOS_PADRAO_MS = 12_000;

export interface OpcoesColetaAlertasInmet {
  picos: ReadonlyArray<PicoCoordenada>;
  agora: Date;
  urlEndpoint?: string;
  saude?: RegistroSaudeFontes;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

export interface ResultadoColetaAlertasInmet {
  ok: boolean;
  alertasPorPico: Record<string, AlertaOficialInmet[]>;
  alertasHistoricoR2: AlertaInmetHistoricoR2[];
  erroResumo?: string;
}

interface AvisoBrutoInmet {
  id?: number;
  id_aviso?: number | string;
  id_sequencia?: number;
  encerrado?: boolean;
  inicio?: string;
  fim?: string;
  data_inicio?: string;
  hora_inicio?: string;
  data_fim?: string;
  hora_fim?: string;
  descricao?: string;
  severidade?: string;
  riscos?: unknown;
  instrucoes?: unknown;
  poligono?: unknown;
}

type NivelHistoricoInmet = AlertaInmetHistoricoR2["nivel"];

function mapearSeveridadeInmet(severidadeBruta: unknown): {
  enumProto: NivelAlertaInmet_Enum;
  rotuloR2: NivelHistoricoInmet;
} | null {
  const norm = String(severidadeBruta ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
  if (norm === "grande perigo") {
    return {
      enumProto: NivelAlertaInmet_Enum.GRANDE_PERIGO,
      rotuloR2: "GRANDE_PERIGO",
    };
  }
  if (norm === "perigo") {
    return {
      enumProto: NivelAlertaInmet_Enum.PERIGO,
      rotuloR2: "PERIGO",
    };
  }
  if (norm === "perigo potencial") {
    return {
      enumProto: NivelAlertaInmet_Enum.PERIGO_POTENCIAL,
      rotuloR2: "PERIGO_POTENCIAL",
    };
  }
  return null;
}

/**
 * Converte data/hora de Brasília (`-03:00`) do INMET para ISO-8601 UTC.
 * Aceita `"YYYY-MM-DD HH:MM"` (`inicio`/`fim`) ou `data_inicio` ISO + `hora_inicio` `"HH:MM"`.
 */
function converterDataHoraBrtParaUtcIso(
  completo?: string,
  dataIso?: string,
  hora?: string,
): string | null {
  if (typeof completo === "string" && /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(completo.trim())) {
    const [d, h] = completo.trim().split(/\s+/);
    const hNorm = h.length === 5 ? `${h}:00` : h.slice(0, 8);
    const ms = Date.parse(`${d}T${hNorm}-03:00`);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  if (typeof dataIso === "string" && dataIso.length >= 10) {
    const dataPrefixo = dataIso.slice(0, 10);
    const horaLimpa = typeof hora === "string" && /^\d{2}:\d{2}/.test(hora.trim())
      ? hora.trim().slice(0, 5)
      : "00:00";
    const ms = Date.parse(`${dataPrefixo}T${horaLimpa}:00-03:00`);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  return null;
}

function extrairPoligonosGeoJson(poligonoBruto: unknown): ParLonLat[][][] {
  let obj: unknown = poligonoBruto;
  if (typeof poligonoBruto === "string") {
    try {
      obj = JSON.parse(poligonoBruto);
    } catch {
      return [];
    }
  }
  if (!obj || typeof obj !== "object") return [];
  const geo = obj as { type?: unknown; coordinates?: unknown };
  if (geo.type === "Polygon" && Array.isArray(geo.coordinates)) {
    return [geo.coordinates as ParLonLat[][]];
  }
  if (geo.type === "MultiPolygon" && Array.isArray(geo.coordinates)) {
    return geo.coordinates as ParLonLat[][][];
  }
  return [];
}

function pontoEmGeoJsonPoligonos(
  lon: number,
  lat: number,
  poligonos: ReadonlyArray<ParLonLat[][]>,
): boolean {
  for (const aneis of poligonos) {
    if (aneis.length === 0 || aneis[0].length < 3) continue;
    if (!pontoEmPoligono(lon, lat, aneis[0])) continue;
    let dentroDeFuro = false;
    for (let i = 1; i < aneis.length; i++) {
      if (aneis[i].length >= 3 && pontoEmPoligono(lon, lat, aneis[i])) {
        dentroDeFuro = true;
        break;
      }
    }
    if (!dentroDeFuro) return true;
  }
  return false;
}

/** Calcula o nível máximo de alerta INMET ativo para um pico (`NENHUM` se lista vazia). */
export function calcularNivelMaximoAlertaInmet(
  alertas: ReadonlyArray<AlertaOficialInmet>,
): NivelAlertaInmet_Enum {
  let maximo: NivelAlertaInmet_Enum = NivelAlertaInmet_Enum.NENHUM;
  for (const a of alertas) {
    if (a.nivel > maximo) maximo = a.nivel;
  }
  return maximo;
}

/**
 * Coleta avisos oficiais ativos do INMET e cruza geometricamente cada polígono contra os picos.
 */
export async function coletarAlertasInmet(
  opcoes: OpcoesColetaAlertasInmet,
): Promise<ResultadoColetaAlertasInmet> {
  const urlEndpoint = opcoes.urlEndpoint ?? URL_INMET_AVISOS_ATIVOS;
  const fetchFn = opcoes.fetchFn ?? fetch;
  const timeoutMs = opcoes.timeoutMs ?? TIMEOUT_INMET_AVISOS_PADRAO_MS;
  const agoraMs = opcoes.agora.getTime();
  const coletadoEm = opcoes.agora.toISOString();

  const alertasPorPico: Record<string, AlertaOficialInmet[]> = {};
  for (const pico of opcoes.picos) {
    alertasPorPico[pico.id] = [];
  }

  try {
    const resp = await fetchFn(urlEndpoint, {
      headers: { "User-Agent": "ArestaClimb/1.0 (+https://arestaclimb.com)" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!resp.ok) {
      await resp.body?.cancel();
      throw new Error(`INMET avisos/ativos HTTP ${resp.status}`);
    }
    const json = (await resp.json()) as {
      hoje?: unknown[];
      futuro?: unknown[];
    };
    const listaBruta: AvisoBrutoInmet[] = [
      ...(Array.isArray(json?.hoje) ? (json.hoje as AvisoBrutoInmet[]) : []),
      ...(Array.isArray(json?.futuro)
        ? (json.futuro as AvisoBrutoInmet[])
        : []),
    ];

    // Deduplica retificações por id_aviso mantendo maior (id_sequencia, id) e descarta `icone`.
    const melhoresPorId = new Map<
      string,
      { seq: number; idInterno: number; aviso: AvisoBrutoInmet }
    >();
    for (const bruto of listaBruta) {
      if (!bruto || typeof bruto !== "object" || bruto.encerrado === true) {
        continue;
      }
      const idAviso = String(bruto.id_aviso ?? bruto.id ?? "").trim();
      if (!idAviso) continue;
      const seq = Number(bruto.id_sequencia ?? 0);
      const idInterno = Number(bruto.id ?? 0);
      const anterior = melhoresPorId.get(idAviso);
      if (
        !anterior ||
        seq > anterior.seq ||
        (seq === anterior.seq && idInterno > anterior.idInterno)
      ) {
        melhoresPorId.set(idAviso, {
          seq,
          idInterno,
          aviso: {
            id: bruto.id,
            id_aviso: bruto.id_aviso,
            id_sequencia: bruto.id_sequencia,
            encerrado: bruto.encerrado,
            inicio: bruto.inicio,
            fim: bruto.fim,
            data_inicio: bruto.data_inicio,
            hora_inicio: bruto.hora_inicio,
            data_fim: bruto.data_fim,
            hora_fim: bruto.hora_fim,
            descricao: bruto.descricao,
            severidade: bruto.severidade,
            riscos: bruto.riscos,
            instrucoes: bruto.instrucoes,
            poligono: bruto.poligono,
          },
        });
      }
    }

    const alertasHistoricoR2: AlertaInmetHistoricoR2[] = [];
    const idsOrdenados = [...melhoresPorId.keys()].sort((a, b) =>
      a.localeCompare(b),
    );

    for (const idAviso of idsOrdenados) {
      const { aviso } = melhoresPorId.get(idAviso)!;
      const severidade = mapearSeveridadeInmet(aviso.severidade);
      const inicioUtc = converterDataHoraBrtParaUtcIso(
        aviso.inicio,
        aviso.data_inicio,
        aviso.hora_inicio,
      );
      const fimUtc = converterDataHoraBrtParaUtcIso(
        aviso.fim,
        aviso.data_fim,
        aviso.hora_fim,
      );
      if (!severidade || !inicioUtc || !fimUtc) continue;
      if (Date.parse(fimUtc) <= agoraMs) continue;

      const poligonos = extrairPoligonosGeoJson(aviso.poligono);
      if (poligonos.length === 0) continue;

      const evento = String(aviso.descricao ?? "").trim();
      const instrucoes = Array.isArray(aviso.instrucoes)
        ? aviso.instrucoes.map((s) => String(s).trim()).filter(Boolean)
        : [];
      const descricao = instrucoes.join(" ");
      const riscos = Array.isArray(aviso.riscos)
        ? aviso.riscos.map((s) => String(s).trim()).filter(Boolean)
        : [];

      const picosAfetados: string[] = [];
      for (const pico of opcoes.picos) {
        if (pontoEmGeoJsonPoligonos(pico.longitude, pico.latitude, poligonos)) {
          picosAfetados.push(pico.id);
          alertasPorPico[pico.id].push({
            id_aviso: idAviso,
            nivel: severidade.enumProto,
            evento,
            inicio_utc: inicioUtc,
            fim_utc: fimUtc,
            descricao,
            riscos,
          });
        }
      }

      if (picosAfetados.length > 0) {
        alertasHistoricoR2.push({
          id_aviso: idAviso,
          nivel: severidade.rotuloR2,
          evento,
          inicio_utc: inicioUtc,
          fim_utc: fimUtc,
          descricao: descricao || null,
          riscos,
          picos_afetados: picosAfetados,
          coletado_em: coletadoEm,
        });
      }
    }

    opcoes.saude?.registrarSucesso(
      "inmet_avisos",
      `${alertasHistoricoR2.length} avisos ativos sobre picos`,
    );
    return { ok: true, alertasPorPico, alertasHistoricoR2 };
  } catch (erro) {
    const detalhe = erro instanceof Error ? erro.message : String(erro);
    opcoes.saude?.registrarFalha("inmet_avisos", detalhe);
    return {
      ok: false,
      alertasPorPico,
      alertasHistoricoR2: [],
      erroResumo: detalhe,
    };
  }
}
