// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  ROTA_LISTAR_VITRINE_CROQUIS,
  ROTA_OBTER_ASSETLINKS_ANDROID,
  ROTA_OBTER_ASSOCIACAO_IOS,
  ROTA_OBTER_FAVICON_ICO,
  ROTA_OBTER_FAVICON_SVG,
  ROTA_OBTER_INDICE_BUSCA_VITRINE,
  ROTA_OBTER_ROBOTS_TXT,
  ROTA_OBTER_SITEMAP_VITRINE,
  ROTA_PURGAR_CACHE_VITRINE,
  ROTA_VERIFICAR_SAUDE_APP_LINKS,
  RespostaPurgarCacheVitrine,
} from "../../../aresta_api/openapi/generated/ts/app_links.ts";
import {
  AmbienteMidiaPerfil,
  ehRotaMidiaPerfil,
  processarRequisicaoMidiaPerfil,
} from "./servico_midia_perfil_r2.ts";
import {
  analisarRotaLink,
  analisarRotaSubsitemapVitrine,
  analisarRotaVitrineEntidade,
  extrairSlugThumbnailOg,
} from "./analisador_rota_link.ts";
import {
  CacheWorkersPurga,
  ClienteServingCdn,
  ClienteServingCdnHttp,
} from "./cliente_serving_cdn.ts";
import {
  extrairDetalhesEntidadeBinaryPb,
  localizarPacoteTraducaoCroqui,
} from "./enriquecedor_entidade_binarypb.ts";
import {
  PrefixoIdiomaVitrineExtraido,
  construirCaminhoLocalizadoVitrine,
  construirUrlLocalizadaVitrine,
  extrairPrefixoIdiomaVitrine,
  resolverIdiomaNegociadoVitrine,
} from "./i18n_vitrine.ts";
import {
  CONTEUDO_FAVICON_SVG,
  renderizarPaginaEntidade,
  renderizarPaginaNaoEncontrada,
} from "./renderizador_pagina_link.ts";
import {
  MAX_URLS_POR_SUBSITEMAP,
  renderizarPaginaIndiceVitrine,
  renderizarSitemapIndicePorTotalPaginas,
  renderizarSitemapIndiceVitrine,
  renderizarSubsitemapIdiomaVitrine,
} from "./renderizador_vitrine_indice.ts";
import {
  BancoD1,
  aplicarTotaisIndiceCroquis,
  listarCroquisVitrine,
  listarItensBuscaESitemap,
  listarItensSitemap,
  resolverEntidadePorUid,
} from "./resolvedor_entidade_d1.ts";
import {
  DOMINIO_VITRINE_CANONICO,
  construirCaminhoVitrineEntidade,
  construirQueryStringRedirecionamento,
  construirSlugCanonicoEntidade,
  construirUrlRedirecionamentoArestaCc,
} from "./slug_vitrine.ts";
import { PacoteTraducaoCroqui } from "../../../aresta_api/proto/generated/ts/traducao_croqui.ts";
import * as Sentry from "@sentry/cloudflare";
import {
  ContextoExecucaoAssincrona,
  InterfaceRelatorSentry,
  relatarErroSentry,
} from "../../../supabase/functions/compartilhado/relator_sentry.ts";

const TTL_BORDA_UM_ANO_SEGUNDOS = 31536000;
const TTL_BORDA_TRINTA_DIAS_SEGUNDOS = 2592000;
const TTL_BORDA_SETE_DIAS_SEGUNDOS = 604800;
const TTL_BORDA_UM_DIA_SEGUNDOS = 86400;

export interface AmbienteAppLinks extends AmbienteMidiaPerfil {
  DB?: BancoD1;
  VITRINE_CACHE_PURGE_TOKEN?: string;
  SENTRY_DSN?: string;
  relatorSentry?: InterfaceRelatorSentry;
  clienteServing?: ClienteServingCdn;
  fetchFn?: typeof fetch;
}

function resolverClienteServing(env: AmbienteAppLinks): ClienteServingCdn {
  return env.clienteServing ?? new ClienteServingCdnHttp(env.fetchFn);
}

export interface ContextoExecucaoAppLinks extends ContextoExecucaoAssincrona {
  cache?: CacheWorkersPurga;
}

const TAG_CACHE_VITRINE_INDICE = "vitrine-indice";

