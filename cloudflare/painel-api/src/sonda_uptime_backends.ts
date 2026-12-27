// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Sonda concorrente de disponibilidade e latência dos 13 alvos canônicos do ecossistema
 * Aresta Climb executada a cada 5 minutos pelo Worker `aresta-painel-api`.
 */

import {
  ROTA_VERIFICAR_SAUDE_CATALOGO,
  URL_SERVIDOR_PADRAO as URL_CATALOGO_CANONICA,
} from "../../../aresta_api/openapi/generated/ts/catalogo.ts";
import { ROTA_VERIFICAR_SAUDE_APP_LINKS } from "../../../aresta_api/openapi/generated/ts/app_links.ts";
import {
  ROTA_VERIFICAR_SAUDE_CEMADEN_PROXY,
  URL_SERVIDOR_PADRAO as URL_CEMADEN_PROXY_CANONICA,
} from "../../../aresta_api/openapi/generated/ts/cemaden_proxy.ts";
import { ROTA_VERIFICAR_SAUDE_FEEDBACK } from "../../../aresta_api/openapi/generated/ts/feedback.ts";
import {
  ROTA_VERIFICAR_SAUDE_PREVIA,
  URL_SERVIDOR_PADRAO as URL_PREVIA_CANONICA,
} from "../../../aresta_api/openapi/generated/ts/previa.ts";
import {
  URL_SERVIDOR_PADRAO as URL_FIXALOG_CANONICA,
} from "../../../aresta_api/openapi/generated/ts/fixalog.ts";
import {
  ROTA_OBTER_INDICE_DINAMICO,
  URL_SERVIDOR_PADRAO as URL_DINAMICO_CANONICA,
} from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import {
  URL_SERVIDOR_PADRAO as URL_SERVING_CANONICA,
} from "../../../aresta_api/openapi/generated/ts/midia_perfil.ts";
import type {
  LinhaLogUptimeBackends,
  ResultadoSondaAlvo,
} from "../../../aresta_api/openapi/generated/ts/painel.ts";
import type { InterfaceClienteSupabasePainel } from "./cliente_supabase_painel.ts";

export const TIMEOUT_SONDA_UPTIME_MS = 5_000;

export interface DefinicaoAlvoSondaHttp {
  id: string;
  url: string;
  metodo: "GET" | "HEAD";
}

/** 12 alvos HTTP externos + 13º alvo autenticado (`supabase-postgres`) via RPC. */
export const ALVOS_SONDA_HTTP_CANONICOS: readonly DefinicaoAlvoSondaHttp[] = [
  {
    id: "aresta-catalogo",
    url: `${URL_CATALOGO_CANONICA}${ROTA_VERIFICAR_SAUDE_CATALOGO}`,
    metodo: "GET",
  },
  {
    id: "aresta-app-links",
    url: `https://aresta.cc${ROTA_VERIFICAR_SAUDE_APP_LINKS}`,
    metodo: "GET",
  },
  {
    id: "aresta-feedback-gateway",
    url: `https://feedback.arestaclimb.com${ROTA_VERIFICAR_SAUDE_FEEDBACK}`,
    metodo: "GET",
  },
  {
    id: "aresta-previa-relay",
    url: `${URL_PREVIA_CANONICA}${ROTA_VERIFICAR_SAUDE_PREVIA}`,
    metodo: "GET",
  },
  {
    id: "aresta-alertas-worker",
    url: "https://alertas.arestaclimb.com/health",
    metodo: "GET",
  },
  {
    id: "aresta-fixalog-worker",
    url: `${URL_FIXALOG_CANONICA}/health`,
    metodo: "GET",
  },
  {
    id: "aresta-cemaden-proxy",
    url: `${URL_CEMADEN_PROXY_CANONICA}${ROTA_VERIFICAR_SAUDE_CEMADEN_PROXY}`,
    metodo: "GET",
  },
  {
    id: "open-meteo-proxy-vm",
    url: "https://open-meteo-proxy.arestaclimb.com/health",
    metodo: "GET",
  },
  {
    id: "ntfy-vm",
    url: "https://ntfy.arestaclimb.com/v1/health",
    metodo: "GET",
  },
  {
    id: "cdn-serving",
    url: `${URL_SERVING_CANONICA}/v4/indice.binarypb`,
    metodo: "HEAD",
  },
  {
    id: "cdn-dinamico",
    url: `${URL_DINAMICO_CANONICA}${ROTA_OBTER_INDICE_DINAMICO}`,
    metodo: "HEAD",
  },
  {
    id: "umami-web",
    url: "https://analytics.arestaclimb.com/api/heartbeat",
    metodo: "GET",
  },
];

