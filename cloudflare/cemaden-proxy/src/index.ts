// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

/**
 * Cloudflare Worker: Proxy Autenticado de Borda do CEMADEN (`aresta-cemaden-proxy`)
 *
 * Responsabilidades:
 * 1. Executar as consultas ao `resources.cemaden.gov.br` através do resolvedor DNS resiliente
 *    da Cloudflare (`1.1.1.1`), isolando falhas de `SERVFAIL` nos servidores autoritativos do
 *    CEMADEN e evitando timeouts na Edge Function `atualizar-dados-dinamicos`.
 * 2. Agrupar até 15 UFs por invocação em `GET /v1/cemaden/lote?ufs=...` sem executar
 *    `JSON.parse` nos payloads do CEMADEN (concatenação direta de `Uint8Array`), mantendo
 *    o consumo de CPU em ~1–2 ms dentro do plano gratuito do Cloudflare Workers.
 * 3. Transmitir em streaming puro o cadastro nacional `311_24.json` em `GET /v1/cemaden/cadastro`.
 */

import * as Sentry from "@sentry/cloudflare";
import {
  type ErroCemadenProxy,
  type RespostaSaudeCemadenProxy,
  ROTA_COLETAR_LOTE_UFS_CEMADEN,
  ROTA_OBTER_CADASTRO_CEMADEN,
  ROTA_VERIFICAR_SAUDE_CEMADEN_PROXY,
} from "../../../aresta_api/openapi/generated/ts/cemaden_proxy.ts";
import {
  type InterfaceRelatorSentry,
  relatarErroSentry,
} from "../../../supabase/functions/compartilhado/relator_sentry.ts";
import { validarAutenticacaoProxy } from "./autenticacao_proxy.ts";
import {
  analisarListaUfs,
  type ErroUfBruto,
  montarEnvelopeLoteBytes,
  type SucessoUfBruto,
  validarPayloadArrayJsonBruto,
} from "./montador_envelope_lote.ts";

export interface AmbienteCemadenProxy {
  CEMADEN_PROXY_TOKEN?: string;
  CEMADEN_URL_LEITURAS_UF_BASE?: string;
  CEMADEN_URL_CADASTRO_JSONP?: string;
  CEMADEN_TIMEOUT_UF_MS?: string;
  CEMADEN_ORCAMENTO_LOTE_MS?: string;
  CEMADEN_TIMEOUT_CADASTRO_MS?: string;
  CEMADEN_ATRASO_RETENTATIVA_MS?: string;
  SENTRY_DSN?: string;
  SENTRY_ENVIRONMENT?: string;
  relatorSentry?: InterfaceRelatorSentry;
}

export interface ContextoExecucaoProxy {
  waitUntil(promessa: Promise<unknown>): void;
}

const NOME_SERVICO_SENTRY = "cloudflare-cemaden-proxy";
const URL_CEMADEN_LEITURAS_UF_PADRAO =
  "https://resources.cemaden.gov.br/graficos/interativo/getJson2.php";
const URL_CEMADEN_CADASTRO_PADRAO =
  "https://resources.cemaden.gov.br/dados/311_24.json";
const USER_AGENT_UPSTREAM = "ArestaCemadenProxy/1.0 (+https://arestaclimb.com)";
const CONCORRENCIA_MINILOTE_UFS = 3;
const MAX_TENTATIVAS_UPSTREAM = 2;
const TIMEOUT_UF_PADRAO_MS = 6_000;
const ORCAMENTO_TOTAL_LOTE_PADRAO_MS = 20_000;
const MARGEM_MINIMA_ORCAMENTO_MS = 50;
const TIMEOUT_CADASTRO_PADRAO_MS = 10_000;
const ATRASO_RETENTATIVA_PADRAO_MS = 250;

const CABECALHOS_SEGURANCA: Readonly<Record<string, string>> = {
  "X-Robots-Tag": "noindex, nofollow",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
};

function lerInteiroPositivo(
  bruto: string | undefined,
  padrao: number,
  permitirZero = false,
): number {
  if (!bruto || !bruto.trim()) return padrao;
  const valor = Number(bruto.trim());
  if (!Number.isFinite(valor)) return padrao;
  if (permitirZero && valor === 0) return 0;
  return valor > 0 ? Math.floor(valor) : padrao;
}

function respostaJson(
  corpo: RespostaSaudeCemadenProxy | ErroCemadenProxy,
  status: number,
  cabecalhosExtras?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: {
      ...CABECALHOS_SEGURANCA,
      "Content-Type": "application/json; charset=utf-8",
      ...cabecalhosExtras,
    },
  });
}