const URL_FAVICON_ICO_OFICIAL = "https://arestaclimb.com/favicon.ico";
const CONTEUDO_ROBOTS_TXT_ARESTA_CC = [
  "User-agent: Epochal-Search",
  "Disallow: /",
  "",
  "User-agent: MJ12bot",
  "Disallow: /",
  "",
  "User-agent: SemrushBot",
  "Disallow: /",
  "",
  "User-agent: *",
  "Disallow: /cdn-cgi/",
  "Allow: /",
  `Sitemap: ${DOMINIO_VITRINE_CANONICO}${ROTA_OBTER_SITEMAP_VITRINE}`,
  "",
].join("\n");
const CONTEUDO_ROBOTS_TXT_BLOQUEADO = "User-agent: *\nDisallow: /\n";
const CONTEUDO_ROBOTS_TXT_SERVING = [
  "User-agent: *",
  "Disallow: /$",
  "Disallow: /cdn-cgi/",
  "Disallow: /*.binarypb$",
  "Disallow: /*.binarypb?*",
  "Disallow: /*.yaml$",
  "Disallow: /*.yaml?*",
  "Disallow: /*.yml$",
  "Disallow: /*.yml?*",
  "Disallow: /editor-macos/",
  "Disallow: /editor-beta/",
  "Disallow: /flatpak/",
  "Allow: /",
  "",
].join("\n");

const HOSTS_INTERNOS_ROBOTS_BLOQUEADO = new Set([
  "waha.arestaclimb.com",
  "ntfy.arestaclimb.com",
  "perfil.arestaclimb.com",
]);

const HOST_CANONICO_MIDIA_PERFIL = "perfil.arestaclimb.com";

function responderRobotsTxtPorHost(hostname: string): Response {
  const cabecalhos: Record<string, string> = {
    ...cabecalhosCors,
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": CABECALHO_CACHE_REDIRECIONAMENTO_HOST_PRIVADO,
  };

  if (HOSTS_INTERNOS_ROBOTS_BLOQUEADO.has(hostname)) {
    cabecalhos["X-Robots-Tag"] = "noindex, nofollow";
    return new Response(CONTEUDO_ROBOTS_TXT_BLOQUEADO, {
      status: 200,
      headers: cabecalhos,
    });
  }

  if (hostname === "serving.arestaclimb.com") {
    return new Response(CONTEUDO_ROBOTS_TXT_SERVING, {
      status: 200,
      headers: cabecalhos,
    });
  }

  return new Response(CONTEUDO_ROBOTS_TXT_ARESTA_CC, {
    status: 200,
    headers: cabecalhos,
  });
}

const cabecalhosCors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const CABECALHO_CACHE_WELL_KNOWN = `public, max-age=86400, s-maxage=${TTL_BORDA_UM_ANO_SEGUNDOS}`;

const CABECALHO_CACHE_PAGINA_LINK = `public, max-age=14400, s-maxage=${TTL_BORDA_SETE_DIAS_SEGUNDOS}, stale-while-revalidate=${TTL_BORDA_UM_DIA_SEGUNDOS}`;

const CABECALHO_CACHE_REDIRECIONAMENTO_LONGO = `public, max-age=86400, s-maxage=${TTL_BORDA_TRINTA_DIAS_SEGUNDOS}, stale-while-revalidate=${TTL_BORDA_UM_DIA_SEGUNDOS}`;

const CABECALHO_CACHE_REDIRECIONAMENTO_HOST_PRIVADO =
  "private, max-age=86400";

const CABECALHO_CACHE_NEGOCIADO_PRIVADO = "private, max-age=300";

const CABECALHO_CACHE_THUMBNAIL_OG = `public, max-age=86400, s-maxage=${TTL_BORDA_SETE_DIAS_SEGUNDOS}, stale-while-revalidate=${TTL_BORDA_UM_DIA_SEGUNDOS}`;

