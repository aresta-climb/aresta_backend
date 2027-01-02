// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Cliente HTTP de produção para Supabase Auth (`/auth/v1/user`) e PostgREST/RPCs
 * do sistema RBAC e de saúde do banco do Painel Aresta (`sb_secret_*` / `sb_publishable_*`).
 */

import type {
  ContaPainel,
  EstadoBancoSupabase,
  RegistroAuditoriaPainel,
  RequisicaoSalvarContaPainel,
  RespostaListarContasPainel,
  RespostaRevogarContaPainel,
} from "../../../aresta_api/openapi/generated/ts/painel.ts";
import {
  URL_SERVIDOR_PADRAO as URL_SUPABASE_CANONICA,
} from "../../../aresta_api/openapi/generated/ts/perfil.ts";
import { removerBarrasFinais } from "./seguranca.ts";
export interface UsuarioAutenticadoSupabase {
  userId: string;
  email: string | null;
  emailConfirmado: boolean;
}

export interface ResultadoResolverSessaoDb {
  encontrado: boolean;
  autorizado: boolean;
  conta_id: string | null;
  email_normalizado: string | null;
  papel: "admin" | "dev" | "autor_croqui" | null;
  croquis_permitidos: string[];
}

/** Erro de domínio tipado com código estável e status HTTP correspondente. */
export class ErroDominioPainel extends Error {
  public readonly codigo: string;
  public readonly statusHttp: number;

  constructor(codigo: string, statusHttp: number, mensagem: string) {
    super(mensagem);
    this.name = "ErroDominioPainel";
    this.codigo = codigo;
    this.statusHttp = statusHttp;
  }
}

export interface EstadoOrquestradorClimaPainel {
  ultima_atualizacao_por_fonte: Record<string, string>;
  ultimo_quadro_pardig_utc?: string | null;
  saude_fontes: Record<
    string,
    { status: "ok" | "parcial" | "falha"; verificado_em: string; detalhe?: string }
  >;
  cache_estado_tempo_real: {
    mes_cota_bigquery_utc?: string;
    bytes_cobrados_bigquery_mes?: number;
    ultimo_init_weathernext_utc?: string;
  };
  atualizado_em: string | null;
}

export interface InterfaceClienteSupabasePainel {
  validarJwtUsuario(tokenBearer: string): Promise<UsuarioAutenticadoSupabase | null>;
  resolverSessaoPainel(entrada: {
    userId: string;
    email: string | null;
    emailConfirmado: boolean;
  }): Promise<ResultadoResolverSessaoDb>;
  listarContasEAuditoria(): Promise<RespostaListarContasPainel>;
  salvarContaPainel(
    atorUserId: string,
    req: RequisicaoSalvarContaPainel,
  ): Promise<ContaPainel>;
  revogarContaPainel(
    atorUserId: string,
    contaId: string,
  ): Promise<RespostaRevogarContaPainel>;
  obterSnapshotSaudeBanco(): Promise<EstadoBancoSupabase>;
  obterEstadoOrquestradorClima(): Promise<EstadoOrquestradorClimaPainel | null>;
}

export const TIMEOUT_SUPABASE_PAINEL_MS = 8_000;

