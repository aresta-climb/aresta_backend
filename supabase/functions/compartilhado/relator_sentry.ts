// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Representa o contexto de execução assíncrona de Cloudflare Workers ou Supabase Edge Functions (`ctx.waitUntil`).
 */
export interface ContextoExecucaoAssincrona {
  waitUntil(promessa: Promise<unknown>): void;
}

/**
 * Parâmetros de contexto para relato de exceções ao Sentry.
 */
export interface OpcoesRelatoSentry {
  dsn?: string;
  servico: string;
  ambiente?: string;
  nivel?: "warning" | "error" | "fatal";
  fingerprint?: string[];
  requisicao?: Request;
  tags?: Record<string, string>;
  extras?: Record<string, unknown>;
  contextoExecucao?: ContextoExecucaoAssincrona;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Contrato comum para relatores de erro do Sentry (produção e fake determinístico).
 */
export interface InterfaceRelatorSentry {
  relatarErro(erro: unknown, opcoes: OpcoesRelatoSentry): Promise<boolean>;
}

const CABECALHOS_SENSIVEIS = new Set([
  "authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "cf-access-client-secret",
  "x-supabase-auth",
  "webhook-signature",
]);

/**
 * Remove cabeçalhos sensíveis de autenticação e sessão antes de enviá-los à telemetria.
 */
export function sanitizarCabecalhos(
  headers: Headers,
): Record<string, string> {
  const resultado: Record<string, string> = {};
  headers.forEach((valor, chave) => {
    const chaveMinuscula = chave.toLowerCase();
    if (CABECALHOS_SENSIVEIS.has(chaveMinuscula)) {
      resultado[chaveMinuscula] = "[REDACTED]";
    } else {
      resultado[chaveMinuscula] = valor;
    }
  });
  return resultado;
}

export const TIMEOUT_SENTRY_PADRAO_MS = 5_000;

/**
 * Resolve o DSN do Sentry a partir de um valor explícito ou do segredo de ambiente `SENTRY_DSN`.
 */
export function obterDsnSentryPadrao(dsnExplicito?: string): string | undefined {
  if (dsnExplicito !== undefined) {
    return dsnExplicito;
  }
  try {
    if (typeof Deno !== "undefined" && typeof Deno.env?.get === "function") {
      return Deno.env.get("SENTRY_DSN");
    }
  } catch {
    // Caso permissão de ambiente não esteja disponível
  }
  return undefined;
}

/**
 * Componentes extraídos de um DSN do Sentry.
 */
export interface ConfiguracaoDsnSentry {
  dsn: string;
  chavePublica: string;
  idProjeto: string;
  urlEnvelope: string;
}

/**
 * Frame de pilha de execução no formato esperado pelo protocolo Sentry.
 */
export interface FramePilhaSentry {
  filename: string;
  function: string;
  lineno: number;
  colno: number;
  in_app: boolean;
}

/**
 * Extrai a chave pública, o ID do projeto e a URL de ingestão (`/api/<id>/envelope/`)
 * a partir de uma string `SENTRY_DSN`. Retorna `null` se o DSN estiver ausente ou malformado.
 */
export function extrairConfiguracaoDsn(
  dsnBruto?: string,
): ConfiguracaoDsnSentry | null {
  const dsn = dsnBruto?.trim() ?? "";
  if (!dsn) return null;

  try {
    const url = new URL(dsn);
    const chavePublica = url.username.trim();
    const partesCaminho = url.pathname.split("/").filter(Boolean);
    const idProjeto = partesCaminho[partesCaminho.length - 1] ?? "";

    if (!chavePublica || !idProjeto) {
      return null;
    }

    const prefixoBase = partesCaminho.slice(0, -1).join("/");
    const caminhoApi = prefixoBase
      ? `/${prefixoBase}/api/${idProjeto}/envelope/`
      : `/api/${idProjeto}/envelope/`;

    return {
      dsn,
      chavePublica,
      idProjeto,
      urlEnvelope: `${url.protocol}//${url.host}${caminhoApi}`,
    };
  } catch {
    return null;
  }
}

function ehInteiroAscii(texto: string): boolean {
  if (texto.length === 0) return false;
  for (let i = 0; i < texto.length; i++) {
    const code = texto.charCodeAt(i);
    if (code < 48 || code > 57) return false;
  }
  return true;
}

function parsearLocalizacaoFrame(
  trecho: string,
): { filename: string; lineno: number; colno: number } | null {
  const ultDoisPontos = trecho.lastIndexOf(":");
  if (ultDoisPontos <= 0) return null;
  const penultDoisPontos = trecho.lastIndexOf(":", ultDoisPontos - 1);
  if (penultDoisPontos <= 0) return null;
  const colStr = trecho.slice(ultDoisPontos + 1);
  const linStr = trecho.slice(penultDoisPontos + 1, ultDoisPontos);
  if (!ehInteiroAscii(linStr) || !ehInteiroAscii(colStr)) return null;
  const filename = trecho.slice(0, penultDoisPontos).trim();
  if (!filename) return null;
  return { filename, lineno: Number(linStr), colno: Number(colStr) };
}

/**
 * Converte a string `Error.stack` do V8/Deno em uma lista de frames do Sentry
 * ordenada do frame mais antigo para o frame mais recente (parsing linear O(N), livre de ReDoS).
 */
export function extrairFramesPilha(stack?: string): FramePilhaSentry[] {
  if (!stack) return [];

  const frames: FramePilhaSentry[] = [];
  const linhas = stack.split("\n");

  for (const linha of linhas) {
    const limpa = linha.trim();
    if (!limpa.startsWith("at ")) continue;
    const corpo = limpa.slice(3).trim();

    if (corpo.endsWith(")")) {
      const idxAbre = corpo.lastIndexOf("(");
      if (idxAbre > 0) {
        const funcao = corpo.slice(0, idxAbre).trim();
        const loc = parsearLocalizacaoFrame(corpo.slice(idxAbre + 1, -1).trim());
        if (funcao && loc) {
          frames.push({
            function: funcao,
            filename: loc.filename,
            lineno: loc.lineno,
            colno: loc.colno,
            in_app: !loc.filename.includes("node_modules"),
          });
          continue;
        }
      }
    }

    const locDireta = parsearLocalizacaoFrame(corpo);
    if (locDireta) {
      frames.push({
        function: "<anonymous>",
        filename: locDireta.filename,
        lineno: locDireta.lineno,
        colno: locDireta.colno,
        in_app: !locDireta.filename.includes("node_modules"),
      });
    }
  }

  return frames.reverse();
}

/**
 * Implementação de produção do cliente HTTP Sentry Envelope.
 * Não possui dependências externas, sendo compatível com Cloudflare Workers e Supabase Edge Functions.
 */
export class RelatorSentry implements InterfaceRelatorSentry {
  /**
   * Envia o erro ao Sentry via protocolo HTTP Envelope, agendando em `contextoExecucao.waitUntil` quando disponível.
   */
  public relatarErro(
    erro: unknown,
    opcoes: OpcoesRelatoSentry,
  ): Promise<boolean> {
    const configDsn = extrairConfiguracaoDsn(opcoes.dsn);
    if (!configDsn) {
      return Promise.resolve(false);
    }

    const tarefa = this.enviarEnvelope(erro, opcoes, configDsn);
    if (opcoes.contextoExecucao) {
      opcoes.contextoExecucao.waitUntil(tarefa);
    }
    return tarefa;
  }

