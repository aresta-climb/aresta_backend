// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals } from "@std/assert";
import { RelatorSentryFake } from "../compartilhado/relator_sentry_fake.ts";
import {
  arquivarDiasPendentesDataLakeR2,
  chavesArquivosDiariosR2,
  comprimirJsonGzip,
} from "./arquivador_datalake_r2.ts";
import type { LinhaBufferHistoricoDiario } from "./cliente_estado_orquestrador.ts";
import { PublicadorR2Fake } from "./publicador_r2_fake.ts";
import { GuardaOrcamentoExecucao } from "./registro_fontes_clima.ts";
import { RegistroSaudeFontes } from "./saude_fontes.ts";

async function descomprimirJsonGzip<T>(bytes: Uint8Array): Promise<T> {
  const buf = await new Response(
    new Blob([new Uint8Array(bytes)])
      .stream()
      .pipeThrough(new DecompressionStream("gzip")),
  ).arrayBuffer();
  return JSON.parse(new TextDecoder().decode(buf)) as T;
}

function criarDiaBuffer(
  dataUtc: string,
  comPardig2345: boolean,
): LinhaBufferHistoricoDiario {
  return {
    data_utc: dataUtc,
    picos_coordenadas: [
      { pico_id: "br_mg_cipo", latitude: -19.34, longitude: -43.62, altitude_m: 1120 },
    ],
    rodadas: [],
    ticks_tempo_real: [],
    quadros_pardig: comPardig2345
      ? [
        {
          quadro_utc: `${dataUtc}T23:45:00.000Z`,
          coletado_em: `${dataUtc}T23:59:00.000Z`,
          precipitacao_mm_por_pico: { br_mg_cipo: 0 },
        },
      ]
      : [],
    alertas_inmet: [],
  };
}

