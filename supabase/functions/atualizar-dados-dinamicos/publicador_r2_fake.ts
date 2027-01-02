// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import type {
  InterfacePublicadorR2,
  RequisicaoBaixarObjetoR2,
  RequisicaoPublicarObjetoR2,
  RequisicaoRemoverObjetoR2,
  RespostaBaixarObjetoR2,
  RespostaPublicarObjetoR2,
  RespostaRemoverObjetoR2,
} from "./publicador_r2_sigv4.ts";

export type {
  InterfacePublicadorR2,
  RequisicaoBaixarObjetoR2,
  RequisicaoPublicarObjetoR2,
  RequisicaoRemoverObjetoR2,
  RespostaBaixarObjetoR2,
  RespostaPublicarObjetoR2,
  RespostaRemoverObjetoR2,
};

/** Registro armazenado em memória pelo `PublicadorR2Fake`. */
export interface ObjetoPublicadoR2Fake extends RequisicaoPublicarObjetoR2 {
  corpo: Uint8Array;
}

/**
 * Biblioteca Fake determinística em memória para validar publicações e remoções no R2
 * (bucket público `aresta-dinamico` e bucket privado `aresta-clima-historico`)
 * sem dependências externas de rede.
 */
export class PublicadorR2Fake implements InterfacePublicadorR2 {
  public readonly publicacoes: ObjetoPublicadoR2Fake[] = [];
  public readonly remocoes: RequisicaoRemoverObjetoR2[] = [];
  public readonly leituras: RequisicaoBaixarObjetoR2[] = [];
  private readonly objetos = new Map<string, ObjetoPublicadoR2Fake>();
  private readonly falhasPorChave = new Map<string, string>();

  public publicarObjeto(
    req: RequisicaoPublicarObjetoR2,
  ): Promise<RespostaPublicarObjetoR2> {
    const erroConfigurado = this.falhasPorChave.get(req.chave);
    if (erroConfigurado !== undefined) {
      return Promise.reject(new Error(erroConfigurado));
    }

    const copia: ObjetoPublicadoR2Fake = {
      ...req,
      corpo: new Uint8Array(req.corpo),
    };
    this.publicacoes.push(copia);
    this.objetos.set(`${req.bucket}/${req.chave}`, copia);
    return Promise.resolve({
      statusHttp: 200,
      etag: `"fake-${this.publicacoes.length}"`,
    });
  }

  public removerObjeto(
    req: RequisicaoRemoverObjetoR2,
  ): Promise<RespostaRemoverObjetoR2> {
    const erroConfigurado = this.falhasPorChave.get(req.chave);
    if (erroConfigurado !== undefined) {
      return Promise.reject(new Error(erroConfigurado));
    }
    this.remocoes.push({ bucket: req.bucket, chave: req.chave });
    const chaveCompleta = `${req.bucket}/${req.chave}`;
    const existia = this.objetos.delete(chaveCompleta);
    return Promise.resolve({ statusHttp: existia ? 204 : 404 });
  }

  public baixarObjeto(
    req: RequisicaoBaixarObjetoR2,
  ): Promise<RespostaBaixarObjetoR2 | null> {
    const erroConfigurado = this.falhasPorChave.get(req.chave);
    if (erroConfigurado !== undefined) {
      return Promise.reject(new Error(erroConfigurado));
    }
    this.leituras.push({ bucket: req.bucket, chave: req.chave });
    const existente = this.objetos.get(`${req.bucket}/${req.chave}`);
    if (!existente) {
      return Promise.resolve(null);
    }
    return Promise.resolve({
      corpo: new Uint8Array(existente.corpo),
      statusHttp: 200,
      etag: `"fake-get-${this.leituras.length}"`,
    });
  }

  public obterObjeto(
    bucket: string,
    chave: string,
  ): ObjetoPublicadoR2Fake | undefined {
    return this.objetos.get(`${bucket}/${chave}`);
  }

  public falharNaChave(chave: string, mensagemErro: string): void {
    this.falhasPorChave.set(chave, mensagemErro);
  }

  public limparFalhas(): void {
    this.falhasPorChave.clear();
  }

  public limpar(): void {
    this.publicacoes.length = 0;
    this.remocoes.length = 0;
    this.leituras.length = 0;
    this.objetos.clear();
    this.falhasPorChave.clear();
  }
}
