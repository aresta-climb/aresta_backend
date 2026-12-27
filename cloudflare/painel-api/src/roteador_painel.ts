// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Roteador HTTP e orquestrador do cron agendado (`scheduled`) do Worker `aresta-painel-api`.
 *
 * Camada fina responsável por:
 * - Cabeçalhos anti-indexação e privacidade (`no-store`) em 100% das respostas;
 * - Autenticação JWT Supabase + RBAC (`admin`, `dev`, `autor_croqui`) em modo fail-closed;
 * - Despacho para os módulos de domínio (Supabase RBAC, Logs R2, Sondas Uptime e Sentry API);
 * - Observabilidade obrigatória no Sentry (`relator_sentry.ts`) e Sentry Crons (`sentry_crons.ts`).
 */

import {
  type ContainerDegradadoPainel,
  type EstadoBancoSupabase,
  type LinhaLogUptimeBackends,
  type LinhaLogVmGcp,
  type ParametrosConsultaErrosSentry,
  type RequisicaoSalvarContaPainel,
  type RespostaHealthPainelApi,
  type RespostaIngestaoOperacional,
  type RespostaSaudeBackends,
  type RespostaSessaoPainel,
  ROTA_INGERIR_METRICAS_VM_GCP,
  ROTA_LISTAR_CONTAS_PAINEL,
  ROTA_OBTER_ERROS_SENTRY,
  ROTA_OBTER_ROBOTS_TXT_PAINEL,
  ROTA_OBTER_SAUDE_BACKENDS,
  ROTA_OBTER_SAUDE_PAINEL_API,
  ROTA_OBTER_SESSAO_PAINEL,
  ROTA_REVOGAR_CONTA_PAINEL,
  ROTA_SALVAR_CONTA_PAINEL,
} from "../../../aresta_api/openapi/generated/ts/painel.ts";
import {
  type ContextoExecucaoAssincrona,
  type InterfaceRelatorSentry,
  relatarErroSentry,
} from "../../../supabase/functions/compartilhado/relator_sentry.ts";
import {
  enviarCheckInSentryCrons,
  gerarIdCheckInSentry,
  type InterfaceRelatorSentryCrons,
} from "../../../supabase/functions/compartilhado/sentry_crons.ts";
import {
  type CacheVolatilPainel,
  ClienteSentryApiHttp,
  type InterfaceClienteSentryApi,
} from "./cliente_sentry_api.ts";
import {
  ClienteSupabasePainelHttp,
  ErroDominioPainel,
  type InterfaceClienteSupabasePainel,
  type ResultadoResolverSessaoDb,
  type UsuarioAutenticadoSupabase,
} from "./cliente_supabase_painel.ts";
import {
  agregarDisponibilidadeAlvos,
  anexarLinhaNdjsonR2,
  type BucketR2Compativel,
  compactarLogsDiaAnteriorR2,
  lerLinhasPeriodoR2,
} from "./repositorio_logs_r2.ts";
import {
  compararSegredoTempoConstante,
  extrairBearerToken,
  formatarDataUtc,
  resolverIntervaloDatasUtc,
  responderErroPainel,
  responderJsonPainel,
  responderTextoPainel,
} from "./seguranca.ts";
import { executarSondasUptimeBackends } from "./sonda_uptime_backends.ts";

export const NOME_SERVICO_PAINEL_API = "aresta-painel-api";
export const TAG_SERVICO_SENTRY_PAINEL = "painel-api";
export const MONITOR_SLUG_UPTIME_PAINEL = "aresta-painel-uptime-cron";
const CONTEUDO_ROBOTS_TXT_BLOQUEADO = "User-agent: *\nDisallow: /\n";
const PREFIXO_REVOGAR_CONTA = ROTA_REVOGAR_CONTA_PAINEL.replace("{conta_id}", "");
const PAPEIS_VALIDOS = new Set(["admin", "dev", "autor_croqui"]);
const AMBIENTES_SENTRY_VALIDOS = new Set(["producao", "teste", "dev"]);
const REGEX_UUID_VALIDO =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REGEX_SERVICO_SENTRY_VALIDO = /^[A-Za-z0-9._-]{1,64}$/;

