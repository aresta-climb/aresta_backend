// SPDX-License-Identifier: MPL-2.0
// Copyright (C) 2026 Aresta Contributors

/**
 * Cloudflare Worker: Roteador Central de Alertas Operacionais (`aresta-alertas-worker`)
 *
 * Responsabilidades:
 * 1. Receber e validar criptograficamente (HMAC-SHA256) webhooks do Sentry (`/webhook/sentry`)
 *    e da organização GitHub `aresta-climb` (`/webhook/github`).
 * 2. Enriquecer ocorrências do Sentry com o último evento (`/issues/{id}/events/latest/`),
 *    classificando origem (`dev`, `teste`, `producao`) e severidade (`erro`, `fatal`),
 *    incluindo detecção de simuladores/Firebase Test Lab e consulta de publicação nas lojas mobile
 *    (Google Play + App Store Connect com cache KV de 15 min).
 * 3. Criar, deduplicar por `ID_SENTRY` e promover monotonicamente (*High-Water Mark*) Issues no
 *    GitHub com paleta padronizada de cores de labels.
 * 4. Rotear notificações operacionais para 3 canais independentes (Discord + `ntfy` + WAHA):
 *    - `incidentes_prod` (`#🚨-incidentes-prod` / `incidentes-prod`)
 *    - `bugs_pre_prod` (`#🧪-bugs-pre-prod` / `bugs-pre-prod`)
 *    - `comunidade_prs` (`#💬-comunidade-e-prs` / `comunidade-e-prs`)
 * 5. Sincronizar bidirecionalmente fechamento e reabertura entre Sentry e GitHub e garantir
 *    contingência via Resend + fila persistente no Cloudflare KV (`scheduled`).
 */

import {
  avaliarPromocaoMonotonicaIssue,
  CategoriaCanalAlerta,
  ClassificacaoSentryCompleta,
  classificarOcorrenciaSentry,
  PALETA_LABELS_GITHUB,
  resolverRepositorioPorServicoSentry,
} from "./classificador_ambiente_sentry.ts";
import {
  AcaoIssueSentryGithub,
  AcaoNtfy,
  BucketR2SomenteLeituraCompativel,
  InterfaceClienteCloudRunJobs,
  InterfaceClienteDiscord,
  InterfaceClienteGithubApp,
  InterfaceClienteNtfy,
  InterfaceClienteResend,
  InterfaceClienteSentry,
  InterfaceClienteWaha,
  InterfaceFilaRetentativas,
  ItemFilaRetentativa,
  MotivoFailoverCloudRun,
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
  ResultadoExecutarCloudRunJob,
  ResultadoFecharIssuesOperacionais,
  ResultadoListarIssuesAbertasSentry,
  ResultadoObterEventoRecenteSentry,
  ResultadoObterStatusWorkflowGithub,
  ResultadoObterStepsWorkflowGithub,
  ResultadoRegistrarOuPromoverIssueSentry,
  ResultadoSincronizarEstadoIssueGithub,
} from "./tipos.ts";
import { ClienteCloudRunJobsHttp } from "./cliente_cloud_run_jobs.ts";
import {
  atingiuMinimoFalhasConsecutivasCancelamento,
  avaliarFrescorEstadoConsenso,
  avaliarSaudeWorkflowRecorrente,
  CATALOGO_DISPAROS_WORKFLOWS_30M,
  CATALOGO_WORKFLOWS_RECORRENTES,
  CHAVE_ESTADO_CONSENSO_R2,
  CRON_DISPARO_DATALAKE_30M,
  CRON_SMOKE_SEMANAL_CLOUD_RUN,
  CRON_VIGIA_WORKFLOWS_RECORRENTES,
  ehJanelaSmokeSemanalCloudRun,
  extrairNomeArquivoWorkflow,
  SLUG_MONITOR_SMOKE_SEMANAL_CLOUD_RUN,
} from "./vigia_workflows_recorrentes.ts";
import {
  CoordenadorAlertasDurableObject as CoordenadorAlertasDurableObjectBase,
  deveSincronizarFechamentoParaSentry,
  ehMotivoFechamentoDescartado,
  EstadoDurableObjectSqlCompativel,
  InterfaceRepositorioIssuesCoordenador,
  NamespaceDurableObjectCompativel,
  resolverChaveCoordenacaoWebhook,
  selecionarIssueCanonicaElegivel,
} from "./coordenador_alertas_do.ts";
import {
  ICONE_BUGS_PRE_PROD_WEBP_BASE64,
  ICONE_COMUNIDADE_PRS_WEBP_BASE64,
  ICONE_INCIDENTES_PROD_WEBP_BASE64,
  URL_ICONE_BUGS_PRE_PROD,
  URL_ICONE_COMUNIDADE_PRS,
  URL_ICONE_INCIDENTES_PROD,
} from "./icones_alertas_webp.ts";
import { VerificadorLojasPublicacaoHttp } from "./verificador_lojas_publicacao.ts";
import { InterfaceVerificadorLojasPublicacao } from "./tipos.ts";
import {
  InterfaceRelatorSentry,
  relatarErroSentry,
  relatorSentryPadrao,
} from "../../../supabase/functions/compartilhado/relator_sentry.ts";
import {
  enviarCheckInSentryCrons,
  gerarIdCheckInSentry,
  type InterfaceRelatorSentryCrons,
} from "../../../supabase/functions/compartilhado/sentry_crons.ts";
import * as Sentry from "@sentry/cloudflare";

export interface KvNamespaceCompativel {
  put(chave: string, valor: string, opcoes?: { expirationTtl?: number }): Promise<void>;
  get(chave: string): Promise<string | null>;
  delete(chave: string): Promise<void>;
  list(opcoes?: { prefix?: string }): Promise<{ keys: Array<{ name: string }> }>;
}

export interface AmbienteAlertas {
  CANAL_ALERTAS_ATIVO?: "discord" | "whatsapp" | "ambos";
  DISCORD_WEBHOOK_EMERGENCIAS_URL?: string;
  DISCORD_WEBHOOK_BUGS_URL?: string;
  DISCORD_WEBHOOK_COMUNIDADE_URL?: string;
  NTFY_BASE_URL?: string;
  NTFY_TOPICO_INCIDENTES_PROD?: string;
  NTFY_TOPICO_BUGS_PRE_PROD?: string;
  NTFY_TOPICO_COMUNIDADE_PRS?: string;
  NTFY_API_TOKEN?: string;
  WAHA_BASE_URL?: string;
  WAHA_API_KEY?: string;
  WAHA_SESSION?: string;
  WAHA_CF_ACCESS_CLIENT_ID?: string;
  WAHA_CF_ACCESS_CLIENT_SECRET?: string;
  ALERTAS_INTERNAL_TOKEN?: string;
  WHATSAPP_GRUPO_EMERGENCIAS_ID?: string;
  WHATSAPP_GRUPO_BUGS_ID?: string;
  WHATSAPP_GRUPO_COMUNIDADE_ID?: string;
  SENTRY_WEBHOOK_SECRET: string;
  SENTRY_API_TOKEN?: string;
  GITHUB_WEBHOOK_SECRET: string;
  ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID?: string;
  ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY?: string;
  ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID?: string;
  ANDROID_PLAY_STORE_CONFIG_JSON_VIEW_ONLY?: string;
  APPSTORE_KEY_ID?: string;
  APPSTORE_ISSUER_ID?: string;
  APPSTORE_PRIVATE_KEY?: string;
  APPSTORE_APP_IDS_JSON?: string;
  RESEND_API_KEY: string;
  EMAIL_REMETENTE_ALERTA?: string;
  EMAIL_DESTINATARIO_FALLBACK?: string;
  SENTRY_DSN?: string;
  SENTRY_ENVIRONMENT?: string;
  SENTRY_CRONS_MONITOR_SLUG?: string;
  GCP_CLOUD_RUN_PROJECT_ID?: string;
  GCP_CLOUD_RUN_REGION?: string;
  GCP_CLOUD_RUN_JOB_PIPELINES?: string;
  GCP_ALERTAS_CLOUD_RUN_SA_JSON?: string;
  DINAMICO_BUCKET?: BucketR2SomenteLeituraCompativel;
  JANELA_SUPRESSAO_DUPLICATA_SENTRY_MS?: number;
  FILA_RETENTATIVAS_ALERTAS?: KvNamespaceCompativel;
  COORDENADOR_ALERTAS_DO?: NamespaceDurableObjectCompativel;
  repositorioIssuesCoordenador?: InterfaceRepositorioIssuesCoordenador;
  clienteDiscord?: InterfaceClienteDiscord;
  clienteNtfy?: InterfaceClienteNtfy;
  clienteWaha?: InterfaceClienteWaha;
  clienteResend?: InterfaceClienteResend;
  clienteGithubApp?: InterfaceClienteGithubApp;
  clienteCloudRunJobs?: InterfaceClienteCloudRunJobs;
  clienteSentry?: InterfaceClienteSentry;
  verificadorLojas?: InterfaceVerificadorLojasPublicacao;
  filaRetentativas?: InterfaceFilaRetentativas;
  relatorSentry?: InterfaceRelatorSentry;
  relatorSentryCrons?: InterfaceRelatorSentryCrons;
  fetchFn?: typeof fetch;
  agoraMsFn?: () => number;
}

const ROTA_INTERNA_REPROCESSAR_ISSUE_SENTRY = "/interno/reprocessar-issue-sentry";

const CABECALHOS_PADRAO: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, sentry-hook-signature, sentry-hook-resource, x-hub-signature-256, x-github-event",
  "X-Robots-Tag": "noindex, nofollow",
};

interface ConfiguracaoCanalDestino {
  urlDiscord?: string;
  topicoNtfy?: string;
  chatIdWaha?: string;
  iconeUrl: string;
  tagsNtfy: string[];
}

function obterConfiguracaoCanal(
  categoria: CategoriaCanalAlerta,
  env: AmbienteAlertas,
): ConfiguracaoCanalDestino {
  if (categoria === "incidentes_prod") {
    return {
      urlDiscord: env.DISCORD_WEBHOOK_EMERGENCIAS_URL,
      topicoNtfy: env.NTFY_TOPICO_INCIDENTES_PROD,
      chatIdWaha: env.WHATSAPP_GRUPO_EMERGENCIAS_ID,
      iconeUrl: URL_ICONE_INCIDENTES_PROD,
      tagsNtfy: ["rotating_light", "aresta-incidentes-prod"],
    };
  }
  if (categoria === "bugs_pre_prod") {
    return {
      urlDiscord: env.DISCORD_WEBHOOK_BUGS_URL,
      topicoNtfy: env.NTFY_TOPICO_BUGS_PRE_PROD,
      chatIdWaha: env.WHATSAPP_GRUPO_BUGS_ID,
      iconeUrl: URL_ICONE_BUGS_PRE_PROD,
      tagsNtfy: ["test_tube", "aresta-bugs-pre-prod"],
    };
  }
  return {
    urlDiscord: env.DISCORD_WEBHOOK_COMUNIDADE_URL,
    topicoNtfy: env.NTFY_TOPICO_COMUNIDADE_PRS,
    chatIdWaha: env.WHATSAPP_GRUPO_COMUNIDADE_ID,
    iconeUrl: URL_ICONE_COMUNIDADE_PRS,
    tagsNtfy: ["speech_balloon", "aresta-comunidade-prs"],
  };
}

/**
 * Formata o texto para envio ao mural do Discord sem menções sonoras (`@everyone`),
 * preservando o resumo (gist) na primeira linha e respeitando o limite de 2000 caracteres.
 */
export function formatarTextoMuralDiscord(texto: string): string {
  const textoLimpo = texto.replace(/^@everyone\s*/i, "").replace(/\s*@everyone$/i, "").trim();
  const limiteCorpo = 1990;
  return textoLimpo.length > limiteCorpo
    ? `${textoLimpo.slice(0, limiteCorpo - 3)}...`
    : textoLimpo;
}

const TIMEOUT_HTTP_ALERTAS_PADRAO_MS = 10_000;

function criarFetchComTimeout(
  fetchImpl: typeof fetch,
  timeoutMs: number,
): typeof fetch {
  return (input, init) =>
    fetchImpl(input, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    });
}

/**
 * Implementação HTTP real do cliente Discord Incoming Webhook (`POST <webhook_url>?wait=true`).
 */
export class ClienteDiscordHttp implements InterfaceClienteDiscord {
  private readonly fetchImpl: typeof fetch;
  private readonly cacheGuildIdPorWebhook = new Map<string, string>();

  constructor(
    fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis),
    timeoutMs: number = TIMEOUT_HTTP_ALERTAS_PADRAO_MS,
  ) {
    this.fetchImpl = criarFetchComTimeout(fetchImpl, timeoutMs);
  }

  private async obterGuildIdWebhook(urlWebhookBase: string): Promise<string | null> {
    const emCache = this.cacheGuildIdPorWebhook.get(urlWebhookBase);
    if (emCache) {
      return emCache;
    }
    const resInfo = await this.fetchImpl(urlWebhookBase, { method: "GET" });
    if (resInfo.ok) {
      const dadosInfo = (await resInfo.json()) as { guild_id?: string };
      if (dadosInfo.guild_id) {
        this.cacheGuildIdPorWebhook.set(urlWebhookBase, dadosInfo.guild_id);
        return dadosInfo.guild_id;
      }
    }
    return null;
  }

  async enviarMensagemWebhook(opcoes: OpcoesEnvioDiscord): Promise<ResultadoEnvioDiscord> {
    try {
      const conteudoAjustado = formatarTextoMuralDiscord(opcoes.texto);
      const urlBaseSemQuery = opcoes.urlWebhook.split("?")[0];
      const separadorQuery = opcoes.urlWebhook.includes("?") ? "&" : "?";
      const urlComWait = opcoes.urlWebhook.includes("wait=")
        ? opcoes.urlWebhook
        : `${opcoes.urlWebhook}${separadorQuery}wait=true`;

      const resposta = await this.fetchImpl(urlComWait, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: conteudoAjustado,
          allowed_mentions: { parse: [] },
          ...(opcoes.avatarUrl ? { avatar_url: opcoes.avatarUrl } : {}),
        }),
      });

      if (!resposta.ok) {
        const detalhe = await resposta.text();
        return {
          sucesso: false,
          statusHttp: resposta.status,
          erro: `HTTP ${resposta.status}: ${detalhe}`,
        };
      }

      let urlMensagem: string | undefined;
      const dadosMsg = (await resposta.json()) as {
        id?: string;
        channel_id?: string;
        guild_id?: string;
      };
      if (dadosMsg.id && dadosMsg.channel_id) {
        const guildId = dadosMsg.guild_id || (await this.obterGuildIdWebhook(urlBaseSemQuery));
        if (guildId) {
          urlMensagem = `https://discord.com/channels/${guildId}/${dadosMsg.channel_id}/${dadosMsg.id}`;
        }
      }

      return {
        sucesso: true,
        statusHttp: resposta.status,
        ...(urlMensagem ? { urlMensagem } : {}),
      };
    } catch (erro: unknown) {
      const msg = erro instanceof Error ? erro.message : String(erro);
      return {
        sucesso: false,
        statusHttp: 0,
        erro: msg,
      };
    }
  }
}

function removerBarrasFinais(texto: string): string {
  let fim = texto.length;
  while (fim > 0 && texto.charCodeAt(fim - 1) === 47) {
    fim -= 1;
  }
  return texto.slice(0, fim);
}

/**
 * Implementação HTTP real do cliente `ntfy` (`POST <urlBase>`).
 */
export class ClienteNtfyHttp implements InterfaceClienteNtfy {
  private readonly fetchImpl: typeof fetch;

  constructor(
    fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis),
    timeoutMs: number = TIMEOUT_HTTP_ALERTAS_PADRAO_MS,
  ) {
    this.fetchImpl = criarFetchComTimeout(fetchImpl, timeoutMs);
  }

  async enviarNotificacaoPush(opcoes: OpcoesEnvioNtfy): Promise<ResultadoEnvioNtfy> {
    const url = removerBarrasFinais(opcoes.urlBase);

    try {
      const cabecalhos: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (opcoes.tokenApi) {
        cabecalhos["Authorization"] = `Bearer ${opcoes.tokenApi}`;
      }

      const resposta = await this.fetchImpl(url, {
        method: "POST",
        headers: cabecalhos,
        body: JSON.stringify({
          topic: opcoes.topico,
          title: opcoes.titulo,
          message: opcoes.mensagem,
          priority: opcoes.prioridade,
          tags: opcoes.tags,
          icon: opcoes.iconeUrl,
          ...(opcoes.urlClique ? { click: opcoes.urlClique } : {}),
          ...(opcoes.acoes && opcoes.acoes.length > 0 ? { actions: opcoes.acoes } : {}),
        }),
      });

      if (!resposta.ok) {
        const detalhe = await resposta.text();
        console.error(
          `[aresta-alertas-worker] Erro HTTP ao enviar notificação para o ntfy (${url}, tópico '${opcoes.topico}'): HTTP ${resposta.status} - ${detalhe}`,
        );
        return {
          sucesso: false,
          statusHttp: resposta.status,
          erro: `HTTP ${resposta.status}: ${detalhe}`,
        };
      }

      return {
        sucesso: true,
        statusHttp: resposta.status,
      };
    } catch (erro: unknown) {
      const msg = erro instanceof Error ? erro.message : String(erro);
      console.error(
        `[aresta-alertas-worker] Falha de conexão ao enviar notificação para o ntfy (${url}, tópico '${opcoes.topico}'): ${msg}`,
      );
      return {
        sucesso: false,
        statusHttp: 0,
        erro: msg,
      };
    }
  }
}

/**
 * Implementação HTTP real do cliente WAHA (`POST /api/sendText`).
 */
export class ClienteWahaHttp implements InterfaceClienteWaha {
  private readonly fetchImpl: typeof fetch;

  constructor(
    fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis),
    timeoutMs: number = TIMEOUT_HTTP_ALERTAS_PADRAO_MS,
  ) {
    this.fetchImpl = criarFetchComTimeout(fetchImpl, timeoutMs);
  }

  async enviarMensagemGrupo(opcoes: OpcoesEnvioWaha): Promise<ResultadoEnvioWaha> {
    const baseLimpa = removerBarrasFinais(opcoes.urlBase);
    const url = `${baseLimpa}/api/sendText`;

    try {
      const cabecalhos: Record<string, string> = {
        "Content-Type": "application/json",
        "X-Api-Key": opcoes.chaveApi,
      };
      if (opcoes.cfAccessClientId && opcoes.cfAccessClientSecret) {
        cabecalhos["CF-Access-Client-Id"] = opcoes.cfAccessClientId;
        cabecalhos["CF-Access-Client-Secret"] = opcoes.cfAccessClientSecret;
      }
      const resposta = await this.fetchImpl(url, {
        method: "POST",
        headers: cabecalhos,
        body: JSON.stringify({
          session: opcoes.sessao || "default",
          chatId: opcoes.chatId,
          text: opcoes.texto,
        }),
      });

      if (!resposta.ok) {
        const detalhe = await resposta.text();
        return {
          sucesso: false,
          statusHttp: resposta.status,
          erro: `HTTP ${resposta.status}: ${detalhe}`,
        };
      }

      return {
        sucesso: true,
        statusHttp: resposta.status,
      };
    } catch (erro: unknown) {
      const msg = erro instanceof Error ? erro.message : String(erro);
      return {
        sucesso: false,
        statusHttp: 0,
        erro: msg,
      };
    }
  }
}