export interface OpcoesSondaUptimeBackends {
  clienteSupabase: InterfaceClienteSupabasePainel;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  /** Cabeçalhos opcionais por alvo (ex.: Cloudflare Access Service Token em proxies Zero Trust). */
  cabecalhosPorAlvo?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  agoraIso?: () => string;
  agoraMs?: () => number;
}

async function sondarAlvoHttp(
  alvo: DefinicaoAlvoSondaHttp,
  fetchFn: typeof fetch,
  timeoutMs: number,
  agoraMs: () => number,
  cabecalhos?: Readonly<Record<string, string>>,
): Promise<[string, ResultadoSondaAlvo]> {
  const inicio = agoraMs();
  try {
    const resp = await fetchFn(alvo.url, {
      method: alvo.metodo,
      ...(cabecalhos ? { headers: cabecalhos } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    await resp.body?.cancel();
    const ms = Math.max(0, Math.round(agoraMs() - inicio));
    const ok = resp.status >= 200 && resp.status < 300;
    return [
      alvo.id,
      ok
        ? { ok: true, status: resp.status, ms }
        : { ok: false, status: resp.status, ms, erro: `HTTP ${resp.status}` },
    ];
  } catch (erro) {
    const ms = Math.max(0, Math.round(agoraMs() - inicio));
    const mensagem = erro instanceof Error ? erro.message : String(erro);
    return [
      alvo.id,
      { ok: false, status: null, ms, erro: mensagem },
    ];
  }
}

async function sondarSupabasePostgres(
  clienteSupabase: InterfaceClienteSupabasePainel,
  agoraMs: () => number,
): Promise<{ resultado: ResultadoSondaAlvo; dbBytes: number | null }> {
  const inicio = agoraMs();
  try {
    const snapshot = await clienteSupabase.obterSnapshotSaudeBanco();
    const ms = Math.max(0, Math.round(agoraMs() - inicio));
    return {
      resultado: { ok: true, status: 200, ms },
      dbBytes: snapshot.tamanho_banco_bytes,
    };
  } catch (erro) {
    const ms = Math.max(0, Math.round(agoraMs() - inicio));
    const mensagem = erro instanceof Error ? erro.message : String(erro);
    return {
      resultado: { ok: false, status: null, ms, erro: mensagem },
      dbBytes: null,
    };
  }
}

/**
 * Executa concorrentemente todas as 13 sondas de disponibilidade com timeout explícito,
 * gravando `status: null` em erros de rede/timeout (sem valores sintéticos).
 */
export async function executarSondasUptimeBackends(
  opcoes: OpcoesSondaUptimeBackends,
): Promise<LinhaLogUptimeBackends> {
  const fetchFn = opcoes.fetchFn ?? fetch;
  const timeoutMs = opcoes.timeoutMs ?? TIMEOUT_SONDA_UPTIME_MS;
  const agoraMs = opcoes.agoraMs ?? Date.now;
  const ts = (opcoes.agoraIso ?? (() => new Date().toISOString()))();

  const [resultadosHttp, resultadoSupabase] = await Promise.all([
    Promise.all(
      ALVOS_SONDA_HTTP_CANONICOS.map((alvo) =>
        sondarAlvoHttp(
          alvo,
          fetchFn,
          timeoutMs,
          agoraMs,
          opcoes.cabecalhosPorAlvo?.[alvo.id],
        )
      ),
    ),
    sondarSupabasePostgres(opcoes.clienteSupabase, agoraMs),
  ]);

  const alvos: Record<string, ResultadoSondaAlvo> = {};
  for (const [id, res] of resultadosHttp) {
    alvos[id] = res;
  }
  alvos["supabase-postgres"] = resultadoSupabase.resultado;

  return {
    ts,
    alvos,
    db_bytes: resultadoSupabase.dbBytes,
  };
}
