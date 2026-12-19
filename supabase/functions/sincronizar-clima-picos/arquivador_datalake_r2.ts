// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Arquivador diário do Data Lake histórico privado em Cloudflare R2 (`aresta-clima-historico`),
 * operando um dia por vez para permanecer dentro de `256 MB` de RAM, aplicando a janela de atraso
 * do PARDIG (`08:00`–`12:00 UTC`), imutabilidade via `ultima_data_arquivada_utc` e proteção de 7 dias.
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
const ENCODER_UTF8 = new TextEncoder();

export interface OpcoesArquivarDataLakeR2 {
  agora: Date;
  bucketHistorico: string;
  ultimaDataArquivadaUtc: string | null;
  ultimoQuadroPardigUtc: string | null;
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

/** Serializa um objeto JSON em UTF-8 e comprime com `CompressionStream("gzip")` nativo do Deno. */
export async function comprimirJsonGzip(dados: unknown): Promise<Uint8Array> {
  const bytesJson = ENCODER_UTF8.encode(JSON.stringify(dados));
  const comprimido = await new Response(
    new Blob([bytesJson]).stream().pipeThrough(new CompressionStream("gzip")),
  ).arrayBuffer();
  return new Uint8Array(comprimido);
}

function possuiQuadroPardig2345(
  dia: LinhaBufferHistoricoDiario,
  dataUtc: string,
): boolean {
  const alvo = `${dataUtc}T23:45:00`;
  return dia.quadros_pardig.some((q) => q.quadro_utc.startsWith(alvo));
}

/**
 * Executa a rotina diária de fechamento e proteção do `buffer_historico_clima_diario`:
 * 1. Lista apenas as chaves `data_utc` (sem carregar JSONB em memória).
 * 2. Purga imediatamente datas `<= ultimaDataArquivadaUtc` já gravadas (sem sobrescrever o R2).
 * 3. Se houver mais de 7 dias anteriores pendentes, purga exclusivamente os excedentes mais antigos
 *    sem carregar seus payloads e emite erro crítico ao Sentry.
 * 4. Para cada dia elegível (`>= D+1 08:00 UTC`), carrega 1 dia por vez respeitando `guardaOrcamento`,
 *    fecha com `pardig_completo: true` (se `23:45Z` presente) ou `false` (a partir das `12:00 UTC`),
 *    e só purga o dia após `HTTP 200` confirmado nos dois arquivos `.json.gz`.
 */
export async function arquivarDiasPendentesDataLakeR2(
  opcoes: OpcoesArquivarDataLakeR2,
): Promise<ResultadoArquivamentoDataLakeR2> {
  const agoraMs = opcoes.agora.getTime();
  const dataUtcHoje = opcoes.agora.toISOString().slice(0, 10);
  let ultimaDataArquivada = opcoes.ultimaDataArquivadaUtc;
  let ultimoQuadroPardig = opcoes.ultimoQuadroPardigUtc;

  const datasArquivadas: string[] = [];
  const datasDescartadasPorTeto7Dias: string[] = [];
  let houveFalhaR2 = false;

  const todasDatas = (await opcoes.listarDatasPendentes()).sort();
  const datasAnteriores = todasDatas.filter((d) => d < dataUtcHoje);

  // Limpa qualquer sobra já arquivada sem reescrever arquivos imutáveis no R2
  const jaArquivadasNoBuffer = ultimaDataArquivada
    ? datasAnteriores.filter((d) => d <= ultimaDataArquivada!)
    : [];
  if (jaArquivadasNoBuffer.length > 0) {
    await opcoes.removerDatas(jaArquivadasNoBuffer);
  }

  let pendentesAbertas = ultimaDataArquivada
    ? datasAnteriores.filter((d) => d > ultimaDataArquivada!)
    : datasAnteriores;

  // Proteção de 7 dias ANTES de carregar payloads em RAM (previne OOM > 256 MB)
  if (pendentesAbertas.length > MAX_DIAS_PENDENTES_BUFFER_R2) {
    const excesso = pendentesAbertas.length - MAX_DIAS_PENDENTES_BUFFER_R2;
    const descartar = pendentesAbertas.slice(0, excesso);
    await opcoes.removerDatas(descartar);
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
        servico: "supabase-sincronizar-clima-picos",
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

    const dia = await opcoes.carregarDia(dataUtc);
    if (!dia) continue;

    const pardigCompleto = possuiQuadroPardig2345(dia, dataUtc);
    if (!pardigCompleto && agoraMs < teto12UtcMs) {
      continue;
    }

    const geradoEm = opcoes.agora.toISOString();
    const arquivoPrevisoes: ArquivoDiarioPrevisoesR2 = {
      versao_schema: VERSAO_SCHEMA_DATALAKE_R2,
      data_utc: dataUtc,
      gerado_em: geradoEm,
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
      const gzPrevisoes = await comprimirJsonGzip(arquivoPrevisoes);
      await opcoes.publicadorR2.publicarObjeto({
        bucket: opcoes.bucketHistorico,
        chave: chavePrevisoes,
        corpo: gzPrevisoes,
        contentType: "application/gzip",
        contentEncoding: "gzip",
      });

      const gzObservacoes = await comprimirJsonGzip(arquivoObservacoes);
      await opcoes.publicadorR2.publicarObjeto({
        bucket: opcoes.bucketHistorico,
        chave: chaveObservacoes,
        corpo: gzObservacoes,
        contentType: "application/gzip",
        contentEncoding: "gzip",
      });

      // Purga SOMENTE após HTTP 200 confirmado nos dois arquivos
      await opcoes.removerDatas([dataUtc]);
      datasArquivadas.push(dataUtc);
      if (!ultimaDataArquivada || dataUtc > ultimaDataArquivada) {
        ultimaDataArquivada = dataUtc;
      }

      if (!pardigCompleto) {
        opcoes.saude?.registrarParcial(
          "pardig",
          `Dia ${dataUtc} fechado às 12:00 UTC sem quadro 23:45Z (pardig_completo=false)`,
        );
        const pisoPardig = `${dataUtc}T23:45:00.000Z`;
        if (
          !ultimoQuadroPardig ||
          Date.parse(ultimoQuadroPardig) < Date.parse(pisoPardig)
        ) {
          ultimoQuadroPardig = pisoPardig;
        }
      }
    } catch (erro) {
      houveFalhaR2 = true;
      opcoes.saude?.registrarFalha("arquivamento_r2_historico", erro);
      await relatarErroSentry(
        erro,
        {
          dsn: opcoes.dsnSentry,
          servico: "supabase-sincronizar-clima-picos",
          ambiente: opcoes.ambienteSentry,
          nivel: "error",
          fingerprint: ["datalake-r2-falha-upload"],
          tags: { fonte: "arquivamento_r2_historico", data_utc: dataUtc },
        },
        opcoes.relatorSentry,
      );
      // Interrompe novos uploads neste tick mantendo os dias intactos no buffer
      break;
    }
  }

  if (!houveFalhaR2) {
    opcoes.saude?.registrarSucesso(
      "arquivamento_r2_historico",
      datasArquivadas.length > 0
        ? `arquivados: ${datasArquivadas.join(", ")}`
        : "nenhum dia elegível para fechamento",
    );
  }

  return {
    datasArquivadas,
    datasDescartadasPorTeto7Dias,
    ultimaDataArquivadaUtc: ultimaDataArquivada,
    ultimoQuadroPardigUtc: ultimoQuadroPardig,
    houveFalhaR2,
  };
}