function despacharRelatoSentry(
  promessa: Promise<unknown>,
  ctx?: ContextoExecucaoProxy,
): Promise<unknown> | void {
  if (ctx) {
    ctx.waitUntil(promessa);
    return;
  }
  return promessa;
}

async function aguardarMs(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((resolver) => setTimeout(resolver, ms));
}

type ResultadoTentativaUf =
  | { ok: true; bytesArrayJson: Uint8Array }
  | { ok: false; motivo: string; retentavel: boolean; falhaTransporte: boolean };

async function buscarUfCemadenUmaTentativa(
  urlBase: string,
  uf: string,
  timeoutMs: number,
): Promise<ResultadoTentativaUf> {
  const separador = urlBase.includes("?") ? "&" : "?";
  const url = `${urlBase}${separador}uf=${encodeURIComponent(uf)}`;

  try {
    const resp = await fetch(url, {
      headers: {
        "User-Agent": USER_AGENT_UPSTREAM,
        Accept: "application/json, text/plain, */*",
      },
      signal: AbortSignal.timeout(Math.max(1, timeoutMs)),
    });

    if (!resp.ok) {
      await resp.body?.cancel();
      return {
        ok: false,
        motivo: `HTTP ${resp.status}`,
        retentavel: resp.status >= 500 || resp.status === 429,
        falhaTransporte: false,
      };
    }

    const bytesBrutos = new Uint8Array(await resp.arrayBuffer());
    const validacao = validarPayloadArrayJsonBruto(bytesBrutos);
    if (validacao.valido) {
      return {
        ok: true,
        bytesArrayJson: bytesBrutos.subarray(
          validacao.inicio,
          validacao.fim,
        ),
      };
    }
    return {
      ok: false,
      motivo: validacao.motivo,
      retentavel: false,
      falhaTransporte: false,
    };
  } catch (erro) {
    return {
      ok: false,
      motivo: erro instanceof Error ? erro.message : String(erro),
      retentavel: true,
      falhaTransporte: true,
    };
  }
}

