// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Cliente HTTP de produção para leitura de faixas exatas (`HTTP 206 Partial Content`)
 * em arquivos `.tar` no Google Drive (Cold Storage da PEA-0040) autenticado via
 * Service Account dedicada estritamente `drive.readonly` (isolada às pastas compartilhadas
 * como Leitor/Viewer).
 *
 * Exige `HTTP 206` em modo Fail-Fast (cancelando imediatamente o body caso o Drive
 * devolva `HTTP 200` completo, impedindo estouro de RAM no Cloudflare Worker).
 */

import {
  analisarCredencialServiceAccount,
  ESCOPO_GOOGLE_DRIVE_READONLY,
  ProvedorTokenGoogle,
} from "./autenticacao_google.ts";

export interface InterfaceClienteGoogleDrive {
  baixarIntervaloTar(
    driveFileId: string,
    offsetDados: number,
    tamanhoBytes: number,
  ): Promise<Uint8Array>;
}

export const TIMEOUT_GOOGLE_DRIVE_MS = 10_000;

export interface OpcoesClienteGoogleDriveHttp {
  serviceAccountJson: string;
  provedorToken?: ProvedorTokenGoogle;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Implementação HTTP de produção para `GET Range` na Google Drive API v3 via Service Account.
 */
export class ClienteGoogleDriveHttp implements InterfaceClienteGoogleDrive {
  private readonly serviceAccountJson: string;
  private readonly provedorToken: ProvedorTokenGoogle;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(opcoes: OpcoesClienteGoogleDriveHttp) {
    // Valida JSON e chave PKCS#8 em Fail-Fast já na construção
    analisarCredencialServiceAccount(opcoes.serviceAccountJson);
    this.serviceAccountJson = opcoes.serviceAccountJson;
    this.fetchFn = opcoes.fetchFn ?? fetch;
    this.timeoutMs = opcoes.timeoutMs ?? TIMEOUT_GOOGLE_DRIVE_MS;
    this.provedorToken = opcoes.provedorToken ??
      new ProvedorTokenGoogle({ fetchFn: this.fetchFn, timeoutMs: this.timeoutMs });
  }

  public async baixarIntervaloTar(
    driveFileId: string,
    offsetDados: number,
    tamanhoBytes: number,
  ): Promise<Uint8Array> {
    const idLimpo = driveFileId.trim();
    if (!idLimpo) {
      throw new Error("Parâmetro drive_file_id obrigatório para leitura no Google Drive.");
    }
    if (
      !Number.isInteger(offsetDados) ||
      offsetDados < 0 ||
      !Number.isInteger(tamanhoBytes) ||
      tamanhoBytes <= 0
    ) {
      throw new Error(
        `Parâmetros offset_dados (${offsetDados}) e tamanho_bytes (${tamanhoBytes}) inválidos.`,
      );
    }

    const token = await this.provedorToken.obterTokenServiceAccount(
      this.serviceAccountJson,
      ESCOPO_GOOGLE_DRIVE_READONLY,
    );
    const fimByte = offsetDados + tamanhoBytes - 1;
    const url =
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(idLimpo)}?alt=media`;

    const resp = await this.fetchFn(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Range: `bytes=${offsetDados}-${fimByte}`,
        "Accept-Encoding": "identity",
      },
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (resp.status !== 206) {
      await resp.body?.cancel();
      throw new Error(
        `Google Drive retornou HTTP ${resp.status} em vez de 206 Partial Content para '${idLimpo}'.`,
      );
    }

    const bytes = new Uint8Array(await resp.arrayBuffer());
    if (bytes.byteLength !== tamanhoBytes) {
      throw new Error(
        `Google Drive devolveu ${bytes.byteLength} bytes para '${idLimpo}', esperados ${tamanhoBytes} bytes.`,
      );
    }
    return bytes;
  }
}
