// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Biblioteca `test-only` de Fake determinístico em memória para `InterfaceClienteD1Export`.
 */

import type { InterfaceClienteD1Export } from "./cliente_d1_export.ts";

export type { InterfaceClienteD1Export };

export class ClienteD1ExportFake implements InterfaceClienteD1Export {
  private bytesSql: Uint8Array;
  private erroProximaChamada: string | null = null;
  public exportacoesExecutadas = 0;

  constructor(bytesSqlIniciais: Uint8Array) {
    this.bytesSql = new Uint8Array(bytesSqlIniciais);
  }

  public definirDumpSql(bytesSql: Uint8Array): void {
    this.bytesSql = new Uint8Array(bytesSql);
  }

  public falharProximaExportacao(mensagem: string): void {
    this.erroProximaChamada = mensagem;
  }

  public exportarBancoSql(): Promise<Uint8Array> {
    if (this.erroProximaChamada !== null) {
      const msg = this.erroProximaChamada;
      this.erroProximaChamada = null;
      return Promise.reject(new Error(msg));
    }
    this.exportacoesExecutadas++;
    return Promise.resolve(new Uint8Array(this.bytesSql));
  }
}
