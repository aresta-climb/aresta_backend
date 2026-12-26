// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Contrato e biblioteca Fake determinística da fronteira externa Google Drive API v3
 * (`GET Range` sobre arquivos `.tar` no Cold Storage da PEA-0040).
 */

export interface InterfaceClienteGoogleDrive {
  baixarIntervaloTar(
    driveFileId: string,
    offsetDados: number,
    tamanhoBytes: number,
  ): Promise<Uint8Array>;
}

/**
 * Fake determinístico em memória fiel à leitura por intervalo de bytes (`Range`)
 * de arquivos `.tar` no Google Drive, permitindo testar `cliente_clima_epochs.ts` real.
 */
export class ClienteGoogleDriveFake implements InterfaceClienteGoogleDrive {
  private readonly arquivos = new Map<string, Uint8Array>();
  public erroForcado: string | null = null;
  public chamadas: Array<{
    driveFileId: string;
    offsetDados: number;
    tamanhoBytes: number;
  }> = [];

  public registrarArquivo(driveFileId: string, bytes: Uint8Array): void {
    this.arquivos.set(driveFileId, new Uint8Array(bytes));
  }

  public baixarIntervaloTar(
    driveFileId: string,
    offsetDados: number,
    tamanhoBytes: number,
  ): Promise<Uint8Array> {
    this.chamadas.push({ driveFileId, offsetDados, tamanhoBytes });
    if (this.erroForcado) {
      return Promise.reject(new Error(this.erroForcado));
    }
    const arquivo = this.arquivos.get(driveFileId);
    if (!arquivo) {
      return Promise.reject(
        new Error(`Arquivo Google Drive '${driveFileId}' não encontrado no fake.`),
      );
    }
    if (
      offsetDados < 0 ||
      tamanhoBytes <= 0 ||
      offsetDados + tamanhoBytes > arquivo.byteLength
    ) {
      return Promise.reject(
        new Error(
          `Intervalo [${offsetDados}, ${offsetDados + tamanhoBytes}) fora dos limites do arquivo '${driveFileId}'.`,
        ),
      );
    }
    return Promise.resolve(arquivo.slice(offsetDados, offsetDados + tamanhoBytes));
  }
}
