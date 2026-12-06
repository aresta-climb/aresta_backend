// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  BucketR2Leitura,
  ObjetoBucketR2,
} from "../src/cliente_pacote_r2.ts";

const CODIFICADOR_UTF8 = new TextEncoder();

function codificarVarint(valor: number): number[] {
  const bytes: number[] = [];
  let v = valor >>> 0;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return bytes;
}

export function campoWireVarint(numeroCampo: number, valor: number): Uint8Array {
  return new Uint8Array([
    ...codificarVarint((numeroCampo << 3) | 0),
    ...codificarVarint(valor),
  ]);
}

export function campoWireBytes(
  numeroCampo: number,
  conteudo: Uint8Array
): Uint8Array {
  const cabecalho = [
    ...codificarVarint((numeroCampo << 3) | 2),
    ...codificarVarint(conteudo.length),
  ];
  const saida = new Uint8Array(cabecalho.length + conteudo.length);
  saida.set(cabecalho, 0);
  saida.set(conteudo, cabecalho.length);
  return saida;
}

export function campoWireString(numeroCampo: number, texto: string): Uint8Array {
  return campoWireBytes(numeroCampo, CODIFICADOR_UTF8.encode(texto));
}

export function concatenarBytes(...partes: Uint8Array[]): Uint8Array {
  const total = partes.reduce((soma, p) => soma + p.length, 0);
  const saida = new Uint8Array(total);
  let offset = 0;
  for (const parte of partes) {
    saida.set(parte, offset);
    offset += parte.length;
  }
  return saida;
}

/**
 * Codifica um `Indice` `.binarypb` determinístico para testes de integração.
 */
export function construirBytesIndiceTeste(
  entradas: Array<{ id: string; croquiUid: string; segundosUnix?: number }>
): Uint8Array {
  const resumos = entradas.map((e) => {
    const partes: Uint8Array[] = [
      campoWireString(1, e.id),
      campoWireString(12, e.croquiUid),
    ];
    if (e.segundosUnix !== undefined) {
      partes.push(campoWireBytes(9, campoWireVarint(1, e.segundosUnix)));
    }
    return campoWireBytes(2, concatenarBytes(...partes));
  });
  return concatenarBytes(
    campoWireString(3, "versao-teste"),
    ...resumos
  );
}

/**
 * Codifica um `Croqui` `.binarypb` determinístico rico (com pico, setor e vias) para testes.
 */
