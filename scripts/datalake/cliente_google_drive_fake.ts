// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Interface canônica e biblioteca `test-only` de Fake determinístico em memória para a
 * Google Drive API v3 (OAuth 2.0 `drive.file`, pastas idempotentes, lixeira `trashed`,
 * rejeição de duplicatas ativas e validação Fail-Fast de `sha256Checksum`, PEA-0040).
 */

import { calcularSha256Hex } from "../../supabase/functions/atualizar-dados-dinamicos/publicador_r2_sigv4.ts";

export const MIME_PASTA_GOOGLE_DRIVE = "application/vnd.google-apps.folder";

/** Metadados verificados devolvidos pela Google Drive API v3 (`fields=id,name,size,sha256Checksum`). */
export interface MetadadosArquivoDrive {
  id: string;
  name: string;
  tamanhoBytes: number;
  sha256Checksum: string | null;
}

/** Parâmetros de upload resumable com verificação criptográfica obrigatória de SHA-256. */
export interface RequisicaoUploadDrive {
  pastaPaiId: string;
  nomeArquivo: string;
  contentType: string;
  bytes: Uint8Array;
  sha256Esperado: string;
}

/** Contrato da camada de persistência fria no Google Drive (OAuth 2.0 `drive.file`). */
export interface InterfaceClienteGoogleDrive {
  criarPastaRaiz(nomePasta: string): Promise<MetadadosArquivoDrive>;
  garantirPasta(
    pastaPaiId: string,
    segmentosCaminho: ReadonlyArray<string>,
  ): Promise<string>;
  buscarArquivoPorNome(
    pastaPaiId: string,
    nomeArquivo: string,
  ): Promise<MetadadosArquivoDrive | null>;
  enviarArquivoResumable(
    req: RequisicaoUploadDrive,
  ): Promise<MetadadosArquivoDrive>;
}

interface ItemDriveFake {
  id: string;
  name: string;
  mimeType: string;
  parentId: string;
  trashed: boolean;
  bytes: Uint8Array;
  sha256Checksum: string | null;
}

/**
 * Fake determinístico em memória de `InterfaceClienteGoogleDrive` espelhando fielmente
 * lixeira (`trashed`), filtro de `mimeType`, erro em duplicatas ativas e validação `SHA-256`.
 */
export class ClienteGoogleDriveFake implements InterfaceClienteGoogleDrive {
  private seq = 1;
  private readonly itens = new Map<string, ItemDriveFake>();
  private readonly falhasPorNome = new Map<string, string>();
  private readonly shaCorrompidoPorNome = new Map<string, string | null>();
  public uploadsExecutados = 0;

  public falharNoArquivo(nomeArquivo: string, mensagem: string): void {
    this.falhasPorNome.set(nomeArquivo, mensagem);
  }

  public corromperSha256NoArquivo(
    nomeArquivo: string,
    shaRetornado: string | null,
  ): void {
    this.shaCorrompidoPorNome.set(nomeArquivo, shaRetornado);
  }

  public moverParaLixeira(id: string): void {
    const item = this.itens.get(id);
    if (item) item.trashed = true;
  }

  public injetarDuplicataAtiva(
    pastaPaiId: string,
    nomeArquivo: string,
    bytes: Uint8Array,
    sha256: string,
  ): string {
    const id = `drive_${this.seq++}`;
    this.itens.set(id, {
      id,
      name: nomeArquivo,
      mimeType: "application/octet-stream",
      parentId: pastaPaiId,
      trashed: false,
      bytes: new Uint8Array(bytes),
      sha256Checksum: sha256,
    });
    return id;
  }

  public obterBytesArquivo(id: string): Uint8Array | undefined {
    const item = this.itens.get(id);
    return item && !item.trashed ? new Uint8Array(item.bytes) : undefined;
  }

  private buscarAtivos(
    parentId: string,
    nome: string,
    ehPasta: boolean,
  ): ItemDriveFake[] {
    const encontrados = [...this.itens.values()].filter(
      (i) =>
        !i.trashed &&
        i.parentId === parentId &&
        i.name === nome &&
        (ehPasta
          ? i.mimeType === MIME_PASTA_GOOGLE_DRIVE
          : i.mimeType !== MIME_PASTA_GOOGLE_DRIVE),
    );
    if (encontrados.length > 1) {
      throw new Error(
        `Itens ativos duplicados no Google Drive para '${nome}' na pasta '${parentId}' (${encontrados.length} encontrados).`,
      );
    }
    return encontrados;
  }

