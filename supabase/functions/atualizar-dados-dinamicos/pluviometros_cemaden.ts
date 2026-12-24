// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  type InterfaceRelatorSentry,
  relatarErroSentry,
} from "../compartilhado/relator_sentry.ts";
import type {
  CacheCadastroCemaden,
  TuplaEstacaoCemaden,
} from "./cliente_estado_orquestrador.ts";
import {
  agruparRegioesSinoticas,
  arredondar,
} from "./geometria_contornos.ts";
import type { RegistroSaudeFontes } from "./saude_fontes.ts";
import type { PicoCoordenada, RegiaoSinotica } from "./tipos_clima.ts";

export const URL_CEMADEN_CADASTRO_JSONP =
  "https://resources.cemaden.gov.br/dados/311_24.json";
export const URL_CEMADEN_LEITURAS_UF_BASE =
  "https://resources.cemaden.gov.br/graficos/interativo/getJson2.php";
export const TTL_CACHE_CADASTRO_CEMADEN_MS = 24 * 60 * 60 * 1000;
const MARGEM_REGIAO_CADASTRO_GRAUS = 0.25;
const RAIO_COBERTURA_REGIONAL_PICO_GRAUS = 2.65;
const NOME_SERVICO_SENTRY = "supabase-atualizar-dados-dinamicos";

