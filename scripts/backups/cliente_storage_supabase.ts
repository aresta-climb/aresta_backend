// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Cliente HTTP para o Supabase Storage (Alvo 5: `feedback_anexos` na `PMA-0058`) com resolução
 * dinâmica obrigatória da chave moderna `sb_secret_*` via Management API (Princípio IX, zero
 * fallback para `service_role`).
 *
 * Garantias:
 * - Envia ambos `apikey` e `Authorization: Bearer` em toda chamada `/storage/v1/`.
 * - Paginação recursiva BFS ordenada (`sortBy: { column: "name", order: "asc" }`) extraindo
 *   `item.metadata?.size` e `item.metadata?.eTag`.
 * - Download bruto com `Accept-Encoding: identity` (`404 -> null`) e upload `x-upsert: "true"`.
 */

export const URL_BASE_SUPABASE_MANAGEMENT_API = "https://api.supabase.com";
export const TIMEOUT_STORAGE_SUPABASE_PADRAO_MS = 60_000;
export const LIMITE_PAGINA_STORAGE_PADRAO = 100;

export interface ObjetoStorageSupabase {
  chave: string;
  tamanhoBytes: number;
  etag: string;
  atualizadoEm: string;
}

export interface InterfaceClienteStorageSupabase {
  listarObjetos(
    bucket: string,
    prefixo?: string,
  ): Promise<ObjetoStorageSupabase[]>;
  baixarObjeto(bucket: string, chave: string): Promise<Uint8Array | null>;
  enviarObjeto(
    bucket: string,
    chave: string,
    bytes: Uint8Array,
    contentType: string,
  ): Promise<void>;
}

