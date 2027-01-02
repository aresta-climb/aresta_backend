// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Contratos e interfaces de fronteira do Worker `aresta-alertas-worker`.
 * Mantidos em `src/tipos.ts` para garantir dependência unidirecional (`test/*_fake.ts -> src/tipos.ts`).
 */

import type {
  CategoriaCanalAlerta,
  ClassificacaoSentryCompleta,
} from "./classificador_ambiente_sentry.ts";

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


/**
 * Plataforma de loja móvel consultada para verificar disponibilidade em produção.
 */
export type PlataformaLojaMobile = "android" | "ios";

/**
 * Parâmetros para consultar se um build/versão de aplicativo móvel já está ativo em produção na loja oficial.
 */
export interface OpcoesVerificarBuildProducaoLoja {
  plataforma: PlataformaLojaMobile;
  identificadorApp: string;
  build?: string;
  versao?: string;
}

/**
 * Resultado determinístico da verificação de publicação em produção nas lojas mobile.
 */
export interface ResultadoVerificacaoLoja {
  sucesso: boolean;
  verificadoNaLoja: boolean;
  emProducao?: boolean;
  origemCacheKv?: boolean;
  statusHttp: number;
  erro?: string;
}

/**
 * Contrato de fronteira para verificação de builds publicados na faixa `production` (Google Play)
 * ou `READY_FOR_SALE` (App Store Connect).
 */
export interface InterfaceVerificadorLojasPublicacao {
  verificarBuildEmProducao(
    opcoes: OpcoesVerificarBuildProducaoLoja,
  ): Promise<ResultadoVerificacaoLoja>;
}


/**
 * Parâmetros para envio de mensagem em grupo do WhatsApp via WAHA (WhatsApp HTTP API).
 */
export interface OpcoesEnvioWaha {
  urlBase: string;
  chaveApi: string;
  chatId: string;
  texto: string;
  sessao?: string;
  cfAccessClientId?: string;
  cfAccessClientSecret?: string;
}

/**
 * Resultado da tentativa de envio via WAHA.
 */
export interface ResultadoEnvioWaha {
  sucesso: boolean;
  statusHttp: number;
  erro?: string;
}

/**
 * Contrato de fronteira para o cliente WAHA (WhatsApp HTTP API).
 */
export interface InterfaceClienteWaha {
  enviarMensagemGrupo(opcoes: OpcoesEnvioWaha): Promise<ResultadoEnvioWaha>;
}

/**
 * Parâmetros para envio de e-mail de contingência (fallback) via Resend.
 */
export interface OpcoesEnvioResend {
  chaveApi: string;
  remetente: string;
  destinatario: string;
  assunto: string;
  texto: string;
  motivoFalhaWaha: string;
}

/**
 * Resultado da tentativa de envio de e-mail via Resend.
 */
export interface ResultadoEnvioResend {
  sucesso: boolean;
  statusHttp: number;
  idEmail?: string;
}

/**
 * Contrato de fronteira para o cliente de e-mail Resend.
 */
export interface InterfaceClienteResend {
  enviarEmailFallback(opcoes: OpcoesEnvioResend): Promise<ResultadoEnvioResend>;
}

/**
 * Parâmetros para envio de mensagem em Webhook do Discord.
 */
export interface OpcoesEnvioDiscord {
  urlWebhook: string;
  texto: string;
  avatarUrl?: string;
}

/**
 * Resultado da tentativa de envio via Webhook do Discord.
 */
export interface ResultadoEnvioDiscord {
  sucesso: boolean;
  statusHttp: number;
  urlMensagem?: string;
  erro?: string;
}

/**
 * Contrato de fronteira para o cliente Webhook do Discord.
 */
export interface InterfaceClienteDiscord {
  enviarMensagemWebhook(opcoes: OpcoesEnvioDiscord): Promise<ResultadoEnvioDiscord>;
}

/**
 * Parâmetros para criação automática de Issue operacional no GitHub via GitHub App (`Aresta Climb Bot`).
 */
export interface OpcoesCriarIssueGithub {
  clientId: string;
  privateKey: string;
  installationId: string;
  repositorio: string;
  titulo: string;
  corpo: string;
  labels: string[];
}

/**
 * Resultado da tentativa de criação de Issue operacional no GitHub.
 */
