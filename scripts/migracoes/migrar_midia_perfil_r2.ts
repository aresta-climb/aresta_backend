// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Utilitário idempotente one-off de migração das fotos de perfil do bucket legado
 * `aresta-serving` (`perfil/{autor_id_publico}/{arquivo}`) para o bucket dedicado
 * `aresta-perfil` (`{autor_id_publico}/{arquivo}`) com verificação bit a bit SHA-256
 * na releitura do destino (`PMA-0057`).
 */

import {
  construirChaveR2MidiaPerfil,
  validarAssinaturaWebp,
  validarAutorIdPublico,
  validarNomeArquivoMidiaPerfil,
} from "../../aresta_api/openapi/generated/ts/identidade_perfil.ts";
import { calcularSha256Hex } from "../../supabase/functions/atualizar-dados-dinamicos/publicador_r2_sigv4.ts";
import {
  ClienteR2MigracaoSigV4,
  type InterfaceClienteR2Migracao,
} from "./cliente_r2_migracao.ts";

export const BUCKET_ORIGEM_PADRAO = "aresta-serving";
export const BUCKET_DESTINO_PADRAO = "aresta-perfil";
export const PREFIXO_LEGADO_PERFIL = "perfil/";
const CONTENT_TYPE_WEBP_ESPERADO = "image/webp";

export interface ChaveLegadaAnalisada {
  autorIdPublico: string;
  arquivo: string;
  chaveDestino: string;
}

export interface ArgumentosCliMigracao {
  dryRun: boolean;
  limparOrigem: boolean;
}

export interface OpcoesMigrarMidiaPerfilR2 {
  clienteOrigem: InterfaceClienteR2Migracao;
  clienteDestino: InterfaceClienteR2Migracao;
  bucketOrigem?: string;
  bucketDestino?: string;
  dryRun?: boolean;
  limparOrigem?: boolean;
  relatarLog?: (mensagem: string) => void;
}

export interface RelatorioMigracaoMidiaPerfil {
  modoDryRun: boolean;
  totalListados: number;
  totalMigrados: number;
  totalRemovidosOrigem: number;
  chavesDestinoConfirmadas: string[];
}

export interface OpcoesCliMigracao {
  lerEnv?: (chave: string) => string | undefined;
  imprimir?: (linha: string) => void;
  fetchFn?: typeof fetch;
}

function normalizarContentType(valor: string | null): string {
  if (valor === null) {
    return "";
  }
  return valor.split(";")[0].trim().toLowerCase();
}

/**
 * Valida em modo Fail-Fast que a chave legada tem exatamente 3 segmentos
 * (`perfil/{autor_id_publico}/{arquivo}.webp`) e deriva a chave de destino de 2 segmentos.
 */
export function analisarChaveLegadaMidiaPerfil(
  chaveOrigem: string,
): ChaveLegadaAnalisada {
  const segmentos = chaveOrigem.split("/");
  if (segmentos.length !== 3 || segmentos[0] !== "perfil") {
    throw new Error(
      `Chave legada fora do padrão esperado perfil/{autor_id_publico}/{arquivo}: ${chaveOrigem}`,
    );
  }
  const autorIdPublico = segmentos[1];
  const arquivo = segmentos[2];
  if (!validarAutorIdPublico(autorIdPublico)) {
    throw new Error(
      `autor_id_publico inválido na chave legada (${chaveOrigem}): ${autorIdPublico}`,
    );
  }
  if (!validarNomeArquivoMidiaPerfil(arquivo)) {
    throw new Error(
      `Nome de arquivo de mídia de perfil inválido na chave legada (${chaveOrigem}): ${arquivo}`,
    );
  }
  return {
    autorIdPublico,
    arquivo,
    chaveDestino: construirChaveR2MidiaPerfil(autorIdPublico, arquivo),
  };
}

/** Interpreta flags da CLI em modo Fail-Fast (`--dry-run` e `--limpar-origem`). */
export function analisarArgumentosCliMigracao(
  args: readonly string[],
): ArgumentosCliMigracao {
  let dryRun = false;
  let limparOrigem = false;
  for (const arg of args) {
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--limpar-origem") {
      limparOrigem = true;
    } else {
      throw new Error(
        `Argumento CLI desconhecido: ${arg}. Use apenas --dry-run e/ou --limpar-origem.`,
      );
    }
  }
  return { dryRun, limparOrigem };
}

