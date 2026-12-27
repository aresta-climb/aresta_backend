// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import "@supabase/functions-js/edge-runtime.d.ts";
import { handleRequest, type OpcoesAppFeedback } from "./handler.ts";

/**
 * Ponto de entrada HTTP da Edge Function `app-feedback`.
 */
export function executarEntradaAppFeedback(
  requisicao: Request,
  opcoes?: OpcoesAppFeedback,
): Promise<Response> {
  return handleRequest(requisicao, opcoes);
}

if (import.meta.main) {
  Deno.serve((req) => executarEntradaAppFeedback(req));
}
