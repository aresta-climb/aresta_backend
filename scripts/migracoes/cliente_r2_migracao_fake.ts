// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import type {
  InterfaceClienteR2Migracao,
  ObjetoBaixadoR2Migracao,
  ObjetoListadoR2Migracao,
  OpcoesGravarObjetoR2Migracao,
} from "./cliente_r2_migracao.ts";

/**
 * Fake determinístico em memória para `InterfaceClienteR2Migracao`, permitindo
 * testar listagem ordenada por prefixo, preservação de metadados, corrupção simulada
 * na releitura e falhas determinísticas de I/O sem mocks internos.
 */
export class ClienteR2MigracaoFake implements InterfaceClienteR2Migracao {
  private readonly objetos = new Map<string, ObjetoBaixadoR2Migracao>();
  private readonly leiturasSobrescritas = new Map<string, ObjetoBaixadoR2Migracao | null>();
  public readonly gravacoes: OpcoesGravarObjetoR2Migracao[] = [];
  public readonly remocoes: Array<{ bucket: string; chave: string }> = [];
  public erroSimulado: Error | null = null;

  private chaveComposta(bucket: string, chave: string): string {
    return `${bucket}::${chave}`;
  }

  /** Registra diretamente um objeto com metadados arbitrários (inclusive `contentType: null`). */
  public registrarObjetoBruto(
    bucket: string,
    chave: string,
    objeto: ObjetoBaixadoR2Migracao,
  ): void {
    this.objetos.set(this.chaveComposta(bucket, chave), {
      corpo: new Uint8Array(objeto.corpo),
      contentType: objeto.contentType,
      cacheControl: objeto.cacheControl,
    });
  }

  /** Sobrescreve o retorno de `baixarObjeto` para simular corrupção ou ausência na releitura. */
  public sobrescreverLeitura(
    bucket: string,
    chave: string,
    retorno: ObjetoBaixadoR2Migracao | null,
  ): void {
    this.leiturasSobrescritas.set(
      this.chaveComposta(bucket, chave),
      retorno === null
        ? null
        : {
          corpo: new Uint8Array(retorno.corpo),
          contentType: retorno.contentType,
          cacheControl: retorno.cacheControl,
        },
    );
  }

  public listarObjetos(
    bucket: string,
    prefixo: string,
  ): Promise<ObjetoListadoR2Migracao[]> {
    if (this.erroSimulado) {
      return Promise.reject(this.erroSimulado);
    }
    const prefixoBucket = `${bucket}::`;
    const encontrados: ObjetoListadoR2Migracao[] = [];
    for (const [composta, valor] of this.objetos.entries()) {
      if (!composta.startsWith(prefixoBucket)) continue;
      const chave = composta.slice(prefixoBucket.length);
      if (chave.startsWith(prefixo)) {
        encontrados.push({
          chave,
          tamanhoBytes: valor.corpo.byteLength,
          modificadoEm: "2026-12-28T00:00:00.000Z",
        });
      }
    }
    encontrados.sort((a, b) => a.chave.localeCompare(b.chave));
    return Promise.resolve(encontrados);
  }

  public baixarObjeto(
    bucket: string,
    chave: string,
  ): Promise<ObjetoBaixadoR2Migracao | null> {
    if (this.erroSimulado) {
      return Promise.reject(this.erroSimulado);
    }
    const composta = this.chaveComposta(bucket, chave);
    if (this.leiturasSobrescritas.has(composta)) {
      const sobrescrito = this.leiturasSobrescritas.get(composta)!;
      return Promise.resolve(
        sobrescrito === null
          ? null
          : {
            corpo: new Uint8Array(sobrescrito.corpo),
            contentType: sobrescrito.contentType,
            cacheControl: sobrescrito.cacheControl,
          },
      );
    }
    const existente = this.objetos.get(composta);
    if (!existente) {
      return Promise.resolve(null);
    }
    return Promise.resolve({
      corpo: new Uint8Array(existente.corpo),
      contentType: existente.contentType,
      cacheControl: existente.cacheControl,
    });
  }

  public gravarObjeto(req: OpcoesGravarObjetoR2Migracao): Promise<void> {
    if (this.erroSimulado) {
      return Promise.reject(this.erroSimulado);
    }
    this.gravacoes.push({
      ...req,
      corpo: new Uint8Array(req.corpo),
    });
    this.objetos.set(this.chaveComposta(req.bucket, req.chave), {
      corpo: new Uint8Array(req.corpo),
      contentType: req.contentType,
      cacheControl: req.cacheControl ?? null,
    });
    return Promise.resolve();
  }

  public removerObjeto(bucket: string, chave: string): Promise<void> {
    if (this.erroSimulado) {
      return Promise.reject(this.erroSimulado);
    }
    this.remocoes.push({ bucket, chave });
    this.objetos.delete(this.chaveComposta(bucket, chave));
    return Promise.resolve();
  }
}
