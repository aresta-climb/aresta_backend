// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Contrato e biblioteca Fake determinística do cliente Supabase do `aresta-painel-api`
 * (Auth `/auth/v1/user`, RPCs RBAC auditáveis e snapshot de saúde do banco).
 */

import type {
  ContaPainel,
  EstadoBancoSupabase,
  RegistroAuditoriaPainel,
  RequisicaoSalvarContaPainel,
  RespostaListarContasPainel,
  RespostaRevogarContaPainel,
} from "../../../aresta_api/openapi/generated/ts/painel.ts";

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

interface RegistroContaInterno extends ContaPainel {
  jaVinculado: boolean;
}

/**
 * Implementação Fake em memória fiel ao contrato SQL/RLS/RPC da migração
 * `20261226010000_tabelas_rbac_painel.sql`.
 */
export class ClienteSupabasePainelFake implements InterfaceClienteSupabasePainel {
  private readonly usuariosPorJwt = new Map<string, UsuarioAutenticadoSupabase>();
  private readonly contasPorId = new Map<string, RegistroContaInterno>();
  private readonly usuariosEmCarencia = new Set<string>();
  private readonly auditoria: RegistroAuditoriaPainel[] = [];
  private sequenciaId = 1;
  public snapshotBanco: EstadoBancoSupabase = {
    tamanho_banco_bytes: 52_428_800,
    maior_id_http_response: 100,
    maior_runid_cron: 42,
    falhas_http: [],
    falhas_cron: [],
    coletado_em: "2026-12-26T00:00:00Z",
  };
  public erroForcadoSnapshot: string | null = null;
  public erroForcadoAuth: string | null = null;
  public erroForcadoEstadoClima: string | null = null;
  public estadoOrquestradorClima: EstadoOrquestradorClimaPainel | null = {
    ultima_atualizacao_por_fonte: {},
    saude_fontes: {},
    cache_estado_tempo_real: {},
    atualizado_em: "2026-12-26T00:00:00Z",
  };

  public registrarUsuarioAuth(tokenJwt: string, usuario: UsuarioAutenticadoSupabase): void {
    this.usuariosPorJwt.set(tokenJwt, usuario);
  }

  public marcarUsuarioEmCarenciaExclusao(userId: string, emCarencia: boolean): void {
    if (emCarencia) {
      this.usuariosEmCarencia.add(userId);
    } else {
      this.usuariosEmCarencia.delete(userId);
    }
  }

  /** Simula exclusão de `auth.users` acionando `ON DELETE SET NULL` + trigger anti-takeover. */
  public simularExclusaoUsuarioAuth(userId: string): void {
    for (const conta of this.contasPorId.values()) {
      if (conta.user_id === userId) {
        conta.user_id = null;
        conta.ativo = false;
        conta.jaVinculado = true;
        conta.atualizado_em = new Date().toISOString();
      }
    }
  }

  public validarJwtUsuario(
    tokenBearer: string,
  ): Promise<UsuarioAutenticadoSupabase | null> {
    if (this.erroForcadoAuth) {
      return Promise.reject(new Error(this.erroForcadoAuth));
    }
    return Promise.resolve(this.usuariosPorJwt.get(tokenBearer) ?? null);
  }

