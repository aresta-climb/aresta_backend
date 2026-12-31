// SPDX-License-Identifier: MPL-2.0
// Copyright (C) 2026 Aresta Contributors

import type {
  AcaoIssueSentryGithub,
  AcaoNtfy,
  ComentarioIssueGithubRegistrado,
  InterfaceClienteDiscord,
  InterfaceClienteGithubApp,
  InterfaceClienteNtfy,
  InterfaceClienteResend,
  InterfaceClienteSentry,
  InterfaceClienteWaha,
  InterfaceFilaRetentativas,
  ItemFilaRetentativa,
  OpcoesAtualizarStatusSentry,
  OpcoesCriarIssueGithub,
  OpcoesDispararWorkflowGithub,
  OpcoesEnvioDiscord,
  OpcoesEnvioNtfy,
  OpcoesEnvioResend,
  OpcoesEnvioWaha,
  OpcoesFecharIssuesOperacionais,
  OpcoesListarIssuesAbertasSentry,
  OpcoesObterEventoRecenteSentry,
  OpcoesObterStatusWorkflowGithub,
  OpcoesObterStepsWorkflowGithub,
  OpcoesRegistrarOuPromoverIssueSentry,
  OpcoesSincronizarEstadoIssueGithub,
  ResultadoAtualizarStatusSentry,
  ResultadoCriarIssueGithub,
  ResultadoDispararWorkflowGithub,
  ResultadoEnvioDiscord,
  ResultadoEnvioNtfy,
  ResultadoEnvioResend,
  ResultadoEnvioWaha,
  ResultadoFecharIssuesOperacionais,
  ResultadoListarIssuesAbertasSentry,
  ResultadoObterEventoRecenteSentry,
  ResultadoObterStatusWorkflowGithub,
  ResultadoObterStepsWorkflowGithub,
  ResultadoRegistrarOuPromoverIssueSentry,
  ResultadoSincronizarEstadoIssueGithub,
  ResumoExecucaoWorkflowGithub,
} from "../src/tipos.ts";
export type {
  AcaoIssueSentryGithub,
  AcaoNtfy,
  ComentarioIssueGithubRegistrado,
  InterfaceClienteDiscord,
  InterfaceClienteGithubApp,
  InterfaceClienteNtfy,
  InterfaceClienteResend,
  InterfaceClienteSentry,
  InterfaceClienteWaha,
  InterfaceFilaRetentativas,
  ItemFilaRetentativa,
  OpcoesAtualizarStatusSentry,
  OpcoesCriarIssueGithub,
  OpcoesDispararWorkflowGithub,
  OpcoesEnvioDiscord,
  OpcoesEnvioNtfy,
  OpcoesEnvioResend,
  OpcoesEnvioWaha,
  OpcoesFecharIssuesOperacionais,
  OpcoesListarIssuesAbertasSentry,
  OpcoesObterEventoRecenteSentry,
  OpcoesObterStepsWorkflowGithub,
  OpcoesRegistrarOuPromoverIssueSentry,
  OpcoesSincronizarEstadoIssueGithub,
  ResultadoAtualizarStatusSentry,
  ResultadoCriarIssueGithub,
  ResultadoDispararWorkflowGithub,
  ResultadoEnvioDiscord,
  ResultadoEnvioNtfy,
  ResultadoEnvioResend,
  ResultadoEnvioWaha,
  ResultadoFecharIssuesOperacionais,
  ResultadoListarIssuesAbertasSentry,
  ResultadoObterEventoRecenteSentry,
  ResultadoObterStepsWorkflowGithub,
  ResultadoRegistrarOuPromoverIssueSentry,
  ResultadoSincronizarEstadoIssueGithub,
};
import {
  avaliarPromocaoMonotonicaIssue,
} from "../src/classificador_ambiente_sentry.ts";
import {
  selecionarIssueCanonicaElegivel,
} from "../src/coordenador_alertas_do.ts";

