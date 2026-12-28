// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Cliente oficial da Cloudflare D1 Export API (`POST /accounts/{id}/d1/database/{db}/export`)
 * e validador estrutural SQLite `:memory:` para o Alvo 2 dos backups diários (`PMA-0058`).
 *
 * Garantias:
 * - Usa `{"output_format": "polling"}` propagando `result.at_bookmark` como `current_bookmark`
 *   até `result.status === "complete"` respeitando `maxTentativasPolling`.
 * - Aplica `AbortSignal.timeout` em toda requisição HTTP e redige query strings de `signed_url`
 *   antes de emitir qualquer erro.
 */

import {
  executarSubprocessoDeno,
  type ExecutorComandoSubprocesso,
} from "./criptografador_age.ts";

export const URL_BASE_CLOUDFLARE_API_V4 = "https://api.cloudflare.com/client/v4";
export const TIMEOUT_D1_EXPORT_PADRAO_MS = 60_000;
export const MAX_TENTATIVAS_POLLING_D1_PADRAO = 60;
export const INTERVALO_POLLING_D1_PADRAO_MS = 2_000;

export const TABELAS_CANONICAS_D1 = [
  "chaves_usuario_fixalog",
  "laudos_fixalog",
  "versoes_laudo_fixalog",
  "deltas_catalogo",
] as const;

export interface InterfaceClienteD1Export {
  exportarBancoSql(): Promise<Uint8Array>;
}

export interface OpcoesClienteD1Export {
  accountId: string;
  databaseId: string;
  apiToken: string;
  urlBaseApi?: string;
  maxTentativasPolling?: number;
  intervaloPollingMs?: number;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  aguardarFn?: (ms: number) => Promise<void>;
}

interface RespostaD1ExportApi {
  success?: boolean;
  errors?: Array<{ message?: string }>;
  result?: {
    status?: string;
    at_bookmark?: string;
    error?: string;
    result?: {
      signed_url?: string;
    };
  };
}

/** Remove query string e credenciais de URLs pré-assinadas antes de qualquer log ou exceção. */
export function redigirUrlAssinada(urlBruta: string): string {
  try {
    const u = new URL(urlBruta);
    return `${u.origin}${u.pathname}`;
  } catch {
    return "[url-invalida]";
  }
}

/** Cliente HTTP de produção para exportação SQL completa do Cloudflare D1. */
export class ClienteD1ExportHttp implements InterfaceClienteD1Export {
  private readonly accountId: string;
  private readonly databaseId: string;
  private readonly apiToken: string;
  private readonly urlBaseApi: string;
  private readonly maxTentativasPolling: number;
  private readonly intervaloPollingMs: number;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly aguardarFn: (ms: number) => Promise<void>;

