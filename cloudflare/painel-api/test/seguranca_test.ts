// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertThrows } from "@std/assert";
import {
  CABECALHOS_SEGURANCA_PAINEL,
  compararSegredoTempoConstante,
  extrairBearerToken,
  formatarDataUtc,
  LIMITE_DIAS_CONSULTA_SAUDE,
  removerBarrasFinais,
  resolverIntervaloDatasUtc,
  responderErroPainel,
  responderJsonPainel,
  responderTextoPainel,
} from "../src/seguranca.ts";

Deno.test("seguranca: compararSegredoTempoConstante aceita iguais e rejeita diferentes ou tamanhos distintos", () => {
  assertEquals(compararSegredoTempoConstante("segredo-123", "segredo-123"), true);
  assertEquals(compararSegredoTempoConstante("segredo-123", "segredo-124"), false);
  assertEquals(compararSegredoTempoConstante("segredo-123", "curto"), false);
  assertEquals(compararSegredoTempoConstante("", ""), false);
  assertEquals(removerBarrasFinais("https://a.com///"), "https://a.com");
  assertEquals(removerBarrasFinais("https://a.com"), "https://a.com");
});

Deno.test("seguranca: extrairBearerToken extrai token limpo e retorna null quando ausente ou malformado", () => {
  const reqValida = new Request("https://painel.arestaclimb.com/api/v1/painel/sessao", {
    headers: { Authorization: "Bearer   jwt-abc-123  " },
  });
  assertEquals(extrairBearerToken(reqValida), "jwt-abc-123");

  const reqSemAuth = new Request("https://painel.arestaclimb.com/api/v1/painel/sessao");
  assertEquals(extrairBearerToken(reqSemAuth), null);

  const reqOutroEsquema = new Request("https://painel.arestaclimb.com/api/v1/painel/sessao", {
    headers: { Authorization: "Basic dXNlcjpwYXNz" },
  });
  assertEquals(extrairBearerToken(reqOutroEsquema), null);

  const reqVazio = new Request("https://painel.arestaclimb.com/api/v1/painel/sessao", {
    headers: { Authorization: "Bearer   " },
  });
  assertEquals(extrairBearerToken(reqVazio), null);
});

Deno.test("seguranca: responderJsonPainel, responderErroPainel e responderTextoPainel aplicam cabecalhos anti-indexacao", async () => {
  const resJson = responderJsonPainel({ ok: true }, 202);
  assertEquals(resJson.status, 202);
  assertEquals(resJson.headers.get("Content-Type"), "application/json; charset=utf-8");
  for (const [k, v] of Object.entries(CABECALHOS_SEGURANCA_PAINEL)) {
    assertEquals(resJson.headers.get(k), v);
  }
  assertEquals(await resJson.json(), { ok: true });

  const resErro = responderErroPainel("NAO_AUTORIZADO", "Acesso negado", 403, "Sem papel");
  assertEquals(resErro.status, 403);
  assertEquals(await resErro.json(), {
    codigo: "NAO_AUTORIZADO",
    erro: "Acesso negado",
    detalhes: "Sem papel",
  });

  const resErroSemDetalhes = responderErroPainel("NAO_AUTENTICADO", "Token ausente", 401);
  assertEquals(await resErroSemDetalhes.json(), {
    codigo: "NAO_AUTENTICADO",
    erro: "Token ausente",
  });

  const resTexto = responderTextoPainel("User-agent: *\nDisallow: /\n");
  assertEquals(resTexto.status, 200);
  assertEquals(resTexto.headers.get("Content-Type"), "text/plain; charset=utf-8");
  assertEquals(resTexto.headers.get("X-Robots-Tag"), "noindex, nofollow, noarchive");
  assertEquals(await resTexto.text(), "User-agent: *\nDisallow: /\n");
});

Deno.test("seguranca: resolverIntervaloDatasUtc usa janela padrao de 7 dias e lista datas UTC inclusivas", () => {
  const agora = new Date("2026-12-26T15:00:00Z");
  assertEquals(formatarDataUtc(agora), "2026-12-26");

  const padrao = resolverIntervaloDatasUtc(null, null, agora);
  assertEquals(padrao.inicio, "2026-12-20");
  assertEquals(padrao.fim, "2026-12-26");
  assertEquals(padrao.datasUtc.length, 7);

  const explicito = resolverIntervaloDatasUtc("2026-12-24", "2026-12-26", agora);
  assertEquals(explicito.datasUtc, ["2026-12-24", "2026-12-25", "2026-12-26"]);

  const limiteExato = resolverIntervaloDatasUtc("2026-09-28", "2026-12-26", agora);
  assertEquals(limiteExato.datasUtc.length, LIMITE_DIAS_CONSULTA_SAUDE);
});

Deno.test("seguranca: resolverIntervaloDatasUtc rejeita datas invalidas, invertidas ou acima de 90 dias", () => {
  const agora = new Date("2026-12-26T15:00:00Z");

  assertThrows(
    () => resolverIntervaloDatasUtc("2026-02-30", "2026-03-01", agora),
    Error,
    "Data inválida",
  );
  assertThrows(
    () => resolverIntervaloDatasUtc("26/12/2026", "2026-12-26", agora),
    Error,
    "formato AAAA-MM-DD",
  );
  assertThrows(
    () => resolverIntervaloDatasUtc("2026-12-26", "2026-12-25", agora),
    Error,
    "anterior ou igual",
  );
  assertThrows(
    () => resolverIntervaloDatasUtc("2026-09-27", "2026-12-26", agora),
    Error,
    "limite máximo de 90 dias",
  );
});
