// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  type ContextoExecucaoAssincrona,
  extrairConfiguracaoDsn,
  type InterfaceRelatorSentry,
  type OpcoesRelatoSentry,
  sanitizarCabecalhos,
} from "./relator_sentry.ts";

export type {
  ContextoExecucaoAssincrona,
  InterfaceRelatorSentry,
  OpcoesRelatoSentry,
};
export { sanitizarCabecalhos };

/**
 * Estrutura de um evento capturado para inspeção determinística em testes.
 */
export interface EventoCapturadoSentry {
  erro: unknown;
  mensagem: string;
  pilha?: string;
  servico: string;
  ambiente: string;
  nivel: "warning" | "error" | "fatal";
  fingerprint?: string[];
  urlRequisicao?: string;
  metodoRequisicao?: string;
  cabecalhosSanitizados?: Record<string, string>;
  tags: Record<string, string>;
  extras: Record<string, unknown>;
}

/**
 * Biblioteca Fake determinística em memória para testar a fronteira de telemetria Sentry
 * em Workers e Edge Functions sem realizar chamadas externas de rede.
 */
export class RelatorSentryFake implements InterfaceRelatorSentry {
  public readonly eventos: EventoCapturadoSentry[] = [];
  public simularFalhaRede = false;

  /**
   * Registra o erro em memória respeitando as mesmas regras de DSN, sanitização e `waitUntil` do cliente real.
   */
  public relatarErro(
    erro: unknown,
    opcoes: OpcoesRelatoSentry,
  ): Promise<boolean> {
    if (!extrairConfiguracaoDsn(opcoes.dsn)) {
      return Promise.resolve(false);
    }

    const tarefa = Promise.resolve().then(() => {
      if (this.simularFalhaRede) {
        return false;
      }

      const mensagem = erro instanceof Error ? erro.message : String(erro);
      const pilha = erro instanceof Error ? erro.stack : undefined;

      const evento: EventoCapturadoSentry = {
        erro,
        mensagem,
        pilha,
        servico: opcoes.servico,
        ambiente: opcoes.ambiente ?? "producao",
        nivel: opcoes.nivel ?? "error",
        ...(opcoes.fingerprint && opcoes.fingerprint.length > 0
          ? { fingerprint: [...opcoes.fingerprint] }
          : {}),
        urlRequisicao: opcoes.requisicao?.url,
        metodoRequisicao: opcoes.requisicao?.method,
        cabecalhosSanitizados: opcoes.requisicao
          ? sanitizarCabecalhos(opcoes.requisicao.headers)
          : undefined,
        tags: {
          servico: opcoes.servico,
          ...(opcoes.tags ?? {}),
        },
        extras: { ...(opcoes.extras ?? {}) },
      };

      this.eventos.push(evento);
      return true;
    });

    if (opcoes.contextoExecucao) {
      opcoes.contextoExecucao.waitUntil(tarefa);
    }

    return tarefa;
  }

  /**
   * Limpa os eventos registrados e restaura a configuração padrão do Fake.
   */
  public limpar(): void {
    this.eventos.length = 0;
    this.simularFalhaRede = false;
  }
}
