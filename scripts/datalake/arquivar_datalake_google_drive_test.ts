// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertRejects } from "@std/assert";
import http from "node:http";
import type {
  EstadoArquivamentoFrioR2,
  IndiceTarArquivoFrio,
} from "../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import { comprimirJsonGzip } from "../../supabase/functions/atualizar-dados-dinamicos/arquivador_datalake_r2.ts";
import { RelatorSentryFake } from "../../supabase/functions/compartilhado/relator_sentry_fake.ts";
import {
  arquivarDataLakeParaGoogleDrive,
  calcularDataLimiteArquivamentoUtc,
  CHAVE_ESTADO_ARQUIVAMENTO_FRIO,
  chaveIndiceFrioR2,
  executarCliArquivarDataLakeDrive,
  JANELA_FECHAMENTO_BACKUP_DRIVE_DIAS,
  SERVICO_SENTRY_ARQUIVAR_DRIVE,
} from "./arquivar_datalake_google_drive.ts";
import { ClienteGoogleDriveFake } from "./cliente_google_drive_fake.ts";
import { ClienteR2DataLakeFake } from "./cliente_r2_s3_datalake_fake.ts";

const BUCKET = "aresta-clima-historico";

async function descomprimirGzipJson<T>(bytes: Uint8Array): Promise<T> {
  const buf = await new Response(
    new Blob([new Uint8Array(bytes)]).stream().pipeThrough(
      new DecompressionStream("gzip"),
    ),
  ).arrayBuffer();
  return JSON.parse(new TextDecoder().decode(buf)) as T;
}

