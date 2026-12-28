// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals } from "@std/assert";
import http from "node:http";
import { ClienteSentryCrons } from "./cliente_sentry_crons.ts";

Deno.test("cliente_sentry_crons: envia envelopes check_in com monitor_config e trata DSN ausente ou falha HTTP sem propagar", async () => {
  const envelopesRecebidos: string[] = [];
  let statusResposta = 200;

  const servidor = http.createServer(async (req, res) => {
    res.setHeader("connection", "close");
    const pedacos: Uint8Array[] = [];
    for await (const c of req) pedacos.push(c as Uint8Array);
    envelopesRecebidos.push(Buffer.concat(pedacos).toString("utf-8"));
    assertEquals(req.url, "/api/42/envelope/");
    assertEquals(req.headers["content-type"], "application/x-sentry-envelope");
    res.writeHead(statusResposta).end("{}");
  });

  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  const porta = (servidor.address() as { port: number }).port;
  const dsnLocal = `http://chavepub@127.0.0.1:${porta}/42`;

  try {
    const cliente = new ClienteSentryCrons();

    // DSN ausente ou inválido retorna false sem rede
    assertEquals(
      await cliente.enviarCheckIn({
        dsn: undefined,
        monitorSlug: "aresta-backend-backup-diario-drive",
        checkInId: "1".repeat(32),
        status: "in_progress",
      }),
      false,
    );

    const okInicio = await cliente.enviarCheckIn({
      dsn: dsnLocal,
      monitorSlug: "aresta-backend-backup-diario-drive",
      checkInId: "a".repeat(32),
      status: "in_progress",
      monitorConfig: {
        schedule: { type: "crontab", value: "0 5 * * *" },
        checkinMarginMinutos: 120,
        maxRuntimeMinutos: 60,
      },
    });
    assertEquals(okInicio, true);

    const okFim = await cliente.enviarCheckIn({
      dsn: dsnLocal,
      monitorSlug: "aresta-backend-backup-diario-drive",
      checkInId: "a".repeat(32),
      status: "ok",
      ambiente: "producao",
      duracaoSegundos: 12.5,
    });
    assertEquals(okFim, true);

    const linhasInicio = envelopesRecebidos[0].trim().split("\n");
    const headerItem = JSON.parse(linhasInicio[1]);
    const payloadInicio = JSON.parse(linhasInicio[2]);
    assertEquals(headerItem.type, "check_in");
    assertEquals(payloadInicio.check_in_id, "a".repeat(32));
    assertEquals(payloadInicio.monitor_slug, "aresta-backend-backup-diario-drive");
    assertEquals(payloadInicio.status, "in_progress");
    assertEquals(payloadInicio.monitor_config, {
      schedule: { type: "crontab", value: "0 5 * * *" },
      checkin_margin: 120,
      max_runtime: 60,
      timezone: "Etc/UTC",
    });

    const payloadFim = JSON.parse(envelopesRecebidos[1].trim().split("\n")[2]);
    assertEquals(payloadFim.status, "ok");
    assertEquals(payloadFim.duration, 12.5);
    assertEquals(payloadFim.environment, "producao");

    statusResposta = 503;
    assertEquals(
      await cliente.enviarCheckIn({
        dsn: dsnLocal,
        monitorSlug: "aresta-backend-backup-diario-drive",
        checkInId: "a".repeat(32),
        status: "error",
      }),
      false,
    );

    // Erro de rede capturado retorna false
    assertEquals(
      await cliente.enviarCheckIn({
        dsn: dsnLocal,
        monitorSlug: "aresta-backend-backup-diario-drive",
        checkInId: "a".repeat(32),
        status: "error",
        fetchFn: () => Promise.reject(new Error("sem rede")),
      }),
      false,
    );
  } finally {
    servidor.closeAllConnections?.();
    servidor.close();
  }
});
