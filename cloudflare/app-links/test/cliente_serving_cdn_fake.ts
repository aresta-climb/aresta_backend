// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { decodificarCroqui } from "../../../aresta_api/proto/generated/ts/croqui.ts";
import { decodificarIndice } from "../../../aresta_api/proto/generated/ts/indice.ts";
import {
  abreviarChecksumThumbnail,
  ClienteServingCdn,
  construirSnapshotIndice,
  RespostaThumbnailOg,
  ResultadoPacoteCroquiServing,
  SnapshotIndiceServing,
  validarPacoteTraducaoDecodificado,
} from "../src/cliente_serving_cdn.ts";
import { PacoteTraducaoCroqui } from "../../../aresta_api/proto/generated/ts/traducao_croqui.ts";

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
 * Codifica um `Indice` `.binarypb` determinístico com hashes SHA-256 de croqui e thumbnail.
 */
export function construirBytesIndiceTeste(
  entradas: Array<{
    id: string;
    croquiUid: string;
    caminhoRelativo?: string;
    checksumSha256Croqui?: string;
    checksumSha256Thumbnail?: string;
    segundosUnix?: number;
    precomputados?: {
      totalEscaladas?: number;
      totalSetores?: number;
      totalGrupos?: number;
    };
  }>
): Uint8Array {
  const resumos = entradas.map((e) => {
    const partes: Uint8Array[] = [
      campoWireString(1, e.id),
      campoWireString(12, e.croquiUid),
    ];
    if (e.caminhoRelativo) {
      partes.push(campoWireString(5, e.caminhoRelativo));
    }
    if (e.checksumSha256Croqui) {
      partes.push(campoWireString(6, e.checksumSha256Croqui));
    }
    if (e.checksumSha256Thumbnail) {
      partes.push(campoWireString(8, e.checksumSha256Thumbnail));
    }
    if (e.segundosUnix !== undefined) {
      partes.push(campoWireBytes(9, campoWireVarint(1, e.segundosUnix)));
    }
    if (e.precomputados) {
      const partesPre: Uint8Array[] = [];
      if (e.precomputados.totalEscaladas !== undefined) {
        partesPre.push(campoWireVarint(1, e.precomputados.totalEscaladas));
      }
      if (e.precomputados.totalSetores !== undefined) {
        partesPre.push(campoWireVarint(2, e.precomputados.totalSetores));
      }
      if (e.precomputados.totalGrupos !== undefined) {
        partesPre.push(campoWireVarint(3, e.precomputados.totalGrupos));
      }
      partes.push(campoWireBytes(11, concatenarBytes(...partesPre)));
    }
    return campoWireBytes(2, concatenarBytes(...partes));
  });
  return concatenarBytes(campoWireString(3, "versao-teste"), ...resumos);
}

/**
 * Codifica um `Croqui` `.binarypb` determinístico rico (com pico, setor e vias) para testes.
 */