  public resolverSessaoPainel(entrada: {
    userId: string;
    email: string | null;
    emailConfirmado: boolean;
  }): Promise<ResultadoResolverSessaoDb> {
    if (this.usuariosEmCarencia.has(entrada.userId)) {
      return Promise.resolve({
        encontrado: false,
        autorizado: false,
        conta_id: null,
        email_normalizado: null,
        papel: null,
        croquis_permitidos: [],
      });
    }

    let conta = [...this.contasPorId.values()].find(
      (c) => c.user_id === entrada.userId && c.ativo,
    );

    const emailNorm = (entrada.email ?? "").trim().toLowerCase();
    if (!conta && entrada.emailConfirmado && emailNorm.length > 0) {
      const preCadastro = [...this.contasPorId.values()].find(
        (c) =>
          c.email_normalizado === emailNorm &&
          c.ativo &&
          c.user_id === null &&
          !c.jaVinculado,
      );
      if (preCadastro) {
        preCadastro.user_id = entrada.userId;
        preCadastro.jaVinculado = true;
        preCadastro.atualizado_em = new Date().toISOString();
        this.registrarAuditoria(
          entrada.userId,
          preCadastro.id,
          preCadastro.email_normalizado,
          "USER_ID_VINCULADO_PRIMEIRO_LOGIN",
          { papel: preCadastro.papel },
        );
        conta = preCadastro;
      }
    }

    if (!conta) {
      return Promise.resolve({
        encontrado: false,
        autorizado: false,
        conta_id: null,
        email_normalizado: null,
        papel: null,
        croquis_permitidos: [],
      });
    }

    return Promise.resolve({
      encontrado: true,
      autorizado: true,
      conta_id: conta.id,
      email_normalizado: conta.email_normalizado,
      papel: conta.papel,
      croquis_permitidos: [...conta.croquis_permitidos],
    });
  }

  public listarContasEAuditoria(): Promise<RespostaListarContasPainel> {
    const contas: ContaPainel[] = [...this.contasPorId.values()]
      .sort((a, b) => a.email_normalizado.localeCompare(b.email_normalizado))
      .map(({ jaVinculado: _ignorar, ...restante }) => ({
        ...restante,
        croquis_permitidos: [...restante.croquis_permitidos],
      }));
    return Promise.resolve({
      contas,
      auditoria_recente: [...this.auditoria].reverse().slice(0, 100),
    });
  }

  public salvarContaPainel(
    atorUserId: string,
    req: RequisicaoSalvarContaPainel,
  ): Promise<ContaPainel> {
    const emailNorm = req.email.trim().toLowerCase();
    if (
      !emailNorm ||
      !emailNorm.includes("@") ||
      emailNorm.startsWith("@") ||
      emailNorm.endsWith("@")
    ) {
      return Promise.reject(
        new ErroDominioPainel("EMAIL_INVALIDO", 400, "E-mail inválido."),
      );
    }

    const ativo = req.ativo ?? true;
    const croquis = req.papel === "autor_croqui" && ativo
      ? Array.from(
        new Set(
          req.croquis_permitidos.map((c) => c.trim()).filter((c) => c.length > 0),
        ),
      ).sort()
      : [];

    const existente = [...this.contasPorId.values()].find(
      (c) => c.email_normalizado === emailNorm,
    );
    const agoraIso = new Date().toISOString();

    if (existente) {
      if (
        existente.papel === "admin" &&
        existente.ativo &&
        existente.user_id !== null &&
        (req.papel !== "admin" || !ativo)
      ) {
        const adminsVinculadosRestantes = [...this.contasPorId.values()].filter(
          (c) =>
            c.papel === "admin" &&
            c.ativo &&
            c.user_id !== null &&
            c.id !== existente.id,
        ).length;
        if (adminsVinculadosRestantes < 1) {
          return Promise.reject(
            new ErroDominioPainel(
              "ULTIMO_ADMIN_ATIVO",
              409,
              "Não é permitido remover ou rebaixar o último administrador ativo vinculado.",
            ),
          );
        }
      }

      if (ativo && existente.user_id !== null) {
        const conflitoUsuarioAtivo = [...this.contasPorId.values()].some(
          (c) => c.user_id === existente.user_id && c.ativo && c.id !== existente.id,
        );
        if (conflitoUsuarioAtivo) {
          return Promise.reject(
            new ErroDominioPainel(
              "USUARIO_JA_POSSUI_CONTA_ATIVA",
              409,
              "O usuário vinculado já possui outra conta ativa no Painel Aresta.",
            ),
          );
        }
      }

      const acao: RegistroAuditoriaPainel["acao"] = !ativo && existente.ativo
        ? "ACESSO_REVOGADO"
        : existente.papel !== req.papel || existente.ativo !== ativo
        ? "PAPEL_ALTERADO"
        : "VINCULOS_CROQUIS_ATUALIZADOS";

      existente.papel = req.papel;
      existente.ativo = ativo;
      if (existente.user_id === null && ativo) {
        existente.jaVinculado = false;
      }
      existente.croquis_permitidos = croquis;
      existente.atualizado_em = agoraIso;

      this.registrarAuditoria(atorUserId, existente.id, emailNorm, acao, {
        papel: existente.papel,
        ativo: existente.ativo,
        croquis_permitidos: croquis,
      });

      const { jaVinculado: _ignorar, ...copia } = existente;
      return Promise.resolve({ ...copia, croquis_permitidos: [...croquis] });
    }

    const nova: RegistroContaInterno = {
      id: `00000000-0000-4000-8000-${String(this.sequenciaId++).padStart(12, "0")}`,
      email_normalizado: emailNorm,
      user_id: null,
      jaVinculado: false,
      papel: req.papel,
      ativo,
      croquis_permitidos: croquis,
      criado_em: agoraIso,
      atualizado_em: agoraIso,
    };
    this.contasPorId.set(nova.id, nova);
    this.registrarAuditoria(atorUserId, nova.id, emailNorm, "CONTA_CRIADA", {
      papel: nova.papel,
      ativo: nova.ativo,
      croquis_permitidos: croquis,
    });

    const { jaVinculado: _ignorar, ...copia } = nova;
    return Promise.resolve({ ...copia, croquis_permitidos: [...croquis] });
  }

