// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Interface compatível com o binding nativo `R2Bucket` da Cloudflare e implementação
 * Fake determinística em memória testada (`repositorio_logs_r2_fake_test.ts`).
 */

export interface ObjetoLeituraR2 {
  key: string;
  size: number;
  etag: string;
  uploaded: Date;
  body: ReadableStream<Uint8Array> | null;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface MetadadosObjetoListadoR2 {
  key: string;
  size: number;
  etag: string;
  uploaded: Date;
}

export interface ResultadoListagemR2 {
  objects: MetadadosObjetoListadoR2[];
  delimitedPrefixes?: string[];
  truncated: boolean;
  cursor?: string;
}

export interface BucketR2Compativel {
  get(chave: string): Promise<ObjetoLeituraR2 | null>;
  put(
    chave: string,
    valor: string | Uint8Array | ArrayBuffer,
    opcoes?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
  delete(chaves: string | string[]): Promise<void>;
  list(opcoes?: {
    prefix?: string;
    delimiter?: string;
    cursor?: string;
    limit?: number;
  }): Promise<ResultadoListagemR2>;
}

interface EntradaArmazenadaFake {
  bytes: Uint8Array;
  etag: string;
  uploaded: Date;
}

/**
 * Fake determinístico em memória fiel ao contrato de `R2Bucket` da Cloudflare
 * (suportando `prefix`, `delimiter`, paginação via `cursor`/`limit` e injeção de falhas).
 */
export class BucketR2PainelFake implements BucketR2Compativel {
  private readonly objetos = new Map<string, EntradaArmazenadaFake>();
  private sequenciaEtag = 1;
  public falharProximaOperacao: string | null = null;

  private verificarFalha(): void {
    if (this.falharProximaOperacao) {
      const msg = this.falharProximaOperacao;
      this.falharProximaOperacao = null;
      throw new Error(msg);
    }
  }

  public async get(chave: string): Promise<ObjetoLeituraR2 | null> {
    this.verificarFalha();
    const entrada = this.objetos.get(chave);
    if (!entrada) {
      return null;
    }
    const copia = new Uint8Array(entrada.bytes);
    return {
      key: chave,
      size: copia.byteLength,
      etag: entrada.etag,
      uploaded: entrada.uploaded,
      body: new ReadableStream<Uint8Array>({
        start(controlador) {
          controlador.enqueue(copia);
          controlador.close();
        },
      }),
      text: () => Promise.resolve(new TextDecoder().decode(copia)),
      arrayBuffer: () =>
        Promise.resolve(
          copia.buffer.slice(copia.byteOffset, copia.byteOffset + copia.byteLength),
        ),
    };
  }

  public async put(
    chave: string,
    valor: string | Uint8Array | ArrayBuffer,
  ): Promise<unknown> {
    this.verificarFalha();
    const bytes = typeof valor === "string"
      ? new TextEncoder().encode(valor)
      : valor instanceof Uint8Array
      ? new Uint8Array(valor)
      : new Uint8Array(valor);
    this.objetos.set(chave, {
      bytes,
      etag: `etag-${this.sequenciaEtag++}`,
      uploaded: new Date("2026-12-26T00:00:00Z"),
    });
    return { key: chave, size: bytes.byteLength };
  }

  public async delete(chaves: string | string[]): Promise<void> {
    this.verificarFalha();
    const lista = Array.isArray(chaves) ? chaves : [chaves];
    for (const chave of lista) {
      this.objetos.delete(chave);
    }
  }

  public async list(opcoes?: {
    prefix?: string;
    delimiter?: string;
    cursor?: string;
    limit?: number;
  }): Promise<ResultadoListagemR2> {
    this.verificarFalha();
    const prefixo = opcoes?.prefix ?? "";
    const delimitador = opcoes?.delimiter;
    const limite = opcoes?.limit ?? 1000;
    const inicio = opcoes?.cursor ? Number(opcoes.cursor) : 0;

    const chavesOrdenadas = [...this.objetos.keys()]
      .filter((k) => k.startsWith(prefixo))
      .sort();

    const objetosFiltrados: MetadadosObjetoListadoR2[] = [];
    const prefixosDelimitados = new Set<string>();

    for (const chave of chavesOrdenadas) {
      if (delimitador) {
        const resto = chave.slice(prefixo.length);
        const idx = resto.indexOf(delimitador);
        if (idx >= 0) {
          prefixosDelimitados.add(prefixo + resto.slice(0, idx + delimitador.length));
          continue;
        }
      }
      const entrada = this.objetos.get(chave)!;
      objetosFiltrados.push({
        key: chave,
        size: entrada.bytes.byteLength,
        etag: entrada.etag,
        uploaded: entrada.uploaded,
      });
    }

    const pagina = objetosFiltrados.slice(inicio, inicio + limite);
    const proximoIndice = inicio + pagina.length;
    const truncado = proximoIndice < objetosFiltrados.length;

    return {
      objects: pagina,
      delimitedPrefixes: [...prefixosDelimitados].sort(),
      truncated: truncado,
      cursor: truncado ? String(proximoIndice) : undefined,
    };
  }
}
