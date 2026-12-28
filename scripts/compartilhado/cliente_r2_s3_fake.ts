// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Interface canônica e biblioteca `test-only` de Fake determinístico em memória para
 * operações S3 em buckets Cloudflare R2 (`ListObjectsV2` com `etag` determinístico,
 * `GetObject`, `PutObject` e `DeleteObject`).
 */

import {
  calcularSha256Hex,
  type RequisicaoPublicarObjetoR2,
  type RequisicaoRemoverObjetoR2,
  type RespostaPublicarObjetoR2,
  type RespostaRemoverObjetoR2,
} from "../../supabase/functions/atualizar-dados-dinamicos/publicador_r2_sigv4.ts";
import type {
  InterfaceClienteR2S3,
  ObjetoListadoR2,
} from "./cliente_r2_s3.ts";

export type { InterfaceClienteR2S3, ObjetoListadoR2 };

/** Objeto armazenado internamente no `ClienteR2S3Fake`. */
export interface ObjetoArmazenadoR2Fake {
  bucket: string;
  chave: string;
  corpo: Uint8Array;
  contentType: string;
  etag: string;
  modificadoEm: string;
}

/**
 * Fake determinístico em memória de `InterfaceClienteR2S3` para testes de fronteira
 * e caos sem depender de rede externa.
 */
export class ClienteR2S3Fake implements InterfaceClienteR2S3 {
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
          etag: obj.etag,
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

  public async publicarObjeto(
    req: RequisicaoPublicarObjetoR2,
  ): Promise<RespostaPublicarObjetoR2> {
    const limpa = req.chave.replace(/^\/+/, "");
    const erro = this.errosPublicar.get(limpa);
    if (erro) throw new Error(erro);

    const bytes = new Uint8Array(req.corpo);
    const etag = `"${await calcularSha256Hex(bytes)}"`;
    this.chavesPublicadas.push(limpa);
    this.armazenamento.set(this.chaveMapa(req.bucket, limpa), {
      bucket: req.bucket,
      chave: limpa,
      corpo: bytes,
      contentType: req.contentType,
      etag,
      modificadoEm: "2026-12-26T00:00:00.000Z",
    });
    return { statusHttp: 200, etag };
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