/**
 * Implementação HTTP real do cliente Resend (`POST https://api.resend.com/emails`).
 */
export class ClienteResendHttp implements InterfaceClienteResend {
  private readonly fetchImpl: typeof fetch;

  constructor(
    fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis),
    timeoutMs: number = TIMEOUT_HTTP_ALERTAS_PADRAO_MS,
  ) {
    this.fetchImpl = criarFetchComTimeout(fetchImpl, timeoutMs);
  }

  async enviarEmailFallback(opcoes: OpcoesEnvioResend): Promise<ResultadoEnvioResend> {
    try {
      const textoCompleto = [
        "⚠️ AVISO DE CONTINGÊNCIA: O canal primário de alertas falhou ao entregar esta notificação.",
        `Motivo da falha: ${opcoes.motivoFalhaWaha}`,
        "------------------------------------------------------------",
        "",
        opcoes.texto,
      ].join("\n");

      const resposta = await this.fetchImpl("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${opcoes.chaveApi}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: `Aresta Alertas <${opcoes.remetente}>`,
          to: [opcoes.destinatario],
          subject: opcoes.assunto,
          text: textoCompleto,
        }),
      });

      return {
        sucesso: resposta.ok,
        statusHttp: resposta.status,
      };
    } catch {
      return {
        sucesso: false,
        statusHttp: 0,
      };
    }
  }
}

/**
 * Implementação HTTP real do cliente da API do Sentry (`PUT /issues/{id}/` e `GET /issues/{id}/events/latest/`).
 */
export class ClienteSentryHttp implements InterfaceClienteSentry {
  private readonly fetchImpl: typeof fetch;

