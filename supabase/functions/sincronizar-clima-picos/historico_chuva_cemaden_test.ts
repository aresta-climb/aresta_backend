// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import assert from "node:assert/strict";
import test from "node:test";
import {
  associarPluviometrosAosPicos,
  dataCivilSaoPaulo,
  deslocarDataIso,
  horaCivilSaoPaulo,
  identificarPicosSobRadar,
  montarRegistrosHistoricoDiario,
  paraChuva24hJson,
  projetarChuvaPorPicoLegada,
} from "./historico_chuva_cemaden.ts";
import type {
  EstacaoCadastradaCemaden,
  EstacaoPluviometricaCemaden,
} from "./pluviometros_cemaden.ts";
import type {
  BolhaChuvaJson,
  LinhaHistoricoChuvaPico,
  PicoCoordenada,
} from "./tipos_clima.ts";

const CIPO: PicoCoordenada = {
  id: "br_mg_serra_do_cipo",
  latitude: -19.34,
  longitude: -43.62,
};
const ISOLADO: PicoCoordenada = {
  id: "br_mg_isolado",
  latitude: -16.0,
  longitude: -46.0,
};
const BAU: PicoCoordenada = {
  id: "br_sp_pedra_do_bau",
  latitude: -22.68,
  longitude: -45.65,
};

const CADASTRO: EstacaoCadastradaCemaden[] = [
  {
    idEstacao: 3064,
    nomeEstacao: "Cipó",
    uf: "MG",
    latitude: -19.37,
    longitude: -43.62,
  },
  {
    idEstacao: 3065,
    nomeEstacao: "Distante",
    uf: "MG",
    latitude: -19.6,
    longitude: -43.62,
  },
  {
    idEstacao: 4100,
    nomeEstacao: "Baú",
    uf: "SP",
    latitude: -22.7,
    longitude: -45.65,
  },
];

function estacaoValida(
  id: number,
  acumulado24hMm: number | null,
): EstacaoPluviometricaCemaden {
  const cad = CADASTRO.find((c) => c.idEstacao === id)!;
  return {
    idEstacao: id,
    uf: cad.uf,
    cidade: "",
    nomeEstacao: cad.nomeEstacao,
    latitude: cad.latitude,
    longitude: cad.longitude,
    mmHoraAoVivo: 0,
    acumulado1hMm: 0,
    acumulado24hMm,
    idadeMinutos: 12,
    leituraEm: "2026-12-16T02:50:00.000Z",
  };
}

test("historico_chuva_cemaden: converte instantes UTC para data e hora civis de São Paulo e desloca datas ISO", () => {
  const madrugada = new Date("2026-12-16T03:10:00.000Z");
  assert.equal(dataCivilSaoPaulo(madrugada), "2026-12-16");
  assert.equal(horaCivilSaoPaulo(madrugada), 0);
  const antesDaMeiaNoite = new Date("2026-12-16T02:50:00.000Z");
  assert.equal(dataCivilSaoPaulo(antesDaMeiaNoite), "2026-12-15");
  assert.equal(horaCivilSaoPaulo(antesDaMeiaNoite), 23);
  assert.equal(deslocarDataIso("2026-03-01", -1), "2026-02-28");
  assert.equal(deslocarDataIso("2026-12-31", 1), "2027-01-01");
});

test("historico_chuva_cemaden: associa a estação cadastrada mais próxima no raio e classifica medido, sem_medicao e sem_pluviometro", () => {
  const associacoes = associarPluviometrosAosPicos(
    [CIPO, ISOLADO, BAU],
    CADASTRO,
    [estacaoValida(3064, 12.4), estacaoValida(4100, null)],
  );

  assert.deepEqual(paraChuva24hJson(associacoes[CIPO.id]), {
    status: "medido",
    mm: 12.4,
    estacao_nome: "Cipó",
    distancia_km: 3.3,
    leitura_em: "2026-12-16T02:50:00.000Z",
  });
  assert.equal(associacoes[CIPO.id].estacaoId, 3064);

  // Estação cadastrada no raio, mas sem acc24hr numérico: nunca vira 0 mm
  assert.deepEqual(paraChuva24hJson(associacoes[BAU.id]), {
    status: "sem_medicao",
    estacao_nome: "Baú",
    distancia_km: 2.2,
  });

  assert.deepEqual(paraChuva24hJson(associacoes[ISOLADO.id]), {
    status: "sem_pluviometro",
  });
});

test("historico_chuva_cemaden: sem cadastro (falha da coleta CEMADEN) todos os picos ficam sem_medicao e nenhum vira sem_pluviometro", () => {
  const associacoes = associarPluviometrosAosPicos([CIPO, ISOLADO], null, []);
  assert.deepEqual(paraChuva24hJson(associacoes[CIPO.id]), {
    status: "sem_medicao",
  });
  assert.deepEqual(paraChuva24hJson(associacoes[ISOLADO.id]), {
    status: "sem_medicao",
  });
});

