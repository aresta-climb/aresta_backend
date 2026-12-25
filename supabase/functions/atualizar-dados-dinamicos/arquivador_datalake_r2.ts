// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Arquivador diário do Data Lake histórico privado em Cloudflare R2 (`aresta-clima-historico`),
 * operando um dia por vez com pré-checagem leve pelos ponteiros (evitando recargas repetidas
 * entre `08:00` e `11:59 UTC`), compressão gzip em streaming chunk-a-chunk (controlando pico de
 * RAM dentro dos `256 MB`), janela combinada PARDIG + WeatherNext 3 (`08:00`–`12:00 UTC`),
 * imutabilidade via `ultima_data_arquivada_utc` e proteção de retenção de 7 dias.
 */

import type {
  ArquivoDiarioObservacoesR2,
  ArquivoDiarioPrevisoesR2,
} from "../../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import {
  type InterfaceRelatorSentry,
  relatarErroSentry,
} from "../compartilhado/relator_sentry.ts";
import type { LinhaBufferHistoricoDiario } from "./cliente_estado_orquestrador.ts";
import { deslocarDataIso } from "./historico_chuva_cemaden.ts";
import type { InterfacePublicadorR2 } from "./publicador_r2_fake.ts";
import type { GuardaOrcamentoExecucao } from "./registro_fontes_clima.ts";
import type { RegistroSaudeFontes } from "./saude_fontes.ts";

export const VERSAO_SCHEMA_DATALAKE_R2 = 1;
export const MAX_DIAS_PENDENTES_BUFFER_R2 = 7;
export const RODADAS_DIARIAS_WEATHERNEXT_COMPLETAS = 24;
export const QUADROS_DIARIOS_PARDIG_ESPERADOS = 96;
const ENCODER_UTF8 = new TextEncoder();

export interface OpcoesArquivarDataLakeR2 {
  agora: Date;
  bucketHistorico: string;
  ultimaDataArquivadaUtc: string | null;
  ultimoQuadroPardigUtc: string | null;
  ultimoInitWeatherNextUtc: string | null;
  datasIncompletasAteTeto?: ReadonlyArray<string>;
  listarDatasPendentes: () => Promise<string[]>;
  carregarDia: (dataUtc: string) => Promise<LinhaBufferHistoricoDiario | null>;
  removerDatas: (datasUtc: ReadonlyArray<string>) => Promise<void>;
  publicadorR2: InterfacePublicadorR2;
  guardaOrcamento: GuardaOrcamentoExecucao;
  saude?: RegistroSaudeFontes;
  relatorSentry?: InterfaceRelatorSentry;
  dsnSentry?: string;
  ambienteSentry?: string;
}

export interface ResultadoArquivamentoDataLakeR2 {
  datasArquivadas: string[];
  datasDescartadasPorTeto7Dias: string[];
  ultimaDataArquivadaUtc: string | null;
  ultimoQuadroPardigUtc: string | null;
  ultimoInitWeatherNextUtc: string | null;
  datasIncompletasAteTeto: string[];
  houveFalhaR2: boolean;
}

/** Gera as chaves particionadas imutáveis `ano=AAAA/mes=MM/dia=DD/*.json.gz` do Data Lake R2. */
export function chavesArquivosDiariosR2(dataUtc: string): {
  chavePrevisoes: string;
  chaveObservacoes: string;
} {
  const [ano, mes, dia] = dataUtc.split("-");
  const particao = `ano=${ano}/mes=${mes}/dia=${dia}`;
  return {
    chavePrevisoes: `v1/previsoes/${particao}/previsoes_${dataUtc}.json.gz`,
    chaveObservacoes: `v1/observacoes/${particao}/observacoes_${dataUtc}.json.gz`,
  };
}

/**
 * Serializa `ArquivoDiarioPrevisoesR2` ou `ArquivoDiarioObservacoesR2` incrementalmente
 * (item a item dos arrays pesados) direto em `CompressionStream("gzip")`, evitando alocar
 * uma string JSON monolítica de ~30 MB + cópia UTF-8 simultâneas em RAM.
 */
