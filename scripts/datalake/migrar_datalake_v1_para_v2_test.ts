// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertRejects } from "@std/assert";
import http from "node:http";
import type {
  ArquivoDiarioObservacoesR2,
  ArquivoDiarioPrevisoesR2,
  CatalogoPontosDiaR2,
  MicroArquivoAvisosInmetR2,
  MicroArquivoPrevisaoR2,
  MicroArquivoTempoRealR2,
} from "../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import { comprimirJsonGzip } from "../../supabase/functions/atualizar-dados-dinamicos/arquivador_datalake_r2.ts";
import { RelatorSentryFake } from "../../supabase/functions/compartilhado/relator_sentry_fake.ts";
import { ClienteGoogleDriveFake } from "./cliente_google_drive_fake.ts";
import { ClienteR2DataLakeFake } from "./cliente_r2_s3_datalake_fake.ts";
import {
  executarCliMigrarV1ParaV2,
  lerBufferPostgresResidualSupabase,
  migrarDataLakeV1ParaV2,
  SERVICO_SENTRY_MIGRAR_V1_V2,
} from "./migrar_datalake_v1_para_v2.ts";

const BUCKET = "aresta-clima-historico";

async function descomprimirGzipJson<T>(bytes: Uint8Array): Promise<T> {
  const buf = await new Response(
    new Blob([new Uint8Array(bytes)]).stream().pipeThrough(
      new DecompressionStream("gzip"),
    ),
  ).arrayBuffer();
  return JSON.parse(new TextDecoder().decode(buf)) as T;
}