  constructor(opcoes: OpcoesClienteD1Export) {
    const accountId = opcoes.accountId.trim();
    const databaseId = opcoes.databaseId.trim();
    const apiToken = opcoes.apiToken.trim();
    if (!accountId || !databaseId || !apiToken) {
      throw new Error(
        "Credenciais Cloudflare D1 Export incompletas (accountId, databaseId e apiToken são obrigatórios).",
      );
    }
    this.accountId = accountId;
    this.databaseId = databaseId;
    this.apiToken = apiToken;
    this.urlBaseApi = (opcoes.urlBaseApi ?? URL_BASE_CLOUDFLARE_API_V4).replace(
      /\/+$/,
      "",
    );
    this.maxTentativasPolling = opcoes.maxTentativasPolling ??
      MAX_TENTATIVAS_POLLING_D1_PADRAO;
    this.intervaloPollingMs = opcoes.intervaloPollingMs ??
      INTERVALO_POLLING_D1_PADRAO_MS;
    this.timeoutMs = opcoes.timeoutMs ?? TIMEOUT_D1_EXPORT_PADRAO_MS;
    this.fetchFn = opcoes.fetchFn ?? fetch;
    this.aguardarFn = opcoes.aguardarFn ??
      ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  public async exportarBancoSql(): Promise<Uint8Array> {
    const urlExport = `${this.urlBaseApi}/accounts/${
      encodeURIComponent(this.accountId)
    }/d1/database/${encodeURIComponent(this.databaseId)}/export`;
    let bookmarkAtual: string | undefined;

    for (let tentativa = 1; tentativa <= this.maxTentativasPolling; tentativa++) {
      const corpo = bookmarkAtual
        ? { output_format: "polling", current_bookmark: bookmarkAtual }
        : { output_format: "polling" };

      const resp = await this.fetchFn(urlExport, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(corpo),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!resp.ok) {
        await resp.body?.cancel();
        throw new Error(
          `Cloudflare D1 Export falhou (tentativa ${tentativa}): HTTP ${resp.status}.`,
        );
      }

      const json = (await resp.json()) as RespostaD1ExportApi;
      if (json.success !== true || !json.result) {
        const detalhe = json.errors?.map((e) => e.message).filter(Boolean).join(
          "; ",
        ) || "resposta sem success=true";
        throw new Error(`Cloudflare D1 Export retornou erro: ${detalhe}`);
      }

      if (json.result.status === "error") {
        throw new Error(
          `Cloudflare D1 Export abortado com status error: ${
            json.result.error ?? "erro desconhecido"
          }`,
        );
      }

      if (json.result.status === "complete") {
        const signedUrl = json.result.result?.signed_url?.trim();
        if (!signedUrl) {
          throw new Error(
            "Cloudflare D1 Export concluiu sem result.result.signed_url.",
          );
        }
        return await this.baixarSqlAssinado(signedUrl);
      }

      const proximoBookmark = json.result.at_bookmark?.trim();
      if (!proximoBookmark) {
        throw new Error(
          `Cloudflare D1 Export em status '${json.result.status}' sem at_bookmark.`,
        );
      }
      bookmarkAtual = proximoBookmark;
      if (tentativa < this.maxTentativasPolling) {
        await this.aguardarFn(this.intervaloPollingMs);
      }
    }

    throw new Error(
      `Cloudflare D1 Export excedeu o limite de ${this.maxTentativasPolling} tentativas de polling.`,
    );
  }

  private async baixarSqlAssinado(signedUrl: string): Promise<Uint8Array> {
    const resp = await this.fetchFn(signedUrl, {
      method: "GET",
      headers: { "Accept-Encoding": "identity" },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!resp.ok) {
      await resp.body?.cancel();
      throw new Error(
        `Falha ao baixar dump SQL assinado do D1 (${
          redigirUrlAssinada(signedUrl)
        }): HTTP ${resp.status}.`,
      );
    }
    const bytes = new Uint8Array(await resp.arrayBuffer());
    if (bytes.byteLength === 0) {
      throw new Error("Dump SQL retornado pelo Cloudflare D1 está vazio.");
    }
    return bytes;
  }
}

/**
 * Carrega o dump SQL do D1 em banco SQLite `:memory:` via `sqlite3 -bail :memory:` e confirma
 * sintaxe íntegra e presença de todas as tabelas canônicas obrigatórias.
 */
export async function validarDumpSqlD1ComSqlite(
  bytesSql: Uint8Array,
  opcoes: {
    executarComando?: ExecutorComandoSubprocesso;
    tabelasObrigatorias?: ReadonlyArray<string>;
  } = {},
): Promise<string[]> {
  if (bytesSql.byteLength === 0) {
    throw new Error("Dump SQL do D1 está vazio e não pode ser validado.");
  }
  const consulta = new TextEncoder().encode(
    "\n.mode list\nSELECT name FROM sqlite_master WHERE type='table' ORDER BY name;\n",
  );
  const entrada = new Uint8Array(bytesSql.byteLength + consulta.byteLength);
  entrada.set(bytesSql, 0);
  entrada.set(consulta, bytesSql.byteLength);

  const executar = opcoes.executarComando ?? executarSubprocessoDeno;
  const res = await executar("sqlite3", ["-bail", ":memory:"], entrada);
  if (!res.sucesso) {
    const detalhe = new TextDecoder().decode(res.stderr).trim();
    throw new Error(
      `Validação SQLite do dump D1 falhou (exit ${res.codigo}): ${detalhe}`,
    );
  }

  const encontradas = new Set(
    new TextDecoder()
      .decode(res.stdout)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0),
  );
  const obrigatorias = opcoes.tabelasObrigatorias ?? TABELAS_CANONICAS_D1;
  const ausentes = obrigatorias.filter((t) => !encontradas.has(t));
  if (ausentes.length > 0) {
    throw new Error(
      `Dump SQL do D1 não contém as tabelas canônicas obrigatórias: ${
        ausentes.join(", ")
      }.`,
    );
  }
  return [...encontradas].sort();
}