/**
 * Implementação Fake determinística em memória do cliente WAHA para testes comportamentais.
 */
export class ClienteWahaFake implements InterfaceClienteWaha {
  public readonly mensagensEnviadas: Array<
    OpcoesEnvioWaha & { sessao: string }
  > = [];
  public deveFalhar = false;
  public statusFalha = 502;
  public mensagemFalha = "Gateway WAHA indisponível ou sessão desconectada";

  async enviarMensagemGrupo(opcoes: OpcoesEnvioWaha): Promise<ResultadoEnvioWaha> {
    if (this.deveFalhar) {
      return {
        sucesso: false,
        statusHttp: this.statusFalha,
        erro: this.mensagemFalha,
      };
    }

    this.mensagensEnviadas.push({
      urlBase: opcoes.urlBase,
      chaveApi: opcoes.chaveApi,
      chatId: opcoes.chatId,
      texto: opcoes.texto,
      sessao: opcoes.sessao || "default",
      ...(opcoes.cfAccessClientId ? { cfAccessClientId: opcoes.cfAccessClientId } : {}),
      ...(opcoes.cfAccessClientSecret
        ? { cfAccessClientSecret: opcoes.cfAccessClientSecret }
        : {}),
    });

    return {
      sucesso: true,
      statusHttp: 201,
    };
  }

  limpar(): void {
    this.mensagensEnviadas.length = 0;
    this.deveFalhar = false;
    this.statusFalha = 502;
    this.mensagemFalha = "Gateway WAHA indisponível ou sessão desconectada";
  }
}

/**
 * Implementação Fake determinística em memória do cliente Resend para testes comportamentais.
 */
export class ClienteResendFake implements InterfaceClienteResend {
  public readonly emailsEnviados: OpcoesEnvioResend[] = [];
  public deveFalhar = false;
  public statusFalha = 500;

  async enviarEmailFallback(opcoes: OpcoesEnvioResend): Promise<ResultadoEnvioResend> {
    if (this.deveFalhar) {
      return {
        sucesso: false,
        statusHttp: this.statusFalha,
      };
    }

    this.emailsEnviados.push({ ...opcoes });

    return {
      sucesso: true,
      statusHttp: 200,
      idEmail: `email-fake-${this.emailsEnviados.length}`,
    };
  }

  limpar(): void {
    this.emailsEnviados.length = 0;
    this.deveFalhar = false;
    this.statusFalha = 500;
  }
}

/**
 * Implementação Fake determinística em memória do cliente Discord para testes comportamentais.
 */
export class ClienteDiscordFake implements InterfaceClienteDiscord {
  public readonly mensagensEnviadas: OpcoesEnvioDiscord[] = [];
  public deveFalhar = false;
  public statusFalha = 500;
  public mensagemFalha = "Falha ao enviar webhook ao Discord";

  async enviarMensagemWebhook(opcoes: OpcoesEnvioDiscord): Promise<ResultadoEnvioDiscord> {
    if (this.deveFalhar) {
      return {
        sucesso: false,
        statusHttp: this.statusFalha,
        erro: this.mensagemFalha,
      };
    }

    this.mensagensEnviadas.push({ ...opcoes });

    return {
      sucesso: true,
      statusHttp: 200,
      urlMensagem: `https://discord.com/channels/1000/2000/${3000 + this.mensagensEnviadas.length}`,
    };
  }

  limpar(): void {
    this.mensagensEnviadas.length = 0;
    this.deveFalhar = false;
    this.statusFalha = 500;
    this.mensagemFalha = "Falha ao enviar webhook ao Discord";
  }
}

interface IssueSimuladaMemoria extends OpcoesCriarIssueGithub {
  estado: "open" | "closed";
  motivoFechamento?: "completed" | "not_planned" | "duplicate" | null;
  atualizadaEmMs: number;
}

/**
 * Implementação Fake determinística em memória do cliente GitHub App para testes comportamentais.
 */