export interface AmbientePainelApi {
  SUPABASE_URL?: string;
  SUPABASE_PUBLISHABLE_KEY?: string;
  SUPABASE_SECRET_KEY?: string;
  SENTRY_DSN?: string;
  SENTRY_ORG_SLUG?: string;
  SENTRY_API_TOKEN?: string;
  SENTRY_ENVIRONMENT?: string;
  PAINEL_INGESTAO_VM_TOKEN?: string;
  CEMADEN_PROXY_CF_ACCESS_CLIENT_ID?: string;
  CEMADEN_PROXY_CF_ACCESS_CLIENT_SECRET?: string;
  OPEN_METEO_PROXY_CF_ACCESS_CLIENT_ID?: string;
  OPEN_METEO_PROXY_CF_ACCESS_CLIENT_SECRET?: string;
  CLIMA_HISTORICO_BUCKET?: BucketR2Compativel;
  SERVING_BUCKET?: BucketR2Compativel;
  DINAMICO_BUCKET?: BucketR2Compativel;
  // Injeções determinísticas para testes (sem mocks de código interno)
  clienteSupabase?: InterfaceClienteSupabasePainel;
  clienteSentryApi?: InterfaceClienteSentryApi;
  cacheVolatil?: CacheVolatilPainel;
  relatorSentry?: InterfaceRelatorSentry;
  relatorSentryCrons?: InterfaceRelatorSentryCrons;
  fetchSondas?: typeof fetch;
  fetchSentry?: typeof fetch;
  agora?: () => Date;
}

interface SessaoAutenticadaContexto {
  usuario: UsuarioAutenticadoSupabase;
  sessaoDb: ResultadoResolverSessaoDb;
}

function obterAgora(env: AmbientePainelApi): Date {
  return env.agora ? env.agora() : new Date();
}

function resolverClienteSupabase(
  env: AmbientePainelApi,
): InterfaceClienteSupabasePainel {
  if (env.clienteSupabase) {
    return env.clienteSupabase;
  }
  const chavePublicavel = env.SUPABASE_PUBLISHABLE_KEY?.trim() ?? "";
  const chaveSecreta = env.SUPABASE_SECRET_KEY?.trim() ?? "";
  if (!chavePublicavel || !chaveSecreta) {
    throw new Error(
      "Credenciais modernas do Supabase (SUPABASE_PUBLISHABLE_KEY e SUPABASE_SECRET_KEY) ausentes no Worker painel-api.",
    );
  }
  return new ClienteSupabasePainelHttp({
    urlSupabase: env.SUPABASE_URL,
    chavePublicavel,
    chaveSecreta,
  });
}

function resolverClienteSentryApi(
  env: AmbientePainelApi,
): InterfaceClienteSentryApi {
  if (env.clienteSentryApi) {
    return env.clienteSentryApi;
  }
  const org = env.SENTRY_ORG_SLUG?.trim() || "aresta-climb";
  const token = env.SENTRY_API_TOKEN?.trim() ?? "";
  if (!token) {
    throw new Error("Segredo SENTRY_API_TOKEN ausente no Worker painel-api.");
  }
  const cachePadrao = env.cacheVolatil ??
    (globalThis as { caches?: { default?: CacheVolatilPainel } }).caches?.default;
  return new ClienteSentryApiHttp({
    organizacao: org,
    tokenApi: token,
    cache: cachePadrao,
    fetchFn: env.fetchSentry,
  });
}

function exigirBucketHistorico(env: AmbientePainelApi): BucketR2Compativel {
  if (!env.CLIMA_HISTORICO_BUCKET) {
    throw new Error("Binding R2 CLIMA_HISTORICO_BUCKET não configurado.");
  }
  return env.CLIMA_HISTORICO_BUCKET;
}