export interface ResultadoCriarIssueGithub {
  sucesso: boolean;
  statusHttp: number;
  numeroIssue?: number;
  urlIssue?: string;
  comentarioAdicionado?: boolean;
  erro?: string;
}

/**
 * Tipos de transição executados sobre uma Issue vinculada ao Sentry no GitHub.
 */
export type AcaoIssueSentryGithub =
  | "criada"
  | "reaberta_e_promovida"
  | "promovida_aberta"
  | "reaberta_mantida"
  | "comentada_aberta"
  | "ignorada_duplicata_recente";

/**
 * Parâmetros para criação, deduplicação por `ID_SENTRY` e promoção monotônica (*High-Water Mark*) no GitHub.
 */
export interface OpcoesRegistrarOuPromoverIssueSentry {
  clientId: string;
  privateKey: string;
  installationId: string;
  classificacao: ClassificacaoSentryCompleta;
  repositorioIssuesCoordenador?: InterfaceRepositorioIssuesCoordenador;
  janelaSupressaoDuplicataMs?: number;
}

/**
 * Resultado do upsert / promoção monotônica de uma Issue vinculada ao Sentry no GitHub.
 */
export interface ResultadoRegistrarOuPromoverIssueSentry {
  sucesso: boolean;
  statusHttp: number;
  numeroIssue?: number;
  urlIssue?: string;
  acaoRealizada?: AcaoIssueSentryGithub;
  houvePromocao?: boolean;
  tituloFinal?: string;
  labelsFinais?: string[];
  canalAlertaEfetivo?: "incidentes_prod" | "bugs_pre_prod";
  prioridadeNtfyEfetiva?: 2 | 3 | 4 | 5;
  erro?: string;
}

/**
 * Representa um comentário de nova ocorrência ou promoção registrado em uma Issue existente no GitHub.
 */
export interface ComentarioIssueGithubRegistrado {
  repositorio: string;
  numeroIssue: number;
  corpo: string;
}

/**
 * Parâmetros para sincronização de estado (`open` / `closed`) de Issue no GitHub vinculada a uma Issue do Sentry.
 */
export interface OpcoesSincronizarEstadoIssueGithub {
  clientId: string;
  privateKey: string;
  installationId: string;
  idIssueSentry: string;
  novoEstado: "closed" | "open";
  repositorioIssuesCoordenador?: InterfaceRepositorioIssuesCoordenador;
}

/**
 * Parâmetros para listagem fortemente consistente de Issues abertas vinculadas a um `ID_SENTRY`.
 */
export interface OpcoesListarIssuesAbertasSentry {
  clientId: string;
  privateKey: string;
  installationId: string;
  repositorio: string;
  idIssueSentry: string;
}

/**
 * Resultado da listagem de Issues abertas vinculadas a um `ID_SENTRY` no repositório.
 */
export interface ResultadoListarIssuesAbertasSentry {
  sucesso: boolean;
  statusHttp: number;
  numerosIssuesAbertas: number[];
  erro?: string;
}

/**
 * Resultado da sincronização de estado de Issue no GitHub.
 */
export interface ResultadoSincronizarEstadoIssueGithub {
  sucesso: boolean;
  statusHttp: number;
  issuesAtualizadas: number;
  issuesEncontradas: number;
  erro?: string;
}

/**
 * Parâmetros para consulta de steps que falharam em uma execução de workflow (`workflow_run`) no GitHub Actions.
 */
export interface OpcoesObterStepsWorkflowGithub {
  clientId: string;
  privateKey: string;
  installationId: string;
  repositorio: string;
  runId: number | string;
}

/**
 * Resultado da consulta de steps que falharam em um `workflow_run`.
 */
export interface ResultadoObterStepsWorkflowGithub {
  sucesso: boolean;
  statusHttp: number;
  nomesStepsFalhos: string[];
  erro?: string;
}

/**
 * Parâmetros para encerramento automático de Issues operacionais (CI/CD e Deploy) quando o pipeline volta a passar.
 */
export interface OpcoesFecharIssuesOperacionais {
  clientId: string;
  privateKey: string;
  installationId: string;
  repositorio: string;
  titulosAlvo: string[];
  comentarioResolucao: string;
}

/**
 * Resultado do encerramento automático de Issues operacionais resolvidas no GitHub.
 */