Deno.test("migrar_datalake_v1_para_v2 (E2E): backup Drive verificado, transbordo 18Z->dia anterior, preservação de v2 nativo, agrupamento alertas 1s, buffer Postgres opcional e corte limpo v1", async () => {
  const r2 = new ClienteR2DataLakeFake();
  const drive = new ClienteGoogleDriveFake();
  const sentry = new RelatorSentryFake();
  const raiz = await drive.criarPastaRaiz("aresta-clima-historico");

  // 1. Arquivo v1 de previsões do dia 2026-12-20 com:
  //    - 2 picos na mesma célula 0.09° (redução determinística)
  //    - Rodada met_norway coletada às 01:03Z de dia 20 com rodada_modelo_utc de 18Z do dia 19 (transbordo para dia=19!)
  //    - Rodada open_meteo_gfs que colide com um arquivo v2 NATIVO da Fatia 1 (DEVE preservar o nativo!)
  const prevV1Dia20: ArquivoDiarioPrevisoesR2 = {
    versao_schema: 1,
    data_utc: "2026-12-20",
    gerado_em: "2026-12-21T08:00:00.000Z",
    picos_coordenadas: [
      { pico_id: "br_mg_b", latitude: -19.29, longitude: -43.56, altitude_m: 1200 },
      { pico_id: "br_mg_a", latitude: -19.30, longitude: -43.55, altitude_m: 1100 },
    ],
    rodadas: [
      {
        coletado_em: "2026-12-20T01:03:00.000Z",
        fonte_id: "met_norway",
        previsoes_por_pico: {
          br_mg_a: {
            fonte_id: "met_norway",
            nome_fonte: "MET Norway Locationforecast",
            coletado_em: "2026-12-20T01:03:00.000Z",
            rodada_modelo_utc: "2026-12-19T18:00:00Z",
            inicio_utc: "2026-12-20T01:00:00Z",
            passo_horas: 1,
            horizonte_horas: 2,
            resolucao_nativa_horas: 1,
            temp_c: [20.0, 21.0],
          },
          br_mg_b: {
            fonte_id: "met_norway",
            nome_fonte: "MET Norway Locationforecast",
            coletado_em: "2026-12-20T01:03:00.000Z",
            rodada_modelo_utc: "2026-12-19T18:00:00Z",
            inicio_utc: "2026-12-20T01:00:00Z",
            passo_horas: 1,
            horizonte_horas: 3, // maior horizonte vence
            resolucao_nativa_horas: 1,
            temp_c: [19.0, 20.0, 21.0],
          },
        },
      },
      {
        coletado_em: "2026-12-20T06:03:00.000Z",
        fonte_id: "open_meteo_gfs",
        previsoes_por_pico: {
          br_mg_a: {
            fonte_id: "open_meteo_gfs",
            nome_fonte: "NOAA GFS Seamless",
            coletado_em: "2026-12-20T06:03:00.000Z",
            rodada_modelo_utc: "",
            inicio_utc: "2026-12-20T06:00:00Z",
            passo_horas: 1,
            horizonte_horas: 1,
            resolucao_nativa_horas: 1,
            temp_c: [11.1],
          },
        },
      },
    ],
  };

  // Arquivo v2 NATIVO da Fatia 1 já gravado na chave do GFS -> NÃO pode ser sobrescrito!
  const chaveGfsNativo =
    "v2/previsoes/ano=2026/mes=12/dia=20/open_meteo_gfs_20261220T060300Z.json.gz";
  const gfsNativo: MicroArquivoPrevisaoR2 = {
    versao_schema: 2,
    data_utc: "2026-12-20",
    coletado_em: "2026-12-20T06:03:00.000Z",
    fonte_id: "open_meteo_gfs",
    grade_graus: 0.125,
    escopo: "publico",
    previsoes_por_celula: {
      "g0.125:-19.250,-43.500": {
        fonte_id: "open_meteo_gfs",
        nome_fonte: "NOAA GFS Seamless",
        coletado_em: "2026-12-20T06:03:00.000Z",
        rodada_modelo_utc: "",
        inicio_utc: "2026-12-20T06:00:00Z",
        passo_horas: 1,
        horizonte_horas: 1,
        resolucao_nativa_horas: 1,
        latitude_celula: -19.25,
        longitude_celula: -43.5,
        altitude_modelo_m: 1050, // preservado!
        temp_c: [25.5],
      },
    },
  };
  await r2.publicarObjeto({
    bucket: BUCKET,
    chave: chaveGfsNativo,
    corpo: await comprimirJsonGzip(gfsNativo),
    contentType: "application/gzip",
  });

  // 2. Arquivo v1 de observações (dia parcial 2026-12-21, sem arquivo de previsões!)
  //    com 2 alertas diferindo apenas em milissegundos (agrupados na mesma chave v2 sem colisão!)
  const obsV1Dia21: ArquivoDiarioObservacoesR2 = {
    versao_schema: 1,
    data_utc: "2026-12-21",
    gerado_em: "2026-12-22T08:00:00.000Z",
    pardig_completo: true,
    picos_coordenadas: [
      { pico_id: "br_mg_a", latitude: -19.30, longitude: -43.55, altitude_m: 1100 },
    ],
    ticks_tempo_real: [
      {
        coletado_em: "2026-12-21T10:03:00.000Z",
        cemaden_por_pico: {
          br_mg_a: {
            status: "medido",
            mm_10m: 0.4,
            acc_1h: 1.2,
            acc_24h: 10.0,
            idade_min: 5,
            estacao_id: 3064,
            leitura_em: "2026-12-21T09:58:00.000Z",
          },
          br_mg_sem_estacao: {
            status: "sem_pluviometro",
            mm_10m: null,
            acc_1h: null,
            acc_24h: null,
            idade_min: null,
            estacao_id: null,
            leitura_em: null,
          },
        },
        radar_por_pico: {
          br_mg_a: { coberto: true, baixa_altitude: false, taxa_mm_h: 2.0 },
        },
      },
    ],
    quadros_pardig: [
      {
        quadro_utc: "2026-12-21T09:15:00.000Z",
        coletado_em: "2026-12-21T10:03:00.000Z",
        precipitacao_mm_por_pico: { br_mg_a: 0.8 },
      },
    ],
    alertas_inmet: [
      {
        id_aviso: "101",
        nivel: "PERIGO",
        evento: "Chuva",
        inicio_utc: "2026-12-21T08:00:00Z",
        fim_utc: "2026-12-21T20:00:00Z",
        picos_afetados: ["br_mg_a"],
        coletado_em: "2026-12-21T10:03:00.100Z",
      },
      {
        id_aviso: "102",
        nivel: "PERIGO_POTENCIAL",
        evento: "Vento",
        inicio_utc: "2026-12-21T08:00:00Z",
        fim_utc: "2026-12-21T20:00:00Z",
        picos_afetados: ["br_mg_a"],
        coletado_em: "2026-12-21T10:03:00.900Z",
      },
    ],
  };

  const chV1Prev20 = "v1/previsoes/ano=2026/mes=12/dia=20/previsoes_2026-12-20.json.gz";
  const chV1Obs21 = "v1/observacoes/ano=2026/mes=12/dia=21/observacoes_2026-12-21.json.gz";
  await r2.publicarObjeto({
    bucket: BUCKET,
    chave: chV1Prev20,
    corpo: await comprimirJsonGzip(prevV1Dia20),
    contentType: "application/gzip",
  });
  await r2.publicarObjeto({
    bucket: BUCKET,
    chave: chV1Obs21,
    corpo: await comprimirJsonGzip(obsV1Dia21),
    contentType: "application/gzip",
  });

  // 3. Dry-run não modifica R2 nem sobe para Drive
  const resDry = await migrarDataLakeV1ParaV2({
    clienteR2: r2,
    clienteDrive: drive,
    bucketHistorico: BUCKET,
    pastaRaizDriveId: raiz.id,
    dryRun: true,
    agora: new Date("2026-12-26T10:00:00.000Z"),
  });
  assertEquals(resDry.dryRun, true);
  assertEquals(drive.uploadsExecutados, 0);
  assertEquals(r2.chavesRemovidas.length, 0);

  // 4. Execução real com drenagem opcional de linha residual do buffer Postgres (dia 2026-12-22)
  const res = await migrarDataLakeV1ParaV2({
    clienteR2: r2,
    clienteDrive: drive,
    bucketHistorico: BUCKET,
    pastaRaizDriveId: raiz.id,
    agora: new Date("2026-12-26T10:00:00.000Z"),
    lerLinhasBufferPostgres: () =>
      Promise.resolve([
        // Sobreposição legítima com dia 2026-12-20 e 2026-12-21: mescla células, estações, PARDIG e deduplica id_aviso!
        {
          data_utc: "2026-12-20",
          picos_coordenadas: [
            { pico_id: "br_mg_c", latitude: -22.95, longitude: -43.20, altitude_m: 800 },
          ],
          rodadas: [{
            coletado_em: "2026-12-20T01:03:00.000Z",
            fonte_id: "met_norway",
            previsoes_por_pico: {
              br_mg_c: {
                fonte_id: "met_norway",
                nome_fonte: "MET Norway Locationforecast",
                coletado_em: "2026-12-20T01:03:00.000Z",
                rodada_modelo_utc: "2026-12-19T18:00:00Z",
                inicio_utc: "2026-12-20T01:00:00Z",
                passo_horas: 1,
                horizonte_horas: 2,
                resolucao_nativa_horas: 1,
                temp_c: [28.0, 29.0],
              },
              br_mg_b: {
                fonte_id: "met_norway",
                nome_fonte: "MET Norway Locationforecast",
                coletado_em: "2026-12-20T01:04:00.000Z", // mesmo horizonte=3, coletado_em mais recente vence no desempate
                rodada_modelo_utc: "2026-12-19T18:00:00Z",
                inicio_utc: "2026-12-20T01:00:00Z",
                passo_horas: 1,
                horizonte_horas: 3,
                resolucao_nativa_horas: 1,
                temp_c: [19.5, 20.5, 21.5],
              },
            },
          }],
          ticks_tempo_real: [],
          quadros_pardig: [],
          alertas_inmet: [],
        },
        {
          data_utc: "2026-12-21",
          picos_coordenadas: [
            { pico_id: "br_mg_c", latitude: -22.95, longitude: -43.20, altitude_m: 800 },
          ],
          rodadas: [],
          ticks_tempo_real: [{
            coletado_em: "2026-12-21T10:03:00.000Z",
            cemaden_por_pico: {
              br_mg_c: {
                status: "medido",
                mm_10m: 0.1,
                acc_1h: 0.2,
                acc_24h: 1.0,
                idade_min: 3,
                estacao_id: 9001,
                leitura_em: "2026-12-21T10:00:00.000Z",
              },
            },
            radar_por_pico: {
              br_mg_c: { coberto: true, baixa_altitude: false, taxa_mm_h: 0.5 },
            },
          }],
          quadros_pardig: [{
            quadro_utc: "2026-12-21T09:15:00.000Z",
            coletado_em: "2026-12-21T10:03:00.000Z",
            precipitacao_mm_por_pico: { br_mg_c: 0.2 },
          }],
          alertas_inmet: [{
            // Mesmo id_aviso "101" presente no R2 -> deduplicado sem gravar duplicata, unindo picos_afetados!
            id_aviso: "101",
            nivel: "PERIGO",
            evento: "Chuva",
            inicio_utc: "2026-12-21T08:00:00Z",
            fim_utc: "2026-12-21T20:00:00Z",
            picos_afetados: ["br_mg_c"],
            coletado_em: "2026-12-21T10:03:00.500Z",
          }],
        },
        {
          data_utc: "2026-12-22",
          picos_coordenadas: [
            { pico_id: "br_mg_a", latitude: -19.30, longitude: -43.55, altitude_m: 1100 },
          ],
          rodadas: [],
          ticks_tempo_real: [],
          quadros_pardig: [{
            quadro_utc: "2026-12-22T01:15:00.000Z",
            coletado_em: "2026-12-22T02:03:00.000Z",
            precipitacao_mm_por_pico: { br_mg_a: 1.1 },
          }],
          alertas_inmet: [],
        },
      ]),
    relatorSentry: sentry,
    dsnSentry: "https://pub@o1.ingest.sentry.io/1",
  });

  assertEquals(res.arquivosV1Removidos, 2);
  assertEquals(res.arquivosV2NativosPreservados, 1);
  assertEquals(sentry.eventos.length, 0);
  assertEquals(await r2.baixarObjeto(BUCKET, chV1Prev20), null);
  assertEquals(await r2.baixarObjeto(BUCKET, chV1Obs21), null);

  // Transbordo 18Z -> gravado em dia=19 com mesclagem célula a célula (2 células distintas preservadas!) e catalogo_picos_2026-12-19 criado!
  const metTransbordo = await descomprimirGzipJson<MicroArquivoPrevisaoR2>(
    (await r2.baixarObjeto(
      BUCKET,
      "v2/previsoes/ano=2026/mes=12/dia=19/met_norway_20261220T010300Z.json.gz",
    ))!,
  );
  assertEquals(metTransbordo.migrado_de_v1, true);
  assertEquals(Object.keys(metTransbordo.previsoes_por_celula).length, 2);
  const serieCelMg = Object.values(metTransbordo.previsoes_por_celula).find(
    (s) => s.horizonte_horas === 3,
  )!;
  assertEquals(serieCelMg.altitude_modelo_m, null);

  const catDia19 = await descomprimirGzipJson<CatalogoPontosDiaR2>(
    (await r2.baixarObjeto(
      BUCKET,
      "v2/catalogo/ano=2026/mes=12/dia=19/catalogo_picos_2026-12-19.json.gz",
    ))!,
  );
  assertEquals(catDia19.migrado_de_v1, true);
  assertEquals(catDia19.pontos.length, 3);

  // Arquivo v2 nativo preservado intacto (altitude_modelo_m: 1050 e migrado_de_v1 ausente)!
  const gfsPos = await descomprimirGzipJson<MicroArquivoPrevisaoR2>(
    (await r2.baixarObjeto(BUCKET, chaveGfsNativo))!,
  );
  assertEquals(gfsPos.migrado_de_v1, undefined);
  assertEquals(
    gfsPos.previsoes_por_celula["g0.125:-19.250,-43.500"].altitude_modelo_m,
    1050,
  );

  // Tempo real mesclado entre R2 e buffer (estações [3064, 9001] e 2 radares) com acc_3h..acc_96h null
  const trDia21 = await descomprimirGzipJson<MicroArquivoTempoRealR2>(
    (await r2.baixarObjeto(
      BUCKET,
      "v2/observacoes/tempo_real/ano=2026/mes=12/dia=21/tempo_real_20261221T100300Z.json.gz",
    ))!,
  );
  assertEquals(trDia21.migrado_de_v1, true);
  assertEquals(trDia21.cemaden_nacional.idestacao, [3064, 9001]);
  assertEquals(trDia21.cemaden_nacional.acc_1h, [1.2, 0.2]);
  assertEquals(trDia21.cemaden_nacional.acc_3h, [null, null]);
  assertEquals(trDia21.cemaden_nacional.acc_96h, [null, null]);
  assertEquals(Object.keys(trDia21.radar_por_pico).sort(), ["br_mg_a", "br_mg_c"]);
  assertEquals(trDia21.bolhas_incendio_resumo, null);

  // 2 alertas distintos (101 deduplicado entre R2 e buffer unindo br_mg_a+br_mg_c, e 102)
  const avisos21 = await descomprimirGzipJson<MicroArquivoAvisosInmetR2>(
    (await r2.baixarObjeto(
      BUCKET,
      "v2/observacoes/inmet_avisos/ano=2026/mes=12/dia=21/avisos_20261221T100300Z.json.gz",
    ))!,
  );
  assertEquals(avisos21.alertas.map((a) => a.id_aviso), ["101", "102"]);
  assertEquals(avisos21.alertas[0].picos_afetados, ["br_mg_a", "br_mg_c"]);
  assertEquals(res.totalAlertasInmet, 2);

  // PARDIG drenado do buffer Postgres gravado em dia=22!
  assert(
    (await r2.baixarObjeto(
      BUCKET,
      "v2/observacoes/pardig/ano=2026/mes=12/dia=22/pardig_20261222T0115Z.json.gz",
    )) !== null,
  );
});