export function construirBytesCroquiTeste(opcoes: {
  idSlug: string;
  croquiUid: string;
  nomeCroqui: string;
  idiomaOriginal?: string;
  resumo?: string;
  descricaoCroqui?: string;
  descricaoPico?: string;
  creditos?: string[];
  nomeAssociacao?: string;
  urlFiliacaoAssociacao?: string;
  idiomasTraducaoDisponiveis?: string[];
  arquivosExternos?: Array<{
    caminho: string;
    checksumSha256: string;
  }>;
  setor?: {
    uid: string;
    nome: string;
    descricao?: string;
    sinalCelular?: boolean;
    amigavelCriancas?: boolean;
    mapas?: Array<{
      caminhoImagem: string;
      largura: number;
      altura: number;
      destaquesVias?: Array<{
        alvoUid: string;
        pontoUid: string;
        cx: number;
        cy: number;
        raio: number;
      }>;
    }>;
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
      betasFontes?: number[];
    }>;
  };
}): Uint8Array {
  const partesCroqui: Uint8Array[] = [
    campoWireString(1, opcoes.idSlug),
    campoWireString(17, opcoes.croquiUid),
    campoWireString(2, opcoes.nomeCroqui),
  ];
  if (opcoes.idiomaOriginal) {
    partesCroqui.push(campoWireString(34, opcoes.idiomaOriginal));
  }
  if (opcoes.resumo) {
    partesCroqui.push(campoWireString(21, opcoes.resumo));
  }
  if (opcoes.descricaoCroqui) {
    partesCroqui.push(campoWireString(3, opcoes.descricaoCroqui));
  }
  if (
    opcoes.idiomasTraducaoDisponiveis &&
    opcoes.idiomasTraducaoDisponiveis.length > 0
  ) {
    const precompBytes = concatenarBytes(
      ...opcoes.idiomasTraducaoDisponiveis.map((loc) => campoWireString(9, loc))
    );
    partesCroqui.push(campoWireBytes(31, precompBytes));
  }
  for (const credito of opcoes.creditos ?? []) {
    partesCroqui.push(campoWireString(4, credito));
  }
  for (const arq of opcoes.arquivosExternos ?? []) {
    partesCroqui.push(
      campoWireBytes(
        7,
        concatenarBytes(
          campoWireString(1, arq.caminho),
          campoWireString(2, arq.checksumSha256)
        )
      )
    );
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
    for (const m of s.mapas ?? []) {
      const partesMapa: Uint8Array[] = [
        campoWireString(1, m.caminhoImagem),
        campoWireVarint(2, m.largura),
        campoWireVarint(3, m.altura),
      ];
      for (const d of m.destaquesVias ?? []) {
        const circuloBytes = concatenarBytes(
          campoWireVarint(1, d.cx),
          campoWireVarint(2, d.cy),
          campoWireVarint(3, d.raio)
        );
        const poiBytes = concatenarBytes(
          campoWireString(13, d.pontoUid),
          campoWireString(10, "#FFD600"),
          campoWireBytes(6, circuloBytes)
        );
        const refBytes = concatenarBytes(
          campoWireString(7, d.alvoUid),
          campoWireString(8, d.pontoUid)
        );
        partesMapa.push(campoWireBytes(4, poiBytes));
        partesMapa.push(campoWireBytes(6, refBytes));
      }
      partesSetor.push(campoWireBytes(13, concatenarBytes(...partesMapa)));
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

      const partesEscalada: Uint8Array[] = [
        campoWireString(8, v.uid),
        campoWireBytes(1, concatenarBytes(...partesVia)),
      ];
      for (const [idxBeta, fonte] of (v.betasFontes ?? []).entries()) {
        partesEscalada.push(
          campoWireBytes(
            6,
            concatenarBytes(
              campoWireString(1, `https://video.exemplo/${idxBeta}`),
              campoWireString(2, `Beta ${idxBeta + 1}`),
              campoWireVarint(3, fonte)
            )
          )
        );
      }
      partesSetor.push(campoWireBytes(11, concatenarBytes(...partesEscalada)));
    }

    const arquivoSetor = campoWireBytes(2, concatenarBytes(...partesSetor));
    const setorOuGrupo = campoWireBytes(1, arquivoSetor);
    partesPico.push(campoWireBytes(11, setorOuGrupo));
  }

  partesCroqui.push(campoWireBytes(6, concatenarBytes(...partesPico)));
  return concatenarBytes(...partesCroqui);
}

/**
 * Fake determinístico em memória do cliente CDN (`serving.arestaclimb.com/v4`).
 */
export class ClienteServingCdnFake implements ClienteServingCdn {
  private bytesIndice: Uint8Array | null = null;
  private readonly pacotesCroquis = new Map<string, Uint8Array>();
  private readonly pacotesTraducao = new Map<string, Uint8Array>();
  private readonly thumbnails = new Map<string, Uint8Array>();
  private mensagemFalhaAtiva: string | null = null;
  private mensagemFalhaTraducaoAtiva: string | null = null;
  public readonly requisicoesThumbnail: Array<{ idSlug: string; metodo: string }> = [];
  public readonly requisicoesTraducao: Array<{
    idSlug: string;
    locale: string;
    checksumSha256: string;
  }> = [];

  configurarFalha(mensagemErro: string | null): void {
    this.mensagemFalhaAtiva = mensagemErro;
  }

