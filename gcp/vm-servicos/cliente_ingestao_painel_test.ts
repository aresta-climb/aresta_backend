// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals } from "@std/assert";
import {
  type RequisicaoIngestaoVmGcp,
  ROTA_INGERIR_METRICAS_VM_GCP,
  URL_SERVIDOR_PADRAO as URL_PAINEL_CANONICA,
} from "../../aresta_api/openapi/generated/ts/painel.ts";
import {
  ClienteIngestaoPainelHttp,
  montarSnapshotIngestaoPainel,
  URL_INGESTAO_VM_PAINEL_PADRAO,
} from "./cliente_ingestao_painel.ts";

Deno.test("cliente_ingestao_painel: mantem paridade estrita com RequisicaoIngestaoVmGcp e URL canonica de aresta_api", () => {
  assertEquals(
    URL_INGESTAO_VM_PAINEL_PADRAO,
    `${URL_PAINEL_CANONICA}${ROTA_INGERIR_METRICAS_VM_GCP}`,
  );

  // Checagem estática e estrutural de paridade contra o DTO gerado de aresta_api
  const payload: RequisicaoIngestaoVmGcp = montarSnapshotIngestaoPainel(
    {
      memoria: { percentualUso: 50.0 },
      disco: { percentualUso: 40.0 },
      carga: { media1m: 0.3, media5m: 0.2, media15m: 0.1 },
      containers: {
        saudaveis: ["ntfy", "waha"],
        degradados: [{ nome: "cloudflared", estado: "exited", status: "Exited (1)" }],
      },
    },
    "2026-12-26T00:15:00Z",
  );

  assertEquals(payload, {
    ts: "2026-12-26T00:15:00Z",
    ram_pct: 50.0,
    disco_pct: 40.0,
    load_1m: 0.3,
    load_5m: 0.2,
    load_15m: 0.1,
    containers_saudaveis: 2,
    containers_degradados: [
      { nome: "cloudflared", estado: "exited", detalhe: "Exited (1)" },
    ],
  });
});

Deno.test("cliente_ingestao_painel: envia POST autenticado com AbortSignal.timeout e retorna erro sem lancar em falha HTTP ou rede", async () => {
  let metodo = "";
  let auth = "";
  let temSignal = false;
  const cliente = new ClienteIngestaoPainelHttp();

  const ok = await cliente.enviarSnapshot({
    urlDestino: URL_INGESTAO_VM_PAINEL_PADRAO,
    token: "segredo-64",
    snapshot: {
      ts: "2026-12-26T00:15:00Z",
      ram_pct: 50,
      disco_pct: 40,
      load_1m: 0.1,
      load_5m: 0.1,
      load_15m: 0.1,
      containers_saudaveis: 5,
      containers_degradados: [],
    },
    fetchFn: (_url, init) => {
      metodo = init?.method ?? "";
      auth = new Headers(init?.headers).get("Authorization") ?? "";
      temSignal = init?.signal instanceof AbortSignal;
      return Promise.resolve(new Response('{"aceito":true}', { status: 202 }));
    },
  });
  assertEquals(ok, { enviado: true, statusHttp: 202, erro: null });
  assertEquals(metodo, "POST");
  assertEquals(auth, "Bearer segredo-64");
  assertEquals(temSignal, true);

  const erroHttp = await cliente.enviarSnapshot({
    urlDestino: URL_INGESTAO_VM_PAINEL_PADRAO,
    token: "segredo-64",
    snapshot: {
      ts: "2026-12-26T00:15:00Z",
      ram_pct: 50,
      disco_pct: 40,
      load_1m: 0.1,
      load_5m: 0.1,
      load_15m: 0.1,
      containers_saudaveis: 5,
      containers_degradados: [],
    },
    fetchFn: () => Promise.resolve(new Response("unauthorized", { status: 401 })),
  });
  assertEquals(erroHttp, { enviado: false, statusHttp: 401, erro: "HTTP 401" });

  const erroRede = await cliente.enviarSnapshot({
    urlDestino: URL_INGESTAO_VM_PAINEL_PADRAO,
    token: "segredo-64",
    snapshot: {
      ts: "2026-12-26T00:15:00Z",
      ram_pct: 50,
      disco_pct: 40,
      load_1m: 0.1,
      load_5m: 0.1,
      load_15m: 0.1,
      containers_saudaveis: 5,
      containers_degradados: [],
    },
    fetchFn: () => Promise.reject(new Error("timeout painel")),
  });
  assertEquals(erroRede, { enviado: false, statusHttp: null, erro: "timeout painel" });
});
