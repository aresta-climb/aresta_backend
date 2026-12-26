// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals } from "@std/assert";
import {
  extrairTokenBearer,
  validarAutenticacaoProxy,
} from "../src/autenticacao_proxy.ts";

Deno.test("autenticacao_proxy: extrairTokenBearer extrai token valido ignorando caixa do esquema e espacos", () => {
  assertEquals(extrairTokenBearer("Bearer segredo-123"), "segredo-123");
  assertEquals(extrairTokenBearer("bearer   abc.def_456  "), "abc.def_456");
  assertEquals(extrairTokenBearer(null), null);
  assertEquals(extrairTokenBearer(""), null);
  assertEquals(extrairTokenBearer("Basic dXNlcjpwYXNz"), null);
  assertEquals(extrairTokenBearer("Bearer   "), null);
});

Deno.test("autenticacao_proxy: retorna HTTP 500 Fail-Fast quando CEMADEN_PROXY_TOKEN nao esta configurado", async () => {
  const req = new Request("https://cemaden-proxy.arestaclimb.com/v1/cemaden/lote?ufs=MG", {
    headers: { Authorization: "Bearer qualquer-coisa" },
  });

  const resAusente = await validarAutenticacaoProxy(req, undefined);
  assertEquals(resAusente.ok, false);
  if (!resAusente.ok) {
    assertEquals(resAusente.status, 500);
    assertEquals(resAusente.erroConfiguracao, true);
  }

  const resVazio = await validarAutenticacaoProxy(req, "   ");
  assertEquals(resVazio.ok, false);
  if (!resVazio.ok) {
    assertEquals(resVazio.status, 500);
    assertEquals(resVazio.erroConfiguracao, true);
  }
});

Deno.test("autenticacao_proxy: retorna HTTP 401 quando cabecalho Authorization falta ou token diverge", async () => {
  const reqSemHeader = new Request("https://cemaden-proxy.arestaclimb.com/v1/cemaden/lote?ufs=MG");
  const r1 = await validarAutenticacaoProxy(reqSemHeader, "segredo-oficial");
  assertEquals(r1.ok, false);
  if (!r1.ok) {
    assertEquals(r1.status, 401);
    assertEquals(r1.erroConfiguracao, false);
  }

  const reqTokenCurto = new Request("https://cemaden-proxy.arestaclimb.com/v1/cemaden/lote?ufs=MG", {
    headers: { Authorization: "Bearer curto" },
  });
  const r2 = await validarAutenticacaoProxy(reqTokenCurto, "segredo-oficial-muito-maior");
  assertEquals(r2.ok, false);
  if (!r2.ok) {
    assertEquals(r2.status, 401);
    assertEquals(r2.erroConfiguracao, false);
  }

  const reqMesmoTamanhoErrado = new Request("https://cemaden-proxy.arestaclimb.com/v1/cemaden/lote?ufs=MG", {
    headers: { Authorization: "Bearer segredo-oficiaX" },
  });
  const r3 = await validarAutenticacaoProxy(reqMesmoTamanhoErrado, "segredo-oficial");
  assertEquals(r3.ok, false);
  if (!r3.ok) {
    assertEquals(r3.status, 401);
    assertEquals(r3.erroConfiguracao, false);
  }
});

Deno.test("autenticacao_proxy: autoriza requisicao quando token Bearer corresponde exatamente ao segredo configurado", async () => {
  const req = new Request("https://cemaden-proxy.arestaclimb.com/v1/cemaden/lote?ufs=MG", {
    headers: { Authorization: "Bearer segredo-super-seguro-2026" },
  });

  const res = await validarAutenticacaoProxy(req, "  segredo-super-seguro-2026  ");
  assertEquals(res, { ok: true });
});