async function autenticarSessao(
  req: Request,
  env: AmbientePainelApi,
): Promise<SessaoAutenticadaContexto | Response> {
  const token = extrairBearerToken(req);
  if (!token) {
    return responderErroPainel(
      "NAO_AUTENTICADO",
      "Cabeçalho Authorization Bearer obrigatório.",
      401,
    );
  }
  const clienteSupabase = resolverClienteSupabase(env);
  const usuario = await clienteSupabase.validarJwtUsuario(token);
  if (!usuario) {
    return responderErroPainel(
      "TOKEN_INVALIDO",
      "Sessão Supabase inválida ou expirada.",
      401,
    );
  }
  const sessaoDb = await clienteSupabase.resolverSessaoPainel(usuario);
  return { usuario, sessaoDb };
}

function verificarPapeisPermitidos(
  contexto: SessaoAutenticadaContexto,
  papeisPermitidos: ReadonlyArray<"admin" | "dev" | "autor_croqui">,
): Response | null {
  if (!contexto.sessaoDb.autorizado || !contexto.sessaoDb.papel) {
    return responderErroPainel(
      "ACESSO_RESTRITO",
      "Conta autenticada sem papel autorizado no Painel Aresta.",
      403,
    );
  }
  if (!papeisPermitidos.includes(contexto.sessaoDb.papel)) {
    return responderErroPainel(
      "PAPEL_INSUFICIENTE",
      "Seu papel atual não possui permissão para acessar este recurso.",
      403,
    );
  }
  return null;
}

async function exigirSessaoComPapeis(
  req: Request,
  env: AmbientePainelApi,
  papeisPermitidos: ReadonlyArray<"admin" | "dev" | "autor_croqui">,
): Promise<SessaoAutenticadaContexto | Response> {
  const auth = await autenticarSessao(req, env);
  if (auth instanceof Response) return auth;
  const negado = verificarPapeisPermitidos(auth, papeisPermitidos);
  if (negado) return negado;
  return auth;
}

function validarRequisicaoSalvarConta(
  bruto: unknown,
): RequisicaoSalvarContaPainel | null {
  if (!bruto || typeof bruto !== "object") return null;
  const obj = bruto as Record<string, unknown>;
  if (typeof obj.email !== "string" || obj.email.trim().length === 0) return null;
  if (typeof obj.papel !== "string" || !PAPEIS_VALIDOS.has(obj.papel)) return null;
  if (
    !Array.isArray(obj.croquis_permitidos) ||
    !obj.croquis_permitidos.every((c) => typeof c === "string")
  ) {
    return null;
  }
  if (obj.ativo !== undefined && typeof obj.ativo !== "boolean") return null;

  return {
    email: obj.email,
    papel: obj.papel as "admin" | "dev" | "autor_croqui",
    croquis_permitidos: obj.croquis_permitidos,
    ...(obj.ativo !== undefined ? { ativo: obj.ativo } : {}),
  };
}

function validarRequisicaoIngestaoVm(
  bruto: unknown,
  agoraIso: string,
): LinhaLogVmGcp | null {
  if (!bruto || typeof bruto !== "object") return null;
  const obj = bruto as Record<string, unknown>;
  const numericos = [
    obj.ram_pct,
    obj.disco_pct,
    obj.load_1m,
    obj.load_5m,
    obj.load_15m,
    obj.containers_saudaveis,
  ];
  if (!numericos.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0)) {
    return null;
  }
  if ((obj.ram_pct as number) > 100 || (obj.disco_pct as number) > 100) {
    return null;
  }
  if (!Array.isArray(obj.containers_degradados)) {
    return null;
  }
  const degradados: ContainerDegradadoPainel[] = [];
  for (const item of obj.containers_degradados) {
    if (!item || typeof item !== "object") return null;
    const reg = item as Record<string, unknown>;
    if (typeof reg.nome !== "string" || typeof reg.estado !== "string") return null;
    degradados.push({
      nome: reg.nome,
      estado: reg.estado,
      ...(typeof reg.detalhe === "string" || reg.detalhe === null
        ? { detalhe: reg.detalhe }
        : {}),
    });
  }

  let ts = agoraIso;
  if (obj.ts !== undefined) {
    if (
      typeof obj.ts !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(obj.ts) ||
      Number.isNaN(Date.parse(obj.ts))
    ) {
      return null;
    }
    ts = obj.ts;
  }

  return {
    ts,
    ram_pct: obj.ram_pct as number,
    disco_pct: obj.disco_pct as number,
    load_1m: obj.load_1m as number,
    load_5m: obj.load_5m as number,
    load_15m: obj.load_15m as number,
    containers_saudaveis: Math.round(obj.containers_saudaveis as number),
    containers_degradados: degradados,
  };
}

