// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Interface canônica e biblioteca `test-only` de Fake determinístico em memória para a
 * Google Drive API v3 (OAuth 2.0 `drive.file`, pastas idempotentes, lixeira `trashed`,
 * rejeição de duplicatas ativas e validação Fail-Fast de `sha256Checksum`, PEA-0040).
 */

import { calcularSha256Hex } from "../../supabase/functions/atualizar-dados-dinamicos/publicador_r2_sigv4.ts";
import {
  type InterfaceClienteGoogleDrive,
  type MetadadosArquivoDrive,
  MIME_PASTA_GOOGLE_DRIVE,
  type RequisicaoUploadDrive,
} from "./cliente_google_drive.ts";

export { MIME_PASTA_GOOGLE_DRIVE };
export type {
  InterfaceClienteGoogleDrive,
  MetadadosArquivoDrive,
  RequisicaoUploadDrive,
};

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
  private readonly falhasListarPasta = new Map<string, string>();
  private readonly falhasBaixarId = new Map<string, string>();
  private readonly falhasMoverId = new Map<string, string>();
  private readonly falhasExcluirId = new Map<string, string>();
  public uploadsExecutados = 0;
  public readonly arquivosMovidos: Array<
    { id: string; origem: string; destino: string }
  > = [];
  public readonly arquivosExcluidosDefinitivamente: string[] = [];

  public falharNoArquivo(nomeArquivo: string, mensagem: string): void {
    this.falhasPorNome.set(nomeArquivo, mensagem);
  }

  public falharAoListarPasta(pastaPaiId: string, mensagem: string): void {
    this.falhasListarPasta.set(pastaPaiId, mensagem);
  }

  public falharAoBaixarId(fileId: string, mensagem: string): void {
    this.falhasBaixarId.set(fileId, mensagem);
  }

  public falharAoMoverId(fileId: string, mensagem: string): void {
    this.falhasMoverId.set(fileId, mensagem);
  }

  public falharAoExcluirId(fileId: string, mensagem: string): void {
    this.falhasExcluirId.set(fileId, mensagem);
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

  public listarArquivosEmPasta(
    pastaPaiId: string,
  ): Promise<MetadadosArquivoDrive[]> {
    const falha = this.falhasListarPasta.get(pastaPaiId);
    if (falha) return Promise.reject(new Error(falha));

    const itens = [...this.itens.values()]
      .filter(
        (i) =>
          !i.trashed &&
          i.parentId === pastaPaiId &&
          i.mimeType !== MIME_PASTA_GOOGLE_DRIVE,
      )
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map((i) => ({
        id: i.id,
        name: i.name,
        tamanhoBytes: i.bytes.byteLength,
        sha256Checksum: i.sha256Checksum,
      }));
    return Promise.resolve(itens);
  }

  public baixarArquivo(fileId: string): Promise<Uint8Array> {
    const falha = this.falhasBaixarId.get(fileId);
    if (falha) return Promise.reject(new Error(falha));

    const item = this.itens.get(fileId);
    if (!item || item.trashed) {
      return Promise.reject(
        new Error(`Arquivo '${fileId}' não encontrado no Google Drive Fake.`),
      );
    }
    return Promise.resolve(new Uint8Array(item.bytes));
  }

  public moverArquivo(
    fileId: string,
    pastaOrigemId: string,
    pastaDestinoId: string,
  ): Promise<void> {
    const falha = this.falhasMoverId.get(fileId);
    if (falha) return Promise.reject(new Error(falha));

    const item = this.itens.get(fileId);
    if (!item || item.trashed) {
      return Promise.reject(
        new Error(`Arquivo '${fileId}' não encontrado no Google Drive Fake.`),
      );
    }
    if (item.parentId !== pastaOrigemId) {
      return Promise.reject(
        new Error(
          `Arquivo '${fileId}' não pertence à pasta de origem '${pastaOrigemId}'.`,
        ),
      );
    }
    item.parentId = pastaDestinoId;
    this.arquivosMovidos.push({
      id: fileId,
      origem: pastaOrigemId,
      destino: pastaDestinoId,
    });
    return Promise.resolve();
  }

  public excluirArquivoDefinitivamente(fileId: string): Promise<void> {
    const falha = this.falhasExcluirId.get(fileId);
    if (falha) return Promise.reject(new Error(falha));

    const existia = this.itens.delete(fileId);
    if (!existia) {
      return Promise.reject(
        new Error(`Arquivo '${fileId}' não encontrado no Google Drive Fake.`),
      );
    }
    this.arquivosExcluidosDefinitivamente.push(fileId);
    return Promise.resolve();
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
