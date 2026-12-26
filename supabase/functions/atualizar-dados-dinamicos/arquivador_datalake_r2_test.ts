// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import type {
  AlertaInmetHistoricoR2,
  CatalogoPontosDiaR2,
  MicroArquivoAvisosInmetR2,
  MicroArquivoPardigR2,
  MicroArquivoPrevisaoR2,
  MicroArquivoRadarCalibracaoR2,
  MicroArquivoTempoRealR2,
  PontoCatalogoDiaR2,
  SerieCelulaPrevisaoR2,
  SnapshotCadastroCemadenR2,
} from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import { RelatorSentryFake } from "../compartilhado/relator_sentry_fake.ts";
import {
  calcularHashAvisosInmetV2,
  calcularHashPontosCatalogoV2,
  chaveCatalogoPontosV2,
  chaveMicroArquivoAvisosInmetV2,
  chaveMicroArquivoPardigV2,
  chaveMicroArquivoPrevisaoV2,
  chaveMicroArquivoRadarCalibracaoV2,
  chaveMicroArquivoTempoRealV2,
  chaveSnapshotCadastroCemadenV2,
  formatarCarimboIsoCompacto,
  formatarCarimboIsoSemSegundos,
  montarSnapshotCemadenNacionalV2,
  particaoDataUtc,
  publicarCatalogoPontosV2,
  publicarMicroArquivoAvisosInmetV2,
  publicarMicroArquivoPardigV2,
  publicarMicroArquivoPrevisaoV2,
  publicarMicroArquivoRadarCalibracaoV2,
  publicarMicroArquivoTempoRealV2,
  publicarSnapshotCadastroCemadenV2,
  VERSAO_SCHEMA_DATALAKE_R2,
} from "./arquivador_datalake_r2.ts";
import { PublicadorR2Fake } from "./publicador_r2_fake.ts";

async function descomprimirJsonGzip<T>(bytes: Uint8Array): Promise<T> {
  const buf = await new Response(
    new Blob([new Uint8Array(bytes)])
      .stream()
      .pipeThrough(new DecompressionStream("gzip")),
  ).arrayBuffer();
  return JSON.parse(new TextDecoder().decode(buf)) as T;
}

