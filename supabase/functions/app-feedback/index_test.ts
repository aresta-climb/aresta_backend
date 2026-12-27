// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals } from "@std/assert";
import { ControladorRateLimit } from "./handler.ts";
import { executarEntradaAppFeedback } from "./index.ts";

Deno.test("app-feedback index: encaminha OPTIONS e POST autenticado para o handler", async () => {
  const resOpt = await executarEntradaAppFeedback(
    new Request("http://localhost/app-feedback", { method: "OPTIONS" }),
  );
  assertEquals(resOpt.status, 200);
  assertEquals(resOpt.headers.get("Access-Control-Allow-Origin"), "*");

  const resSemAppCheck = await executarEntradaAppFeedback(
    new Request("http://localhost/app-feedback", {
      method: "POST",
      body: new FormData(),
    }),
    {
      rateLimiter: new ControladorRateLimit(),
      env: { SKIP_APP_CHECK_VERIFICATION: "false" },
    },
  );
  assertEquals(resSemAppCheck.status, 403);
});
