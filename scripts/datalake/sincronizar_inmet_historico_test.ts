// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals, assertRejects } from "@std/assert";
import http from "node:http";
import type { EstadoArquivamentoFrioR2 } from "../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import { RelatorSentryFake } from "../../supabase/functions/compartilhado/relator_sentry_fake.ts";
import { CHAVE_ESTADO_ARQUIVAMENTO_FRIO } from "./arquivar_datalake_google_drive.ts";
import { ClienteGoogleDriveFake } from "./cliente_google_drive_fake.ts";
import { ClienteR2DataLakeFake } from "./cliente_r2_s3_datalake_fake.ts";
import {
  anosAlvoSincronizacaoInmet,
  executarCliSincronizarInmet,
  SERVICO_SENTRY_INMET,
  sincronizarHistoricoInmet,
  validarIntegridadeZip,
} from "./sincronizar_inmet_historico.ts";

const BUCKET = "aresta-clima-historico";

/** Cria um arquivo ZIP mínimo válido contendo cabeçalho local PK\x03\x04 e EOCD PK\x05\x06. */
function criarZipValidoMinimo(conteudo: string): Uint8Array {
  const corpo = new TextEncoder().encode(conteudo);
  const saida = new Uint8Array(4 + corpo.byteLength + 22);
  // Local File Header signature PK\x03\x04
  saida.set([0x50, 0x4b, 0x03, 0x04], 0);
  saida.set(corpo, 4);
  // End of Central Directory (EOCD) signature PK\x05\x06 (22 bytes mínimos)
  saida.set([0x50, 0x4b, 0x05, 0x06], 4 + corpo.byteLength);
  return saida;
}