Deno.test("migrar_datalake_v1_para_v2 (Caos): falha no backup Drive preserva 100% dos arquivos v1 no R2 e reporta ao Sentry com servico aresta-backend-*", async () => {
  const r2 = new ClienteR2DataLakeFake();
  const drive = new ClienteGoogleDriveFake();
  const sentry = new RelatorSentryFake();
  const raiz = await drive.criarPastaRaiz("aresta-clima-historico");

  const chV1 = "v1/observacoes/ano=2026/mes=12/dia=20/observacoes_2026-12-20.json.gz";
  await r2.publicarObjeto({
    bucket: BUCKET,
    chave: chV1,
    corpo: await comprimirJsonGzip({
      versao_schema: 1,
      data_utc: "2026-12-20",
      gerado_em: "2026-12-21T08:00:00Z",
      pardig_completo: true,
      picos_coordenadas: [],
      ticks_tempo_real: [],
      quadros_pardig: [],
      alertas_inmet: [],
    }),
    contentType: "application/gzip",
  });

  drive.corromperSha256NoArquivo("observacoes_2026-12-20.json.gz", "f".repeat(64));
  await assertRejects(
    () =>
      migrarDataLakeV1ParaV2({
        clienteR2: r2,
        clienteDrive: drive,
        bucketHistorico: BUCKET,
        pastaRaizDriveId: raiz.id,
        relatorSentry: sentry,
        dsnSentry: "https://pub@o1.ingest.sentry.io/1",
      }),
    Error,
    "SHA-256",
  );
  assertEquals(r2.chavesRemovidas.length, 0);
  assert((await r2.baixarObjeto(BUCKET, chV1)) !== null);
  assertEquals(sentry.eventos.length, 1);
  assertEquals(sentry.eventos[0].servico, SERVICO_SENTRY_MIGRAR_V1_V2);

  // Falha na auditoria pós-gravação (arquivo v2 corrompido com versao_schema != 2) preserva 100% de v1/!
  const driveOk = new ClienteGoogleDriveFake();
  const raizOk = await driveOk.criarPastaRaiz("aresta-clima-historico");
  const r2Audit = new ClienteR2DataLakeFake();
  const chV1Prev = "v1/previsoes/ano=2026/mes=12/dia=20/previsoes_2026-12-20.json.gz";
  await r2Audit.publicarObjeto({
    bucket: BUCKET,
    chave: chV1Prev,
    corpo: await comprimirJsonGzip({
      versao_schema: 1,
      data_utc: "2026-12-20",
      gerado_em: "2026-12-21T08:00:00Z",
      picos_coordenadas: [
        { pico_id: "br_mg_a", latitude: -19.3, longitude: -43.55, altitude_m: 1100 },
      ],
      rodadas: [{
        coletado_em: "2026-12-20T06:03:00.000Z",
        fonte_id: "open_meteo_gfs",
        previsoes_por_pico: {
          br_mg_a: {
            fonte_id: "open_meteo_gfs",
            nome_fonte: "NOAA GFS Seamless",
            coletado_em: "2026-12-20T06:03:00.000Z",
            rodada_modelo_utc: "",
            inicio_utc: "2026-12-20T06:00:00Z",
            passo_horas: 1,
            horizonte_horas: 1,
            resolucao_nativa_horas: 1,
            temp_c: [22],
          },
        },
      }],
    }),
    contentType: "application/gzip",
  });
  // Arquivo pré-existente nativo com versao_schema=1 corrompido -> auditoria falha e preserva v1!
  await r2Audit.publicarObjeto({
    bucket: BUCKET,
    chave: "v2/previsoes/ano=2026/mes=12/dia=20/open_meteo_gfs_20261220T060300Z.json.gz",
    corpo: await comprimirJsonGzip({ versao_schema: 1, fonte_id: "open_meteo_gfs" }),
    contentType: "application/gzip",
  });
  await assertRejects(
    () =>
      migrarDataLakeV1ParaV2({
        clienteR2: r2Audit,
        clienteDrive: driveOk,
        bucketHistorico: BUCKET,
        pastaRaizDriveId: raizOk.id,
        relatorSentry: sentry,
        dsnSentry: "https://pub@o1.ingest.sentry.io/1",
      }),
    Error,
    "Auditoria v1 -> v2 falhou",
  );
  assertEquals(r2Audit.chavesRemovidas.length, 0);
  assert((await r2Audit.baixarObjeto(BUCKET, chV1Prev)) !== null);
});