async function processarLoteUfs(
  req: Request,
  url: URL,
  env: AmbienteCemadenProxy,
  ctx?: ContextoExecucaoProxy,
): Promise<Response> {
  const analise = analisarListaUfs(url.searchParams.get("ufs"));
  if (!analise.ok) {
    return respostaJson({ erro: analise.erro }, 400);
  }

  const urlBase = (env.CEMADEN_URL_LEITURAS_UF_BASE ?? "").trim() ||
    URL_CEMADEN_LEITURAS_UF_PADRAO;
  const timeoutMs = lerInteiroPositivo(
    env.CEMADEN_TIMEOUT_UF_MS,
    TIMEOUT_UF_PADRAO_MS,
  );
  const orcamentoLoteMs = lerInteiroPositivo(
    env.CEMADEN_ORCAMENTO_LOTE_MS,
    ORCAMENTO_TOTAL_LOTE_PADRAO_MS,
  );
  const atrasoMs = lerInteiroPositivo(
    env.CEMADEN_ATRASO_RETENTATIVA_MS,
    ATRASO_RETENTATIVA_PADRAO_MS,
    true,
  );

  const prazoLimiteMs = Date.now() + orcamentoLoteMs;
  const sucessos: SucessoUfBruto[] = [];
  const erros: ErroUfBruto[] = [];

  for (let i = 0; i < analise.ufs.length; i += CONCORRENCIA_MINILOTE_UFS) {
    const restanteInicioMs = prazoLimiteMs - Date.now();
    if (restanteInicioMs <= MARGEM_MINIMA_ORCAMENTO_MS) {
      for (const ufRest of analise.ufs.slice(i)) {
        erros.push({
          uf: ufRest,
          motivo: "Orçamento de tempo do lote excedido no proxy.",
        });
      }
      break;
    }

    const minilote = analise.ufs.slice(i, i + CONCORRENCIA_MINILOTE_UFS);
    const timeoutTentativa1 = Math.min(timeoutMs, restanteInicioMs);
    const resultadosTentativa1 = await Promise.all(
      minilote.map(async (uf) => ({
        uf,
        resultado: await buscarUfCemadenUmaTentativa(
          urlBase,
          uf,
          timeoutTentativa1,
        ),
      })),
    );

    const todasFalhasTransporte =
      sucessos.length === 0 &&
      minilote.length >= 2 &&
      resultadosTentativa1.every(
        ({ resultado }) => !resultado.ok && resultado.falhaTransporte,
      );

    if (todasFalhasTransporte) {
      for (const { uf, resultado } of resultadosTentativa1) {
        if (!resultado.ok) {
          erros.push({ uf, motivo: resultado.motivo });
        }
      }
      for (const ufRest of analise.ufs.slice(i + minilote.length)) {
        erros.push({
          uf: ufRest,
          motivo:
            "Abortado pelo circuit-breaker do proxy após falha total no mini-lote anterior.",
        });
      }
      break;
    }

    const pendentesRetentativa: Array<{ uf: string; motivoAnterior: string }> =
      [];

    for (const { uf, resultado } of resultadosTentativa1) {
      if (resultado.ok) {
        sucessos.push({ uf, bytesArrayJson: resultado.bytesArrayJson });
      } else if (resultado.retentavel && MAX_TENTATIVAS_UPSTREAM > 1) {
        pendentesRetentativa.push({ uf, motivoAnterior: resultado.motivo });
      } else {
        erros.push({ uf, motivo: resultado.motivo });
      }
    }

    if (pendentesRetentativa.length > 0) {
      const restanteParaRetryMs = prazoLimiteMs - Date.now();
      if (restanteParaRetryMs > atrasoMs + MARGEM_MINIMA_ORCAMENTO_MS) {
        await aguardarMs(atrasoMs);
        const timeoutTentativa2 = Math.min(
          timeoutMs,
          Math.max(1, prazoLimiteMs - Date.now()),
        );
        const resultadosTentativa2 = await Promise.all(
          pendentesRetentativa.map(async ({ uf }) => ({
            uf,
            resultado: await buscarUfCemadenUmaTentativa(
              urlBase,
              uf,
              timeoutTentativa2,
            ),
          })),
        );
        for (const { uf, resultado } of resultadosTentativa2) {
          if (resultado.ok) {
            sucessos.push({ uf, bytesArrayJson: resultado.bytesArrayJson });
          } else {
            erros.push({ uf, motivo: resultado.motivo });
          }
        }
      } else {
        for (const { uf, motivoAnterior } of pendentesRetentativa) {
          erros.push({ uf, motivo: motivoAnterior });
        }
      }
    }

    if (
      sucessos.length === 0 &&
      minilote.length >= 2 &&
      i + minilote.length < analise.ufs.length
    ) {
      for (const ufRest of analise.ufs.slice(i + minilote.length)) {
        erros.push({
          uf: ufRest,
          motivo:
            "Abortado pelo circuit-breaker do proxy após falha total no mini-lote anterior.",
        });
      }
      break;
    }
  }

  const corpoEnvelope = montarEnvelopeLoteBytes(sucessos, erros);

  if (sucessos.length === 0) {
    const resumoErros = erros.map((e) => `${e.uf} (${e.motivo})`).join(", ");
    const promessaSentry = relatarErroSentry(
      new Error(
        `Todas as ${analise.ufs.length} UFs falharam no proxy CEMADEN: ${resumoErros}`,
      ),
      {
        dsn: env.SENTRY_DSN,
        servico: NOME_SERVICO_SENTRY,
        ambiente: env.SENTRY_ENVIRONMENT ?? "producao",
        nivel: "warning",
        fingerprint: ["cemaden-proxy-lote-falha-total"],
        tags: { origem: "cemaden_upstream", rota: "lote" },
        extras: { ufs_solicitadas: analise.ufs, resumo_erros: resumoErros },
        requisicao: req,
      },
      env.relatorSentry,
    );
    await despacharRelatoSentry(promessaSentry, ctx);

    return new Response(corpoEnvelope, {
      status: 502,
      headers: {
        ...CABECALHOS_SEGURANCA,
        "Content-Type": "application/json; charset=utf-8",
      },
    });
  }

  return new Response(corpoEnvelope, {
    status: 200,
    headers: {
      ...CABECALHOS_SEGURANCA,
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

async function processarCadastro(
  req: Request,
  env: AmbienteCemadenProxy,
  ctx?: ContextoExecucaoProxy,
): Promise<Response> {
  const urlCadastro = (env.CEMADEN_URL_CADASTRO_JSONP ?? "").trim() ||
    URL_CEMADEN_CADASTRO_PADRAO;
  const timeoutMs = lerInteiroPositivo(
    env.CEMADEN_TIMEOUT_CADASTRO_MS,
    TIMEOUT_CADASTRO_PADRAO_MS,
  );
  const atrasoMs = lerInteiroPositivo(
    env.CEMADEN_ATRASO_RETENTATIVA_MS,
    ATRASO_RETENTATIVA_PADRAO_MS,
    true,
  );

  let ultimoMotivo = "Falha desconhecida ao consultar cadastro CEMADEN.";

  for (let tentativa = 1; tentativa <= MAX_TENTATIVAS_UPSTREAM; tentativa++) {
    let retentavel = false;
    try {
      const resp = await fetch(urlCadastro, {
        headers: { "User-Agent": USER_AGENT_UPSTREAM },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (resp.ok) {
        // Streaming direto sem bufferizar o corpo no Worker
        return new Response(resp.body, {
          status: 200,
          headers: {
            ...CABECALHOS_SEGURANCA,
            "Content-Type": resp.headers.get("Content-Type") ??
              "text/plain; charset=utf-8",
          },
        });
      }
      await resp.body?.cancel();
      ultimoMotivo = `HTTP ${resp.status}`;
      retentavel = resp.status >= 500 || resp.status === 429;
    } catch (erro) {
      ultimoMotivo = erro instanceof Error ? erro.message : String(erro);
      retentavel = true;
    }

    if (retentavel && tentativa < MAX_TENTATIVAS_UPSTREAM) {
      await aguardarMs(atrasoMs);
    } else {
      break;
    }
  }

  const promessaSentry = relatarErroSentry(
    new Error(
      `Falha ao obter cadastro 311_24.json do CEMADEN via proxy: ${ultimoMotivo}`,
    ),
    {
      dsn: env.SENTRY_DSN,
      servico: NOME_SERVICO_SENTRY,
      ambiente: env.SENTRY_ENVIRONMENT ?? "producao",
      nivel: "warning",
      fingerprint: ["cemaden-proxy-cadastro-falha"],
      tags: { origem: "cemaden_upstream", rota: "cadastro" },
      extras: { motivo: ultimoMotivo },
      requisicao: req,
    },
    env.relatorSentry,
  );
  await despacharRelatoSentry(promessaSentry, ctx);

  return respostaJson(
    { erro: `Falha ao consultar cadastro CEMADEN: ${ultimoMotivo}` },
    502,
  );
}

/** Roteador HTTP principal do Worker `aresta-cemaden-proxy`. */
export async function processarRequisicao(
  req: Request,
  env: AmbienteCemadenProxy = {},
  ctx?: ContextoExecucaoProxy,
): Promise<Response> {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return respostaJson(
      { erro: "Método HTTP não permitido." },
      405,
      { Allow: "GET, HEAD" },
    );
  }

  const url = new URL(req.url);
  const caminho = url.pathname;

  if (caminho === ROTA_VERIFICAR_SAUDE_CEMADEN_PROXY) {
    return respostaJson(
      { status: "ok", servico: "aresta-cemaden-proxy" },
      200,
    );
  }

  if (
    caminho !== ROTA_COLETAR_LOTE_UFS_CEMADEN &&
    caminho !== ROTA_OBTER_CADASTRO_CEMADEN
  ) {
    return respostaJson({ erro: "Rota não encontrada." }, 404);
  }

  const auth = await validarAutenticacaoProxy(req, env.CEMADEN_PROXY_TOKEN);
  if (!auth.ok) {
    if (auth.erroConfiguracao) {
      const promessaSentry = relatarErroSentry(
        new Error(auth.motivo),
        {
          dsn: env.SENTRY_DSN,
          servico: NOME_SERVICO_SENTRY,
          ambiente: env.SENTRY_ENVIRONMENT ?? "producao",
          nivel: "error",
          fingerprint: ["cemaden-proxy-token-ausente"],
          tags: { origem: "configuracao" },
          requisicao: req,
        },
        env.relatorSentry,
      );
      await despacharRelatoSentry(promessaSentry, ctx);
    }
    return respostaJson({ erro: auth.motivo }, auth.status);
  }

  if (caminho === ROTA_COLETAR_LOTE_UFS_CEMADEN) {
    return await processarLoteUfs(req, url, env, ctx);
  }

  return await processarCadastro(req, env, ctx);
}

export default Sentry.withSentry(
  (env: AmbienteCemadenProxy) => ({
    dsn: env.SENTRY_DSN,
    environment: env.SENTRY_ENVIRONMENT ?? "producao",
    beforeSend(event) {
      if (event.request?.headers) {
        delete event.request.headers["authorization"];
        delete event.request.headers["cookie"];
        delete event.request.headers["x-api-key"];
        delete event.request.headers["cf-access-client-id"];
        delete event.request.headers["cf-access-client-secret"];
        delete event.request.headers["cf-access-jwt-assertion"];
      }
      return event;
    },
  }),
  {
    fetch(
      req: Request,
      env: AmbienteCemadenProxy,
      ctx: ContextoExecucaoProxy,
    ): Promise<Response> {
      return processarRequisicao(req, env, ctx);
    },
  },
);
