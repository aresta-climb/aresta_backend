// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Emissor de telemetria histórica das 13 fontes climáticas para o Painel Aresta
 * (`POST /api/v1/painel/ingestao/saude-clima`, PEA-0044), consumindo 100% do contrato
 * canônico em `aresta_api/openapi/generated/ts/painel.ts`.
 *
 * Opera em modo não-bloqueante em relação à publicação climática: qualquer falha HTTP
 * ou de rede é reportada explicitamente ao Sentry sem abortar o tick já publicado.
 */

import {
  type EstadoFonteClimaLog,
  type RequisicaoIngestaoSaudeClima,
  ROTA_INGERIR_SAUDE_CLIMA,
  URL_SERVIDOR_PADRAO,
} from "../../../aresta_api/openapi/generated/ts/painel.ts";
import {
  type InterfaceRelatorSentry,
  relatarErroSentry,
} from "../compartilhado/relator_sentry.ts";
import {
  limparCarimboAlertaSentry,
  type RegistroSaudeFontes,
} from "./saude_fontes.ts";

export const TIMEOUT_INGESTAO_SAUDE_CLIMA_MS = 5_000;

/** Catálogo canônico das 13 fontes climáticas reportadas ao Painel Aresta. */
export const FONTES_CLIMA_PAINEL_13 = [
  "cemaden",
  "rainviewer",
  "nasa_firms_inpe",
  "pardig",
  "inmet_avisos",
  "open_meteo_ecmwf_ifs",
  "open_meteo_ecmwf_aifs",
  "open_meteo_gfs",
  "open_meteo_icon",
  "open_meteo_ukmo",
  "met_norway",
  "open_meteo_gem",
  "weathernext_3",
] as const;

export interface EntradaPayloadSaudeClimaPainel {
  geradoEm: string;
  duracaoMs: number;
  cpuMs?: number | null;
  saudeAtual: RegistroSaudeFontes;
  /** Fontes que efetivamente coletaram dados novos neste tick (exclui ticks ociosos/304/propagados). */
  fontesComColetaNoTick?: ReadonlySet<string>;
  ultimaAtualizacaoPorFonte: Readonly<Record<string, string>>;
  ultimoQuadroPardigUtc?: string | null;
  ultimoInitWeatherNextUtc?: string | null;
  bytesMesBigQuery?: number | null;
  ufsFalhasCemaden: ReadonlyArray<string>;
}

export interface OpcoesEnvioSaudeClimaPainel {
  urlBase?: string;
  token?: string;
  payload: RequisicaoIngestaoSaudeClima;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  relatorSentry?: InterfaceRelatorSentry;
  dsnSentry?: string;
  ambienteSentry?: string;
  servicoSentry?: string;
}

export interface ResultadoEnvioSaudeClimaPainel {
  enviado: boolean;
  ignoradoSemToken: boolean;
  statusHttp: number | null;
  erro: string | null;
}

/**
 * Monta o payload canônico `RequisicaoIngestaoSaudeClima` a partir do estado real
 * do tick de `atualizar-dados-dinamicos`, sanitizando carimbos internos do Sentry.
 */
