// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import type { ObservacaoRadarPicoR2 } from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import { medirDeslocamentoCelula } from "./deslocamento_radar.ts";
import {
  agruparRegioesSinoticas,
  arredondar,
  calcularAreaAssinada,
  calcularCentroideAnel,
  extrairContornosMarchingSquares,
  pontoEmPoligono,
  simplificarAnelUniforme,
  suavizarChaikin,
} from "./geometria_contornos.ts";
import {
  type EstacaoPluviometricaCemaden,
  interpolarChuvaPluviometrosCemaden,
} from "./pluviometros_cemaden.ts";
import type { PontoGeograficoGrade } from "./grade_celulas_clima.ts";
import {
  amostrarRadarComCobertura,
  amostrarTaxaRadarMmHora,
  carregarMetadadosRadarRainViewer,
  carregarMosaicoRadarParaPontos,
  carregarMosaicoRadarRegiao,
  type DiagnosticoMosaicoRadar,
} from "./radar_chuva_rainviewer.ts";
import type { RegistroSaudeFontes } from "./saude_fontes.ts";
import {
  type BolhaChuvaJson,
  LIMIAR_FRENTE_AO_VIVO_MM_H,
  LIMIAR_NUCLEO_EXTREMO_MM_H,
  LIMIAR_NUCLEO_FORTE_MM_H,
  type ParLonLat,
  type PicoCoordenada,
  URL_RAINVIEWER_MAPAS,
  ZOOM_RADAR_RAINVIEWER,
} from "./tipos_clima.ts";

export interface OpcoesColetaContornosChuva {
  urlRainViewerMapas?: string;
  /** Leituras físicas recentes de pluviômetros telemétricos CEMADEN para cobrir chuva rasa sob feixe alto. */
  estacoesCemaden?: ReadonlyArray<EstacaoPluviometricaCemaden>;
  /** Registro de saúde das fontes; falhas de radar ficam gravadas no snapshot sob `"rainviewer"`. */
  saude?: RegistroSaudeFontes;
  /** Mapa opcional preenchido com a amostra de radar por pico para o Data Lake privado (PEA-0017 / PEA-0040). */
  observacoesRadarPorPico?: Record<string, ObservacaoRadarPicoR2>;
  /** Pontos privados de calibração amostrados pontualmente no radar sem gerar regiões/bolhas públicas. */
  pontosCalibracao?: ReadonlyArray<PontoGeograficoGrade>;
  /** Mapa opcional preenchido com a amostra de radar por ponto privado (`v2/calibracao/observacoes/tempo_real/`). */
  observacoesRadarPorPontoCalibracao?: Record<string, ObservacaoRadarPicoR2>;
  /** Timeout HTTP por requisição ao RainViewer (padrão `8_000 ms`). */
  timeoutMs?: number;
}

const MARGEM_PREFILTRO_CEMADEN_GRAUS = 0.20;

/**
 * Extrai contornos vetoriais de chuva ao vivo exclusivamente a partir de observações físicas
 * (PEA-0015, sem modelo de previsão):
 * 1. Radar Doppler terrestre (`RainViewer z=7`, `~1,1 km/px`) onde há cobertura física de radar;
 * 2. Pluviômetros telemétricos em solo (`CEMADEN`, leituras de 10 min via IDW contido).
 *
 * O deslocamento de cada célula é medido por correlação entre o quadro atual e o quadro de
 * ~20 min antes; sem medição confiável, `fonte_deslocamento = indisponivel`.
 */