  configurarFalhaTraducao(mensagemErro: string | null): void {
    this.mensagemFalhaTraducaoAtiva = mensagemErro;
  }

  definirIndiceBytes(conteudo: Uint8Array | null): void {
    this.bytesIndice = conteudo ? new Uint8Array(conteudo) : null;
  }

  inserirPacoteCroqui(idSlug: string, conteudo: Uint8Array): void {
    this.pacotesCroquis.set(idSlug, new Uint8Array(conteudo));
  }

  inserirPacoteTraducao(
    idSlug: string,
    locale: string,
    conteudo: Uint8Array
  ): void {
    this.pacotesTraducao.set(
      `${idSlug.trim()}::${locale.trim()}`,
      new Uint8Array(conteudo)
    );
  }

  inserirThumbnail(idSlug: string, conteudo: Uint8Array): void {
    this.thumbnails.set(idSlug, new Uint8Array(conteudo));
  }

  private obterMapaThumbnailsCurtos(): Map<string, string> {
    const mapa = new Map<string, string>();
    if (!this.bytesIndice) return mapa;
    const indice = decodificarIndice(this.bytesIndice);
    for (const r of indice.croquis) {
      const curto = abreviarChecksumThumbnail(r.checksum_sha256_thumbnail);
      if (r.id.trim() && curto) {
        mapa.set(r.id.trim(), curto);
      }
    }
    return mapa;
  }

  obterSnapshotIndice(): Promise<SnapshotIndiceServing> {
    if (this.mensagemFalhaAtiva !== null) {
      return Promise.reject(new Error(this.mensagemFalhaAtiva));
    }
    const indice = this.bytesIndice ? decodificarIndice(this.bytesIndice) : null;
    return Promise.resolve(construirSnapshotIndice(indice));
  }

  obterPacoteCroqui(idSlug: string): Promise<ResultadoPacoteCroquiServing> {
    if (this.mensagemFalhaAtiva !== null) {
      return Promise.reject(new Error(this.mensagemFalhaAtiva));
    }
    const slugLimpo = idSlug.trim();
    const checksumThumbnailCurto =
      this.obterMapaThumbnailsCurtos().get(slugLimpo) ?? null;
    const bytes = this.pacotesCroquis.get(slugLimpo);
    return Promise.resolve({
      croqui: bytes ? decodificarCroqui(bytes) : null,
      checksumThumbnailCurto,
    });
  }

  obterPacoteTraducaoCroqui(
    idSlug: string,
    locale: string,
    checksumSha256: string,
    croquiUidEsperado?: string
  ): Promise<PacoteTraducaoCroqui> {
    this.requisicoesTraducao.push({ idSlug, locale, checksumSha256 });
    if (this.mensagemFalhaAtiva !== null) {
      return Promise.reject(new Error(this.mensagemFalhaAtiva));
    }
    if (this.mensagemFalhaTraducaoAtiva !== null) {
      return Promise.reject(new Error(this.mensagemFalhaTraducaoAtiva));
    }
    const bytes = this.pacotesTraducao.get(`${idSlug.trim()}::${locale.trim()}`);
    if (!bytes) {
      return Promise.reject(
        new Error(`Falha HTTP 404 ao buscar traducoes/${locale}.binarypb de ${idSlug} na CDN`)
      );
    }
    try {
      return Promise.resolve(
        validarPacoteTraducaoDecodificado(bytes, locale, croquiUidEsperado)
      );
    } catch (erro: unknown) {
      return Promise.reject(erro);
    }
  }

  obterThumbnail(
    idSlug: string,
    metodo: string
  ): Promise<RespostaThumbnailOg> {
    this.requisicoesThumbnail.push({ idSlug, metodo });
    if (this.mensagemFalhaAtiva !== null) {
      return Promise.reject(new Error(this.mensagemFalhaAtiva));
    }
    const bytes = this.thumbnails.get(idSlug);
    if (!bytes) {
      return Promise.resolve({
        status: 404,
        corpo: null,
        contentType: "text/plain; charset=utf-8",
      });
    }
    return Promise.resolve({
      status: 200,
      corpo: metodo === "HEAD" ? null : new Uint8Array(bytes),
      contentType: "image/webp",
    });
  }
}
