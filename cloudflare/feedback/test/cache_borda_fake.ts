// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import type { CacheBordaFeedback } from "../src/index.ts";

/**
 * Biblioteca Fake determinística em memória para a fronteira Cache API (`caches.default`)
 * do Cloudflare Worker `feedback`.
 */
export class CacheBordaFeedbackFake implements CacheBordaFeedback {
  private readonly entradas = new Map<
    string,
    { status: number; headers: Array<[string, string]>; corpo: Uint8Array }
  >();
  public leiturasHit = 0;
  public leiturasMiss = 0;
  public gravacoes = 0;
  public erroSimuladoMatch: Error | null = null;

  async match(requisicao: Request): Promise<Response | undefined> {
    if (this.erroSimuladoMatch) {
      throw this.erroSimuladoMatch;
    }
    const registro = this.entradas.get(requisicao.url);
    if (!registro) {
      this.leiturasMiss++;
      return undefined;
    }
    this.leiturasHit++;
    return new Response(new Uint8Array(registro.corpo), {
      status: registro.status,
      headers: registro.headers,
    });
  }

  async put(requisicao: Request, resposta: Response): Promise<void> {
    const corpo = new Uint8Array(await resposta.arrayBuffer());
    const headers: Array<[string, string]> = [];
    resposta.headers.forEach((valor, chave) => headers.push([chave, valor]));
    this.entradas.set(requisicao.url, {
      status: resposta.status,
      headers,
      corpo,
    });
    this.gravacoes++;
  }

  limpar(): void {
    this.entradas.clear();
    this.leiturasHit = 0;
    this.leiturasMiss = 0;
    this.gravacoes = 0;
    this.erroSimuladoMatch = null;
  }
}
