// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Validação de siglas de UF brasileiras e montagem de envelope JSON em `Uint8Array`
 * por concatenação direta dos bytes brutos retornados pelo CEMADEN, evitando `JSON.parse`
 * na borda para manter o consumo de CPU abaixo de 2 ms no plano gratuito do Cloudflare Workers.
 */

export const MAX_UFS_POR_LOTE_PROXY = 15;
export const TAMANHO_MAXIMO_PAYLOAD_UF_BYTES = 4 * 1024 * 1024;

export const UFS_BRASIL_VALIDAS: ReadonlySet<string> = new Set([
  "AC",
  "AL",
  "AM",
  "AP",
  "BA",
  "CE",
  "DF",
  "ES",
  "GO",
  "MA",
  "MG",
  "MS",
  "MT",
  "PA",
  "PB",
  "PE",
  "PI",
  "PR",
  "RJ",
  "RN",
  "RO",
  "RR",
  "RS",
  "SC",
  "SE",
  "SP",
  "TO",
]);

export type ResultadoAnaliseUfs =
  | { ok: true; ufs: string[] }
  | { ok: false; erro: string };

export type ResultadoValidacaoArrayJsonBruto =
  | { valido: true; inicio: number; fim: number }
  | { valido: false; motivo: string };

export interface SucessoUfBruto {
  uf: string;
  bytesArrayJson: Uint8Array;
}

export interface ErroUfBruto {
  uf: string;
  motivo: string;
}

const encoder = new TextEncoder();

function ehEspacoAscii(byte: number): boolean {
  return byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d;
}

/**
 * Valida, normaliza e deduplica a lista de UFs recebida na query string `ufs`.
 * Impõe limite máximo (`15` por padrão) para proteger o teto de subrequests do Worker.
 */
export function analisarListaUfs(
  parametroUfs: string | null,
  maxUfs = MAX_UFS_POR_LOTE_PROXY,
): ResultadoAnaliseUfs {
  if (!parametroUfs || !parametroUfs.trim()) {
    return { ok: false, erro: "Parâmetro de query 'ufs' é obrigatório." };
  }

  const partes = parametroUfs
    .split(",")
    .map((p) => p.trim().toUpperCase())
    .filter((p) => p.length > 0);

  if (partes.length === 0) {
    return {
      ok: false,
      erro: "Nenhuma sigla de UF válida informada no parâmetro 'ufs'.",
    };
  }

  const ufs: string[] = [];
  const vistas = new Set<string>();
  for (const uf of partes) {
    if (!UFS_BRASIL_VALIDAS.has(uf)) {
      return { ok: false, erro: `Sigla de UF inválida: '${uf}'.` };
    }
    if (!vistas.has(uf)) {
      vistas.add(uf);
      ufs.push(uf);
    }
  }

  if (ufs.length > maxUfs) {
    return {
      ok: false,
      erro: `Máximo de ${maxUfs} UFs por chamada (recebidas ${ufs.length}).`,
    };
  }

  return { ok: true, ufs };
}

/**
 * Confirma em O(1) — sem `JSON.parse` — que os bytes brutos recebidos de `getJson2.php`
 * correspondem a um array JSON delimitado por `[` e `]` (descartando BOM e espaços nas pontas),
 * bloqueando páginas HTML de erro, respostas vazias ou literais `null`.
 */
export function validarPayloadArrayJsonBruto(
  bytes: Uint8Array,
): ResultadoValidacaoArrayJsonBruto {
  if (bytes.byteLength === 0) {
    return { valido: false, motivo: "Corpo vazio retornado pelo CEMADEN." };
  }
  if (bytes.byteLength > TAMANHO_MAXIMO_PAYLOAD_UF_BYTES) {
    return {
      valido: false,
      motivo: `Payload da UF excede o teto de segurança (${bytes.byteLength} bytes).`,
    };
  }

  let inicio = 0;
  // Ignora BOM UTF-8 (EF BB BF) quando presente
  if (
    bytes.byteLength >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf
  ) {
    inicio = 3;
  }
  while (inicio < bytes.byteLength && ehEspacoAscii(bytes[inicio])) {
    inicio++;
  }

  let fim = bytes.byteLength;
  while (fim > inicio && ehEspacoAscii(bytes[fim - 1])) {
    fim--;
  }

  if (fim - inicio < 2) {
    return {
      valido: false,
      motivo: "Resposta do CEMADEN não contém um array JSON válido.",
    };
  }
  if (bytes[inicio] !== 0x5b || bytes[fim - 1] !== 0x5d) {
    return {
      valido: false,
      motivo: "Resposta inesperada do CEMADEN (não é um array JSON '['...']').",
    };
  }

  return { valido: true, inicio, fim };
}

/**
 * Monta o envelope JSON `{"ok":{"UF":[...]},"erros":{"UF":"..."}}` concatenando
 * diretamente os `Uint8Array` validados de cada UF sem executar `JSON.parse` nos payloads.
 */
export function montarEnvelopeLoteBytes(
  sucessos: ReadonlyArray<SucessoUfBruto>,
  erros: ReadonlyArray<ErroUfBruto>,
): Uint8Array<ArrayBuffer> {
  const fragmentos: Uint8Array[] = [];
  fragmentos.push(encoder.encode('{"ok":{'));

  for (let i = 0; i < sucessos.length; i++) {
    const item = sucessos[i];
    const prefixo = `${i > 0 ? "," : ""}${JSON.stringify(item.uf)}:`;
    fragmentos.push(encoder.encode(prefixo));
    fragmentos.push(item.bytesArrayJson);
  }

  fragmentos.push(encoder.encode('},"erros":{'));

  for (let i = 0; i < erros.length; i++) {
    const item = erros[i];
    const entrada = `${i > 0 ? "," : ""}${JSON.stringify(item.uf)}:${
      JSON.stringify(item.motivo)
    }`;
    fragmentos.push(encoder.encode(entrada));
  }

  fragmentos.push(encoder.encode("}}"));

  let tamanhoTotal = 0;
  for (const f of fragmentos) {
    tamanhoTotal += f.byteLength;
  }

  const saida = new Uint8Array(new ArrayBuffer(tamanhoTotal));
  let offset = 0;
  for (const f of fragmentos) {
    saida.set(f, offset);
    offset += f.byteLength;
  }
  return saida;
}