Deno.test("arquivador_datalake_r2: gera chaves canônicas, comprime gzip, fecha às 08:00 UTC com PARDIG completo e às 12:00 UTC forçado avançando ponteiros", async () => {
  assertEquals(chavesArquivosDiariosR2("2026-12-18"), {
    chavePrevisoes:
      "v1/previsoes/ano=2026/mes=12/dia=18/previsoes_2026-12-18.json.gz",
    chaveObservacoes:
      "v1/observacoes/ano=2026/mes=12/dia=18/observacoes_2026-12-18.json.gz",
  });

  const gz = await comprimirJsonGzip({ ok: true });
  assertEquals(await descomprimirJsonGzip<{ ok: boolean }>(gz), { ok: true });

  // Cenário 1: 08:03 UTC de 19/12 com PARDIG 23:45Z completo -> arquiva e purga
  const r2 = new PublicadorR2Fake();
  const sentry = new RelatorSentryFake();
  const removidas: string[] = [];
  const agora08 = new Date("2026-12-19T08:03:00.000Z");
  const saude08 = new RegistroSaudeFontes(() => agora08);

  const res08 = await arquivarDiasPendentesDataLakeR2({
    agora: agora08,
    bucketHistorico: "aresta-clima-historico",
    ultimaDataArquivadaUtc: "2026-12-17",
    ultimoQuadroPardigUtc: "2026-12-18T23:45:00.000Z",
    listarDatasPendentes: () => Promise.resolve(["2026-12-17", "2026-12-18", "2026-12-19"]),
    carregarDia: (d) => Promise.resolve(criarDiaBuffer(d, true)),
    removerDatas: (ds) => {
      removidas.push(...ds);
      return Promise.resolve();
    },
    publicadorR2: r2,
    guardaOrcamento: new GuardaOrcamentoExecucao(),
    saude: saude08,
    relatorSentry: sentry,
    dsnSentry: "https://pub@o1.ingest.sentry.io/1",
  });

  // 2026-12-17 já arquivado é purgado sem regravar no R2; 2026-12-18 é arquivado; 2026-12-19 ainda é o dia atual
  assertEquals(res08.datasArquivadas, ["2026-12-18"]);
  assertEquals(res08.ultimaDataArquivadaUtc, "2026-12-18");
  assertEquals(removidas.sort(), ["2026-12-17", "2026-12-18"]);
  assertEquals(r2.publicacoes.length, 2);
  const obs = await descomprimirJsonGzip<{ versao_schema: number; pardig_completo: boolean }>(
    r2.obterObjeto(
      "aresta-clima-historico",
      "v1/observacoes/ano=2026/mes=12/dia=18/observacoes_2026-12-18.json.gz",
    )!.corpo,
  );
  assertEquals(obs.versao_schema, 1);
  assertEquals(obs.pardig_completo, true);

  // Cenário 2: 10:00 UTC sem PARDIG 23:45Z -> aguarda sem fechar; antes das 08:00 UTC e orçamento estourado também aguardam
  const r2Espera = new PublicadorR2Fake();
  const resEspera = await arquivarDiasPendentesDataLakeR2({
    agora: new Date("2026-12-19T10:00:00.000Z"),
    bucketHistorico: "aresta-clima-historico",
    ultimaDataArquivadaUtc: null,
    ultimoQuadroPardigUtc: "2026-12-18T21:00:00.000Z",
    listarDatasPendentes: () => Promise.resolve(["2026-12-18"]),
    carregarDia: (d) => Promise.resolve(criarDiaBuffer(d, false)),
    removerDatas: () => Promise.resolve(),
    publicadorR2: r2Espera,
    guardaOrcamento: new GuardaOrcamentoExecucao(),
    saude: new RegistroSaudeFontes(),
  });
  assertEquals(resEspera.datasArquivadas, []);
  assertEquals(r2Espera.publicacoes.length, 0);

  const resCedo = await arquivarDiasPendentesDataLakeR2({
    agora: new Date("2026-12-19T07:53:00.000Z"),
    bucketHistorico: "aresta-clima-historico",
    ultimaDataArquivadaUtc: null,
    ultimoQuadroPardigUtc: null,
    listarDatasPendentes: () => Promise.resolve(["2026-12-18"]),
    carregarDia: () => Promise.resolve(null),
    removerDatas: () => Promise.resolve(),
    publicadorR2: r2Espera,
    guardaOrcamento: new GuardaOrcamentoExecucao(),
  });
  assertEquals(resCedo.datasArquivadas, []);

  const resDiaNulo = await arquivarDiasPendentesDataLakeR2({
    agora: new Date("2026-12-19T08:05:00.000Z"),
    bucketHistorico: "aresta-clima-historico",
    ultimaDataArquivadaUtc: null,
    ultimoQuadroPardigUtc: null,
    listarDatasPendentes: () => Promise.resolve(["2026-12-18"]),
    carregarDia: () => Promise.resolve(null),
    removerDatas: () => Promise.resolve(),
    publicadorR2: r2Espera,
    guardaOrcamento: new GuardaOrcamentoExecucao(),
  });
  assertEquals(resDiaNulo.datasArquivadas, []);

  const resSemOrcamento = await arquivarDiasPendentesDataLakeR2({
    agora: new Date("2026-12-19T08:05:00.000Z"),
    bucketHistorico: "aresta-clima-historico",
    ultimaDataArquivadaUtc: null,
    ultimoQuadroPardigUtc: null,
    listarDatasPendentes: () => Promise.resolve(["2026-12-18"]),
    carregarDia: (d) => Promise.resolve(criarDiaBuffer(d, true)),
    removerDatas: () => Promise.resolve(),
    publicadorR2: r2Espera,
    guardaOrcamento: new GuardaOrcamentoExecucao({ limiteWallClockMs: 0 }),
  });
  assertEquals(resSemOrcamento.datasArquivadas, []);

  // Cenário 3: 12:03 UTC sem PARDIG 23:45Z -> fecha forçado com pardig_completo=false e avança ultimoQuadroPardigUtc >= 23:45Z
  const r2Forcado = new PublicadorR2Fake();
  const agora12 = new Date("2026-12-19T12:03:00.000Z");
  const saude12 = new RegistroSaudeFontes(() => agora12);
  const resForcado = await arquivarDiasPendentesDataLakeR2({
    agora: agora12,
    bucketHistorico: "aresta-clima-historico",
    ultimaDataArquivadaUtc: null,
    ultimoQuadroPardigUtc: "2026-12-18T21:00:00.000Z",
    listarDatasPendentes: () => Promise.resolve(["2026-12-18"]),
    carregarDia: (d) => Promise.resolve(criarDiaBuffer(d, false)),
    removerDatas: () => Promise.resolve(),
    publicadorR2: r2Forcado,
    guardaOrcamento: new GuardaOrcamentoExecucao(),
    saude: saude12,
  });
  assertEquals(resForcado.datasArquivadas, ["2026-12-18"]);
  assertEquals(resForcado.ultimoQuadroPardigUtc, "2026-12-18T23:45:00.000Z");
  assertEquals(saude12.paraJson().pardig.status, "parcial");
  const obsForcado = await descomprimirJsonGzip<{ pardig_completo: boolean }>(
    r2Forcado.obterObjeto(
      "aresta-clima-historico",
      "v1/observacoes/ano=2026/mes=12/dia=18/observacoes_2026-12-18.json.gz",
    )!.corpo,
  );
  assertEquals(obsForcado.pardig_completo, false);
});