/** Leitura física validada e recente (`<= 75 min`) de um pluviômetro telemétrico do CEMADEN. */
export interface EstacaoPluviometricaCemaden {
  idEstacao: number;
  uf: string;
  cidade: string;
  nomeEstacao: string;
  latitude: number;
  longitude: number;
  mmHoraAoVivo: number;
  /** Leitura bruta de chuva dos últimos 10 min (`ultimovalor`), preservada para o Data Lake (PEA-0017). */
  ultimos10mMm?: number;
  acumulado1hMm: number;
  /** Acumulado bruto de 1 h (`acc1hr`); `null` quando a estação não publicou valor válido. */
  acumulado1hBrutoMm?: number | null;
  /** Acumulado das últimas 24 h; `null` quando a estação não publicou valor válido (nunca vira `0`). */
  acumulado24hMm: number | null;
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
 * Resultado da coleta: leituras válidas, cadastro regional de estações ativas (`null` em falha total)
 * e, somente quando o cadastro `311_24.json` foi renovado com sucesso, o novo cache para persistência.
 */
export interface ColetaPluviometrosCemaden {
  validas: EstacaoPluviometricaCemaden[];
  cadastradas: EstacaoCadastradaCemaden[] | null;
  cacheCadastroAtualizado?: CacheCadastroCemaden;
}

export interface OpcoesColetaCemaden {
  urlCadastroJsonp?: string;
  urlLeiturasUfBase?: string;
  agoraUtc?: Date;
  saude?: RegistroSaudeFontes;
  maxTentativas?: number;
  atrasoRetentativaMs?: number;
  /** Cache anterior de 24 h lido de `public.cache_cadastro_cemaden`. */
  cacheCadastroAnterior?: CacheCadastroCemaden | null;
  /** TTL do cache do cadastro (padrão `24 h`). */
  ttlCacheCadastroMs?: number;
  relatorSentry?: InterfaceRelatorSentry;
  dsnSentry?: string;
  ambienteSentry?: string;
}

/**
 * Calcula um hash determinístico do conjunto de picos (ID e coordenadas) para invalidar
 * automaticamente o cache do cadastro CEMADEN quando um pico for adicionado ou movido.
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
  return `picos-v1-${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

/**
 * Executa requisição HTTP ao CEMADEN com retentativa curta para absorver oscilações
 * momentâneas de DNS/timeout/HTTP 5xx sem derrubar a coleta ou disparar falso alerta.
 */
async function buscarCemadenComRetentativa(
  url: string,
  timeoutMs: number,
  maxTentativas: number,
  atrasoRetentativaMs: number,
  rotuloErro: string,
): Promise<Response> {
  let ultimoErro: unknown;
  for (let tentativa = 1; tentativa <= maxTentativas; tentativa++) {
    try {
      const resp = await fetch(url, {
        headers: { "User-Agent": "ArestaSupabaseClimaSync/2.5" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (resp.ok) {
        return resp;
      }
      await resp.body?.cancel();
      ultimoErro = new Error(`${rotuloErro} HTTP ${resp.status}`);
      if (resp.status < 500 && resp.status !== 429) {
        throw ultimoErro;
      }
    } catch (erro) {
      ultimoErro = erro;
    }
    if (tentativa < maxTentativas && atrasoRetentativaMs > 0) {
      await new Promise((resolver) => setTimeout(resolver, atrasoRetentativaMs));
    }
  }
  throw ultimoErro instanceof Error ? ultimoErro : new Error(String(ultimoErro));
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

function dentroDeAlgumaRegiao(
  lat: number,
  lon: number,
  regioes: ReadonlyArray<RegiaoSinotica>,
): boolean {
  for (const r of regioes) {
    if (
      lat >= r.minLat - MARGEM_REGIAO_CADASTRO_GRAUS &&
      lat <= r.maxLat + MARGEM_REGIAO_CADASTRO_GRAUS &&
      lon >= r.minLon - MARGEM_REGIAO_CADASTRO_GRAUS &&
      lon <= r.maxLon + MARGEM_REGIAO_CADASTRO_GRAUS
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Coleta as leituras telemétricas de 10 min dos pluviômetros oficiais do CEMADEN nas UFs
 * descobertas automaticamente (todas as 27 UFs brasileiras) a partir do cache derivado de 24 h
 * de `311_24.json`, descartando estações inativas, defasadas (`> 75 min`) ou com ruído elétrico.
 */
export async function coletarPluviometrosCemadenAoVivo(
  picos: PicoCoordenada[],
  opcoes: OpcoesColetaCemaden = {},
): Promise<ColetaPluviometrosCemaden> {
  if (picos.length === 0) return { validas: [], cadastradas: [] };

  const urlCadastro = opcoes.urlCadastroJsonp ?? URL_CEMADEN_CADASTRO_JSONP;
  const urlUfBase = opcoes.urlLeiturasUfBase ?? URL_CEMADEN_LEITURAS_UF_BASE;
  const agora = opcoes.agoraUtc ?? new Date();
  const agoraMs = agora.getTime();
  const saude = opcoes.saude;
  const maxTentativas = Math.max(1, opcoes.maxTentativas ?? 2);
  const atrasoRetentativaMs = Math.max(0, opcoes.atrasoRetentativaMs ?? 300);
  const ttlCacheMs = opcoes.ttlCacheCadastroMs ?? TTL_CACHE_CADASTRO_CEMADEN_MS;
  const hashPicos = calcularHashPicosCemaden(picos);

  const cacheAnterior = opcoes.cacheCadastroAnterior ?? null;
  const cacheAnteriorUtilizavel = Boolean(
    cacheAnterior &&
      cacheAnterior.estacoes.length > 0 &&
      cacheAnterior.ufs_alvo.length > 0,
  );
  const idadeCacheMs =
    cacheAnterior && Number.isFinite(Date.parse(cacheAnterior.atualizado_em))
      ? agoraMs - Date.parse(cacheAnterior.atualizado_em)
      : Infinity;
  const cacheFresco =
    cacheAnteriorUtilizavel &&
    cacheAnterior!.hash_picos === hashPicos &&
    idadeCacheMs >= 0 &&
    idadeCacheMs < ttlCacheMs;

  try {
    let coordsPorId: Map<
      number,
      { latitude: number; longitude: number; uf: string; nomeEstacao: string }
    >;
    let ufsAlvo: string[];
    let cacheCadastroAtualizado: CacheCadastroCemaden | undefined;
    let erroRenovacaoCadastro: string | null = null;

    if (cacheFresco) {
      coordsPorId = hidratarMapaDoCache(cacheAnterior!);
      ufsAlvo = [...cacheAnterior!.ufs_alvo];
    } else {
      try {
        const respCad = await buscarCemadenComRetentativa(
          urlCadastro,
          8000,
          maxTentativas,
          atrasoRetentativaMs,
          "Cadastro CEMADEN",
        );
        const textoJsonp = (await respCad.text()).trim();
        const todasEstacoes = extrairCadastroJsonp(textoJsonp);
        const regioes = agruparRegioesSinoticas(picos);

        coordsPorId = new Map();
        const ufsDescobertas = new Set<string>();
        const tuplasFiltradas: TuplaEstacaoCemaden[] = [];

        for (const [id, est] of todasEstacoes.entries()) {
          if (!dentroDeAlgumaRegiao(est.latitude, est.longitude, regioes)) {
            continue;
          }
          coordsPorId.set(id, est);
          const ufLimpa = est.uf.trim().toUpperCase();
          if (ufLimpa.length === 2) {
            ufsDescobertas.add(ufLimpa);
          }
          tuplasFiltradas.push([
            id,
            est.latitude,
            est.longitude,
            ufLimpa,
            est.nomeEstacao,
          ]);
        }

        ufsAlvo = Array.from(ufsDescobertas).sort();
        cacheCadastroAtualizado = {
          atualizado_em: agora.toISOString(),
          hash_picos: hashPicos,
          ufs_alvo: ufsAlvo,
          estacoes: tuplasFiltradas,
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
        // Escape hatch autorizado: reutiliza cache anterior sem sobrescrevê-lo e sinaliza degradação parcial
        coordsPorId = hidratarMapaDoCache(cacheAnterior!);
        ufsAlvo = [...cacheAnterior!.ufs_alvo];
        erroRenovacaoCadastro = erroCadastro instanceof Error
          ? erroCadastro.message
          : String(erroCadastro);
      }
    }

    if (ufsAlvo.length === 0) {
      return {
        validas: [],
        cadastradas: [],
        ...(cacheCadastroAtualizado ? { cacheCadastroAtualizado } : {}),
      };
    }

    const falhasUfDetalhes: string[] = [];
    const leiturasBrutas: Array<Record<string, unknown>> = [];
    await Promise.all(
      ufsAlvo.map(async (uf) => {
        try {
          const separador = urlUfBase.includes("?") ? "&" : "?";
          const respUf = await buscarCemadenComRetentativa(
            `${urlUfBase}${separador}uf=${uf}`,
            7500,
            maxTentativas,
            atrasoRetentativaMs,
            `UF ${uf}`,
          );
          const jsonUf = await respUf.json();
          if (Array.isArray(jsonUf)) {
            for (const item of jsonUf) {
              if (item && typeof item === "object") {
                leiturasBrutas.push(item as Record<string, unknown>);
              }
            }
          }
        } catch (erroUf) {
          const motivo = erroUf instanceof Error
            ? erroUf.message
            : String(erroUf);
          falhasUfDetalhes.push(`${uf} (${motivo})`);
        }
      }),
    );

    if (falhasUfDetalhes.length === ufsAlvo.length) {
      throw new Error(
        `Todas as ${ufsAlvo.length} UFs do CEMADEN falharam: ${
          falhasUfDetalhes.join(", ")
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
      // Rejeita estações offline/congeladas (> 75 min) ou com relógio irreconciliável (> 45 min no futuro)
      if (idadeMinutos < -45 || idadeMinutos > 75) continue;

      const ult10m = lerMilimetrosValidos(item.ultimovalor, 50);
      const acc1h = lerMilimetrosValidos(item.acc1hr, 180);
      const acc24h = lerMilimetrosValidos(item.acc24hr, 450);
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
        nomeEstacao: String(item.nomeestacao ?? ""),
        latitude: cad.latitude,
        longitude: cad.longitude,
        mmHoraAoVivo: arredondar(mmHoraAoVivo, 2),
        ultimos10mMm: arredondar(ult10m, 2),
        acumulado1hMm: acc1h ?? 0,
        acumulado1hBrutoMm: acc1h,
        acumulado24hMm: acc24h,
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
    if (falhasUfDetalhes.length > 0) {
      avisosParciais.push(
        `${falhasUfDetalhes.length}/${ufsAlvo.length} UFs falharam: ${
          falhasUfDetalhes.sort().join(", ")
        }`,
      );
    }

    if (avisosParciais.length > 0) {
      saude?.registrarParcial("cemaden", `${resumo}; ${avisosParciais.join("; ")}`);
    } else {
      saude?.registrarSucesso("cemaden", resumo);
    }
    return {
      validas,
      cadastradas: Array.from(coordsPorId, ([idEstacao, cad]) => ({
        idEstacao,
        ...cad,
      })),
      ...(cacheCadastroAtualizado ? { cacheCadastroAtualizado } : {}),
    };
  } catch (erro) {
    saude?.registrarFalha("cemaden", erro);
    console.warn(
      `[atualizar-dados-dinamicos] Pluviômetros CEMADEN indisponíveis (${erro}).`,
    );
    return { validas: [], cadastradas: null };
  }
}

/**
 * Interpola por inverso do quadrado da distância (Shepard IDW, `raio <= 0,16° ≈ 17,5 km`)
 * a taxa real de chuva medida em solo pelos pluviômetros telemétricos próximos.
 * Estações secas (`0 mm/h`) entram no denominador para conter a mancha onde não chove.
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

function extrairCadastroJsonp(
  texto: string,
): Map<
  number,
  { latitude: number; longitude: number; uf: string; nomeEstacao: string }
> {
  const ini = texto.indexOf("(");
  const fim = texto.lastIndexOf(")");
  const miolo = ini >= 0 && fim > ini ? texto.slice(ini + 1, fim) : texto;
  const parsed = JSON.parse(miolo);
  const lista = Array.isArray(parsed) ? parsed[0]?.estacao : parsed?.estacao;
  if (!Array.isArray(lista)) {
    throw new Error("Formato JSONP inesperado em 311_24.json");
  }
  const mapa = new Map<
    number,
    { latitude: number; longitude: number; uf: string; nomeEstacao: string }
  >();
  for (const e of lista) {
    if (Number(e?.status ?? 0) !== 0) continue;
    const id = Number(e?.idestacao);
    const lat = Number(e?.latitude);
    const lon = Number(e?.longitude);
    if (
      Number.isFinite(id) &&
      Number.isFinite(lat) &&
      Number.isFinite(lon) &&
      lat >= -35 &&
      lat <= 6 &&
      lon >= -75 &&
      lon <= -30
    ) {
      mapa.set(id, {
        latitude: lat,
        longitude: lon,
        uf: String(e?.uf ?? ""),
        nomeEstacao: String(e?.nomeestacao ?? ""),
      });
    }
  }
  return mapa;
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
  const txt = String(valor).trim().replace(",", ".");
  if (txt === "" || txt === "-") return null;
  const n = Number(txt);
  if (!Number.isFinite(n) || n < 0 || n > tetoSanidadeMm) return null;
  return n;
}