export async function coletarContornosChuvaAoVivo(
  picos: PicoCoordenada[],
  opcoes: OpcoesColetaContornosChuva = {},
): Promise<BolhaChuvaJson[]> {
  const urlMapasRadar = opcoes.urlRainViewerMapas ?? URL_RAINVIEWER_MAPAS;
  const saude = opcoes.saude;
  const estacoesCemaden = opcoes.estacoesCemaden ?? [];

  const regioes = agruparRegioesSinoticas(picos);
  const metadadosRadar = await carregarMetadadosRadarRainViewer(
    urlMapasRadar,
    saude,
    opcoes.timeoutMs,
  );
  const diagAtual: DiagnosticoMosaicoRadar = {
    totalRadar: 0,
    falhasRadar: 0,
    totalCobertura: 0,
    falhasCobertura: 0,
  };
  const diagAnterior: DiagnosticoMosaicoRadar = {
    totalRadar: 0,
    falhasRadar: 0,
    totalCobertura: 0,
    falhasCobertura: 0,
  };
  const cacheTilesRadar = new Map<string, Float32Array>();
  const cacheTilesRadarAnterior = new Map<string, Float32Array>();
  const cacheCoberturaRadar = new Map<string, Uint8Array>();
  const candidatosGlobais: Array<{
    bolha: Omit<BolhaChuvaJson, "id">;
    relevancia: number;
  }> = [];

  for (const regiao of regioes) {
    const spanLat = regiao.maxLat - regiao.minLat;
    const spanLon = regiao.maxLon - regiao.minLon;

    const mosaicoRadar = metadadosRadar
      ? await carregarMosaicoRadarRegiao(
        metadadosRadar,
        regiao,
        cacheTilesRadar,
        cacheCoberturaRadar,
        { timeoutMs: opcoes.timeoutMs, diagnostico: diagAtual },
      )
      : null;
    const mosaicoAnterior =
      mosaicoRadar && metadadosRadar?.caminhoQuadroAnterior
        ? await carregarMosaicoRadarRegiao(
          metadadosRadar,
          regiao,
          cacheTilesRadarAnterior,
          cacheCoberturaRadar,
          {
            caminhoQuadro: metadadosRadar.caminhoQuadroAnterior,
            timeoutMs: opcoes.timeoutMs,
            diagnostico: diagAnterior,
          },
        )
        : null;

    const rowsInt = Math.max(32, Math.min(136, Math.round(spanLat / 0.075) + 1));
    const colsInt = Math.max(32, Math.min(136, Math.round(spanLon / 0.075) + 1));
    const passoLat = spanLat / (rowsInt - 1);
    const passoLon = spanLon / (colsInt - 1);

    const R = rowsInt + 2;
    const C = colsInt + 2;
    const latsGrade: number[] = [];
    const lonsGrade: number[] = [];
    for (let r = 0; r < R; r++) latsGrade.push(regiao.minLat + (r - 1) * passoLat);
    for (let c = 0; c < C; c++) lonsGrade.push(regiao.minLon + (c - 1) * passoLon);

    const gradeZerada = () =>
      Array.from({ length: R }, () => new Array<number>(C).fill(0));
    const campoFino = gradeZerada();
    const radarAtual = gradeZerada();
    const radarAnterior = gradeZerada();

    const meioPassoLat = passoLat * 0.5;
    const meioPassoLon = passoLon * 0.5;

    if (opcoes.observacoesRadarPorPico && mosaicoRadar) {
      for (const pico of picos) {
        if (
          pico.latitude < regiao.minLat ||
          pico.latitude > regiao.maxLat ||
          pico.longitude < regiao.minLon ||
          pico.longitude > regiao.maxLon
        ) {
          continue;
        }
        const amostra = amostrarRadarComCobertura(
          mosaicoRadar,
          pico.latitude,
          pico.longitude,
          meioPassoLat,
          meioPassoLon,
        );
        opcoes.observacoesRadarPorPico[pico.id] = {
          coberto: amostra.cobertoPorRadar,
          baixa_altitude: amostra.coberturaBaixaAltitude,
          taxa_mm_h: amostra.cobertoPorRadar ? arredondar(amostra.mmHora, 2) : null,
          deslocamento_rumo_graus: null,
          deslocamento_kmh: null,
        };
      }
    }

    // Pré-filtragem espacial de estações CEMADEN pelo bounding-box da região (± 0,20° > raio IDW 0,16°)
    const estacoesDaRegiao = estacoesCemaden.filter(
      (e) =>
        e.latitude >= regiao.minLat - MARGEM_PREFILTRO_CEMADEN_GRAUS &&
        e.latitude <= regiao.maxLat + MARGEM_PREFILTRO_CEMADEN_GRAUS &&
        e.longitude >= regiao.minLon - MARGEM_PREFILTRO_CEMADEN_GRAUS &&
        e.longitude <= regiao.maxLon + MARGEM_PREFILTRO_CEMADEN_GRAUS,
    );

    for (let r = 1; r <= rowsInt; r++) {
      const lat = latsGrade[r];
      for (let c = 1; c <= colsInt; c++) {
        const lon = lonsGrade[c];
        const mmPluviometroSolo = interpolarChuvaPluviometrosCemaden(
          estacoesDaRegiao,
          lat,
          lon,
        );
        if (mosaicoRadar) {
          // Leitura observada do radar (sem projeções extras de cobertura na grade sinótica)
          radarAtual[r][c] = amostrarTaxaRadarMmHora(
            mosaicoRadar,
            lat,
            lon,
            meioPassoLat,
            meioPassoLon,
          );
        }
        if (mosaicoAnterior) {
          radarAnterior[r][c] = amostrarTaxaRadarMmHora(
            mosaicoAnterior,
            lat,
            lon,
            meioPassoLat,
            meioPassoLon,
          );
        }
        campoFino[r][c] = Math.max(radarAtual[r][c], mmPluviometroSolo);
      }
    }

    const matrizSuave = gradeZerada();
    for (let r = 1; r < R - 1; r++) {
      for (let c = 1; c < C - 1; c++) {
        const centro = campoFino[r][c];
        if (centro <= 0.05) continue;
        const mediaCardinais =
          (campoFino[r - 1][c] +
            campoFino[r + 1][c] +
            campoFino[r][c - 1] +
            campoFino[r][c + 1]) *
          0.25;
        matrizSuave[r][c] = Math.max(
          centro * 0.96,
          centro * 0.78 + mediaCardinais * 0.22,
        );
      }
    }

    const contornosExternos = extrairContornosMarchingSquares(
      matrizSuave,
      latsGrade,
      lonsGrade,
      LIMIAR_FRENTE_AO_VIVO_MM_H,
    );
    const contornosNucleos = [
      ...extrairContornosMarchingSquares(
        matrizSuave,
        latsGrade,
        lonsGrade,
        LIMIAR_NUCLEO_FORTE_MM_H,
      ),
      ...extrairContornosMarchingSquares(
        matrizSuave,
        latsGrade,
        lonsGrade,
        LIMIAR_NUCLEO_EXTREMO_MM_H,
      ),
    ];

    for (const anelBruto of contornosExternos) {
      const areaAbs = Math.abs(calcularAreaAssinada(anelBruto));
      if (areaAbs < 0.00045) continue;

      const iteracoesChaikin = areaAbs < 0.08 || areaAbs >= 0.75 ? 1 : 2;
      const orcamentoVertices =
        areaAbs >= 0.75 ? 72 : areaAbs >= 0.08 ? 38 : 20;
      const contornoSuave = simplificarAnelUniforme(
        suavizarChaikin(anelBruto, iteracoesChaikin),
        orcamentoVertices,
      );
      if (contornoSuave.length < 3) continue;

      let minLonAnel = Infinity,
        maxLonAnel = -Infinity,
        minLatAnel = Infinity,
        maxLatAnel = -Infinity;
      for (const pt of contornoSuave) {
        if (pt[0] < minLonAnel) minLonAnel = pt[0];
        if (pt[0] > maxLonAnel) maxLonAnel = pt[0];
        if (pt[1] < minLatAnel) minLatAnel = pt[1];
        if (pt[1] > maxLatAnel) maxLatAnel = pt[1];
      }

      const rIni = Math.max(1, Math.floor((minLatAnel - regiao.minLat) / passoLat));
      const rFim = Math.min(
        rowsInt,
        Math.ceil((maxLatAnel - regiao.minLat) / passoLat) + 2,
      );
      const cIni = Math.max(1, Math.floor((minLonAnel - regiao.minLon) / passoLon));
      const cFim = Math.min(
        colsInt,
        Math.ceil((maxLonAnel - regiao.minLon) / passoLon) + 2,
      );

      let picoMmH = 0;
      let somaPeso = 0;
      let somaLat = 0;
      let somaLon = 0;
      const mascaraCelula: Array<[number, number]> = [];

      for (let r = rIni; r <= rFim; r++) {
        for (let c = cIni; c <= cFim; c++) {
          const lon = lonsGrade[c];
          const lat = latsGrade[r];
          if (!pontoEmPoligono(lon, lat, contornoSuave)) continue;
          mascaraCelula.push([r, c]);
          const val = Math.max(matrizSuave[r][c], campoFino[r][c]);
          if (val > picoMmH) picoMmH = val;
          const peso = Math.max(0.1, val);
          somaPeso += peso;
          somaLat += lat * peso;
          somaLon += lon * peso;
        }
      }

      if (somaPeso <= 0) {
        const centroide = calcularCentroideAnel(contornoSuave);
        somaLon = centroide[0];
        somaLat = centroide[1];
        somaPeso = 1;
        picoMmH = Math.max(picoMmH, LIMIAR_FRENTE_AO_VIVO_MM_H + 0.08);
      }

      const latCentro = arredondar(somaLat / somaPeso, 4);
      const lonCentro = arredondar(somaLon / somaPeso, 4);

      const deslocamento = mosaicoAnterior && metadadosRadar?.intervaloMinutos
        ? medirDeslocamentoCelula({
          campoAtual: radarAtual,
          campoAnterior: radarAnterior,
          mascara: mascaraCelula,
          passoLatGraus: passoLat,
          passoLonGraus: passoLon,
          latReferencia: latCentro,
          intervaloMinutos: metadadosRadar.intervaloMinutos,
        })
        : { fonte: "indisponivel" as const, rumoGraus: 0, velocidadeKmh: 0 };

      const nucleosInternos: ParLonLat[][] = [];
      for (const nucBruto of contornosNucleos) {
        const areaNuc = Math.abs(calcularAreaAssinada(nucBruto));
        if (areaNuc < 0.001) continue;
        const cNuc = calcularCentroideAnel(nucBruto);
        if (
          cNuc[0] < minLonAnel ||
          cNuc[0] > maxLonAnel ||
          cNuc[1] < minLatAnel ||
          cNuc[1] > maxLatAnel
        ) {
          continue;
        }
        if (!pontoEmPoligono(cNuc[0], cNuc[1], contornoSuave)) continue;
        const nucSuave = simplificarAnelUniforme(
          suavizarChaikin(nucBruto, 1),
          areaNuc >= 0.15 ? 36 : 18,
        );
        if (nucSuave.length >= 3) {
          nucleosInternos.push(nucSuave);
        }
      }

      const bolhaSemId: Omit<BolhaChuvaJson, "id"> = {
        lat: latCentro,
        lon: lonCentro,
        intensidade_mm_h: arredondar(picoMmH, 2),
        deslocamento_rumo_graus: deslocamento.rumoGraus,
        deslocamento_kmh: deslocamento.velocidadeKmh,
        fonte_deslocamento: deslocamento.fonte,
        contorno_externo: contornoSuave,
      };
      if (nucleosInternos.length > 0) {
        bolhaSemId.nucleos_intensos = nucleosInternos;
      }
      candidatosGlobais.push({
        bolha: bolhaSemId,
        relevancia: areaAbs * (0.5 + picoMmH),
      });
    }
  }

  const falhaTotalRadar = !metadadosRadar ||
    (diagAtual.totalRadar > 0 && diagAtual.falhasRadar === diagAtual.totalRadar);

  if (metadadosRadar && saude) {
    if (falhaTotalRadar) {
      saude.registrarFalha(
        "rainviewer",
        `todos os ${diagAtual.totalRadar} tiles de radar falharam`,
      );
    } else {
      const problemas: string[] = [];
      if (diagAtual.falhasRadar > 0) {
        problemas.push(
          `${diagAtual.falhasRadar} de ${diagAtual.totalRadar} tiles de radar falharam`,
        );
      }
      if (diagAtual.falhasCobertura > 0) {
        problemas.push(
          diagAtual.falhasCobertura === diagAtual.totalCobertura
            ? `todos os ${diagAtual.totalCobertura} tiles de cobertura falharam`
            : `${diagAtual.falhasCobertura} de ${diagAtual.totalCobertura} tiles de cobertura falharam`,
        );
      }
      if (!metadadosRadar.caminhoQuadroAnterior) {
        problemas.push(
          "catálogo sem quadro anterior (deslocamento indisponível)",
        );
      } else if (diagAnterior.falhasRadar > 0) {
        problemas.push(
          diagAnterior.falhasRadar === diagAnterior.totalRadar
            ? `quadro anterior indisponível (todos os ${diagAnterior.totalRadar} tiles falharam)`
            : `quadro anterior parcial (${diagAnterior.falhasRadar}/${diagAnterior.totalRadar} tiles falharam)`,
        );
      }

      if (problemas.length > 0) {
        saude.registrarParcial("rainviewer", problemas.join("; "));
      } else {
        saude.registrarSucesso(
          "rainviewer",
          `${diagAtual.totalRadar} tiles z=${ZOOM_RADAR_RAINVIEWER}`,
        );
      }
    }
  }

  candidatosGlobais.sort((a, b) => b.relevancia - a.relevancia);
  const bolhasFinais = candidatosGlobais.slice(0, 85).map((item, idx) => ({
    id: `tempestade_${idx + 1}`,
    ...item.bolha,
  }));

  if (falhaTotalRadar) {
    return bolhasFinais;
  }

  if (opcoes.observacoesRadarPorPico) {
    for (const pico of picos) {
      const obs = opcoes.observacoesRadarPorPico[pico.id];
      if (!obs) continue;
      const bolhaComVetor = bolhasFinais.find(
        (b) =>
          b.fonte_deslocamento === "radar" &&
          pontoEmPoligono(pico.longitude, pico.latitude, b.contorno_externo),
      );
      if (bolhaComVetor) {
        obs.deslocamento_rumo_graus = bolhaComVetor.deslocamento_rumo_graus ?? null;
        obs.deslocamento_kmh = bolhaComVetor.deslocamento_kmh ?? null;
      }
    }
  }

  // Amostragem pontual para pontos privados de calibração (reaproveita cache + baixa apenas tiles ausentes)
  if (
    metadadosRadar &&
    opcoes.pontosCalibracao &&
    opcoes.pontosCalibracao.length > 0 &&
    opcoes.observacoesRadarPorPontoCalibracao
  ) {
    const mosaicoCal = await carregarMosaicoRadarParaPontos(
      metadadosRadar,
      opcoes.pontosCalibracao,
      cacheTilesRadar,
      cacheCoberturaRadar,
      { timeoutMs: opcoes.timeoutMs },
    );
    if (mosaicoCal) {
      for (const ponto of opcoes.pontosCalibracao) {
        const amostra = amostrarRadarComCobertura(
          mosaicoCal,
          ponto.latitude,
          ponto.longitude,
          0.0375,
          0.0375,
        );
        const bolhaComVetor = bolhasFinais.find(
          (b) =>
            b.fonte_deslocamento === "radar" &&
            pontoEmPoligono(ponto.longitude, ponto.latitude, b.contorno_externo),
        );
        opcoes.observacoesRadarPorPontoCalibracao[ponto.id] = {
          coberto: amostra.cobertoPorRadar,
          baixa_altitude: amostra.coberturaBaixaAltitude,
          taxa_mm_h: amostra.cobertoPorRadar ? arredondar(amostra.mmHora, 2) : null,
          deslocamento_rumo_graus: bolhaComVetor?.deslocamento_rumo_graus ?? null,
          deslocamento_kmh: bolhaComVetor?.deslocamento_kmh ?? null,
        };
      }
    }
  }

  return bolhasFinais;
}