  constructor(
    fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis),
    timeoutMs: number = TIMEOUT_HTTP_ALERTAS_PADRAO_MS,
  ) {
    this.fetchImpl = criarFetchComTimeout(fetchImpl, timeoutMs);
  }

  async atualizarStatusIssue(
    opcoes: OpcoesAtualizarStatusSentry,
  ): Promise<ResultadoAtualizarStatusSentry> {
    try {
      const resposta = await this.fetchImpl(
        `https://sentry.io/api/0/issues/${opcoes.idIssueSentry}/`,
        {
          method: "PUT",
          headers: {
            "Authorization": `Bearer ${opcoes.tokenApi}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ status: opcoes.novoStatus }),
        },
      );

      if (!resposta.ok) {
        const detalhe = await resposta.text();
        return {
          sucesso: false,
          statusHttp: resposta.status,
          erro: `HTTP ${resposta.status}: ${detalhe}`,
        };
      }

      return {
        sucesso: true,
        statusHttp: resposta.status,
      };
    } catch (erro: unknown) {
      const msg = erro instanceof Error ? erro.message : String(erro);
      return {
        sucesso: false,
        statusHttp: 0,
        erro: msg,
      };
    }
  }

  async obterEventoMaisRecenteIssue(
    opcoes: OpcoesObterEventoRecenteSentry,
  ): Promise<ResultadoObterEventoRecenteSentry> {
    try {
      const resposta = await this.fetchImpl(
        `https://sentry.io/api/0/issues/${opcoes.idIssueSentry}/events/latest/`,
        {
          method: "GET",
          headers: {
            "Authorization": `Bearer ${opcoes.tokenApi}`,
            "Accept": "application/json",
          },
        },
      );

      if (!resposta.ok) {
        const detalhe = await resposta.text();
        return {
          sucesso: false,
          statusHttp: resposta.status,
          erro: `HTTP ${resposta.status}: ${detalhe}`,
        };
      }

      const evento = (await resposta.json()) as Record<string, any>;
      return {
        sucesso: true,
        statusHttp: resposta.status,
        evento,
      };
    } catch (erro: unknown) {
      const msg = erro instanceof Error ? erro.message : String(erro);
      return {
        sucesso: false,
        statusHttp: 0,
        erro: msg,
      };
    }
  }
}

function codificarTamanhoDerRsa(tamanho: number): number[] {
  return [0x82, (tamanho >> 8) & 0xff, tamanho & 0xff];
}

function envolverPkcs1EmPkcs8(pkcs1Bytes: Uint8Array): Uint8Array {
  const versao = [0x02, 0x01, 0x00];
  const oidRsa = [
    0x30, 0x0d,
    0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01,
    0x05, 0x00,
  ];
  const cabecalhoOctetString = [0x04, ...codificarTamanhoDerRsa(pkcs1Bytes.length)];
  const tamanhoInterno =
    versao.length + oidRsa.length + cabecalhoOctetString.length + pkcs1Bytes.length;
  const cabecalhoSequencia = [0x30, ...codificarTamanhoDerRsa(tamanhoInterno)];

  const resultado = new Uint8Array(cabecalhoSequencia.length + tamanhoInterno);
  let offset = 0;
  resultado.set(cabecalhoSequencia, offset);
  offset += cabecalhoSequencia.length;
  resultado.set(versao, offset);
  offset += versao.length;
  resultado.set(oidRsa, offset);
  offset += oidRsa.length;
  resultado.set(cabecalhoOctetString, offset);
  offset += cabecalhoOctetString.length;
  resultado.set(pkcs1Bytes, offset);
  return resultado;
}

function codificarBase64Url(entrada: Uint8Array | string): string {
  const bytes = typeof entrada === "string" ? new TextEncoder().encode(entrada) : entrada;
  let binario = "";
  for (let i = 0; i < bytes.length; i++) {
    binario += String.fromCharCode(bytes[i]);
  }
  return btoa(binario).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Gera um JWT RS256 assinado para autenticação de GitHub App usando `crypto.subtle`.
 */
export async function gerarJwtGithubApp(
  clientId: string,
  privateKeyPem: string,
): Promise<string> {
  const pemNormalizado = privateKeyPem.replace(/\\n/g, "\n").trim();
  const ehPkcs1 = pemNormalizado.includes("BEGIN RSA PRIVATE KEY");
  const base64Limpo = pemNormalizado
    .replace(/-----BEGIN [A-Z ]+-----/g, "")
    .replace(/-----END [A-Z ]+-----/g, "")
    .replace(/\s+/g, "");

  const binarioDer = atob(base64Limpo);
  const bytesDer = new Uint8Array(binarioDer.length);
  for (let i = 0; i < binarioDer.length; i++) {
    bytesDer[i] = binarioDer.charCodeAt(i);
  }

  const pkcs8Bytes = ehPkcs1 ? envolverPkcs1EmPkcs8(bytesDer) : bytesDer;

  const chaveCripto = await crypto.subtle.importKey(
    "pkcs8",
    pkcs8Bytes.buffer as ArrayBuffer,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const agoraSegundos = Math.floor(Date.now() / 1000);
  const cabecalhoJwt = codificarBase64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const corpoJwt = codificarBase64Url(
    JSON.stringify({
      iat: agoraSegundos - 60,
      exp: agoraSegundos + 540,
      iss: clientId,
    }),
  );

  const dadosAssinatura = `${cabecalhoJwt}.${corpoJwt}`;
  const assinaturaBuffer = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    chaveCripto,
    new TextEncoder().encode(dadosAssinatura),
  );

  return `${dadosAssinatura}.${codificarBase64Url(new Uint8Array(assinaturaBuffer))}`;
}

interface IssueGithubResumida {
  number: number;
  title?: string;
  state?: string;
  state_reason?: string | null;
  body?: string;
  created_at?: string;
  updated_at?: string;
  html_url?: string;
  pull_request?: unknown;
  labels?: Array<{ name?: string } | string>;
}

/**
 * Implementação HTTP real do cliente GitHub App (`Aresta Climb Bot`) para criação,
 * sincronização de paleta de labels e promoção monotônica de Issues.
 */
export class ClienteGithubAppHttp implements InterfaceClienteGithubApp {
  private readonly fetchImpl: typeof fetch;
  private readonly agoraMsFn: () => number;
  private readonly repositoriosComPaletaSincronizada = new Set<string>();

  constructor(
    fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis),
    agoraMsFn: () => number = () => Date.now(),
    timeoutMs: number = TIMEOUT_HTTP_ALERTAS_PADRAO_MS,
  ) {
    this.fetchImpl = criarFetchComTimeout(fetchImpl, timeoutMs);
    this.agoraMsFn = agoraMsFn;
  }

  private montarHeadersGithub(token: string): Record<string, string> {
    return {
      "Authorization": `Bearer ${token}`,
      "Accept": "application/vnd.github+json",
      "User-Agent": "aresta-alertas-worker",
      "X-GitHub-Api-Version": "2022-11-28",
    };
  }

  private async obterTokenInstalacao(
    clientId: string,
    privateKey: string,
    installationId: string,
  ): Promise<string> {
    const jwt = await gerarJwtGithubApp(clientId, privateKey);
    const resposta = await this.fetchImpl(
      `https://api.github.com/app/installations/${installationId}/access_tokens`,
      {
        method: "POST",
        headers: this.montarHeadersGithub(jwt),
      },
    );

    if (!resposta.ok) {
      const detalhe = await resposta.text();
      throw new Error(`Falha ao obter installation token (HTTP ${resposta.status}): ${detalhe}`);
    }

    const dados = (await resposta.json()) as { token?: string };
    return dados.token || "";
  }

  private async sincronizarPaletaLabelsRepositorio(
    token: string,
    repositorio: string,
  ): Promise<void> {
    if (this.repositoriosComPaletaSincronizada.has(repositorio)) {
      return;
    }

    const headersJson = {
      ...this.montarHeadersGithub(token),
      "Content-Type": "application/json",
    };

    for (const def of PALETA_LABELS_GITHUB) {
      const resPost = await this.fetchImpl(
        `https://api.github.com/repos/${repositorio}/labels`,
        {
          method: "POST",
          headers: headersJson,
          body: JSON.stringify({
            name: def.nome,
            color: def.corHex,
            description: def.descricao,
          }),
        },
      );

      if (resPost.status === 422) {
        await this.fetchImpl(
          `https://api.github.com/repos/${repositorio}/labels/${encodeURIComponent(def.nome)}`,
          {
            method: "PATCH",
            headers: headersJson,
            body: JSON.stringify({
              color: def.corHex,
              description: def.descricao,
            }),
          },
        );
      }
    }

    this.repositoriosComPaletaSincronizada.add(repositorio);
  }

  async criarIssueEmergencia(opcoes: OpcoesCriarIssueGithub): Promise<ResultadoCriarIssueGithub> {
    try {
      const token = await this.obterTokenInstalacao(
        opcoes.clientId,
        opcoes.privateKey,
        opcoes.installationId,
      );
      const headersPadrao = this.montarHeadersGithub(token);

      const resLista = await this.fetchImpl(
        `https://api.github.com/repos/${opcoes.repositorio}/issues?state=open&per_page=100`,
        { method: "GET", headers: headersPadrao },
      );

      if (!resLista.ok) {
        const detalhe = await resLista.text();
        return {
          sucesso: false,
          statusHttp: resLista.status,
          erro: `HTTP ${resLista.status} ao listar issues abertas: ${detalhe}`,
        };
      }

      const itensAbertos = (await resLista.json()) as Array<{
        number?: number;
        title?: string;
        html_url?: string;
        pull_request?: unknown;
      }>;
      const issueExistente = itensAbertos.find(
        (item) =>
          !item.pull_request &&
          item.title === opcoes.titulo &&
          typeof item.number === "number",
      );

      if (issueExistente && typeof issueExistente.number === "number") {
        const resComentario = await this.fetchImpl(
          `https://api.github.com/repos/${opcoes.repositorio}/issues/${issueExistente.number}/comments`,
          {
            method: "POST",
            headers: { ...headersPadrao, "Content-Type": "application/json" },
            body: JSON.stringify({
              body: `### 🔄 Nova Ocorrência Detectada\n\n${opcoes.corpo}`,
            }),
          },
        );

        if (!resComentario.ok) {
          const detalhe = await resComentario.text();
          return {
            sucesso: false,
            statusHttp: resComentario.status,
            erro: `HTTP ${resComentario.status} ao comentar na issue #${issueExistente.number}: ${detalhe}`,
          };
        }

        return {
          sucesso: true,
          statusHttp: resComentario.status,
          numeroIssue: issueExistente.number,
          urlIssue:
            issueExistente.html_url ||
            `https://github.com/${opcoes.repositorio}/issues/${issueExistente.number}`,
          comentarioAdicionado: true,
        };
      }

      const resposta = await this.fetchImpl(
        `https://api.github.com/repos/${opcoes.repositorio}/issues`,
        {
          method: "POST",
          headers: { ...headersPadrao, "Content-Type": "application/json" },
          body: JSON.stringify({
            title: opcoes.titulo,
            body: opcoes.corpo,
            labels: opcoes.labels,
          }),
        },
      );

      if (!resposta.ok) {
        const detalhe = await resposta.text();
        return {
          sucesso: false,
          statusHttp: resposta.status,
          erro: `HTTP ${resposta.status}: ${detalhe}`,
        };
      }

      const dados = (await resposta.json()) as { number?: number; html_url?: string };
      return {
        sucesso: true,
        statusHttp: resposta.status,
        numeroIssue: dados.number,
        urlIssue: dados.html_url,
        comentarioAdicionado: false,
      };
    } catch (erro: unknown) {
      const msg = erro instanceof Error ? erro.message : String(erro);
      return {
        sucesso: false,
        statusHttp: 0,
        erro: msg,
      };
    }
  }

  private async buscarIssueRecentePorIdSentry(
    headersPadrao: Record<string, string>,
    repositorio: string,
    idIssueSentry: string,
  ): Promise<
    | { ok: true; issue?: IssueGithubResumida }
    | { ok: false; statusHttp: number; erro: string }
  > {
    const resRecentes = await this.fetchImpl(
      `https://api.github.com/repos/${repositorio}/issues?state=all&per_page=30&sort=created&direction=desc`,
      { method: "GET", headers: headersPadrao },
    );
    if (!resRecentes.ok) {
      const detalhe = await resRecentes.text();
      return {
        ok: false,
        statusHttp: resRecentes.status,
        erro: `HTTP ${resRecentes.status} ao listar issues recentes: ${detalhe}`,
      };
    }
    const recentes = (await resRecentes.json()) as IssueGithubResumida[];
    const marcador = `issues/${idIssueSentry}`;
    const correspondentes = recentes.filter(
      (item) => !item.pull_request && String(item.body ?? "").includes(marcador),
    );
    const encontrada = selecionarIssueCanonicaElegivel(correspondentes);
    return { ok: true, issue: encontrada };
  }

  private async buscarIssuePorRepositorioCoordenador(
    headersPadrao: Record<string, string>,
    repositorio: string,
    chaveCoordenador: string,
    repositorioCoordenador: InterfaceRepositorioIssuesCoordenador,
  ): Promise<IssueGithubResumida | undefined> {
    const registro = repositorioCoordenador.obter(chaveCoordenador);
    if (!registro || registro.repositorio !== repositorio || registro.numeroIssue <= 0) {
      return undefined;
    }

    const resDireta = await this.fetchImpl(
      `https://api.github.com/repos/${repositorio}/issues/${registro.numeroIssue}`,
      { method: "GET", headers: headersPadrao },
    );
    if (!resDireta.ok) {
      repositorioCoordenador.remover(chaveCoordenador);
      return undefined;
    }

    const issue = (await resDireta.json()) as IssueGithubResumida;
    if (issue.state === "closed" && ehMotivoFechamentoDescartado(issue.state_reason)) {
      repositorioCoordenador.remover(chaveCoordenador);
      return undefined;
    }
    return issue;
  }

  private salvarPonteiroCanonicoSentry(
    repositorioCoordenador: InterfaceRepositorioIssuesCoordenador | undefined,
    repositorio: string,
    idIssueSentry: string,
    numeroIssue: number,
    urlIssue: string,
    atualizadaEmMs: number,
  ): void {
    if (!repositorioCoordenador || !idIssueSentry || numeroIssue <= 0) {
      return;
    }
    const base = { repositorio, numeroIssue, urlIssue, atualizadaEmMs };
    repositorioCoordenador.salvar({ chave: `sentry:${repositorio}:${idIssueSentry}`, ...base });
    repositorioCoordenador.salvar({ chave: `sentry:${idIssueSentry}`, ...base });
  }

  async registrarOuPromoverIssueSentry(
    opcoes: OpcoesRegistrarOuPromoverIssueSentry,
  ): Promise<ResultadoRegistrarOuPromoverIssueSentry> {
    try {
      const cls = opcoes.classificacao;
      const token = await this.obterTokenInstalacao(
        opcoes.clientId,
        opcoes.privateKey,
        opcoes.installationId,
      );
      const headersPadrao = this.montarHeadersGithub(token);
      const headersJson = { ...headersPadrao, "Content-Type": "application/json" };

      await this.sincronizarPaletaLabelsRepositorio(token, cls.repositorio);

      let issueEncontrada: IssueGithubResumida | undefined;

      const chaveRepoSentry = cls.idIssueSentry
        ? `sentry:${cls.repositorio}:${cls.idIssueSentry}`
        : "";

      if (chaveRepoSentry && opcoes.repositorioIssuesCoordenador) {
        issueEncontrada = await this.buscarIssuePorRepositorioCoordenador(
          headersPadrao,
          cls.repositorio,
          chaveRepoSentry,
          opcoes.repositorioIssuesCoordenador,
        );
      }

      if (!issueEncontrada && cls.idIssueSentry) {
        const query = encodeURIComponent(
          `repo:${cls.repositorio} is:issue in:body "issues/${cls.idIssueSentry}"`,
        );
        const resBusca = await this.fetchImpl(
          `https://api.github.com/search/issues?q=${query}`,
          { method: "GET", headers: headersPadrao },
        );
        if (!resBusca.ok) {
          const detalhe = await resBusca.text();
          return {
            sucesso: false,
            statusHttp: resBusca.status,
            erro: `HTTP ${resBusca.status} ao buscar issue por ID Sentry: ${detalhe}`,
          };
        }
        const dadosBusca = (await resBusca.json()) as { items?: IssueGithubResumida[] };
        issueEncontrada = selecionarIssueCanonicaElegivel(dadosBusca.items ?? []);

        // Fallback fortemente consistente contra o atraso de indexação da Search API
        if (!issueEncontrada) {
          const resRecente = await this.buscarIssueRecentePorIdSentry(
            headersPadrao,
            cls.repositorio,
            cls.idIssueSentry,
          );
          if (!resRecente.ok) {
            return {
              sucesso: false,
              statusHttp: resRecente.statusHttp,
              erro: resRecente.erro,
            };
          }
          issueEncontrada = resRecente.issue;
        }
      }

      if (!issueEncontrada) {
        const resCriacao = await this.fetchImpl(
          `https://api.github.com/repos/${cls.repositorio}/issues`,
          {
            method: "POST",
            headers: headersJson,
            body: JSON.stringify({
              title: cls.tituloIssue,
              body: cls.corpoIssueMarkdown,
              labels: cls.labels,
            }),
          },
        );
        if (!resCriacao.ok) {
          const detalhe = await resCriacao.text();
          return {
            sucesso: false,
            statusHttp: resCriacao.status,
            erro: `HTTP ${resCriacao.status}: ${detalhe}`,
          };
        }
        const criada = (await resCriacao.json()) as { number?: number; html_url?: string };
        const urlCriada =
          criada.html_url ||
          (typeof criada.number === "number"
            ? `https://github.com/${cls.repositorio}/issues/${criada.number}`
            : "");
        if (typeof criada.number === "number") {
          this.salvarPonteiroCanonicoSentry(
            opcoes.repositorioIssuesCoordenador,
            cls.repositorio,
            cls.idIssueSentry || "",
            criada.number,
            urlCriada,
            this.agoraMsFn(),
          );
        }
        return {
          sucesso: true,
          statusHttp: resCriacao.status,
          numeroIssue: criada.number,
          urlIssue: criada.html_url,
          acaoRealizada: "criada",
          houvePromocao: false,
          tituloFinal: cls.tituloIssue,
          labelsFinais: [...cls.labels],
          canalAlertaEfetivo: cls.canalDestino,
          prioridadeNtfyEfetiva: cls.prioridadeNtfy,
        };
      }

      const urlIssueExistente =
        issueEncontrada.html_url ||
        `https://github.com/${cls.repositorio}/issues/${issueEncontrada.number}`;
      this.salvarPonteiroCanonicoSentry(
        opcoes.repositorioIssuesCoordenador,
        cls.repositorio,
        cls.idIssueSentry || "",
        issueEncontrada.number,
        urlIssueExistente,
        this.agoraMsFn(),
      );

      const labelsAtuais = (issueEncontrada.labels ?? [])
        .map((l) => String(typeof l === "string" ? l : l.name ?? "").trim())
        .filter(Boolean);
      const tituloAtual = String(issueEncontrada.title ?? "");
      const estavaFechada = issueEncontrada.state === "closed";

      const avaliacao = avaliarPromocaoMonotonicaIssue(
        { tituloAtual, labelsAtuais },
        cls,
      );

      if (
        !estavaFechada &&
        !avaliacao.houvePromocao &&
        opcoes.janelaSupressaoDuplicataMs &&
        opcoes.janelaSupressaoDuplicataMs > 0
      ) {
        const referenciaIso = issueEncontrada.updated_at || issueEncontrada.created_at;
        const referenciaMs = referenciaIso ? Date.parse(referenciaIso) : NaN;
        if (
          Number.isFinite(referenciaMs) &&
          (this.agoraMsFn() - referenciaMs) <= opcoes.janelaSupressaoDuplicataMs
        ) {
          return {
            sucesso: true,
            statusHttp: 200,
            numeroIssue: issueEncontrada.number,
            urlIssue:
              issueEncontrada.html_url ||
              `https://github.com/${cls.repositorio}/issues/${issueEncontrada.number}`,
            acaoRealizada: "ignorada_duplicata_recente",
            houvePromocao: false,
            tituloFinal: avaliacao.tituloFinal,
            labelsFinais: avaliacao.labelsFinais,
            canalAlertaEfetivo: avaliacao.canalAlertaEfetivo,
            prioridadeNtfyEfetiva: avaliacao.prioridadeNtfyEfetiva,
          };
        }
      }

      if (estavaFechada || avaliacao.houvePromocao) {
        const resPatch = await this.fetchImpl(
          `https://api.github.com/repos/${cls.repositorio}/issues/${issueEncontrada.number}`,
          {
            method: "PATCH",
            headers: headersJson,
            body: JSON.stringify({
              state: "open",
              title: avaliacao.tituloFinal,
              labels: avaliacao.labelsFinais,
            }),
          },
        );
        if (!resPatch.ok) {
          const detalhe = await resPatch.text();
          return {
            sucesso: false,
            statusHttp: resPatch.status,
            erro: `HTTP ${resPatch.status} ao atualizar issue #${issueEncontrada.number}: ${detalhe}`,
          };
        }
      }

      const resComentario = await this.fetchImpl(
        `https://api.github.com/repos/${cls.repositorio}/issues/${issueEncontrada.number}/comments`,
        {
          method: "POST",
          headers: headersJson,
          body: JSON.stringify({ body: avaliacao.comentarioMarkdown }),
        },
      );
      if (!resComentario.ok) {
        const detalhe = await resComentario.text();
        return {
          sucesso: false,
          statusHttp: resComentario.status,
          erro: `HTTP ${resComentario.status} ao comentar issue #${issueEncontrada.number}: ${detalhe}`,
        };
      }

      const acaoRealizada: AcaoIssueSentryGithub = estavaFechada
        ? (avaliacao.houvePromocao ? "reaberta_e_promovida" : "reaberta_mantida")
        : (avaliacao.houvePromocao ? "promovida_aberta" : "comentada_aberta");

      return {
        sucesso: true,
        statusHttp: 200,
        numeroIssue: issueEncontrada.number,
        urlIssue:
          issueEncontrada.html_url ||
          `https://github.com/${cls.repositorio}/issues/${issueEncontrada.number}`,
        acaoRealizada,
        houvePromocao: avaliacao.houvePromocao,
        tituloFinal: avaliacao.tituloFinal,
        labelsFinais: avaliacao.labelsFinais,
        canalAlertaEfetivo: avaliacao.canalAlertaEfetivo,
        prioridadeNtfyEfetiva: avaliacao.prioridadeNtfyEfetiva,
      };
    } catch (erro: unknown) {
      const msg = erro instanceof Error ? erro.message : String(erro);
      return {
        sucesso: false,
        statusHttp: 0,
        erro: msg,
      };
    }
  }

  async sincronizarEstadoIssuePorIdSentry(
    opcoes: OpcoesSincronizarEstadoIssueGithub,
  ): Promise<ResultadoSincronizarEstadoIssueGithub> {
    try {
      const token = await this.obterTokenInstalacao(
        opcoes.clientId,
        opcoes.privateKey,
        opcoes.installationId,
      );
      const headersPadrao = this.montarHeadersGithub(token);

      const query = encodeURIComponent(
        `org:aresta-climb is:issue in:body "issues/${opcoes.idIssueSentry}"`,
      );
      const resBusca = await this.fetchImpl(
        `https://api.github.com/search/issues?q=${query}`,
        { method: "GET", headers: headersPadrao },
      );

      if (!resBusca.ok) {
        const detalhe = await resBusca.text();
        return {
          sucesso: false,
          statusHttp: resBusca.status,
          issuesAtualizadas: 0,
          issuesEncontradas: 0,
          erro: `HTTP ${resBusca.status}: ${detalhe}`,
        };
      }

      const dadosBusca = (await resBusca.json()) as {
        items?: Array<{ number: number; repository_url: string; state?: string }>;
      };
      const itens = [...(dadosBusca.items ?? [])];

      // Complementa com o ponteiro fortemente consistente do SQLite do Durable Object (evita atraso da Search API)
      const registroSql = opcoes.repositorioIssuesCoordenador?.obter(
        `sentry:${opcoes.idIssueSentry}`,
      );
      if (registroSql && registroSql.numeroIssue > 0) {
        const repoUrlRegistro = `https://api.github.com/repos/${registroSql.repositorio}`;
        const jaPresente = itens.some(
          (i) => i.number === registroSql.numeroIssue && i.repository_url === repoUrlRegistro,
        );
        if (!jaPresente) {
          const resDireta = await this.fetchImpl(
            `${repoUrlRegistro}/issues/${registroSql.numeroIssue}`,
            { method: "GET", headers: headersPadrao },
          );
          if (resDireta.ok) {
            const dadosDireta = (await resDireta.json()) as { number?: number; state?: string };
            itens.push({
              number: dadosDireta.number ?? registroSql.numeroIssue,
              repository_url: repoUrlRegistro,
              state: dadosDireta.state,
            });
          }
        }
      }

      let atualizadas = 0;

      for (const item of itens) {
        if (item.state === opcoes.novoEstado) {
          continue;
        }
        const resPatch = await this.fetchImpl(`${item.repository_url}/issues/${item.number}`, {
          method: "PATCH",
          headers: { ...headersPadrao, "Content-Type": "application/json" },
          body: JSON.stringify({ state: opcoes.novoEstado }),
        });
        if (resPatch.ok) {
          atualizadas++;
        }
      }

      return {
        sucesso: true,
        statusHttp: 200,
        issuesAtualizadas: atualizadas,
        issuesEncontradas: itens.length,
      };
    } catch (erro: unknown) {
      const msg = erro instanceof Error ? erro.message : String(erro);
      return {
        sucesso: false,
        statusHttp: 0,
        issuesAtualizadas: 0,
        issuesEncontradas: 0,
        erro: msg,
      };
    }
  }

  async listarIssuesAbertasPorIdSentry(
    opcoes: OpcoesListarIssuesAbertasSentry,
  ): Promise<ResultadoListarIssuesAbertasSentry> {
    try {
      const token = await this.obterTokenInstalacao(
        opcoes.clientId,
        opcoes.privateKey,
        opcoes.installationId,
      );
      const resLista = await this.fetchImpl(
        `https://api.github.com/repos/${opcoes.repositorio}/issues?state=open&per_page=100`,
        { method: "GET", headers: this.montarHeadersGithub(token) },
      );
      if (!resLista.ok) {
        const detalhe = await resLista.text();
        return {
          sucesso: false,
          statusHttp: resLista.status,
          numerosIssuesAbertas: [],
          erro: `HTTP ${resLista.status} ao listar issues abertas: ${detalhe}`,
        };
      }
      const itens = (await resLista.json()) as IssueGithubResumida[];
      const marcador = `issues/${opcoes.idIssueSentry}`;
      const numerosIssuesAbertas = itens
        .filter(
          (item) =>
            !item.pull_request &&
            typeof item.number === "number" &&
            String(item.body ?? "").includes(marcador),
        )
        .map((item) => item.number)
        .sort((a, b) => a - b);

      return {
        sucesso: true,
        statusHttp: 200,
        numerosIssuesAbertas,
      };
    } catch (erro: unknown) {
      const msg = erro instanceof Error ? erro.message : String(erro);
      return {
        sucesso: false,
        statusHttp: 0,
        numerosIssuesAbertas: [],
        erro: msg,
      };
    }
  }

  async obterStepsFalhosWorkflowRun(
    opcoes: OpcoesObterStepsWorkflowGithub,
  ): Promise<ResultadoObterStepsWorkflowGithub> {
    try {
      const token = await this.obterTokenInstalacao(
        opcoes.clientId,
        opcoes.privateKey,
        opcoes.installationId,
      );

      const resJobs = await this.fetchImpl(
        `https://api.github.com/repos/${opcoes.repositorio}/actions/runs/${opcoes.runId}/jobs`,
        { method: "GET", headers: this.montarHeadersGithub(token) },
      );

      if (!resJobs.ok) {
        const detalhe = await resJobs.text();
        return {
          sucesso: false,
          statusHttp: resJobs.status,
          nomesStepsFalhos: [],
          erro: `HTTP ${resJobs.status}: ${detalhe}`,
        };
      }

      const dadosJobs = (await resJobs.json()) as {
        jobs?: Array<{ steps?: Array<{ name?: string; conclusion?: string }> }>;
      };
      const nomesStepsFalhos: string[] = [];
      for (const job of dadosJobs.jobs ?? []) {
        for (const step of job.steps ?? []) {
          if (
            (step.conclusion === "failure" ||
              step.conclusion === "timed_out" ||
              step.conclusion === "cancelled") &&
            step.name
          ) {
            nomesStepsFalhos.push(step.name);
          }
        }
      }

      return {
        sucesso: true,
        statusHttp: resJobs.status,
        nomesStepsFalhos,
      };
    } catch (erro: unknown) {
      const msg = erro instanceof Error ? erro.message : String(erro);
      return {
        sucesso: false,
        statusHttp: 0,
        nomesStepsFalhos: [],
        erro: msg,
      };
    }
  }

  async obterStatusWorkflowRecorrente(
    opcoes: OpcoesObterStatusWorkflowGithub,
  ): Promise<ResultadoObterStatusWorkflowGithub> {
    try {
      const token = await this.obterTokenInstalacao(
        opcoes.clientId,
        opcoes.privateKey,
        opcoes.installationId,
      );
      const headers = this.montarHeadersGithub(token);
      const arquivo = encodeURIComponent(opcoes.arquivoWorkflow);

      const resWf = await this.fetchImpl(
        `https://api.github.com/repos/${opcoes.repositorio}/actions/workflows/${arquivo}`,
        { method: "GET", headers },
      );
      if (!resWf.ok) {
        const detalhe = await resWf.text();
        return {
          sucesso: false,
          statusHttp: resWf.status,
          execucoesRecentes: [],
          erro: `HTTP ${resWf.status}: ${detalhe}`,
        };
      }
      const dadosWf = (await resWf.json()) as { state?: string };

      const params = new URLSearchParams({
        status: "completed",
        per_page: String(opcoes.limite ?? 5),
      });
      if (opcoes.branch) {
        params.set("branch", opcoes.branch);
      }
      if (opcoes.evento) {
        params.set("event", opcoes.evento);
      }

      const resRuns = await this.fetchImpl(
        `https://api.github.com/repos/${opcoes.repositorio}/actions/workflows/${arquivo}/runs?${params.toString()}`,
        { method: "GET", headers },
      );
      if (!resRuns.ok) {
        const detalhe = await resRuns.text();
        return {
          sucesso: false,
          statusHttp: resRuns.status,
          estadoWorkflow: dadosWf.state,
          execucoesRecentes: [],
          erro: `HTTP ${resRuns.status}: ${detalhe}`,
        };
      }

      const dadosRuns = (await resRuns.json()) as {
        workflow_runs?: Array<{
          id?: number | string;
          conclusion?: string | null;
          event?: string;
          created_at?: string;
          html_url?: string;
        }>;
      };

      const execucoesRecentes = (dadosRuns.workflow_runs ?? []).map((r) => ({
        id: r.id ?? "",
        conclusao: String(r.conclusion ?? ""),
        evento: String(r.event ?? ""),
        criadoEmIso: String(r.created_at ?? ""),
        htmlUrl: r.html_url,
      }));

      return {
        sucesso: true,
        statusHttp: resRuns.status,
        estadoWorkflow: dadosWf.state,
        execucoesRecentes,
      };
    } catch (erro: unknown) {
      const msg = erro instanceof Error ? erro.message : String(erro);
      return {
        sucesso: false,
        statusHttp: 0,
        execucoesRecentes: [],
        erro: msg,
      };
    }
  }

  async dispararWorkflowDispatch(
    opcoes: OpcoesDispararWorkflowGithub,
  ): Promise<ResultadoDispararWorkflowGithub> {
    try {
      const token = await this.obterTokenInstalacao(
        opcoes.clientId,
        opcoes.privateKey,
        opcoes.installationId,
      );
      const headersJson = {
        ...this.montarHeadersGithub(token),
        "Content-Type": "application/json",
      };
      const arquivo = encodeURIComponent(opcoes.arquivoWorkflow);
      const resposta = await this.fetchImpl(
        `https://api.github.com/repos/${opcoes.repositorio}/actions/workflows/${arquivo}/dispatches`,
        {
          method: "POST",
          headers: headersJson,
          body: JSON.stringify({ ref: opcoes.ref }),
        },
      );
      if (!resposta.ok) {
        const detalhe = await resposta.text();
        return {
          sucesso: false,
          statusHttp: resposta.status,
          erro: `HTTP ${resposta.status}: ${detalhe}`,
        };
      }
      return {
        sucesso: true,
        statusHttp: resposta.status,
      };
    } catch (erro: unknown) {
      const msg = erro instanceof Error ? erro.message : String(erro);
      return {
        sucesso: false,
        statusHttp: 0,
        erro: msg,
      };
    }
  }

  async fecharIssuesOperacionaisResolvidas(
    opcoes: OpcoesFecharIssuesOperacionais,
  ): Promise<ResultadoFecharIssuesOperacionais> {
    try {
      const token = await this.obterTokenInstalacao(
        opcoes.clientId,
        opcoes.privateKey,
        opcoes.installationId,
      );
      const headersPadrao = this.montarHeadersGithub(token);
      const headersJson = { ...headersPadrao, "Content-Type": "application/json" };

      const resLista = await this.fetchImpl(
        `https://api.github.com/repos/${opcoes.repositorio}/issues?state=open&per_page=100`,
        { method: "GET", headers: headersPadrao },
      );
      if (!resLista.ok) {
        const detalhe = await resLista.text();
        return {
          sucesso: false,
          statusHttp: resLista.status,
          issuesFechadas: 0,
          erro: `HTTP ${resLista.status} ao listar issues abertas: ${detalhe}`,
        };
      }

      const titulos = new Set(opcoes.titulosAlvo);
      const itensAbertos = (await resLista.json()) as Array<{
        number?: number;
        title?: string;
        pull_request?: unknown;
      }>;
      let issuesFechadas = 0;

      for (const item of itensAbertos) {
        if (item.pull_request || typeof item.number !== "number" || !item.title) {
          continue;
        }
        if (!titulos.has(item.title)) {
          continue;
        }

        await this.fetchImpl(
          `https://api.github.com/repos/${opcoes.repositorio}/issues/${item.number}/comments`,
          {
            method: "POST",
            headers: headersJson,
            body: JSON.stringify({ body: opcoes.comentarioResolucao }),
          },
        );
        const resPatch = await this.fetchImpl(
          `https://api.github.com/repos/${opcoes.repositorio}/issues/${item.number}`,
          {
            method: "PATCH",
            headers: headersJson,
            body: JSON.stringify({ state: "closed", state_reason: "completed" }),
          },
        );
        if (resPatch.ok) {
          issuesFechadas++;
        }
      }

      return {
        sucesso: true,
        statusHttp: 200,
        issuesFechadas,
      };
    } catch (erro: unknown) {
      const msg = erro instanceof Error ? erro.message : String(erro);
      return {
        sucesso: false,
        statusHttp: 0,
        issuesFechadas: 0,
        erro: msg,
      };
    }
  }
}

/**
 * Implementação persistente da fila de retentativas utilizando Cloudflare KV (`FILA_RETENTATIVAS_ALERTAS`).
 */
export class FilaRetentativasKv implements InterfaceFilaRetentativas {
  private readonly kv: KvNamespaceCompativel;
  private static readonly PREFIXO = "retentativa:";
  private static readonly TTL_SEGUNDOS = 86400;

  constructor(kv: KvNamespaceCompativel) {
    this.kv = kv;
  }

  async enfileirar(item: ItemFilaRetentativa): Promise<void> {
    await this.kv.put(
      `${FilaRetentativasKv.PREFIXO}${item.id}`,
      JSON.stringify(item),
      { expirationTtl: FilaRetentativasKv.TTL_SEGUNDOS },
    );
  }

  async listarPendentes(): Promise<ItemFilaRetentativa[]> {
    const listagem = await this.kv.list({ prefix: FilaRetentativasKv.PREFIXO });
    const itens: ItemFilaRetentativa[] = [];
    for (const chave of listagem.keys) {
      const bruto = await this.kv.get(chave.name);
      if (bruto) {
        itens.push(JSON.parse(bruto) as ItemFilaRetentativa);
      }
    }
    return itens;
  }

  async remover(id: string): Promise<void> {
    await this.kv.delete(`${FilaRetentativasKv.PREFIXO}${id}`);
  }
}

/**
 * Calcula a assinatura HMAC-SHA256 em hexadecimal para validação de webhooks.
 */
export async function assinarHmacSha256Hex(
  segredo: string,
  corpoBruto: string,
): Promise<string> {
  const codificador = new TextEncoder();
  const chave = await crypto.subtle.importKey(
    "raw",
    codificador.encode(segredo),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const assinaturaBuffer = await crypto.subtle.sign(
    "HMAC",
    chave,
    codificador.encode(corpoBruto),
  );
  return Array.from(new Uint8Array(assinaturaBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function compararTempoConstante(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diferenca = 0;
  for (let i = 0; i < a.length; i++) {
    diferenca |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diferenca === 0;
}

interface NotificacaoClassificada {
  categoria: CategoriaCanalAlerta;
  prioridadeNtfy: 1 | 2 | 3 | 4 | 5;
  assuntoFallback: string;
  texto: string;
  urlOrigem?: string;
  urlDiscussaoGithub?: string;
  dadosIssueOperacional?: {
    repositorio: string;
    titulo: string;
    corpo: string;
    labels: string[];
  };
}

const REGEX_LINK_SENTRY =
  /https:\/\/[a-zA-Z0-9.-]*sentry\.io(?:\/organizations\/[^/\s]+)?\/issues\/([0-9]+)(?:\/[^\s)]*)?/;

function extrairLinkSentryDoCorpo(corpoIssue: string): string | null {
  const match = corpoIssue.match(REGEX_LINK_SENTRY);
  return match ? match[0] : null;
}

function extrairIdIssueSentryDoCorpo(corpoIssue: string): string | null {
  const match = corpoIssue.match(REGEX_LINK_SENTRY);
  return match ? match[1] : null;
}

const filasSerializacaoPorChave = new Map<string, Promise<void>>();

/**
 * Serializa dentro do isolate execuções concorrentes sobre a mesma chave (ex.: mesma Issue do Sentry),
 * impedindo que webhooks simultâneos (`issue.created` e `event_alert.triggered`) disputem criação no GitHub.
 */
async function executarSerializadoPorChave<T>(
  chave: string,
  tarefa: () => Promise<T>,
): Promise<T> {
  const anterior = filasSerializacaoPorChave.get(chave) ?? Promise.resolve();
  let liberar!: () => void;
  const atual = new Promise<void>((resolve) => {
    liberar = resolve;
  });
  const proximaFila = anterior.then(() => atual);
  filasSerializacaoPorChave.set(chave, proximaFila);

  await anterior;
  try {
    return await tarefa();
  } finally {
    liberar();
    if (filasSerializacaoPorChave.get(chave) === proximaFila) {
      filasSerializacaoPorChave.delete(chave);
    }
  }
}

function extrairNomesLabelsNormalizados(labelsBrutas: unknown): Set<string> {
  const conjunto = new Set<string>();
  if (!Array.isArray(labelsBrutas)) {
    return conjunto;
  }
  for (const l of labelsBrutas) {
    const nome = String(typeof l === "string" ? l : l?.name ?? "").toLowerCase().trim();
    if (nome) {
      conjunto.add(nome);
    }
  }
  return conjunto;
}

function ehBranchProducaoOuRelease(branch: string): boolean {
  return branch === "main" || branch === "master" || branch.startsWith("v");
}

const PREFIXO_STEP_VALIDACAO_PR = "[VALIDACAO_PR]";

/**
 * Allowlist explícita de workflows de produção/infraestrutura cujo impacto justifica
 * alerta imediato no canal `incidentes_prod` (prioridade 5, P0).
 */
function ehWorkflowCriticoProducao(
  repositorio: string,
  nomeWorkflow: string,
  caminhoWorkflow: string,
  branch: string,
): boolean {
  const caminhoNormalizado = caminhoWorkflow.toLowerCase();
  if (repositorio === "aresta-climb/aresta_db") {
    const ehDeploy =
      caminhoNormalizado.endsWith("/deploy.yml") ||
      caminhoNormalizado === "deploy.yml" ||
      nomeWorkflow === "Deploy para Cloudflare R2 e D1" ||
      nomeWorkflow === "Compilar e Publicar Catálogo R2";
    if (ehDeploy) {
      return true;
    }
    const ehMonitorRelease =
      caminhoNormalizado.endsWith("/monitor-release-editor.yml") ||
      caminhoNormalizado === "monitor-release-editor.yml" ||
      nomeWorkflow === "Monitor de Release do Editor";
    return ehMonitorRelease && ehBranchProducaoOuRelease(branch);
  }
  if (repositorio === "aresta-climb/aresta_backend") {
    const ehSmokeBorda =
      caminhoNormalizado.endsWith("/smoke-pos-deploy-borda.yml") ||
      caminhoNormalizado === "smoke-pos-deploy-borda.yml" ||
      nomeWorkflow === "Smoke Sintético Pós-Deploy na Borda (Read-Only)";
    return ehSmokeBorda && ehBranchProducaoOuRelease(branch);
  }
  return false;
}

/**
 * Allowlist explícita dos workflows de PR comunitário do `aresta_db` cujo erro interno
 * bloqueia contribuidores ou a integração de croquis (`pr-db-validator.yml` e `pr-integrator.yml`).
 */
function ehWorkflowPrCriticoArestaDb(
  repositorio: string,
  nomeWorkflow: string,
  caminhoWorkflow: string,
): boolean {
  if (repositorio !== "aresta-climb/aresta_db") {
    return false;
  }
  const caminhoNormalizado = caminhoWorkflow.toLowerCase();
  return (
    /pr-(db-validator|integrator)\.yml$/.test(caminhoNormalizado) ||
    nomeWorkflow === "Validador do Database (PR)" ||
    nomeWorkflow === "Integrador de Pull Requests"
  );
}

/**
 * Identifica execuções dinâmicas automatizadas do Dependabot (que o GitHub reporta em `main`)
 * para ignorá-las sem abrir Issues nem disparar alertas.
 */
function ehWorkflowDependabot(
  caminhoWorkflow: string,
  eventoGatilho: string,
  loginAtor: string,
): boolean {
  const caminho = caminhoWorkflow.toLowerCase();
  return (
    caminho.startsWith("dynamic/dependabot") ||
    (eventoGatilho.toLowerCase() === "dynamic" && loginAtor.toLowerCase() === "dependabot[bot]")
  );
}

function obterFilaRetentativas(env: AmbienteAlertas): InterfaceFilaRetentativas | null {
  if (env.filaRetentativas) {
    return env.filaRetentativas;
  }
  if (env.FILA_RETENTATIVAS_ALERTAS) {
    return new FilaRetentativasKv(env.FILA_RETENTATIVAS_ALERTAS);
  }
  return null;
}

function obterClienteGithubApp(env: AmbienteAlertas): InterfaceClienteGithubApp | null {
  if (env.clienteGithubApp) {
    return env.clienteGithubApp;
  }
  if (
    env.ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID &&
    env.ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY &&
    env.ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID
  ) {
    return new ClienteGithubAppHttp(env.fetchFn);
  }
  return null;
}

function obterVerificadorLojas(env: AmbienteAlertas): InterfaceVerificadorLojasPublicacao {
  if (env.verificadorLojas) {
    return env.verificadorLojas;
  }
  const appStoreIdsPorBundle = env.APPSTORE_APP_IDS_JSON
    ? (JSON.parse(env.APPSTORE_APP_IDS_JSON) as Record<string, string>)
    : undefined;
  return new VerificadorLojasPublicacaoHttp({
    googlePlayServiceAccountJson: env.ANDROID_PLAY_STORE_CONFIG_JSON_VIEW_ONLY,
    appStoreKeyId: env.APPSTORE_KEY_ID,
    appStoreIssuerId: env.APPSTORE_ISSUER_ID,
    appStorePrivateKey: env.APPSTORE_PRIVATE_KEY,
    appStoreIdsPorBundle,
    kvCache: env.FILA_RETENTATIVAS_ALERTAS,
  });
}

/**
 * Classifica e formata um webhook organizacional do GitHub (`workflow_run`, `check_run`, `status`, `issues`, `pull_request`)
 * roteando entre `incidentes_prod`, `bugs_pre_prod` e `comunidade_prs`.
 */
async function classificarWebhookGithub(
  eventoGithub: string,
  payload: Record<string, any>,
  env: AmbienteAlertas,
  ehBotSender: boolean,
): Promise<NotificacaoClassificada | null> {
  const acao = String(payload?.action || "");
  const repositorio = payload?.repository?.full_name || "aresta-climb/aresta_app";

  // 1a. Execução de Workflow do GitHub Actions
  if (eventoGithub === "workflow_run" && acao === "completed") {
    const execucao = payload?.workflow_run;
    const conclusao = String(execucao?.conclusion || "");
    const branch = String(execucao?.head_branch || "");
    const nomeWorkflow = String(execucao?.name || "Pipeline CI/CD");
    const caminhoWorkflow = String(execucao?.path || "");
    const urlRun = String(execucao?.html_url || "");
    const tituloExecucao = String(execucao?.display_title || "").trim();
    const eventoGatilho = String(execucao?.event || "").trim();
    const commitMsg = String(execucao?.head_commit?.message || "").split("\n")[0];
    const autor = String(execucao?.head_commit?.author?.name || "N/A");
    const loginAtor = String(execucao?.actor?.login || payload?.sender?.login || "");
    const ehFalhaDireta =
      conclusao === "failure" || conclusao === "timed_out" || conclusao === "startup_failure";
    const ehCancelamentoAgendado =
      conclusao === "cancelled" &&
      eventoGatilho === "schedule" &&
      ehBranchProducaoOuRelease(branch);

    if (
      (!ehFalhaDireta && !ehCancelamentoAgendado) ||
      ehWorkflowDependabot(caminhoWorkflow, eventoGatilho, loginAtor)
    ) {
      return null;
    }

    const clienteGithub = obterClienteGithubApp(env);
    const runId = execucao?.id;

    if (ehCancelamentoAgendado) {
      const arquivoWorkflow = extrairNomeArquivoWorkflow(caminhoWorkflow);
      if (!clienteGithub?.obterStatusWorkflowRecorrente || !arquivoWorkflow) {
        return null;
      }
      const resHistorico = await clienteGithub.obterStatusWorkflowRecorrente({
        clientId: env.ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID || "",
        privateKey: env.ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY || "",
        installationId: env.ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID || "",
        repositorio,
        arquivoWorkflow,
        branch,
        evento: "schedule",
        limite: 5,
      });
      if (!resHistorico.sucesso) {
        await relatarErroSentry(
          new Error(
            `Falha ao consultar histórico de cancelamentos agendados (${repositorio}/${arquivoWorkflow})`,
          ),
          {
            dsn: env.SENTRY_DSN,
            servico: "aresta-alertas-worker",
            nivel: "error",
            tags: {
              etapa: "consultar_historico_cancelamento_schedule",
              repositorio,
              status_http: String(resHistorico.statusHttp),
            },
            extras: { repositorio, arquivoWorkflow, runId, erro: resHistorico.erro },
          },
          env.relatorSentry ?? relatorSentryPadrao,
        );
        return null;
      }
      if (!atingiuMinimoFalhasConsecutivasCancelamento(resHistorico.execucoesRecentes, runId ?? "")) {
        return null;
      }
    }

    const ehCriticoProd = ehWorkflowCriticoProducao(
      repositorio,
      nomeWorkflow,
      caminhoWorkflow,
      branch,
    );
    const ehPrCriticoDb = ehWorkflowPrCriticoArestaDb(
      repositorio,
      nomeWorkflow,
      caminhoWorkflow,
    );
    const ehFalhaBranchCritica = ehBranchProducaoOuRelease(branch);

    if (!ehCriticoProd && !ehPrCriticoDb && !ehFalhaBranchCritica) {
      return null;
    }

    let nomesStepsFalhos: string[] = [];
    let erroConsultaSteps = "";

    if (clienteGithub?.obterStepsFalhosWorkflowRun && runId !== undefined) {
      const resSteps = await clienteGithub.obterStepsFalhosWorkflowRun({
        clientId: env.ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID || "",
        privateKey: env.ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY || "",
        installationId: env.ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID || "",
        repositorio,
        runId,
      });
      if (resSteps.sucesso) {
        nomesStepsFalhos = resSteps.nomesStepsFalhos;
      } else {
        erroConsultaSteps = resSteps.erro || `HTTP ${resSteps.statusHttp}`;
        await relatarErroSentry(
          new Error(
            `Falha ao consultar steps falhos de workflow no GitHub (${repositorio})`,
          ),
          {
            dsn: env.SENTRY_DSN,
            servico: "aresta-alertas-worker",
            nivel: "error",
            tags: {
              etapa: "obter_steps_workflow_run",
              repositorio,
              status_http: String(resSteps.statusHttp),
            },
            extras: { repositorio, runId, nomeWorkflow, branch, erro: erroConsultaSteps },
          },
          env.relatorSentry ?? relatorSentryPadrao,
        );
      }
    } else if (ehPrCriticoDb && runId !== undefined) {
      erroConsultaSteps = "cliente GitHub App não configurado";
      await relatarErroSentry(
        new Error(
          `Cliente GitHub App ausente ao consultar steps do workflow de PR '${nomeWorkflow}' em ${repositorio}`,
        ),
        {
          dsn: env.SENTRY_DSN,
          servico: "aresta-alertas-worker",
          nivel: "error",
          tags: {
            etapa: "obter_steps_workflow_run",
            repositorio,
            status_http: "sem_cliente",
          },
          extras: { repositorio, runId, nomeWorkflow, branch },
        },
        env.relatorSentry ?? relatorSentryPadrao,
      );
    }

    const resumoSteps = nomesStepsFalhos.length > 0
      ? nomesStepsFalhos.join(", ")
      : erroConsultaSteps
        ? `${conclusao} (falha ao consultar steps: ${erroConsultaSteps})`
        : conclusao;

    if (ehPrCriticoDb) {
      const apenasRecusaLegitima =
        conclusao !== "startup_failure" &&
        conclusao !== "timed_out" &&
        nomesStepsFalhos.length > 0 &&
        nomesStepsFalhos.every((nome) => nome.startsWith(PREFIXO_STEP_VALIDACAO_PR));
      if (apenasRecusaLegitima) {
        return null;
      }
    }

    const ehCriticoP0 = ehCriticoProd || ehPrCriticoDb;
    const prefixoTitulo = ehCriticoProd
      ? "🚨 [FALHA DE DEPLOY/CI]"
      : ehPrCriticoDb
        ? "🚨 [ERRO NO WORKFLOW DE PR]"
        : "🧪 [FALHA DE CI PRÉ-PROD]";

    return {
      categoria: ehCriticoP0 ? "incidentes_prod" : "bugs_pre_prod",
      prioridadeNtfy: ehCriticoP0 ? 5 : 2,
      assuntoFallback: `[CONTINGÊNCIA ALERTA] ${prefixoTitulo} ${nomeWorkflow} em ${repositorio}`,
      urlOrigem: urlRun || undefined,
      texto: [
        `*${prefixoTitulo} ${repositorio}: ${nomeWorkflow} (\`${branch}\`)*`,
        `• *Repositório:* \`${repositorio}\``,
        `• *Workflow:* ${nomeWorkflow} (\`${branch}\`)`,
        ...(tituloExecucao ? [`• *Execução:* ${tituloExecucao}`] : []),
        ...(eventoGatilho ? [`• *Evento:* \`${eventoGatilho}\``] : []),
        `• *Etapa(s) com Erro:* ${resumoSteps}`,
        `• *Commit:* ${commitMsg} (${autor})`,
        `• *Logs da Execução:* ${urlRun}`,
      ].join("\n"),
      dadosIssueOperacional: {
        repositorio,
        titulo: `${prefixoTitulo} ${nomeWorkflow} (${branch})`,
        corpo: [
          `### ${prefixoTitulo} no GitHub Actions`,
          "",
          `- **Repositório:** \`${repositorio}\``,
          `- **Workflow:** ${nomeWorkflow} (\`${branch}\`)`,
          ...(tituloExecucao ? [`- **Execução:** ${tituloExecucao}`] : []),
          ...(eventoGatilho ? [`- **Evento:** \`${eventoGatilho}\``] : []),
          `- **Etapa(s) com Erro:** ${resumoSteps}`,
          `- **Commit:** ${commitMsg} (${autor})`,
          `- **Logs da Execução:** ${urlRun}`,
        ].join("\n"),
        labels: ehCriticoP0
          ? ["origem:producao", "emergencia", "prioridade:p0-critica"]
          : ["origem:teste", "bug", "prioridade:p2-media"],
      },
    };
  }

  // 1b. Falha de Deploy externo via Check Run (Cloudflare Pages / Workers Builds) -> bugs_pre_prod (prio 2 silencioso)
  if (eventoGithub === "check_run" && acao === "completed") {
    const checkRun = payload?.check_run;
    const conclusao = checkRun?.conclusion;
    const slugApp = String(checkRun?.app?.slug || "");
    const branch = String(checkRun?.check_suite?.head_branch || "");

    if (
      conclusao === "failure" &&
      slugApp !== "github-actions" &&
      ehBranchProducaoOuRelease(branch)
    ) {
      const nomeCheck = String(checkRun?.name || "");
      const urlDetalhes = String(checkRun?.details_url || "");
      const commitMsg = String(checkRun?.check_suite?.head_commit?.message || "").split("\n")[0];
      const autor = String(checkRun?.check_suite?.head_commit?.author?.name || "");

      return {
        categoria: "bugs_pre_prod",
        prioridadeNtfy: 2,
        assuntoFallback: `[CONTINGÊNCIA ALERTA] 🧪 Falha de Deploy Pré-Prod em ${repositorio}: ${nomeCheck}`,
        urlOrigem: urlDetalhes,
        texto: [
          `*🧪 [FALHA DE DEPLOY PRÉ-PROD] ${repositorio}: ${nomeCheck} (\`${branch}\`)*`,
          `• *Repositório:* \`${repositorio}\``,
          `• *Serviço / Check:* ${nomeCheck} (\`${branch}\`)`,
          `• *Commit:* ${commitMsg} (${autor})`,
          `• *Logs do Deploy:* ${urlDetalhes}`,
        ].join("\n"),
        dadosIssueOperacional: {
          repositorio,
          titulo: `🧪 [FALHA DE DEPLOY PRÉ-PROD] ${nomeCheck} (${branch})`,
          corpo: [
            "### 🧪 Falha de Deploy Pré-Prod (Check Run)",
            "",
            `- **Repositório:** \`${repositorio}\``,
            `- **Serviço / Check:** ${nomeCheck} (\`${branch}\`)`,
            `- **Commit:** ${commitMsg} (${autor})`,
            `- **Logs do Deploy:** ${urlDetalhes}`,
          ].join("\n"),
          labels: ["origem:teste", "bug", "prioridade:p2-media"],
        },
      };
    }
    return null;
  }

  // 1c. Falha de Deploy externo via Commit Status (Vercel) -> bugs_pre_prod (prio 2 silencioso)
  if (eventoGithub === "status") {
    const estado = String(payload?.state || "");
    const descricao = String(payload?.description || "");
    const branchesLista: Array<{ name?: string }> = Array.isArray(payload?.branches)
      ? payload.branches
      : [];
    const branchCritica = branchesLista
      .map((b) => String(b?.name || ""))
      .find((nome) => ehBranchProducaoOuRelease(nome));

    if (
      (estado === "failure" || estado === "error") &&
      !descricao.toLowerCase().includes("canceled") &&
      branchCritica
    ) {
      const contexto = String(payload?.context || "");
      const urlAlvo = String(payload?.target_url || "");
      const commitMsg = String(payload?.commit?.commit?.message || "").split("\n")[0];
      const autor = String(payload?.commit?.commit?.author?.name || "");

      return {
        categoria: "bugs_pre_prod",
        prioridadeNtfy: 2,
        assuntoFallback: `[CONTINGÊNCIA ALERTA] 🧪 Falha de Deploy Pré-Prod (${contexto}) em ${repositorio}`,
        urlOrigem: urlAlvo,
        texto: [
          `*🧪 [FALHA DE DEPLOY PRÉ-PROD] (${contexto}) em ${repositorio} (\`${branchCritica}\`)*`,
          `• *Repositório:* \`${repositorio}\``,
          `• *Provedor:* ${contexto} (\`${branchCritica}\`)`,
          `• *Detalhe:* ${descricao}`,
          `• *Commit:* ${commitMsg} (${autor})`,
          `• *Logs do Deploy:* ${urlAlvo}`,
        ].join("\n"),
        dadosIssueOperacional: {
          repositorio,
          titulo: `🧪 [FALHA DE DEPLOY PRÉ-PROD] ${contexto} (${branchCritica})`,
          corpo: [
            `### 🧪 Falha de Deploy Pré-Prod (${contexto})`,
            "",
            `- **Repositório:** \`${repositorio}\``,
            `- **Provedor:** ${contexto} (\`${branchCritica}\`)`,
            `- **Detalhe:** ${descricao}`,
            `- **Commit:** ${commitMsg} (${autor})`,
            `- **Logs do Deploy:** ${urlAlvo}`,
          ].join("\n"),
          labels: ["origem:teste", "bug", "prioridade:p2-media"],
        },
      };
    }
    return null;
  }

  // 2. Issue aberta ou reaberta
  if (eventoGithub === "issues" && (acao === "opened" || acao === "reopened")) {
    const issue = payload?.issue;
    const labels = extrairNomesLabelsNormalizados(issue?.labels);
    const ehEmergencia = labels.has("emergencia") || labels.has("emergência");
    const possuiOrigemSentry =
      labels.has("origem:producao") || labels.has("origem:teste") || labels.has("origem:dev");
    const titulo = String(issue?.title || "Issue");
    const corpo = String(issue?.body || "");
    const linkSentry = extrairLinkSentryDoCorpo(corpo);

    // Suprime notificações duplicadas de Issues criadas ou reabertas automaticamente pelo próprio Worker
    if (
      acao === "opened" &&
      (ehEmergencia ||
        possuiOrigemSentry ||
        titulo.startsWith("🔴 [FALHA DE") ||
        titulo.startsWith("🚨 ["))
    ) {
      return null;
    }
    if (acao === "reopened" && ehBotSender && (linkSentry || possuiOrigemSentry || ehEmergencia)) {
      return null;
    }

    const numero = issue?.number;
    const urlIssue = String(issue?.html_url || "");
    const ehFatal = labels.has("severidade:fatal") || ehEmergencia;

    if (labels.has("origem:producao") || ehEmergencia) {
      return {
        categoria: "incidentes_prod",
        prioridadeNtfy: ehFatal ? 5 : 4,
        assuntoFallback: `[CONTINGÊNCIA ALERTA] 🚨 Incidente #${numero} em ${repositorio}`,
        urlDiscussaoGithub: urlIssue || undefined,
        urlOrigem: linkSentry || undefined,
        texto: [
          `🚨 *[INCIDENTE REABERTO #${numero}] ${titulo}*`,
          `• *Repositório:* \`${repositorio}\` (#${numero})`,
          `• *GitHub Issue:* ${urlIssue}`,
          ...(linkSentry ? [`• *Investigação Sentry:* ${linkSentry}`] : []),
        ].join("\n"),
      };
    }

    if (labels.has("origem:teste") || labels.has("origem:dev") || linkSentry) {
      const prio: 2 | 3 = labels.has("origem:dev") ? 2 : 3;
      return {
        categoria: "bugs_pre_prod",
        prioridadeNtfy: prio,
        assuntoFallback: `[CONTINGÊNCIA ALERTA] 🧪 Bug Pré-Prod #${numero} em ${repositorio}`,
        urlDiscussaoGithub: urlIssue || undefined,
        urlOrigem: linkSentry || undefined,
        texto: [
          `🧪 *[BUG PRÉ-PROD #${numero}] ${titulo}*`,
          `• *Repositório:* \`${repositorio}\` (#${numero})`,
          `• *GitHub Issue:* ${urlIssue}`,
          ...(linkSentry ? [`• *Investigação Sentry:* ${linkSentry}`] : []),
        ].join("\n"),
      };
    }

    // Feedbacks do App (app-feedback) e Issues manuais da comunidade -> Canal 3 (comunidade_prs)
    const prefixo = acao === "reopened" ? "🔄 *[ISSUE REABERTA" : "💬 *[NOVA ISSUE";
    return {
      categoria: "comunidade_prs",
      prioridadeNtfy: 3,
      assuntoFallback: `[CONTINGÊNCIA ALERTA] 💬 Issue #${numero} em ${repositorio}`,
      urlDiscussaoGithub: urlIssue || undefined,
      texto: [
        `${prefixo} #${numero}] ${titulo}*`,
        `• *Repositório:* \`${repositorio}\` (#${numero})`,
        `• *Título:* ${titulo}`,
        `• *GitHub Issue:* ${urlIssue}`,
      ].join("\n"),
    };
  }

  // 3. Pull Request aberto ou reaberto -> Canal 3 (comunidade_prs)
  if (eventoGithub === "pull_request" && (acao === "opened" || acao === "reopened")) {
    const pr = payload?.pull_request;
    const numero = pr?.number;
    const titulo = pr?.title || "Pull Request";
    const urlPr = pr?.html_url || "";
    const autor = pr?.user?.login || "colaborador";
    const prefixoGist = acao === "reopened" ? "🔄 *[PR REABERTO" : "🔀 *[NOVO PR";

    return {
      categoria: "comunidade_prs",
      prioridadeNtfy: 3,
      assuntoFallback: `[CONTINGÊNCIA ALERTA] 🔀 PR #${numero} em ${repositorio}`,
      urlDiscussaoGithub: urlPr || undefined,
      texto: [
        `${prefixoGist} #${numero}] ${titulo}*`,
        `• *Repositório:* \`${repositorio}\` (#${numero})`,
        `• *Título:* ${titulo}`,
        `• *Autor:* \`${autor}\``,
        `• *Revisar PR:* ${urlPr}`,
      ].join("\n"),
    };
  }

  return null;
}

function construirOpcoesEnvioNtfy(
  notificacao: NotificacaoClassificada,
  canalCfg: ConfiguracaoCanalDestino,
  env: AmbienteAlertas,
  urlMensagemDiscord?: string,
): OpcoesEnvioNtfy {
  const primeiraLinhaLimpa = notificacao.texto
    .split("\n")[0]
    .replace(/\*/g, "")
    .replace(/`/g, "")
    .trim();
  const corpoDemaisLinhas = notificacao.texto
    .split("\n")
    .slice(1)
    .join("\n")
    .replace(/\*/g, "")
    .trim();

  const acoes: AcaoNtfy[] = [];
  if (urlMensagemDiscord) {
    acoes.push({ action: "view", label: "Discord", url: urlMensagemDiscord });
  }
  if (notificacao.urlDiscussaoGithub) {
    acoes.push({ action: "view", label: "GitHub", url: notificacao.urlDiscussaoGithub });
  }
  if (
    notificacao.urlOrigem &&
    notificacao.urlOrigem !== notificacao.urlDiscussaoGithub
  ) {
    acoes.push({ action: "view", label: "Sentry", url: notificacao.urlOrigem });
  }

  return {
    urlBase: env.NTFY_BASE_URL || "https://ntfy.arestaclimb.com",
    topico: canalCfg.topicoNtfy!,
    titulo: `Aresta Climb • ${primeiraLinhaLimpa}`,
    mensagem: corpoDemaisLinhas || primeiraLinhaLimpa,
    prioridade: notificacao.prioridadeNtfy,
    tags: canalCfg.tagsNtfy,
    iconeUrl: canalCfg.iconeUrl,
    urlClique: notificacao.urlDiscussaoGithub || notificacao.urlOrigem || urlMensagemDiscord,
    acoes: acoes.length > 0 ? acoes : undefined,
    tokenApi: env.NTFY_API_TOKEN,
  };
}

async function despacharNotificacaoComFallback(
  notificacao: NotificacaoClassificada,
  env: AmbienteAlertas,
): Promise<Response> {
  const fila = obterFilaRetentativas(env);
  const clienteGithub = obterClienteGithubApp(env);

  if (notificacao.dadosIssueOperacional && clienteGithub) {
    // 0. Criação de Issue operacional (Spikes de métrica e falhas de CI/Deploy)
    const dadosIssue = notificacao.dadosIssueOperacional;
    const resIssue = await clienteGithub.criarIssueEmergencia({
      clientId: env.ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID || "",
      privateKey: env.ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY || "",
      installationId: env.ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID || "",
      repositorio: dadosIssue.repositorio,
      titulo: dadosIssue.titulo,
      corpo: dadosIssue.corpo,
      labels: dadosIssue.labels,
    });

    if (resIssue.sucesso && resIssue.urlIssue) {
      notificacao.urlDiscussaoGithub = resIssue.urlIssue;
      notificacao.texto += `\n• *Discussão GitHub:* ${resIssue.urlIssue} (#${resIssue.numeroIssue})`;
    } else {
      notificacao.texto +=
        `\n• *Discussão GitHub:* ⚠️ Falha ao criar Issue automaticamente (${resIssue.erro || `HTTP ${resIssue.statusHttp}`}). Nova tentativa agendada.`;
      if (fila) {
        await fila.enfileirar({
          id: `issue-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          tipo: "criar_issue_emergencia",
          criadoEmIso: new Date().toISOString(),
          tentativas: 1,
          dadosIssue: {
            ...dadosIssue,
            textoAlertaBase: notificacao.texto,
          },
        });
      }
    }
  }

  const canalCfg = obterConfiguracaoCanal(notificacao.categoria, env);
  const modoCanal = env.CANAL_ALERTAS_ATIVO || "ambos";
  const permiteDiscord = modoCanal === "discord" || modoCanal === "ambos";
  const permiteWaha = modoCanal === "whatsapp" || modoCanal === "ambos";
  const wahaAtivo = Boolean(env.WAHA_BASE_URL && env.WAHA_API_KEY && canalCfg.chatIdWaha);

  const canaisSucesso: string[] = [];
  const motivosFalha: string[] = [];
  let urlMensagemDiscord: string | undefined;

  if (permiteDiscord && canalCfg.urlDiscord) {
    const textoDiscord = formatarTextoMuralDiscord(notificacao.texto);
    const clienteDiscord = env.clienteDiscord || new ClienteDiscordHttp();
    const resultadoDiscord = await clienteDiscord.enviarMensagemWebhook({
      urlWebhook: canalCfg.urlDiscord,
      texto: textoDiscord,
      avatarUrl: canalCfg.iconeUrl,
    });
    if (resultadoDiscord.sucesso) {
      canaisSucesso.push("discord");
      urlMensagemDiscord = resultadoDiscord.urlMensagem;
    } else {
      motivosFalha.push(
        `Discord falhou: ${resultadoDiscord.erro || `Status HTTP ${resultadoDiscord.statusHttp}`}`,
      );
      if (fila) {
        await fila.enfileirar({
          id: `discord-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          tipo: "enviar_notificacao_discord",
          criadoEmIso: new Date().toISOString(),
          tentativas: 1,
          dadosDiscord: {
            categoria: notificacao.categoria,
            texto: textoDiscord,
          },
        });
      }
    }
  }

  if (canalCfg.topicoNtfy) {
    const opcoesNtfy = construirOpcoesEnvioNtfy(
      notificacao,
      canalCfg,
      env,
      urlMensagemDiscord,
    );
    const clienteNtfy = env.clienteNtfy || new ClienteNtfyHttp();
    const resultadoNtfy = await clienteNtfy.enviarNotificacaoPush(opcoesNtfy);
    if (resultadoNtfy.sucesso) {
      canaisSucesso.push("ntfy");
    } else {
      const detalheErroNtfy = resultadoNtfy.erro || `Status HTTP ${resultadoNtfy.statusHttp}`;
      motivosFalha.push(`ntfy falhou: ${detalheErroNtfy}`);
      if (fila) {
        await fila.enfileirar({
          id: `ntfy-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          tipo: "enviar_notificacao_ntfy",
          criadoEmIso: new Date().toISOString(),
          tentativas: 1,
          dadosNtfy: opcoesNtfy,
        });
      }
    }
  }

  if (permiteWaha && wahaAtivo && canalCfg.chatIdWaha) {
    const clienteWaha = env.clienteWaha || new ClienteWahaHttp();
    const resultadoWaha = await clienteWaha.enviarMensagemGrupo({
      urlBase: env.WAHA_BASE_URL!,
      chaveApi: env.WAHA_API_KEY!,
      chatId: canalCfg.chatIdWaha,
      texto: notificacao.texto,
      sessao: env.WAHA_SESSION,
      cfAccessClientId: env.WAHA_CF_ACCESS_CLIENT_ID,
      cfAccessClientSecret: env.WAHA_CF_ACCESS_CLIENT_SECRET,
    });
    if (resultadoWaha.sucesso) {
      canaisSucesso.push("whatsapp_waha");
    } else {
      motivosFalha.push(
        `WAHA falhou: ${resultadoWaha.erro || `Status HTTP ${resultadoWaha.statusHttp}`}`,
      );
    }
  }

  if (canaisSucesso.length > 0) {
    return new Response(
      JSON.stringify({ ok: true, entregueVia: canaisSucesso.join("+") }),
      {
        status: 200,
        headers: { ...CABECALHOS_PADRAO, "Content-Type": "application/json" },
      },
    );
  }

  const clienteResend = env.clienteResend || new ClienteResendHttp(env.fetchFn);
  const motivoConsolidado = motivosFalha.length > 0
    ? motivosFalha.join(" | ")
    : "Nenhum canal primário (Discord, ntfy ou WAHA) configurado no ambiente.";

  const resultadoResend = await clienteResend.enviarEmailFallback({
    chaveApi: env.RESEND_API_KEY,
    remetente: env.EMAIL_REMETENTE_ALERTA || "alerta@login.arestaclimb.com",
    destinatario: env.EMAIL_DESTINATARIO_FALLBACK || "contato@arestaclimb.com",
    assunto: notificacao.assuntoFallback,
    texto: notificacao.texto,
    motivoFalhaWaha: motivoConsolidado,
  });

  await relatarErroSentry(
    new Error(
      resultadoResend.sucesso
        ? `Contingência Resend acionada no roteador de alertas: ${motivoConsolidado}`
        : `Falha no fallback Resend (HTTP ${resultadoResend.statusHttp}) após queda dos canais primários: ${motivoConsolidado}`,
    ),
    {
      dsn: env.SENTRY_DSN,
      servico: "aresta-alertas-worker",
      ambiente: env.SENTRY_ENVIRONMENT || "producao",
      nivel: resultadoResend.sucesso ? "warning" : "error",
      fingerprint: [
        "alertas-worker",
        resultadoResend.sucesso ? "fallback-resend-acionado" : "fallback-resend-falhou",
      ],
      tags: { canal_contingencia: "resend", sucesso_resend: String(resultadoResend.sucesso) },
      extras: { motivoConsolidado, statusHttpResend: resultadoResend.statusHttp },
    },
    env.relatorSentry || relatorSentryPadrao,
  );

  return new Response(
    JSON.stringify({
      ok: true,
      entregueVia: "resend_fallback",
      motivoFalhaWaha: motivoConsolidado,
    }),
    {
      status: 200,
      headers: { ...CABECALHOS_PADRAO, "Content-Type": "application/json" },
    },
  );
}

/**
 * Reprocessa itens pendentes na fila de retentativas (acionado pelo Cron Trigger `scheduled`).
 */
export async function processarFilaRetentativas(env: AmbienteAlertas): Promise<void> {
  const fila = obterFilaRetentativas(env);
  if (!fila) {
    return;
  }

  const pendentes = await fila.listarPendentes();
  const clienteGithub = obterClienteGithubApp(env);
  const clienteDiscord = env.clienteDiscord || new ClienteDiscordHttp();
  const clienteNtfy = env.clienteNtfy || new ClienteNtfyHttp();

  for (const item of pendentes) {
    if (item.tipo === "criar_issue_emergencia" && item.dadosIssue && clienteGithub) {
      let urlIssueCriada: string | undefined;
      let numeroIssueCriada: number | undefined;
      let categoriaConfirmacao: CategoriaCanalAlerta = "incidentes_prod";

      if (item.dadosIssue.classificacaoSentry) {
        const clsRetry = item.dadosIssue.classificacaoSentry;
        let resUpsert: ResultadoRegistrarOuPromoverIssueSentry;
        if (env.COORDENADOR_ALERTAS_DO && clsRetry.idIssueSentry) {
          const idDo = env.COORDENADOR_ALERTAS_DO.idFromName(`sentry:${clsRetry.idIssueSentry}`);
          const stub = env.COORDENADOR_ALERTAS_DO.get(idDo);
          const respDo = await stub.fetch(
            new Request(`https://coordenador.interno${ROTA_INTERNA_REPROCESSAR_ISSUE_SENTRY}`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ classificacao: clsRetry }),
            }),
          );
          if (!respDo.ok) {
            throw new Error(`CoordenadorAlertasDurableObject retornou HTTP ${respDo.status} ao reprocessar issue`);
          }
          resUpsert = (await respDo.json()) as ResultadoRegistrarOuPromoverIssueSentry;
        } else {
          resUpsert = await clienteGithub.registrarOuPromoverIssueSentry({
            clientId: env.ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID || "",
            privateKey: env.ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY || "",
            installationId: env.ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID || "",
            classificacao: clsRetry,
            repositorioIssuesCoordenador: env.repositorioIssuesCoordenador,
            janelaSupressaoDuplicataMs: env.JANELA_SUPRESSAO_DUPLICATA_SENTRY_MS ?? 120_000,
          });
        }
        if (resUpsert.sucesso && resUpsert.urlIssue) {
          urlIssueCriada = resUpsert.urlIssue;
          numeroIssueCriada = resUpsert.numeroIssue;
          categoriaConfirmacao = resUpsert.canalAlertaEfetivo ?? clsRetry.canalDestino;
        }
      } else {
        const resIssue = await clienteGithub.criarIssueEmergencia({
          clientId: env.ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID || "",
          privateKey: env.ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY || "",
          installationId: env.ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID || "",
          repositorio: item.dadosIssue.repositorio,
          titulo: item.dadosIssue.titulo,
          corpo: item.dadosIssue.corpo,
          labels: item.dadosIssue.labels,
        });
        if (resIssue.sucesso && resIssue.urlIssue) {
          urlIssueCriada = resIssue.urlIssue;
          numeroIssueCriada = resIssue.numeroIssue;
        }
      }

      if (urlIssueCriada) {
        await fila.remover(item.id);
        const cfgConfirmacao = obterConfiguracaoCanal(categoriaConfirmacao, env);
        if (cfgConfirmacao.urlDiscord) {
          await clienteDiscord.enviarMensagemWebhook({
            urlWebhook: cfgConfirmacao.urlDiscord,
            texto: formatarTextoMuralDiscord(
              `✅ *[ISSUE SINCRONIZADA] ${item.dadosIssue.titulo}*\n• *Discussão GitHub:* ${urlIssueCriada} (#${numeroIssueCriada})`,
            ),
            avatarUrl: cfgConfirmacao.iconeUrl,
          });
        }
      }
    } else if (item.tipo === "enviar_notificacao_discord" && item.dadosDiscord) {
      const cfgDiscord = obterConfiguracaoCanal(item.dadosDiscord.categoria, env);
      if (cfgDiscord.urlDiscord) {
        const resDiscord = await clienteDiscord.enviarMensagemWebhook({
          urlWebhook: cfgDiscord.urlDiscord,
          texto: formatarTextoMuralDiscord(item.dadosDiscord.texto),
          avatarUrl: cfgDiscord.iconeUrl,
        });
        if (resDiscord.sucesso) {
          await fila.remover(item.id);
        }
      }
    } else if (item.tipo === "enviar_notificacao_ntfy" && item.dadosNtfy) {
      const resNtfy = await clienteNtfy.enviarNotificacaoPush(item.dadosNtfy);
      if (resNtfy.sucesso) {
        await fila.remover(item.id);
      }
    }
  }
}

function decodificarBase64ParaBytes(base64: string): Uint8Array {
  const binario = atob(base64);
  const bytes = new Uint8Array(binario.length);
  for (let i = 0; i < binario.length; i++) {
    bytes[i] = binario.charCodeAt(i);
  }
  return bytes;
}

const MAPA_ICONES_WEBP: Record<string, string> = {
  "/icones/incidentes_prod.webp": ICONE_INCIDENTES_PROD_WEBP_BASE64,
  "/icones/bugs_pre_prod.webp": ICONE_BUGS_PRE_PROD_WEBP_BASE64,
  "/icones/comunidade_prs.webp": ICONE_COMUNIDADE_PRS_WEBP_BASE64,
};

export async function processarRequisicaoAlertas(
  requisicao: Request,
  env: AmbienteAlertas,
): Promise<Response> {
  if (requisicao.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CABECALHOS_PADRAO });
  }

  const url = new URL(requisicao.url);
  const caminho = url.pathname.replace(/\/+$/, "") || "/";

  if (requisicao.method === "GET" && (caminho === "/" || caminho === "/health")) {
    return new Response(
      JSON.stringify({
        status: "operacional",
        servico: "aresta-alertas-worker",
      }),
      {
        status: 200,
        headers: { ...CABECALHOS_PADRAO, "Content-Type": "application/json" },
      },
    );
  }

  if (requisicao.method === "GET" && caminho in MAPA_ICONES_WEBP) {
    const bytes = decodificarBase64ParaBytes(MAPA_ICONES_WEBP[caminho]);
    return new Response(bytes.buffer as ArrayBuffer, {
      status: 200,
      headers: {
        ...CABECALHOS_PADRAO,
        "Content-Type": "image/webp",
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    });
  }

  if (requisicao.method !== "POST") {
    return new Response(
      JSON.stringify({ erro: "Método não permitido. Utilize POST." }),
      {
        status: 405,
        headers: { ...CABECALHOS_PADRAO, "Content-Type": "application/json" },
      },
    );
  }

  if (caminho === "/webhook/sentry") {
    const assinaturaRecebida = requisicao.headers.get("sentry-hook-signature") || "";
    const corpoBruto = await requisicao.text();
    const assinaturaEsperada = await assinarHmacSha256Hex(
      env.SENTRY_WEBHOOK_SECRET || "",
      corpoBruto,
    );

    if (!assinaturaRecebida || !compararTempoConstante(assinaturaRecebida, assinaturaEsperada)) {
      return new Response(
        JSON.stringify({ erro: "Assinatura HMAC do Sentry inválida ou ausente." }),
        {
          status: 401,
          headers: { ...CABECALHOS_PADRAO, "Content-Type": "application/json" },
        },
      );
    }

    const recurso = requisicao.headers.get("sentry-hook-resource") || "event_alert";
    const payload = JSON.parse(corpoBruto);
    const acaoSentry = String(payload?.action || "");

    // 1. Sincronização de fechamento Sentry -> GitHub (resolved / archived / ignored)
    if (
      recurso === "issue" &&
      (acaoSentry === "resolved" || acaoSentry === "archived" || acaoSentry === "ignored")
    ) {
      const idIssueSentry = String(payload?.data?.issue?.id || "");
      const clienteGithub = obterClienteGithubApp(env);
      if (idIssueSentry && clienteGithub) {
        const resSync = await clienteGithub.sincronizarEstadoIssuePorIdSentry({
          clientId: env.ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID || "",
          privateKey: env.ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY || "",
          installationId: env.ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID || "",
          idIssueSentry,
          novoEstado: "closed",
          repositorioIssuesCoordenador: env.repositorioIssuesCoordenador,
        });
        return new Response(
          JSON.stringify({
            ok: true,
            sincronizadoGithub: resSync.sucesso,
            novoEstado: "closed",
            issuesAtualizadas: resSync.issuesAtualizadas,
            issuesEncontradas: resSync.issuesEncontradas,
          }),
          {
            status: 200,
            headers: { ...CABECALHOS_PADRAO, "Content-Type": "application/json" },
          },
        );
      }
      return new Response(
        JSON.stringify({ ok: true, ignorado: true }),
        {
          status: 200,
          headers: { ...CABECALHOS_PADRAO, "Content-Type": "application/json" },
        },
      );
    }

    // 2. Alerta de Métrica / Spike -> Canal 1 (incidentes_prod, prio 5)
    if (
      recurso === "metric_alert" &&
      (acaoSentry === "critical" || acaoSentry === "warning" || acaoSentry === "triggered")
    ) {
      const dados = payload?.data || {};
      const titulo = String(dados.description_title || "Alerta Crítico de Métrica / Spike");
      const detalhe = String(
        dados.description_text || "Anomalia de volume de erros ou latência detectada.",
      );
      const urlSpike = String(dados.web_url || "https://aresta-climb.sentry.io/alerts/");
      const candidatoProjetoMetrica = String(
        dados?.metric_alert?.projects?.[0] ||
          dados?.metric_alert?.alert_rule?.projects?.[0] ||
          titulo,
      );
      let repositorio: string;
      try {
        repositorio = resolverRepositorioPorServicoSentry(candidatoProjetoMetrica);
      } catch (erro: unknown) {
        const msg = erro instanceof Error ? erro.message : String(erro);
        await relatarErroSentry(
          erro,
          {
            dsn: env.SENTRY_DSN,
            servico: "aresta-alertas-worker",
            requisicao,
            tags: { recurso_sentry: recurso, acao_sentry: acaoSentry },
            extras: { candidatoProjetoMetrica, titulo },
          },
          env.relatorSentry ?? relatorSentryPadrao,
        );
        return new Response(JSON.stringify({ erro: msg }), {
          status: 422,
          headers: { ...CABECALHOS_PADRAO, "Content-Type": "application/json" },
        });
      }

      return await despacharNotificacaoComFallback(
        {
          categoria: "incidentes_prod",
          prioridadeNtfy: 5,
          assuntoFallback: `[CONTINGÊNCIA ALERTA] 🚨 ${titulo}`,
          urlOrigem: urlSpike,
          texto: [
            `🚨 *[PROD • SPIKE] ${titulo}*`,
            `• *Detalhe:* ${detalhe}`,
            `• *Painel Sentry:* ${urlSpike}`,
          ].join("\n"),
          dadosIssueOperacional: {
            repositorio,
            titulo: `🚨 [PROD • SPIKE] ${titulo}`,
            corpo: [
              "### 🚨 Alerta de Métrica / Spike Detectado no Sentry",
              "",
              `- **Alerta:** ${titulo}`,
              `- **Detalhe:** ${detalhe}`,
              `- **Painel Sentry:** ${urlSpike}`,
            ].join("\n"),
            labels: ["origem:producao", "emergencia", "prioridade:p0-critica"],
          },
        },
        env,
      );
    }

    // 3. Ocorrência de Issue (created / unresolved) ou Event Alert (triggered / fatal)
    const issueSentry = payload?.data?.issue;
    const eventoPayload = payload?.data?.event;
    const ehIssueElegivel =
      recurso === "issue" &&
      (acaoSentry === "created" || acaoSentry === "unresolved") &&
      Boolean(issueSentry && (issueSentry.id || issueSentry.title));
    const ehEventoElegivel = Boolean(
      eventoPayload && (eventoPayload.level === "fatal" || acaoSentry === "triggered"),
    );

    if (!ehIssueElegivel && !ehEventoElegivel) {
      return new Response(
        JSON.stringify({ ok: true, ignorado: true }),
        {
          status: 200,
          headers: { ...CABECALHOS_PADRAO, "Content-Type": "application/json" },
        },
      );
    }

    const idIssueParaBusca = String(issueSentry?.id || eventoPayload?.issue_id || "").trim();

    const processarOcorrenciaSentry = async (): Promise<Response> => {
      let eventoEnriquecido: Record<string, any> | undefined = eventoPayload;
      if (!eventoEnriquecido && idIssueParaBusca && (env.SENTRY_API_TOKEN || env.clienteSentry)) {
        const clienteSentry = env.clienteSentry || new ClienteSentryHttp();
        const resEvento = await clienteSentry.obterEventoMaisRecenteIssue({
          tokenApi: env.SENTRY_API_TOKEN || "",
          idIssueSentry: idIssueParaBusca,
        });
        if (resEvento.sucesso && resEvento.evento) {
          eventoEnriquecido = resEvento.evento;
        }
      }

      const projetoPadrao = String(payload?.project_slug || payload?.project || "").trim() || undefined;
      let classificacao: ClassificacaoSentryCompleta;
      try {
        classificacao = await classificarOcorrenciaSentry(
          {
            issue: issueSentry,
            evento: eventoEnriquecido,
            projetoPadrao,
          },
          obterVerificadorLojas(env),
        );
      } catch (erro: unknown) {
        const msg = erro instanceof Error ? erro.message : String(erro);
        await relatarErroSentry(
          erro,
          {
            dsn: env.SENTRY_DSN,
            servico: "aresta-alertas-worker",
            requisicao,
            tags: { recurso_sentry: recurso, acao_sentry: acaoSentry },
            extras: { idIssueSentry: idIssueParaBusca || null },
          },
          env.relatorSentry ?? relatorSentryPadrao,
        );
        return new Response(JSON.stringify({ erro: msg }), {
          status: 422,
          headers: { ...CABECALHOS_PADRAO, "Content-Type": "application/json" },
        });
      }

      const notificacao: NotificacaoClassificada = {
        categoria: classificacao.canalDestino,
        prioridadeNtfy: classificacao.prioridadeNtfy,
        assuntoFallback: `[CONTINGÊNCIA ALERTA] ${classificacao.tituloIssue}`,
        urlOrigem: classificacao.urlIssueSentry,
        texto: classificacao.resumoAlertaTexto,
      };

      const clienteGithub = obterClienteGithubApp(env);
      if (clienteGithub) {
        const janelaSupressaoDuplicataMs = env.JANELA_SUPRESSAO_DUPLICATA_SENTRY_MS ?? 120_000;

        const resUpsert = await clienteGithub.registrarOuPromoverIssueSentry({
          clientId: env.ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID || "",
          privateKey: env.ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY || "",
          installationId: env.ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID || "",
          classificacao,
          repositorioIssuesCoordenador: env.repositorioIssuesCoordenador,
          janelaSupressaoDuplicataMs,
        });

        if (resUpsert.sucesso && resUpsert.urlIssue) {
          if (resUpsert.acaoRealizada === "ignorada_duplicata_recente") {
            return new Response(
              JSON.stringify({ ok: true, ignoradoPorDuplicataRecente: true }),
              {
                status: 200,
                headers: { ...CABECALHOS_PADRAO, "Content-Type": "application/json" },
              },
            );
          }
          if (
            recurso === "event_alert" &&
            classificacao.severidade !== "fatal" &&
            resUpsert.acaoRealizada === "comentada_aberta"
          ) {
            return new Response(
              JSON.stringify({ ok: true, ignoradoPorJaEstarNoPatamar: true }),
              {
                status: 200,
                headers: { ...CABECALHOS_PADRAO, "Content-Type": "application/json" },
              },
            );
          }

          notificacao.urlDiscussaoGithub = resUpsert.urlIssue;
          notificacao.categoria = resUpsert.canalAlertaEfetivo ?? notificacao.categoria;
          notificacao.prioridadeNtfy = resUpsert.prioridadeNtfyEfetiva ?? notificacao.prioridadeNtfy;
          const notaAcao = resUpsert.houvePromocao
            ? ` *(⬆️ Promovida para ${resUpsert.tituloFinal})*`
            : "";
          notificacao.texto +=
            `\n• *Discussão GitHub:* ${resUpsert.urlIssue} (#${resUpsert.numeroIssue})${notaAcao}`;
        } else {
          notificacao.texto +=
            `\n• *Discussão GitHub:* ⚠️ Falha ao sincronizar Issue (${resUpsert.erro || `HTTP ${resUpsert.statusHttp}`}). Nova tentativa agendada.`;
          const fila = obterFilaRetentativas(env);
          if (fila) {
            await fila.enfileirar({
              id: `issue-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              tipo: "criar_issue_emergencia",
              criadoEmIso: new Date().toISOString(),
              tentativas: 1,
              dadosIssue: {
                repositorio: classificacao.repositorio,
                titulo: classificacao.tituloIssue,
                corpo: classificacao.corpoIssueMarkdown,
                labels: classificacao.labels,
                textoAlertaBase: notificacao.texto,
                classificacaoSentry: classificacao,
              },
            });
          }
        }
      }

      return await despacharNotificacaoComFallback(notificacao, env);
    };

    return idIssueParaBusca
      ? await executarSerializadoPorChave(
        `sentry-issue:${idIssueParaBusca}`,
        processarOcorrenciaSentry,
      )
      : await processarOcorrenciaSentry();
  }

  if (caminho === "/webhook/github") {
    const cabecalhoAssinatura = requisicao.headers.get("x-hub-signature-256") || "";
    const corpoBruto = await requisicao.text();
    const hashEsperado = await assinarHmacSha256Hex(
      env.GITHUB_WEBHOOK_SECRET || "",
      corpoBruto,
    );
    const assinaturaEsperada = `sha256=${hashEsperado}`;

    if (!cabecalhoAssinatura || !compararTempoConstante(cabecalhoAssinatura, assinaturaEsperada)) {
      return new Response(
        JSON.stringify({ erro: "Assinatura HMAC do GitHub inválida ou ausente." }),
        {
          status: 401,
          headers: { ...CABECALHOS_PADRAO, "Content-Type": "application/json" },
        },
      );
    }

    const eventoGithub = requisicao.headers.get("x-github-event") || "";
    const payload = JSON.parse(corpoBruto);
    const acaoGithub = String(payload?.action || "");
    const tipoSender = String(payload?.sender?.type || "");
    const loginSender = String(payload?.sender?.login || "").toLowerCase();
    const ehBot = tipoSender === "Bot" || loginSender.includes("aresta-climb-bot");

    if (eventoGithub === "issues" && (acaoGithub === "closed" || acaoGithub === "reopened")) {
      const idSentry = extrairIdIssueSentryDoCorpo(String(payload?.issue?.body || ""));
      const repositorioIssue = String(payload?.repository?.full_name || "");
      const numeroIssueEvento = Number(payload?.issue?.number || 0);

      if (acaoGithub === "closed") {
        let sincronizadoSentry = false;
        let motivoIgnorado: "fechamento_nao_concluido" | "outra_issue_aberta" | undefined;

        if (!ehBot && idSentry && (env.SENTRY_API_TOKEN || env.clienteSentry)) {
          const stateReason = payload?.issue?.state_reason ?? null;
          const decisaoInicial = deveSincronizarFechamentoParaSentry(stateReason, false);
          let outrasAbertas: number[] = [];

          if (decisaoInicial.sincronizar) {
            const clienteGithubVerificacao = obterClienteGithubApp(env);
            if (repositorioIssue && clienteGithubVerificacao?.listarIssuesAbertasPorIdSentry) {
              const resAbertas = await clienteGithubVerificacao.listarIssuesAbertasPorIdSentry({
                clientId: env.ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID || "",
                privateKey: env.ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY || "",
                installationId: env.ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID || "",
                repositorio: repositorioIssue,
                idIssueSentry: idSentry,
              });
              if (resAbertas.sucesso) {
                outrasAbertas = resAbertas.numerosIssuesAbertas
                  .filter((num) => num !== numeroIssueEvento)
                  .sort((a, b) => a - b);
              }
            }
          }

          const decisaoFinal = deveSincronizarFechamentoParaSentry(
            stateReason,
            outrasAbertas.length > 0,
          );

          if (outrasAbertas.length > 0 && env.repositorioIssuesCoordenador && repositorioIssue) {
            const numCanonica = outrasAbertas[0];
            const registroCanonica = {
              repositorio: repositorioIssue,
              numeroIssue: numCanonica,
              urlIssue: `https://github.com/${repositorioIssue}/issues/${numCanonica}`,
              atualizadaEmMs: Date.now(),
            };
            env.repositorioIssuesCoordenador.salvar({
              chave: `sentry:${repositorioIssue}:${idSentry}`,
              ...registroCanonica,
            });
            env.repositorioIssuesCoordenador.salvar({
              chave: `sentry:${idSentry}`,
              ...registroCanonica,
            });
          } else if (
            !decisaoFinal.sincronizar &&
            env.repositorioIssuesCoordenador &&
            repositorioIssue &&
            numeroIssueEvento > 0
          ) {
            const chaveRepo = `sentry:${repositorioIssue}:${idSentry}`;
            if (env.repositorioIssuesCoordenador.obter(chaveRepo)?.numeroIssue === numeroIssueEvento) {
              env.repositorioIssuesCoordenador.remover(chaveRepo);
            }
            const chaveGlobal = `sentry:${idSentry}`;
            if (env.repositorioIssuesCoordenador.obter(chaveGlobal)?.numeroIssue === numeroIssueEvento) {
              env.repositorioIssuesCoordenador.remover(chaveGlobal);
            }
          }

          if (decisaoFinal.sincronizar) {
            const clienteSentry = env.clienteSentry || new ClienteSentryHttp();
            await clienteSentry.atualizarStatusIssue({
              tokenApi: env.SENTRY_API_TOKEN || "",
              idIssueSentry: idSentry,
              novoStatus: "resolved",
            });
            sincronizadoSentry = true;
          } else {
            motivoIgnorado = decisaoFinal.motivoIgnorado;
          }
        }

        return new Response(
          JSON.stringify({
            ok: true,
            sincronizadoSentry,
            ...(motivoIgnorado ? { motivoIgnorado } : {}),
          }),
          {
            status: 200,
            headers: { ...CABECALHOS_PADRAO, "Content-Type": "application/json" },
          },
        );
      }

      // acaoGithub === "reopened"
      if (!ehBot && idSentry) {
        if (env.repositorioIssuesCoordenador && repositorioIssue && numeroIssueEvento > 0) {
          const urlIssueEvento =
            String(payload?.issue?.html_url || "") ||
            `https://github.com/${repositorioIssue}/issues/${numeroIssueEvento}`;
          const registroReaberta = {
            repositorio: repositorioIssue,
            numeroIssue: numeroIssueEvento,
            urlIssue: urlIssueEvento,
            atualizadaEmMs: Date.now(),
          };
          env.repositorioIssuesCoordenador.salvar({
            chave: `sentry:${repositorioIssue}:${idSentry}`,
            ...registroReaberta,
          });
          env.repositorioIssuesCoordenador.salvar({
            chave: `sentry:${idSentry}`,
            ...registroReaberta,
          });
        }
        if (env.SENTRY_API_TOKEN || env.clienteSentry) {
          const clienteSentry = env.clienteSentry || new ClienteSentryHttp();
          await clienteSentry.atualizarStatusIssue({
            tokenApi: env.SENTRY_API_TOKEN || "",
            idIssueSentry: idSentry,
            novoStatus: "unresolved",
          });
        }
      }
    }

    // Encerramento automático de alertas de CI/Deploy abertos quando a branch crítica volta a passar
    const clienteGithubAutoFechamento = obterClienteGithubApp(env);
    if (
      clienteGithubAutoFechamento?.fecharIssuesOperacionaisResolvidas &&
      acaoGithub === "completed"
    ) {
      const repositorioEvento = String(payload?.repository?.full_name || "");
      let titulosParaFechar: string[] = [];
      let comentarioResolucao = "";

      if (eventoGithub === "workflow_run") {
        const execucao = payload?.workflow_run;
        const conclusao = String(execucao?.conclusion || "");
        const branch = String(execucao?.head_branch || "");
        const nomeWorkflow = String(execucao?.name || "");
        const caminhoWorkflow = String(execucao?.path || "");
        const urlRun = String(execucao?.html_url || "");
        if (
          conclusao === "success" &&
          repositorioEvento &&
          nomeWorkflow &&
          (ehBranchProducaoOuRelease(branch) ||
            ehWorkflowCriticoProducao(repositorioEvento, nomeWorkflow, caminhoWorkflow, branch))
        ) {
          titulosParaFechar = [
            `🧪 [FALHA DE CI PRÉ-PROD] ${nomeWorkflow} (${branch})`,
            `🚨 [FALHA DE DEPLOY/CI] ${nomeWorkflow} (${branch})`,
            `🔴 [FALHA DE CI/CD] ${nomeWorkflow} (${branch})`,
            `🐛 [FALHA DE CI/CD] ${nomeWorkflow} (${branch})`,
          ];
          comentarioResolucao =
            `✅ Encerrada automaticamente: o workflow **${nomeWorkflow}** (\`${branch}\`) voltou a concluir com sucesso${urlRun ? ` em ${urlRun}` : ""}.`;
        }
      } else if (eventoGithub === "check_run") {
        const checkRun = payload?.check_run;
        const conclusao = String(checkRun?.conclusion || "");
        const slugApp = String(checkRun?.app?.slug || "");
        const branch = String(checkRun?.check_suite?.head_branch || "");
        const nomeCheck = String(checkRun?.name || "");
        const urlDetalhes = String(checkRun?.details_url || "");
        if (
          conclusao === "success" &&
          slugApp !== "github-actions" &&
          repositorioEvento &&
          nomeCheck &&
          ehBranchProducaoOuRelease(branch)
        ) {
          titulosParaFechar = [
            `🧪 [FALHA DE DEPLOY PRÉ-PROD] ${nomeCheck} (${branch})`,
            `🔴 [FALHA DE DEPLOY] ${nomeCheck} (${branch})`,
            `🐛 [FALHA DE DEPLOY] ${nomeCheck} (${branch})`,
          ];
          comentarioResolucao =
            `✅ Encerrada automaticamente: o deploy **${nomeCheck}** (\`${branch}\`) voltou a concluir com sucesso${urlDetalhes ? ` em ${urlDetalhes}` : ""}.`;
        }
      }

      if (titulosParaFechar.length > 0) {
        const resFechamento = await clienteGithubAutoFechamento.fecharIssuesOperacionaisResolvidas({
          clientId: env.ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID || "",
          privateKey: env.ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY || "",
          installationId: env.ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID || "",
          repositorio: repositorioEvento,
          titulosAlvo: titulosParaFechar,
          comentarioResolucao,
        });
        if (resFechamento.sucesso && resFechamento.issuesFechadas > 0) {
          return new Response(
            JSON.stringify({
              ok: true,
              issuesFechadas: resFechamento.issuesFechadas,
            }),
            {
              status: 200,
              headers: { ...CABECALHOS_PADRAO, "Content-Type": "application/json" },
            },
          );
        }
      }
    }

    const notificacao = await classificarWebhookGithub(eventoGithub, payload, env, ehBot);

    if (!notificacao) {
      return new Response(
        JSON.stringify({ ok: true, ignorado: true }),
        {
          status: 200,
          headers: { ...CABECALHOS_PADRAO, "Content-Type": "application/json" },
        },
      );
    }

    return await despacharNotificacaoComFallback(notificacao, env);
  }

  if (caminho === "/api/v1/alertas") {
    const tokenEsperado = env.ALERTAS_INTERNAL_TOKEN?.trim() || "";
    const cabecalhoAuth = requisicao.headers.get("authorization") || "";
    const matchBearer = cabecalhoAuth.trim().match(/^Bearer\s+([^\s]+)$/i);
    const tokenRecebido = matchBearer ? matchBearer[1].trim() : "";

    if (
      tokenEsperado.length < 16 ||
      !tokenRecebido ||
      !compararTempoConstante(tokenRecebido, tokenEsperado)
    ) {
      return new Response(
        JSON.stringify({ erro: "Token interno de alertas inválido ou ausente." }),
        {
          status: 401,
          headers: { ...CABECALHOS_PADRAO, "Content-Type": "application/json" },
        },
      );
    }

    let corpoAlerta: Record<string, unknown>;
    try {
      const parsed = await requisicao.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("Payload inválido");
      }
      corpoAlerta = parsed as Record<string, unknown>;
    } catch {
      return new Response(
        JSON.stringify({ erro: "Corpo JSON inválido em /api/v1/alertas." }),
        {
          status: 400,
          headers: { ...CABECALHOS_PADRAO, "Content-Type": "application/json" },
        },
      );
    }

    const origem = String(corpoAlerta.origem ?? "").trim();
    const tipoEvento = String(corpoAlerta.tipo_evento ?? "").trim();
    const motivo = String(corpoAlerta.motivo ?? "").trim();
    if (!origem || !tipoEvento || !motivo) {
      return new Response(
        JSON.stringify({
          erro: "Campos obrigatórios ausentes: origem, tipo_evento e motivo.",
        }),
        {
          status: 400,
          headers: { ...CABECALHOS_PADRAO, "Content-Type": "application/json" },
        },
      );
    }

    const nivel = String(corpoAlerta.nivel ?? "error").trim().toLowerCase();
    const idSessao = String(corpoAlerta.id_sessao ?? "").trim();
    const versao = corpoAlerta.versao != null ? String(corpoAlerta.versao) : "";
    const userId = String(corpoAlerta.user_id ?? "").trim();
    const denuncianteUserId = String(corpoAlerta.denunciante_user_id ?? "").trim();
    const detalhes = String(corpoAlerta.detalhes ?? "").trim();
    const ehCritico =
      nivel === "fatal" ||
      tipoEvento === "BLOQUEIO_CSAM_NSFW" ||
      tipoEvento === "EMERGENCIA_FALHA_MODERACAO";
    const urlLaudo =
      idSessao && /^[a-zA-Z0-9_-]{1,128}$/.test(idSessao)
        ? `https://fixalog.app/v/${encodeURIComponent(idSessao)}`
        : undefined;

    const linhas = [
      `${ehCritico ? "🚨" : "⚠️"} *[SEGURANÇA • ${origem}] ${tipoEvento}*`,
      `• *Motivo:* ${motivo}`,
      ...(idSessao ? [`• *Laudo:* \`${idSessao}\`${versao ? ` (v${versao})` : ""}`] : []),
      ...(urlLaudo ? [`• *URL:* ${urlLaudo}`] : []),
      ...(userId ? [`• *Autor:* \`${userId}\``] : []),
      ...(denuncianteUserId ? [`• *Denunciante:* \`${denuncianteUserId}\``] : []),
      ...(detalhes ? [`• *Detalhes:* ${detalhes}`] : []),
    ];

    return await despacharNotificacaoComFallback(
      {
        categoria: "incidentes_prod",
        prioridadeNtfy: ehCritico ? 5 : 4,
        assuntoFallback: `[ALERTA SEGURANÇA] ${tipoEvento} (${origem})`,
        urlOrigem: urlLaudo,
        texto: linhas.join("\n"),
      },
      env,
    );
  }

  // Rota estritamente interna invocada pelo Cron via CoordenadorAlertasDurableObject
  // (env.repositorioIssuesCoordenador jamais está presente no tráfego HTTP público da borda).
  if (caminho === ROTA_INTERNA_REPROCESSAR_ISSUE_SENTRY && env.repositorioIssuesCoordenador) {
    const clienteGithub = obterClienteGithubApp(env);
    const { classificacao } = (await requisicao.json()) as {
      classificacao: ClassificacaoSentryCompleta;
    };
    const resUpsert = await clienteGithub!.registrarOuPromoverIssueSentry({
      clientId: env.ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID || "",
      privateKey: env.ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY || "",
      installationId: env.ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID || "",
      classificacao,
      repositorioIssuesCoordenador: env.repositorioIssuesCoordenador,
      janelaSupressaoDuplicataMs: env.JANELA_SUPRESSAO_DUPLICATA_SENTRY_MS ?? 120_000,
    });
    return new Response(JSON.stringify(resUpsert), {
      status: 200,
      headers: { ...CABECALHOS_PADRAO, "Content-Type": "application/json" },
    });
  }

  return new Response(
    JSON.stringify({ erro: "Rota de webhook não encontrada." }),
    {
      status: 404,
      headers: { ...CABECALHOS_PADRAO, "Content-Type": "application/json" },
    },
  );
}

/**
 * Sanitiza cabeçalhos confidenciais de eventos internos enviados pelo próprio Worker ao Sentry.
 */
export function sanitizarEventoProprioSentry(event: any): any {
  if (event.request?.headers) {
    delete event.request.headers["authorization"];
    delete event.request.headers["cookie"];
    delete event.request.headers["sentry-hook-signature"];
    delete event.request.headers["x-hub-signature-256"];
    delete event.request.headers["cf-access-client-secret"];
    delete event.request.headers["x-api-key"];
  }
  return event;
}

export interface ContextoExecucaoAlertas {
  waitUntil(promessa: Promise<unknown>): void;
}

/**
 * Audita diariamente os 14 workflows recorrentes do ecossistema (*dead-man's switch*).
 * Abre Issue operacional (reutilizando os títulos canônicos de auto-close) e dispara alerta
 * no canal adequado (`incidentes_prod` para borda, `bugs_pre_prod` para pré-prod) caso algum
 * workflow esteja desativado ou sem execução concluída dentro da janela máxima esperada.
 */
async function auditarWorkflowsRecorrentes(
  env: AmbienteAlertas,
): Promise<{ verificados: number; anomaliasDetectadas: number }> {
  const clienteGithub = obterClienteGithubApp(env);
  if (!clienteGithub?.obterStatusWorkflowRecorrente) {
    return { verificados: 0, anomaliasDetectadas: 0 };
  }

  const agoraMs = env.agoraMsFn ? env.agoraMsFn() : Date.now();
  let anomaliasDetectadas = 0;

  for (const wf of CATALOGO_WORKFLOWS_RECORRENTES) {
    const status = await clienteGithub.obterStatusWorkflowRecorrente({
      clientId: env.ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID || "",
      privateKey: env.ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY || "",
      installationId: env.ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID || "",
      repositorio: wf.repositorio,
      arquivoWorkflow: wf.arquivoWorkflow,
      branch: "main",
      limite: 5,
    });

    if (!status.sucesso) {
      await relatarErroSentry(
        new Error(
          `Falha ao consultar saúde do workflow recorrente ${wf.repositorio}/${wf.arquivoWorkflow}`,
        ),
        {
          dsn: env.SENTRY_DSN,
          servico: "aresta-alertas-worker",
          nivel: "error",
          tags: {
            etapa: "vigia_workflows_recorrentes",
            repositorio: wf.repositorio,
            status_http: String(status.statusHttp),
          },
          extras: {
            repositorio: wf.repositorio,
            arquivoWorkflow: wf.arquivoWorkflow,
            erro: status.erro,
          },
        },
        env.relatorSentry ?? relatorSentryPadrao,
      );
      continue;
    }

    const avaliacao = avaliarSaudeWorkflowRecorrente(wf, status, agoraMs);
    if (avaliacao.saudavel) {
      continue;
    }

    anomaliasDetectadas += 1;
    const caminhoWorkflow = `.github/workflows/${wf.arquivoWorkflow}`;
    const ehCriticoProd = ehWorkflowCriticoProducao(
      wf.repositorio,
      wf.nomeWorkflow,
      caminhoWorkflow,
      "main",
    );
    const prefixoTitulo = ehCriticoProd
      ? "🚨 [FALHA DE DEPLOY/CI]"
      : "🧪 [FALHA DE CI PRÉ-PROD]";
    const descricaoMotivo =
      avaliacao.motivo === "workflow_desativado"
        ? `Workflow fora do estado \`active\` (estado atual: \`${avaliacao.estadoWorkflow}\`)`
        : avaliacao.motivo === "sem_execucao_recente"
          ? "Nenhuma execução concluída encontrada na branch `main`"
          : `Sem execução concluída há **${avaliacao.horasSemExecucao}h** (janela máxima: ${wf.janelaMaximaSemExecucaoHoras}h; última em \`${avaliacao.ultimaExecucaoIso}\`)`;
    const urlWorkflow = `https://github.com/${wf.repositorio}/actions/workflows/${wf.arquivoWorkflow}`;

    await despacharNotificacaoComFallback(
      {
        categoria: ehCriticoProd ? "incidentes_prod" : "bugs_pre_prod",
        prioridadeNtfy: ehCriticoProd ? 5 : 2,
        assuntoFallback: `[CONTINGÊNCIA ALERTA] ${prefixoTitulo} ${wf.nomeWorkflow} em ${wf.repositorio}`,
        urlOrigem: avaliacao.urlUltimaExecucao || urlWorkflow,
        texto: [
          `*${prefixoTitulo} ${wf.repositorio}: ${wf.nomeWorkflow} (\`main\`)*`,
          `• *Repositório:* \`${wf.repositorio}\``,
          `• *Workflow:* ${wf.nomeWorkflow} (\`${wf.arquivoWorkflow}\`)`,
          `• *Diagnóstico (Vigia Diário):* ${descricaoMotivo}`,
          `• *Painel do Workflow:* ${urlWorkflow}`,
        ].join("\n"),
        dadosIssueOperacional: {
          repositorio: wf.repositorio,
          titulo: `${prefixoTitulo} ${wf.nomeWorkflow} (main)`,
          corpo: [
            `### ${prefixoTitulo} — Vigia de Workflows Recorrentes`,
            "",
            `- **Repositório:** \`${wf.repositorio}\``,
            `- **Workflow:** ${wf.nomeWorkflow} (\`${wf.arquivoWorkflow}\`)`,
            `- **Diagnóstico:** ${descricaoMotivo}`,
            ...(avaliacao.urlUltimaExecucao
              ? [`- **Última Execução:** ${avaliacao.urlUltimaExecucao}`]
              : []),
            `- **Painel do Workflow:** ${urlWorkflow}`,
          ].join("\n"),
          labels: ehCriticoProd
            ? ["origem:producao", "emergencia", "prioridade:p0-critica"]
            : ["origem:teste", "bug", "prioridade:p2-media"],
        },
      },
      env,
    );
  }

  return {
    verificados: CATALOGO_WORKFLOWS_RECORRENTES.length,
    anomaliasDetectadas,
  };
}

const GCP_CLOUD_RUN_PROJECT_PADRAO = "app-escalada-croquis";
const GCP_CLOUD_RUN_REGION_PADRAO = "us-central1";
const GCP_CLOUD_RUN_JOB_PIPELINES_PADRAO = "aresta-pipelines-producao";

async function acionarCloudRunPipelines(
  env: AmbienteAlertas,
  motivo: MotivoFailoverCloudRun,
): Promise<ResultadoExecutarCloudRunJob> {
  const serviceAccountJson = env.GCP_ALERTAS_CLOUD_RUN_SA_JSON?.trim() || "";
  if (!serviceAccountJson && !env.clienteCloudRunJobs) {
    return {
      sucesso: false,
      statusHttp: 0,
      erro: "Credencial GCP_ALERTAS_CLOUD_RUN_SA_JSON não configurada.",
    };
  }

  const clienteCloudRun = env.clienteCloudRunJobs ??
    new ClienteCloudRunJobsHttp(env.fetchFn, undefined, env.agoraMsFn);
  return await clienteCloudRun.executarJob({
    serviceAccountJson,
    projectId: env.GCP_CLOUD_RUN_PROJECT_ID?.trim() || GCP_CLOUD_RUN_PROJECT_PADRAO,
    region: env.GCP_CLOUD_RUN_REGION?.trim() || GCP_CLOUD_RUN_REGION_PADRAO,
    jobName: env.GCP_CLOUD_RUN_JOB_PIPELINES?.trim() || GCP_CLOUD_RUN_JOB_PIPELINES_PADRAO,
    motivo,
  });
}

async function lerBytesEstadoConsensoR2(
  env: AmbienteAlertas,
): Promise<
  | { ok: true; bytes: Uint8Array | null }
  | { ok: false; erro: string }
> {
  if (!env.DINAMICO_BUCKET) {
    return {
      ok: false,
      erro: "Binding R2 DINAMICO_BUCKET ausente no Worker aresta-alertas-worker.",
    };
  }
  try {
    const objeto = await env.DINAMICO_BUCKET.get(CHAVE_ESTADO_CONSENSO_R2);
    if (!objeto) {
      return { ok: true, bytes: null };
    }
    return { ok: true, bytes: new Uint8Array(await objeto.arrayBuffer()) };
  } catch (erro: unknown) {
    const detalhe = erro instanceof Error ? erro.message : String(erro);
    return {
      ok: false,
      erro: `Falha ao ler ${CHAVE_ESTADO_CONSENSO_R2} no R2 DINAMICO_BUCKET: ${detalhe}`,
    };
  }
}

/**
 * Orquestra o disparo a cada 30 min (`7,37 * * * *`) do pipeline de consenso climático (`PMA-0068`):
 * 1. Smoke semanal (terça `09:00..09:29 UTC`): aciona Cloud Run Job diretamente com check-in Sentry Crons.
 * 2. Consenso fresco (`<= 45 min`): dispara GitHub Actions `workflow_dispatch`.
 * 3. Falha no dispatch GitHub: failover imediato ao Cloud Run Job + erro ao Sentry.
 * 4. Consenso atrasado (`> 45 min`), ausente, corrompido ou R2 indisponível: pula GitHub e aciona Cloud Run + Sentry.
 * 5. Falha dupla (Cloud Run também falha): evento `fatal` no Sentry + notificação crítica em `incidentes_prod`.
 */
export async function dispararWorkflowsAgendados30m(
  env: AmbienteAlertas,
  opcoes?: { instanteAgendadoMs?: number; agoraMs?: number },
): Promise<{ disparados: number; falhas: number }> {
  const agoraMs = opcoes?.agoraMs ?? (env.agoraMsFn ? env.agoraMsFn() : Date.now());
  const instanteAgendadoMs = opcoes?.instanteAgendadoMs ?? agoraMs;
  const ambiente = env.SENTRY_ENVIRONMENT?.trim() || "producao";

  // Ramo 1: Smoke semanal às terças-feiras 09:07 UTC (09:00..09:29 UTC) diretamente no Cloud Run Job
  if (ehJanelaSmokeSemanalCloudRun(instanteAgendadoMs)) {
    const inicioSmokeMs = env.agoraMsFn ? env.agoraMsFn() : Date.now();
    const checkInSmokeId = gerarIdCheckInSentry();
    await enviarCheckInSentryCrons(
      {
        dsn: env.SENTRY_DSN,
        monitorSlug: SLUG_MONITOR_SMOKE_SEMANAL_CLOUD_RUN,
        checkInId: checkInSmokeId,
        status: "in_progress",
        ambiente,
        expressaoCron: CRON_SMOKE_SEMANAL_CLOUD_RUN,
      },
      env.relatorSentryCrons,
    );

    const resSmoke = await acionarCloudRunPipelines(env, "smoke_semanal");
    const duracaoSmokeSeg = Math.max(
      0,
      (env.agoraMsFn ? env.agoraMsFn() : Date.now()) - inicioSmokeMs,
    ) / 1000;

    if (resSmoke.sucesso) {
      await enviarCheckInSentryCrons(
        {
          dsn: env.SENTRY_DSN,
          monitorSlug: SLUG_MONITOR_SMOKE_SEMANAL_CLOUD_RUN,
          checkInId: checkInSmokeId,
          status: "ok",
          ambiente,
          duracaoSegundos: duracaoSmokeSeg,
        },
        env.relatorSentryCrons,
      );
      return { disparados: 1, falhas: 0 };
    }

    await enviarCheckInSentryCrons(
      {
        dsn: env.SENTRY_DSN,
        monitorSlug: SLUG_MONITOR_SMOKE_SEMANAL_CLOUD_RUN,
        checkInId: checkInSmokeId,
        status: "error",
        ambiente,
        duracaoSegundos: duracaoSmokeSeg,
      },
      env.relatorSentryCrons,
    );
    await relatarErroSentry(
      new Error(
        `Smoke semanal do GCP Cloud Run Job falhou: ${resSmoke.erro ?? `HTTP ${resSmoke.statusHttp}`}`,
      ),
      {
        dsn: env.SENTRY_DSN,
        servico: "aresta-alertas-worker",
        ambiente,
        nivel: "error",
        fingerprint: ["smoke-semanal-cloud-run-falha"],
        tags: {
          motivo: "smoke_semanal",
          executor: "gcp_cloud_run",
          status_http: String(resSmoke.statusHttp),
        },
        extras: {
          erro: resSmoke.erro,
        },
      },
      env.relatorSentry ?? relatorSentryPadrao,
    );
    return { disparados: 0, falhas: 1 };
  }

  const executarFailoverComObservabilidade = async (
    motivo: "github_dispatch_falhou" | "github_atrasado_ou_falhou",
    idadeConsensoTag: string,
    detalheOrigem: string,
  ): Promise<boolean> => {
    const resCloudRun = await acionarCloudRunPipelines(env, motivo);
    if (resCloudRun.sucesso) {
      await relatarErroSentry(
        new Error(
          `Failover do consenso climático acionado no GCP Cloud Run Job (${motivo}): ${detalheOrigem}`,
        ),
        {
          dsn: env.SENTRY_DSN,
          servico: "aresta-alertas-worker",
          ambiente,
          nivel: "error",
          fingerprint: ["failover-cloud-run-pipelines", motivo],
          tags: {
            motivo,
            idade_consenso_min: idadeConsensoTag,
            executor: "gcp_cloud_run",
          },
          extras: {
            detalhe_origem: detalheOrigem,
            operacao_cloud_run: resCloudRun.operacaoNome,
          },
        },
        env.relatorSentry ?? relatorSentryPadrao,
      );
      return true;
    }

    // Ramo 5: Falha dupla (GitHub/estado indisponível + Cloud Run falhou) -> Sentry fatal + incidentes_prod P5
    const mensagemFatal =
      `Falha dupla no pipeline de consenso climático (${motivo}): origem=[${detalheOrigem}] | cloud_run=[${resCloudRun.erro ?? `HTTP ${resCloudRun.statusHttp}`}]`;
    await relatarErroSentry(
      new Error(mensagemFatal),
      {
        dsn: env.SENTRY_DSN,
        servico: "aresta-alertas-worker",
        ambiente,
        nivel: "fatal",
        fingerprint: ["failover-cloud-run-pipelines-falha-dupla", motivo],
        tags: {
          motivo,
          idade_consenso_min: idadeConsensoTag,
          executor: "gcp_cloud_run",
          falha_dupla: "true",
          status_http: String(resCloudRun.statusHttp),
        },
        extras: {
          detalhe_origem: detalheOrigem,
          erro_cloud_run: resCloudRun.erro,
        },
      },
      env.relatorSentry ?? relatorSentryPadrao,
    );
    await despacharNotificacaoComFallback(
      {
        categoria: "incidentes_prod",
        prioridadeNtfy: 5,
        assuntoFallback: "[FALHA CRÍTICA] Failover Cloud Run do Consenso Climático falhou",
        texto: [
          "🚨 *[PROD • FATAL] Falha dupla no disparo do consenso climático (`aresta_pipelines`)*",
          `• *Motivo:* \`${motivo}\``,
          `• *Idade do consenso no R2:* \`${idadeConsensoTag}\``,
          `• *Origem:* ${detalheOrigem}`,
          `• *Falha Cloud Run:* ${resCloudRun.erro ?? `HTTP ${resCloudRun.statusHttp}`}`,
        ].join("\n"),
      },
      env,
    );
    return false;
  };

  // Avalia frescor e integridade de v2/meta/estado_consenso.binarypb no R2 (usando relógio real agoraMs)
  const leituraR2 = await lerBytesEstadoConsensoR2(env);
  if (!leituraR2.ok) {
    const okFailover = await executarFailoverComObservabilidade(
      "github_atrasado_ou_falhou",
      "erro_r2",
      leituraR2.erro,
    );
    return okFailover ? { disparados: 1, falhas: 0 } : { disparados: 0, falhas: 1 };
  }

  const avaliacao = avaliarFrescorEstadoConsenso(leituraR2.bytes, agoraMs);
  const idadeTag = avaliacao.idadeMinutos === null
    ? avaliacao.motivo
    : String(avaliacao.idadeMinutos);

  // Ramo 4: Consenso atrasado (> 45 min), ausente ou corrompido -> pula GitHub Actions e aciona Cloud Run direto
  if (!avaliacao.fresco) {
    const detalhe = avaliacao.detalheErro ??
      `Consenso com idade ${avaliacao.idadeMinutos} min (gerado_em=${avaliacao.geradoEmIso})`;
    const okFailover = await executarFailoverComObservabilidade(
      "github_atrasado_ou_falhou",
      idadeTag,
      detalhe,
    );
    return okFailover ? { disparados: 1, falhas: 0 } : { disparados: 0, falhas: 1 };
  }

  // Ramos 2 e 3: Consenso fresco (<= 45 min) -> dispara GitHub Actions; em falha ou ausência de credencial, failover imediato
  const clienteGithub = obterClienteGithubApp(env);
  let disparados = 0;
  let falhas = 0;
  for (const wf of CATALOGO_DISPAROS_WORKFLOWS_30M) {
    if (!clienteGithub?.dispararWorkflowDispatch) {
      const okFailover = await executarFailoverComObservabilidade(
        "github_dispatch_falhou",
        idadeTag,
        `Cliente GitHub App não configurado para ${wf.repositorio}/${wf.arquivoWorkflow}.`,
      );
      if (okFailover) {
        disparados += 1;
      } else {
        falhas += 1;
      }
      continue;
    }

    const res = await clienteGithub.dispararWorkflowDispatch({
      clientId: env.ARESTA_CLIMB_BOT_GITHUB_APP_CLIENT_ID || "",
      privateKey: env.ARESTA_CLIMB_BOT_GITHUB_APP_PRIVATE_KEY || "",
      installationId: env.ARESTA_CLIMB_BOT_GITHUB_APP_INSTALLATION_ID || "",
      repositorio: wf.repositorio,
      arquivoWorkflow: wf.arquivoWorkflow,
      ref: wf.ref,
    });
    if (res.sucesso) {
      disparados += 1;
      continue;
    }

    const okFailover = await executarFailoverComObservabilidade(
      "github_dispatch_falhou",
      idadeTag,
      `workflow_dispatch ${wf.repositorio}/${wf.arquivoWorkflow} (${wf.ref}) retornou HTTP ${res.statusHttp}: ${res.erro ?? "erro desconhecido"}`,
    );
    if (okFailover) {
      disparados += 1;
    } else {
      falhas += 1;
    }
  }
  return { disparados, falhas };
}

/**
 * Resolve um slug dedicado do Sentry Crons para cada expressão cron do Worker,
 * impedindo que agendamentos distintos (5 min, 30 min em `:07/:37` e diário `13:00 UTC`)
 * sobrescrevam o `monitor_config.schedule` uns dos outros no mesmo monitor.
 */
export function resolverSlugMonitorSentryCron(
  monitorSlugBase: string,
  expressaoCron: string,
): string {
  if (expressaoCron === CRON_DISPARO_DATALAKE_30M) {
    return `${monitorSlugBase}-disparo-datalake-30m`;
  }
  if (expressaoCron === CRON_VIGIA_WORKFLOWS_RECORRENTES) {
    return `${monitorSlugBase}-vigia-workflows`;
  }
  return monitorSlugBase;
}

/**
 * Executa o gatilho agendado (`scheduled`) do Worker com monitoramento Sentry Crons
 * (`in_progress` -> `ok`/`error`) e reporte Fail-Fast de exceções não tratadas ao Sentry.
 */
export async function executarCronAlertas(
  env: AmbienteAlertas,
  controller?: { cron?: string; scheduledTime?: number },
): Promise<void> {
  const agoraMs = env.agoraMsFn ? env.agoraMsFn() : Date.now();
  const instanteAgendadoMs =
    typeof controller?.scheduledTime === "number" &&
      Number.isFinite(controller.scheduledTime)
      ? controller.scheduledTime
      : agoraMs;
  const inicioMs = Date.now();
  const monitorSlugBase = env.SENTRY_CRONS_MONITOR_SLUG?.trim() || "aresta-alertas-worker";
  const ambiente = env.SENTRY_ENVIRONMENT?.trim() || "producao";
  const expressaoCron = controller?.cron || "*/5 * * * *";
  const monitorSlug = resolverSlugMonitorSentryCron(monitorSlugBase, expressaoCron);
  const checkInId = gerarIdCheckInSentry();

  await enviarCheckInSentryCrons(
    {
      dsn: env.SENTRY_DSN,
      monitorSlug,
      checkInId,
      status: "in_progress",
      ambiente,
      expressaoCron,
    },
    env.relatorSentryCrons,
  );

  try {
    await processarFilaRetentativas(env);
    if (controller?.cron === CRON_DISPARO_DATALAKE_30M) {
      await dispararWorkflowsAgendados30m(env, { instanteAgendadoMs, agoraMs });
    }
    if (controller?.cron === CRON_VIGIA_WORKFLOWS_RECORRENTES) {
      await auditarWorkflowsRecorrentes(env);
    }
    const duracaoSegundos = Math.max(0, Date.now() - inicioMs) / 1000;
    await enviarCheckInSentryCrons(
      {
        dsn: env.SENTRY_DSN,
        monitorSlug,
        checkInId,
        status: "ok",
        ambiente,
        duracaoSegundos,
      },
      env.relatorSentryCrons,
    );
  } catch (erro) {
    await relatarErroSentry(
      erro,
      {
        dsn: env.SENTRY_DSN,
        servico: "aresta-alertas-worker",
        ambiente,
        nivel: "error",
        tags: { origem: "scheduled" },
      },
      env.relatorSentry ?? relatorSentryPadrao,
    );
    const duracaoSegundos = Math.max(0, Date.now() - inicioMs) / 1000;
    await enviarCheckInSentryCrons(
      {
        dsn: env.SENTRY_DSN,
        monitorSlug,
        checkInId,
        status: "error",
        ambiente,
        duracaoSegundos,
      },
      env.relatorSentryCrons,
    );
    throw erro;
  }
}

/**
 * Durable Object SQLite exportado para o runtime Cloudflare (`COORDENADOR_ALERTAS_DO`).
 * Serializa em fila FIFO todas as requisições concorrentes sobre a mesma chave de incidente.
 */
export class CoordenadorAlertasDurableObject
  extends CoordenadorAlertasDurableObjectBase<AmbienteAlertas> {
  constructor(estado: EstadoDurableObjectSqlCompativel, env: AmbienteAlertas) {
    super(estado, env, processarRequisicaoAlertas);
  }
}

const ERRO_REDE_DO_TRANSITORIO_REGEX = /network connection lost/i;

function ehErroTransitorioDurableObject(erro: unknown): boolean {
  if (typeof erro === "object" && erro !== null && "retryable" in erro) {
    if ((erro as { retryable?: unknown }).retryable === true) {
      return true;
    }
  }
  const msg = erro instanceof Error ? erro.message : String(erro);
  return ERRO_REDE_DO_TRANSITORIO_REGEX.test(msg);
}

async function rotearOuProcessarRequisicaoAlertas(
  requisicao: Request,
  env: AmbienteAlertas,
): Promise<Response> {
  if (env.COORDENADOR_ALERTAS_DO && requisicao.method === "POST") {
    const url = new URL(requisicao.url);
    const caminho = url.pathname.replace(/\/+$/, "") || "/";

    if (caminho === "/webhook/sentry" || caminho === "/webhook/github") {
      let corpoBruto: string;
      try {
        corpoBruto = await requisicao.text();
      } catch (erroLeitura) {
        const detalhe = erroLeitura instanceof Error
          ? erroLeitura.message
          : String(erroLeitura);
        throw new Error(
          `Falha ao ler corpo do webhook '${caminho}': ${detalhe}`,
          { cause: erroLeitura },
        );
      }

      // Valida HMAC-SHA256 na borda antes de instanciar ou acordar qualquer Durable Object
      if (caminho === "/webhook/sentry") {
        const assinaturaRecebida = requisicao.headers.get("sentry-hook-signature") || "";
        const assinaturaEsperada = await assinarHmacSha256Hex(
          env.SENTRY_WEBHOOK_SECRET || "",
          corpoBruto,
        );
        if (
          !assinaturaRecebida ||
          !compararTempoConstante(assinaturaRecebida, assinaturaEsperada)
        ) {
          return new Response(
            JSON.stringify({ erro: "Assinatura HMAC do Sentry inválida ou ausente." }),
            {
              status: 401,
              headers: { ...CABECALHOS_PADRAO, "Content-Type": "application/json" },
            },
          );
        }
      } else {
        const cabecalhoAssinatura = requisicao.headers.get("x-hub-signature-256") || "";
        const hashEsperado = await assinarHmacSha256Hex(
          env.GITHUB_WEBHOOK_SECRET || "",
          corpoBruto,
        );
        const assinaturaEsperada = `sha256=${hashEsperado}`;
        if (
          !cabecalhoAssinatura ||
          !compararTempoConstante(cabecalhoAssinatura, assinaturaEsperada)
        ) {
          return new Response(
            JSON.stringify({ erro: "Assinatura HMAC do GitHub inválida ou ausente." }),
            {
              status: 401,
              headers: { ...CABECALHOS_PADRAO, "Content-Type": "application/json" },
            },
          );
        }
      }

      const payload = JSON.parse(corpoBruto) as Record<string, unknown>;
      const chaveCoordenacao = resolverChaveCoordenacaoWebhook(
        caminho,
        requisicao.headers,
        payload,
      );
      const criarRequisicaoEncaminhada = () =>
        new Request(requisicao.url, {
          method: requisicao.method,
          headers: requisicao.headers,
          body: corpoBruto,
        });

      if (chaveCoordenacao) {
        const coordenadorDo = env.COORDENADOR_ALERTAS_DO;
        const encaminharAoDo = async (): Promise<Response> => {
          const idDo = coordenadorDo.idFromName(chaveCoordenacao);
          const stub = coordenadorDo.get(idDo);
          return await stub.fetch(criarRequisicaoEncaminhada());
        };

        try {
          return await encaminharAoDo();
        } catch (erroPrimeiraTentativa) {
          if (!ehErroTransitorioDurableObject(erroPrimeiraTentativa)) {
            throw erroPrimeiraTentativa;
          }
          // Desconexão transitória de Durable Object (ex.: eviction/migração): reobtém stub novo e retenta 1 vez (operação idempotente no DO).
          try {
            return await encaminharAoDo();
          } catch (erroSegundaTentativa) {
            const detalhe = erroSegundaTentativa instanceof Error
              ? erroSegundaTentativa.message
              : String(erroSegundaTentativa);
            throw new Error(
              `Falha ao encaminhar webhook '${caminho}' ao Durable Object '${chaveCoordenacao}' após 2 tentativas: ${detalhe}`,
              { cause: erroSegundaTentativa },
            );
          }
        }
      }

      return await processarRequisicaoAlertas(criarRequisicaoEncaminhada(), env);
    }
  }

  return await processarRequisicaoAlertas(requisicao, env);
}

export default Sentry.withSentry(
  (env: AmbienteAlertas) => ({
    dsn: env.SENTRY_DSN,
    beforeSend: sanitizarEventoProprioSentry,
  }),
  {
    fetch(
      requisicao: Request,
      env: AmbienteAlertas,
      ctx?: ContextoExecucaoAlertas,
    ): Promise<Response> {
      const promessa = rotearOuProcessarRequisicaoAlertas(requisicao, env);
      ctx?.waitUntil?.(promessa);
      return promessa;
    },
    scheduled(controller: any, env: AmbienteAlertas): Promise<void> {
      return executarCronAlertas(env, controller);
    },
  },
);