const CONTEUDO_ASSETLINKS_ANDROID = [
  {
    relation: ["delegate_permission/common.handle_all_urls"],
    target: {
      namespace: "android_app",
      package_name: "app.escalada.croquis",
      sha256_cert_fingerprints: [
        "53:47:51:33:74:B1:E2:6E:57:9A:A8:7D:8C:0C:61:48:33:D5:06:36:52:1D:1D:9D:34:63:03:B3:65:FF:CC:F8",
        "F1:93:B5:26:33:3C:35:F7:EA:72:2D:CD:AD:90:E7:74:32:97:10:6F:FF:B7:FA:DF:EB:B5:E9:E0:7E:F9:C3:D5",
        "C5:70:2D:EE:B3:67:7F:81:FA:CD:52:05:6F:A3:50:A7:1E:C6:A2:D8:D1:0A:35:00:C6:88:E1:50:9A:61:78:54",
        "F7:5D:E3:18:D7:9F:50:36:2B:80:2F:9D:CB:A9:B0:27:EB:0D:99:0B:98:0F:F4:5D:28:DF:02:70:8F:19:B4:02",
        "36:74:5F:C0:4B:CF:5E:4B:E7:45:7F:D9:32:A3:4B:19:62:0C:C3:6F:8A:F9:CB:11:22:0C:B8:2C:F0:1C:47:9B",
        "81:C2:79:E2:14:F9:02:F0:83:43:6F:95:7A:79:FE:70:47:0D:CA:02:0F:C6:F2:2D:8D:5A:6B:8A:EA:AB:0D:29",
      ],
    },
  },
  {
    relation: ["delegate_permission/common.handle_all_urls"],
    target: {
      namespace: "android_app",
      package_name: "com.arestaclimb.fixalog",
      sha256_cert_fingerprints: [
        "7C:98:73:C7:52:DF:27:96:F0:84:7A:D1:A7:B7:4A:8D:25:AD:8B:25:8A:5B:91:B4:15:31:A3:C2:7F:CA:56:E9",
        "C6:8F:84:DC:0B:8F:3F:52:2A:5B:1C:78:E7:64:A9:4A:02:3E:C7:D0:BC:B0:2F:67:1B:4D:A1:D8:76:A0:29:A6",
        "91:37:F6:6B:95:98:18:EB:9A:9D:96:73:6D:F7:60:CF:5F:FC:D7:B9:C2:F4:4D:AC:6C:E1:5B:5E:9E:C1:FA:0A",
        "83:09:30:B2:05:20:84:D2:88:FD:36:4D:25:8E:D8:A8:A3:64:33:50:96:86:6E:72:FF:DD:BC:D4:B1:48:67:46",
        "36:74:5F:C0:4B:CF:5E:4B:E7:45:7F:D9:32:A3:4B:19:62:0C:C3:6F:8A:F9:CB:11:22:0C:B8:2C:F0:1C:47:9B",
        "81:C2:79:E2:14:F9:02:F0:83:43:6F:95:7A:79:FE:70:47:0D:CA:02:0F:C6:F2:2D:8D:5A:6B:8A:EA:AB:0D:29",
      ],
    },
  },
];

const CONTEUDO_ASSOCIACAO_IOS = {
  applinks: {
    apps: [],
    details: [
      {
        appIDs: ["Z74K7R3WU7.app.escalada.croquis"],
        appID: "Z74K7R3WU7.app.escalada.croquis",
        paths: ["/*"],
        components: [{ "/": "/*" }],
      },
    ],
  },
};

function responderHtml(
  html: string,
  status: number,
  cacheControl: string,
  cacheTag?: string,
  variarPorAcceptLanguage = false
): Response {
  const cabecalhos: Record<string, string> = {
    ...cabecalhosCors,
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": cacheControl,
  };
  if (cacheTag) {
    cabecalhos["Cache-Tag"] = cacheTag;
  }
  if (variarPorAcceptLanguage) {
    cabecalhos["Vary"] = "Accept-Language";
  }
  return new Response(html, {
    status,
    headers: cabecalhos,
  });
}

