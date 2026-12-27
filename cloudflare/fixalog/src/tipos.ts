// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Statement preparado do Cloudflare D1 utilizado pelo Worker do Fixalog.
 */
export interface DeclaracaoPreparadaD1Fixalog {
  bind(...valores: unknown[]): DeclaracaoPreparadaD1Fixalog;
  run(): Promise<{ success: boolean }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
}

/**
 * Interface de banco Cloudflare D1 utilizado pelo Worker do Fixalog.
 */
export interface BancoD1Fixalog {
  prepare(query: string): DeclaracaoPreparadaD1Fixalog;
}

/**
 * Opções de intervalo parcial de bytes para leitura no Cloudflare R2.
 */
export interface OpcoesRangeR2 {
  range?: {
    offset: number;
    length: number;
  };
}

/**
 * Objeto retornado pelo Cloudflare R2.
 */
export interface ObjetoR2Fixalog {
  size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

/**
 * Resultado de listagem de objetos no Cloudflare R2.
 */
export interface ListaObjetosR2Fixalog {
  objects: Array<{ key: string; size: number; uploaded?: Date }>;
}

/**
 * Interface de bucket Cloudflare R2 (`fixalog-laudos`).
 */
export interface BucketR2Fixalog {
  put(chave: string, valor: Uint8Array): Promise<void>;
  get(chave: string, opcoes?: OpcoesRangeR2): Promise<ObjetoR2Fixalog | null>;
  delete(chave: string | string[]): Promise<void>;
  list(opcoes?: { prefix?: string }): Promise<ListaObjetosR2Fixalog>;
}

/**
 * Interface do Cloudflare Workers AI (`env.AI`).
 */
export interface WorkersAiFixalog {
  run(
    modelo: string,
    entrada: Record<string, unknown>,
  ): Promise<{ response?: string; description?: string }>;
}

/**
 * Contexto de execução assíncrona do Cloudflare Worker (`ctx.waitUntil`).
 */
export interface ContextoExecucaoFixalog {
  waitUntil(promessa: Promise<unknown>): void;
}

/**
 * Interface de Cache de Borda (`caches.default`) do Cloudflare Workers.
 */
export interface CacheBordaFixalog {
  match(chaveUrl: string): Promise<Response | undefined>;
  put(chaveUrl: string, resposta: Response): Promise<void>;
  delete(chaveUrl: string): Promise<boolean>;
}

/**
 * Interface de Service Binding do Cloudflare Workers (`env.SELF`).
 */
export interface ServicoWorkerFixalog {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

/**
 * Bindings e dependências de ambiente do Worker `fixalog`.
 */
export interface AmbienteFixalog {
  DB?: BancoD1Fixalog;
  LAUDOS_BUCKET?: BucketR2Fixalog;
  AI?: WorkersAiFixalog;
  SELF?: ServicoWorkerFixalog;
  ALERTA_URL?: string;
  ALERTAS_INTERNAL_TOKEN?: string;
  FIXALOG_INTERNAL_HMAC_SECRET?: string;
  FIREBASE_PROJECT_ID?: string;
  SUPABASE_URL?: string;
  SUPABASE_PUBLISHABLE_KEY?: string;
  SENTRY_DSN?: string;
  cacheBorda?: CacheBordaFixalog;
  fetchExterno?: (url: string, init?: RequestInit) => Promise<Response>;
}