export async function comprimirArquivoDiarioGzipStreaming(
  arquivo: ArquivoDiarioPrevisoesR2 | ArquivoDiarioObservacoesR2,
): Promise<Uint8Array> {
  const chaves = Object.keys(arquivo) as Array<keyof typeof arquivo>;
  let idxChave = 0;
  let chaveArrayAtiva: string | null = null;
  let arrayAtivo: ReadonlyArray<unknown> = [];
  let idxItem = 0;
  let abriuObjeto = false;

  const fluxo = new ReadableStream<BufferSource>({
    pull(controller) {
      if (!abriuObjeto) {
        abriuObjeto = true;
        controller.enqueue(ENCODER_UTF8.encode("{"));
        return;
      }

      if (chaveArrayAtiva !== null) {
        if (idxItem < arrayAtivo.length) {
          const prefixo = idxItem === 0 ? "" : ",";
          const chunk = `${prefixo}${JSON.stringify(arrayAtivo[idxItem])}`;
          idxItem++;
          controller.enqueue(ENCODER_UTF8.encode(chunk));
          return;
        }
        chaveArrayAtiva = null;
        arrayAtivo = [];
        controller.enqueue(ENCODER_UTF8.encode("]"));
        return;
      }

      while (idxChave < chaves.length) {
        const chave = chaves[idxChave];
        const valor = (arquivo as unknown as Record<string, unknown>)[chave];
        const ehPrimeira = idxChave === 0;
        idxChave++;
        if (valor === undefined) continue;
        const separador = ehPrimeira ? "" : ",";
        if (Array.isArray(valor)) {
          chaveArrayAtiva = chave;
          arrayAtivo = valor;
          idxItem = 0;
          controller.enqueue(
            ENCODER_UTF8.encode(`${separador}${JSON.stringify(chave)}:[`),
          );
          return;
        }
        controller.enqueue(
          ENCODER_UTF8.encode(
            `${separador}${JSON.stringify(chave)}:${JSON.stringify(valor)}`,
          ),
        );
        return;
      }

      controller.enqueue(ENCODER_UTF8.encode("}"));
      controller.close();
    },
  });

  const comprimido = await new Response(
    fluxo.pipeThrough(new CompressionStream("gzip")),
  ).arrayBuffer();
  return new Uint8Array(comprimido);
}

function diagnosticarQuadrosPardig(
  dia: LinhaBufferHistoricoDiario,
  dataUtc: string,
): { completo: boolean; presentes: number; ultimoQuadroUtc: string | null } {
  const alvo = `${dataUtc}T23:45:00`;
  const quadrosDistintos = new Set<string>();
  let ultimoQuadroUtc: string | null = null;
  let completo = false;
  for (const q of dia.quadros_pardig) {
    if (q.quadro_utc.startsWith(alvo)) {
      completo = true;
    }
    quadrosDistintos.add(q.quadro_utc);
    if (!ultimoQuadroUtc || q.quadro_utc > ultimoQuadroUtc) {
      ultimoQuadroUtc = q.quadro_utc;
    }
  }
  return {
    completo,
    presentes: quadrosDistintos.size,
    ultimoQuadroUtc,
  };
}

function formatarFaixasHorasUtc(horasAusentes: ReadonlyArray<number>): string {
  const faixas: string[] = [];
  let inicio = horasAusentes[0];
  let anterior = horasAusentes[0];
  const rotular = (a: number, b: number): string => {
    const fmt = (h: number) => `${String(h).padStart(2, "0")}Z`;
    return a === b ? fmt(a) : `${fmt(a)}-${fmt(b)}`;
  };
  for (let i = 1; i < horasAusentes.length; i++) {
    const atual = horasAusentes[i];
    if (atual === anterior + 1) {
      anterior = atual;
    } else {
      faixas.push(rotular(inicio, anterior));
      inicio = atual;
      anterior = atual;
    }
  }
  faixas.push(rotular(inicio, anterior));
  return faixas.join(", ");
}

function diagnosticarRodadasWeatherNext(
  dia: LinhaBufferHistoricoDiario,
  dataUtc: string,
): { presentes: number; ausentes: string[]; resumoAusentes: string } {
  const prefixoDia = `${dataUtc}T`;
  const horasDistintas = new Set<number>();
  for (const rodada of dia.rodadas) {
    if (rodada.fonte_id !== "weathernext_3") continue;
    for (const serie of Object.values(rodada.previsoes_por_pico)) {
      const r = serie?.rodada_modelo_utc ?? "";
      if (r.startsWith(prefixoDia) && r.length >= 13) {
        horasDistintas.add(Number(r.slice(11, 13)));
        break;
      }
    }
  }
  const horasAusentesNum: number[] = [];
  for (let h = 0; h < RODADAS_DIARIAS_WEATHERNEXT_COMPLETAS; h++) {
    if (!horasDistintas.has(h)) horasAusentesNum.push(h);
  }
  return {
    presentes: horasDistintas.size,
    ausentes: horasAusentesNum.map((h) => `${String(h).padStart(2, "0")}Z`),
    resumoAusentes: horasAusentesNum.length > 0
      ? formatarFaixasHorasUtc(horasAusentesNum)
      : "",
  };
}