export class ClienteGithubAppFake implements InterfaceClienteGithubApp {
  public readonly issuesCriadas: IssueSimuladaMemoria[] = [];
  public readonly comentariosAdicionados: ComentarioIssueGithubRegistrado[] = [];
  public readonly sincronizacoesEstado: OpcoesSincronizarEstadoIssueGithub[] = [];
  public readonly consultasStepsWorkflow: OpcoesObterStepsWorkflowGithub[] = [];
  public readonly consultasStatusWorkflow: OpcoesObterStatusWorkflowGithub[] = [];
  public readonly disparosWorkflow: OpcoesDispararWorkflowGithub[] = [];
  public readonly paletasSincronizadasPorRepo = new Set<string>();
  public readonly consultasIssuesAbertasSentry: OpcoesListarIssuesAbertasSentry[] = [];
  private readonly agoraMsFn: () => number;
  private readonly stepsFalhosPorRunId = new Map<string, string[]>();
  private readonly statusWorkflowPorChave = new Map<
    string,
    { estadoWorkflow: string; execucoesRecentes: ResumoExecucaoWorkflowGithub[] }
  >();
  private readonly resultadosSincronizacaoPorSentryId = new Map<
    string,
    { issuesEncontradas: number; issuesAtualizadas: number }
  >();
  public deveFalhar = false;
  public statusFalha = 503;
  public mensagemFalha = "API do GitHub indisponível";
  private falhaStepsWorkflowRun: { erro: string; statusHttp: number } | null = null;
  private falhaStatusWorkflow: { erro: string; statusHttp: number } | null = null;
  private falhaDisparoWorkflow: { erro: string; statusHttp: number } | null = null;

  constructor(agoraMsFn: () => number = () => Date.now()) {
    this.agoraMsFn = agoraMsFn;
  }

  definirStepsFalhosWorkflowRun(runId: number | string, nomesSteps: string[]): void {
    this.stepsFalhosPorRunId.set(String(runId), [...nomesSteps]);
  }

  definirFalhaStepsWorkflowRun(erro: string | null, statusHttp = 503): void {
    this.falhaStepsWorkflowRun = erro === null ? null : { erro, statusHttp };
  }

  definirStatusWorkflowRecorrente(
    repositorio: string,
    arquivoWorkflow: string,
    estadoWorkflow: string,
    execucoesRecentes: ResumoExecucaoWorkflowGithub[],
  ): void {
    this.statusWorkflowPorChave.set(`${repositorio}:${arquivoWorkflow}`, {
      estadoWorkflow,
      execucoesRecentes: execucoesRecentes.map((e) => ({ ...e })),
    });
  }

  definirFalhaStatusWorkflowRecorrente(erro: string | null, statusHttp = 503): void {
    this.falhaStatusWorkflow = erro === null ? null : { erro, statusHttp };
  }

  definirFalhaDisparoWorkflow(erro: string | null, statusHttp = 503): void {
    this.falhaDisparoWorkflow = erro === null ? null : { erro, statusHttp };
  }

  definirResultadoSincronizacaoPorIdSentry(
    idIssueSentry: string,
    resultado: { issuesEncontradas: number; issuesAtualizadas: number },
  ): void {
    this.resultadosSincronizacaoPorSentryId.set(String(idIssueSentry), { ...resultado });
  }