Deno.test("arquivar_datalake_google_drive (E2E + HTTP Range 206): faz backup D-2 preservando janela quente 14d no R2, expurga em D-14 somente após confirmar Drive, ignora D-1/D-0 e permite Range 206", async () => {
  const r2 = new ClienteR2DataLakeFake();
  const drive = new ClienteGoogleDriveFake();
  const sentry = new RelatorSentryFake();
  const raiz = await drive.criarPastaRaiz("aresta-clima-historico");

  // Estado pré-existente do INMET que deve ser preservado intacto!
  const estadoInicial: EstadoArquivamentoFrioR2 = {
    versao_schema: 2,
    atualizado_em: "2026-12-25T07:00:00.000Z",
    ultima_data_arquivada_drive_utc: "2026-12-09",
    datas_arquivadas_drive: ["2026-12-09"],
    inmet_por_ano: {
      "2026": {
        ano: 2026,
        last_modified: "Wed, 23 Dec 2026 10:00:00 GMT",
        content_length: 90_000_000,
        etag: '"inmet-ok"',
        sha256: "a".repeat(64),
        drive_file_id: "id_inmet_2026",
        nome_arquivo: "inmet_2026_20261224.zip",
        sincronizado_em: "2026-12-24T07:00:00.000Z",
      },
    },
  };
  await r2.publicarObjeto({
    bucket: BUCKET,
    chave: CHAVE_ESTADO_ARQUIVAMENTO_FRIO,
    corpo: new TextEncoder().encode(JSON.stringify(estadoInicial)),
    contentType: "application/json",
  });

  // Dia maduro 1 (2026-12-10 <= D-14): backup Drive + expurgo no R2
  const chPrev10 =
    "v2/previsoes/ano=2026/mes=12/dia=10/open_meteo_gfs_20261210T060300Z.json.gz";
  const chCat10 =
    "v2/catalogo/ano=2026/mes=12/dia=10/catalogo_picos_2026-12-10.json.gz";
  const chObs10 =
    "v2/observacoes/tempo_real/ano=2026/mes=12/dia=10/tempo_real_20261210T000300Z.json.gz";
  const chCal10 =
    "v2/calibracao/observacoes/tempo_real/ano=2026/mes=12/dia=10/radar_20261210T000300Z.json.gz";

  // Dia maduro 2 (2026-12-11 <= D-14): apenas observacoes (omite pacotes vazios) + expurgo no R2
  const chObs11 =
    "v2/observacoes/pardig/ano=2026/mes=12/dia=11/pardig_20261211T0015Z.json.gz";

  // Dia fechado recente (2026-12-15: entre D-13 e D-2): DEVE ganhar backup no Drive SEM apagar do R2!
  const chQuente15 =
    "v2/previsoes/ano=2026/mes=12/dia=15/met_norway_20261215T060300Z.json.gz";

  // Dia ainda aberto (2026-12-25 = D-1 > D-2): DEVE ser ignorado (nem backup Drive nem remoção R2)!
  const chAberto25 =
    "v2/previsoes/ano=2026/mes=12/dia=25/met_norway_20261225T060300Z.json.gz";

  for (
    const [chave, payload] of [
      [chPrev10, { fonte: "open_meteo_gfs", dia: "2026-12-10" }],
      [chCat10, { catalogo: true }],
      [chObs10, { cemaden: [3064] }],
      [chCal10, { radar_privado: "ok" }],
      [chObs11, { pardig: 1.5 }],
      [chQuente15, { quente: true }],
      [chAberto25, { aberto: true }],
    ] as const
  ) {
    await r2.publicarObjeto({
      bucket: BUCKET,
      chave,
      corpo: await comprimirJsonGzip(payload),
      contentType: "application/gzip",
    });
  }

  const agora = new Date("2026-12-26T06:00:00.000Z");
  assertEquals(JANELA_FECHAMENTO_BACKUP_DRIVE_DIAS, 2);
  assertEquals(calcularDataLimiteArquivamentoUtc(agora), "2026-12-12");
  assertEquals(
    calcularDataLimiteArquivamentoUtc(agora, JANELA_FECHAMENTO_BACKUP_DRIVE_DIAS),
    "2026-12-24",
  );

  // Dry-run mostra exatamente o que ganha backup (D-2) e o que será expurgado (D-14) sem tocar em Drive/R2
  const resDry = await arquivarDataLakeParaGoogleDrive({
    clienteR2: r2,
    clienteDrive: drive,
    bucketHistorico: BUCKET,
    pastaRaizDriveId: raiz.id,
    agora,
    dryRun: true,
    relatorSentry: sentry,
    dsnSentry: "https://pub@o1.ingest.sentry.io/1",
  });
  assertEquals(resDry.dataLimiteBackupDriveUtc, "2026-12-24");
  assertEquals(resDry.dataLimiteUtc, "2026-12-12");
  assertEquals(resDry.datasArquivadas, [
    "2026-12-10",
    "2026-12-11",
    "2026-12-15",
  ]);
  assertEquals(resDry.datasExpurgadasR2, ["2026-12-10", "2026-12-11"]);
  assertEquals(drive.uploadsExecutados, 0);
  assertEquals(r2.chavesRemovidas.length, 0);

  // Execução real em 2026-12-26:
  // - 2026-12-10 e 2026-12-11: backup Drive + expurgo no R2
  // - 2026-12-15: backup Drive (D-2) + PRESERVADO no R2 (ainda < 14d!)
  // - 2026-12-25: ignorado (D-1 aberto)
  const res = await arquivarDataLakeParaGoogleDrive({
    clienteR2: r2,
    clienteDrive: drive,
    bucketHistorico: BUCKET,
    pastaRaizDriveId: raiz.id,
    agora,
    relatorSentry: sentry,
    dsnSentry: "https://pub@o1.ingest.sentry.io/1",
  });
  assertEquals(res.datasArquivadas, [
    "2026-12-10",
    "2026-12-11",
    "2026-12-15",
  ]);
  assertEquals(res.datasExpurgadasR2, ["2026-12-10", "2026-12-11"]);
  assertEquals(res.datasJaComBackupPreservadasR2, []);
  assertEquals(sentry.eventos.length, 0);

  // Micro-arquivos maduros (<= D-14) removidos do R2; dia fechado recente (2026-12-15), D-1 (2026-12-25) e v2/meta/ preservados!
  assertEquals(await r2.baixarObjeto(BUCKET, chPrev10), null);
  assertEquals(await r2.baixarObjeto(BUCKET, chCat10), null);
  assertEquals(await r2.baixarObjeto(BUCKET, chObs10), null);
  assertEquals(await r2.baixarObjeto(BUCKET, chCal10), null);
  assertEquals(await r2.baixarObjeto(BUCKET, chObs11), null);
  assert((await r2.baixarObjeto(BUCKET, chQuente15)) !== null);
  assert((await r2.baixarObjeto(BUCKET, chAberto25)) !== null);

  // Dia 2026-12-15 já possui índice frio no R2 e .tar no Drive mesmo preservado no R2; 2026-12-25 ainda não!
  assert((await r2.baixarObjeto(BUCKET, chaveIndiceFrioR2("2026-12-15"))) !== null);
  assertEquals(await r2.baixarObjeto(BUCKET, chaveIndiceFrioR2("2026-12-25")), null);

  // 2ª execução no mesmo dia: 2026-12-15 já tem backup -> 0 uploads e 0 remoções no R2!
  const uploadsAposDia26 = drive.uploadsExecutados;
  const remocoesAposDia26 = r2.chavesRemovidas.length;
  const resRepetido = await arquivarDataLakeParaGoogleDrive({
    clienteR2: r2,
    clienteDrive: drive,
    bucketHistorico: BUCKET,
    pastaRaizDriveId: raiz.id,
    agora,
    relatorSentry: sentry,
    dsnSentry: "https://pub@o1.ingest.sentry.io/1",
  });
  assertEquals(resRepetido.datasArquivadas, []);
  assertEquals(resRepetido.datasExpurgadasR2, []);
  assertEquals(resRepetido.datasJaComBackupPreservadasR2, ["2026-12-15"]);
  assertEquals(drive.uploadsExecutados, uploadsAposDia26);
  assertEquals(r2.chavesRemovidas.length, remocoesAposDia26);

  // Dry-run em 2026-12-26 após backup já existir: 2026-12-15 aparece em datasJaComBackupPreservadasR2
  const resDryMesmoDia = await arquivarDataLakeParaGoogleDrive({
    clienteR2: r2,
    clienteDrive: drive,
    bucketHistorico: BUCKET,
    pastaRaizDriveId: raiz.id,
    agora,
    dryRun: true,
    relatorSentry: sentry,
    dsnSentry: "https://pub@o1.ingest.sentry.io/1",
  });
  assertEquals(resDryMesmoDia.datasJaComBackupPreservadasR2, ["2026-12-15"]);
  assertEquals(resDryMesmoDia.datasArquivadas, []);

  // Dry-run após backup prévio também distingue datasJaComBackupPreservadasR2 vs datasRetomadasSemUpload
  const resDryAposBackup = await arquivarDataLakeParaGoogleDrive({
    clienteR2: r2,
    clienteDrive: drive,
    bucketHistorico: BUCKET,
    pastaRaizDriveId: raiz.id,
    agora: new Date("2026-12-29T06:00:00.000Z"), // agora 2026-12-15 completa 14d e 2026-12-25 fecha (D-4)!
    dryRun: true,
    relatorSentry: sentry,
    dsnSentry: "https://pub@o1.ingest.sentry.io/1",
  });
  assertEquals(resDryAposBackup.datasArquivadas, ["2026-12-25"]);
  assertEquals(resDryAposBackup.datasExpurgadasR2, ["2026-12-15"]);
  assertEquals(resDryAposBackup.datasRetomadasSemUpload, ["2026-12-15"]);

  // Índice frio gravado no R2 e no Drive (dia 10 tem 3 pacotes; dia 11 tem APENAS observacoes!)
  const idx10Bytes = await r2.baixarObjeto(
    BUCKET,
    chaveIndiceFrioR2("2026-12-10"),
  );
  assert(idx10Bytes !== null);
  const idx10 = JSON.parse(
    new TextDecoder().decode(idx10Bytes),
  ) as IndiceTarArquivoFrio;
  assertEquals(idx10.versao_schema, 2);
  assertEquals(Object.keys(idx10.pacotes).sort(), [
    "calibracao",
    "observacoes",
    "previsoes",
  ]);
  assertEquals(
    idx10.pacotes.previsoes.entradas.map((e) => e.caminho),
    [chCat10, chPrev10],
  );

  const idx11Bytes = await r2.baixarObjeto(
    BUCKET,
    chaveIndiceFrioR2("2026-12-11"),
  );
  const idx11 = JSON.parse(
    new TextDecoder().decode(idx11Bytes!),
  ) as IndiceTarArquivoFrio;
  assertEquals(Object.keys(idx11.pacotes), ["observacoes"]);

  // Estado atualizado preservando inmet_por_ano e registrando 2026-12-15
  const estadoFinal = JSON.parse(
    new TextDecoder().decode(
      (await r2.baixarObjeto(BUCKET, CHAVE_ESTADO_ARQUIVAMENTO_FRIO))!,
    ),
  ) as EstadoArquivamentoFrioR2;
  assertEquals(estadoFinal.ultima_data_arquivada_drive_utc, "2026-12-15");
  assertEquals(estadoFinal.datas_arquivadas_drive, [
    "2026-12-09",
    "2026-12-10",
    "2026-12-11",
    "2026-12-15",
  ]);
  assertEquals(estadoFinal.inmet_por_ano["2026"].drive_file_id, "id_inmet_2026");

  // 3 dias depois (2026-12-29): 2026-12-15 completa 14 dias -> confirma .tar no Drive SEM novo upload e remove do R2;
  // enquanto 2026-12-25 ganha backup no Drive mantendo-se no R2!
  const uploadsAntesDia29 = drive.uploadsExecutados;
  const resDia29 = await arquivarDataLakeParaGoogleDrive({
    clienteR2: r2,
    clienteDrive: drive,
    bucketHistorico: BUCKET,
    pastaRaizDriveId: raiz.id,
    agora: new Date("2026-12-29T06:00:00.000Z"),
    relatorSentry: sentry,
    dsnSentry: "https://pub@o1.ingest.sentry.io/1",
  });
  assertEquals(resDia29.datasRetomadasSemUpload, ["2026-12-15"]);
  assertEquals(resDia29.datasExpurgadasR2, ["2026-12-15"]);
  assertEquals(resDia29.datasArquivadas, ["2026-12-25"]);
  // 2026-12-15 removido do R2 sem novo upload (apenas 2 uploads de 2026-12-25: 1 .tar + 1 indice)
  assertEquals(drive.uploadsExecutados, uploadsAntesDia29 + 2);
  assertEquals(await r2.baixarObjeto(BUCKET, chQuente15), null);
  assert((await r2.baixarObjeto(BUCKET, chAberto25)) !== null);

  // Prova E2E PEA-0044: leitura parcial via HTTP Range 206 do .tar salvo no Drive usando IndiceTarArquivoFrio
  const tarCalBytes = drive.obterBytesArquivo(idx10.pacotes.calibracao.drive_file_id)!;
  const servidorRange = http.createServer((req, res) => {
    res.setHeader("connection", "close");
    const m = /^bytes=(\d+)-(\d+)$/.exec(String(req.headers.range ?? ""));
    const ini = Number(m![1]);
    const fim = Number(m![2]);
    const fatia = tarCalBytes.subarray(ini, fim + 1);
    res.writeHead(206, { "content-length": String(fatia.byteLength) });
    res.end(fatia);
  });
  await new Promise<void>((r) => servidorRange.listen(0, "127.0.0.1", r));
  const baseRange = `http://127.0.0.1:${
    (servidorRange.address() as { port: number }).port
  }`;
  try {
    const entradaCal = idx10.pacotes.calibracao.entradas[0];
    const resp = await fetch(`${baseRange}/calibracao.tar`, {
      headers: {
        Range: `bytes=${entradaCal.offset_dados}-${
          entradaCal.offset_dados + entradaCal.tamanho_bytes - 1
        }`,
      },
    });
    assertEquals(resp.status, 206);
    const jsonExtraido = await descomprimirGzipJson<{ radar_privado: string }>(
      new Uint8Array(await resp.arrayBuffer()),
    );
    assertEquals(jsonExtraido, { radar_privado: "ok" });
  } finally {
    servidorRange.closeAllConnections?.();
    servidorRange.close();
  }
});

