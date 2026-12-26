// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Interface canônica e biblioteca `test-only` de Fake determinístico em memória para
 * operações S3 de Data Lake no Cloudflare R2 Privado (`ListObjectsV2`, `GetObject`,
 * `PutObject` e `DeleteObject`, PEA-0040).
 */

import type {
  InterfacePublicadorR2,
  RequisicaoPublicarObjetoR2,
  RequisicaoRemoverObjetoR2,
  RespostaPublicarObjetoR2,
  RespostaRemoverObjetoR2,
} from "../../supabase/functions/atualizar-dados-dinamicos/publicador_r2_fake.ts";

/** Metadado leve retornado para cada chave listada via S3 `ListObjectsV2`. */
export interface ObjetoListadoR2 {
  chave: string;
  tamanhoBytes: number;
  modificadoEm: string;
}

/** Contrato completo de leitura, escrita, listagem e remoção no bucket privado do Data Lake R2. */
export interface InterfaceClienteR2DataLake extends InterfacePublicadorR2 {
  listarObjetos(bucket: string, prefixo: string): Promise<ObjetoListadoR2[]>;
  baixarObjeto(bucket: string, chave: string): Promise<Uint8Array | null>;
}

/** Objeto armazenado internamente no `ClienteR2DataLakeFake`. */
export interface ObjetoArmazenadoR2Fake {
  bucket: string;
  chave: string;
  corpo: Uint8Array;
  contentType: string;
  modificadoEm: string;
}

/**
 * Fake determinístico em memória de `InterfaceClienteR2DataLake` para testes de fronteira
 * e caos sem depender de rede externa.
 */
export class ClienteR2DataLakeFake implements InterfaceClienteR2DataLake {
  private readonly armazenamento = new Map<string, ObjetoArmazenadoR2Fake>();
  private readonly errosListar = new Map<string, string>();
  private readonly errosBaixar = new Map<string, string>();
  private readonly errosPublicar = new Map<string, string>();
  private readonly errosRemover = new Map<string, string>();
  private readonly ocultosNoDownload = new Set<string>();
  public readonly chavesRemovidas: string[] = [];
  public readonly chavesPublicadas: string[] = [];

  private chaveMapa(bucket: string, chave: string): string {
    return `${bucket}::${chave.replace(/^\/+/, "")}`;
  }

  public falharAoListar(prefixo: string, mensagem: string): void {
    this.errosListar.set(prefixo, mensagem);
  }

  public falharAoBaixar(chave: string, mensagem: string): void {
    this.errosBaixar.set(chave.replace(/^\/+/, ""), mensagem);
  }

  public falharAoPublicar(chave: string, mensagem: string): void {
    this.errosPublicar.set(chave.replace(/^\/+/, ""), mensagem);
  }

  public falharAoRemover(chave: string, mensagem: string): void {
    this.errosRemover.set(chave.replace(/^\/+/, ""), mensagem);
  }

  public ocultarNoDownload(chave: string): void {
    this.ocultosNoDownload.add(chave.replace(/^\/+/, ""));
  }

  public limparFalhas(): void {
    this.errosListar.clear();
    this.errosBaixar.clear();
    this.errosPublicar.clear();
    this.errosRemover.clear();
    this.ocultosNoDownload.clear();
  }

  public obterObjeto(
    bucket: string,
    chave: string,
  ): ObjetoArmazenadoR2Fake | undefined {
    return this.armazenamento.get(this.chaveMapa(bucket, chave));
  }

  public listarObjetos(
    bucket: string,
    prefixo: string,
  ): Promise<ObjetoListadoR2[]> {
    const erro = this.errosListar.get(prefixo);
    if (erro) return Promise.reject(new Error(erro));

    const prefLimpo = prefixo.replace(/^\/+/, "");
    const itens: ObjetoListadoR2[] = [];
    for (const obj of this.armazenamento.values()) {
      if (obj.bucket === bucket && obj.chave.startsWith(prefLimpo)) {
        itens.push({
          chave: obj.chave,
          tamanhoBytes: obj.corpo.byteLength,
          modificadoEm: obj.modificadoEm,
        });
      }
    }
    itens.sort((a, b) =>
      a.chave < b.chave ? -1 : a.chave > b.chave ? 1 : 0
    );
    return Promise.resolve(itens);
  }

  public baixarObjeto(
    bucket: string,
    chave: string,
  ): Promise<Uint8Array | null> {
    const limpa = chave.replace(/^\/+/, "");
    const erro = this.errosBaixar.get(limpa);
    if (erro) return Promise.reject(new Error(erro));
    if (this.ocultosNoDownload.has(limpa)) return Promise.resolve(null);

    const obj = this.armazenamento.get(this.chaveMapa(bucket, limpa));
    return Promise.resolve(obj ? new Uint8Array(obj.corpo) : null);
  }

  public publicarObjeto(
    req: RequisicaoPublicarObjetoR2,
  ): Promise<RespostaPublicarObjetoR2> {
    const limpa = req.chave.replace(/^\/+/, "");
    const erro = this.errosPublicar.get(limpa);
    if (erro) return Promise.reject(new Error(erro));

    this.chavesPublicadas.push(limpa);
    this.armazenamento.set(this.chaveMapa(req.bucket, limpa), {
      bucket: req.bucket,
      chave: limpa,
      corpo: new Uint8Array(req.corpo),
      contentType: req.contentType,
      modificadoEm: "2026-12-26T00:00:00.000Z",
    });
    return Promise.resolve({ statusHttp: 200, etag: '"fake"' });
  }

  public removerObjeto(
    req: RequisicaoRemoverObjetoR2,
  ): Promise<RespostaRemoverObjetoR2> {
    const limpa = req.chave.replace(/^\/+/, "");
    const erro = this.errosRemover.get(limpa);
    if (erro) return Promise.reject(new Error(erro));

    this.chavesRemovidas.push(limpa);
    const existia = this.armazenamento.delete(
      this.chaveMapa(req.bucket, limpa),
    );
    return Promise.resolve({ statusHttp: existia ? 204 : 404 });
  }
}