  public criarPastaRaiz(nomePasta: string): Promise<MetadadosArquivoDrive> {
    const existentes = this.buscarAtivos("root", nomePasta, true);
    if (existentes.length === 1) {
      return Promise.resolve({
        id: existentes[0].id,
        name: existentes[0].name,
        tamanhoBytes: 0,
        sha256Checksum: null,
      });
    }
    const id = `drive_${this.seq++}`;
    this.itens.set(id, {
      id,
      name: nomePasta,
      mimeType: MIME_PASTA_GOOGLE_DRIVE,
      parentId: "root",
      trashed: false,
      bytes: new Uint8Array(0),
      sha256Checksum: null,
    });
    return Promise.resolve({
      id,
      name: nomePasta,
      tamanhoBytes: 0,
      sha256Checksum: null,
    });
  }

  public garantirPasta(
    pastaPaiId: string,
    segmentosCaminho: ReadonlyArray<string>,
  ): Promise<string> {
    let atual = pastaPaiId;
    for (const seg of segmentosCaminho) {
      const existentes = this.buscarAtivos(atual, seg, true);
      if (existentes.length === 1) {
        atual = existentes[0].id;
      } else {
        const id = `drive_${this.seq++}`;
        this.itens.set(id, {
          id,
          name: seg,
          mimeType: MIME_PASTA_GOOGLE_DRIVE,
          parentId: atual,
          trashed: false,
          bytes: new Uint8Array(0),
          sha256Checksum: null,
        });
        atual = id;
      }
    }
    return Promise.resolve(atual);
  }

  public buscarArquivoPorNome(
    pastaPaiId: string,
    nomeArquivo: string,
  ): Promise<MetadadosArquivoDrive | null> {
    try {
      const encontrados = this.buscarAtivos(pastaPaiId, nomeArquivo, false);
      if (encontrados.length === 0) return Promise.resolve(null);
      const item = encontrados[0];
      return Promise.resolve({
        id: item.id,
        name: item.name,
        tamanhoBytes: item.bytes.byteLength,
        sha256Checksum: item.sha256Checksum,
      });
    } catch (erro) {
      return Promise.reject(erro);
    }
  }

  public async enviarArquivoResumable(
    req: RequisicaoUploadDrive,
  ): Promise<MetadadosArquivoDrive> {
    const falha = this.falhasPorNome.get(req.nomeArquivo);
    if (falha) {
      throw new Error(falha);
    }

    const esperado = req.sha256Esperado.trim().toLowerCase();
    const existente = await this.buscarArquivoPorNome(
      req.pastaPaiId,
      req.nomeArquivo,
    );
    if (existente && existente.sha256Checksum === esperado) {
      return existente;
    }

    this.uploadsExecutados++;
    const shaCalculado = await calcularSha256Hex(req.bytes);
    const shaRetornado = this.shaCorrompidoPorNome.has(req.nomeArquivo)
      ? this.shaCorrompidoPorNome.get(req.nomeArquivo)!
      : shaCalculado;

    if (!shaRetornado) {
      throw new Error(
        `Google Drive omitiu sha256Checksum na resposta do upload de '${req.nomeArquivo}'.`,
      );
    }
    if (shaRetornado.toLowerCase() !== esperado) {
      throw new Error(
        `Divergência de SHA-256 no upload de '${req.nomeArquivo}': esperado ${esperado}, Drive retornou ${shaRetornado}.`,
      );
    }

    if (existente) {
      const alvo = this.itens.get(existente.id)!;
      alvo.bytes = new Uint8Array(req.bytes);
      alvo.sha256Checksum = shaRetornado.toLowerCase();
      alvo.mimeType = req.contentType;
      return {
        id: alvo.id,
        name: alvo.name,
        tamanhoBytes: alvo.bytes.byteLength,
        sha256Checksum: alvo.sha256Checksum,
      };
    }

    const id = `drive_${this.seq++}`;
    this.itens.set(id, {
      id,
      name: req.nomeArquivo,
      mimeType: req.contentType,
      parentId: req.pastaPaiId,
      trashed: false,
      bytes: new Uint8Array(req.bytes),
      sha256Checksum: shaRetornado.toLowerCase(),
    });
    return {
      id,
      name: req.nomeArquivo,
      tamanhoBytes: req.bytes.byteLength,
      sha256Checksum: shaRetornado.toLowerCase(),
    };
  }
}