export interface OpcoesClienteSupabasePainelHttp {
  urlSupabase?: string;
  chavePublicavel: string;
  chaveSecreta: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

interface LinhaPapelDb {
  id: string;
  email_normalizado: string;
  user_id: string | null;
  papel: "admin" | "dev" | "autor_croqui";
  ativo: boolean;
  protegido: boolean;
  criado_em: string;
  atualizado_em: string;
}

interface LinhaAutorCroquiDb {
  conta_id: string;
  croqui_id: string;
}

function traduzirErroRpcPostgres(textoErro: string, statusHttp: number): Error {
  if (textoErro.includes("ADMIN_PROTEGIDO")) {
    return new ErroDominioPainel(
      "ADMIN_PROTEGIDO",
      409,
      "Operação bloqueada: administrador protegido não pode ser removido, desativado ou rebaixado.",
    );
  }
  if (textoErro.includes("ULTIMO_ADMIN_ATIVO")) {
    return new ErroDominioPainel(
      "ULTIMO_ADMIN_ATIVO",
      409,
      "Operação bloqueada: deve permanecer ao menos um administrador ativo vinculado.",
    );
  }
  if (
    textoErro.includes("USUARIO_JA_POSSUI_CONTA_ATIVA") ||
    textoErro.includes("idx_papeis_painel_user_id_ativo")
  ) {
    return new ErroDominioPainel(
      "USUARIO_JA_POSSUI_CONTA_ATIVA",
      409,
      "O usuário vinculado já possui outra conta ativa no Painel Aresta.",
    );
  }
  if (textoErro.includes("CONTA_NAO_ENCONTRADA")) {
    return new ErroDominioPainel(
      "CONTA_NAO_ENCONTRADA",
      404,
      "Conta do painel não encontrada.",
    );
  }
  if (textoErro.includes("EMAIL_INVALIDO") || textoErro.includes("PAPEL_INVALIDO")) {
    return new ErroDominioPainel(
      "PAYLOAD_INVALIDO",
      400,
      "Dados da conta inválidos.",
    );
  }
  return new Error(`Falha na RPC do Supabase (HTTP ${statusHttp}): ${textoErro}`);
}

/**
 * Implementação HTTP de produção usando chaves modernas do Supabase (`sb_publishable_*` e `sb_secret_*`)
 * com `AbortSignal.timeout` em 100% das chamadas.
 */
export class ClienteSupabasePainelHttp implements InterfaceClienteSupabasePainel {
  private readonly urlBase: string;
  private readonly chavePublicavel: string;
  private readonly chaveSecreta: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(opcoes: OpcoesClienteSupabasePainelHttp) {
    this.urlBase = removerBarrasFinais(
      opcoes.urlSupabase?.trim() || URL_SUPABASE_CANONICA,
    );
    this.chavePublicavel = opcoes.chavePublicavel.trim();
    this.chaveSecreta = opcoes.chaveSecreta.trim();
    this.fetchFn = opcoes.fetchFn ?? fetch;
    this.timeoutMs = opcoes.timeoutMs ?? TIMEOUT_SUPABASE_PAINEL_MS;
  }

