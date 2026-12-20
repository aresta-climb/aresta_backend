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

/** Contrato comum para publicação no Cloudflare R2 (produção SigV4 e fake determinístico). */
export interface InterfacePublicadorR2 {
  publicarObjeto(
    req: RequisicaoPublicarObjetoR2,
  ): Promise<RespostaPublicarObjetoR2>;
}

/** Registro armazenado em memória pelo `PublicadorR2Fake`. */
export interface ObjetoPublicadoR2Fake extends RequisicaoPublicarObjetoR2 {
  corpo: Uint8Array;
}

/**
 * Biblioteca Fake determinística em memória para validar publicações no R2
 * (bucket público `aresta-dinamico` e bucket privado `aresta-clima-historico`)
 * sem dependências externas de rede.
 */
export class PublicadorR2Fake implements InterfacePublicadorR2 {
  public readonly publicacoes: ObjetoPublicadoR2Fake[] = [];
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
    this.objetos.clear();
    this.falhasPorChave.clear();
  }
}