Deno.test("migrar_datalake_v1_para_v2: lerBufferPostgresResidualSupabase lê linhas residuais e falha Fail-Fast em HTTP 500 ou não-array", async () => {
  let modo: "ok" | "500" | "invalido" = "ok";
  const servidor = http.createServer((_req, res) => {
    res.setHeader("connection", "close");
    if (modo === "500") {
      res.writeHead(500).end("erro");
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify(
        modo === "ok"
          ? [{
            data_utc: "2026-12-26",
            picos_coordenadas: [],
            rodadas: [],
            ticks_tempo_real: [],
            quadros_pardig: [],
            alertas_inmet: [],
          }]
          : { erro: "nao_array" },
      ),
    );
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${
    (servidor.address() as { port: number }).port
  }`;
  try {
    const linhas = await lerBufferPostgresResidualSupabase(base, "sr");
    assertEquals(linhas.length, 1);
    assertEquals(linhas[0].data_utc, "2026-12-26");

    modo = "invalido";
    await assertRejects(
      () => lerBufferPostgresResidualSupabase(base, "sr"),
      Error,
      "Resposta inválida",
    );
    modo = "500";
    await assertRejects(
      () => lerBufferPostgresResidualSupabase(base, "sr"),
      Error,
      "HTTP 500",
    );
  } finally {
    servidor.closeAllConnections?.();
    servidor.close();
  }
});

Deno.test("migrar_datalake_v1_para_v2 (Fail-Fast colisões/auditoria + CLI Sentry): bloqueia colisões na mesma origem, fonte desconhecida, coordenada ausente, divergências de auditoria e testa executarCliMigrarV1ParaV2", async () => {
  const sentry = new RelatorSentryFake();

  // 1. Colisão de 2 rodadas na mesma origem v1 -> Fail-Fast sem sobrescrever nem deletar v1!
  {
    const r2 = new ClienteR2DataLakeFake();
    const drive = new ClienteGoogleDriveFake();
    const raiz = await drive.criarPastaRaiz("aresta-clima-historico");
    const rodada = {
      coletado_em: "2026-12-20T06:03:00.000Z",
      fonte_id: "open_meteo_gfs",
      previsoes_por_pico: {
        br_mg_a: {
          fonte_id: "open_meteo_gfs",
          nome_fonte: "NOAA GFS Seamless",
          coletado_em: "2026-12-20T06:03:00.000Z",
          rodada_modelo_utc: "",
          inicio_utc: "2026-12-20T06:00:00Z",
          passo_horas: 1,
          horizonte_horas: 1,
          resolucao_nativa_horas: 1,
          temp_c: [20],
        },
      },
    };
    await r2.publicarObjeto({
      bucket: BUCKET,
      chave: "v1/previsoes/ano=2026/mes=12/dia=20/previsoes_2026-12-20.json.gz",
      corpo: await comprimirJsonGzip({
        versao_schema: 1,
        data_utc: "2026-12-20",
        gerado_em: "2026-12-21T08:00:00Z",
        picos_coordenadas: [
          { pico_id: "br_mg_a", latitude: -19.3, longitude: -43.55, altitude_m: 1100 },
        ],
        rodadas: [rodada, rodada],
      }),
      contentType: "application/gzip",
    });
    await assertRejects(
      () =>
        migrarDataLakeV1ParaV2({
          clienteR2: r2,
          clienteDrive: drive,
          bucketHistorico: BUCKET,
          pastaRaizDriveId: raiz.id,
          relatorSentry: sentry,
          dsnSentry: "https://pub@o1.ingest.sentry.io/1",
        }),
      Error,
      "Colisão de rodadas distintas na mesma origem",
    );
    assertEquals(r2.chavesRemovidas.length, 0);
  }

  // 2. Fonte desconhecida e coordenada ausente para pico -> Fail-Fast
  for (const cenario of ["fonte_invalida", "coord_ausente", "v1_sumido"] as const) {
    const r2 = new ClienteR2DataLakeFake();
    const drive = new ClienteGoogleDriveFake();
    const raiz = await drive.criarPastaRaiz("aresta-clima-historico");
    const ch = "v1/previsoes/ano=2026/mes=12/dia=20/previsoes_2026-12-20.json.gz";
    await r2.publicarObjeto({
      bucket: BUCKET,
      chave: ch,
      corpo: await comprimirJsonGzip({
        versao_schema: 1,
        data_utc: "2026-12-20",
        gerado_em: "2026-12-21T08:00:00Z",
        picos_coordenadas: cenario === "coord_ausente"
          ? []
          : [{ pico_id: "br_mg_a", latitude: -19.3, longitude: -43.55, altitude_m: 1100 }],
        rodadas: [{
          coletado_em: "2026-12-20T06:03:00.000Z",
          fonte_id: cenario === "fonte_invalida" ? "fonte_fantasma" : "open_meteo_gfs",
          previsoes_por_pico: {
            br_mg_a: {
              fonte_id: cenario === "fonte_invalida" ? "fonte_fantasma" : "open_meteo_gfs",
              nome_fonte: "Fonte",
              coletado_em: "2026-12-20T06:03:00.000Z",
              rodada_modelo_utc: "",
              inicio_utc: "2026-12-20T06:00:00Z",
              passo_horas: 1,
              horizonte_horas: 1,
              resolucao_nativa_horas: 1,
              temp_c: [20],
            },
          },
        }],
      }),
      contentType: "application/gzip",
    });
    if (cenario === "v1_sumido") {
      r2.ocultarNoDownload(ch);
    }
    await assertRejects(
      () =>
        migrarDataLakeV1ParaV2({
          clienteR2: r2,
          clienteDrive: drive,
          bucketHistorico: BUCKET,
          pastaRaizDriveId: raiz.id,
          relatorSentry: sentry,
          dsnSentry: "https://pub@o1.ingest.sentry.io/1",
        }),
      Error,
      cenario === "fonte_invalida"
        ? "desconhecida"
        : cenario === "coord_ausente"
        ? "Coordenada ausente"
        : "ausente durante leitura",
    );
  }

  // 2b. Objeto v1 sem cabeçalho gzip válido (ex.: JSON descomprimido) -> erro claro citando a chave
  {
    const r2 = new ClienteR2DataLakeFake();
    const drive = new ClienteGoogleDriveFake();
    const raiz = await drive.criarPastaRaiz("aresta-clima-historico");
    const ch = "v1/previsoes/ano=2026/mes=12/dia=20/previsoes_2026-12-20.json.gz";
    await r2.publicarObjeto({
      bucket: BUCKET,
      chave: ch,
      corpo: new TextEncoder().encode('{"versao_schema":1}'),
      contentType: "application/gzip",
    });
    await assertRejects(
      () =>
        migrarDataLakeV1ParaV2({
          clienteR2: r2,
          clienteDrive: drive,
          bucketHistorico: BUCKET,
          pastaRaizDriveId: raiz.id,
          relatorSentry: sentry,
          dsnSentry: "https://pub@o1.ingest.sentry.io/1",
        }),
      Error,
      "sem cabeçalho gzip válido",
    );
  }

  // 3. Colisão de ticks tempo_real e quadros PARDIG na mesma origem -> Fail-Fast
  for (const tipoColisao of ["tempo_real", "pardig"] as const) {
    const r2 = new ClienteR2DataLakeFake();
    const drive = new ClienteGoogleDriveFake();
    const raiz = await drive.criarPastaRaiz("aresta-clima-historico");
    await r2.publicarObjeto({
      bucket: BUCKET,
      chave: "v1/observacoes/ano=2026/mes=12/dia=21/observacoes_2026-12-21.json.gz",
      corpo: await comprimirJsonGzip({
        versao_schema: 1,
        data_utc: "2026-12-21",
        gerado_em: "2026-12-22T08:00:00Z",
        pardig_completo: true,
        picos_coordenadas: [],
        ticks_tempo_real: tipoColisao === "tempo_real"
          ? [
            { coletado_em: "2026-12-21T10:03:00Z", cemaden_por_pico: {}, radar_por_pico: {} },
            { coletado_em: "2026-12-21T10:03:00Z", cemaden_por_pico: {}, radar_por_pico: {} },
          ]
          : [],
        quadros_pardig: tipoColisao === "pardig"
          ? [
            { quadro_utc: "2026-12-21T09:15:00Z", coletado_em: "2026-12-21T10:03:00Z", precipitacao_mm_por_pico: {} },
            { quadro_utc: "2026-12-21T09:15:00Z", coletado_em: "2026-12-21T10:03:00Z", precipitacao_mm_por_pico: {} },
          ]
          : [],
        alertas_inmet: [],
      }),
      contentType: "application/gzip",
    });
    await assertRejects(
      () =>
        migrarDataLakeV1ParaV2({
          clienteR2: r2,
          clienteDrive: drive,
          bucketHistorico: BUCKET,
          pastaRaizDriveId: raiz.id,
          relatorSentry: sentry,
          dsnSentry: "https://pub@o1.ingest.sentry.io/1",
        }),
      Error,
      tipoColisao === "tempo_real" ? "Colisão de ticks" : "Colisão de quadros",
    );
  }

  // 4. Auditoria: fonte divergente em arquivo v2 nativo preservado, artefato v2 ausente pós-gravação e avisos nativo preservado válido
  {
    const r2 = new ClienteR2DataLakeFake();
    const drive = new ClienteGoogleDriveFake();
    const raiz = await drive.criarPastaRaiz("aresta-clima-historico");
    await r2.publicarObjeto({
      bucket: BUCKET,
      chave: "v1/previsoes/ano=2026/mes=12/dia=20/previsoes_2026-12-20.json.gz",
      corpo: await comprimirJsonGzip({
        versao_schema: 1,
        data_utc: "2026-12-20",
        gerado_em: "2026-12-21T08:00:00Z",
        picos_coordenadas: [
          { pico_id: "br_mg_a", latitude: -19.3, longitude: -43.55, altitude_m: 1100 },
        ],
        rodadas: [{
          coletado_em: "2026-12-20T06:03:00.000Z",
          fonte_id: "open_meteo_gfs",
          previsoes_por_pico: {
            br_mg_a: {
              fonte_id: "open_meteo_gfs",
              nome_fonte: "NOAA GFS Seamless",
              coletado_em: "2026-12-20T06:03:00.000Z",
              rodada_modelo_utc: "",
              inicio_utc: "2026-12-20T06:00:00Z",
              passo_horas: 1,
              horizonte_horas: 1,
              resolucao_nativa_horas: 1,
              temp_c: [20],
            },
          },
        }],
      }),
      contentType: "application/gzip",
    });
    const chaveDestino =
      "v2/previsoes/ano=2026/mes=12/dia=20/open_meteo_gfs_20261220T060300Z.json.gz";
    await r2.publicarObjeto({
      bucket: BUCKET,
      chave: chaveDestino,
      corpo: await comprimirJsonGzip({ versao_schema: 2, fonte_id: "met_norway" }),
      contentType: "application/gzip",
    });
    await assertRejects(
      () =>
        migrarDataLakeV1ParaV2({
          clienteR2: r2,
          clienteDrive: drive,
          bucketHistorico: BUCKET,
          pastaRaizDriveId: raiz.id,
          relatorSentry: sentry,
          dsnSentry: "https://pub@o1.ingest.sentry.io/1",
        }),
      Error,
      "fonte divergente",
    );

    // Artefato v2 ausente pós-gravação (ocultarNoDownload na chave destino)
    r2.ocultarNoDownload(chaveDestino);
    await assertRejects(
      () =>
        migrarDataLakeV1ParaV2({
          clienteR2: r2,
          clienteDrive: drive,
          bucketHistorico: BUCKET,
          pastaRaizDriveId: raiz.id,
          relatorSentry: sentry,
          dsnSentry: "https://pub@o1.ingest.sentry.io/1",
        }),
      Error,
      "ausente no R2 pós-gravação",
    );
  }

  // 5. Arquivo v2 nativo de avisos INMET preservado (contagem própria não quebra auditoria!)
  {
    const r2 = new ClienteR2DataLakeFake();
    const drive = new ClienteGoogleDriveFake();
    const raiz = await drive.criarPastaRaiz("aresta-clima-historico");
    const chaveAvisos =
      "v2/observacoes/inmet_avisos/ano=2026/mes=12/dia=21/avisos_20261221T100300Z.json.gz";
    await r2.publicarObjeto({
      bucket: BUCKET,
      chave: chaveAvisos,
      corpo: await comprimirJsonGzip({
        versao_schema: 2,
        data_utc: "2026-12-21",
        coletado_em: "2026-12-21T10:03:00Z",
        hash_avisos: "abc",
        alertas: [{ id_aviso: "nativo_1" }],
      }),
      contentType: "application/gzip",
    });
    await r2.publicarObjeto({
      bucket: BUCKET,
      chave: "v1/observacoes/ano=2026/mes=12/dia=21/observacoes_2026-12-21.json.gz",
      corpo: await comprimirJsonGzip({
        versao_schema: 1,
        data_utc: "2026-12-21",
        gerado_em: "2026-12-22T08:00:00Z",
        pardig_completo: true,
        picos_coordenadas: [],
        ticks_tempo_real: [],
        quadros_pardig: [],
        alertas_inmet: [
          { id_aviso: "1", nivel: "PERIGO", evento: "A", inicio_utc: "2026-12-21T08:00Z", fim_utc: "2026-12-21T20:00Z", picos_afetados: [], coletado_em: "2026-12-21T10:03:00.1Z" },
          { id_aviso: "2", nivel: "PERIGO", evento: "B", inicio_utc: "2026-12-21T08:00Z", fim_utc: "2026-12-21T20:00Z", picos_afetados: [], coletado_em: "2026-12-21T10:03:00.2Z" },
        ],
      }),
      contentType: "application/gzip",
    });
    const resNativo = await migrarDataLakeV1ParaV2({
      clienteR2: r2,
      clienteDrive: drive,
      bucketHistorico: BUCKET,
      pastaRaizDriveId: raiz.id,
      relatorSentry: sentry,
      dsnSentry: "https://pub@o1.ingest.sentry.io/1",
    });
    assertEquals(resNativo.arquivosV2NativosPreservados, 1);
    assertEquals(resNativo.totalAlertasInmet, 1);

    // Arquivo v2 nativo de avisos com campo alertas corrompido (não-array) -> auditoria falha Fail-Fast
    const r2Corrompido = new ClienteR2DataLakeFake();
    await r2Corrompido.publicarObjeto({
      bucket: BUCKET,
      chave: chaveAvisos,
      corpo: await comprimirJsonGzip({
        versao_schema: 2,
        data_utc: "2026-12-21",
        alertas: "invalido",
      }),
      contentType: "application/gzip",
    });
    await r2Corrompido.publicarObjeto({
      bucket: BUCKET,
      chave: "v1/observacoes/ano=2026/mes=12/dia=21/observacoes_2026-12-21.json.gz",
      corpo: await comprimirJsonGzip({
        versao_schema: 1,
        data_utc: "2026-12-21",
        gerado_em: "2026-12-22T08:00:00Z",
        pardig_completo: true,
        picos_coordenadas: [],
        ticks_tempo_real: [],
        quadros_pardig: [],
        alertas_inmet: [
          { id_aviso: "1", nivel: "PERIGO", evento: "A", inicio_utc: "2026-12-21T08:00Z", fim_utc: "2026-12-21T20:00Z", picos_afetados: [], coletado_em: "2026-12-21T10:03:00.1Z" },
        ],
      }),
      contentType: "application/gzip",
    });
    await assertRejects(
      () =>
        migrarDataLakeV1ParaV2({
          clienteR2: r2Corrompido,
          clienteDrive: drive,
          bucketHistorico: BUCKET,
          pastaRaizDriveId: raiz.id,
          relatorSentry: sentry,
          dsnSentry: "https://pub@o1.ingest.sentry.io/1",
        }),
      Error,
      "lista alertas inválida",
    );
  }

  // 6. executarCliMigrarV1ParaV2: env ausente reporta ao Sentry + execução válida com --dry-run e buffer Supabase
  const sentryCli = new RelatorSentryFake();
  await assertRejects(
    () =>
      executarCliMigrarV1ParaV2({
        obterEnv: (k) =>
          k === "SENTRY_DSN" ? "https://pub@o1.ingest.sentry.io/1" : undefined,
        args: [],
        relatorSentry: sentryCli,
      }),
    Error,
    "R2_DINAMICO_ACCOUNT_ID",
  );
  assertEquals(sentryCli.eventos.length, 1);
  assertEquals(sentryCli.eventos[0].servico, SERVICO_SENTRY_MIGRAR_V1_V2);

  const r2Cli = new ClienteR2DataLakeFake();
  const driveCli = new ClienteGoogleDriveFake();
  const raizCli = await driveCli.criarPastaRaiz("aresta-clima-historico");
  const envOk: Record<string, string> = {
    R2_DINAMICO_ACCOUNT_ID: "acc",
    R2_DINAMICO_ACCESS_KEY_ID: "ak",
    R2_DINAMICO_SECRET_ACCESS_KEY: "sk",
    GOOGLE_DRIVE_CLIENT_ID: "cid",
    GOOGLE_DRIVE_CLIENT_SECRET: "csec",
    GOOGLE_DRIVE_REFRESH_TOKEN: "rtok",
    GOOGLE_DRIVE_PASTA_RAIZ_ID: raizCli.id,
    SUPABASE_URL: "https://exemplo.supabase.co",
    SUPABASE_SECRET_KEY: "sb_secret",
    SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
  };
  let leuBuffer = false;
  const resCli = await executarCliMigrarV1ParaV2({
    obterEnv: (k) => envOk[k],
    args: ["--dry-run"],
    criarClienteR2: () => r2Cli,
    criarClienteDrive: () => driveCli,
    lerLinhasBufferPostgres: () => {
      leuBuffer = true;
      return Promise.resolve([]);
    },
    relatorSentry: sentryCli,
  });
  assertEquals(resCli.dryRun, true);
  assertEquals(leuBuffer, true);
});