  public async validarJwtUsuario(
    tokenBearer: string,
  ): Promise<UsuarioAutenticadoSupabase | null> {
    const resp = await this.fetchFn(`${this.urlBase}/auth/v1/user`, {
      method: "GET",
      headers: {
        apikey: this.chavePublicavel,
        Authorization: `Bearer ${tokenBearer}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (resp.status >= 500) {
      await resp.body?.cancel();
      throw new Error(
        `Supabase Auth indisponível ao validar sessão (HTTP ${resp.status}).`,
      );
    }
    if (!resp.ok) {
      await resp.body?.cancel();
      return null;
    }

    const corpo = (await resp.json()) as {
      id?: unknown;
      email?: unknown;
      email_confirmed_at?: unknown;
    };
    const userId = typeof corpo.id === "string" ? corpo.id.trim() : "";
    if (!userId) {
      return null;
    }
    return {
      userId,
      email: typeof corpo.email === "string" ? corpo.email : null,
      emailConfirmado:
        typeof corpo.email_confirmed_at === "string" &&
        corpo.email_confirmed_at.trim().length > 0,
    };
  }

  public resolverSessaoPainel(entrada: {
    userId: string;
    email: string | null;
    emailConfirmado: boolean;
  }): Promise<ResultadoResolverSessaoDb> {
    return this.executarRpc<ResultadoResolverSessaoDb>("resolver_sessao_painel", {
      p_user_id: entrada.userId,
      p_email: entrada.email,
      p_email_confirmado: entrada.emailConfirmado,
    });
  }

  public async listarContasEAuditoria(): Promise<RespostaListarContasPainel> {
    const [papeis, vinculos, auditoria] = await Promise.all([
      this.consultarTabela<LinhaPapelDb[]>(
        "papeis_painel?select=id,email_normalizado,user_id,papel,ativo,protegido,criado_em,atualizado_em&order=email_normalizado.asc",
      ),
      this.consultarTabela<LinhaAutorCroquiDb[]>(
        "autores_croquis_painel?select=conta_id,croqui_id&order=croqui_id.asc",
      ),
      this.consultarTabela<RegistroAuditoriaPainel[]>(
        "auditoria_painel_acesso?select=id,ocorrido_em,ator_user_id,alvo_conta_id,alvo_email,acao,detalhes&order=ocorrido_em.desc&limit=100",
      ),
    ]);

    const mapaCroquis = new Map<string, string[]>();
    for (const v of vinculos) {
      const lista = mapaCroquis.get(v.conta_id) ?? [];
      lista.push(v.croqui_id);
      mapaCroquis.set(v.conta_id, lista);
    }

    const contas: ContaPainel[] = papeis.map((p) => ({
      ...p,
      croquis_permitidos: mapaCroquis.get(p.id) ?? [],
    }));

    return {
      contas,
      auditoria_recente: auditoria,
    };
  }

  public salvarContaPainel(
    atorUserId: string,
    req: RequisicaoSalvarContaPainel,
  ): Promise<ContaPainel> {
    return this.executarRpc<ContaPainel>("salvar_conta_painel", {
      p_ator_user_id: atorUserId,
      p_email: req.email,
      p_papel: req.papel,
      p_croquis_permitidos: req.croquis_permitidos,
      p_ativo: req.ativo ?? true,
    });
  }

  public revogarContaPainel(
    atorUserId: string,
    contaId: string,
  ): Promise<RespostaRevogarContaPainel> {
    return this.executarRpc<RespostaRevogarContaPainel>("revogar_conta_painel", {
      p_ator_user_id: atorUserId,
      p_conta_id: contaId,
    });
  }

  public obterSnapshotSaudeBanco(): Promise<EstadoBancoSupabase> {
    return this.executarRpc<EstadoBancoSupabase>(
      "obter_snapshot_saude_banco_painel",
      {},
    );
  }

  public async obterEstadoOrquestradorClima(): Promise<
    EstadoOrquestradorClimaPainel | null
  > {
    const linhas = await this.consultarTabela<EstadoOrquestradorClimaPainel[]>(
      "estado_orquestrador_clima?chave=eq.principal&select=ultima_atualizacao_por_fonte,ultimo_quadro_pardig_utc,saude_fontes,cache_estado_tempo_real,atualizado_em&limit=1",
    );
    return linhas[0] ?? null;
  }

  private async executarRpc<T>(
    nomeRpc: string,
    payload: Record<string, unknown>,
  ): Promise<T> {
    const resp = await this.fetchFn(`${this.urlBase}/rest/v1/rpc/${nomeRpc}`, {
      method: "POST",
      headers: {
        apikey: this.chaveSecreta,
        Authorization: `Bearer ${this.chaveSecreta}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!resp.ok) {
      const textoErro = await resp.text();
      throw traduzirErroRpcPostgres(textoErro, resp.status);
    }
    return (await resp.json()) as T;
  }

  private async consultarTabela<T>(caminhoComQuery: string): Promise<T> {
    const resp = await this.fetchFn(`${this.urlBase}/rest/v1/${caminhoComQuery}`, {
      method: "GET",
      headers: {
        apikey: this.chaveSecreta,
        Authorization: `Bearer ${this.chaveSecreta}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!resp.ok) {
      const textoErro = await resp.text();
      throw new Error(
        `Falha ao consultar tabela no Supabase (HTTP ${resp.status}): ${textoErro}`,
      );
    }
    return (await resp.json()) as T;
  }
}
