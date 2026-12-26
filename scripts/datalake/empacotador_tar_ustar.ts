// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Empacotador e leitor POSIX.1-1988 (`ustar`) determinístico para a camada fria do Data Lake
 * climático no Google Drive (`PEA-0040`).
 *
 * Preserva a chave R2 completa (`v2/...`) em `EntradaTarArquivoFrio.caminho` (paridade 1:1 com
 * a camada quente para leitura parcial HTTP `Range` na `PEA-0044`) sem dupla compressão sobre
 * os micro-arquivos `.json.gz`.
 */

import type { EntradaTarArquivoFrio } from "../../aresta_api/openapi/generated/ts/clima_dinamico.ts";
import { calcularSha256Hex } from "../../supabase/functions/atualizar-dados-dinamicos/publicador_r2_sigv4.ts";

const TAMANHO_BLOCO_TAR = 512;
const LIMITE_NAME_USTAR = 100;
const LIMITE_PREFIX_USTAR = 155;
const LIMITE_TAMANHO_OCTAL_USTAR = 0o77777777777; // 8 GiB - 1
const ENCODER_UTF8 = new TextEncoder();
const DECODER_UTF8 = new TextDecoder("utf-8", { fatal: true });

/** Arquivo em memória pronto para empacotamento em `.tar` POSIX `ustar`. */
export interface EntradaArquivoTar {
  /** Chave R2 completa (`v2/...`) preservada integralmente no cabeçalho TAR e no índice. */
  caminho: string;
  conteudo: Uint8Array;
}

/** Opções determinísticas do empacotador `.tar` POSIX `ustar`. */
export interface OpcoesEmpacotadorTar {
  /** Timestamp UNIX em segundos gravado no campo `mtime` (padrão `0` para determinismo total). */
  mtimeSegundos?: number;
}

/** Resultado do empacotamento `.tar` com `SHA-256` local e mapa exato de offsets por byte. */
export interface ResultadoEmpacotamentoTar {
  bytesTar: Uint8Array;
  tamanhoBytes: number;
  sha256: string;
  entradas: EntradaTarArquivoFrio[];
}

function escreverBytesAscii(
  bloco: Uint8Array,
  offset: number,
  bytes: Uint8Array,
): void {
  bloco.set(bytes, offset);
}

function escreverOctal(
  bloco: Uint8Array,
  offset: number,
  largura: number,
  valor: number,
): void {
  const digitos = largura - 1;
  const texto = Math.max(0, Math.floor(valor)).toString(8).padStart(
    digitos,
    "0",
  );
  const encoded = ENCODER_UTF8.encode(texto);
  bloco.set(encoded, offset);
  bloco[offset + digitos] = 0;
}

function dividirCaminhoUstar(
  caminho: string,
): { prefixBytes: Uint8Array; nameBytes: Uint8Array } {
  if (!caminho || caminho.startsWith("/") || caminho.includes("\\")) {
    throw new Error(`Caminho inválido para entrada TAR POSIX ustar: '${caminho}'.`);
  }
  if (caminho.includes("\0")) {
    throw new Error("Caminho TAR não pode conter caractere NUL.");
  }
  const segmentos = caminho.split("/");
  if (segmentos.some((s) => s.length === 0 || s === "." || s === "..")) {
    throw new Error(
      `Caminho inseguro ou não normalizado para entrada TAR: '${caminho}'.`,
    );
  }

  const totalBytes = ENCODER_UTF8.encode(caminho);
  if (totalBytes.byteLength <= LIMITE_NAME_USTAR) {
    return { prefixBytes: new Uint8Array(0), nameBytes: totalBytes };
  }

  // Busca o ponto de corte '/' mais à direita onde name <= 100 B e prefix <= 155 B
  for (let i = caminho.length - 1; i > 0; i--) {
    if (caminho[i] !== "/") continue;
    const prefixBytes = ENCODER_UTF8.encode(caminho.slice(0, i));
    const nameBytes = ENCODER_UTF8.encode(caminho.slice(i + 1));
    if (
      prefixBytes.byteLength <= LIMITE_PREFIX_USTAR &&
      nameBytes.byteLength <= LIMITE_NAME_USTAR
    ) {
      return { prefixBytes, nameBytes };
    }
  }

  throw new Error(
    `Caminho excede limite POSIX ustar (prefix <= 155 B, name <= 100 B): '${caminho}'.`,
  );
}

