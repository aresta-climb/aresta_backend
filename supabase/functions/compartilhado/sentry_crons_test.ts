// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assert, assertEquals } from "@std/assert";
import http from "node:http";
import {
  enviarCheckInSentryCrons,
  gerarIdCheckInSentry,
  RelatorSentryCrons,
} from "./sentry_crons.ts";
import { RelatorSentryCronsFake } from "./sentry_crons_fake.ts";

Deno.test("sentry_crons: envia envelope HTTP type=check_in com monitor_config e duração para servidor Sentry local", async () => {
  const envelopesRecebidos: Array<{
    caminho: string;
    contentType: string;
    corpo: string;
  }> = [];
  let statusResposta = 200;

  const servidor = http.createServer(async (req, res) => {
    const pedacos: Uint8Array[] = [];
    for await (const c of req) pedacos.push(c as Uint8Array);
    envelopesRecebidos.push({
      caminho: req.url ?? "",
      contentType: String(req.headers["content-type"] ?? ""),
      corpo: Buffer.concat(pedacos).toString("utf-8"),
    });
    res.writeHead(statusResposta).end();
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const porta = (servidor.address() as { port: number }).port;
  const dsnLocal = `http://chavepub@127.0.0.1:${porta}/99`;

  try {
    const relator = new RelatorSentryCrons();
    const id = gerarIdCheckInSentry();
    assertEquals(id.length, 32);

    const semDsn = await relator.enviarCheckIn({
      dsn: "invalido",
      monitorSlug: "atualizar-dados-dinamicos",
      checkInId: id,
      status: "in_progress",
    });
    assertEquals(semDsn, false);

    const enviadoInicio = await relator.enviarCheckIn({
      dsn: dsnLocal,
      monitorSlug: "atualizar-dados-dinamicos",
      checkInId: id,
      status: "in_progress",
      ambiente: "producao",
      expressaoCron: "3-59/10 * * * *",
    });
    assertEquals(enviadoInicio, true);

    const enviadoFim = await relator.enviarCheckIn({
      dsn: dsnLocal,
      monitorSlug: "atualizar-dados-dinamicos",
      checkInId: id,
      status: "ok",
      duracaoSegundos: 2.35,
    });
    assertEquals(enviadoFim, true);

    assertEquals(envelopesRecebidos.length, 2);
    assertEquals(envelopesRecebidos[0].caminho, "/api/99/envelope/");
    assertEquals(
      envelopesRecebidos[0].contentType,
      "application/x-sentry-envelope",
    );

    const linhas0 = envelopesRecebidos[0].corpo.trim().split("\n");
    assertEquals(linhas0.length, 3);
    assertEquals(JSON.parse(linhas0[1]).type, "check_in");
    const payload0 = JSON.parse(linhas0[2]);
    assertEquals(payload0.check_in_id, id);
    assertEquals(payload0.monitor_slug, "atualizar-dados-dinamicos");
    assertEquals(payload0.status, "in_progress");
    assertEquals(payload0.environment, "producao");
    assertEquals(payload0.monitor_config.schedule.type, "crontab");
    assertEquals(payload0.monitor_config.schedule.value, "3-59/10 * * * *");

    const payload1 = JSON.parse(envelopesRecebidos[1].corpo.trim().split("\n")[2]);
    assertEquals(payload1.status, "ok");
    assertEquals(payload1.duration, 2.35);

    statusResposta = 500;
    const erroHttp = await relator.enviarCheckIn({
      dsn: dsnLocal,
      monitorSlug: "atualizar-dados-dinamicos",
      checkInId: id,
      status: "error",
    });
    assertEquals(erroHttp, false);

    let sinalRecebido: AbortSignal | null | undefined;
    const erroRede = await relator.enviarCheckIn({
      dsn: dsnLocal,
      monitorSlug: "atualizar-dados-dinamicos",
      checkInId: id,
      status: "error",
      fetchFn: (_input, init) => {
        sinalRecebido = init?.signal;
        return Promise.reject(new Error("sem rede"));
      },
    });
    assertEquals(erroRede, false);
    assert(sinalRecebido instanceof AbortSignal);

    const fake = new RelatorSentryCronsFake();
    const viaHelper = await enviarCheckInSentryCrons(
      {
        dsn: dsnLocal,
        monitorSlug: "atualizar-dados-dinamicos",
        checkInId: id,
        status: "ok",
      },
      fake,
    );
    assert(viaHelper);
    assertEquals(fake.checkIns.length, 1);
  } finally {
    servidor.close();
  }
});
