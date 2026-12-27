// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Entrypoint do Cloudflare Worker `aresta-painel-api` (`fetch` + `scheduled`)
 * encapsulado com `@sentry/cloudflare` e sanitização de cabeçalhos sensíveis.
 */

import * as Sentry from "@sentry/cloudflare";
import type { ContextoExecucaoAssincrona } from "../../../supabase/functions/compartilhado/relator_sentry.ts";
import {
  type AmbientePainelApi,
  executarCronUptimePainel,
  processarRequisicaoPainel,
} from "./roteador_painel.ts";

export interface EventoAgendadoWorker {
  scheduledTime: number;
  cron: string;
}

/** Constrói opções do `@sentry/cloudflare` removendo credenciais antes do envio. */
export function criarOpcoesSentry(env: AmbientePainelApi) {
  return {
    dsn: env.SENTRY_DSN,
    environment: env.SENTRY_ENVIRONMENT ?? "producao",
    beforeSend(event: Sentry.ErrorEvent) {
      if (event.request?.headers) {
        delete event.request.headers["authorization"];
        delete event.request.headers["cookie"];
        delete event.request.headers["x-api-key"];
        delete event.request.headers["cf-access-client-id"];
        delete event.request.headers["cf-access-client-secret"];
        delete event.request.headers["cf-access-jwt-assertion"];
      }
      return event;
    },
  };
}

/** Objeto manipulador desacoplado para teste direto de `fetch` e `scheduled`. */
export const manipuladorWorkerPainel = {
  fetch(
    req: Request,
    env: AmbientePainelApi,
    ctx?: ContextoExecucaoAssincrona,
  ): Promise<Response> {
    return processarRequisicaoPainel(req, env, ctx);
  },
  scheduled(
    _evento: EventoAgendadoWorker,
    env: AmbientePainelApi,
    ctx?: ContextoExecucaoAssincrona,
  ): Promise<void> {
    return executarCronUptimePainel(env, ctx);
  },
};

export default Sentry.withSentry(criarOpcoesSentry, manipuladorWorkerPainel);