export interface ResultadoFecharIssuesOperacionais {
  sucesso: boolean;
  statusHttp: number;
  issuesFechadas: number;
  erro?: string;
}

/**
 * Resumo mínimo de uma execução concluída de workflow retornada pela API do GitHub Actions.
 */
export interface ResumoExecucaoWorkflowGithub {
  id: number | string;
  conclusao: string;
  evento: string;
  criadoEmIso: string;
  htmlUrl?: string;
}

/**
 * Parâmetros para consulta de estado e execuções recentes de um workflow no GitHub Actions.
 */
export interface OpcoesObterStatusWorkflowGithub {
  clientId: string;
  privateKey: string;
  installationId: string;
  repositorio: string;
  arquivoWorkflow: string;
  branch?: string;
  evento?: string;
  limite?: number;
}

/**
 * Resultado da consulta de estado e histórico recente de um workflow no GitHub Actions.
 */
export interface ResultadoObterStatusWorkflowGithub {
  sucesso: boolean;
  statusHttp: number;
  estadoWorkflow?: string;
  execucoesRecentes: ResumoExecucaoWorkflowGithub[];
  erro?: string;
}

/**
 * Parâmetros para disparo determinístico (`workflow_dispatch`) de um workflow no GitHub Actions.
 */
export interface OpcoesDispararWorkflowGithub {
  clientId: string;
  privateKey: string;
  installationId: string;
  repositorio: string;
  arquivoWorkflow: string;
  ref: string;
}

/**
 * Resultado do disparo (`workflow_dispatch`) de um workflow no GitHub Actions.
 */
export interface ResultadoDispararWorkflowGithub {
  sucesso: boolean;
  statusHttp: number;
  erro?: string;
}

/**
 * Contrato de fronteira para o cliente do GitHub App (`Aresta Climb Bot`).
 */
export interface InterfaceClienteGithubApp {
  criarIssueEmergencia(opcoes: OpcoesCriarIssueGithub): Promise<ResultadoCriarIssueGithub>;
  registrarOuPromoverIssueSentry(
    opcoes: OpcoesRegistrarOuPromoverIssueSentry,
  ): Promise<ResultadoRegistrarOuPromoverIssueSentry>;
  sincronizarEstadoIssuePorIdSentry(
    opcoes: OpcoesSincronizarEstadoIssueGithub,
  ): Promise<ResultadoSincronizarEstadoIssueGithub>;
  listarIssuesAbertasPorIdSentry?(
    opcoes: OpcoesListarIssuesAbertasSentry,
  ): Promise<ResultadoListarIssuesAbertasSentry>;
  obterStepsFalhosWorkflowRun?(
    opcoes: OpcoesObterStepsWorkflowGithub,
  ): Promise<ResultadoObterStepsWorkflowGithub>;
  fecharIssuesOperacionaisResolvidas?(
    opcoes: OpcoesFecharIssuesOperacionais,
  ): Promise<ResultadoFecharIssuesOperacionais>;
  obterStatusWorkflowRecorrente?(
    opcoes: OpcoesObterStatusWorkflowGithub,
  ): Promise<ResultadoObterStatusWorkflowGithub>;
  dispararWorkflowDispatch?(
    opcoes: OpcoesDispararWorkflowGithub,
  ): Promise<ResultadoDispararWorkflowGithub>;
}

/**
 * Parâmetros para atualização de status (`resolved` / `unresolved`) de uma Issue na API do Sentry.
 */
export interface OpcoesAtualizarStatusSentry {
  tokenApi: string;
  idIssueSentry: string;
  novoStatus: "resolved" | "unresolved";
}

/**
 * Resultado da tentativa de atualização de status de Issue no Sentry.
 */
export interface ResultadoAtualizarStatusSentry {
  sucesso: boolean;
  statusHttp: number;
  erro?: string;
}

/**
 * Parâmetros para busca do evento mais recente de uma Issue na API do Sentry.
 */
export interface OpcoesObterEventoRecenteSentry {
  tokenApi: string;
  idIssueSentry: string;
}

/**
 * Resultado da busca do evento mais recente de uma Issue no Sentry.
 */
export interface ResultadoObterEventoRecenteSentry {
  sucesso: boolean;
  statusHttp: number;
  evento?: Record<string, any>;
  erro?: string;
}