function ponteiroCobreInstante(
  ponteiroIso: string | null,
  alvoIso: string,
): boolean {
  if (!ponteiroIso) return false;
  const pMs = Date.parse(ponteiroIso);
  const aMs = Date.parse(alvoIso);
  return Number.isFinite(pMs) && Number.isFinite(aMs) && pMs >= aMs;
}

/**
 * Executa a rotina diária de fechamento e proteção do `buffer_historico_clima_diario`:
 * 1. Lista apenas as chaves `data_utc` (sem carregar JSONB em memória).
 * 2. Purga imediatamente datas `<= ultimaDataArquivadaUtc` sem sobrescrever o R2.
 * 3. Se houver mais de 7 dias anteriores pendentes, purga exclusivamente os excedentes mais antigos
 *    sem carregar payloads e emite erro crítico ao Sentry.
 * 4. Para cada dia elegível (`>= D+1 08:00 UTC`), pré-checa ponteiros e memoização antes de
 *    chamar `carregarDia`, exige PARDIG `23:45Z` + 24 rodadas WeatherNext 3 (`00Z..23Z`) antes
 *    das `12:00 UTC`, fecha em streaming gzip gravando `weathernext_completo` e `pardig_completo`,
 *    e só purga o dia após `HTTP 200` confirmado nos dois arquivos.
 */