Deno.test("sincronizar_inmet_historico: calcula anos alvo (jan/fev inclui ano anterior), pula GET quando HEAD inalterado e baixa/envia com integridade ZIP quando alterado", async () => {
  assertEquals(
    anosAlvoSincronizacaoInmet(new Date("2026-01-15T07:00:00Z")),
    [2025, 2026],
  );
  assertEquals(
    anosAlvoSincronizacaoInmet(new Date("2026-02-28T07:00:00Z")),
    [2025, 2026],
  );
  assertEquals(
    anosAlvoSincronizacaoInmet(new Date("2026-03-01T07:00:00Z")),
    [2026],
  );

  const r2 = new ClienteR2DataLakeFake();
  const drive = new ClienteGoogleDriveFake();
  const sentry = new RelatorSentryFake();
  const raiz = await drive.criarPastaRaiz("aresta-clima-historico");

  // Preserva estado anterior do arquivamento Drive
  const estadoInicial: EstadoArquivamentoFrioR2 = {
    versao_schema: 2,
    atualizado_em: "2026-12-25T06:00:00.000Z",
    ultima_data_arquivada_drive_utc: "2026-12-10",
    datas_arquivadas_drive: ["2026-12-10"],
    inmet_por_ano: {},
  };
  await r2.publicarObjeto({
    bucket: BUCKET,
    chave: CHAVE_ESTADO_ARQUIVAMENTO_FRIO,
    corpo: new TextEncoder().encode(JSON.stringify(estadoInicial)),
    contentType: "application/json",
  });

  const zip2025 = criarZipValidoMinimo("dados-inmet-2025");
  const zip2026 = criarZipValidoMinimo("dados-inmet-2026-v1");
  let getsExecutados = 0;
  let modo2026: "ok" | "404" = "ok";

  const servidor = http.createServer((req, res) => {
    res.setHeader("connection", "close");
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    if (u.pathname === "/2025.zip") {
      const headers = {
        "last-modified": "Thu, 01 Jan 2026 03:00:00 GMT",
        "content-length": String(zip2025.byteLength),
        etag: '"etag-2025"',
      };
      if (req.method === "HEAD") {
        res.writeHead(200, headers).end();
      } else {
        getsExecutados++;
        res.writeHead(200, headers).end(zip2025);
      }
      return;
    }
    if (u.pathname === "/2026.zip") {
      if (modo2026 === "404") {
        res.writeHead(404).end();
        return;
      }
      const headers = {
        "last-modified": "Fri, 02 Jan 2026 03:00:00 GMT",
        "content-length": String(zip2026.byteLength),
        etag: '"etag-2026"',
      };
      if (req.method === "HEAD") {
        res.writeHead(200, headers).end();
      } else {
        getsExecutados++;
        // Simula escrita concorrente externa (arquivador Drive) atualizando datas_arquivadas_drive no R2 durante download INMET
        void r2.baixarObjeto(BUCKET, CHAVE_ESTADO_ARQUIVAMENTO_FRIO).then(
          async (atualBytes) => {
            const atual = JSON.parse(
              new TextDecoder().decode(atualBytes!),
            ) as EstadoArquivamentoFrioR2;
            await r2.publicarObjeto({
              bucket: BUCKET,
              chave: CHAVE_ESTADO_ARQUIVAMENTO_FRIO,
              corpo: new TextEncoder().encode(
                JSON.stringify({
                  ...atual,
                  ultima_data_arquivada_drive_utc: "2026-12-11",
                  datas_arquivadas_drive: ["2026-12-10", "2026-12-11"],
                }),
              ),
              contentType: "application/json",
            });
            res.writeHead(200, headers).end(zip2026);
          },
        );
      }
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${
    (servidor.address() as { port: number }).port
  }`;

  try {
    // Cenário 1 (jan/2026): 2025.zip existe, 2026.zip retorna 404 pela 1ª vez (virada de ano) ->
    // sincroniza 2025.zip e registra 2026 como pendente de publicação sem falhar nem poluir Sentry!
    modo2026 = "404";
    const res1 = await sincronizarHistoricoInmet({
      clienteR2: r2,
      clienteDrive: drive,
      bucketHistorico: BUCKET,
      pastaRaizDriveId: raiz.id,
      agora: new Date("2026-01-02T07:00:00.000Z"),
      urlBaseInmet: base,
      relatorSentry: sentry,
      dsnSentry: "https://pub@o1.ingest.sentry.io/1",
    });
    assertEquals(res1.anosConsultados, [2025, 2026]);
    assertEquals(res1.anosBaixados, [2025]);
    assertEquals(res1.anosInalterados, []);
    assertEquals(res1.anosPendentesPublicacao, [2026]);
    assertEquals(getsExecutados, 1);
    assertEquals(sentry.eventos.length, 0);

    // 2025.zip já foi salvo no estado! Na 2ª execução com 2026.zip disponível, 2025 não baixa de novo!
    modo2026 = "ok";
    const res2 = await sincronizarHistoricoInmet({
      clienteR2: r2,
      clienteDrive: drive,
      bucketHistorico: BUCKET,
      pastaRaizDriveId: raiz.id,
      agora: new Date("2026-01-03T07:00:00.000Z"),
      urlBaseInmet: base,
      relatorSentry: sentry,
      dsnSentry: "https://pub@o1.ingest.sentry.io/1",
    });
    assertEquals(res2.anosBaixados, [2026]);
    assertEquals(res2.anosInalterados, [2025]);
    assertEquals(res2.anosPendentesPublicacao, []);
    assertEquals(getsExecutados, 2);

    // 3ª execução sem mudanças -> 0 novos GETs e 0 novos uploads!
    const uploadsAntes = drive.uploadsExecutados;
    const res3 = await sincronizarHistoricoInmet({
      clienteR2: r2,
      clienteDrive: drive,
      bucketHistorico: BUCKET,
      pastaRaizDriveId: raiz.id,
      agora: new Date("2026-01-04T07:00:00.000Z"),
      urlBaseInmet: base,
      relatorSentry: sentry,
      dsnSentry: "https://pub@o1.ingest.sentry.io/1",
    });
    assertEquals(res3.anosBaixados, []);
    assertEquals(res3.anosInalterados, [2025, 2026]);
    assertEquals(res3.anosPendentesPublicacao, []);
    assertEquals(getsExecutados, 2);
    assertEquals(drive.uploadsExecutados, uploadsAntes);

    // Regressão Fail-Fast: se 2026.zip já havia sido publicado antes e depois retorna 404 em janeiro -> DEVE falhar e alertar Sentry!
    modo2026 = "404";
    await assertRejects(
      () =>
        sincronizarHistoricoInmet({
          clienteR2: r2,
          clienteDrive: drive,
          bucketHistorico: BUCKET,
          pastaRaizDriveId: raiz.id,
          agora: new Date("2026-01-05T07:00:00.000Z"),
          urlBaseInmet: base,
          relatorSentry: sentry,
          dsnSentry: "https://pub@o1.ingest.sentry.io/1",
        }),
      Error,
      "HTTP 404",
    );
    assertEquals(sentry.eventos.length, 1);
    assertEquals(sentry.eventos[0].servico, SERVICO_SENTRY_INMET);
    modo2026 = "ok";

    // Regressão Fail-Fast: ano nunca publicado retornando 404 a partir de março -> DEVE falhar e alertar Sentry!
    await assertRejects(
      () =>
        sincronizarHistoricoInmet({
          clienteR2: r2,
          clienteDrive: drive,
          bucketHistorico: BUCKET,
          pastaRaizDriveId: raiz.id,
          agora: new Date("2027-03-01T07:00:00.000Z"),
          urlBaseInmet: base,
          relatorSentry: sentry,
          dsnSentry: "https://pub@o1.ingest.sentry.io/1",
        }),
      Error,
      "HTTP 404",
    );
    assertEquals(sentry.eventos.length, 2);

    // Estado preservou atualização concorrente externa (2026-12-11) sem lost update!
    const estadoFinal = JSON.parse(
      new TextDecoder().decode(
        (await r2.baixarObjeto(BUCKET, CHAVE_ESTADO_ARQUIVAMENTO_FRIO))!,
      ),
    ) as EstadoArquivamentoFrioR2;
    assertEquals(estadoFinal.ultima_data_arquivada_drive_utc, "2026-12-11");
    assertEquals(estadoFinal.datas_arquivadas_drive, [
      "2026-12-10",
      "2026-12-11",
    ]);
    assertEquals(
      estadoFinal.inmet_por_ano["2026"].nome_arquivo,
      "inmet_2026_20260103.zip",
    );

    // Entrypoint CLI: env ausente reporta ao Sentry e execução válida completa com sucesso
    const sentryCli = new RelatorSentryFake();
    await assertRejects(
      () =>
        executarCliSincronizarInmet({
          obterEnv: (k) =>
            k === "SENTRY_DSN"
              ? "https://pub@o1.ingest.sentry.io/1"
              : undefined,
          relatorSentry: sentryCli,
        }),
      Error,
      "R2_DINAMICO_ACCOUNT_ID",
    );
    assertEquals(sentryCli.eventos.length, 1);
    assertEquals(sentryCli.eventos[0].servico, SERVICO_SENTRY_INMET);

    const envOk: Record<string, string> = {
      R2_DINAMICO_ACCOUNT_ID: "acc",
      R2_DINAMICO_ACCESS_KEY_ID: "ak",
      R2_DINAMICO_SECRET_ACCESS_KEY: "sk",
      GOOGLE_DRIVE_CLIENT_ID: "cid",
      GOOGLE_DRIVE_CLIENT_SECRET: "csec",
      GOOGLE_DRIVE_REFRESH_TOKEN: "rtok",
      GOOGLE_DRIVE_PASTA_RAIZ_ID: raiz.id,
      SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
    };
    const resCli = await executarCliSincronizarInmet({
      obterEnv: (k) => envOk[k],
      criarClienteR2: () => r2,
      criarClienteDrive: () => drive,
      urlBaseInmet: base,
      agora: new Date("2026-03-10T07:00:00.000Z"),
      relatorSentry: sentryCli,
    });
    assertEquals(resCli.anosConsultados, [2026]);
    assertEquals(resCli.anosInalterados, [2026]);
  } finally {
    servidor.closeAllConnections?.();
    servidor.close();
  }
});

Deno.test("sincronizar_inmet_historico (Caos): rejeita HEAD 200 sem metadados, HTML 200 disfarçado e ZIP truncado sem EOCD reportando ao Sentry", async () => {
  // Validação pura de ZIP
  let falhouHtml = false;
  try {
    validarIntegridadeZip(new TextEncoder().encode("<html>erro</html>"), null);
  } catch {
    falhouHtml = true;
  }
  assert(falhouHtml);

  let falhouEocd = false;
  try {
    // Começa com PK\x03\x04 mas truncado sem EOCD PK\x05\x06!
    validarIntegridadeZip(
      new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]),
      null,
    );
  } catch {
    falhouEocd = true;
  }
  assert(falhouEocd);

  let falhouTamanho = false;
  try {
    const zip = criarZipValidoMinimo("abc");
    validarIntegridadeZip(zip, zip.byteLength + 10);
  } catch {
    falhouTamanho = true;
  }
  assert(falhouTamanho);

  const r2 = new ClienteR2DataLakeFake();
  const drive = new ClienteGoogleDriveFake();
  const sentry = new RelatorSentryFake();
  const raiz = await drive.criarPastaRaiz("aresta-clima-historico");

  let modo: "head_vazio" | "zip_truncado" | "get_503" = "head_vazio";
  const servidor = http.createServer((req, res) => {
    res.setHeader("connection", "close");
    if (modo === "head_vazio") {
      res.writeHead(200).end();
      return;
    }
    if (req.method === "HEAD") {
      res.writeHead(200, { "last-modified": "Sat, 26 Dec 2026 07:00:00 GMT" })
        .end();
      return;
    }
    if (modo === "get_503") {
      res.writeHead(503).end();
      return;
    }
    const truncado = new Uint8Array(64);
    truncado.set([0x50, 0x4b, 0x03, 0x04], 0);
    res.writeHead(200).end(truncado);
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${
    (servidor.address() as { port: number }).port
  }`;

  try {
    await assertRejects(
      () =>
        sincronizarHistoricoInmet({
          clienteR2: r2,
          clienteDrive: drive,
          bucketHistorico: BUCKET,
          pastaRaizDriveId: raiz.id,
          agora: new Date("2026-12-26T07:00:00.000Z"),
          urlBaseInmet: base,
          relatorSentry: sentry,
          dsnSentry: "https://pub@o1.ingest.sentry.io/1",
        }),
      Error,
      "metadados",
    );

    modo = "zip_truncado";
    await assertRejects(
      () =>
        sincronizarHistoricoInmet({
          clienteR2: r2,
          clienteDrive: drive,
          bucketHistorico: BUCKET,
          pastaRaizDriveId: raiz.id,
          agora: new Date("2026-12-26T07:00:00.000Z"),
          urlBaseInmet: base,
          relatorSentry: sentry,
          dsnSentry: "https://pub@o1.ingest.sentry.io/1",
        }),
      Error,
      "EOCD",
    );

    modo = "get_503";
    await assertRejects(
      () =>
        sincronizarHistoricoInmet({
          clienteR2: r2,
          clienteDrive: drive,
          bucketHistorico: BUCKET,
          pastaRaizDriveId: raiz.id,
          agora: new Date("2026-12-26T07:00:00.000Z"),
          urlBaseInmet: base,
          relatorSentry: sentry,
          dsnSentry: "https://pub@o1.ingest.sentry.io/1",
        }),
      Error,
      "HTTP 503",
    );
    assertEquals(drive.uploadsExecutados, 0);
    assertEquals(sentry.eventos.length, 3);
  } finally {
    servidor.closeAllConnections?.();
    servidor.close();
  }
});