/**
 * Contrato de fronteira para o cliente de API do Sentry.
 */
export interface InterfaceClienteSentry {
  atualizarStatusIssue(opcoes: OpcoesAtualizarStatusSentry): Promise<ResultadoAtualizarStatusSentry>;
  obterEventoMaisRecenteIssue(
    opcoes: OpcoesObterEventoRecenteSentry,
  ): Promise<ResultadoObterEventoRecenteSentry>;
}

/**
 * Ação clicável (botão) em uma notificação push do `ntfy`.
 */
export interface AcaoNtfy {
  action: "view";
  label: string;
  url: string;
}

/**
 * Parâmetros para envio de notificação push móvel via `ntfy`.
 */
export interface OpcoesEnvioNtfy {
  urlBase: string;
  topico: string;
  titulo: string;
  mensagem: string;
  prioridade: 1 | 2 | 3 | 4 | 5;
  tags?: string[];
  iconeUrl?: string;
  urlClique?: string;
  acoes?: AcaoNtfy[];
  tokenApi?: string;
}

/**
 * Resultado da tentativa de envio via `ntfy`.
 */
export interface ResultadoEnvioNtfy {
  sucesso: boolean;
  statusHttp: number;
  erro?: string;
}

/**
 * Contrato de fronteira para o cliente de notificações push `ntfy`.
 */
export interface InterfaceClienteNtfy {
  enviarNotificacaoPush(opcoes: OpcoesEnvioNtfy): Promise<ResultadoEnvioNtfy>;
}

/**
 * Representa uma tarefa pendente de retentativa (criação/promoção de Issue no GitHub, envio ao Discord ou envio ao ntfy).
 */
export interface ItemFilaRetentativa {
  id: string;
  tipo: "criar_issue_emergencia" | "enviar_notificacao_discord" | "enviar_notificacao_ntfy";
  criadoEmIso: string;
  tentativas: number;
  dadosIssue?: {
    repositorio: string;
    titulo: string;
    corpo: string;
    labels: string[];
    textoAlertaBase: string;
    classificacaoSentry?: ClassificacaoSentryCompleta;
  };
  dadosDiscord?: {
    categoria: CategoriaCanalAlerta;
    texto: string;
  };
  dadosNtfy?: OpcoesEnvioNtfy;
}

/**
 * Contrato de fronteira para a fila persistente de retentativas.
 */
export interface InterfaceFilaRetentativas {
  enfileirar(item: ItemFilaRetentativa): Promise<void>;
  listarPendentes(): Promise<ItemFilaRetentativa[]>;
  remover(id: string): Promise<void>;
}

/**
 * Subconjunto compatível de objeto R2 lido pelo Worker `aresta-alertas-worker`.
 */
export interface ObjetoR2LeituraCompativel {
  arrayBuffer(): Promise<ArrayBuffer>;
  uploaded?: Date;
}

/**
 * Contrato mínimo somente leitura do binding R2 `DINAMICO_BUCKET` (`aresta-dinamico`).
 */
export interface BucketR2SomenteLeituraCompativel {
  get(chave: string): Promise<ObjetoR2LeituraCompativel | null>;
}

/**
 * Motivos determinísticos que disparam a execução do GCP Cloud Run Job de failover/smoke.
 */
export type MotivoFailoverCloudRun =
  | "github_dispatch_falhou"
  | "github_atrasado_ou_falhou"
  | "smoke_semanal";

/**
 * Parâmetros para acionar uma execução do GCP Cloud Run Job via API REST v2 (`:run`).
 */
export interface OpcoesExecutarCloudRunJob {
  serviceAccountJson: string;
  projectId: string;
  region: string;
  jobName: string;
  motivo: MotivoFailoverCloudRun;
}

/**
 * Resultado determinístico do acionamento de um GCP Cloud Run Job.
 */
export interface ResultadoExecutarCloudRunJob {
  sucesso: boolean;
  statusHttp: number;
  operacaoNome?: string;
  erro?: string;
}

/**
 * Contrato de fronteira para acionamento do GCP Cloud Run Job (`aresta-pipelines-producao`).
 */
export interface InterfaceClienteCloudRunJobs {
  executarJob(opcoes: OpcoesExecutarCloudRunJob): Promise<ResultadoExecutarCloudRunJob>;
}