  async criarIssueEmergencia(opcoes: OpcoesCriarIssueGithub): Promise<ResultadoCriarIssueGithub> {
    if (this.deveFalhar) {
      return {
        sucesso: false,
        statusHttp: this.statusFalha,
        erro: this.mensagemFalha,
      };
    }

    const indiceExistente = this.issuesCriadas.findIndex(
      (issue) =>
        issue.estado === "open" &&
        issue.repositorio === opcoes.repositorio &&
        issue.titulo === opcoes.titulo,
    );
    if (indiceExistente !== -1) {
      const numeroIssueExistente = indiceExistente + 1;
      this.comentariosAdicionados.push({
        repositorio: opcoes.repositorio,
        numeroIssue: numeroIssueExistente,
        corpo: `### 🔄 Nova Ocorrência Detectada\n\n${opcoes.corpo}`,
      });
      return {
        sucesso: true,
        statusHttp: 201,
        numeroIssue: numeroIssueExistente,
        urlIssue: `https://github.com/${opcoes.repositorio}/issues/${numeroIssueExistente}`,
        comentarioAdicionado: true,
      };
    }

    this.issuesCriadas.push({
      ...opcoes,
      labels: [...opcoes.labels],
      estado: "open",
      atualizadaEmMs: this.agoraMsFn(),
    });
    const numeroIssue = this.issuesCriadas.length;

    return {
      sucesso: true,
      statusHttp: 201,
      numeroIssue,
      urlIssue: `https://github.com/${opcoes.repositorio}/issues/${numeroIssue}`,
      comentarioAdicionado: false,
    };
  }