/**
 * Executa a migração idempotente e verificada por SHA-256 de `perfil/*` em `aresta-serving`
 * para `{autor_id_publico}/{arquivo}` em `aresta-perfil`.
 */
export async function migrarMidiaPerfilR2(
  opcoes: OpcoesMigrarMidiaPerfilR2,
): Promise<RelatorioMigracaoMidiaPerfil> {
  const bucketOrigem = opcoes.bucketOrigem ?? BUCKET_ORIGEM_PADRAO;
  const bucketDestino = opcoes.bucketDestino ?? BUCKET_DESTINO_PADRAO;
  const dryRun = opcoes.dryRun ?? false;
  const limparOrigem = opcoes.limparOrigem ?? false;
  const log = opcoes.relatarLog ?? (() => {});

  const listados = await opcoes.clienteOrigem.listarObjetos(
    bucketOrigem,
    PREFIXO_LEGADO_PERFIL,
  );

  // Fase 1: validação Fail-Fast de 100% das chaves antes de qualquer escrita ou remoção
  const plano = listados.map((item) => ({
    chaveOrigem: item.chave,
    ...analisarChaveLegadaMidiaPerfil(item.chave),
  }));

  if (dryRun) {
    log(
      `[dry-run] ${plano.length} objeto(s) validado(s) em ${bucketOrigem}/${PREFIXO_LEGADO_PERFIL}; nenhuma escrita ou remoção executada.`,
    );
    return {
      modoDryRun: true,
      totalListados: plano.length,
      totalMigrados: 0,
      totalRemovidosOrigem: 0,
      chavesDestinoConfirmadas: [],
    };
  }

  // Fase 2: cópia com preservação de metadados + releitura verificada bit a bit (SHA-256)
  const chavesDestinoConfirmadas: string[] = [];
  for (const item of plano) {
    const origem = await opcoes.clienteOrigem.baixarObjeto(
      bucketOrigem,
      item.chaveOrigem,
    );
    if (!origem) {
      throw new Error(
        `Objeto listado não encontrado na origem (${bucketOrigem}/${item.chaveOrigem}).`,
      );
    }
    if (normalizarContentType(origem.contentType) !== CONTENT_TYPE_WEBP_ESPERADO) {
      throw new Error(
        `Content-Type inválido na origem (${bucketOrigem}/${item.chaveOrigem}): esperado image/webp, recebido ${String(origem.contentType)}.`,
      );
    }
    if (!validarAssinaturaWebp(origem.corpo)) {
      throw new Error(
        `Bytes fora da assinatura WebP (RIFF....WEBP) na origem (${bucketOrigem}/${item.chaveOrigem}).`,
      );
    }

    const sha256Origem = await calcularSha256Hex(origem.corpo);
    const contentTypeOrigem = origem.contentType as string;
    await opcoes.clienteDestino.gravarObjeto({
      bucket: bucketDestino,
      chave: item.chaveDestino,
      corpo: origem.corpo,
      contentType: contentTypeOrigem,
      cacheControl: origem.cacheControl ?? undefined,
    });

    const destino = await opcoes.clienteDestino.baixarObjeto(
      bucketDestino,
      item.chaveDestino,
    );
    if (!destino) {
      throw new Error(
        `Objeto recém-gravado não encontrado no destino (${bucketDestino}/${item.chaveDestino}).`,
      );
    }
    const sha256Destino = await calcularSha256Hex(destino.corpo);
    if (sha256Destino !== sha256Origem) {
      throw new Error(
        `Divergência SHA-256 na releitura de ${bucketDestino}/${item.chaveDestino} (origem=${sha256Origem}, destino=${sha256Destino}).`,
      );
    }
    if (normalizarContentType(destino.contentType) !== CONTENT_TYPE_WEBP_ESPERADO) {
      throw new Error(
        `Content-Type divergente no destino (${bucketDestino}/${item.chaveDestino}): ${String(destino.contentType)}.`,
      );
    }
    if (destino.cacheControl !== origem.cacheControl) {
      throw new Error(
        `Cache-Control divergente no destino (${bucketDestino}/${item.chaveDestino}): origem=${String(origem.cacheControl)}, destino=${String(destino.cacheControl)}.`,
      );
    }

    chavesDestinoConfirmadas.push(item.chaveDestino);
    log(
      `[ok] ${bucketOrigem}/${item.chaveOrigem} -> ${bucketDestino}/${item.chaveDestino} (sha256=${sha256Destino})`,
    );
  }

  // Fase 3: remoção na origem exclusivamente após 100% do lote confirmado no destino
  let totalRemovidosOrigem = 0;
  if (limparOrigem) {
    for (const item of plano) {
      await opcoes.clienteOrigem.removerObjeto(bucketOrigem, item.chaveOrigem);
      totalRemovidosOrigem++;
    }
  }

  return {
    modoDryRun: false,
    totalListados: plano.length,
    totalMigrados: chavesDestinoConfirmadas.length,
    totalRemovidosOrigem,
    chavesDestinoConfirmadas,
  };
}