test("historico_chuva_cemaden: na janela da meia-noite grava medido e sem_pluviometro do dia anterior e aguarda estações sem leitura", () => {
  const associacoes = associarPluviometrosAosPicos(
    [CIPO, ISOLADO, BAU],
    CADASTRO,
    [estacaoValida(3064, 12.4), estacaoValida(4100, null)],
  );

  const registros = montarRegistrosHistoricoDiario({
    associacoes,
    agora: new Date("2026-12-16T03:05:00.000Z"),
    picosJaRegistradosOntem: new Set(),
  });

  assert.deepEqual(registros, [
    {
      pico_id: CIPO.id,
      data: "2026-12-15",
      status: "medido",
      mm: 12.4,
      estacao_id: 3064,
      estacao_nome: "Cipó",
      distancia_km: 3.3,
      leitura_em: "2026-12-16T02:50:00.000Z",
      registrado_em: "2026-12-16T03:05:00.000Z",
    },
    {
      pico_id: ISOLADO.id,
      data: "2026-12-15",
      status: "sem_pluviometro",
      registrado_em: "2026-12-16T03:05:00.000Z",
    },
  ]);
});

test("historico_chuva_cemaden: fora da janela grava sem_medicao para dias ainda ausentes e ignora picos já registrados", () => {
  const associacoes = associarPluviometrosAosPicos(
    [CIPO, ISOLADO, BAU],
    CADASTRO,
    [estacaoValida(3064, 30.0), estacaoValida(4100, null)],
  );

  const registros = montarRegistrosHistoricoDiario({
    associacoes,
    agora: new Date("2026-12-16T09:00:00.000Z"),
    picosJaRegistradosOntem: new Set([CIPO.id]),
  });

  assert.deepEqual(registros, [
    {
      pico_id: ISOLADO.id,
      data: "2026-12-15",
      status: "sem_pluviometro",
      registrado_em: "2026-12-16T09:00:00.000Z",
    },
    {
      pico_id: BAU.id,
      data: "2026-12-15",
      status: "sem_medicao",
      estacao_id: 4100,
      estacao_nome: "Baú",
      distancia_km: 2.2,
      registrado_em: "2026-12-16T09:00:00.000Z",
    },
  ]);
});

test("historico_chuva_cemaden: fora da janela uma leitura válida não representa o dia anterior e vira sem_medicao", () => {
  const associacoes = associarPluviometrosAosPicos(
    [CIPO],
    CADASTRO,
    [estacaoValida(3064, 30.0)],
  );
  const [registro] = montarRegistrosHistoricoDiario({
    associacoes,
    agora: new Date("2026-12-16T15:00:00.000Z"),
    picosJaRegistradosOntem: new Set(),
  });
  assert.equal(registro.status, "sem_medicao");
  assert.equal(registro.mm, undefined);
  assert.equal(registro.estacao_id, 3064);
});

test("historico_chuva_cemaden: projeta chuva_por_pico legado apenas com dias medidos acima de zero dentro da janela de 5 dias", () => {
  const historico: LinhaHistoricoChuvaPico[] = [
    {
      pico_id: CIPO.id,
      data: "2026-12-14",
      status: "medido",
      mm: 8.2,
      registrado_em: "x",
    },
    {
      pico_id: CIPO.id,
      data: "2026-12-10",
      status: "medido",
      mm: 15,
      registrado_em: "x",
    },
    {
      pico_id: CIPO.id,
      data: "2026-12-09",
      status: "medido",
      mm: 22,
      registrado_em: "x",
    },
    {
      pico_id: CIPO.id,
      data: "2026-12-12",
      status: "medido",
      mm: 0,
      registrado_em: "x",
    },
    {
      pico_id: CIPO.id,
      data: "2026-12-13",
      status: "sem_medicao",
      registrado_em: "x",
    },
    {
      pico_id: CIPO.id,
      data: "2026-12-11",
      status: "medido",
      mm: 3.1,
      registrado_em: "x",
    },
    {
      pico_id: ISOLADO.id,
      data: "2026-12-14",
      status: "sem_pluviometro",
      registrado_em: "x",
    },
  ];

  assert.deepEqual(projetarChuvaPorPicoLegada(historico, "2026-12-15"), {
    [CIPO.id]: [
      { data: "2026-12-10", mm: 15 },
      { data: "2026-12-11", mm: 3.1 },
      { data: "2026-12-14", mm: 8.2 },
    ],
  });
});

test("historico_chuva_cemaden: identifica picos dentro do contorno externo de bolhas de chuva ativas", () => {
  const bolha: BolhaChuvaJson = {
    id: "tempestade_1",
    lat: -19.34,
    lon: -43.62,
    intensidade_mm_h: 3,
    vento_rumo_graus: 0,
    vento_kmh: 0,
    deslocamento_rumo_graus: 0,
    deslocamento_kmh: 0,
    fonte_deslocamento: "indisponivel",
    contorno_externo: [
      [-43.7, -19.4],
      [-43.5, -19.4],
      [-43.5, -19.3],
      [-43.7, -19.3],
    ],
  };
  assert.deepEqual(identificarPicosSobRadar([CIPO, BAU], [bolha]), [CIPO.id]);
  assert.deepEqual(identificarPicosSobRadar([CIPO, BAU], []), []);
});