  async registrarOuPromoverIssueSentry(
    opcoes: OpcoesRegistrarOuPromoverIssueSentry,
  ): Promise<ResultadoRegistrarOuPromoverIssueSentry> {
    if (this.deveFalhar) {
      return {
        sucesso: false,
        statusHttp: this.statusFalha,
        erro: this.mensagemFalha,
      };
    }

    const cls = opcoes.classificacao;
    this.paletasSincronizadasPorRepo.add(cls.repositorio);

    const marcadorSentry = cls.idIssueSentry ? `issues/${cls.idIssueSentry}` : "";
    const chaveCoordenador = cls.idIssueSentry
      ? `sentry:${cls.repositorio}:${cls.idIssueSentry}`
      : "";
    const registroSql = chaveCoordenador && opcoes.repositorioIssuesCoordenador
      ? opcoes.repositorioIssuesCoordenador.obter(chaveCoordenador)
      : null;

    const candidatas = this.issuesCriadas
      .map((item, idx) => ({
        item,
        number: idx + 1,
        state: item.estado,
        state_reason: item.motivoFechamento ?? null,
      }))
      .filter(({ item }) =>
        marcadorSentry
          ? item.repositorio === cls.repositorio && item.corpo.includes(marcadorSentry)
          : item.repositorio === cls.repositorio && item.titulo === cls.tituloIssue
      );

    const escolhida = selecionarIssueCanonicaElegivel(candidatas, registroSql?.numeroIssue);
    const indiceExistente = escolhida ? escolhida.number - 1 : -1;

    if (indiceExistente === -1) {
      const agoraCriacaoMs = this.agoraMsFn();
      this.issuesCriadas.push({
        clientId: opcoes.clientId,
        privateKey: opcoes.privateKey,
        installationId: opcoes.installationId,
        repositorio: cls.repositorio,
        titulo: cls.tituloIssue,
        corpo: cls.corpoIssueMarkdown,
        labels: [...cls.labels],
        estado: "open",
        motivoFechamento: null,
        atualizadaEmMs: agoraCriacaoMs,
      });
      const numeroIssue = this.issuesCriadas.length;
      const urlIssue = `https://github.com/${cls.repositorio}/issues/${numeroIssue}`;
      if (chaveCoordenador && opcoes.repositorioIssuesCoordenador) {
        const reg = {
          repositorio: cls.repositorio,
          numeroIssue,
          urlIssue,
          atualizadaEmMs: agoraCriacaoMs,
        };
        opcoes.repositorioIssuesCoordenador.salvar({ chave: chaveCoordenador, ...reg });
        opcoes.repositorioIssuesCoordenador.salvar({ chave: `sentry:${cls.idIssueSentry}`, ...reg });
      }
      return {
        sucesso: true,
        statusHttp: 201,
        numeroIssue,
        urlIssue,
        acaoRealizada: "criada",
        houvePromocao: false,
        tituloFinal: cls.tituloIssue,
        labelsFinais: [...cls.labels],
        canalAlertaEfetivo: cls.canalDestino,
        prioridadeNtfyEfetiva: cls.prioridadeNtfy,
      };
    }

    const existente = this.issuesCriadas[indiceExistente];
    const numeroIssue = indiceExistente + 1;
    const urlIssueExistente = `https://github.com/${cls.repositorio}/issues/${numeroIssue}`;
    const estavaFechada = existente.estado === "closed";
    const avaliacao = avaliarPromocaoMonotonicaIssue(
      { tituloAtual: existente.titulo, labelsAtuais: existente.labels },
      cls,
    );

    const agoraMs = this.agoraMsFn();
    if (chaveCoordenador && opcoes.repositorioIssuesCoordenador) {
      const regExistente = {
        repositorio: cls.repositorio,
        numeroIssue,
        urlIssue: urlIssueExistente,
        atualizadaEmMs: existente.atualizadaEmMs,
      };
      opcoes.repositorioIssuesCoordenador.salvar({ chave: chaveCoordenador, ...regExistente });
      opcoes.repositorioIssuesCoordenador.salvar({
        chave: `sentry:${cls.idIssueSentry}`,
        ...regExistente,
      });
    }
    if (
      !estavaFechada &&
      !avaliacao.houvePromocao &&
      opcoes.janelaSupressaoDuplicataMs &&
      opcoes.janelaSupressaoDuplicataMs > 0 &&
      (agoraMs - existente.atualizadaEmMs) <= opcoes.janelaSupressaoDuplicataMs
    ) {
      return {
        sucesso: true,
        statusHttp: 200,
        numeroIssue,
        urlIssue: urlIssueExistente,
        acaoRealizada: "ignorada_duplicata_recente",
        houvePromocao: false,
        tituloFinal: avaliacao.tituloFinal,
        labelsFinais: [...avaliacao.labelsFinais],
        canalAlertaEfetivo: avaliacao.canalAlertaEfetivo,
        prioridadeNtfyEfetiva: avaliacao.prioridadeNtfyEfetiva,
      };
    }

    existente.titulo = avaliacao.tituloFinal;
    existente.labels = [...avaliacao.labelsFinais];
    existente.estado = "open";
    existente.motivoFechamento = null;
    existente.atualizadaEmMs = agoraMs;
    if (chaveCoordenador && opcoes.repositorioIssuesCoordenador) {
      const regAtualizado = {
        repositorio: cls.repositorio,
        numeroIssue,
        urlIssue: urlIssueExistente,
        atualizadaEmMs: agoraMs,
      };
      opcoes.repositorioIssuesCoordenador.salvar({ chave: chaveCoordenador, ...regAtualizado });
      opcoes.repositorioIssuesCoordenador.salvar({
        chave: `sentry:${cls.idIssueSentry}`,
        ...regAtualizado,
      });
    }

    this.comentariosAdicionados.push({
      repositorio: cls.repositorio,
      numeroIssue,
      corpo: avaliacao.comentarioMarkdown,
    });

    const acaoRealizada: AcaoIssueSentryGithub = estavaFechada
      ? (avaliacao.houvePromocao ? "reaberta_e_promovida" : "reaberta_mantida")
      : (avaliacao.houvePromocao ? "promovida_aberta" : "comentada_aberta");

    return {
      sucesso: true,
      statusHttp: 200,
      numeroIssue,
      urlIssue: `https://github.com/${cls.repositorio}/issues/${numeroIssue}`,
      acaoRealizada,
      houvePromocao: avaliacao.houvePromocao,
      tituloFinal: avaliacao.tituloFinal,
      labelsFinais: [...avaliacao.labelsFinais],
      canalAlertaEfetivo: avaliacao.canalAlertaEfetivo,
      prioridadeNtfyEfetiva: avaliacao.prioridadeNtfyEfetiva,
    };
  }

