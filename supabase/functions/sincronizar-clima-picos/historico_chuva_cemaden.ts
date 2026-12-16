// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Regras puras do histórico de chuva observada (PEA-0015): associação pluviômetro-pico,
 * acumulado de 24 h, fechamento diário à meia-noite de São Paulo, picos sob células de radar
 * e projeção dos campos legados da Etapa 1. Nenhum dia não medido é convertido em `0 mm`.
 */

import { arredondar, pontoEmPoligono } from "./geometria_contornos.ts";
import type {
  EstacaoCadastradaCemaden,
  EstacaoPluviometricaCemaden,
} from "./pluviometros_cemaden.ts";
import type {
  BolhaChuvaJson,
  Chuva24hPicoJson,
  EventoChuvaJson,
  LinhaHistoricoChuvaPico,
  PicoCoordenada,
} from "./tipos_clima.ts";

/** Raio máximo (`~12 km`) para associar um pluviômetro a um pico. */
export const RAIO_ASSOCIACAO_PLUVIOMETRO_GRAUS = 0.11;
const KM_POR_GRAU = 111.32;
const FUSO_SAO_PAULO = "America/Sao_Paulo";

type StatusMedicao = Chuva24hPicoJson["status"];

/** Resultado da associação de um pico ao seu pluviômetro no instante da coleta. */
export interface AssociacaoPluviometroPico {
  status: StatusMedicao;
  mm?: number;
  estacaoId?: number;
  estacaoNome?: string;
  distanciaKm?: number;
  leituraEm?: string;
}

/** Data civil `AAAA-MM-DD` em `America/Sao_Paulo`. */
export function dataCivilSaoPaulo(instante: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: FUSO_SAO_PAULO }).format(
    instante,
  );
}

/** Hora civil (`0`–`23`) em `America/Sao_Paulo`. */
export function horaCivilSaoPaulo(instante: Date): number {
  return Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: FUSO_SAO_PAULO,
      hour: "2-digit",
      hourCycle: "h23",
    }).format(instante),
  );
}