async function lerCorpoJsonSeguro(req: Request): Promise<unknown | null> {
  try {
    return await req.json();
  } catch {
    return null;
  }
}

/**
 * Roteador principal das requisições HTTP do Worker `aresta-painel-api`.
 */
export async function processarRequisicaoPainel(
  req: Request,
  env: AmbientePainelApi = {},
  ctx?: ContextoExecucaoAssincrona,
): Promise<Response> {
  const url = new URL(req.url);
  const caminho = url.pathname;
  const agora = obterAgora(env);

  if (caminho === ROTA_OBTER_ROBOTS_TXT_PAINEL) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      return responderErroPainel("METODO_NAO_PERMITIDO", "Método não permitido.", 405);
    }
    return responderTextoPainel(CONTEUDO_ROBOTS_TXT_BLOQUEADO, 200);
  }

  if (caminho === ROTA_OBTER_SAUDE_PAINEL_API) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      return responderErroPainel("METODO_NAO_PERMITIDO", "Método não permitido.", 405);
    }
    const payload: RespostaHealthPainelApi = {
      ok: true,
      servico: NOME_SERVICO_PAINEL_API,
      ts: agora.toISOString(),
    };
    return responderJsonPainel(payload, 200);
  }

  try {
    // Rota máquina-a-máquina: POST /api/v1/painel/ingestao/vm-gcp
    if (caminho === ROTA_INGERIR_METRICAS_VM_GCP) {
      if (req.method !== "POST") {
        return responderErroPainel("METODO_NAO_PERMITIDO", "Use POST nesta rota.", 405);
      }
      const tokenEsperado = env.PAINEL_INGESTAO_VM_TOKEN?.trim() ?? "";
      const tokenRecebido = extrairBearerToken(req) ?? "";
      if (!compararSegredoTempoConstante(tokenRecebido, tokenEsperado)) {
        return responderErroPainel(
          "TOKEN_INGESTAO_INVALIDO",
          "Token máquina-a-máquina ausente ou inválido.",
          401,
        );
      }
      const corpo = await lerCorpoJsonSeguro(req);
      const linha = validarRequisicaoIngestaoVm(corpo, agora.toISOString());
      if (!linha) {
        return responderErroPainel(
          "PAYLOAD_INVALIDO",
          "Payload de métricas da VM GCP inválido.",
          400,
        );
      }
      const bucket = exigirBucketHistorico(env);
      const chaveR2 = await anexarLinhaNdjsonR2(bucket, "vm_gcp", linha);
      const resposta: RespostaIngestaoOperacional = {
        aceito: true,
        chave_r2: chaveR2,
        registrado_em: agora.toISOString(),
      };
      return responderJsonPainel(resposta, 202);
    }

    // Demais rotas sob /api/v1/painel/* exigem sessão Supabase autenticada
    if (caminho === ROTA_OBTER_SESSAO_PAINEL) {
      if (req.method !== "GET") {
        return responderErroPainel("METODO_NAO_PERMITIDO", "Use GET nesta rota.", 405);
      }
      const auth = await autenticarSessao(req, env);
      if (auth instanceof Response) return auth;
      const resposta: RespostaSessaoPainel = {
        autenticado: true,
        autorizado: auth.sessaoDb.autorizado,
        papel: auth.sessaoDb.papel,
        croquis_permitidos: auth.sessaoDb.croquis_permitidos,
        email: auth.usuario.email,
      };
      return responderJsonPainel(resposta, 200);
    }

    if (caminho === ROTA_LISTAR_CONTAS_PAINEL || caminho === ROTA_SALVAR_CONTA_PAINEL) {
      if (req.method !== "GET" && req.method !== "PUT") {
        return responderErroPainel("METODO_NAO_PERMITIDO", "Use GET ou PUT nesta rota.", 405);
      }
      const auth = await exigirSessaoComPapeis(req, env, ["admin"]);
      if (auth instanceof Response) return auth;

      const clienteSupabase = resolverClienteSupabase(env);
      if (req.method === "GET") {
        const listagem = await clienteSupabase.listarContasEAuditoria();
        return responderJsonPainel(listagem, 200);
      }

      const corpo = await lerCorpoJsonSeguro(req);
      const payloadSalvar = validarRequisicaoSalvarConta(corpo);
      if (!payloadSalvar) {
        return responderErroPainel(
          "PAYLOAD_INVALIDO",
          "Informe email válido, papel (admin|dev|autor_croqui) e lista croquis_permitidos.",
          400,
        );
      }
      const contaSalva = await clienteSupabase.salvarContaPainel(
        auth.usuario.userId,
        payloadSalvar,
      );
      return responderJsonPainel(contaSalva, 200);
    }

    if (caminho.startsWith(PREFIXO_REVOGAR_CONTA)) {
      if (req.method !== "DELETE") {
        return responderErroPainel("METODO_NAO_PERMITIDO", "Use DELETE nesta rota.", 405);
      }
      let contaId = "";
      try {
        contaId = decodeURIComponent(caminho.slice(PREFIXO_REVOGAR_CONTA.length)).trim();
      } catch {
        return responderErroPainel("CONTA_ID_INVALIDO", "Identificador de conta malformado.", 400);
      }
      if (!REGEX_UUID_VALIDO.test(contaId)) {
        return responderErroPainel(
          "CONTA_ID_INVALIDO",
          "Identificador de conta deve ser um UUID válido.",
          400,
        );
      }
      const auth = await exigirSessaoComPapeis(req, env, ["admin"]);
      if (auth instanceof Response) return auth;

      const clienteSupabase = resolverClienteSupabase(env);
      const resposta = await clienteSupabase.revogarContaPainel(auth.usuario.userId, contaId);
      return responderJsonPainel(resposta, 200);
    }

    if (caminho === ROTA_OBTER_SAUDE_BACKENDS) {
      if (req.method !== "GET") {
        return responderErroPainel("METODO_NAO_PERMITIDO", "Use GET nesta rota.", 405);
      }
      const auth = await exigirSessaoComPapeis(req, env, ["admin", "dev"]);
      if (auth instanceof Response) return auth;

      let intervalo: { inicio: string; fim: string; datasUtc: string[] };
      try {
        intervalo = resolverIntervaloDatasUtc(
          url.searchParams.get("inicio"),
          url.searchParams.get("fim"),
          agora,
        );
      } catch (erroPeriodo) {
        return responderErroPainel(
          "INTERVALO_INVALIDO",
          erroPeriodo instanceof Error ? erroPeriodo.message : String(erroPeriodo),
          400,
        );
      }

      const bucket = exigirBucketHistorico(env);
      const clienteSupabase = resolverClienteSupabase(env);
      const [logsUptime, logsVmGcp, snapshotBanco] = await Promise.all([
        lerLinhasPeriodoR2<LinhaLogUptimeBackends>(
          bucket,
          "uptime_backends",
          intervalo.datasUtc,
        ),
        lerLinhasPeriodoR2<LinhaLogVmGcp>(bucket, "vm_gcp", intervalo.datasUtc),
        clienteSupabase.obterSnapshotSaudeBanco().catch(async (erroBanco): Promise<EstadoBancoSupabase | null> => {
          await relatarErroSentry(
            erroBanco,
            {
              dsn: env.SENTRY_DSN,
              servico: TAG_SERVICO_SENTRY_PAINEL,
              ambiente: env.SENTRY_ENVIRONMENT,
              requisicao: req,
              contextoExecucao: ctx,
              tags: { operacao: "snapshot_saude_banco" },
            },
            env.relatorSentry,
          );
          return null;
        }),
      ]);

      const resposta: RespostaSaudeBackends = {
        inicio: intervalo.inicio,
        fim: intervalo.fim,
        resumo_alvos: agregarDisponibilidadeAlvos(logsUptime),
        logs_uptime: logsUptime,
        logs_vm_gcp: logsVmGcp,
        banco_supabase: snapshotBanco,
      };
      return responderJsonPainel(resposta, 200);
    }

    if (caminho === ROTA_OBTER_ERROS_SENTRY) {
      if (req.method !== "GET") {
        return responderErroPainel("METODO_NAO_PERMITIDO", "Use GET nesta rota.", 405);
      }
      const auth = await exigirSessaoComPapeis(req, env, ["admin", "dev"]);
      if (auth instanceof Response) return auth;

      const ambienteBruto = url.searchParams.get("ambiente")?.trim() || null;
      if (ambienteBruto !== null && !AMBIENTES_SENTRY_VALIDOS.has(ambienteBruto)) {
        return responderErroPainel(
          "AMBIENTE_INVALIDO",
          "Parâmetro ambiente deve ser producao, teste ou dev.",
          400,
        );
      }

      const servicoBruto = url.searchParams.get("servico")?.trim() || undefined;
      if (servicoBruto !== undefined && !REGEX_SERVICO_SENTRY_VALIDO.test(servicoBruto)) {
        return responderErroPainel(
          "SERVICO_INVALIDO",
          "Parâmetro servico contém caracteres inválidos.",
          400,
        );
      }

      const paramsSentry: ParametrosConsultaErrosSentry = {
        periodo: url.searchParams.get("periodo")?.trim() || undefined,
        projeto: url.searchParams.get("projeto")?.trim() || undefined,
        servico: servicoBruto,
        ambiente: ambienteBruto as "producao" | "teste" | "dev" | null,
      };

      const clienteSentry = resolverClienteSentryApi(env);
      const resposta = await clienteSentry.consultarErros(paramsSentry);
      return responderJsonPainel(resposta, 200);
    }

    return responderErroPainel("NAO_ENCONTRADO", "Rota não encontrada.", 404);
  } catch (erro: unknown) {
    if (erro instanceof ErroDominioPainel) {
      return responderErroPainel(erro.codigo, erro.message, erro.statusHttp);
    }

    await relatarErroSentry(
      erro,
      {
        dsn: env.SENTRY_DSN,
        servico: TAG_SERVICO_SENTRY_PAINEL,
        ambiente: env.SENTRY_ENVIRONMENT,
        requisicao: req,
        contextoExecucao: ctx,
        tags: { rota: caminho },
      },
      env.relatorSentry,
    );

    const mensagem = erro instanceof Error ? erro.message : String(erro);
    return responderErroPainel(
      "ERRO_INTEGRACAO_PAINEL",
      "Falha ao processar a requisição no backend do painel.",
      502,
      mensagem,
    );
  }
}