Deno.test("arquivador_datalake_r2: gera todas as chaves v2 sem colisão (WeatherNext por rodada, abertos por coletadoEm, PARDIG sem segundos) e rejeita datas inválidas", () => {
  assertEquals(VERSAO_SCHEMA_DATALAKE_R2, 2);
  assertEquals(particaoDataUtc("2026-12-26"), "ano=2026/mes=12/dia=26");
  assertThrows(() => particaoDataUtc("26/12/2026"));
  assertThrows(() => formatarCarimboIsoCompacto("data-invalida"));
  assertEquals(
    formatarCarimboIsoSemSegundos("2026-12-26T15:30:00.000Z"),
    "20261226T1530Z",
  );

  // Duas rodadas WeatherNext 3 coletadas no MESMO tick geram chaves distintas (derivadas de rodadaModeloUtc)
  const wn06 = chaveMicroArquivoPrevisaoV2({
    escopo: "publico",
    fonteId: "weathernext_3",
    rodadaModeloUtc: "2026-12-26T06:00:00Z",
    coletadoEm: "2026-12-26T14:23:00.000Z",
  });
  const wn07 = chaveMicroArquivoPrevisaoV2({
    escopo: "calibracao",
    fonteId: "weathernext_3",
    rodadaModeloUtc: "2026-12-26T07:00:00Z",
    coletadoEm: "2026-12-26T14:23:00.000Z",
  });
  assertEquals(
    wn06.chave,
    "v2/previsoes/ano=2026/mes=12/dia=26/weathernext_3_20261226T060000Z.json.gz",
  );
  assertEquals(
    wn07.chave,
    "v2/calibracao/previsoes/ano=2026/mes=12/dia=26/weathernext_3_20261226T070000Z.json.gz",
  );
  assertThrows(() =>
    chaveMicroArquivoPrevisaoV2({
      escopo: "publico",
      fonteId: "weathernext_3",
      rodadaModeloUtc: "",
      coletadoEm: "2026-12-26T14:23:00.000Z",
    })
  );

  // Modelos abertos: carimbo vem de coletadoEm; data_utc vem de rodadaModeloUtc quando presente (ex.: met_norway na virada do dia)
  const metVirada = chaveMicroArquivoPrevisaoV2({
    escopo: "publico",
    fonteId: "met_norway",
    rodadaModeloUtc: "2026-12-25T23:50:00Z",
    coletadoEm: "2026-12-26T00:03:00.000Z",
  });
  assertEquals(metVirada.dataUtc, "2026-12-25");
  assertEquals(
    metVirada.chave,
    "v2/previsoes/ano=2026/mes=12/dia=25/met_norway_20261226T000300Z.json.gz",
  );

  const gfs = chaveMicroArquivoPrevisaoV2({
    escopo: "calibracao",
    fonteId: "open_meteo_gfs",
    rodadaModeloUtc: "",
    coletadoEm: "2026-12-26T06:03:00.000Z",
  });
  assertEquals(
    gfs.chave,
    "v2/calibracao/previsoes/ano=2026/mes=12/dia=26/open_meteo_gfs_20261226T060300Z.json.gz",
  );

  // Observações, PARDIG (sem segundos), avisos, cadastro e catálogos
  assertEquals(
    chaveMicroArquivoTempoRealV2("2026-12-26T12:13:00.000Z").chave,
    "v2/observacoes/tempo_real/ano=2026/mes=12/dia=26/tempo_real_20261226T121300Z.json.gz",
  );
  assertEquals(
    chaveMicroArquivoRadarCalibracaoV2("2026-12-26T12:13:00.000Z").chave,
    "v2/calibracao/observacoes/tempo_real/ano=2026/mes=12/dia=26/radar_20261226T121300Z.json.gz",
  );
  assertEquals(
    chaveMicroArquivoPardigV2({
      escopo: "publico",
      quadroUtc: "2026-12-26T06:15:00.000Z",
    }).chave,
    "v2/observacoes/pardig/ano=2026/mes=12/dia=26/pardig_20261226T0615Z.json.gz",
  );
  assertEquals(
    chaveMicroArquivoPardigV2({
      escopo: "calibracao",
      quadroUtc: "2026-12-26T06:15:00.000Z",
    }).chave,
    "v2/calibracao/observacoes/pardig/ano=2026/mes=12/dia=26/pardig_20261226T0615Z.json.gz",
  );
  assertEquals(
    chaveMicroArquivoAvisosInmetV2("2026-12-26T12:13:00.000Z").chave,
    "v2/observacoes/inmet_avisos/ano=2026/mes=12/dia=26/avisos_20261226T121300Z.json.gz",
  );
  assertEquals(
    chaveSnapshotCadastroCemadenV2("2026-12-26"),
    "v2/observacoes/cemaden_cadastro/ano=2026/mes=12/dia=26/cadastro_2026-12-26.json.gz",
  );
  assertEquals(
    chaveCatalogoPontosV2({ escopo: "publico", dataUtc: "2026-12-26" }),
    "v2/catalogo/ano=2026/mes=12/dia=26/catalogo_picos_2026-12-26.json.gz",
  );
  assertEquals(
    chaveCatalogoPontosV2({ escopo: "calibracao", dataUtc: "2026-12-26" }),
    "v2/calibracao/catalogo/ano=2026/mes=12/dia=26/catalogo_calibracao_2026-12-26.json.gz",
  );
});