  async sincronizarEstadoIssuePorIdSentry(
    opcoes: OpcoesSincronizarEstadoIssueGithub,
  ): Promise<ResultadoSincronizarEstadoIssueGithub> {
    if (this.deveFalhar) {
      return {
        sucesso: false,
        statusHttp: this.statusFalha,
        issuesAtualizadas: 0,
        issuesEncontradas: 0,
        erro: this.mensagemFalha,
      };
    }

    this.sincronizacoesEstado.push({ ...opcoes });
    const configurado = this.resultadosSincronizacaoPorSentryId.get(
      String(opcoes.idIssueSentry),
    );
    if (configurado) {
      return {
        sucesso: true,
        statusHttp: 200,
        issuesAtualizadas: configurado.issuesAtualizadas,
        issuesEncontradas: configurado.issuesEncontradas,
      };
    }

    const marcador = `issues/${opcoes.idIssueSentry}`;
    const correspondentes = this.issuesCriadas.filter((i) => i.corpo.includes(marcador));
    if (correspondentes.length > 0) {
      let atualizadas = 0;
      for (const item of correspondentes) {
        if (item.estado !== opcoes.novoEstado) {
          item.estado = opcoes.novoEstado;
          atualizadas++;
        }
      }
      return {
        sucesso: true,
        statusHttp: 200,
        issuesAtualizadas: atualizadas,
        issuesEncontradas: correspondentes.length,
      };
    }

    return {
      sucesso: true,
      statusHttp: 200,
      issuesAtualizadas: 0,
      issuesEncontradas: 0,
    };
  }

  async obterStepsFalhosWorkflowRun(
    opcoes: OpcoesObterStepsWorkflowGithub,
  ): Promise<ResultadoObterStepsWorkflowGithub> {
    if (this.deveFalhar) {
      return {
        sucesso: false,
        statusHttp: this.statusFalha,
        nomesStepsFalhos: [],
        erro: this.mensagemFalha,
      };
    }

    if (this.falhaStepsWorkflowRun) {
      return {
        sucesso: false,
        statusHttp: this.falhaStepsWorkflowRun.statusHttp,
        nomesStepsFalhos: [],
        erro: this.falhaStepsWorkflowRun.erro,
      };
    }

    this.consultasStepsWorkflow.push({ ...opcoes });
    const steps = this.stepsFalhosPorRunId.get(String(opcoes.runId)) ?? [];
    return {
      sucesso: true,
      statusHttp: 200,
      nomesStepsFalhos: [...steps],
    };
  }

  async fecharIssuesOperacionaisResolvidas(
    opcoes: OpcoesFecharIssuesOperacionais,
  ): Promise<ResultadoFecharIssuesOperacionais> {
    if (this.deveFalhar) {
      return {
        sucesso: false,
        statusHttp: this.statusFalha,
        issuesFechadas: 0,
        erro: this.mensagemFalha,
      };
    }

    const titulos = new Set(opcoes.titulosAlvo);
    let fechadas = 0;
    this.issuesCriadas.forEach((issue, idx) => {
      if (
        issue.estado === "open" &&
        issue.repositorio === opcoes.repositorio &&
        titulos.has(issue.titulo)
      ) {
        issue.estado = "closed";
        this.comentariosAdicionados.push({
          repositorio: opcoes.repositorio,
          numeroIssue: idx + 1,
          corpo: opcoes.comentarioResolucao,
        });
        fechadas++;
      }
    });

    return {
      sucesso: true,
      statusHttp: 200,
      issuesFechadas: fechadas,
    };
  }

  fecharIssueSimulada(
    numeroIssue: number,
    motivo: "completed" | "not_planned" | "duplicate" | null = "completed",
  ): void {
    const issue = this.issuesCriadas[numeroIssue - 1];
    if (issue) {
      issue.estado = "closed";
      issue.motivoFechamento = motivo;
    }
  }

