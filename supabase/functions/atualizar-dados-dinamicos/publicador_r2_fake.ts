// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/** Parâmetros para gravar um objeto em um bucket Cloudflare R2. */
export interface RequisicaoPublicarObjetoR2 {
  bucket: string;
  chave: string;
  corpo: Uint8Array;
  contentType: string;
  cacheControl?: string;
  contentEncoding?: string;
}

/** Resultado confirmado de um `PutObject` no Cloudflare R2. */
export interface RespostaPublicarObjetoR2 {
  statusHttp: number;
  etag?: string;
}

/** Parâmetros para remover um objeto de um bucket Cloudflare R2 (`DeleteObject`). */
export interface RequisicaoRemoverObjetoR2 {
  bucket: string;
  chave: string;
}

/** Resultado confirmado de um `DeleteObject` no Cloudflare R2 (`204` ou `404` idempotente). */
export interface RespostaRemoverObjetoR2 {
  statusHttp: number;
}

/** Contrato comum para publicação e remoção no Cloudflare R2 (produção SigV4 e fake determinístico). */
export interface InterfacePublicadorR2 {
  publicarObjeto(
    req: RequisicaoPublicarObjetoR2,
  ): Promise<RespostaPublicarObjetoR2>;
  removerObjeto(
    req: RequisicaoRemoverObjetoR2,
  ): Promise<RespostaRemoverObjetoR2>;
}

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
    this.objetos.clear();
    this.falhasPorChave.clear();
  }
}