Deno.test("arquivar_datalake_google_drive (Retomada anti-sobrescrita): pós-falha parcial de DeleteObject no R2 não sobrescreve .tar completo no Drive e bloqueia arquivo tardio não indexado", async () => {
  const r2 = new ClienteR2DataLakeFake();
  const drive = new ClienteGoogleDriveFake();
  const sentry = new RelatorSentryFake();
  const raiz = await drive.criarPastaRaiz("aresta-clima-historico");

  const chA =
    "v2/observacoes/tempo_real/ano=2026/mes=12/dia=10/tempo_real_20261210T000300Z.json.gz";
  const chB =
    "v2/observacoes/tempo_real/ano=2026/mes=12/dia=10/tempo_real_20261210T001300Z.json.gz";
  await r2.publicarObjeto({
    bucket: BUCKET,
    chave: chA,
    corpo: await comprimirJsonGzip({ tick: 1 }),
    contentType: "application/gzip",
  });
  await r2.publicarObjeto({
    bucket: BUCKET,
    chave: chB,
    corpo: await comprimirJsonGzip({ tick: 2 }),
    contentType: "application/gzip",
  });

  // 1ª execução: Drive sobe .tar completo + índice no R2, mas falha ao deletar chB no R2!
  r2.falharAoRemover(chB, "R2 DeleteObject 503");
  await assertRejects(
    () =>
      arquivarDataLakeParaGoogleDrive({
        clienteR2: r2,
        clienteDrive: drive,
        bucketHistorico: BUCKET,
        pastaRaizDriveId: raiz.id,
        agora: new Date("2026-12-26T06:00:00.000Z"),
        relatorSentry: sentry,
        dsnSentry: "https://pub@o1.ingest.sentry.io/1",
      }),
    Error,
    "R2 DeleteObject 503",
  );
  // chA já foi deletado; chB permanece; índice já está no R2 e .tar completo está no Drive
  assertEquals(await r2.baixarObjeto(BUCKET, chA), null);
  assert((await r2.baixarObjeto(BUCKET, chB)) !== null);
  const uploadsAntesRetomada = drive.uploadsExecutados;
  const idxAntes = JSON.parse(
    new TextDecoder().decode(
      (await r2.baixarObjeto(BUCKET, chaveIndiceFrioR2("2026-12-10")))!,
    ),
  ) as IndiceTarArquivoFrio;
  const shaTarCompleto = idxAntes.pacotes.observacoes.sha256;

  // Caso A: micro-arquivo tardio não indexado no dia já fechado -> Fail-Fast sem deletar nada nem sobrescrever Drive!
  r2.limparFalhas();
  const chTardio =
    "v2/observacoes/tempo_real/ano=2026/mes=12/dia=10/tempo_real_20261210T235300Z.json.gz";
  await r2.publicarObjeto({
    bucket: BUCKET,
    chave: chTardio,
    corpo: await comprimirJsonGzip({ tardio: true }),
    contentType: "application/gzip",
  });
  await assertRejects(
    () =>
      arquivarDataLakeParaGoogleDrive({
        clienteR2: r2,
        clienteDrive: drive,
        bucketHistorico: BUCKET,
        pastaRaizDriveId: raiz.id,
        agora: new Date("2026-12-26T06:00:00.000Z"),
        relatorSentry: sentry,
        dsnSentry: "https://pub@o1.ingest.sentry.io/1",
      }),
    Error,
    "não consta no índice",
  );
  assert((await r2.baixarObjeto(BUCKET, chB)) !== null);
  assertEquals(drive.uploadsExecutados, uploadsAntesRetomada);

  // Caso B: se o .tar foi para a lixeira no Drive, retomada falha Fail-Fast sem deletar chB!
  await r2.removerObjeto({ bucket: BUCKET, chave: chTardio });
  drive.moverParaLixeira(idxAntes.pacotes.observacoes.drive_file_id);
  await assertRejects(
    () =>
      arquivarDataLakeParaGoogleDrive({
        clienteR2: r2,
        clienteDrive: drive,
        bucketHistorico: BUCKET,
        pastaRaizDriveId: raiz.id,
        agora: new Date("2026-12-26T06:00:00.000Z"),
        relatorSentry: sentry,
        dsnSentry: "https://pub@o1.ingest.sentry.io/1",
      }),
    Error,
    "Retomada bloqueada",
  );
  assert((await r2.baixarObjeto(BUCKET, chB)) !== null);

  // Restaura cenário limpo de retomada (novo arquivo ativo com mesmo SHA) para confirmar conclusão sem upload duplicado
  const pastaMesRest = await drive.garantirPasta(raiz.id, [
    "v2",
    "ano=2026",
    "mes=12",
  ]);
  drive.injetarDuplicataAtiva(
    pastaMesRest,
    "observacoes_2026-12-10.tar",
    new Uint8Array([1]),
    shaTarCompleto,
  );
  const resRetomada = await arquivarDataLakeParaGoogleDrive({
    clienteR2: r2,
    clienteDrive: drive,
    bucketHistorico: BUCKET,
    pastaRaizDriveId: raiz.id,
    agora: new Date("2026-12-26T06:00:00.000Z"),
    relatorSentry: sentry,
    dsnSentry: "https://pub@o1.ingest.sentry.io/1",
  });
  assertEquals(resRetomada.datasArquivadas, []);
  assertEquals(resRetomada.datasExpurgadasR2, ["2026-12-10"]);
  assertEquals(resRetomada.datasRetomadasSemUpload, ["2026-12-10"]);
  assertEquals(drive.uploadsExecutados, uploadsAntesRetomada);
  assertEquals(await r2.baixarObjeto(BUCKET, chB), null);
  const metaDrive = await drive.buscarArquivoPorNome(
    pastaMesRest,
    "observacoes_2026-12-10.tar",
  );
  assertEquals(metaDrive?.sha256Checksum, shaTarCompleto);
});