function exigirVariavel(
  lerEnv: (chave: string) => string | undefined,
  nome: string,
): string {
  const valor = (lerEnv(nome) ?? "").trim();
  if (!valor) {
    throw new Error(`Variável de ambiente obrigatória ausente: ${nome}.`);
  }
  return valor;
}

/**
 * Ponto de entrada CLI para migração verificada de mídia de perfil com credenciais
 * independentes de origem (`R2_ORIGEM_*`) e destino (`R2_DESTINO_*`).
 */
export async function executarCliMigracaoMidiaPerfil(
  args: readonly string[],
  opcoes: OpcoesCliMigracao = {},
): Promise<RelatorioMigracaoMidiaPerfil> {
  const { dryRun, limparOrigem } = analisarArgumentosCliMigracao(args);
  const lerEnv = opcoes.lerEnv ?? ((chave: string) => Deno.env.get(chave));
  const imprimir = opcoes.imprimir ?? ((linha: string) => console.log(linha));

  const clienteOrigem = new ClienteR2MigracaoSigV4({
    accountId: exigirVariavel(lerEnv, "R2_ORIGEM_ACCOUNT_ID"),
    accessKeyId: exigirVariavel(lerEnv, "R2_ORIGEM_ACCESS_KEY_ID"),
    secretAccessKey: exigirVariavel(lerEnv, "R2_ORIGEM_SECRET_ACCESS_KEY"),
    urlBaseSobrescrita: lerEnv("R2_ORIGEM_ENDPOINT_URL"),
    fetchFn: opcoes.fetchFn,
  });

  const clienteDestino = new ClienteR2MigracaoSigV4({
    accountId: exigirVariavel(lerEnv, "R2_DESTINO_ACCOUNT_ID"),
    accessKeyId: exigirVariavel(lerEnv, "R2_DESTINO_ACCESS_KEY_ID"),
    secretAccessKey: exigirVariavel(lerEnv, "R2_DESTINO_SECRET_ACCESS_KEY"),
    urlBaseSobrescrita: lerEnv("R2_DESTINO_ENDPOINT_URL"),
    fetchFn: opcoes.fetchFn,
  });

  const bucketOrigem = (lerEnv("R2_BUCKET_ORIGEM") ?? "").trim() ||
    BUCKET_ORIGEM_PADRAO;
  const bucketDestino = (lerEnv("R2_BUCKET_DESTINO") ?? "").trim() ||
    BUCKET_DESTINO_PADRAO;

  const relatorio = await migrarMidiaPerfilR2({
    clienteOrigem,
    clienteDestino,
    bucketOrigem,
    bucketDestino,
    dryRun,
    limparOrigem,
    relatarLog: imprimir,
  });
  imprimir(JSON.stringify(relatorio, null, 2));
  return relatorio;
}

if (import.meta.main) {
  await executarCliMigracaoMidiaPerfil(Deno.args);
}