Deno.test("arquivador_datalake_r2: monta snapshot CEMADEN colunar com 9 acumulados e calcula hashes estáveis excluindo timestamps voláteis", async () => {
  const snap = montarSnapshotCemadenNacionalV2(
    [
      {
        idEstacao: 4002,
        uf: "SP",
        cidade: "SAO PAULO",
        nomeEstacao: "Sul",
        latitude: -23.5,
        longitude: -46.6,
        mmHoraAoVivo: 0,
        acumulado1hMm: 0,
        acumulado24hMm: null,
        idadeMinutos: Number.NaN,
        leituraEm: "",
      },
      {
        idEstacao: 3064,
        uf: "MG",
        cidade: "BH",
        nomeEstacao: "Pampulha",
        latitude: -19.85,
        longitude: -43.97,
        mmHoraAoVivo: 2.4,
        ultimos10mMm: 0.4,
        acumulado1hMm: 1.2,
        acumulado1hBrutoMm: 1.2,
        acumulado3hMm: 3.0,
        acumulado6hMm: 5.5,
        acumulado12hMm: 8.0,
        acumulado24hMm: 12.4,
        acumulado48hMm: 20.0,
        acumulado72hMm: 25.0,
        acumulado96hMm: null,
        idadeMinutos: 5.2,
        leituraEm: "2026-12-26T12:00:00.000Z",
      },
    ],
    ["sp", "MG", "mg", "invalida"],
  );

  assertEquals(snap.idestacao, [3064, 4002]);
  assertEquals(snap.mm_10m, [0.4, null]);
  assertEquals(snap.acc_1h, [1.2, null]);
  assertEquals(snap.acc_3h, [3.0, null]);
  assertEquals(snap.acc_6h, [5.5, null]);
  assertEquals(snap.acc_12h, [8.0, null]);
  assertEquals(snap.acc_24h, [12.4, null]);
  assertEquals(snap.acc_48h, [20.0, null]);
  assertEquals(snap.acc_72h, [25.0, null]);
  assertEquals(snap.acc_96h, [null, null]);
  assertEquals(snap.idade_min, [5.2, null]);
  assertEquals(snap.leitura_em, ["2026-12-26T12:00:00.000Z", null]);
  assertEquals(snap.ufs_falhas, ["MG", "SP"]);

  // Hash de avisos INMET independe de coletado_em e de ordem dos alertas/picos
  const a1: AlertaInmetHistoricoR2 = {
    id_aviso: "100",
    nivel: "PERIGO",
    evento: "Chuva",
    inicio_utc: "2026-12-26T10:00:00Z",
    fim_utc: "2026-12-26T22:00:00Z",
    descricao: "Forte",
    riscos: ["Alagamento"],
    picos_afetados: ["br_rj_urca", "br_mg_cipo"],
    coletado_em: "2026-12-26T12:00:00Z",
  };
  const a1OutroInstante: AlertaInmetHistoricoR2 = {
    ...a1,
    picos_afetados: ["br_mg_cipo", "br_rj_urca"],
    coletado_em: "2026-12-26T18:00:00Z",
  };
  assertEquals(
    await calcularHashAvisosInmetV2([a1]),
    await calcularHashAvisosInmetV2([a1OutroInstante]),
  );

  // Hash de catálogo independe da ordem de pontos e das chaves de celulas_por_fonte
  const pA: PontoCatalogoDiaR2 = {
    id: "br_mg_cipo",
    tipo: "pico_publico",
    latitude: -19.34,
    longitude: -43.62,
    altitude_m: 1120,
    celulas_por_fonte: {
      open_meteo_gfs: "g0.25:-19.250,-43.500",
      met_norway: "g0.09:-19.350,-43.650",
    },
  };
  const pB: PontoCatalogoDiaR2 = {
    ...pA,
    celulas_por_fonte: {
      met_norway: "g0.09:-19.350,-43.650",
      open_meteo_gfs: "g0.25:-19.250,-43.500",
    },
  };
  assertEquals(
    await calcularHashPontosCatalogoV2([pA]),
    await calcularHashPontosCatalogoV2([pB]),
  );
});