function construirCabecalhosAcessoSondas(
  env: AmbientePainelApi,
): Record<string, Record<string, string>> {
  const mapa: Record<string, Record<string, string>> = {};
  const pares: ReadonlyArray<
    [string, string | undefined, string | undefined]
  > = [
    [
      "aresta-cemaden-proxy",
      env.CEMADEN_PROXY_CF_ACCESS_CLIENT_ID,
      env.CEMADEN_PROXY_CF_ACCESS_CLIENT_SECRET,
    ],
    [
      "open-meteo-proxy-vm",
      env.OPEN_METEO_PROXY_CF_ACCESS_CLIENT_ID,
      env.OPEN_METEO_PROXY_CF_ACCESS_CLIENT_SECRET,
    ],
  ];
  for (const [alvoId, idBruto, segredoBruto] of pares) {
    const id = idBruto?.trim() ?? "";
    const segredo = segredoBruto?.trim() ?? "";
    if (id && segredo) {
      mapa[alvoId] = {
        "CF-Access-Client-Id": id,
        "CF-Access-Client-Secret": segredo,
      };
    }
  }
  return mapa;
}

/**
 * Executa o cron periódico de 5 minutos (`scheduled`) do Worker `aresta-painel-api`:
 * 1. Emite check-in `in_progress` no Sentry Crons (`aresta-painel-uptime-cron`);
 * 2. Sonda os 13 alvos canônicos e anexa o resultado no NDJSON do dia no R2 Privado;
 * 3. Após `00:05 UTC`, compacta de forma não-destrutiva os logs `.ndjson` de `D-1` para `.ndjson.gz`;
 * 4. Emite check-in `ok` ou reporta ao Sentry + check-in `error` propagando a falha (Fail-Fast).
 */
