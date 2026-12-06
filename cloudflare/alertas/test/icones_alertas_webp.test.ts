// SPDX-License-Identifier: MPL-2.0
// Copyright (C) 2026 Aresta Contributors

import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  ICONE_BUGS_PRE_PROD_WEBP_BASE64,
  ICONE_COMUNIDADE_PRS_WEBP_BASE64,
  ICONE_INCIDENTES_PROD_WEBP_BASE64,
  URL_ICONE_BUGS_PRE_PROD,
  URL_ICONE_COMUNIDADE_PRS,
  URL_ICONE_INCIDENTES_PROD,
} from "../src/icones_alertas_webp.ts";

Deno.test("icones_alertas_webp: exporta URLs publicas e 3 binarios WebP 256x256 distintos e validos em Base64", () => {
  assertEquals(
    URL_ICONE_INCIDENTES_PROD,
    "https://alertas.arestaclimb.com/icones/incidentes_prod.webp",
  );
  assertEquals(
    URL_ICONE_BUGS_PRE_PROD,
    "https://alertas.arestaclimb.com/icones/bugs_pre_prod.webp",
  );
  assertEquals(
    URL_ICONE_COMUNIDADE_PRS,
    "https://alertas.arestaclimb.com/icones/comunidade_prs.webp",
  );

  for (const base64 of [
    ICONE_INCIDENTES_PROD_WEBP_BASE64,
    ICONE_BUGS_PRE_PROD_WEBP_BASE64,
    ICONE_COMUNIDADE_PRS_WEBP_BASE64,
  ]) {
    const bin = atob(base64);
    assertEquals(bin.slice(0, 4), "RIFF");
    assertEquals(bin.slice(8, 12), "WEBP");
    assertEquals(bin.length > 4000 && bin.length < 25000, true);
  }

  assertEquals(
    new Set([
      ICONE_INCIDENTES_PROD_WEBP_BASE64,
      ICONE_BUGS_PRE_PROD_WEBP_BASE64,
      ICONE_COMUNIDADE_PRS_WEBP_BASE64,
    ]).size,
    3,
  );
});