  async listarIssuesAbertasPorIdSentry(
    opcoes: OpcoesListarIssuesAbertasSentry,
  ): Promise<ResultadoListarIssuesAbertasSentry> {
    this.consultasIssuesAbertasSentry.push({ ...opcoes });
    if (this.deveFalhar) {
      return {
        sucesso: false,
        statusHttp: this.statusFalha,
        numerosIssuesAbertas: [],
        erro: this.mensagemFalha,
      };
    }

    const marcador = `issues/${opcoes.idIssueSentry}`;
    const numeros: number[] = [];
    this.issuesCriadas.forEach((issue, idx) => {
      if (
        issue.estado === "open" &&
        issue.repositorio === opcoes.repositorio &&
        issue.corpo.includes(marcador)
      ) {
        numeros.push(idx + 1);
      }
    });

    return {
      sucesso: true,
      statusHttp: 200,
      numerosIssuesAbertas: numeros,
    };
  }

  async obterStatusWorkflowRecorrente(
    opcoes: OpcoesObterStatusWorkflowGithub,
  ): Promise<ResultadoObterStatusWorkflowGithub> {
    this.consultasStatusWorkflow.push({ ...opcoes });
    if (this.falhaStatusWorkflow) {
      return {
        sucesso: false,
        statusHttp: this.falhaStatusWorkflow.statusHttp,
        execucoesRecentes: [],
        erro: this.falhaStatusWorkflow.erro,
      };
    }
    if (this.deveFalhar) {
      return {
        sucesso: false,
        statusHttp: this.statusFalha,
        execucoesRecentes: [],
        erro: this.mensagemFalha,
      };
    }

    const configurado = this.statusWorkflowPorChave.get(
      `${opcoes.repositorio}:${opcoes.arquivoWorkflow}`,
    );
    const estadoWorkflow = configurado?.estadoWorkflow ?? "active";
    const baseExecucoes = configurado
      ? configurado.execucoesRecentes.map((e) => ({ ...e }))
      : [
          {
            id: 1,
            conclusao: "success",
            evento: opcoes.evento || "schedule",
            criadoEmIso: new Date(this.agoraMsFn() - 3_600_000).toISOString(),
            htmlUrl: `https://github.com/${opcoes.repositorio}/actions/runs/1`,
          },
        ];

    const filtradas = opcoes.evento
      ? baseExecucoes.filter((e) => e.evento === opcoes.evento)
      : baseExecucoes;
    const limitadas = opcoes.limite ? filtradas.slice(0, opcoes.limite) : filtradas;

    return {
      sucesso: true,
      statusHttp: 200,
      estadoWorkflow,
      execucoesRecentes: limitadas,
    };
  }

  async dispararWorkflowDispatch(
    opcoes: OpcoesDispararWorkflowGithub,
  ): Promise<ResultadoDispararWorkflowGithub> {
    this.disparosWorkflow.push({ ...opcoes });
    if (this.falhaDisparoWorkflow) {
      return {
        sucesso: false,
        statusHttp: this.falhaDisparoWorkflow.statusHttp,
        erro: this.falhaDisparoWorkflow.erro,
      };
    }
    if (this.deveFalhar) {
      return {
        sucesso: false,
        statusHttp: this.statusFalha,
        erro: this.mensagemFalha,
      };
    }
    return {
      sucesso: true,
      statusHttp: 204,
    };
  }

  limpar(): void {
    this.issuesCriadas.length = 0;
    this.comentariosAdicionados.length = 0;
    this.sincronizacoesEstado.length = 0;
    this.consultasStepsWorkflow.length = 0;
    this.consultasStatusWorkflow.length = 0;
    this.disparosWorkflow.length = 0;
    this.paletasSincronizadasPorRepo.clear();
    this.consultasIssuesAbertasSentry.length = 0;
    this.stepsFalhosPorRunId.clear();
    this.statusWorkflowPorChave.clear();
    this.resultadosSincronizacaoPorSentryId.clear();
    this.deveFalhar = false;
    this.statusFalha = 503;
    this.mensagemFalha = "API do GitHub indisponível";
    this.falhaStepsWorkflowRun = null;
    this.falhaStatusWorkflow = null;
    this.falhaDisparoWorkflow = null;
  }
}