  public revogarContaPainel(
    atorUserId: string,
    contaId: string,
  ): Promise<RespostaRevogarContaPainel> {
    const conta = this.contasPorId.get(contaId);
    if (!conta) {
      return Promise.reject(
        new ErroDominioPainel("CONTA_NAO_ENCONTRADA", 404, "Conta não encontrada."),
      );
    }

    if (conta.papel === "admin" && conta.ativo && conta.user_id !== null) {
      const adminsVinculadosRestantes = [...this.contasPorId.values()].filter(
        (c) =>
          c.papel === "admin" &&
          c.ativo &&
          c.user_id !== null &&
          c.id !== conta.id,
      ).length;
      if (adminsVinculadosRestantes < 1) {
        return Promise.reject(
          new ErroDominioPainel(
            "ULTIMO_ADMIN_ATIVO",
            409,
            "Não é permitido revogar o último administrador ativo vinculado.",
          ),
        );
      }
    }

    const agoraIso = new Date().toISOString();
    conta.ativo = false;
    conta.croquis_permitidos = [];
    conta.atualizado_em = agoraIso;

    this.registrarAuditoria(
      atorUserId,
      conta.id,
      conta.email_normalizado,
      "ACESSO_REVOGADO",
      { papel_anterior: conta.papel },
    );

    return Promise.resolve({
      conta_id: conta.id,
      revogada: true,
      atualizado_em: agoraIso,
    });
  }

  public obterSnapshotSaudeBanco(): Promise<EstadoBancoSupabase> {
    if (this.erroForcadoSnapshot) {
      return Promise.reject(new Error(this.erroForcadoSnapshot));
    }
    return Promise.resolve(structuredClone(this.snapshotBanco));
  }

  public obterEstadoOrquestradorClima(): Promise<EstadoOrquestradorClimaPainel | null> {
    if (this.erroForcadoEstadoClima) {
      return Promise.reject(new Error(this.erroForcadoEstadoClima));
    }
    return Promise.resolve(
      this.estadoOrquestradorClima
        ? structuredClone(this.estadoOrquestradorClima)
        : null,
    );
  }

  private registrarAuditoria(
    atorUserId: string | null,
    alvoContaId: string | null,
    alvoEmail: string,
    acao: RegistroAuditoriaPainel["acao"],
    detalhes: Record<string, unknown>,
  ): void {
    this.auditoria.push({
      id: `aud-${this.sequenciaId++}`,
      ocorrido_em: new Date().toISOString(),
      ator_user_id: atorUserId,
      alvo_conta_id: alvoContaId,
      alvo_email: alvoEmail,
      acao,
      detalhes,
    });
  }
}