Deno.test("arquivar_datalake_google_drive (Caos anti-perda): falha de SHA-256 no Drive ou falha ao gravar v2/meta/indices_frio aborta 100% da deleção no R2 e reporta ao Sentry com servico aresta-backend-*", async () => {
  const r2 = new ClienteR2DataLakeFake();
  const drive = new ClienteGoogleDriveFake();
  const sentry = new RelatorSentryFake();
  const raiz = await drive.criarPastaRaiz("aresta-clima-historico");

  const chPrev =
    "v2/previsoes/ano=2026/mes=12/dia=10/open_meteo_gfs_20261210T060300Z.json.gz";
  await r2.publicarObjeto({
    bucket: BUCKET,
    chave: chPrev,
    corpo: await comprimirJsonGzip({ ok: true }),
    contentType: "application/gzip",
  });

  // 1. SHA-256 divergente no .tar no Drive -> 0 deleções no R2 + Sentry servico aresta-backend-*
  drive.corromperSha256NoArquivo("previsoes_2026-12-10.tar", "0".repeat(64));
  await assertRejects(
    () =>
      arquivarDataLakeParaGoogleDrive({
        clienteR2: r2,
        clienteDrive: drive,
        bucketHistorico: BUCKET,
        pastaRaizDriveId: raiz.id,
        agora: new Date("2026-12-26T06:00:00.000Z"),
        relatorSentry: sentry,
        dsnSentry: "https://pub@o1.ingest.sentry.io/1",
      }),
    Error,
    "SHA-256",
  );
  assertEquals(r2.chavesRemovidas.length, 0);
  assert((await r2.baixarObjeto(BUCKET, chPrev)) !== null);
  assertEquals(sentry.eventos.length, 1);
  assertEquals(sentry.eventos[0].servico, SERVICO_SENTRY_ARQUIVAR_DRIVE);

  // 2. Falha ao gravar cópia em v2/meta/indices_frio/ no R2 -> 0 deleções no R2!
  const drive2 = new ClienteGoogleDriveFake();
  const raiz2 = await drive2.criarPastaRaiz("aresta-clima-historico");
  r2.falharAoPublicar(chaveIndiceFrioR2("2026-12-10"), "R2 PutObject 503");
  await assertRejects(
    () =>
      arquivarDataLakeParaGoogleDrive({
        clienteR2: r2,
        clienteDrive: drive2,
        bucketHistorico: BUCKET,
        pastaRaizDriveId: raiz2.id,
        agora: new Date("2026-12-26T06:00:00.000Z"),
        relatorSentry: sentry,
        dsnSentry: "https://pub@o1.ingest.sentry.io/1",
      }),
    Error,
    "R2 PutObject 503",
  );
  assertEquals(r2.chavesRemovidas.length, 0);

  // 3. Chave inesperada sob v2/ fora de v2/meta/ falha Fail-Fast sem deletar nada
  r2.limparFalhas();
  await r2.publicarObjeto({
    bucket: BUCKET,
    chave: "v2/desconhecido/ano=2026/mes=12/dia=10/foo.json.gz",
    corpo: new Uint8Array([1]),
    contentType: "application/gzip",
  });
  await assertRejects(
    () =>
      arquivarDataLakeParaGoogleDrive({
        clienteR2: r2,
        clienteDrive: drive2,
        bucketHistorico: BUCKET,
        pastaRaizDriveId: raiz2.id,
        agora: new Date("2026-12-26T06:00:00.000Z"),
        relatorSentry: sentry,
        dsnSentry: "https://pub@o1.ingest.sentry.io/1",
      }),
    Error,
    "Prefixo v2 desconhecido",
  );
  assertEquals(r2.chavesRemovidas.length, 0);
});