  private async enviarEnvelope(
    erro: unknown,
    opcoes: OpcoesRelatoSentry,
    configDsn: ConfiguracaoDsnSentry,
  ): Promise<boolean> {
    try {
      const ehInstanciaErro = erro instanceof Error;
      const tipoErro = ehInstanciaErro ? erro.name || "Error" : "Error";
      const mensagemErro = ehInstanciaErro ? erro.message : String(erro);
      const frames = ehInstanciaErro ? extrairFramesPilha(erro.stack) : [];

      const eventId = crypto.randomUUID().replace(/-/g, "");
      const enviadoEm = new Date().toISOString();

      const cabecalhoEnvelope = JSON.stringify({
        event_id: eventId,
        sent_at: enviadoEm,
        dsn: configDsn.dsn,
      });

      const cabecalhoItem = JSON.stringify({
        type: "event",
        content_type: "application/json",
      });

      const payloadEvento: Record<string, unknown> = {
        event_id: eventId,
        timestamp: enviadoEm,
        platform: "javascript",
        level: opcoes.nivel ?? "error",
        environment: opcoes.ambiente ?? "producao",
        server_name: opcoes.servico,
        tags: {
          servico: opcoes.servico,
          ...(opcoes.tags ?? {}),
        },
        extra: {
          ...(opcoes.extras ?? {}),
        },
        exception: {
          values: [
            {
              type: tipoErro,
              value: mensagemErro,
              stacktrace: frames.length > 0 ? { frames } : undefined,
            },
          ],
        },
        ...(opcoes.fingerprint && opcoes.fingerprint.length > 0
          ? { fingerprint: opcoes.fingerprint }
          : {}),
      };

      if (opcoes.requisicao) {
        payloadEvento.request = {
          url: opcoes.requisicao.url,
          method: opcoes.requisicao.method,
          headers: sanitizarCabecalhos(opcoes.requisicao.headers),
        };
      }

      const corpoEnvelope = `${cabecalhoEnvelope}\n${cabecalhoItem}\n${
        JSON.stringify(payloadEvento)
      }\n`;

      const funcaoFetch = opcoes.fetchFn ?? fetch;
      const resposta = await funcaoFetch(configDsn.urlEnvelope, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-sentry-envelope",
        },
        body: corpoEnvelope,
        signal: AbortSignal.timeout(opcoes.timeoutMs ?? TIMEOUT_SENTRY_PADRAO_MS),
      });

      return resposta.ok;
    } catch {
      return false;
    }
  }
}

/**
 * Instância padrão compartilhada para uso direto nos serviços serverless.
 */
export const relatorSentryPadrao = new RelatorSentry();

/**
 * Função utilitária de conveniência que delega ao `relatorSentryPadrao` (ou a um relator injetado).
 */
export function relatarErroSentry(
  erro: unknown,
  opcoes: OpcoesRelatoSentry,
  relator: InterfaceRelatorSentry = relatorSentryPadrao,
): Promise<boolean> {
  return relator.relatarErro(erro, opcoes);
}
