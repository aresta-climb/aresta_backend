// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import type { EstacaoCadastroCemadenR2 } from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import {
  type RespostaLoteUfsCemaden,
  ROTA_COLETAR_LOTE_UFS_CEMADEN,
  ROTA_OBTER_CADASTRO_CEMADEN,
} from "../../../aresta_api/openapi/generated/ts/cemaden_proxy.ts";
import { UFS_BRASIL } from "../../../aresta_api/openapi/generated/ts/ufs_brasil.ts";
import {
  type InterfaceRelatorSentry,
  relatarErroSentry,
} from "../compartilhado/relator_sentry.ts";
import type {
  CacheCadastroCemaden,
  TuplaEstacaoCemaden,
} from "./cliente_estado_orquestrador.ts";
import { arredondar } from "./geometria_contornos.ts";
import type { RegistroSaudeFontes } from "./saude_fontes.ts";
import type { PicoCoordenada } from "./tipos_clima.ts";

export const URL_CEMADEN_CADASTRO_JSONP =
  "https://resources.cemaden.gov.br/dados/311_24.json";
export const URL_CEMADEN_LEITURAS_UF_BASE =
  "https://resources.cemaden.gov.br/graficos/interativo/getJson2.php";
export const TTL_CACHE_CADASTRO_CEMADEN_MS = 24 * 60 * 60 * 1000;
export const CONCORRENCIA_UFS_CEMADEN_PADRAO = 3;
export const TIMEOUT_CADASTRO_CEMADEN_MS = 8_000;
export const TIMEOUT_LEITURA_UF_CEMADEN_MS = 7_500;
export const TAMANHO_LOTE_PROXY_CEMADEN_PADRAO = 9;
export const TIMEOUT_LOTE_PROXY_CEMADEN_MS = 26_000;
export const TIMEOUT_CADASTRO_PROXY_CEMADEN_MS = 25_000;
export const ATRASO_RETENTATIVA_CEMADEN_MS = 300;
export const JITTER_MAXIMO_RETENTATIVA_CEMADEN_MS = 250;
const RAIO_COBERTURA_REGIONAL_PICO_GRAUS = 2.65;
const NOME_SERVICO_SENTRY = "supabase-atualizar-dados-dinamicos";

/** Lista canônica ordenada das 27 Unidades Federativas do Brasil (`aresta_api/ufs_brasil`). */
export const UFS_BRASIL_27: ReadonlyArray<string> = UFS_BRASIL;

/** Leitura física validada e recente (`<= 75 min`) de um pluviômetro telemétrico do CEMADEN. */
export interface EstacaoPluviometricaCemaden {
  idEstacao: number;
  uf: string;
  cidade: string;
  nomeEstacao: string;
  latitude: number;
  longitude: number;
  mmHoraAoVivo: number;
  /** Leitura bruta de chuva dos últimos 10 min (`ultimovalor`), preservada para o Data Lake. */
  ultimos10mMm?: number;
  acumulado1hMm: number;
  /** Acumulado bruto de 1 h (`acc1hr`); `null` quando ausente ou inválido. */
  acumulado1hBrutoMm?: number | null;
  /** Acumulado bruto de 3 h (`acc3hr`); `null` quando ausente ou inválido. */
  acumulado3hMm?: number | null;
  /** Acumulado bruto de 6 h (`acc6hr`); `null` quando ausente ou inválido. */
  acumulado6hMm?: number | null;
  /** Acumulado bruto de 12 h (`acc12hr`); `null` quando ausente ou inválido. */
  acumulado12hMm?: number | null;
  /** Acumulado das últimas 24 h (`acc24hr`); `null` quando ausente ou inválido (nunca vira `0`). */
  acumulado24hMm: number | null;
  /** Acumulado bruto de 48 h (`acc48hr`); `null` quando ausente ou inválido. */
  acumulado48hMm?: number | null;
  /** Acumulado bruto de 72 h (`acc72hr`); `null` quando ausente ou inválido. */
  acumulado72hMm?: number | null;
  /** Acumulado bruto de 96 h (`acc96hr`); `null` quando ausente ou inválido. */
  acumulado96hMm?: number | null;
  idadeMinutos: number;
  /** Instante UTC (ISO 8601) da última leitura publicada pela estação. */
  leituraEm: string;
}

/** Estação ativa no cadastro oficial do CEMADEN, independentemente de ter leitura recente. */
export interface EstacaoCadastradaCemaden {
  idEstacao: number;
  nomeEstacao: string;
  uf: string;
  latitude: number;
  longitude: number;
}

/**
 * Resultado da coleta nacional nas 27 UFs: leituras válidas, cadastro ativo (`null` em falha total),
 * siglas de 2 letras das UFs falhas/abortadas, cache atualizado e snapshot diário completo
 * (ativas + inativas) quando `311_24.json` foi baixado com sucesso.
 */
export interface ColetaPluviometrosCemaden {
  validas: EstacaoPluviometricaCemaden[];
  cadastradas: EstacaoCadastradaCemaden[] | null;
  ufsFalhas: string[];
  cacheCadastroAtualizado?: CacheCadastroCemaden;
  cadastroCompletoNacional?: EstacaoCadastroCemadenR2[];
}