function construirCabecalhoUstar(
  caminho: string,
  tamanhoBytes: number,
  mtimeSegundos: number,
): Uint8Array {
  if (tamanhoBytes > LIMITE_TAMANHO_OCTAL_USTAR) {
    throw new Error(
      `Entrada '${caminho}' excede limite POSIX ustar de 8 GiB (${tamanhoBytes} bytes).`,
    );
  }
  const { prefixBytes, nameBytes } = dividirCaminhoUstar(caminho);
  const bloco = new Uint8Array(TAMANHO_BLOCO_TAR);

  escreverBytesAscii(bloco, 0, nameBytes);
  escreverOctal(bloco, 100, 8, 0o644); // mode
  escreverOctal(bloco, 108, 8, 0); // uid
  escreverOctal(bloco, 116, 8, 0); // gid
  escreverOctal(bloco, 124, 12, tamanhoBytes); // size
  escreverOctal(bloco, 136, 12, mtimeSegundos); // mtime
  // Campo chksum preenchido com 8 espaços (0x20) durante o cálculo do checksum
  bloco.fill(0x20, 148, 156);
  bloco[156] = 0x30; // typeflag '0' (arquivo regular)
  escreverBytesAscii(bloco, 257, ENCODER_UTF8.encode("ustar\0"));
  escreverBytesAscii(bloco, 263, ENCODER_UTF8.encode("00"));
  escreverBytesAscii(bloco, 265, ENCODER_UTF8.encode("aresta"));
  escreverBytesAscii(bloco, 297, ENCODER_UTF8.encode("aresta"));
  if (prefixBytes.byteLength > 0) {
    escreverBytesAscii(bloco, 345, prefixBytes);
  }

  let soma = 0;
  for (let i = 0; i < TAMANHO_BLOCO_TAR; i++) {
    soma += bloco[i];
  }
  const chkTexto = soma.toString(8).padStart(6, "0");
  bloco.set(ENCODER_UTF8.encode(chkTexto), 148);
  bloco[154] = 0;
  bloco[155] = 0x20;
  return bloco;
}

function alinharBloco512(tamanho: number): number {
  const resto = tamanho % TAMANHO_BLOCO_TAR;
  return resto === 0 ? tamanho : tamanho + (TAMANHO_BLOCO_TAR - resto);
}

/**
 * Empacota uma lista não vazia de arquivos em formato `.tar` POSIX `ustar` determinístico,
 * ordenado lexicograficamente por `caminho` (ASCII), retornando o `SHA-256` local e o índice
 * exato de offsets (`offset_dados` após o cabeçalho de `512 B`) para leitura parcial HTTP `Range`.
 */
export async function empacotarTarUstar(
  entradasOriginais: ReadonlyArray<EntradaArquivoTar>,
  opcoes: OpcoesEmpacotadorTar = {},
): Promise<ResultadoEmpacotamentoTar> {
  if (entradasOriginais.length === 0) {
    throw new Error(
      "empacotarTarUstar exige pelo menos uma entrada (pacotes vazios devem ser omitidos).",
    );
  }

  const mtimeSegundos = opcoes.mtimeSegundos ?? 0;
  const ordenadas = [...entradasOriginais].sort((a, b) =>
    a.caminho < b.caminho ? -1 : a.caminho > b.caminho ? 1 : 0
  );

  const caminhosVistos = new Set<string>();
  let tamanhoTotal = TAMANHO_BLOCO_TAR * 2; // 2 blocos nulos de terminação
  for (const entrada of ordenadas) {
    if (caminhosVistos.has(entrada.caminho)) {
      throw new Error(`Caminho duplicado no pacote TAR: '${entrada.caminho}'.`);
    }
    caminhosVistos.add(entrada.caminho);
    // Valida previamente caminho e limites antes de alocar o buffer final
    dividirCaminhoUstar(entrada.caminho);
    tamanhoTotal += TAMANHO_BLOCO_TAR +
      alinharBloco512(entrada.conteudo.byteLength);
  }

  const bytesTar = new Uint8Array(tamanhoTotal);
  const entradasIndice: EntradaTarArquivoFrio[] = [];
  let cursor = 0;

  for (const entrada of ordenadas) {
    const cabecalho = construirCabecalhoUstar(
      entrada.caminho,
      entrada.conteudo.byteLength,
      mtimeSegundos,
    );
    bytesTar.set(cabecalho, cursor);
    const offsetDados = cursor + TAMANHO_BLOCO_TAR;
    bytesTar.set(entrada.conteudo, offsetDados);
    entradasIndice.push({
      caminho: entrada.caminho,
      offset_dados: offsetDados,
      tamanho_bytes: entrada.conteudo.byteLength,
    });
    cursor = offsetDados + alinharBloco512(entrada.conteudo.byteLength);
  }

  const sha256 = await calcularSha256Hex(bytesTar);
  return {
    bytesTar,
    tamanhoBytes: bytesTar.byteLength,
    sha256,
    entradas: entradasIndice,
  };
}