Deno.test("arquivador_datalake_r2: não purga quando R2 falha e purga excedente > 7 dias sem carregar payloads em RAM com erro crítico no Sentry", async () => {
  const r2 = new PublicadorR2Fake();
  r2.falharNaChave(
    "v1/observacoes/ano=2026/mes=12/dia=12/observacoes_2026-12-12.json.gz",
    "R2 HTTP 503",
  );
  const sentry = new RelatorSentryFake();
  const datasCarregadas: string[] = [];
  const datasRemovidas: string[] = [];
  const agora = new Date("2026-12-19T13:00:00.000Z");
  const saude = new RegistroSaudeFontes(() => agora);

  // 9 dias anteriores pendentes (10..18) -> 10 e 11 excedem o teto de 7 dias e devem ser purgados ANTES de carregar payloads!
  const pendentes = [
    "2026-12-10",
    "2026-12-11",
    "2026-12-12",
    "2026-12-13",
    "2026-12-14",
    "2026-12-15",
    "2026-12-16",
    "2026-12-17",
    "2026-12-18",
  ];

  const res = await arquivarDiasPendentesDataLakeR2({
    agora,
    bucketHistorico: "aresta-clima-historico",
    ultimaDataArquivadaUtc: null,
    ultimoQuadroPardigUtc: "2026-12-18T23:45:00.000Z",
    listarDatasPendentes: () => Promise.resolve(pendentes),
    carregarDia: (d) => {
      datasCarregadas.push(d);
      return Promise.resolve(criarDiaBuffer(d, true));
    },
    removerDatas: (ds) => {
      datasRemovidas.push(...ds);
      return Promise.resolve();
    },
    publicadorR2: r2,
    guardaOrcamento: new GuardaOrcamentoExecucao(),
    saude,
    relatorSentry: sentry,
    dsnSentry: "https://pub@o1.ingest.sentry.io/1",
  });

  // 10 e 11 nunca foram carregados em RAM, foram purgados e alertaram Sentry como erro crítico
  assert(!datasCarregadas.includes("2026-12-10"));
  assert(!datasCarregadas.includes("2026-12-11"));
  assertEquals(res.datasDescartadasPorTeto7Dias, ["2026-12-10", "2026-12-11"]);
  assert(datasRemovidas.includes("2026-12-10"));
  assert(datasRemovidas.includes("2026-12-11"));
  // 12 falhou no upload de observacoes -> NÃO foi purgado!
  assert(!datasRemovidas.includes("2026-12-12"));
  assertEquals(saude.paraJson().arquivamento_r2_historico.status, "falha");
  assert(sentry.eventos.some((e) => e.nivel === "error" && e.mensagem.includes("7 dias")));
});