function compararSegredoTempoConstante(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const bytesA = enc.encode(a);
  const bytesB = enc.encode(b);
  if (bytesA.length !== bytesB.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  return diff === 0;
}

async function processarPurgaCacheVitrine(
  req: Request,
  env: AmbienteAppLinks,
  ctx?: ContextoExecucaoAppLinks
): Promise<Response> {
  if (req.method !== "POST") {
    return new Response("Método não permitido", {
      status: 405,
      headers: { ...cabecalhosCors, Allow: "POST, OPTIONS" },
    });
  }

  const segredoEsperado = env.VITRINE_CACHE_PURGE_TOKEN?.trim() ?? "";
  const cabecalhoAuth = req.headers.get("Authorization")?.trim() ?? "";
  const prefixoBearer = "Bearer ";
  const tokenRecebido = cabecalhoAuth.startsWith(prefixoBearer)
    ? cabecalhoAuth.slice(prefixoBearer.length).trim()
    : "";

  if (
    !segredoEsperado ||
    !tokenRecebido ||
    !compararSegredoTempoConstante(tokenRecebido, segredoEsperado)
  ) {
    return new Response("Token de purga inválido ou ausente", {
      status: 401,
      headers: {
        ...cabecalhosCors,
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }

  let corpoBruto: { tags?: unknown };
  try {
    corpoBruto = (await req.json()) as { tags?: unknown };
  } catch {
    return new Response("Payload JSON inválido", {
      status: 400,
      headers: {
        ...cabecalhosCors,
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }

  const tags = Array.isArray(corpoBruto?.tags)
    ? Array.from(
        new Set(
          corpoBruto.tags
            .filter((t): t is string => typeof t === "string")
            .map((t) => t.trim())
            .filter(Boolean)
        )
      )
    : [];

  if (tags.length === 0) {
    return new Response(
      "Payload inválido: informe uma lista não vazia em 'tags'",
      {
        status: 400,
        headers: {
          ...cabecalhosCors,
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
        },
      }
    );
  }

  try {
    if (!ctx?.cache) {
      throw new Error("API ctx.cache do Cloudflare Workers indisponível");
    }
    await ctx.cache.purge({ tags });
    const resposta: RespostaPurgarCacheVitrine = { purgado: true, tags };
    return new Response(JSON.stringify(resposta), {
      status: 200,
      headers: {
        ...cabecalhosCors,
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  } catch (erro: unknown) {
    await relatarErroSentry(
      erro,
      {
        dsn: env.SENTRY_DSN,
        servico: "cloudflare-app-links",
        requisicao: req,
        contextoExecucao: ctx,
      },
      env.relatorSentry
    );
    const mensagem = erro instanceof Error ? erro.message : String(erro);
    return new Response(`Erro ao purgar cache da vitrine: ${mensagem}`, {
      status: 500,
      headers: {
        ...cabecalhosCors,
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }
}

function responderRedirecionamento(
  destino: string,
  status: 301 | 302,
  cacheControl: string,
  variarPorAcceptLanguage = false
): Response {
  const cabecalhos: Record<string, string> = {
    ...cabecalhosCors,
    Location: destino,
    "Cache-Control": cacheControl,
  };
  if (variarPorAcceptLanguage) {
    cabecalhos["Vary"] = "Accept-Language";
  }
  return new Response(null, {
    status,
    headers: cabecalhos,
  });
}

async function responderErroBancoAusente(
  req: Request,
  env: AmbienteAppLinks,
  ctx?: ContextoExecucaoAssincrona
): Promise<Response> {
  await relatarErroSentry(
    new Error("Binding DB do Cloudflare D1 não configurado"),
    {
      dsn: env.SENTRY_DSN,
      servico: "cloudflare-app-links",
      requisicao: req,
      contextoExecucao: ctx,
    },
    env.relatorSentry
  );
  return new Response("Binding DB do Cloudflare D1 não configurado", {
    status: 500,
    headers: {
      ...cabecalhosCors,
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

async function responderErroConsultaD1(
  erro: unknown,
  req: Request,
  env: AmbienteAppLinks,
  ctx?: ContextoExecucaoAssincrona
): Promise<Response> {
  await relatarErroSentry(
    erro,
    {
      dsn: env.SENTRY_DSN,
      servico: "cloudflare-app-links",
      requisicao: req,
      contextoExecucao: ctx,
    },
    env.relatorSentry
  );
  const mensagem = erro instanceof Error ? erro.message : String(erro);
  return new Response(`Erro ao consultar entidade no D1: ${mensagem}`, {
    status: 500,
    headers: {
      ...cabecalhosCors,
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

async function processarRotaVitrineCroquis(
  req: Request,
  url: URL,
  env: AmbienteAppLinks,
  ctx: ContextoExecucaoAssincrona | undefined,
  prefixo: PrefixoIdiomaVitrineExtraido
): Promise<Response> {
  const { idioma, caminhoBase, possuiPrefixo } = prefixo;

  if (url.hostname !== "arestaclimb.com") {
    const caminhoNormalizado =
      caminhoBase === "/croquis/"
        ? construirCaminhoLocalizadoVitrine(idioma, "/croquis")
        : url.pathname;
    return responderRedirecionamento(
      `${DOMINIO_VITRINE_CANONICO}${caminhoNormalizado}${url.search}`,
      301,
      CABECALHO_CACHE_REDIRECIONAMENTO_HOST_PRIVADO
    );
  }

  if (caminhoBase === "/croquis/") {
    return responderRedirecionamento(
      `${construirUrlLocalizadaVitrine(idioma, "/croquis")}${url.search}`,
      301,
      `public, max-age=86400, s-maxage=${TTL_BORDA_UM_ANO_SEGUNDOS}`
    );
  }

  if (caminhoBase === ROTA_LISTAR_VITRINE_CROQUIS) {
    if (!env.DB) return responderErroBancoAusente(req, env, ctx);
    try {
      const [croquisBase, snapshotIndice] = await Promise.all([
        listarCroquisVitrine(env.DB),
        resolverClienteServing(env).obterSnapshotIndice(),
      ]);
      const croquis = aplicarTotaisIndiceCroquis(
        croquisBase,
        snapshotIndice.mapaTotaisPorCroquiUid
      );
      return responderHtml(
        renderizarPaginaIndiceVitrine(
          croquis,
          snapshotIndice.mapaChecksumThumbnailCurtoPorSlug,
          idioma
        ),
        200,
        CABECALHO_CACHE_PAGINA_LINK,
        TAG_CACHE_VITRINE_INDICE
      );
    } catch (erro: unknown) {
      return responderErroConsultaD1(erro, req, env, ctx);
    }
  }

  if (caminhoBase === ROTA_OBTER_INDICE_BUSCA_VITRINE) {
    if (!env.DB) return responderErroBancoAusente(req, env, ctx);
    try {
      const itens = await listarItensBuscaESitemap(env.DB);
      return new Response(JSON.stringify(itens), {
        status: 200,
        headers: {
          ...cabecalhosCors,
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": CABECALHO_CACHE_PAGINA_LINK,
          "Cache-Tag": TAG_CACHE_VITRINE_INDICE,
        },
      });
    } catch (erro: unknown) {
      return responderErroConsultaD1(erro, req, env, ctx);
    }
  }

  if (caminhoBase === ROTA_OBTER_SITEMAP_VITRINE) {
    if (possuiPrefixo) {
      return responderRedirecionamento(
        `${DOMINIO_VITRINE_CANONICO}/croquis/sitemap-${idioma}.xml`,
        301,
        CABECALHO_CACHE_REDIRECIONAMENTO_LONGO
      );
    }
    try {
      const snapshotIndice = await resolverClienteServing(env).obterSnapshotIndice();
      let xmlIndice: string;
      if (
        snapshotIndice.tetoEntradasSitemap !== null &&
        snapshotIndice.tetoEntradasSitemap <= MAX_URLS_POR_SUBSITEMAP
      ) {
        xmlIndice = renderizarSitemapIndicePorTotalPaginas(
          1,
          snapshotIndice.mapaLastmodPorCroquiUid
        );
      } else {
        if (!env.DB) return responderErroBancoAusente(req, env, ctx);
        const itens = await listarItensSitemap(env.DB);
        xmlIndice = renderizarSitemapIndiceVitrine(
          itens,
          snapshotIndice.mapaLastmodPorCroquiUid
        );
      }
      return new Response(xmlIndice, {
        status: 200,
        headers: {
          ...cabecalhosCors,
          "Content-Type": "application/xml; charset=utf-8",
          "Cache-Control": CABECALHO_CACHE_PAGINA_LINK,
          "Cache-Tag": TAG_CACHE_VITRINE_INDICE,
        },
      });
    } catch (erro: unknown) {
      return responderErroConsultaD1(erro, req, env, ctx);
    }
  }

  if (!possuiPrefixo) {
    const rotaSubsitemap = analisarRotaSubsitemapVitrine(caminhoBase);
    if (rotaSubsitemap) {
      if (!env.DB) return responderErroBancoAusente(req, env, ctx);
      try {
        const [itens, snapshotIndice] = await Promise.all([
          listarItensSitemap(env.DB),
          resolverClienteServing(env).obterSnapshotIndice(),
        ]);
        const xmlSub = renderizarSubsitemapIdiomaVitrine(
          rotaSubsitemap.idioma,
          itens,
          snapshotIndice.mapaLastmodPorCroquiUid,
          rotaSubsitemap.pagina
        );
        if (!xmlSub) {
          return responderHtml(
            renderizarPaginaNaoEncontrada(rotaSubsitemap.idioma, {
              mesmaOrigemFontes: true,
            }),
            404,
            `public, max-age=300, s-maxage=${TTL_BORDA_UM_DIA_SEGUNDOS}`
          );
        }
        return new Response(xmlSub, {
          status: 200,
          headers: {
            ...cabecalhosCors,
            "Content-Type": "application/xml; charset=utf-8",
            "Cache-Control": CABECALHO_CACHE_PAGINA_LINK,
            "Cache-Tag": TAG_CACHE_VITRINE_INDICE,
          },
        });
      } catch (erro: unknown) {
        return responderErroConsultaD1(erro, req, env, ctx);
      }
    }
  }

  const rotaVitrine = analisarRotaVitrineEntidade(url);
  if (!rotaVitrine) {
    return responderHtml(
      renderizarPaginaNaoEncontrada(idioma, { mesmaOrigemFontes: true }),
      404,
      `public, max-age=300, s-maxage=${TTL_BORDA_UM_ANO_SEGUNDOS}`
    );
  }

  if (!env.DB) return responderErroBancoAusente(req, env, ctx);

  try {
    const entidade = await resolverEntidadePorUid(
      env.DB,
      rotaVitrine.metadados.uid,
      { incluirSubentidades: true }
    );
    if (!entidade) {
      return responderHtml(
        renderizarPaginaNaoEncontrada(idioma, { mesmaOrigemFontes: true }),
        404,
        `public, max-age=300, s-maxage=${TTL_BORDA_UM_DIA_SEGUNDOS}`
      );
    }

    const slugCanonico = construirSlugCanonicoEntidade(entidade);
    if (rotaVitrine.slugInformado !== slugCanonico) {
      const caminhoCanonico = construirCaminhoLocalizadoVitrine(
        idioma,
        construirCaminhoVitrineEntidade(entidade.uid, slugCanonico)
      );
      return responderRedirecionamento(
        `${DOMINIO_VITRINE_CANONICO}${caminhoCanonico}${url.search}`,
        301,
        CABECALHO_CACHE_REDIRECIONAMENTO_LONGO
      );
    }

    const clienteServing = resolverClienteServing(env);
    const resultadoPacote = await clienteServing.obterPacoteCroqui(
      entidade.id_slug
    );

    let pacoteTraducao: PacoteTraducaoCroqui | null = null;
    let degradadoTraducao = false;

    if (resultadoPacote.croqui) {
      const locTraducao = localizarPacoteTraducaoCroqui(
        resultadoPacote.croqui,
        idioma
      );
      if (locTraducao.status === "inconsistente") {
        degradadoTraducao = true;
        await relatarErroSentry(
          new Error(
            `Manifesto inconsistente: traducoes/${locTraducao.locale}.binarypb listado em idiomas_traducao_disponiveis sem checksum em arquivos_externos (${entidade.id_slug})`
          ),
          {
            dsn: env.SENTRY_DSN,
            servico: "cloudflare-app-links",
            requisicao: req,
            contextoExecucao: ctx,
            extras: {
              croqui_uid: resultadoPacote.croqui.uid,
              id_slug: entidade.id_slug,
              locale: locTraducao.locale,
            },
          },
          env.relatorSentry
        );
      } else if (locTraducao.status === "disponivel") {
        try {
          pacoteTraducao = await clienteServing.obterPacoteTraducaoCroqui(
            entidade.id_slug,
            locTraducao.locale,
            locTraducao.checksumSha256,
            resultadoPacote.croqui.uid
          );
        } catch (erroTraducao: unknown) {
          degradadoTraducao = true;
          await relatarErroSentry(
            erroTraducao,
            {
              dsn: env.SENTRY_DSN,
              servico: "cloudflare-app-links",
              requisicao: req,
              contextoExecucao: ctx,
              extras: {
                croqui_uid: resultadoPacote.croqui.uid,
                id_slug: entidade.id_slug,
                locale: locTraducao.locale,
              },
            },
            env.relatorSentry
          );
        }
      }
    }

    const detalhesBinaryPb = resultadoPacote.croqui
      ? extrairDetalhesEntidadeBinaryPb(
          resultadoPacote.croqui,
          entidade.tipo,
          entidade.uid,
          { idioma, pacoteTraducao }
        )
      : null;

    const html = renderizarPaginaEntidade(
      entidade,
      rotaVitrine.metadados,
      detalhesBinaryPb,
      resultadoPacote.checksumThumbnailCurto,
      idioma
    );
    if (degradadoTraducao) {
      return responderHtml(html, 200, "no-store");
    }
    const cacheTag = entidade.id_slug
      ? `croqui-${entidade.id_slug}`
      : undefined;
    return responderHtml(html, 200, CABECALHO_CACHE_PAGINA_LINK, cacheTag);
  } catch (erro: unknown) {
    return responderErroConsultaD1(erro, req, env, ctx);
  }
}

/**
 * Roteador principal unificado do Worker `aresta-app-links` (`aresta.cc` e `arestaclimb.com/croquis*`).
 */
export async function processarRequisicao(
  req: Request,
  env: AmbienteAppLinks = {},
  ctx?: ContextoExecucaoAppLinks
): Promise<Response> {
  const url = new URL(req.url);
  const caminho = url.pathname;

  if (
    url.hostname === HOST_CANONICO_MIDIA_PERFIL &&
    ehRotaMidiaPerfil(caminho)
  ) {
    return processarRequisicaoMidiaPerfil(req, env, ctx);
  }

  if (req.method === "OPTIONS") {
    return new Response(null, { headers: cabecalhosCors, status: 204 });
  }

  if (caminho === ROTA_PURGAR_CACHE_VITRINE) {
    return processarPurgaCacheVitrine(req, env, ctx);
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    return new Response("Método não permitido", {
      status: 405,
      headers: { ...cabecalhosCors, Allow: "GET, HEAD, OPTIONS" },
    });
  }

  if (caminho === ROTA_OBTER_ASSETLINKS_ANDROID) {
    return new Response(JSON.stringify(CONTEUDO_ASSETLINKS_ANDROID, null, 2), {
      status: 200,
      headers: {
        ...cabecalhosCors,
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": CABECALHO_CACHE_WELL_KNOWN,
      },
    });
  }

  if (caminho === ROTA_OBTER_ASSOCIACAO_IOS) {
    return new Response(JSON.stringify(CONTEUDO_ASSOCIACAO_IOS, null, 2), {
      status: 200,
      headers: {
        ...cabecalhosCors,
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": CABECALHO_CACHE_WELL_KNOWN,
      },
    });
  }

  if (url.hostname === "www.arestaclimb.com") {
    const prefixoWww = extrairPrefixoIdiomaVitrine(caminho);
    const caminhoNormalizado =
      prefixoWww && prefixoWww.caminhoBase === "/croquis/"
        ? construirCaminhoLocalizadoVitrine(prefixoWww.idioma, "/croquis")
        : caminho;
    return responderRedirecionamento(
      `${DOMINIO_VITRINE_CANONICO}${caminhoNormalizado}${url.search}`,
      301,
      CABECALHO_CACHE_REDIRECIONAMENTO_HOST_PRIVADO
    );
  }

  if (caminho === ROTA_VERIFICAR_SAUDE_APP_LINKS) {
    return new Response("Aresta App Links operacional", {
      status: 200,
      headers: {
        ...cabecalhosCors,
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }

  const prefixoVitrine = extrairPrefixoIdiomaVitrine(caminho);
  if (prefixoVitrine) {
    return processarRotaVitrineCroquis(req, url, env, ctx, prefixoVitrine);
  }

  if (caminho === "/") {
    const negociacao = resolverIdiomaNegociadoVitrine(
      url.searchParams.get("lang"),
      req.headers.get("Accept-Language")
    );
    const queryDestino = construirQueryStringRedirecionamento(
      url,
      negociacao.explicitoQuery
    );
    const urlDestino = `${construirUrlLocalizadaVitrine(negociacao.idioma, "/croquis")}${queryDestino}`;
    if (negociacao.explicitoQuery) {
      return responderRedirecionamento(
        urlDestino,
        301,
        `public, max-age=86400, s-maxage=${TTL_BORDA_UM_ANO_SEGUNDOS}`
      );
    }
    return responderRedirecionamento(
      urlDestino,
      302,
      CABECALHO_CACHE_NEGOCIADO_PRIVADO,
      true
    );
  }

  if (caminho === ROTA_OBTER_ROBOTS_TXT) {
    return responderRobotsTxtPorHost(url.hostname);
  }

  if (caminho === ROTA_OBTER_FAVICON_SVG) {
    return new Response(CONTEUDO_FAVICON_SVG, {
      status: 200,
      headers: {
        ...cabecalhosCors,
        "Content-Type": "image/svg+xml; charset=utf-8",
        "Cache-Control": `public, max-age=86400, s-maxage=${TTL_BORDA_UM_ANO_SEGUNDOS}, immutable`,
      },
    });
  }

  if (caminho === ROTA_OBTER_FAVICON_ICO) {
    return responderRedirecionamento(
      URL_FAVICON_ICO_OFICIAL,
      301,
      `public, max-age=86400, s-maxage=${TTL_BORDA_UM_ANO_SEGUNDOS}, immutable`
    );
  }

  const slugThumbnailOg = extrairSlugThumbnailOg(caminho);
  if (slugThumbnailOg) {
    const clienteServing = resolverClienteServing(env);
    try {
      const resultadoThumb = await clienteServing.obterThumbnail(
        slugThumbnailOg,
        req.method
      );
      if (resultadoThumb.status !== 200) {
        return new Response("Miniatura não encontrada", {
          status: 404,
          headers: {
            ...cabecalhosCors,
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": `public, max-age=300, s-maxage=${TTL_BORDA_UM_DIA_SEGUNDOS}`,
          },
        });
      }

      return new Response(resultadoThumb.corpo, {
        status: 200,
        headers: {
          ...cabecalhosCors,
          "Content-Type": resultadoThumb.contentType,
          "Cache-Control": CABECALHO_CACHE_THUMBNAIL_OG,
          "Cache-Tag": `croqui-${slugThumbnailOg}`,
        },
      });
    } catch (erro: unknown) {
      await relatarErroSentry(
        erro,
        {
          dsn: env.SENTRY_DSN,
          servico: "cloudflare-app-links",
          requisicao: req,
          contextoExecucao: ctx,
        },
        env.relatorSentry
      );
      const mensagem = erro instanceof Error ? erro.message : String(erro);
      return new Response(`Erro ao buscar miniatura: ${mensagem}`, {
        status: 502,
        headers: {
          ...cabecalhosCors,
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
        },
      });
    }
  }

  const negociacaoLink = resolverIdiomaNegociadoVitrine(
    url.searchParams.get("lang"),
    req.headers.get("Accept-Language")
  );
  const mesmaOrigemFontes = url.hostname === "arestaclimb.com";

  const metadadosRota = analisarRotaLink(url);
  if (!metadadosRota) {
    return responderHtml(
      renderizarPaginaNaoEncontrada(negociacaoLink.idioma, {
        mesmaOrigemFontes,
      }),
      404,
      negociacaoLink.explicitoQuery
        ? `public, max-age=300, s-maxage=${TTL_BORDA_UM_ANO_SEGUNDOS}`
        : CABECALHO_CACHE_NEGOCIADO_PRIVADO,
      undefined,
      negociacaoLink.variarPorAcceptLanguage
    );
  }

  if (!env.DB) return responderErroBancoAusente(req, env, ctx);

  try {
    const entidade = await resolverEntidadePorUid(env.DB, metadadosRota.uid);
    if (!entidade) {
      return responderHtml(
        renderizarPaginaNaoEncontrada(negociacaoLink.idioma, {
          mesmaOrigemFontes,
        }),
        404,
        negociacaoLink.explicitoQuery
          ? `public, max-age=300, s-maxage=${TTL_BORDA_UM_DIA_SEGUNDOS}`
          : CABECALHO_CACHE_NEGOCIADO_PRIVADO,
        undefined,
        negociacaoLink.variarPorAcceptLanguage
      );
    }

    const caminhoBaseEntidade = construirCaminhoVitrineEntidade(
      entidade.uid,
      construirSlugCanonicoEntidade(entidade)
    );
    const urlLocalizadaBase = construirUrlLocalizadaVitrine(
      negociacaoLink.idioma,
      caminhoBaseEntidade
    );
    const urlDestino = construirUrlRedirecionamentoArestaCc(
      url,
      metadadosRota,
      urlLocalizadaBase,
      { removerLangQuery: negociacaoLink.explicitoQuery }
    );
    if (negociacaoLink.explicitoQuery) {
      return responderRedirecionamento(
        urlDestino,
        301,
        CABECALHO_CACHE_REDIRECIONAMENTO_LONGO
      );
    }
    return responderRedirecionamento(
      urlDestino,
      302,
      CABECALHO_CACHE_NEGOCIADO_PRIVADO,
      true
    );
  } catch (erro: unknown) {
    return responderErroConsultaD1(erro, req, env, ctx);
  }
}

export function criarOpcoesSentry(env: AmbienteAppLinks) {
  return {
    dsn: env.SENTRY_DSN,
    beforeSend(event: Sentry.ErrorEvent) {
      if (event.request?.headers) {
        delete event.request.headers["authorization"];
        delete event.request.headers["cookie"];
        delete event.request.headers["x-api-key"];
      }
      return event;
    },
  };
}

export default Sentry.withSentry(criarOpcoesSentry, {
  fetch(
    req: Request,
    env: AmbienteAppLinks,
    ctx?: ContextoExecucaoAppLinks
  ): Promise<Response> {
    return processarRequisicao(req, env, ctx);
  },
});
