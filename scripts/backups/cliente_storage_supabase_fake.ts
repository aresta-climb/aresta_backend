// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Biblioteca `test-only` de Fake determinístico em memória para `InterfaceClienteStorageSupabase`,
 * respeitando `allowed_mime_types` do bucket `feedback_anexos` e calculando `etag` determinístico.
 */

import { calcularSha256Hex } from "../../supabase/functions/atualizar-dados-dinamicos/publicador_r2_sigv4.ts";
import type {
  InterfaceClienteStorageSupabase,
  ObjetoStorageSupabase,
} from "./cliente_storage_supabase.ts";

export type { InterfaceClienteStorageSupabase, ObjetoStorageSupabase };

export const MIME_PERMITIDOS_FEEDBACK_ANEXOS: ReadonlySet<string> = new Set([
  "image/png",
  "image/webp",
  "image/jpeg",
  "application/octet-stream",
]);

interface ItemStorageFake {
  bucket: string;
  chave: string;
  bytes: Uint8Array;
  contentType: string;
  etag: string;
  atualizadoEm: string;
}

export class ClienteStorageSupabaseFake
  implements InterfaceClienteStorageSupabase {
  private readonly objetos = new Map<string, ItemStorageFake>();
  private readonly errosListar = new Map<string, string>();
  private readonly errosBaixar = new Map<string, string>();
  private readonly errosEnviar = new Map<string, string>();
  private readonly mimePermitidos: ReadonlySet<string>;
  public readonly chavesEnviadas: string[] = [];

  constructor(
    mimePermitidos: ReadonlySet<string> = MIME_PERMITIDOS_FEEDBACK_ANEXOS,
  ) {
    this.mimePermitidos = mimePermitidos;
  }

  private chaveMapa(bucket: string, chave: string): string {
    return `${bucket}::${chave.replace(/^\/+/, "")}`;
  }

  public falharAoListar(bucket: string, mensagem: string): void {
    this.errosListar.set(bucket, mensagem);
  }

  public falharAoBaixar(chave: string, mensagem: string): void {
    this.errosBaixar.set(chave.replace(/^\/+/, ""), mensagem);
  }

  public falharAoEnviar(chave: string, mensagem: string): void {
    this.errosEnviar.set(chave.replace(/^\/+/, ""), mensagem);
  }

  public removerObjeto(bucket: string, chave: string): void {
    this.objetos.delete(this.chaveMapa(bucket, chave));
  }

  public listarObjetos(
    bucket: string,
    prefixo = "",
  ): Promise<ObjetoStorageSupabase[]> {
    const erro = this.errosListar.get(bucket);
    if (erro) return Promise.reject(new Error(erro));

    const prefLimpo = prefixo.replace(/^\/+/, "");
    const itens: ObjetoStorageSupabase[] = [];
    for (const obj of this.objetos.values()) {
      if (obj.bucket === bucket && obj.chave.startsWith(prefLimpo)) {
        itens.push({
          chave: obj.chave,
          tamanhoBytes: obj.bytes.byteLength,
          etag: obj.etag,
          atualizadoEm: obj.atualizadoEm,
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

    const item = this.objetos.get(this.chaveMapa(bucket, limpa));
    return Promise.resolve(item ? new Uint8Array(item.bytes) : null);
  }

  public async enviarObjeto(
    bucket: string,
    chave: string,
    bytes: Uint8Array,
    contentType: string,
  ): Promise<void> {
    const limpa = chave.replace(/^\/+/, "");
    const erro = this.errosEnviar.get(limpa);
    if (erro) throw new Error(erro);

    const mime = contentType.trim();
    if (!this.mimePermitidos.has(mime)) {
      throw new Error(
        `Tipo MIME '${mime}' não permitido no bucket '${bucket}'.`,
      );
    }

    const copia = new Uint8Array(bytes);
    const etag = `"${await calcularSha256Hex(copia)}"`;
    this.chavesEnviadas.push(limpa);
    this.objetos.set(this.chaveMapa(bucket, limpa), {
      bucket,
      chave: limpa,
      bytes: copia,
      contentType: mime,
      etag,
      atualizadoEm: "2026-12-28T05:00:00Z",
    });
  }
}