Deno.test("arquivador_datalake_r2: grava e comprime todos os micro-arquivos v2 no R2 e reporta Fail-Fast ao Sentry em falha de upload", async () => {
  const r2 = new PublicadorR2Fake();
  const sentry = new RelatorSentryFake();
  const ctx = {
    bucketHistorico: "aresta-clima-historico",
    publicadorR2: r2,
    relatorSentry: sentry,
    dsnSentry: "https://pub@o1.ingest.sentry.io/1",
  };

  const serie: SerieCelulaPrevisaoR2 = {
    fonte_id: "open_meteo_gfs",
    nome_fonte: "NOAA GFS Seamless",
    coletado_em: "2026-12-26T12:03:00.000Z",
    rodada_modelo_utc: "",
    inicio_utc: "2026-12-26T12:00:00Z",
    passo_horas: 1,
    horizonte_horas: 2,
    resolucao_nativa_horas: 1,
    latitude_celula: -19.25,
    longitude_celula: -43.5,
    altitude_modelo_m: 1050,
    temp_c: [24.0, 25.0],
  };

  const pubPrev = await publicarMicroArquivoPrevisaoV2(ctx, {
    escopo: "publico",
    fonteId: "open_meteo_gfs",
    gradeGraus: 0.25,
    coletadoEm: "2026-12-26T12:03:00.000Z",
    rodadaModeloUtc: "",
    previsoesPorCelula: { "g0.25:-19.250,-43.500": serie },
  });
  const objPrev = r2.obterObjeto("aresta-clima-historico", pubPrev.chave)!;
  assertEquals(objPrev.contentType, "application/gzip");
  assertEquals(objPrev.contentEncoding, undefined);
  const decPrev = await descomprimirJsonGzip<MicroArquivoPrevisaoR2>(
    objPrev.corpo,
  );
  assertEquals(decPrev.versao_schema, 2);
  assertEquals(decPrev.escopo, "publico");
  assertEquals(
    decPrev.previsoes_por_celula["g0.25:-19.250,-43.500"].altitude_modelo_m,
    1050,
  );

  const pubTr = await publicarMicroArquivoTempoRealV2(ctx, {
    coletadoEm: "2026-12-26T12:03:00.000Z",
    cemadenNacional: montarSnapshotCemadenNacionalV2([], []),
    radarPorPico: {
      br_mg_cipo: { coberto: true, baixa_altitude: true, taxa_mm_h: 0 },
    },
    bolhasIncendioResumo: null,
  });
  const decTr = await descomprimirJsonGzip<MicroArquivoTempoRealR2>(
    r2.obterObjeto("aresta-clima-historico", pubTr.chave)!.corpo,
  );
  assertEquals(decTr.bolhas_incendio_resumo, null);

  const pubRadCal = await publicarMicroArquivoRadarCalibracaoV2(ctx, {
    coletadoEm: "2026-12-26T12:03:00.000Z",
    radarPorPonto: {
      cal_cemaden_bh: { coberto: true, baixa_altitude: false, taxa_mm_h: 1.5 },
    },
  });
  const decRadCal = await descomprimirJsonGzip<MicroArquivoRadarCalibracaoR2>(
    r2.obterObjeto("aresta-clima-historico", pubRadCal.chave)!.corpo,
  );
  assertEquals(decRadCal.radar_por_ponto.cal_cemaden_bh.taxa_mm_h, 1.5);

  const pubPardig = await publicarMicroArquivoPardigV2(ctx, {
    escopo: "calibracao",
    quadroUtc: "2026-12-26T06:15:00.000Z",
    coletadoEm: "2026-12-26T12:03:00.000Z",
    precipitacaoMmPorPonto: { cal_cemaden_bh: 2.5 },
  });
  const decPardig = await descomprimirJsonGzip<MicroArquivoPardigR2>(
    r2.obterObjeto("aresta-clima-historico", pubPardig.chave)!.corpo,
  );
  assertEquals(decPardig.escopo, "calibracao");
  assertEquals(decPardig.precipitacao_mm_por_ponto.cal_cemaden_bh, 2.5);

  const pubAvisos = await publicarMicroArquivoAvisosInmetV2(ctx, {
    coletadoEm: "2026-12-26T12:03:00.000Z",
    hashAvisos: "a".repeat(64),
    alertas: [],
  });
  const decAvisos = await descomprimirJsonGzip<MicroArquivoAvisosInmetR2>(
    r2.obterObjeto("aresta-clima-historico", pubAvisos.chave)!.corpo,
  );
  assertEquals(decAvisos.hash_avisos, "a".repeat(64));

  const pubCad = await publicarSnapshotCadastroCemadenV2(ctx, {
    dataUtc: "2026-12-26",
    coletadoEm: "2026-12-26T12:03:00.000Z",
    estacoes: [
      {
        idestacao: 3064,
        codestacao: "310620001A",
        nomeestacao: "Pampulha",
        uf: "MG",
        cidade: "BELO HORIZONTE",
        latitude: -19.85,
        longitude: -43.97,
        idtipoestacao: 1,
        tipoestacao: "Pluviométrica",
        status: 0,
      },
    ],
  });
  const decCad = await descomprimirJsonGzip<SnapshotCadastroCemadenR2>(
    r2.obterObjeto("aresta-clima-historico", pubCad.chave)!.corpo,
  );
  assertEquals(decCad.total_estacoes, 1);

  const pubCat = await publicarCatalogoPontosV2(ctx, {
    escopo: "calibracao",
    dataUtc: "2026-12-26",
    geradoEm: "2026-12-26T12:03:00.000Z",
    pontos: [
      {
        id: "cal_cemaden_bh",
        tipo: "estacao_cemaden",
        rotulo: "BH",
        uf: "MG",
        latitude: -19.85,
        longitude: -43.97,
        altitude_m: 850,
        estacao_cemaden_id: 3064,
        estacao_inmet_codigo: null,
        celulas_por_fonte: { open_meteo_gfs: "g0.25:-19.750,-44.000" },
        escopo_por_fonte: { open_meteo_gfs: "calibracao" },
      },
    ],
  });
  const decCat = await descomprimirJsonGzip<CatalogoPontosDiaR2>(
    r2.obterObjeto("aresta-clima-historico", pubCat.chave)!.corpo,
  );
  assertEquals(decCat.escopo, "calibracao");
  assertEquals(decCat.pontos.length, 1);

  // Falha no R2 reporta ao Sentry e propaga erro (Fail-Fast)
  const chaveFalha = chaveMicroArquivoTempoRealV2("2026-12-26T12:23:00.000Z").chave;
  r2.falharNaChave(chaveFalha, "R2 HTTP 503");
  await assertRejects(
    () =>
      publicarMicroArquivoTempoRealV2(ctx, {
        coletadoEm: "2026-12-26T12:23:00.000Z",
        cemadenNacional: montarSnapshotCemadenNacionalV2([], []),
        radarPorPico: {},
        bolhasIncendioResumo: null,
      }),
    Error,
    "R2 HTTP 503",
  );
  assert(
    sentry.eventos.some((e) =>
      e.fingerprint?.[0] === "datalake-r2-v2-falha-upload"
    ),
  );
});