export interface OpcoesResolverChaveSupabase {
  accessToken: string;
  projectId: string;
  urlManagementApi?: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

interface ItemChaveApiSupabase {
  name?: string;
  type?: string;
  api_key?: string;
}

/**
 * Resolve dinamicamente a chave moderna `sb_secret_*` (`type === "secret" && name === "default"`)
 * via Supabase Management API, falhando Fail-Fast sem aceitar JWT legado `service_role`.
 */
export async function resolverChaveSecretaSupabase(
  opcoes: OpcoesResolverChaveSupabase,
): Promise<string> {
  const token = opcoes.accessToken.trim();
  const projectId = opcoes.projectId.trim();
  if (!token || !projectId) {
    throw new Error(
      "SUPABASE_ACCESS_TOKEN e SUPABASE_PROJECT_ID são obrigatórios para resolver sb_secret_*.",
    );
  }
  const base = (opcoes.urlManagementApi ?? URL_BASE_SUPABASE_MANAGEMENT_API)
    .replace(/\/+$/, "");
  const fetchFn = opcoes.fetchFn ?? fetch;
  const resp = await fetchFn(
    `${base}/v1/projects/${encodeURIComponent(projectId)}/api-keys?reveal=true`,
    {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(
        opcoes.timeoutMs ?? TIMEOUT_STORAGE_SUPABASE_PADRAO_MS,
      ),
    },
  );
  if (!resp.ok) {
    await resp.body?.cancel();
    throw new Error(
      `Falha ao consultar chaves da Supabase Management API: HTTP ${resp.status}.`,
    );
  }
  const lista = (await resp.json()) as ItemChaveApiSupabase[];
  const encontrada = Array.isArray(lista)
    ? lista.find((k) => k.type === "secret" && k.name === "default")
    : undefined;
  const chave = encontrada?.api_key?.trim() ?? "";
  if (!chave.startsWith("sb_secret_")) {
    throw new Error(
      "Supabase Management API não retornou chave secreta moderna default com prefixo sb_secret_.",
    );
  }
  return chave;
}

export interface OpcoesClienteStorageSupabase {
  urlSupabase: string;
  chaveSecreta: string;
  timeoutMs?: number;
  limitePagina?: number;
  fetchFn?: typeof fetch;
}

interface ItemListaStorageSupabase {
  id?: string | null;
  name?: string;
  updated_at?: string;
  metadata?: {
    size?: number | string;
    eTag?: string;
  } | null;
}

function codificarCaminhoObjetoStorage(chave: string): string {
  return chave
    .replace(/^\/+/, "")
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

/**
 * O `storage-api` do Supabase retorna HTTP 400 com corpo JSON
 * `{"statusCode":"404","error":"not_found","message":"Object not found"}`
 * ao baixar objeto ausente em vez de HTTP 404.
 */
function ehRespostaObjetoAusenteStorage(corpoTexto: string): boolean {
  let payload: unknown;
  try {
    payload = JSON.parse(corpoTexto);
  } catch {
    return false;
  }
  if (typeof payload !== "object" || payload === null) {
    return false;
  }
  const obj = payload as Record<string, unknown>;
  return String(obj.statusCode ?? "") === "404" ||
    obj.error === "not_found";
}

/** Cliente HTTP de produção do Supabase Storage autenticado com chave moderna `sb_secret_*`. */
export class ClienteStorageSupabaseHttp
  implements InterfaceClienteStorageSupabase {
  private readonly urlSupabase: string;
  private readonly chaveSecreta: string;
  private readonly timeoutMs: number;
  private readonly limitePagina: number;
  private readonly fetchFn: typeof fetch;

  constructor(opcoes: OpcoesClienteStorageSupabase) {
    const urlLimpa = opcoes.urlSupabase.trim().replace(/\/+$/, "");
    if (!/^https?:\/\/.+/.test(urlLimpa)) {
      throw new Error(
        "urlSupabase inválida para o cliente Supabase Storage (esperado http:// ou https://).",
      );
    }
    const chave = opcoes.chaveSecreta.trim();
    if (!chave.startsWith("sb_secret_")) {
      throw new Error(
        "Chave secreta do Supabase Storage deve usar formato moderno sb_secret_* (JWT legado é proibido).",
      );
    }
    this.urlSupabase = urlLimpa;
    this.chaveSecreta = chave;
    this.timeoutMs = opcoes.timeoutMs ?? TIMEOUT_STORAGE_SUPABASE_PADRAO_MS;
    this.limitePagina = opcoes.limitePagina ?? LIMITE_PAGINA_STORAGE_PADRAO;
    this.fetchFn = opcoes.fetchFn ?? fetch;
  }

  private cabecalhosAutenticados(
    extras: Record<string, string> = {},
  ): Record<string, string> {
    return {
      apikey: this.chaveSecreta,
      Authorization: `Bearer ${this.chaveSecreta}`,
      ...extras,
    };
  }

  public async listarObjetos(
    bucket: string,
    prefixo = "",
  ): Promise<ObjetoStorageSupabase[]> {
    const filaPrefixos = [prefixo.replace(/^\/+|\/+$/g, "")];
    const resultados: ObjetoStorageSupabase[] = [];
    const urlList = `${this.urlSupabase}/storage/v1/object/list/${
      encodeURIComponent(bucket)
    }`;

    while (filaPrefixos.length > 0) {
      const prefixoAtual = filaPrefixos.shift()!;
      let offset = 0;

      while (true) {
        const resp = await this.fetchFn(urlList, {
          method: "POST",
          headers: this.cabecalhosAutenticados({
            "Content-Type": "application/json",
          }),
          body: JSON.stringify({
            prefix: prefixoAtual,
            limit: this.limitePagina,
            offset,
            sortBy: { column: "name", order: "asc" },
          }),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (!resp.ok) {
          await resp.body?.cancel();
          throw new Error(
            `Supabase Storage list (${bucket}/${prefixoAtual}) falhou: HTTP ${resp.status}.`,
          );
        }

        const pagina = (await resp.json()) as ItemListaStorageSupabase[];
        const itens = Array.isArray(pagina) ? pagina : [];
        for (const item of itens) {
          const nome = item.name?.trim();
          if (!nome) continue;
          const caminhoCompleto = prefixoAtual
            ? `${prefixoAtual}/${nome}`
            : nome;
          if (item.id === null || item.id === undefined) {
            filaPrefixos.push(caminhoCompleto);
          } else {
            const tamanho = Number(item.metadata?.size ?? 0);
            resultados.push({
              chave: caminhoCompleto,
              tamanhoBytes: Number.isFinite(tamanho) ? tamanho : 0,
              etag: typeof item.metadata?.eTag === "string"
                ? item.metadata.eTag
                : "",
              atualizadoEm: typeof item.updated_at === "string"
                ? item.updated_at
                : "",
            });
          }
        }

        if (itens.length < this.limitePagina) break;
        offset += this.limitePagina;
      }
    }

    resultados.sort((a, b) =>
      a.chave < b.chave ? -1 : a.chave > b.chave ? 1 : 0
    );
    return resultados;
  }

  public async baixarObjeto(
    bucket: string,
    chave: string,
  ): Promise<Uint8Array | null> {
    const url = `${this.urlSupabase}/storage/v1/object/${
      encodeURIComponent(bucket)
    }/${codificarCaminhoObjetoStorage(chave)}`;
    const resp = await this.fetchFn(url, {
      method: "GET",
      headers: this.cabecalhosAutenticados({ "Accept-Encoding": "identity" }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (resp.status === 404) {
      await resp.body?.cancel();
      return null;
    }
    if (resp.status === 400) {
      const corpo = await resp.text();
      if (ehRespostaObjetoAusenteStorage(corpo)) {
        return null;
      }
      throw new Error(
        `Supabase Storage download (${bucket}/${chave}) falhou: HTTP 400.`,
      );
    }
    if (!resp.ok) {
      await resp.body?.cancel();
      throw new Error(
        `Supabase Storage download (${bucket}/${chave}) falhou: HTTP ${resp.status}.`,
      );
    }
    return new Uint8Array(await resp.arrayBuffer());
  }

  public async enviarObjeto(
    bucket: string,
    chave: string,
    bytes: Uint8Array,
    contentType: string,
  ): Promise<void> {
    const mime = contentType.trim();
    if (!mime) {
      throw new Error(
        "contentType é obrigatório para enviar objeto ao Supabase Storage.",
      );
    }
    const url = `${this.urlSupabase}/storage/v1/object/${
      encodeURIComponent(bucket)
    }/${codificarCaminhoObjetoStorage(chave)}`;
    const resp = await this.fetchFn(url, {
      method: "POST",
      headers: this.cabecalhosAutenticados({
        "Content-Type": mime,
        "x-upsert": "true",
      }),
      body: new Uint8Array(bytes),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!resp.ok) {
      await resp.body?.cancel();
      throw new Error(
        `Supabase Storage upload (${bucket}/${chave}) falhou: HTTP ${resp.status}.`,
      );
    }
    await resp.body?.cancel();
  }
}