/**
 * Implementação Fake determinística em memória do cliente Sentry para testes comportamentais.
 */
export class ClienteSentryFake implements InterfaceClienteSentry {
  public readonly atualizacoesStatus: OpcoesAtualizarStatusSentry[] = [];
  public readonly consultasEventoRecente: OpcoesObterEventoRecenteSentry[] = [];
  private readonly eventosPorIssueId = new Map<string, Record<string, any>>();
  public deveFalhar = false;
  public statusFalha = 500;
  public mensagemFalha = "API do Sentry indisponível";

  registrarEventoMaisRecenteIssue(idIssueSentry: string, evento: Record<string, any>): void {
    this.eventosPorIssueId.set(String(idIssueSentry), structuredClone(evento));
  }

  async atualizarStatusIssue(
    opcoes: OpcoesAtualizarStatusSentry,
  ): Promise<ResultadoAtualizarStatusSentry> {
    if (this.deveFalhar) {
      return {
        sucesso: false,
        statusHttp: this.statusFalha,
        erro: this.mensagemFalha,
      };
    }

    this.atualizacoesStatus.push({ ...opcoes });

    return {
      sucesso: true,
      statusHttp: 200,
    };
  }

  async obterEventoMaisRecenteIssue(
    opcoes: OpcoesObterEventoRecenteSentry,
  ): Promise<ResultadoObterEventoRecenteSentry> {
    if (this.deveFalhar) {
      return {
        sucesso: false,
        statusHttp: this.statusFalha,
        erro: this.mensagemFalha,
      };
    }

    this.consultasEventoRecente.push({ ...opcoes });
    const encontrado = this.eventosPorIssueId.get(String(opcoes.idIssueSentry));
    if (!encontrado) {
      return {
        sucesso: false,
        statusHttp: 404,
        erro: "Issue não encontrada no Sentry",
      };
    }

    return {
      sucesso: true,
      statusHttp: 200,
      evento: structuredClone(encontrado),
    };
  }

  limpar(): void {
    this.atualizacoesStatus.length = 0;
    this.consultasEventoRecente.length = 0;
    this.eventosPorIssueId.clear();
    this.deveFalhar = false;
    this.statusFalha = 500;
    this.mensagemFalha = "API do Sentry indisponível";
  }
}

/**
 * Implementação Fake determinística em memória do cliente `ntfy` para testes comportamentais.
 */
export class ClienteNtfyFake implements InterfaceClienteNtfy {
  public readonly notificacoesEnviadas: OpcoesEnvioNtfy[] = [];
  public deveFalhar = false;
  public statusFalha = 502;
  public mensagemFalha = "Servidor ntfy indisponível";

  async enviarNotificacaoPush(opcoes: OpcoesEnvioNtfy): Promise<ResultadoEnvioNtfy> {
    if (this.deveFalhar) {
      return {
        sucesso: false,
        statusHttp: this.statusFalha,
        erro: this.mensagemFalha,
      };
    }

    this.notificacoesEnviadas.push(structuredClone(opcoes));

    return {
      sucesso: true,
      statusHttp: 200,
    };
  }

  limpar(): void {
    this.notificacoesEnviadas.length = 0;
    this.deveFalhar = false;
    this.statusFalha = 502;
    this.mensagemFalha = "Servidor ntfy indisponível";
  }
}

/**
 * Implementação Fake determinística em memória da fila de retentativas para testes comportamentais.
 */
export class FilaRetentativasFake implements InterfaceFilaRetentativas {
  private readonly itens = new Map<string, ItemFilaRetentativa>();

  async enfileirar(item: ItemFilaRetentativa): Promise<void> {
    this.itens.set(item.id, structuredClone(item));
  }

  async listarPendentes(): Promise<ItemFilaRetentativa[]> {
    return Array.from(this.itens.values()).map((i) => structuredClone(i));
  }

  async remover(id: string): Promise<void> {
    this.itens.delete(id);
  }

  limpar(): void {
    this.itens.clear();
  }
}