export function montarPayloadSaudeClimaPainel(
  entrada: EntradaPayloadSaudeClimaPainel,
): RequisicaoIngestaoSaudeClima {
  const saudeJson = entrada.saudeAtual.paraJson();
  const fontes: Record<string, EstadoFonteClimaLog> = {};

  for (const fonteId of FONTES_CLIMA_PAINEL_13) {
    const reg = saudeJson[fonteId];
    const rodadaUtc = fonteId === "weathernext_3"
      ? (entrada.ultimoInitWeatherNextUtc ?? null)
      : fonteId === "pardig"
      ? (entrada.ultimoQuadroPardigUtc ?? null)
      : (entrada.ultimaAtualizacaoPorFonte[fonteId] ?? null);
    const detalheLimpo = limparCarimboAlertaSentry(reg?.detalhe);
    const coletou = entrada.fontesComColetaNoTick
      ? entrada.fontesComColetaNoTick.has(fonteId)
      : Boolean(reg) && !entrada.saudeAtual.ehPropagada(fonteId);

    const estado: EstadoFonteClimaLog = {
      status: reg?.status ?? "indisponivel",
      coletou,
      rodada_utc: rodadaUtc,
      detalhe: detalheLimpo.length > 0 ? detalheLimpo : null,
    };
    if (
      fonteId === "weathernext_3" &&
      typeof entrada.bytesMesBigQuery === "number" &&
      Number.isFinite(entrada.bytesMesBigQuery)
    ) {
      estado.bytes_mes = entrada.bytesMesBigQuery;
    }
    fontes[fonteId] = estado;
  }

  const ufsNormalizadas = Array.from(
    new Set(
      entrada.ufsFalhasCemaden
        .map((uf) => uf.trim().toUpperCase())
        .filter((uf) => /^[A-Z]{2}$/.test(uf)),
    ),
  ).sort();

  return {
    ts: entrada.geradoEm,
    duracao_ms: Math.max(0, Math.round(entrada.duracaoMs)),
    cpu_ms: typeof entrada.cpuMs === "number" && Number.isFinite(entrada.cpuMs)
      ? Math.max(0, Math.round(entrada.cpuMs))
      : null,
    fontes,
    ufs_falhas_cemaden: ufsNormalizadas,
  };
}

/**
 * Envia o snapshot de saúde das 13 fontes ao `aresta-painel-api`.
 * Quando `PAINEL_INGESTAO_CLIMA_TOKEN` não estiver definido, retorna sem disparar rede.
 */
export async function enviarSaudeClimaPainel(
  opcoes: OpcoesEnvioSaudeClimaPainel,
): Promise<ResultadoEnvioSaudeClimaPainel> {
  const tokenLimpo = opcoes.token?.trim() ?? "";
  if (!tokenLimpo) {
    return {
      enviado: false,
      ignoradoSemToken: true,
      statusHttp: null,
      erro: null,
    };
  }

  let urlBase = opcoes.urlBase?.trim() || URL_SERVIDOR_PADRAO;
  while (urlBase.endsWith("/")) {
    urlBase = urlBase.slice(0, -1);
  }
  const urlDestino = `${urlBase}${ROTA_INGERIR_SAUDE_CLIMA}`;
  const fetchFn = opcoes.fetchFn ?? fetch;
  const timeoutMs = opcoes.timeoutMs ?? TIMEOUT_INGESTAO_SAUDE_CLIMA_MS;
  const servico = opcoes.servicoSentry ?? "supabase-atualizar-dados-dinamicos";

  try {
    const resp = await fetchFn(urlDestino, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokenLimpo}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(opcoes.payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    await resp.body?.cancel();
    if (!resp.ok) {
      const erroMsg =
        `Falha ao ingerir saude-clima no Painel Aresta: HTTP ${resp.status}.`;
      await relatarErroSentry(
        new Error(erroMsg),
        {
          dsn: opcoes.dsnSentry,
          servico,
          ambiente: opcoes.ambienteSentry,
          nivel: "warning",
          fingerprint: ["orquestrador-clima-ingestao-painel", String(resp.status)],
          tags: { origem: "emissor_saude_clima_painel" },
          extras: { status_http: resp.status, url_destino: urlDestino },
        },
        opcoes.relatorSentry,
      );
      return {
        enviado: false,
        ignoradoSemToken: false,
        statusHttp: resp.status,
        erro: erroMsg,
      };
    }
    return {
      enviado: true,
      ignoradoSemToken: false,
      statusHttp: resp.status,
      erro: null,
    };
  } catch (falha) {
    const erroMsg = falha instanceof Error ? falha.message : String(falha);
    await relatarErroSentry(
      falha,
      {
        dsn: opcoes.dsnSentry,
        servico,
        ambiente: opcoes.ambienteSentry,
        nivel: "warning",
        fingerprint: ["orquestrador-clima-ingestao-painel-rede"],
        tags: { origem: "emissor_saude_clima_painel" },
        extras: { url_destino: urlDestino },
      },
      opcoes.relatorSentry,
    );
    return {
      enviado: false,
      ignoradoSemToken: false,
      statusHttp: null,
      erro: erroMsg,
    };
  }
}