function lerTextoNullTerminated(
  bloco: Uint8Array,
  inicio: number,
  comprimento: number,
): string {
  let fim = inicio;
  const limite = inicio + comprimento;
  while (fim < limite && bloco[fim] !== 0) {
    fim++;
  }
  return DECODER_UTF8.decode(bloco.subarray(inicio, fim));
}

function blocoEhTodoZero(bloco: Uint8Array): boolean {
  for (let i = 0; i < bloco.length; i++) {
    if (bloco[i] !== 0) return false;
  }
  return true;
}

/**
 * Desempacota e valida integralmente um arquivo `.tar` POSIX `ustar` (incluindo checksum octal
 * de cada cabeçalho de 512 B e reconstrução `prefix + "/" + name`).
 */
export function desempacotarTarUstar(bytesTar: Uint8Array): EntradaArquivoTar[] {
  if (
    bytesTar.byteLength === 0 ||
    bytesTar.byteLength % TAMANHO_BLOCO_TAR !== 0
  ) {
    throw new Error(
      `Arquivo TAR inválido: tamanho ${bytesTar.byteLength} não é múltiplo positivo de 512 bytes.`,
    );
  }

  const saida: EntradaArquivoTar[] = [];
  let cursor = 0;

  while (cursor + TAMANHO_BLOCO_TAR <= bytesTar.byteLength) {
    const cabecalho = bytesTar.subarray(cursor, cursor + TAMANHO_BLOCO_TAR);
    if (blocoEhTodoZero(cabecalho)) {
      break;
    }

    const chkTexto = lerTextoNullTerminated(cabecalho, 148, 8).trim();
    const chkEsperado = Number.parseInt(chkTexto, 8);
    let somaReal = 0;
    for (let i = 0; i < TAMANHO_BLOCO_TAR; i++) {
      somaReal += i >= 148 && i < 156 ? 0x20 : cabecalho[i];
    }
    if (!Number.isFinite(chkEsperado) || somaReal !== chkEsperado) {
      throw new Error(
        `Checksum TAR inválido no offset ${cursor}: esperado ${chkEsperado}, calculado ${somaReal}.`,
      );
    }

    const name = lerTextoNullTerminated(cabecalho, 0, LIMITE_NAME_USTAR);
    const prefix = lerTextoNullTerminated(cabecalho, 345, LIMITE_PREFIX_USTAR);
    const caminho = prefix.length > 0 ? `${prefix}/${name}` : name;
    const tamanhoTexto = lerTextoNullTerminated(cabecalho, 124, 12).trim();
    const tamanho = Number.parseInt(tamanhoTexto, 8);
    const offsetDados = cursor + TAMANHO_BLOCO_TAR;
    const fimAlinhado = offsetDados + alinharBloco512(tamanho);

    if (
      !Number.isFinite(tamanho) ||
      tamanho < 0 ||
      fimAlinhado > bytesTar.byteLength
    ) {
      throw new Error(
        `Entrada TAR '${caminho}' truncada (tamanho=${tamanho}, offset=${offsetDados}).`,
      );
    }

    saida.push({
      caminho,
      conteudo: bytesTar.slice(offsetDados, offsetDados + tamanho),
    });
    cursor = fimAlinhado;
  }

  return saida;
}