/** Soma `dias` (positivos ou negativos) a uma data civil `AAAA-MM-DD`. */
export function deslocarDataIso(data: string, dias: number): string {
  const [ano, mes, dia] = data.split("-").map(Number);
  return new Date(Date.UTC(ano, mes - 1, dia) + dias * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

/**
 * Associa cada pico à estação CEMADEN **cadastrada** mais próxima no raio e classifica o
 * acumulado de 24 h. Quando `cadastradas` é `null` (coleta CEMADEN indisponível), a proximidade
 * é desconhecida e todos os picos ficam `sem_medicao`.
 */
export function associarPluviometrosAosPicos(
  picos: ReadonlyArray<PicoCoordenada>,
  cadastradas: ReadonlyArray<EstacaoCadastradaCemaden> | null,
  validas: ReadonlyArray<EstacaoPluviometricaCemaden>,
): Record<string, AssociacaoPluviometroPico> {
  const resultado: Record<string, AssociacaoPluviometroPico> = {};
  const validasPorId = new Map(validas.map((e) => [e.idEstacao, e]));

  for (const pico of picos) {
    if (cadastradas === null) {
      resultado[pico.id] = { status: "sem_medicao" };
      continue;
    }

    const cosLat = Math.cos((pico.latitude * Math.PI) / 180);
    let maisProxima: EstacaoCadastradaCemaden | null = null;
    let menorDist = Infinity;
    for (const e of cadastradas) {
      const d = Math.hypot(
        (pico.longitude - e.longitude) * cosLat,
        pico.latitude - e.latitude,
      );
      if (d <= RAIO_ASSOCIACAO_PLUVIOMETRO_GRAUS && d < menorDist) {
        menorDist = d;
        maisProxima = e;
      }
    }

    if (!maisProxima) {
      resultado[pico.id] = { status: "sem_pluviometro" };
      continue;
    }

    const estacao = {
      estacaoId: maisProxima.idEstacao,
      estacaoNome: maisProxima.nomeEstacao,
      distanciaKm: arredondar(menorDist * KM_POR_GRAU, 1),
    };
    const leitura = validasPorId.get(maisProxima.idEstacao);
    resultado[pico.id] = leitura && leitura.acumulado24hMm !== null
      ? {
        status: "medido",
        mm: arredondar(leitura.acumulado24hMm, 1),
        ...estacao,
        leituraEm: leitura.leituraEm,
      }
      : { status: "sem_medicao", ...estacao };
  }
  return resultado;
}

/** Converte a associação no contrato `Chuva24hPicoJson`, omitindo campos ausentes. */
export function paraChuva24hJson(
  associacao: AssociacaoPluviometroPico,
): Chuva24hPicoJson {
  return {
    status: associacao.status,
    ...(associacao.mm !== undefined ? { mm: associacao.mm } : {}),
    ...(associacao.estacaoNome !== undefined
      ? { estacao_nome: associacao.estacaoNome }
      : {}),
    ...(associacao.distanciaKm !== undefined
      ? { distancia_km: associacao.distanciaKm }
      : {}),
    ...(associacao.leituraEm !== undefined
      ? { leitura_em: associacao.leituraEm }
      : {}),
  };
}

/**
 * Monta os registros diários do dia civil anterior a serem inseridos (o primeiro registro
 * prevalece no banco):
 * - na janela `00:00–00:59`: `medido` e `sem_pluviometro`; estações sem leitura aguardam;
 * - após a janela: dias ainda ausentes viram `sem_medicao` (ou `sem_pluviometro`).
 */
export function montarRegistrosHistoricoDiario(entrada: {
  associacoes: Record<string, AssociacaoPluviometroPico>;
  agora: Date;
  picosJaRegistradosOntem: ReadonlySet<string>;
}): LinhaHistoricoChuvaPico[] {
  const { associacoes, agora, picosJaRegistradosOntem } = entrada;
  const ontem = deslocarDataIso(dataCivilSaoPaulo(agora), -1);
  const naJanela = horaCivilSaoPaulo(agora) === 0;
  const registradoEm = agora.toISOString();
  const registros: LinhaHistoricoChuvaPico[] = [];

  for (const [picoId, assoc] of Object.entries(associacoes)) {
    if (picosJaRegistradosOntem.has(picoId)) continue;

    if (assoc.status === "sem_pluviometro") {
      registros.push({
        pico_id: picoId,
        data: ontem,
        status: "sem_pluviometro",
        registrado_em: registradoEm,
      });
      continue;
    }

    if (naJanela && assoc.status === "medido") {
      registros.push({
        pico_id: picoId,
        data: ontem,
        status: "medido",
        mm: assoc.mm,
        estacao_id: assoc.estacaoId,
        estacao_nome: assoc.estacaoNome,
        distancia_km: assoc.distanciaKm,
        leitura_em: assoc.leituraEm,
        registrado_em: registradoEm,
      });
      continue;
    }

    if (naJanela) continue;

    registros.push({
      pico_id: picoId,
      data: ontem,
      status: "sem_medicao",
      ...(assoc.estacaoId !== undefined
        ? {
          estacao_id: assoc.estacaoId,
          estacao_nome: assoc.estacaoNome,
          distancia_km: assoc.distanciaKm,
        }
        : {}),
      registrado_em: registradoEm,
    });
  }
  return registros;
}

/**
 * Projeta o campo depreciado `chuva_por_pico` (Etapa 1) apenas com dias `medido` e `mm > 0`
 * dentro de `[dataHoje - dias, dataHoje]`, para versões antigas do app.
 */
export function projetarChuvaPorPicoLegada(
  historico: ReadonlyArray<LinhaHistoricoChuvaPico>,
  dataHoje: string,
  dias = 5,
): Record<string, EventoChuvaJson[]> {
  const dataMinima = deslocarDataIso(dataHoje, -dias);
  const resultado: Record<string, EventoChuvaJson[]> = {};
  for (const linha of historico) {
    if (
      linha.status !== "medido" ||
      linha.mm === undefined ||
      linha.mm <= 0 ||
      linha.data < dataMinima ||
      linha.data > dataHoje
    ) {
      continue;
    }
    (resultado[linha.pico_id] ??= []).push({ data: linha.data, mm: linha.mm });
  }
  for (const eventos of Object.values(resultado)) {
    eventos.sort((a, b) => a.data.localeCompare(b.data));
  }
  return resultado;
}

/** Identificadores dos picos cobertos pelo contorno externo de alguma bolha de chuva ativa. */
export function identificarPicosSobRadar(
  picos: ReadonlyArray<PicoCoordenada>,
  bolhas: ReadonlyArray<BolhaChuvaJson>,
): string[] {
  return picos
    .filter((p) =>
      bolhas.some((b) =>
        pontoEmPoligono(p.longitude, p.latitude, b.contorno_externo)
      )
    )
    .map((p) => p.id);
}