export async function arquivarDiasPendentesDataLakeR2(
  opcoes: OpcoesArquivarDataLakeR2,
): Promise<ResultadoArquivamentoDataLakeR2> {
  const agoraMs = opcoes.agora.getTime();
  const dataUtcHoje = opcoes.agora.toISOString().slice(0, 10);
  let ultimaDataArquivada = opcoes.ultimaDataArquivadaUtc;
  let ultimoQuadroPardig = opcoes.ultimoQuadroPardigUtc;
  let ultimoInitWeatherNext = opcoes.ultimoInitWeatherNextUtc;
  const incompletasSet = new Set<string>(opcoes.datasIncompletasAteTeto ?? []);

  const datasArquivadas: string[] = [];
  const datasDescartadasPorTeto7Dias: string[] = [];
  const detalhesIncompletos: string[] = [];
  let houveFalhaR2 = false;

  const todasDatas = (await opcoes.listarDatasPendentes()).sort();
  const datasAnteriores = todasDatas.filter((d) => d < dataUtcHoje);

  // Limpa sobras já arquivadas sem reescrever arquivos imutáveis no R2
  const jaArquivadasNoBuffer = ultimaDataArquivada
    ? datasAnteriores.filter((d) => d <= ultimaDataArquivada!)
    : [];
  if (jaArquivadasNoBuffer.length > 0) {
    await opcoes.removerDatas(jaArquivadasNoBuffer);
    for (const d of jaArquivadasNoBuffer) incompletasSet.delete(d);
  }

  let pendentesAbertas = ultimaDataArquivada
    ? datasAnteriores.filter((d) => d > ultimaDataArquivada!)
    : datasAnteriores;

  // Proteção de 7 dias ANTES de carregar payloads em RAM (previne OOM > 256 MB)
  if (pendentesAbertas.length > MAX_DIAS_PENDENTES_BUFFER_R2) {
    const excesso = pendentesAbertas.length - MAX_DIAS_PENDENTES_BUFFER_R2;
    const descartar = pendentesAbertas.slice(0, excesso);
    await opcoes.removerDatas(descartar);
    for (const d of descartar) incompletasSet.delete(d);
    datasDescartadasPorTeto7Dias.push(...descartar);
    pendentesAbertas = pendentesAbertas.slice(excesso);

    await relatarErroSentry(
      new Error(
        `Buffer Data Lake R2 excedeu o limite de 7 dias pendentes; descartadas datas antigas: ${
          descartar.join(", ")
        }`,
      ),
      {
        dsn: opcoes.dsnSentry,
        servico: "supabase-atualizar-dados-dinamicos",
        ambiente: opcoes.ambienteSentry,
        nivel: "error",
        fingerprint: ["datalake-r2-teto-7-dias"],
        tags: { fonte: "arquivamento_r2_historico" },
        extras: { datas_descartadas: descartar },
      },
      opcoes.relatorSentry,
    );
  }

  for (const dataUtc of pendentesAbertas) {
    if (!opcoes.guardaOrcamento.possuiOrcamento()) break;

    const diaSeguinte = deslocarDataIso(dataUtc, 1);
    const abertura08UtcMs = Date.parse(`${diaSeguinte}T08:00:00.000Z`);
    const teto12UtcMs = Date.parse(`${diaSeguinte}T12:00:00.000Z`);
    if (agoraMs < abertura08UtcMs) continue;

    // Pré-checagem leve (0 bytes lidos do Postgres) antes das 12:00 UTC
    const antesTeto12 = agoraMs < teto12UtcMs;
    if (antesTeto12) {
      if (incompletasSet.has(dataUtc)) continue;
      const pardigCobre = ponteiroCobreInstante(
        ultimoQuadroPardig,
        `${dataUtc}T23:45:00.000Z`,
      );
      const wnCobre = ponteiroCobreInstante(
        ultimoInitWeatherNext,
        `${dataUtc}T23:00:00Z`,
      );
      if (!pardigCobre || !wnCobre) continue;
    }

    const dia = await opcoes.carregarDia(dataUtc);
    if (!dia) continue;

    const diagPardig = diagnosticarQuadrosPardig(dia, dataUtc);
    const diagWn = diagnosticarRodadasWeatherNext(dia, dataUtc);
    const pardigCompleto = diagPardig.completo;
    const weathernextCompleto =
      diagWn.presentes >= RODADAS_DIARIAS_WEATHERNEXT_COMPLETAS;

    if ((!pardigCompleto || !weathernextCompleto) && antesTeto12) {
      // Ambos os ponteiros já ultrapassaram D, portanto lacuna impede completude -> memoiza até 12:00 UTC
      incompletasSet.add(dataUtc);
      continue;
    }

    const geradoEm = opcoes.agora.toISOString();
    const arquivoPrevisoes: ArquivoDiarioPrevisoesR2 = {
      versao_schema: VERSAO_SCHEMA_DATALAKE_R2,
      data_utc: dataUtc,
      gerado_em: geradoEm,
      weathernext_completo: weathernextCompleto,
      picos_coordenadas: dia.picos_coordenadas,
      rodadas: dia.rodadas,
    };
    const arquivoObservacoes: ArquivoDiarioObservacoesR2 = {
      versao_schema: VERSAO_SCHEMA_DATALAKE_R2,
      data_utc: dataUtc,
      gerado_em: geradoEm,
      pardig_completo: pardigCompleto,
      picos_coordenadas: dia.picos_coordenadas,
      ticks_tempo_real: dia.ticks_tempo_real,
      quadros_pardig: dia.quadros_pardig,
      alertas_inmet: dia.alertas_inmet,
    };

    const { chavePrevisoes, chaveObservacoes } = chavesArquivosDiariosR2(dataUtc);

    try {
      const gzPrevisoes = await comprimirArquivoDiarioGzipStreaming(
        arquivoPrevisoes,
      );
      await opcoes.publicadorR2.publicarObjeto({
        bucket: opcoes.bucketHistorico,
        chave: chavePrevisoes,
        corpo: gzPrevisoes,
        contentType: "application/gzip",
        contentEncoding: "gzip",
      });

      const gzObservacoes = await comprimirArquivoDiarioGzipStreaming(
        arquivoObservacoes,
      );
      await opcoes.publicadorR2.publicarObjeto({
        bucket: opcoes.bucketHistorico,
        chave: chaveObservacoes,
        corpo: gzObservacoes,
        contentType: "application/gzip",
        contentEncoding: "gzip",
      });

      // Purga SOMENTE após HTTP 200 confirmado nos dois arquivos
      await opcoes.removerDatas([dataUtc]);
      incompletasSet.delete(dataUtc);
      datasArquivadas.push(dataUtc);
      if (!ultimaDataArquivada || dataUtc > ultimaDataArquivada) {
        ultimaDataArquivada = dataUtc;
      }

      if (!pardigCompleto) {
        const ultimoLabel = diagPardig.ultimoQuadroUtc
          ? `${diagPardig.ultimoQuadroUtc.slice(11, 16)}Z`
          : "nenhum";
        const msgPardig =
          `Dia ${dataUtc} fechado às 12:00 UTC sem quadro PARDIG 23:45Z (${diagPardig.presentes}/${QUADROS_DIARIOS_PARDIG_ESPERADOS} quadros; último: ${ultimoLabel}; pardig_completo=false)`;
        detalhesIncompletos.push(msgPardig);
        await relatarErroSentry(
          new Error(msgPardig),
          {
            dsn: opcoes.dsnSentry,
            servico: "supabase-atualizar-dados-dinamicos",
            ambiente: opcoes.ambienteSentry,
            nivel: "warning",
            fingerprint: ["datalake-r2-fechamento-incompleto", "pardig"],
            tags: {
              fonte: "pardig",
              origem: "arquivador_datalake_r2",
              data_utc: dataUtc,
            },
            extras: {
              data_utc: dataUtc,
              quadros_presentes: diagPardig.presentes,
              quadros_esperados: QUADROS_DIARIOS_PARDIG_ESPERADOS,
              ultimo_quadro_dia_utc: diagPardig.ultimoQuadroUtc,
              ultimo_quadro_pardig_utc: opcoes.ultimoQuadroPardigUtc,
            },
          },
          opcoes.relatorSentry,
        );
        const pisoPardig = `${dataUtc}T23:45:00.000Z`;
        if (
          !ultimoQuadroPardig ||
          Date.parse(ultimoQuadroPardig) < Date.parse(pisoPardig)
        ) {
          ultimoQuadroPardig = pisoPardig;
        }
      }

      if (!weathernextCompleto) {
        const msgWn =
          `Dia ${dataUtc} fechado às 12:00 UTC com ${diagWn.presentes}/${RODADAS_DIARIAS_WEATHERNEXT_COMPLETAS} rodadas WeatherNext 3 (ausentes: ${diagWn.resumoAusentes}; weathernext_completo=false)`;
        detalhesIncompletos.push(msgWn);
        await relatarErroSentry(
          new Error(msgWn),
          {
            dsn: opcoes.dsnSentry,
            servico: "supabase-atualizar-dados-dinamicos",
            ambiente: opcoes.ambienteSentry,
            nivel: "warning",
            fingerprint: ["datalake-r2-fechamento-incompleto", "weathernext_3"],
            tags: {
              fonte: "weathernext_3",
              origem: "arquivador_datalake_r2",
              data_utc: dataUtc,
            },
            extras: {
              data_utc: dataUtc,
              rodadas_presentes: diagWn.presentes,
              rodadas_esperadas: RODADAS_DIARIAS_WEATHERNEXT_COMPLETAS,
              horas_ausentes: diagWn.ausentes,
              ultimo_init_weathernext_utc: opcoes.ultimoInitWeatherNextUtc,
            },
          },
          opcoes.relatorSentry,
        );
        const pisoWn = `${dataUtc}T23:00:00Z`;
        if (
          !ultimoInitWeatherNext ||
          Date.parse(ultimoInitWeatherNext) < Date.parse(pisoWn)
        ) {
          ultimoInitWeatherNext = pisoWn;
        }
      }
    } catch (erro) {
      houveFalhaR2 = true;
      opcoes.saude?.registrarFalha("arquivamento_r2_historico", erro);
      await relatarErroSentry(
        erro,
        {
          dsn: opcoes.dsnSentry,
          servico: "supabase-atualizar-dados-dinamicos",
          ambiente: opcoes.ambienteSentry,
          nivel: "error",
          fingerprint: ["datalake-r2-falha-upload"],
          tags: { fonte: "arquivamento_r2_historico", data_utc: dataUtc },
        },
        opcoes.relatorSentry,
      );
      break;
    }
  }

  // Garante que nenhuma data já arquivada permaneça na lista memoizada
  if (ultimaDataArquivada) {
    for (const d of [...incompletasSet]) {
      if (d <= ultimaDataArquivada) incompletasSet.delete(d);
    }
  }

  if (!houveFalhaR2) {
    if (detalhesIncompletos.length > 0) {
      opcoes.saude?.registrarParcial(
        "arquivamento_r2_historico",
        detalhesIncompletos.join(" | "),
      );
    } else {
      opcoes.saude?.registrarSucesso(
        "arquivamento_r2_historico",
        datasArquivadas.length > 0
          ? `arquivados: ${datasArquivadas.join(", ")}`
          : "nenhum dia elegível para fechamento",
      );
    }
  }

  return {
    datasArquivadas,
    datasDescartadasPorTeto7Dias,
    ultimaDataArquivadaUtc: ultimaDataArquivada,
    ultimoQuadroPardigUtc: ultimoQuadroPardig,
    ultimoInitWeatherNextUtc: ultimoInitWeatherNext,
    datasIncompletasAteTeto: [...incompletasSet].sort(),
    houveFalhaR2,
  };
}