Deno.test("arquivar_datalake_google_drive (Validações Fail-Fast + CLI Sentry): valida data inválida, chave sem partição Hive, índice incompatível/vazio, objeto sumido no download e executarCliArquivarDataLakeDrive", async () => {
  // 1. Data inválida em chaveIndiceFrioR2
  let falhouData = false;
  try {
    chaveIndiceFrioR2("2026-12");
  } catch {
    falhouData = true;
  }
  assert(falhouData);

  const sentry = new RelatorSentryFake();

  // 1b. Janela de backup Drive inválida (> janelaQuenteDias ou < 1) -> Fail-Fast
  {
    const r2 = new ClienteR2DataLakeFake();
    const drive = new ClienteGoogleDriveFake();
    const raiz = await drive.criarPastaRaiz("aresta-clima-historico");
    await assertRejects(
      () =>
        arquivarDataLakeParaGoogleDrive({
          clienteR2: r2,
          clienteDrive: drive,
          bucketHistorico: BUCKET,
          pastaRaizDriveId: raiz.id,
          janelaBackupDriveDias: 20,
          janelaQuenteDias: 14,
          relatorSentry: sentry,
          dsnSentry: "https://pub@o1.ingest.sentry.io/1",
        }),
      Error,
      "Janela de backup Drive inválida",
    );
  }

  // 2. Chave sob v2/ sem partição Hive
  {
    const r2 = new ClienteR2DataLakeFake();
    const drive = new ClienteGoogleDriveFake();
    const raiz = await drive.criarPastaRaiz("aresta-clima-historico");
    await r2.publicarObjeto({
      bucket: BUCKET,
      chave: "v2/previsoes/sem_particao.json.gz",
      corpo: new Uint8Array([1]),
      contentType: "application/gzip",
    });
    await assertRejects(
      () =>
        arquivarDataLakeParaGoogleDrive({
          clienteR2: r2,
          clienteDrive: drive,
          bucketHistorico: BUCKET,
          pastaRaizDriveId: raiz.id,
          agora: new Date("2026-12-26T06:00:00.000Z"),
          relatorSentry: sentry,
          dsnSentry: "https://pub@o1.ingest.sentry.io/1",
        }),
      Error,
      "partição Hive",
    );
  }

  // 3. Objeto listado ausente durante empacotamento (corrida S3)
  {
    const r2 = new ClienteR2DataLakeFake();
    const drive = new ClienteGoogleDriveFake();
    const raiz = await drive.criarPastaRaiz("aresta-clima-historico");
    const ch =
      "v2/observacoes/tempo_real/ano=2026/mes=12/dia=10/tempo_real_20261210T000300Z.json.gz";
    await r2.publicarObjeto({
      bucket: BUCKET,
      chave: ch,
      corpo: new Uint8Array([1]),
      contentType: "application/gzip",
    });
    r2.ocultarNoDownload(ch);
    await assertRejects(
      () =>
        arquivarDataLakeParaGoogleDrive({
          clienteR2: r2,
          clienteDrive: drive,
          bucketHistorico: BUCKET,
          pastaRaizDriveId: raiz.id,
          agora: new Date("2026-12-26T06:00:00.000Z"),
          relatorSentry: sentry,
          dsnSentry: "https://pub@o1.ingest.sentry.io/1",
        }),
      Error,
      "não encontrado durante empacotamento",
    );

    // 3b. Objeto .json.gz sem cabeçalho gzip (ex.: JSON descomprimido por acidente) -> Fail-Fast sem deletar nada
    r2.limparFalhas();
    await r2.publicarObjeto({
      bucket: BUCKET,
      chave: ch,
      corpo: new TextEncoder().encode('{"nao":"gzip"}'),
      contentType: "application/gzip",
    });
    await assertRejects(
      () =>
        arquivarDataLakeParaGoogleDrive({
          clienteR2: r2,
          clienteDrive: drive,
          bucketHistorico: BUCKET,
          pastaRaizDriveId: raiz.id,
          agora: new Date("2026-12-26T06:00:00.000Z"),
          relatorSentry: sentry,
          dsnSentry: "https://pub@o1.ingest.sentry.io/1",
        }),
      Error,
      "cabeçalho gzip",
    );
    assertEquals(r2.chavesRemovidas.length, 0);
  }

  // 4. Retomada bloqueada em índice incompatível, índice ausente no Drive e índice sem pacotes
  {
    const r2 = new ClienteR2DataLakeFake();
    const drive = new ClienteGoogleDriveFake();
    const raiz = await drive.criarPastaRaiz("aresta-clima-historico");
    const ch =
      "v2/observacoes/tempo_real/ano=2026/mes=12/dia=10/tempo_real_20261210T000300Z.json.gz";
    await r2.publicarObjeto({
      bucket: BUCKET,
      chave: ch,
      corpo: new Uint8Array([1]),
      contentType: "application/gzip",
    });

    // 4a. versao_schema incompatível
    await r2.publicarObjeto({
      bucket: BUCKET,
      chave: chaveIndiceFrioR2("2026-12-10"),
      corpo: new TextEncoder().encode(
        JSON.stringify({ versao_schema: 1, data_utc: "2026-12-10", pacotes: {} }),
      ),
      contentType: "application/json",
    });
    await assertRejects(
      () =>
        arquivarDataLakeParaGoogleDrive({
          clienteR2: r2,
          clienteDrive: drive,
          bucketHistorico: BUCKET,
          pastaRaizDriveId: raiz.id,
          agora: new Date("2026-12-26T06:00:00.000Z"),
          relatorSentry: sentry,
          dsnSentry: "https://pub@o1.ingest.sentry.io/1",
        }),
      Error,
      "incompatível",
    );

    // 4b. indice_2026-12-10.json ausente no Drive
    const idxSemPacotes = new TextEncoder().encode(
      JSON.stringify({
        versao_schema: 2,
        data_utc: "2026-12-10",
        gerado_em: "2026-12-26T06:00:00.000Z",
        pacotes: {},
      }),
    );
    await r2.publicarObjeto({
      bucket: BUCKET,
      chave: chaveIndiceFrioR2("2026-12-10"),
      corpo: idxSemPacotes,
      contentType: "application/json",
    });
    await assertRejects(
      () =>
        arquivarDataLakeParaGoogleDrive({
          clienteR2: r2,
          clienteDrive: drive,
          bucketHistorico: BUCKET,
          pastaRaizDriveId: raiz.id,
          agora: new Date("2026-12-26T06:00:00.000Z"),
          relatorSentry: sentry,
          dsnSentry: "https://pub@o1.ingest.sentry.io/1",
        }),
      Error,
      "ausente ou com SHA-256 divergente",
    );

    // 4c. indice_2026-12-10.json presente no Drive porém sem pacotes
    const pastaMes = await drive.garantirPasta(raiz.id, [
      "v2",
      "ano=2026",
      "mes=12",
    ]);
    const shaIdx = await (await import(
      "../../supabase/functions/atualizar-dados-dinamicos/publicador_r2_sigv4.ts"
    )).calcularSha256Hex(idxSemPacotes);
    await drive.enviarArquivoResumable({
      pastaPaiId: pastaMes,
      nomeArquivo: "indice_2026-12-10.json",
      contentType: "application/json",
      bytes: idxSemPacotes,
      sha256Esperado: shaIdx,
    });
    await assertRejects(
      () =>
        arquivarDataLakeParaGoogleDrive({
          clienteR2: r2,
          clienteDrive: drive,
          bucketHistorico: BUCKET,
          pastaRaizDriveId: raiz.id,
          agora: new Date("2026-12-26T06:00:00.000Z"),
          relatorSentry: sentry,
          dsnSentry: "https://pub@o1.ingest.sentry.io/1",
        }),
      Error,
      "sem pacotes",
    );
  }

  // 5. executarCliArquivarDataLakeDrive: env ausente reporta ao Sentry com servico aresta-backend-*
  const sentryCli = new RelatorSentryFake();
  await assertRejects(
    () =>
      executarCliArquivarDataLakeDrive({
        obterEnv: (k) =>
          k === "SENTRY_DSN" ? "https://pub@o1.ingest.sentry.io/1" : undefined,
        args: [],
        relatorSentry: sentryCli,
      }),
    Error,
    "R2_DINAMICO_ACCOUNT_ID",
  );
  assertEquals(sentryCli.eventos.length, 1);
  assertEquals(sentryCli.eventos[0].servico, SERVICO_SENTRY_ARQUIVAR_DRIVE);

  // 6. executarCliArquivarDataLakeDrive com todas as envs + --dry-run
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
    SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
  };
  const resCli = await executarCliArquivarDataLakeDrive({
    obterEnv: (k) => envOk[k],
    args: ["--dry-run"],
    criarClienteR2: () => r2Cli,
    criarClienteDrive: () => driveCli,
    relatorSentry: sentryCli,
    agora: new Date("2026-12-26T06:00:00.000Z"),
  });
  assertEquals(resCli.dryRun, true);
  assertEquals(resCli.datasArquivadas, []);
});