export function construirBytesCroquiTeste(opcoes: {
  idSlug: string;
  croquiUid: string;
  nomeCroqui: string;
  descricaoCroqui?: string;
  descricaoPico?: string;
  creditos?: string[];
  nomeAssociacao?: string;
  urlFiliacaoAssociacao?: string;
  setor?: {
    uid: string;
    nome: string;
    descricao?: string;
    tempoAproximacao?: string;
    sinalCelular?: boolean;
    amigavelCriancas?: boolean;
    vias?: Array<{
      uid: string;
      nome: string;
      grauEnum?: number;
      paredeEnum?: number;
      extensao?: number;
      protecoesIntermediarias?: number;
      protecoesParada?: number;
      tipoAncoragem?: string;
      conquistadores?: string[];
      dataAbertura?: string;
      descricao?: string;
      destaque?: boolean;
    }>;
  };
}): Uint8Array {
  const partesCroqui: Uint8Array[] = [
    campoWireString(1, opcoes.idSlug),
    campoWireString(17, opcoes.croquiUid),
    campoWireString(2, opcoes.nomeCroqui),
  ];
  if (opcoes.descricaoCroqui) {
    partesCroqui.push(campoWireString(3, opcoes.descricaoCroqui));
  }
  for (const credito of opcoes.creditos ?? []) {
    partesCroqui.push(campoWireString(4, credito));
  }

  const partesPico: Uint8Array[] = [campoWireString(1, opcoes.nomeCroqui)];
  if (opcoes.descricaoPico) {
    partesPico.push(campoWireString(2, opcoes.descricaoPico));
  }
  if (opcoes.nomeAssociacao) {
    partesPico.push(campoWireString(6, opcoes.nomeAssociacao));
  }
  if (opcoes.urlFiliacaoAssociacao) {
    partesPico.push(campoWireString(7, opcoes.urlFiliacaoAssociacao));
  }

  if (opcoes.setor) {
    const s = opcoes.setor;
    const partesSetor: Uint8Array[] = [
      campoWireString(16, s.uid),
      campoWireString(1, s.nome),
    ];
    if (s.descricao) partesSetor.push(campoWireString(9, s.descricao));
    if (s.sinalCelular) partesSetor.push(campoWireVarint(6, 1));
    if (s.amigavelCriancas) partesSetor.push(campoWireVarint(7, 1));
    if (s.tempoAproximacao) {
      partesSetor.push(
        campoWireBytes(
          4,
          concatenarBytes(
            campoWireString(1, "Trilha Principal"),
            campoWireString(3, s.tempoAproximacao)
          )
        )
      );
    }
    for (const v of s.vias ?? []) {
      const partesVia: Uint8Array[] = [campoWireString(1, v.nome)];
      if (v.destaque) partesVia.push(campoWireVarint(18, 1));
      if (v.grauEnum !== undefined) partesVia.push(campoWireVarint(2, v.grauEnum));
      if (v.paredeEnum !== undefined) partesVia.push(campoWireVarint(5, v.paredeEnum));
      if (v.extensao !== undefined) partesVia.push(campoWireVarint(6, v.extensao));
      if (v.protecoesIntermediarias !== undefined) {
        partesVia.push(campoWireVarint(7, v.protecoesIntermediarias));
      }
      if (v.protecoesParada !== undefined) {
        partesVia.push(campoWireVarint(8, v.protecoesParada));
      }
      if (v.tipoAncoragem) partesVia.push(campoWireString(9, v.tipoAncoragem));
      for (const conq of v.conquistadores ?? []) {
        partesVia.push(campoWireString(10, conq));
      }
      if (v.dataAbertura) partesVia.push(campoWireString(11, v.dataAbertura));
      if (v.descricao) partesVia.push(campoWireString(13, v.descricao));

      const escaladaBytes = concatenarBytes(
        campoWireString(8, v.uid),
        campoWireBytes(1, concatenarBytes(...partesVia))
      );
      partesSetor.push(campoWireBytes(11, escaladaBytes));
    }

    const arquivoSetor = campoWireBytes(2, concatenarBytes(...partesSetor));
    const setorOuGrupo = campoWireBytes(1, arquivoSetor);
    partesPico.push(campoWireBytes(11, setorOuGrupo));
  }

  partesCroqui.push(campoWireBytes(6, concatenarBytes(...partesPico)));
  return concatenarBytes(...partesCroqui);
}

/**
 * Fake determinístico em memória do bucket Cloudflare R2 (`aresta-serving`).
 */
export class BucketR2Fake implements BucketR2Leitura {
  private readonly objetos = new Map<string, Uint8Array>();
  private mensagemFalhaAtiva: string | null = null;
  public readonly chavesConsultadas: string[] = [];

  configurarFalha(mensagemErro: string | null): void {
    this.mensagemFalhaAtiva = mensagemErro;
  }

  inserirObjeto(chave: string, conteudo: Uint8Array): void {
    this.objetos.set(chave, new Uint8Array(conteudo));
  }

  removerObjeto(chave: string): void {
    this.objetos.delete(chave);
  }

  get(chave: string): Promise<ObjetoBucketR2 | null> {
    this.chavesConsultadas.push(chave);

    if (this.mensagemFalhaAtiva !== null) {
      return Promise.reject(new Error(this.mensagemFalhaAtiva));
    }

    const bytes = this.objetos.get(chave);
    if (!bytes) {
      return Promise.resolve(null);
    }

    const copia = new Uint8Array(bytes);
    return Promise.resolve({
      arrayBuffer(): Promise<ArrayBuffer> {
        return Promise.resolve(copia.buffer.slice(
          copia.byteOffset,
          copia.byteOffset + copia.byteLength
        ));
      },
    });
  }
}
