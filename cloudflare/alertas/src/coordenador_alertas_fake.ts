// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Contratos de fronteira e biblioteca `test-only` de Fakes determinísticos para o
 * Durable Object SQLite de coordenação atômica do `aresta-alertas-worker`.
 */

/**
 * Cursor compatível com o subconjunto de `SqlStorageCursor` da Cloudflare utilizado pelo coordenador.
 */
export interface CursorSqlCompativel<T = Record<string, unknown>> {
  toArray(): T[];
}

/**
 * Contrato mínimo compatível com `ctx.storage.sql` (Cloudflare Durable Objects SQLite).
 */
export interface ArmazenamentoSqlCompativel {
  exec<T = Record<string, unknown>>(
    consulta: string,
    ...parametros: unknown[]
  ): CursorSqlCompativel<T>;
}

/**
 * Contrato mínimo compatível com `DurableObjectState` (Cloudflare Durable Objects com SQLite).
 */
export interface EstadoDurableObjectSqlCompativel {
  storage: {
    sql: ArmazenamentoSqlCompativel;
  };
  blockConcurrencyWhile?<T>(callback: () => Promise<T>): Promise<T>;
}

/**
 * Contrato mínimo compatível com `DurableObjectStub`.
 */
export interface StubDurableObjectCompativel {
  fetch(requisicao: Request | string, init?: RequestInit): Promise<Response>;
}

/**
 * Contrato mínimo compatível com `DurableObjectNamespace`.
 */
export interface NamespaceDurableObjectCompativel {
  idFromName(nome: string): unknown;
  get(id: unknown): StubDurableObjectCompativel;
}

/**
 * Registro persistido no SQLite do Durable Object associando uma chave de incidente
 * (ex.: `sentry:aresta-climb/aresta_db:7916645167`) à sua Issue canônica no GitHub.
 */
export interface RegistroIssueCanonica {
  chave: string;
  repositorio: string;
  numeroIssue: number;
  urlIssue: string;
  atualizadaEmMs: number;
}

/**
 * Contrato de fronteira para leitura e escrita fortemente consistente do registro canônico de Issues.
 */
export interface InterfaceRepositorioIssuesCoordenador {
  obter(chave: string): RegistroIssueCanonica | null;
  salvar(registro: RegistroIssueCanonica): void;
  remover(chave: string): void;
}

interface LinhaIssueCanonicaSql extends Record<string, unknown> {
  chave: string;
  repositorio: string;
  numero_issue: number;
  url_issue: string;
  atualizada_em_ms: number;
}

/**
 * Implementação Fake determinística em memória do armazenamento SQLite (`ctx.storage.sql`)
 * do Durable Object, validando o subconjunto SQL exato usado pelo coordenador de alertas.
 */
export class ArmazenamentoSqlFake implements ArmazenamentoSqlCompativel {
  public readonly consultasExecutadas: Array<{ consulta: string; parametros: unknown[] }> = [];
  public tabelaCriada = false;
  public erroProximoExec: string | null = null;
  private readonly linhasPorChave = new Map<string, LinhaIssueCanonicaSql>();

