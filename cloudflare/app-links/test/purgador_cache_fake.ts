// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { CacheWorkersPurga } from "../src/cliente_serving_cdn.ts";

/**
 * Fake determinístico em memória do `ctx.cache` do Cloudflare Workers.
 */
export class PurgadorCacheFake implements CacheWorkersPurga {
  public readonly chamadasPurga: string[][] = [];
  private mensagemFalhaAtiva: string | null = null;

  configurarFalha(mensagemErro: string | null): void {
    this.mensagemFalhaAtiva = mensagemErro;
  }

  purge(opcoes: { tags: string[] }): Promise<void> {
    this.chamadasPurga.push([...opcoes.tags]);
    if (this.mensagemFalhaAtiva !== null) {
      return Promise.reject(new Error(this.mensagemFalhaAtiva));
    }
    return Promise.resolve();
  }
}
