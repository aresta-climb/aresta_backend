// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import { ClienteAnalyticsPainelFake } from "./cliente_ga4_umami_fake.ts";

Deno.test("cliente_ga4_umami_fake: retorna panorama e croqui respeitando normalizarHistorico e erroForcado", async () => {
  const fake = new ClienteAnalyticsPainelFake();

  const panoNorm = await fake.consultarPanorama({
    inicio: "2026-12-01",
    fim: "2026-12-26",
    normalizarHistorico: true,
    papel: "admin",
  });
  const panoBruto = await fake.consultarPanorama({
    inicio: "2026-12-01",
    fim: "2026-12-26",
    normalizarHistorico: false,
    papel: "admin",
  });

  assertEquals(panoNorm.historico_normalizado, true);
  assertEquals(panoBruto.historico_normalizado, false);
  assertEquals(panoNorm.umami_web?.pageviews, 420);
  assertEquals(panoNorm.umami_aresta_cc?.pageviews, 140);
  fake.umamiArestaCcErro = "Umami aresta.cc indisponível";
  const panoCcErro = await fake.consultarPanorama({
    inicio: "2026-12-01",
    fim: "2026-12-26",
    normalizarHistorico: true,
    papel: "admin",
  });
  assertEquals(panoCcErro.umami_aresta_cc, null);
  assertEquals(panoCcErro.umami_aresta_cc_erro, "Umami aresta.cc indisponível");
  fake.umamiArestaCcErro = null;
  assertEquals(
    (panoBruto.croquis_abertos.valor_atual ?? 0) >
      (panoNorm.croquis_abertos.valor_atual ?? 0),
    true,
  );
  assertEquals(fake.chamadasPanorama.length, 3);

  const croqui = await fake.consultarCroqui("br_mg_cipo", {
    inicio: "2026-12-01",
    fim: "2026-12-26",
    normalizarHistorico: true,
    papel: "autor_croqui",
  });
  assertEquals(croqui.croqui_id, "br_mg_cipo");
  assertEquals(croqui.historico_normalizado, true);
  assertEquals(fake.chamadasCroqui.length, 1);

  fake.erroForcado = "GA4 indisponivel no fake";
  await assertRejects(
    () =>
      fake.consultarPanorama({
        inicio: "2026-12-01",
        fim: "2026-12-26",
        normalizarHistorico: true,
        papel: "admin",
      }),
    Error,
    "GA4 indisponivel no fake",
  );
  await assertRejects(
    () =>
      fake.consultarCroqui("br_mg_cipo", {
        inicio: "2026-12-01",
        fim: "2026-12-26",
        normalizarHistorico: true,
        papel: "admin",
      }),
    Error,
    "GA4 indisponivel no fake",
  );
});