  exec<T = Record<string, unknown>>(
    consulta: string,
    ...parametros: unknown[]
  ): CursorSqlCompativel<T> {
    const sqlNormalizado = consulta.replace(/\s+/g, " ").trim();
    this.consultasExecutadas.push({ consulta: sqlNormalizado, parametros: [...parametros] });

    if (this.erroProximoExec !== null) {
      const mensagem = this.erroProximoExec;
      this.erroProximoExec = null;
      throw new Error(mensagem);
    }

    if (/^CREATE TABLE IF NOT EXISTS issues_canonicas\b/i.test(sqlNormalizado)) {
      this.tabelaCriada = true;
      return { toArray: () => [] };
    }

    if (!this.tabelaCriada) {
      throw new Error("Tabela issues_canonicas ainda não inicializada no armazenamento SQLite.");
    }

    if (
      /^SELECT\b.+\bFROM issues_canonicas WHERE chave = \?$/i.test(sqlNormalizado)
    ) {
      const chave = String(parametros[0] ?? "");
      const linha = this.linhasPorChave.get(chave);
      return {
        toArray: () => (linha ? [{ ...linha } as unknown as T] : []),
      };
    }

    if (
      /^INSERT OR REPLACE INTO issues_canonicas\b/i.test(sqlNormalizado)
    ) {
      const linha: LinhaIssueCanonicaSql = {
        chave: String(parametros[0] ?? ""),
        repositorio: String(parametros[1] ?? ""),
        numero_issue: Number(parametros[2] ?? 0),
        url_issue: String(parametros[3] ?? ""),
        atualizada_em_ms: Number(parametros[4] ?? 0),
      };
      this.linhasPorChave.set(linha.chave, linha);
      return { toArray: () => [] };
    }

    if (/^DELETE FROM issues_canonicas WHERE chave = \?$/i.test(sqlNormalizado)) {
      const chave = String(parametros[0] ?? "");
      this.linhasPorChave.delete(chave);
      return { toArray: () => [] };
    }

    throw new Error(`Consulta SQL não suportada por ArmazenamentoSqlFake: ${sqlNormalizado}`);
  }

  obterTotalRegistros(): number {
    return this.linhasPorChave.size;
  }

  limpar(): void {
    this.consultasExecutadas.length = 0;
    this.linhasPorChave.clear();
    this.tabelaCriada = false;
    this.erroProximoExec = null;
  }
}

/**
 * Implementação Fake determinística de `DurableObjectState` com armazenamento SQLite em memória.
 */
export class EstadoDurableObjectSqlFake implements EstadoDurableObjectSqlCompativel {
  public readonly sql: ArmazenamentoSqlFake;
  public readonly storage: { sql: ArmazenamentoSqlFake };
  public chamadasBlockConcurrencyWhile = 0;

  constructor(sql = new ArmazenamentoSqlFake()) {
    this.sql = sql;
    this.storage = { sql };
  }

  blockConcurrencyWhile<T>(callback: () => Promise<T>): Promise<T> {
    this.chamadasBlockConcurrencyWhile++;
    return callback();
  }
}

/**
 * Implementação Fake determinística de `DurableObjectNamespace` que mantém uma única instância
 * global por chave (`idFromName`), simulando o roteamento atômico cross-isolate da Cloudflare.
 */
export class NamespaceCoordenadorAlertasFake implements NamespaceDurableObjectCompativel {
  public readonly chavesConsultadas: string[] = [];
  private readonly instanciasPorNome = new Map<
    string,
    { estado: EstadoDurableObjectSqlFake; stub: StubDurableObjectCompativel }
  >();
  private readonly fabricaStub: (
    estado: EstadoDurableObjectSqlFake,
    nomeInstancia: string,
  ) => StubDurableObjectCompativel;

  constructor(
    fabricaStub: (
      estado: EstadoDurableObjectSqlFake,
      nomeInstancia: string,
    ) => StubDurableObjectCompativel,
  ) {
    this.fabricaStub = fabricaStub;
  }

  idFromName(nome: string): string {
    this.chavesConsultadas.push(nome);
    return nome;
  }

  get(id: unknown): StubDurableObjectCompativel {
    const nome = String(id);
    let entrada = this.instanciasPorNome.get(nome);
    if (!entrada) {
      const estado = new EstadoDurableObjectSqlFake();
      const stub = this.fabricaStub(estado, nome);
      entrada = { estado, stub };
      this.instanciasPorNome.set(nome, entrada);
    }
    return entrada.stub;
  }

  obterEstadoInstancia(nome: string): EstadoDurableObjectSqlFake | undefined {
    return this.instanciasPorNome.get(nome)?.estado;
  }

  listarChavesInstanciadas(): string[] {
    return Array.from(this.instanciasPorNome.keys());
  }
}
