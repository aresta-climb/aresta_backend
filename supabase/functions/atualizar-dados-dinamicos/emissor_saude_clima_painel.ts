// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Emissor de telemetria histórica de saúde climática para o Painel Aresta
 * (`POST /api/v1/painel/ingestao/saude-clima`, PEA-0044 + PMA-0068), consumindo
 * 100% do contrato canônico em `aresta_api/openapi/generated/ts/painel.ts`.
 *
 * Emite sempre as 4 fontes em tempo real/alerta coletadas pela Edge Function e
 * anexa exclusivamente os pilares NWP efetivamente presentes em
 * `EstadoConsensoClima.saude_fontes` (sem fabricar `"indisponivel"` para fontes
 * ausentes ou geridas por outros manifestos do `aresta_pipelines`).
 */

import {
  type EstadoFonteClimaLog,
  type RequisicaoIngestaoSaudeClima,
  ROTA_INGERIR_SAUDE_CLIMA,
  URL_SERVIDOR_PADRAO,
} from "../../../aresta_api/openapi/generated/ts/painel.ts";
import {
  type EstadoConsensoClima,
  StatusSaudeFonteDinamica_Enum,
} from "../../../aresta_api/proto/generated/ts/dinamico.ts";
import {
  type InterfaceRelatorSentry,
  relatarErroSentry,
} from "../compartilhado/relator_sentry.ts";
import {
  limparCarimboAlertaSentry,
  type RegistroSaudeFontes,
} from "./saude_fontes.ts";

export const TIMEOUT_INGESTAO_SAUDE_CLIMA_MS = 5_000;

/** Catálogo das 4 fontes climáticas em tempo real/alerta coletadas na Edge Function de 10 min. */
export const FONTES_CLIMA_PAINEL_EDGE_4 = [
  "cemaden",
  "rainviewer",
  "nasa_firms_inpe",
  "inmet_avisos",
] as const;

/** Mapeamento dos pilares NWP presentes em `EstadoConsensoClima.saude_fontes` para IDs do Painel Aresta. */
export const MAPA_PILAR_CONSENSO_PARA_PAINEL: Readonly<Record<string, string>> = {
  ecmwf_ifs: "open_meteo_ecmwf_ifs",
  ecmwf_aifs025_single: "open_meteo_ecmwf_aifs",
  ncep_gfs013: "open_meteo_gfs",
  dwd_icon_unificado: "open_meteo_icon",
  ukmo_global_deterministic_10km: "open_meteo_ukmo",
  weathernext_3: "weathernext_3",
};

export interface EntradaPayloadSaudeClimaPainel {
  geradoEm: string;
  duracaoMs: number;
  cpuMs?: number | null;
  saudeAtual: RegistroSaudeFontes;
  /** Fontes que efetivamente coletaram dados novos neste tick (exclui ticks ociosos/304/propagados). */
  fontesComColetaNoTick?: ReadonlySet<string>;
  ultimaAtualizacaoPorFonte: Readonly<Record<string, string>>;
  estadoConsenso?: EstadoConsensoClima | null;
  /** `true` quando `estadoConsenso.gerado_em` avançou neste tick em relação ao último registrado. */
  consensoAtualizadoNoTick?: boolean;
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

function mapearStatusProtoParaLog(
  status: number,
): EstadoFonteClimaLog["status"] {
  if (status === StatusSaudeFonteDinamica_Enum.OK) return "ok";
  if (status === StatusSaudeFonteDinamica_Enum.PARCIAL) return "parcial";
  if (status === StatusSaudeFonteDinamica_Enum.DEGRADADA) return "falha";
  return "indisponivel";
}

/**
 * Monta o payload canônico `RequisicaoIngestaoSaudeClima` a partir do estado real
 * do tick de `atualizar-dados-dinamicos` e dos pilares presentes em `EstadoConsensoClima`,
 * sanitizando carimbos internos do Sentry.
 */
export function montarPayloadSaudeClimaPainel(
  entrada: EntradaPayloadSaudeClimaPainel,
): RequisicaoIngestaoSaudeClima {
  const saudeJson = entrada.saudeAtual.paraJson();
  const fontes: Record<string, EstadoFonteClimaLog> = {};

  for (const fonteId of FONTES_CLIMA_PAINEL_EDGE_4) {
    const reg = saudeJson[fonteId];
    const rodadaUtc = entrada.ultimaAtualizacaoPorFonte[fonteId] ?? null;
    const detalheLimpo = limparCarimboAlertaSentry(reg?.detalhe);
    const coletou = entrada.fontesComColetaNoTick
      ? entrada.fontesComColetaNoTick.has(fonteId)
      : Boolean(reg) && !entrada.saudeAtual.ehPropagada(fonteId);

    fontes[fonteId] = {
      status: reg?.status ?? "indisponivel",
      coletou,
      rodada_utc: rodadaUtc,
      detalhe: detalheLimpo.length > 0 ? detalheLimpo : null,
    };
  }

  for (const pilar of entrada.estadoConsenso?.saude_fontes ?? []) {
    const fontePainel = MAPA_PILAR_CONSENSO_PARA_PAINEL[pilar.fonte_id];
    if (!fontePainel) continue;
    const detalheLimpo = limparCarimboAlertaSentry(pilar.detalhe);
    const rodadaUtc = pilar.ultima_coleta_valida_em || null;
    fontes[fontePainel] = {
      status: mapearStatusProtoParaLog(pilar.status),
      coletou: Boolean(entrada.consensoAtualizadoNoTick),
      rodada_utc: rodadaUtc,
      detalhe: detalheLimpo.length > 0 ? detalheLimpo : null,
    };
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
 * Envia o snapshot de saúde climática ao `aresta-painel-api`.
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