export interface OpcoesColetaCemaden {
  urlCadastroJsonp?: string;
  urlLeiturasUfBase?: string;
  /** URL base opcional do Cloudflare Worker proxy do CEMADEN (ex.: `https://cemaden-proxy.arestaclimb.com`). */
  urlProxyBase?: string;
  /** Token Bearer opcional autenticado pelo Cloudflare Worker `aresta-cemaden-proxy`. */
  tokenProxy?: string;
  /** Client ID do Service Token Cloudflare Access Zero Trust (enviado em `CF-Access-Client-Id`). */
  cfAccessClientId?: string;
  /** Client Secret do Service Token Cloudflare Access Zero Trust (enviado em `CF-Access-Client-Secret`). */
  cfAccessClientSecret?: string;
  /** Quantidade de UFs por chamada ao proxy em lote (padrão `9` → 3 chamadas para as 27 UFs). */
  tamanhoLoteProxy?: number;
  /** Timeout em ms por chamada de lote ao proxy (padrão `26000`, acima do orçamento de `20000 ms` do Worker). */
  timeoutLoteProxyMs?: number;
  /** Timeout em ms para `/v1/cemaden/cadastro` via proxy (padrão `25000`, acima das 2 tentativas de `10000 ms` do Worker). */
  timeoutCadastroProxyMs?: number;
  agoraUtc?: Date;
  saude?: RegistroSaudeFontes;
  maxTentativas?: number;
  atrasoRetentativaMs?: number;
  /** Atraso aleatório máximo adicional (jitter) nas retentativas (padrão `250 ms` quando `atrasoRetentativaMs > 0`). */
  jitterMaximoMs?: number;
  /** Gerador `[0, 1)` injetável para testes determinísticos do jitter (padrão `Math.random`). */
  aleatorio?: () => number;
  /** Limite de UFs consultadas simultaneamente por lote (padrão `3`). */
  concorrenciaUfs?: number;
  /** Timeout individual do download do cadastro `311_24.json` em ms (padrão `8000`). */
  timeoutCadastroMs?: number;
  /** Timeout individual de cada leitura `getJson2.php?uf=...` em ms (padrão `7500`). */
  timeoutLeituraUfMs?: number;
  /** Cache anterior de 24 h lido de `public.cache_cadastro_cemaden`. */
  cacheCadastroAnterior?: CacheCadastroCemaden | null;
  /** TTL do cache do cadastro (padrão `24 h`). */
  ttlCacheCadastroMs?: number;
  /** Quando `true`, força renovação de `311_24.json` (ex.: virada do dia UTC para gravar snapshot diário v2). */
  forcarRenovacaoCadastro?: boolean;
  /** Sobrescreve lista de UFs consultadas (uso interno/testes; padrão `UFS_BRASIL_27`). */
  ufsAlvoOverride?: ReadonlyArray<string>;
  relatorSentry?: InterfaceRelatorSentry;
  dsnSentry?: string;
  ambienteSentry?: string;
}

/**
 * Calcula um hash determinístico do conjunto de picos com marcador `"nacional-v2"`,
 * invalidando automaticamente caches legados `picos-v1-*` filtrados por região.
 */
export function calcularHashPicosCemaden(
  picos: ReadonlyArray<PicoCoordenada>,
): string {
  const assinatura = [...picos]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((p) => `${p.id}:${p.latitude.toFixed(4)}:${p.longitude.toFixed(4)}`)
    .join("|");
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < assinatura.length; i++) {
    const ch = assinatura.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ ch, 0x85ebca6b) >>> 0;
  }
  return `nacional-v2-${h1.toString(16).padStart(8, "0")}${
    h2.toString(16).padStart(8, "0")
  }`;
}

type ResultadoTentativaFetch =
  | { ok: true; resp: Response }
  | {
    ok: false;
    erro: Error;
    retentavel: boolean;
    falhaTransporte: boolean;
  };

type ResultadoTentativaUf =
  | { ok: true; itens: Array<Record<string, unknown>> }
  | {
    ok: false;
    erro: Error;
    retentavel: boolean;
    falhaTransporte: boolean;
  };

interface ResultadoColetaUfs {
  leiturasBrutas: Array<Record<string, unknown>>;
  falhasUfDetalhes: string[];
  ufsFalhas: string[];
  ufsAbortadas: string[];
  circuitBreakerAcionado: boolean;
}

async function aguardarComJitter(
  atrasoBaseMs: number,
  jitterMaximoMs: number,
  aleatorio: () => number,
): Promise<void> {
  if (atrasoBaseMs <= 0) return;
  const fator = Math.min(1, Math.max(0, aleatorio()));
  const esperaMs = atrasoBaseMs + Math.round(fator * jitterMaximoMs);
  await new Promise((resolver) => setTimeout(resolver, esperaMs));
}

