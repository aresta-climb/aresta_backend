// SPDX-License-Identifier: MPL-2.0
// Copyright (C) 2026 Aresta Contributors

export interface ResultadoValidacaoEscopo {
  valido: boolean;
  arquivosForaDoEscopo: string[];
}

function possuiCaractereControle(texto: string): boolean {
  for (let i = 0; i < texto.length; i++) {
    const codigo = texto.charCodeAt(i);
    if (codigo <= 0x1f || codigo === 0x7f) {
      return true;
    }
  }
  return false;
}

function ehCaminhoValidoEmDatabase(caminhoBruto: string): boolean {
  if (!caminhoBruto || possuiCaractereControle(caminhoBruto)) {
    return false;
  }
  const normalizado = caminhoBruto.replace(/\\/g, "/").trim();
  if (!normalizado.startsWith("database/") || normalizado.endsWith("/")) {
    return false;
  }
  if (normalizado.includes("//")) {
    return false;
  }
  const segmentos = normalizado.split("/");
  return segmentos.every((seg) => seg.length > 0 && seg !== "." && seg !== "..");
}

export function validarEscopoArquivos(caminhosArquivos: string[]): ResultadoValidacaoEscopo {
  if (!caminhosArquivos || caminhosArquivos.length === 0) {
    return {
      valido: false,
      arquivosForaDoEscopo: [],
    };
  }

  const arquivosForaDoEscopo: string[] = [];

  for (const caminho of caminhosArquivos) {
    if (!ehCaminhoValidoEmDatabase(caminho)) {
      arquivosForaDoEscopo.push(caminho);
    }
  }

  return {
    valido: arquivosForaDoEscopo.length === 0,
    arquivosForaDoEscopo,
  };
}