export async function executarCronUptimePainel(
  env: AmbientePainelApi,
  ctx?: ContextoExecucaoAssincrona,
): Promise<void> {
  const agora = obterAgora(env);
  const inicioMs = Date.now();
  const checkInId = gerarIdCheckInSentry();
  const ambiente = env.SENTRY_ENVIRONMENT?.trim() || "producao";

  await enviarCheckInSentryCrons(
    {
      dsn: env.SENTRY_DSN,
      monitorSlug: MONITOR_SLUG_UPTIME_PAINEL,
      checkInId,
      status: "in_progress",
      ambiente,
      expressaoCron: "*/5 * * * *",
    },
    env.relatorSentryCrons,
  );

  try {
    const bucket = exigirBucketHistorico(env);
    const clienteSupabase = resolverClienteSupabase(env);
    const cabecalhosPorAlvo = construirCabecalhosAcessoSondas(env);
    const linha = await executarSondasUptimeBackends({
      clienteSupabase,
      fetchFn: env.fetchSondas,
      cabecalhosPorAlvo,
      agoraIso: () => agora.toISOString(),
    });
    await anexarLinhaNdjsonR2(bucket, "uptime_backends", linha);

    const minutosDoDiaUtc = agora.getUTCHours() * 60 + agora.getUTCMinutes();
    if (minutosDoDiaUtc >= 5) {
      const dataAnteriorUtc = formatarDataUtc(
        new Date(agora.getTime() - 86_400_000),
      );
      await compactarLogsDiaAnteriorR2(bucket, dataAnteriorUtc);
    }

    const duracaoSegundos = Math.max(0, Date.now() - inicioMs) / 1000;
    await enviarCheckInSentryCrons(
      {
        dsn: env.SENTRY_DSN,
        monitorSlug: MONITOR_SLUG_UPTIME_PAINEL,
        checkInId,
        status: "ok",
        ambiente,
        duracaoSegundos,
      },
      env.relatorSentryCrons,
    );
  } catch (erro: unknown) {
    await relatarErroSentry(
      erro,
      {
        dsn: env.SENTRY_DSN,
        servico: TAG_SERVICO_SENTRY_PAINEL,
        ambiente,
        contextoExecucao: ctx,
        tags: { origem: "cron_uptime_backends" },
      },
      env.relatorSentry,
    );

    const duracaoSegundos = Math.max(0, Date.now() - inicioMs) / 1000;
    await enviarCheckInSentryCrons(
      {
        dsn: env.SENTRY_DSN,
        monitorSlug: MONITOR_SLUG_UPTIME_PAINEL,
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