async function tentarFetchCemaden(
  url: string,
  timeoutMs: number,
  rotuloErro: string,
): Promise<ResultadoTentativaFetch> {
  try {
    const resp = await fetch(url, {
      headers: { "User-Agent": "ArestaSupabaseClimaSync/2.5" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (resp.ok) {
      return { ok: true, resp };
    }
    await resp.body?.cancel();
    return {
      ok: false,
      erro: new Error(`${rotuloErro} HTTP ${resp.status}`),
      retentavel: resp.status >= 500 || resp.status === 429,
      falhaTransporte: false,
    };
  } catch (erro) {
    return {
      ok: false,
      erro: erro as Error,
      retentavel: true,
      falhaTransporte: true,
    };
  }
}

async function buscarCemadenComRetentativa(
  url: string,
  timeoutMs: number,
  maxTentativas: number,
  atrasoRetentativaMs: number,
  jitterMaximoMs: number,
  aleatorio: () => number,
  rotuloErro: string,
): Promise<Response> {
  let ultimoErro: Error | undefined;
  for (let tentativa = 1; tentativa <= maxTentativas; tentativa++) {
    const resultado = await tentarFetchCemaden(url, timeoutMs, rotuloErro);
    if (resultado.ok) return resultado.resp;
    ultimoErro = resultado.erro;
    if (!resultado.retentavel) {
      throw ultimoErro;
    }
    if (tentativa < maxTentativas) {
      await aguardarComJitter(atrasoRetentativaMs, jitterMaximoMs, aleatorio);
    }
  }
  throw ultimoErro!;
}

async function tentarLerJsonUfCemaden(
  url: string,
  timeoutMs: number,
  uf: string,
): Promise<ResultadoTentativaUf> {
  const resFetch = await tentarFetchCemaden(url, timeoutMs, `UF ${uf}`);
  if (!resFetch.ok) return resFetch;
  try {
    const jsonUf = await resFetch.resp.json();
    const itens: Array<Record<string, unknown>> = [];
    if (Array.isArray(jsonUf)) {
      for (const item of jsonUf) {
        if (item && typeof item === "object") {
          itens.push(item as Record<string, unknown>);
        }
      }
    }
    return { ok: true, itens };
  } catch (erroLeitura) {
    const erro = erroLeitura as Error;
    return {
      ok: false,
      erro,
      retentavel: !(erro instanceof SyntaxError),
      falhaTransporte: false,
    };
  }
}

async function coletarLeiturasUfsEmLotes(params: {
  ufsAlvo: ReadonlyArray<string>;
  urlUfBase: string;
  timeoutMs: number;
  maxTentativas: number;
  concorrenciaUfs: number;
  atrasoRetentativaMs: number;
  jitterMaximoMs: number;
  aleatorio: () => number;
}): Promise<ResultadoColetaUfs> {
  const {
    ufsAlvo,
    urlUfBase,
    timeoutMs,
    maxTentativas,
    concorrenciaUfs,
    atrasoRetentativaMs,
    jitterMaximoMs,
    aleatorio,
  } = params;
  const separador = urlUfBase.includes("?") ? "&" : "?";
  const leiturasBrutas: Array<Record<string, unknown>> = [];
  const falhasUfDetalhes: string[] = [];
  const ufsFalhasSet = new Set<string>();
  const ufsAbortadas: string[] = [];
  let circuitBreakerAcionado = false;

  for (let i = 0; i < ufsAlvo.length; i += concorrenciaUfs) {
    const lote = ufsAlvo.slice(i, i + concorrenciaUfs);
    const resultadosTentativa1 = await Promise.all(
      lote.map(async (uf) => ({
        uf,
        resultado: await tentarLerJsonUfCemaden(
          `${urlUfBase}${separador}uf=${uf}`,
          timeoutMs,
          uf,
        ),
      })),
    );

    const todasFalhasTransporte =
      lote.length >= 2 &&
      resultadosTentativa1.every(
        ({ resultado }) => !resultado.ok && resultado.falhaTransporte,
      );

    if (todasFalhasTransporte) {
      circuitBreakerAcionado = true;
      for (const { uf, resultado } of resultadosTentativa1) {
        if (!resultado.ok) {
          falhasUfDetalhes.push(`${uf} (${resultado.erro.message})`);
          ufsFalhasSet.add(uf);
        }
      }
      const restantes = ufsAlvo.slice(i + lote.length);
      ufsAbortadas.push(...restantes);
      for (const ufRest of restantes) ufsFalhasSet.add(ufRest);
      break;
    }

    let sucessosNoLote = 0;
    const pendentesRetentativa: Array<{ uf: string; ultimoErro: Error }> = [];

    for (const { uf, resultado } of resultadosTentativa1) {
      if (resultado.ok) {
        sucessosNoLote++;
        leiturasBrutas.push(...resultado.itens);
      } else if (resultado.retentavel && maxTentativas > 1) {
        pendentesRetentativa.push({ uf, ultimoErro: resultado.erro });
      } else {
        falhasUfDetalhes.push(`${uf} (${resultado.erro.message})`);
        ufsFalhasSet.add(uf);
      }
    }

    if (pendentesRetentativa.length > 0) {
      await Promise.all(
        pendentesRetentativa.map(async ({ uf, ultimoErro }) => {
          let erroFinal = ultimoErro;
          for (let tentativa = 2; tentativa <= maxTentativas; tentativa++) {
            await aguardarComJitter(
              atrasoRetentativaMs,
              jitterMaximoMs,
              aleatorio,
            );
            const resRetry = await tentarLerJsonUfCemaden(
              `${urlUfBase}${separador}uf=${uf}`,
              timeoutMs,
              uf,
            );
            if (resRetry.ok) {
              sucessosNoLote++;
              leiturasBrutas.push(...resRetry.itens);
              return;
            }
            erroFinal = resRetry.erro;
            if (!resRetry.retentavel) break;
          }
          falhasUfDetalhes.push(`${uf} (${erroFinal.message})`);
          ufsFalhasSet.add(uf);
        }),
      );
    }

    if (
      sucessosNoLote === 0 &&
      lote.length >= 2 &&
      i + lote.length < ufsAlvo.length
    ) {
      circuitBreakerAcionado = true;
      const restantes = ufsAlvo.slice(i + lote.length);
      ufsAbortadas.push(...restantes);
      for (const ufRest of restantes) ufsFalhasSet.add(ufRest);
      break;
    }
  }

  return {
    leiturasBrutas,
    falhasUfDetalhes,
    ufsFalhas: Array.from(ufsFalhasSet).sort(),
    ufsAbortadas,
    circuitBreakerAcionado,
  };
}

function ehEnvelopeLoteCemadenValido(
  bruto: unknown,
): bruto is RespostaLoteUfsCemaden {
  if (!bruto || typeof bruto !== "object") return false;
  const obj = bruto as Record<string, unknown>;
  return Boolean(
    obj.ok &&
      typeof obj.ok === "object" &&
      !Array.isArray(obj.ok) &&
      obj.erros &&
      typeof obj.erros === "object" &&
      !Array.isArray(obj.erros),
  );
}

function montarCabecalhosProxyCemaden(params: {
  tokenProxy?: string;
  cfAccessClientId?: string;
  cfAccessClientSecret?: string;
  aceitarJson?: boolean;
}): Record<string, string> {
  return {
    "User-Agent": "ArestaSupabaseClimaSync/2.5",
    ...(params.aceitarJson ? { Accept: "application/json" } : {}),
    ...(params.tokenProxy
      ? { Authorization: `Bearer ${params.tokenProxy}` }
      : {}),
    ...(params.cfAccessClientId && params.cfAccessClientSecret
      ? {
        "CF-Access-Client-Id": params.cfAccessClientId,
        "CF-Access-Client-Secret": params.cfAccessClientSecret,
      }
      : {}),
  };
}

async function coletarLeiturasUfsViaProxy(params: {
  ufsAlvo: ReadonlyArray<string>;
  urlProxyBase: string;
  tokenProxy?: string;
  cfAccessClientId?: string;
  cfAccessClientSecret?: string;
  tamanhoLoteProxy: number;
  timeoutLoteProxyMs: number;
  onFalhaProxy: (motivo: string) => Promise<void>;
  coletarDiretoRestantes: (
    ufsRestantes: ReadonlyArray<string>,
  ) => Promise<ResultadoColetaUfs>;
}): Promise<ResultadoColetaUfs> {
  const {
    ufsAlvo,
    urlProxyBase,
    tokenProxy,
    cfAccessClientId,
    cfAccessClientSecret,
    tamanhoLoteProxy,
    timeoutLoteProxyMs,
    onFalhaProxy,
    coletarDiretoRestantes,
  } = params;

  const baseLimpa = urlProxyBase.replace(/\/+$/, "");
  const leiturasBrutas: Array<Record<string, unknown>> = [];
  const falhasUfDetalhes: string[] = [];
  const ufsFalhasSet = new Set<string>();
  const ufsAbortadas: string[] = [];
  let circuitBreakerAcionado = false;

  const cabecalhos = montarCabecalhosProxyCemaden({
    tokenProxy,
    cfAccessClientId,
    cfAccessClientSecret,
    aceitarJson: true,
  });

  for (let i = 0; i < ufsAlvo.length; i += tamanhoLoteProxy) {
    const lote = ufsAlvo.slice(i, i + tamanhoLoteProxy);
    const urlLote =
      `${baseLimpa}${ROTA_COLETAR_LOTE_UFS_CEMADEN}?ufs=${
        encodeURIComponent(lote.join(","))
      }`;

    let envelope: RespostaLoteUfsCemaden | null = null;
    let motivoFalhaProxy = "";

    try {
      const resp = await fetch(urlLote, {
        headers: cabecalhos,
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutLoteProxyMs),
      });
      if (resp.status === 200 || resp.status === 502) {
        const parsed = await resp.json().catch(() => null);
        if (ehEnvelopeLoteCemadenValido(parsed)) {
          envelope = parsed;
        } else {
          motivoFalhaProxy =
            `Proxy CEMADEN retornou HTTP ${resp.status} com envelope JSON inválido`;
        }
      } else {
        const textoErro = (await resp.text().catch(() => "")).trim().slice(
          0,
          160,
        );
        motivoFalhaProxy = `Proxy CEMADEN retornou HTTP ${resp.status}${
          textoErro ? `: ${textoErro}` : ""
        }`;
      }
    } catch (erro) {
      motivoFalhaProxy = erro instanceof Error ? erro.message : String(erro);
    }

    if (!envelope) {
      await onFalhaProxy(motivoFalhaProxy);
      const restanteDireto = await coletarDiretoRestantes(ufsAlvo.slice(i));
      leiturasBrutas.push(...restanteDireto.leiturasBrutas);
      falhasUfDetalhes.push(...restanteDireto.falhasUfDetalhes);
      for (const uf of restanteDireto.ufsFalhas) ufsFalhasSet.add(uf);
      ufsAbortadas.push(...restanteDireto.ufsAbortadas);
      circuitBreakerAcionado = circuitBreakerAcionado ||
        restanteDireto.circuitBreakerAcionado;
      break;
    }

    let sucessosNoLote = 0;
    for (const uf of lote) {
      const itensUf = envelope.ok[uf];
      if (Array.isArray(itensUf)) {
        sucessosNoLote++;
        for (const item of itensUf) {
          if (item && typeof item === "object") {
            leiturasBrutas.push(item as Record<string, unknown>);
          }
        }
      } else {
        const motivoUf = typeof envelope.erros[uf] === "string" &&
            envelope.erros[uf].trim().length > 0
          ? envelope.erros[uf].trim()
          : "UF ausente na resposta do proxy";
        falhasUfDetalhes.push(`${uf} (${motivoUf})`);
        ufsFalhasSet.add(uf);
      }
    }

    if (
      sucessosNoLote === 0 &&
      lote.length >= 2 &&
      i + lote.length < ufsAlvo.length
    ) {
      circuitBreakerAcionado = true;
      const restantes = ufsAlvo.slice(i + lote.length);
      ufsAbortadas.push(...restantes);
      for (const ufRest of restantes) ufsFalhasSet.add(ufRest);
      break;
    }
  }

  return {
    leiturasBrutas,
    falhasUfDetalhes,
    ufsFalhas: Array.from(ufsFalhasSet).sort(),
    ufsAbortadas,
    circuitBreakerAcionado,
  };
}

function hidratarMapaDoCache(
  cache: CacheCadastroCemaden,
): Map<
  number,
  { latitude: number; longitude: number; uf: string; nomeEstacao: string }
> {
  const mapa = new Map<
    number,
    { latitude: number; longitude: number; uf: string; nomeEstacao: string }
  >();
  for (const [id, lat, lon, uf, nomeEstacao] of cache.estacoes) {
    mapa.set(id, { latitude: lat, longitude: lon, uf, nomeEstacao });
  }
  return mapa;
}

/**
 * Coleta as leituras telemétricas de 10 min de TODAS as 27 UFs brasileiras do CEMADEN
 * (capturando todos os 9 acumulados `mm_10m` e `acc_1h..acc_96h`), utilizando o cache
 * nacional derivado de 24 h de `311_24.json` e devolvendo também `cadastroCompletoNacional`
 * (ativas + inativas) sempre que `311_24.json` é baixado.
 */
export async function coletarPluviometrosCemadenAoVivo(
  picos: PicoCoordenada[],
  opcoes: OpcoesColetaCemaden = {},
): Promise<ColetaPluviometrosCemaden> {
  const ufsAlvo = opcoes.ufsAlvoOverride
    ? [...opcoes.ufsAlvoOverride].map((u) => u.trim().toUpperCase()).sort()
    : [...UFS_BRASIL_27];

  const urlCadastro = opcoes.urlCadastroJsonp ?? URL_CEMADEN_CADASTRO_JSONP;
  const urlUfBase = opcoes.urlLeiturasUfBase ?? URL_CEMADEN_LEITURAS_UF_BASE;
  const urlProxyBase = opcoes.urlProxyBase?.trim()
    ? opcoes.urlProxyBase.trim().replace(/\/+$/, "")
    : undefined;
  const tokenProxy = opcoes.tokenProxy?.trim() || undefined;
  const cfAccessClientId = opcoes.cfAccessClientId?.trim() || undefined;
  const cfAccessClientSecret = opcoes.cfAccessClientSecret?.trim() || undefined;
  const tamanhoLoteProxy = Math.min(
    15,
    Math.max(
      1,
      Math.floor(opcoes.tamanhoLoteProxy ?? TAMANHO_LOTE_PROXY_CEMADEN_PADRAO),
    ),
  );
  const timeoutLoteProxyMs = Math.max(
    1,
    opcoes.timeoutLoteProxyMs ?? TIMEOUT_LOTE_PROXY_CEMADEN_MS,
  );
  const timeoutCadastroProxyMs = Math.max(
    1,
    opcoes.timeoutCadastroProxyMs ?? TIMEOUT_CADASTRO_PROXY_CEMADEN_MS,
  );
  const agora = opcoes.agoraUtc ?? new Date();
  const agoraMs = agora.getTime();
  const saude = opcoes.saude;
  const maxTentativas = Math.max(1, opcoes.maxTentativas ?? 2);
  const atrasoRetentativaMs = Math.max(
    0,
    opcoes.atrasoRetentativaMs ?? ATRASO_RETENTATIVA_CEMADEN_MS,
  );
  const jitterMaximoMs = atrasoRetentativaMs > 0
    ? Math.max(0, opcoes.jitterMaximoMs ?? JITTER_MAXIMO_RETENTATIVA_CEMADEN_MS)
    : 0;
  const aleatorio = opcoes.aleatorio ?? Math.random;
  const concorrenciaUfs = Math.max(
    1,
    Math.floor(opcoes.concorrenciaUfs ?? CONCORRENCIA_UFS_CEMADEN_PADRAO),
  );
  const timeoutCadastroMs = Math.max(
    1,
    opcoes.timeoutCadastroMs ?? TIMEOUT_CADASTRO_CEMADEN_MS,
  );
  const timeoutLeituraUfMs = Math.max(
    1,
    opcoes.timeoutLeituraUfMs ?? TIMEOUT_LEITURA_UF_CEMADEN_MS,
  );
  const ttlCacheMs = opcoes.ttlCacheCadastroMs ?? TTL_CACHE_CADASTRO_CEMADEN_MS;
  const hashPicos = calcularHashPicosCemaden(picos);

  const cacheAnterior = opcoes.cacheCadastroAnterior ?? null;
  const cacheAnteriorUtilizavel = Boolean(
    cacheAnterior && cacheAnterior.estacoes.length > 0,
  );
  const idadeCacheMs =
    cacheAnterior && Number.isFinite(Date.parse(cacheAnterior.atualizado_em))
      ? agoraMs - Date.parse(cacheAnterior.atualizado_em)
      : Infinity;
  const cacheFresco =
    !opcoes.forcarRenovacaoCadastro &&
    cacheAnteriorUtilizavel &&
    cacheAnterior!.hash_picos === hashPicos &&
    idadeCacheMs >= 0 &&
    idadeCacheMs < ttlCacheMs;

  try {
    let usarProxyNesteTick = Boolean(urlProxyBase);
    let fallbackProxyReportado = false;

    const reportarFallbackProxy = async (
      etapa: "cadastro" | "lote",
      motivo: string,
    ): Promise<void> => {
      usarProxyNesteTick = false;
      if (fallbackProxyReportado) return;
      fallbackProxyReportado = true;
      await relatarErroSentry(
        new Error(
          `Proxy CEMADEN indisponível na etapa '${etapa}' (${motivo}); fallback direto acionado.`,
        ),
        {
          dsn: opcoes.dsnSentry,
          servico: NOME_SERVICO_SENTRY,
          ambiente: opcoes.ambienteSentry,
          nivel: "error",
          fingerprint: ["cemaden-proxy-fallback"],
          tags: {
            fonte: "cemaden",
            origem_falha: "proxy_cloudflare",
            etapa,
          },
          extras: {
            motivo_proxy: motivo,
            url_proxy: urlProxyBase ?? null,
          },
        },
        opcoes.relatorSentry,
      );
    };

    let coordsPorId: Map<
      number,
      { latitude: number; longitude: number; uf: string; nomeEstacao: string }
    >;
    let cacheCadastroAtualizado: CacheCadastroCemaden | undefined;
    let cadastroCompletoNacional: EstacaoCadastroCemadenR2[] | undefined;
    let erroRenovacaoCadastro: string | null = null;

    if (cacheFresco) {
      coordsPorId = hidratarMapaDoCache(cacheAnterior!);
    } else {
      try {
        let respCad: Response | null = null;
        if (usarProxyNesteTick && urlProxyBase) {
          let falhaUpstreamCadastroProxy: string | null = null;
          try {
            const respProxyCad = await fetch(
              `${urlProxyBase}${ROTA_OBTER_CADASTRO_CEMADEN}`,
              {
                headers: montarCabecalhosProxyCemaden({
                  tokenProxy,
                  cfAccessClientId,
                  cfAccessClientSecret,
                }),
                redirect: "manual",
                signal: AbortSignal.timeout(timeoutCadastroProxyMs),
              },
            );
            if (respProxyCad.ok) {
              respCad = respProxyCad;
            } else if (respProxyCad.status === 502) {
              // HTTP 502 indica falha do próprio upstream do CEMADEN já tratada pelo Worker:
              // não culpa o proxy, não envia alerta falso ao Sentry e mantém o proxy ligado pros lotes.
              const textoErro = (await respProxyCad.text().catch(() => ""))
                .trim()
                .slice(0, 160);
              falhaUpstreamCadastroProxy =
                `Cadastro CEMADEN indisponível no upstream via proxy (HTTP 502${
                  textoErro ? `: ${textoErro}` : ""
                })`;
            } else {
              const textoErro = (await respProxyCad.text().catch(() => ""))
                .trim()
                .slice(0, 160);
              await reportarFallbackProxy(
                "cadastro",
                `Proxy CEMADEN retornou HTTP ${respProxyCad.status}${
                  textoErro ? `: ${textoErro}` : ""
                }`,
              );
            }
          } catch (erroProxyCad) {
            await reportarFallbackProxy(
              "cadastro",
              erroProxyCad instanceof Error
                ? erroProxyCad.message
                : String(erroProxyCad),
            );
          }
          if (falhaUpstreamCadastroProxy) {
            throw new Error(falhaUpstreamCadastroProxy);
          }
        }
        if (!respCad) {
          respCad = await buscarCemadenComRetentativa(
            urlCadastro,
            timeoutCadastroMs,
            maxTentativas,
            atrasoRetentativaMs,
            jitterMaximoMs,
            aleatorio,
            "Cadastro CEMADEN",
          );
        }
        const textoJsonp = (await respCad.text()).trim();
        const extraido = extrairCadastroJsonpCompleto(textoJsonp);
        coordsPorId = extraido.ativasPorId;
        cadastroCompletoNacional = extraido.todasEstacoes;

        const tuplasAtivas: TuplaEstacaoCemaden[] = [];
        for (const [id, est] of coordsPorId.entries()) {
          tuplasAtivas.push([
            id,
            est.latitude,
            est.longitude,
            est.uf.trim().toUpperCase(),
            est.nomeEstacao,
          ]);
        }

        cacheCadastroAtualizado = {
          atualizado_em: agora.toISOString(),
          hash_picos: hashPicos,
          ufs_alvo: [...ufsAlvo],
          estacoes: tuplasAtivas,
        };

        // Alerta proativo no Sentry caso algum pico fique sem cobertura cadastral regional no CEMADEN
        const picosSemCobertura = picos
          .filter((pico) => {
            for (const est of coordsPorId.values()) {
              if (
                Math.abs(est.latitude - pico.latitude) <=
                  RAIO_COBERTURA_REGIONAL_PICO_GRAUS &&
                Math.abs(est.longitude - pico.longitude) <=
                  RAIO_COBERTURA_REGIONAL_PICO_GRAUS
              ) {
                return false;
              }
            }
            return true;
          })
          .map((p) => p.id);

        if (picosSemCobertura.length > 0) {
          await relatarErroSentry(
            new Error(
              `Picos sem cobertura regional no cadastro CEMADEN (${picosSemCobertura.length}): ${
                picosSemCobertura.join(", ")
              }`,
            ),
            {
              dsn: opcoes.dsnSentry,
              servico: NOME_SERVICO_SENTRY,
              ambiente: opcoes.ambienteSentry,
              nivel: "warning",
              fingerprint: ["cemaden-picos-sem-cobertura-regional"],
              tags: {
                fonte: "cemaden",
                motivo: "sem_cobertura_regional",
              },
              extras: {
                picos_sem_cobertura: picosSemCobertura,
                ufs_descobertas: ufsAlvo,
              },
            },
            opcoes.relatorSentry,
          );
        }
      } catch (erroCadastro) {
        if (!cacheAnteriorUtilizavel) {
          throw erroCadastro;
        }
        // Contingência explícita: reutiliza cadastro anterior sem sobrescrevê-lo, mantendo sempre as 27 UFs
        coordsPorId = hidratarMapaDoCache(cacheAnterior!);
        erroRenovacaoCadastro = erroCadastro instanceof Error
          ? erroCadastro.message
          : String(erroCadastro);
      }
    }

    const coletarDireto = (ufsRestantes: ReadonlyArray<string>) =>
      coletarLeiturasUfsEmLotes({
        ufsAlvo: ufsRestantes,
        urlUfBase,
        timeoutMs: timeoutLeituraUfMs,
        maxTentativas,
        concorrenciaUfs,
        atrasoRetentativaMs,
        jitterMaximoMs,
        aleatorio,
      });

    const {
      leiturasBrutas,
      falhasUfDetalhes,
      ufsFalhas,
      ufsAbortadas,
      circuitBreakerAcionado,
    } = usarProxyNesteTick && urlProxyBase
      ? await coletarLeiturasUfsViaProxy({
        ufsAlvo,
        urlProxyBase,
        tokenProxy,
        cfAccessClientId,
        cfAccessClientSecret,
        tamanhoLoteProxy,
        timeoutLoteProxyMs,
        onFalhaProxy: (motivo) => reportarFallbackProxy("lote", motivo),
        coletarDiretoRestantes: coletarDireto,
      })
      : await coletarDireto(ufsAlvo);

    const totalUfsSemLeitura = ufsFalhas.length;
    const sufixoCircuitBreaker = circuitBreakerAcionado
      ? ufsAbortadas.length > 0
        ? ` (circuit-breaker acionado; ${ufsAbortadas.length} abortadas: ${
          ufsAbortadas.join(", ")
        })`
        : " (circuit-breaker acionado)"
      : "";

    if (totalUfsSemLeitura === ufsAlvo.length) {
      throw new Error(
        `Todas as ${ufsAlvo.length} UFs do CEMADEN falharam${sufixoCircuitBreaker}: ${
          falhasUfDetalhes.sort().join(", ")
        }`,
      );
    }

    const validas: EstacaoPluviometricaCemaden[] = [];
    const idsVistos = new Set<number>();
    for (const item of leiturasBrutas) {
      const id = Number(item.idestacao);
      if (!Number.isFinite(id) || idsVistos.has(id)) continue;
      idsVistos.add(id);
      const cad = coordsPorId.get(id);
      if (!cad) continue;

      const instanteMs = analisarDataHoraCemadenUtc(
        String(item.datahoraUltimovalor ?? ""),
      );
      if (instanteMs === null) continue;
      const idadeMinutos = (agoraMs - instanteMs) / 60000;
      if (idadeMinutos < -45 || idadeMinutos > 75) continue;

      const ult10m = lerMilimetrosValidos(item.ultimovalor, 50);
      const acc1h = lerMilimetrosValidos(item.acc1hr, 180);
      const acc3h = lerMilimetrosValidos(item.acc3hr, 250);
      const acc6h = lerMilimetrosValidos(item.acc6hr, 320);
      const acc12h = lerMilimetrosValidos(item.acc12hr, 400);
      const acc24h = lerMilimetrosValidos(item.acc24hr, 450);
      const acc48h = lerMilimetrosValidos(item.acc48hr, 650);
      const acc72h = lerMilimetrosValidos(item.acc72hr, 800);
      const acc96h = lerMilimetrosValidos(item.acc96hr, 950);
      if (ult10m === null) continue;

      const taxa10m = ult10m >= 0.2 ? ult10m * 6.0 : 0;
      const taxa1h =
        ult10m === 0 && acc1h !== null && acc1h >= 0.8 && idadeMinutos <= 35
          ? acc1h * 0.65
          : 0;
      const mmHoraAoVivo = Math.max(taxa10m, taxa1h);

      validas.push({
        idEstacao: id,
        uf: String(item.uf ?? cad.uf),
        cidade: String(item.cidade ?? ""),
        nomeEstacao: String(item.nomeestacao ?? cad.nomeEstacao),
        latitude: cad.latitude,
        longitude: cad.longitude,
        mmHoraAoVivo: arredondar(mmHoraAoVivo, 2),
        ultimos10mMm: arredondar(ult10m, 2),
        acumulado1hMm: acc1h ?? 0,
        acumulado1hBrutoMm: acc1h,
        acumulado3hMm: acc3h,
        acumulado6hMm: acc6h,
        acumulado12hMm: acc12h,
        acumulado24hMm: acc24h,
        acumulado48hMm: acc48h,
        acumulado72hMm: acc72h,
        acumulado96hMm: acc96h,
        idadeMinutos: arredondar(idadeMinutos, 1),
        leituraEm: new Date(instanteMs).toISOString(),
      });
    }

    const chovendoAgora = validas.filter((e) => e.mmHoraAoVivo > 0).length;
    const resumo = `${validas.length} PCDs ativas (${chovendoAgora} com chuva agora)`;
    const avisosParciais: string[] = [];
    if (erroRenovacaoCadastro) {
      avisosParciais.push(
        `renovação 311_24.json falhou (cache anterior reutilizado: ${erroRenovacaoCadastro})`,
      );
    }
    if (totalUfsSemLeitura > 0) {
      avisosParciais.push(
        `${totalUfsSemLeitura}/${ufsAlvo.length} UFs falharam${sufixoCircuitBreaker}: ${
          falhasUfDetalhes.sort().join(", ")
        }`,
      );
    }

    if (avisosParciais.length > 0) {
      saude?.registrarParcial(
        "cemaden",
        `${resumo}; ${avisosParciais.join("; ")}`,
      );
    } else {
      saude?.registrarSucesso("cemaden", resumo);
    }
    return {
      validas,
      cadastradas: Array.from(coordsPorId, ([idEstacao, cad]) => ({
        idEstacao,
        ...cad,
      })),
      ufsFalhas,
      ...(cacheCadastroAtualizado ? { cacheCadastroAtualizado } : {}),
      ...(cadastroCompletoNacional ? { cadastroCompletoNacional } : {}),
    };
  } catch (erro) {
    saude?.registrarFalha("cemaden", erro);
    console.warn(
      `[atualizar-dados-dinamicos] Pluviômetros CEMADEN indisponíveis (${erro}).`,
    );
    return { validas: [], cadastradas: null, ufsFalhas: [...ufsAlvo] };
  }
}

/**
 * Interpola por inverso do quadrado da distância (Shepard IDW, `raio <= 0,16° ≈ 17,5 km`)
 * a taxa real de chuva medida em solo pelos pluviômetros telemétricos próximos.
 */
export function interpolarChuvaPluviometrosCemaden(
  estacoes: ReadonlyArray<EstacaoPluviometricaCemaden>,
  lat: number,
  lon: number,
): number {
  if (estacoes.length === 0) return 0;
  const raioMaxGraus = 0.16;
  const eps2 = 0.022 * 0.022;
  const cosLat = Math.cos((lat * Math.PI) / 180);

  let menorDistMolhada = Infinity;
  let somaPesos = 0;
  let somaValores = 0;

  for (const e of estacoes) {
    const dy = lat - e.latitude;
    if (Math.abs(dy) > raioMaxGraus) continue;
    const dx = (lon - e.longitude) * cosLat;
    if (Math.abs(dx) > raioMaxGraus) continue;
    const d2 = dx * dx + dy * dy;
    if (d2 > raioMaxGraus * raioMaxGraus) continue;

    if (e.mmHoraAoVivo > 0) {
      const d = Math.sqrt(d2);
      if (d < menorDistMolhada) menorDistMolhada = d;
    }
    const peso = 1 / (d2 + eps2);
    somaPesos += peso;
    somaValores += e.mmHoraAoVivo * peso;
  }

  if (!Number.isFinite(menorDistMolhada) || somaPesos <= 0) return 0;
  const idw = somaValores / somaPesos;
  const decaimentoBorda = Math.max(
    0,
    1 - Math.pow(menorDistMolhada / raioMaxGraus, 2),
  );
  return arredondar(idw * decaimentoBorda, 2);
}

function extrairTextoOpcional(valor: unknown): string | null {
  if (typeof valor !== "string") return null;
  const limpo = valor.trim();
  return limpo.length > 0 ? limpo : null;
}

function extrairInteiroOpcional(valor: unknown): number | null {
  if (valor === null || valor === undefined || valor === "") return null;
  const num = Number(valor);
  return Number.isFinite(num) ? Math.trunc(num) : null;
}

function extrairCadastroJsonpCompleto(texto: string): {
  ativasPorId: Map<
    number,
    { latitude: number; longitude: number; uf: string; nomeEstacao: string }
  >;
  todasEstacoes: EstacaoCadastroCemadenR2[];
} {
  const ini = texto.indexOf("(");
  const fim = texto.lastIndexOf(")");
  const miolo = ini >= 0 && fim > ini ? texto.slice(ini + 1, fim) : texto;
  const parsed = JSON.parse(miolo);
  const lista = Array.isArray(parsed) ? parsed[0]?.estacao : parsed?.estacao;
  if (!Array.isArray(lista)) {
    throw new Error("Formato JSONP inesperado em 311_24.json");
  }
  const ativasPorId = new Map<
    number,
    { latitude: number; longitude: number; uf: string; nomeEstacao: string }
  >();
  const todasEstacoes: EstacaoCadastroCemadenR2[] = [];

  for (const e of lista) {
    const id = Number(e?.idestacao);
    const lat = Number(e?.latitude);
    const lon = Number(e?.longitude);
    if (
      !Number.isFinite(id) ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      lat < -35 ||
      lat > 6 ||
      lon < -75 ||
      lon > -30
    ) {
      continue;
    }
    const status = Number.isFinite(Number(e?.status))
      ? Math.trunc(Number(e.status))
      : 0;
    const uf = String(e?.uf ?? "").trim().toUpperCase();
    const nomeEstacao = String(e?.nomeestacao ?? "").trim();

    todasEstacoes.push({
      idestacao: Math.trunc(id),
      codestacao: extrairTextoOpcional(e?.codestacao),
      nomeestacao: nomeEstacao,
      uf,
      cidade: extrairTextoOpcional(e?.cidade),
      latitude: lat,
      longitude: lon,
      idtipoestacao: extrairInteiroOpcional(e?.idtipoestacao),
      tipoestacao: extrairTextoOpcional(e?.tipoestacao),
      status,
    });

    if (status === 0) {
      ativasPorId.set(Math.trunc(id), {
        latitude: lat,
        longitude: lon,
        uf,
        nomeEstacao,
      });
    }
  }

  todasEstacoes.sort((a, b) => a.idestacao - b.idestacao);
  return { ativasPorId, todasEstacoes };
}

/** Converte `"DD/MM/YY HH:mm"` (horário UTC retornado pelo `getJson2.php`) em epoch ms. */
function analisarDataHoraCemadenUtc(bruto: string): number | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{2,4})\s+(\d{2}):(\d{2})$/.exec(
    bruto.trim(),
  );
  if (!m) return null;
  const dia = Number(m[1]);
  const mes = Number(m[2]);
  const anoBruto = Number(m[3]);
  const ano = anoBruto < 100 ? 2000 + anoBruto : anoBruto;
  const hora = Number(m[4]);
  const min = Number(m[5]);
  return Date.UTC(ano, mes - 1, dia, hora, min, 0);
}

function lerMilimetrosValidos(
  valor: unknown,
  tetoSanidadeMm: number,
): number | null {
  if (valor === null || valor === undefined || valor === "-") return null;
  const texto = String(valor).trim().replace(",", ".");
  if (texto.length === 0) return null;
  const n = Number(texto);
  if (!Number.isFinite(n) || n < 0 || n > tetoSanidadeMm) return null;
  return arredondar(n, 2);
}
