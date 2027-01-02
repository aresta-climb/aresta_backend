// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  ChaveUsuarioFixalog,
  RequisicaoDenunciaLaudoFixalog,
  RequisicaoRegistroChaveFixalog,
  RespostaChunkLaudoFixalog,
  RespostaDenunciaLaudoFixalog,
  RespostaListaLaudosFixalog,
  RespostaStatusLaudoFixalog,
  RespostaUploadLaudoFixalog,
} from "../../../aresta_api/openapi/generated/ts/fixalog.ts";
import {
  LinhaChavesUsuarioFixalog,
  LinhaLaudosFixalog,
  LinhaVersoesLaudoFixalog,
} from "../../../aresta_api/sql/generated/ts/fixalog_d1_sql.ts";
import {
  CABECALHO_CACHE_MIDIA_IMUTAVEL,
  extrairArquivoDoEpub,
  extrairIndiceZipEpub,
  lerBytesEntradaDoR2,
  MapaIndiceZipEpub,
  servirMidiaByteRangeDoR2,
} from "./extrator_indice_epub.ts";
import { relatarErroSentry } from "../../../supabase/functions/compartilhado/relator_sentry.ts";
import {
  AmbienteFixalog,
  BancoD1Fixalog,
  BucketR2Fixalog,
  CacheBordaFixalog,
  ContextoExecucaoFixalog,
} from "./tipos.ts";
import {
  consumirNotificacaoFalhaTecnicaRecente,
  dispararAlertaSegurancaFixalog,
  executarModeracaoAssincronaLaudo,
  gerarTokenHmacModeracaoInterna,
  moderacaoEstaAtivaRecentemente,
  registrarHeartbeatModeracaoEmExecucao,
  TAMANHO_MAXIMO_LOTE_POR_INVOCACAO,
  verificarTokenHmacCsamScan,
  verificarTokenHmacModeracaoInterna,
} from "./moderador_midia_ia.ts";
import {
  extrairIdiomaEDirecaoXhtml,
  normalizarIdiomaOficial,
  resolverIdiomaCascaLaudo,
  resolverIdiomaRequisicao,
} from "./i18n_laudo.ts";
import {
  CABECALHO_CSP_EM_ANALISE,
  CABECALHO_CSP_LAUDO_PUBLICO,
  CABECALHO_CSP_PAGINA_ERRO,
  MaterialAnexoXhtml,
  renderizarPaginaEmAnaliseLaudo,
  renderizarPaginaErroLaudo,
  renderizarPaginaPublicaLaudo,
  type TipoErroPaginaLaudo,
} from "./renderizador_pagina_laudo.ts";
import {
  calcularSha256Hex,
  extrairUsuarioJwtSupabase,
  validarAtestadoOidcOpenPubkey,
  validarTokenAppCheck,
  verificarAssinaturaEpubXmlDsig,
} from "./verificador_assinatura_laudo.ts";

const cabecalhosCorsFixalog = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, X-Firebase-AppCheck, Range",
};

const CABECALHOS_SEGURANCA_FIXALOG = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};

const REGEX_ID_SESSAO_VALIDO = /^[a-zA-Z0-9_-]{1,128}$/;
const REGEX_SHA256_HEX = /^[0-9a-f]{64}$/i;
const REGEX_VERSAO_INTEIRA_CANONICA = /^[1-9]\d*$/;

function validarIdSessao(idSessao: string): boolean {
  return REGEX_ID_SESSAO_VALIDO.test(idSessao);
}

function decodificarSegmentoRota(bruto: string): string | null {
  try {
    return decodeURIComponent(bruto);
  } catch {
    return null;
  }
}

function extrairVersaoQueryEstrita(
  url: URL,
): { valida: true; versao: number | null } | { valida: false } {
  const bruto = url.searchParams.get("v");
  if (bruto === null) {
    return { valida: true, versao: null };
  }
  if (!REGEX_VERSAO_INTEIRA_CANONICA.test(bruto)) {
    return { valida: false };
  }
  const numero = Number.parseInt(bruto, 10);
  if (!Number.isSafeInteger(numero) || numero < 1) {
    return { valida: false };
  }
  return { valida: true, versao: numero };
}

function responderErroHtmlLaudo(params: {
  status: 400 | 404 | 451;
  tipoErro: TipoErroPaginaLaudo;
  idiomaCasca: ReturnType<typeof resolverIdiomaCascaLaudo>;
  variarPorAcceptLanguage: boolean;
  caminhoBaseSeletor: string;
}): Response {
  const headers: Record<string, string> = {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": CABECALHO_CSP_PAGINA_ERRO,
    ...CABECALHOS_SEGURANCA_FIXALOG,
  };
  if (params.variarPorAcceptLanguage) {
    headers["Vary"] = "Accept-Language";
  }
  return new Response(
    renderizarPaginaErroLaudo({
      tipoErro: params.tipoErro,
      idiomaCasca: params.idiomaCasca,
      caminhoBaseSeletor: params.caminhoBaseSeletor,
    }),
    { status: params.status, headers },
  );
}

async function autenticarRequisicaoApiFixalog(
  req: Request,
  env: AmbienteFixalog,
): Promise<
  | { erroResposta: Response }
  | { usuario: { userId: string; email?: string } }
> {
  const appCheckValido = await validarTokenAppCheck(
    req.headers.get("X-Firebase-AppCheck"),
    {
      fetchFn: env.fetchExterno,
      firebaseProjectId: env.FIREBASE_PROJECT_ID,
    },
  );
  if (!appCheckValido) {
    return {
      erroResposta: respostaJson(
        { erro: "Token Firebase App Check ausente ou inválido." },
        401,
      ),
    };
  }
  const usuario = await extrairUsuarioJwtSupabase(
    req.headers.get("Authorization"),
    {
      supabaseUrl: env.SUPABASE_URL,
      supabasePublishableKey: env.SUPABASE_PUBLISHABLE_KEY,
      fetchFn: env.fetchExterno,
    },
  );
  if (!usuario) {
    return {
      erroResposta: respostaJson(
        { erro: "JWT do Supabase ausente ou inválido." },
        401,
      ),
    };
  }
  return { usuario };
}

function obterCacheBorda(env: AmbienteFixalog): CacheBordaFixalog | null {
  if (env.cacheBorda) {
    return env.cacheBorda;
  }
  const globalCaches = (
    globalThis as unknown as {
      caches?: { default?: CacheBordaFixalog };
    }
  ).caches;
  return globalCaches?.default ?? null;
}

async function invalidarCacheBordaLaudo(
  env: AmbienteFixalog,
  idSessao: string,
  maxVersao = 10,
): Promise<void> {
  const cache = obterCacheBorda(env);
  if (!cache) return;
  const idCodificado = encodeURIComponent(idSessao);
  const limiteVersoes = Math.min(Math.max(1, maxVersao), 10);
  const urls = [
    `https://fixalog.app/v/${idCodificado}/epub`,
    `https://fixalog.app/sitemap.xml`,
  ];
  for (let v = 1; v <= limiteVersoes; v++) {
    urls.push(`https://fixalog.app/v/${idCodificado}/epub?v=${v}`);
  }
  await Promise.all(urls.map((u) => cache.delete(u).catch(() => false)));
}

function respostaJson(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CABECALHOS_SEGURANCA_FIXALOG,
      ...cabecalhosCorsFixalog,
    },
  });
}

function extrairMetadadosXhtml(xhtml: string): {
  titulo: string;
  categoria: "MANUTENCAO" | "MATERIAL";
  idProtocolo: string;
  materiaisReferenciados: string[];
} {
  const matchTitle = xhtml.match(/<title>([\s\S]*?)<\/title>/i);
  const titulo = matchTitle ? matchTitle[1].trim() : "Laudo Técnico Fixalog";
  const ehMaterial =
    xhtml.includes("material_registration") ||
    xhtml.includes("cadastro_material") ||
    titulo.toLowerCase().includes("material");
  const categoria = ehMaterial ? "MATERIAL" : "MANUTENCAO";
  const idProtocolo = ehMaterial
    ? "material_registration"
    : "manutencao_ferragens";

  const materiais = new Set<string>();
  const regexMat = /materiais\/([^/"]+)\/(?:OEBPS\/)?relatorio\.xhtml/g;
  let m: RegExpExecArray | null;
  while ((m = regexMat.exec(xhtml)) !== null) {
    materiais.add(m[1]);
  }

  return {
    titulo,
    categoria,
    idProtocolo,
    materiaisReferenciados: Array.from(materiais),
  };
}

async function garantirColunasProgressoNoD1(
  db: BancoD1Fixalog,
): Promise<void> {
  try {
    await db
      .prepare(
        "ALTER TABLE versoes_laudo_fixalog ADD COLUMN verificacao_concluida INTEGER NOT NULL DEFAULT 0",
      )
      .run();
  } catch {
    // Coluna já existente no D1
  }
  try {
    await db
      .prepare(
        "ALTER TABLE versoes_laudo_fixalog ADD COLUMN verificacao_total INTEGER NOT NULL DEFAULT 1",
      )
      .run();
  } catch {
    // Coluna já existente no D1
  }
}

const PRAZO_EXPIRACAO_STAGING_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Remove do bucket R2 todos os blocos temporários (`staging/`) cuja data de
 * upload tenha ultrapassado 7 dias, preservando uploads parciais pausados ou
 * cancelados pelo usuário com menos de 7 dias.
 */
export async function limparStagingExpiradoNoR2(
  bucket: BucketR2Fixalog,
  agoraMs: number = Date.now(),
): Promise<number> {
  const listagem = await bucket.list({ prefix: "staging/" });
  const chavesExpiradas: string[] = [];
  for (const obj of listagem.objects) {
    const uploadedMs = obj.uploaded ? obj.uploaded.getTime() : agoraMs;
    if (agoraMs - uploadedMs > PRAZO_EXPIRACAO_STAGING_MS) {
      chavesExpiradas.push(obj.key);
    }
  }
  if (chavesExpiradas.length > 0) {
    await bucket.delete(chavesExpiradas);
  }
  return chavesExpiradas.length;
}

async function listarChunksRecebidosNoR2(
  bucket: BucketR2Fixalog,
  idSessao: string,
  sha256: string,
): Promise<number[]> {
  const prefixo = `staging/${idSessao}/${sha256.toLowerCase()}/chunk_`;
  const listagem = await bucket.list({ prefix: prefixo });
  const indices: number[] = [];
  for (const obj of listagem.objects) {
    const sufixo = obj.key.slice(prefixo.length);
    const idx = Number.parseInt(sufixo, 10);
    if (!Number.isNaN(idx) && idx >= 0) {
      indices.push(idx);
    }
  }
  indices.sort((a, b) => a - b);
  return indices;
}

async function dispararProximoLoteModeracaoViaSelf(params: {
  env: AmbienteFixalog;
  idSessao: string;
  versao: number;
  etapa: number;
  tentativa?: number;
}): Promise<Response | null> {
  const { env, idSessao, versao, etapa, tentativa = 1 } = params;
  if (!env.SELF) {
    return null;
  }
  const token = await gerarTokenHmacModeracaoInterna({
    idSessao,
    versao,
    segredo: env.FIXALOG_INTERNAL_HMAC_SECRET,
  });
  const urlInterna = `https://fixalog.app/__internal/moderar/${encodeURIComponent(
    idSessao,
  )}/v${versao}?etapa=${etapa}&tentativa=${tentativa}&token=${token}`;
  return await env.SELF.fetch(urlInterna, { method: "POST" });
}

/**
 * Se uma versão já armazenada no R2 estiver em `status_moderacao === "bloqueado"`
 * exclusivamente por falha técnica (`ERRO_TECNICO_VERIFICACAO:*`) de uma tentativa anterior,
 * reseta seu status para `"em_analise"` e reagenda a moderação assíncrona lendo o `.epub`
 * diretamente do R2 sem exigir novo upload de blocos pelo aplicativo.
 */
async function reagendarModeracaoSeErroTecnico(params: {
  env: AmbienteFixalog;
  db: BancoD1Fixalog;
  bucket: BucketR2Fixalog;
  ctx?: ContextoExecucaoFixalog;
  idSessao: string;
  userId: string;
  versaoRow: LinhaVersoesLaudoFixalog;
  respeitarNotificacaoPendente?: boolean;
}): Promise<LinhaVersoesLaudoFixalog> {
  const {
    env,
    db,
    bucket,
    ctx,
    idSessao,
    userId,
    versaoRow,
    respeitarNotificacaoPendente = false,
  } = params;

  const ehErroTecnico =
    versaoRow.status_moderacao === "bloqueado" &&
    (versaoRow.motivo_moderacao ?? "").startsWith("ERRO_TECNICO_VERIFICACAO:");
  const ehEmAnaliseInterrompida =
    versaoRow.status_moderacao === "em_analise" &&
    !moderacaoEstaAtivaRecentemente(idSessao, versaoRow.versao);

  if (!ehErroTecnico && !ehEmAnaliseInterrompida) {
    return versaoRow;
  }

  if (
    ehErroTecnico &&
    respeitarNotificacaoPendente &&
    consumirNotificacaoFalhaTecnicaRecente(idSessao, versaoRow.versao)
  ) {
    return versaoRow;
  }

  // Limpa qualquer notificação residual e retoma a verificação a partir da última etapa concluída no D1
  consumirNotificacaoFalhaTecnicaRecente(idSessao, versaoRow.versao);
  const totalEtapas = Math.max(1, versaoRow.verificacao_total ?? 1);
  const etapaRetomada = Math.min(
    Math.max(0, versaoRow.verificacao_concluida ?? 0),
    totalEtapas - 1,
  );
  await db
    .prepare(
      "UPDATE versoes_laudo_fixalog SET status_moderacao = ?, motivo_moderacao = ?, verificacao_concluida = ?, verificacao_total = ? WHERE id_sessao = ? AND versao = ?",
    )
    .bind(
      "em_analise",
      null,
      etapaRetomada,
      totalEtapas,
      idSessao,
      versaoRow.versao,
    )
    .run();

  registrarHeartbeatModeracaoEmExecucao(idSessao, versaoRow.versao);
  const tarefaReprocessamento = env.SELF
    ? dispararProximoLoteModeracaoViaSelf({
        env,
        idSessao,
        versao: versaoRow.versao,
        etapa: etapaRetomada,
        tentativa: 1,
      })
    : (async () => {
        const objR2 = await bucket.get(versaoRow.r2_key);
        if (!objR2) {
          return;
        }
        const epubBytes = new Uint8Array(await objR2.arrayBuffer());
        let indicePreCalculado: MapaIndiceZipEpub | undefined;
        try {
          const parsed = JSON.parse(
            versaoRow.indices_zip_json,
          ) as MapaIndiceZipEpub;
          if (parsed && Object.keys(parsed).length > 0) {
            indicePreCalculado = parsed;
          }
        } catch {
          indicePreCalculado = undefined;
        }
        await executarModeracaoAssincronaLaudo({
          env,
          idSessao,
          versao: versaoRow.versao,
          userId,
          epubBytes,
          indicePreCalculado,
          etapaInicial: etapaRetomada,
        });
        await invalidarCacheBordaLaudo(env, idSessao, versaoRow.versao);
      })();

  await invalidarCacheBordaLaudo(env, idSessao, versaoRow.versao);
  if (ctx) {
    ctx.waitUntil(tarefaReprocessamento);
  } else {
    await tarefaReprocessamento;
  }

  return {
    ...versaoRow,
    status_moderacao: "em_analise",
    motivo_moderacao: null,
    verificacao_concluida: etapaRetomada,
    verificacao_total: totalEtapas,
  };
}

/**
 * Varre o banco D1 em busca de versões com `status_moderacao = 'em_analise'` cuja execução
 * assíncrona tenha sido interrompida (ex.: limite de 30s do `ctx.waitUntil` após o app fechar)
 * e retoma o processamento incrementalmente a partir de `verificacao_concluida`.
 */
async function retomarModeracoesEmAnalisePendentesNoD1(
  env: AmbienteFixalog,
  ctx?: ContextoExecucaoFixalog,
): Promise<void> {
  if (!env.DB || !env.LAUDOS_BUCKET) {
    return;
  }
  await garantirColunasProgressoNoD1(env.DB);
  const { results } = await env.DB.prepare(
    "SELECT * FROM versoes_laudo_fixalog WHERE status_moderacao = 'em_analise'",
  ).all<LinhaVersoesLaudoFixalog>();

  for (const versaoRow of results) {
    if (moderacaoEstaAtivaRecentemente(versaoRow.id_sessao, versaoRow.versao)) {
      continue;
    }
    const laudo = await env.DB.prepare(
      "SELECT * FROM laudos_fixalog WHERE id_sessao = ?",
    )
      .bind(versaoRow.id_sessao)
      .first<LinhaLaudosFixalog>();
    await reagendarModeracaoSeErroTecnico({
      env,
      db: env.DB,
      bucket: env.LAUDOS_BUCKET,
      ctx,
      idSessao: versaoRow.id_sessao,
      userId: laudo?.user_id ?? "sistema-cron",
      versaoRow,
      respeitarNotificacaoPendente: false,
    });
  }
}

async function persistirVersaoEpubValidada(params: {
  env: AmbienteFixalog;
  db: BancoD1Fixalog;
  bucket: BucketR2Fixalog;
  ctx?: ContextoExecucaoFixalog;
  idSessao: string;
  userId: string;
  epubBytes: Uint8Array;
  hashEpub: string;
}): Promise<
  | { erro: string; statusHttp: number }
  | {
      statusHttp: number;
      jaEnviado: boolean;
      versao: number;
      statusModeracao: "em_analise" | "ativo" | "bloqueado";
      urlPublica: string;
      hashEpub: string;
    }
> {
  const { env, db, bucket, ctx, idSessao, userId, epubBytes, hashEpub } =
    params;

  await garantirColunasProgressoNoD1(db);

  const laudoExistente = await db
    .prepare("SELECT * FROM laudos_fixalog WHERE id_sessao = ?")
    .bind(idSessao)
    .first<LinhaLaudosFixalog>();

  if (laudoExistente && laudoExistente.user_id !== userId) {
    return {
      erro: "Apenas a conta autora original pode publicar novas versões deste laudo.",
      statusHttp: 403,
    };
  }

  const versaoMesmoHash = await db
    .prepare(
      "SELECT * FROM versoes_laudo_fixalog WHERE id_sessao = ? AND hash_epub_sha256 = ?",
    )
    .bind(idSessao, hashEpub)
    .first<LinhaVersoesLaudoFixalog>();

  if (versaoMesmoHash) {
    const versaoAtualizada = await reagendarModeracaoSeErroTecnico({
      env,
      db,
      bucket,
      ctx,
      idSessao,
      userId,
      versaoRow: versaoMesmoHash,
      respeitarNotificacaoPendente: false,
    });
    return {
      statusHttp: 200,
      jaEnviado: true,
      versao: versaoAtualizada.versao,
      statusModeracao:
        (versaoAtualizada.status_moderacao as
          | "em_analise"
          | "ativo"
          | "bloqueado") ?? "em_analise",
      urlPublica: `https://fixalog.app/v/${encodeURIComponent(idSessao)}`,
      hashEpub: versaoAtualizada.hash_epub_sha256,
    };
  }

  let indiceZip: MapaIndiceZipEpub;
  try {
    indiceZip = extrairIndiceZipEpub(epubBytes);
  } catch (e) {
    return {
      erro: `Pacote EPUB malformado: ${(e as Error).message}`,
      statusHttp: 400,
    };
  }

  const verificacao = await verificarAssinaturaEpubXmlDsig(
    epubBytes,
    indiceZip,
    {
      fetchFn: env.fetchExterno,
      verificarChaveConfiavelNoBanco: async ({
        fingerprintSha256,
        chavePublicaPem,
        atestadoOidcJwt,
      }) => {
        const chaveExistente = await db
          .prepare(
            "SELECT * FROM chaves_usuario_fixalog WHERE fingerprint_sha256 = ?",
          )
          .bind(fingerprintSha256)
          .first<LinhaChavesUsuarioFixalog>();
        return Boolean(
          chaveExistente &&
            chaveExistente.user_id === userId &&
            chaveExistente.chave_publica_pem.trim() ===
              chavePublicaPem.trim() &&
            chaveExistente.atestado_oidc_jwt.trim() === atestadoOidcJwt.trim(),
        );
      },
    },
  );
  if (!verificacao.valido) {
    return {
      erro: verificacao.motivoErro ?? "Assinatura XML-DSig inválida.",
      statusHttp: 400,
    };
  }

  const novaVersao = laudoExistente
    ? (laudoExistente.versao_atual ?? 1) + 1
    : 1;
  const r2Key = `laudos/${idSessao}/v${novaVersao}.epub`;
  await bucket.put(r2Key, epubBytes);

  const xhtmlBytes = await extrairArquivoDoEpub(
    epubBytes,
    "OEBPS/relatorio.xhtml",
    indiceZip,
  );
  const xhtmlTexto = xhtmlBytes ? new TextDecoder().decode(xhtmlBytes) : "";
  const meta = extrairMetadadosXhtml(xhtmlTexto);
  const agora = new Date().toISOString();

  await db
    .prepare(
      "INSERT OR REPLACE INTO chaves_usuario_fixalog VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      verificacao.fingerprintChave,
      userId,
      verificacao.chavePublicaPem,
      verificacao.certificadoX509Pem,
      verificacao.atestadoOidcJwt,
      verificacao.provedorOidc,
      verificacao.nomeMantenedor,
      verificacao.clubeMantenedor,
      agora,
    )
    .run();

  if (!laudoExistente) {
    await db
      .prepare(
        "INSERT INTO laudos_fixalog VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(
        idSessao,
        userId,
        meta.categoria,
        meta.idProtocolo,
        meta.titulo,
        null,
        null,
        null,
        1,
        agora,
        agora,
      )
      .run();
  } else {
    await db
      .prepare(
        "UPDATE laudos_fixalog SET titulo = ?, escalada_uid = ?, latitude = ?, longitude = ?, versao_atual = ?, atualizado_em = ? WHERE id_sessao = ?",
      )
      .bind(
        meta.titulo,
        laudoExistente.escalada_uid,
        laudoExistente.latitude,
        laudoExistente.longitude,
        novaVersao,
        agora,
        idSessao,
      )
      .run();
  }

  await db
    .prepare(
      "INSERT INTO versoes_laudo_fixalog (id_sessao, versao, r2_key, tamanho_bytes, hash_epub_sha256, fingerprint_chave, nome_mantenedor, clube_mantenedor, indices_zip_json, materiais_referenciados_json, status_moderacao, motivo_moderacao, verificacao_concluida, verificacao_total, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      idSessao,
      novaVersao,
      r2Key,
      epubBytes.byteLength,
      hashEpub,
      verificacao.fingerprintChave,
      verificacao.nomeMantenedor,
      verificacao.clubeMantenedor,
      JSON.stringify(indiceZip),
      JSON.stringify(meta.materiaisReferenciados),
      "em_analise",
      null,
      0,
      1,
      agora,
    )
    .run();

  const tarefaModeracao = env.SELF
    ? dispararProximoLoteModeracaoViaSelf({
        env,
        idSessao,
        versao: novaVersao,
        etapa: 0,
        tentativa: 1,
      })
    : executarModeracaoAssincronaLaudo({
        env,
        idSessao,
        versao: novaVersao,
        userId,
        epubBytes,
        indicePreCalculado: indiceZip,
      }).then(async (res) => {
        await invalidarCacheBordaLaudo(env, idSessao, novaVersao);
        return res;
      });
  await invalidarCacheBordaLaudo(env, idSessao, novaVersao);
  if (ctx) {
    ctx.waitUntil(tarefaModeracao);
  } else {
    await tarefaModeracao;
  }

  return {
    statusHttp: 201,
    jaEnviado: false,
    versao: novaVersao,
    statusModeracao: "em_analise",
    urlPublica: `https://fixalog.app/v/${encodeURIComponent(idSessao)}`,
    hashEpub,
  };
}

/**
 * Roteador principal de requisições HTTP do Cloudflare Worker `fixalog`.
 */
export async function processarRequisicaoFixalog(
  req: Request,
  env: AmbienteFixalog,
  ctx?: ContextoExecucaoFixalog,
): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cabecalhosCorsFixalog });
  }

  const url = new URL(req.url);
  const path = url.pathname;

  if (path === "/" || path === "/health") {
    return respostaJson({ status: "operacional", servico: "fixalog-worker" });
  }

  if (req.method === "GET" && path === "/.well-known/assetlinks.json") {
    const assetlinks = [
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
    return new Response(JSON.stringify(assetlinks, null, 2), {
      status: 200,
      headers: {
        ...cabecalhosCorsFixalog,
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=86400",
      },
    });
  }

  if (req.method === "GET" && path === "/robots.txt") {
    const robotsTxt = [
      "User-agent: *",
      "Allow: /v/",
      "Disallow: /api/",
      "Disallow: /__csam_scan/",
      "Sitemap: https://fixalog.app/sitemap.xml",
      "",
    ].join("\n");
    return new Response(robotsTxt, {
      status: 200,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "public, max-age=86400",
      },
    });
  }

  if (!env.DB || !env.LAUDOS_BUCKET) {
    return respostaJson(
      { erro: "Bindings D1 ou R2 não configurados no Worker." },
      500,
    );
  }

  if (req.method === "GET" && path === "/sitemap.xml") {
    const cacheBorda = obterCacheBorda(env);
    const cacheSitemap = await cacheBorda?.match(req.url);
    if (cacheSitemap) {
      return cacheSitemap;
    }

    const { results } = await env.DB.prepare(
      "SELECT l.id_sessao, l.atualizado_em FROM laudos_fixalog l INNER JOIN versoes_laudo_fixalog v ON l.id_sessao = v.id_sessao AND l.versao_atual = v.versao WHERE v.status_moderacao = 'ativo' ORDER BY l.atualizado_em DESC",
    ).all<{ id_sessao: string; atualizado_em: string }>();

    const urlsXml = results
      .map(
        (item) =>
          `  <url>\n    <loc>https://fixalog.app/v/${encodeURIComponent(
            item.id_sessao,
          )}</loc>\n    <lastmod>${item.atualizado_em}</lastmod>\n  </url>`,
      )
      .join("\n");

    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urlsXml}\n</urlset>`;
    const resSitemap = new Response(xml, {
      status: 200,
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Cache-Control": "public, max-age=3600, s-maxage=3600",
      },
    });
    await cacheBorda?.put(req.url, resSitemap.clone());
    return resSitemap;
  }

  // Rota interna assinada por HMAC para inspeção de imagens pelo Cloudflare CSAM Scanning Tool
  const matchCsamScan = path.match(/^\/__csam_scan\/([^/]+)\/v(\d+)\/(.+)$/);
  if (req.method === "GET" && matchCsamScan) {
    const idSessao = decodificarSegmentoRota(matchCsamScan[1]);
    if (!idSessao || !validarIdSessao(idSessao)) {
      return new Response("Identificador de sessão inválido.", { status: 400 });
    }
    const versao = Number.parseInt(matchCsamScan[2], 10);
    const segmentosCaminho = matchCsamScan[3]
      .split("/")
      .map(decodificarSegmentoRota);
    if (segmentosCaminho.some((seg) => seg === null)) {
      return new Response("Caminho interno de mídia inválido.", { status: 400 });
    }
    const caminhoInterno = segmentosCaminho.join("/");
    const token = url.searchParams.get("token") ?? "";

    const tokenValido = await verificarTokenHmacCsamScan({
      idSessao,
      versao,
      caminho: caminhoInterno,
      token,
      segredo: env.FIXALOG_INTERNAL_HMAC_SECRET,
    });
    if (!tokenValido) {
      return new Response("Token HMAC de inspeção CSAM inválido.", {
        status: 403,
      });
    }

    const versaoRow = await env.DB.prepare(
      "SELECT * FROM versoes_laudo_fixalog WHERE id_sessao = ? AND versao = ?",
    )
      .bind(idSessao, versao)
      .first<LinhaVersoesLaudoFixalog>();
    if (!versaoRow) {
      return new Response("Versão não encontrada.", { status: 404 });
    }

    const indice = JSON.parse(versaoRow.indices_zip_json) as MapaIndiceZipEpub;
    const entrada = indice[caminhoInterno];
    if (!entrada) {
      return new Response("Entrada de imagem não encontrada no índice.", {
        status: 404,
      });
    }

    const bytesImg = await lerBytesEntradaDoR2({
      bucket: env.LAUDOS_BUCKET,
      r2Key: versaoRow.r2_key,
      entrada,
    });
    if (!bytesImg) {
      return new Response("Arquivo não encontrado no R2.", { status: 404 });
    }

    return new Response(new Uint8Array(bytesImg), {
      status: 200,
      headers: {
        "Content-Type": entrada.mimeType,
        "Content-Length": String(bytesImg.byteLength),
        "Cache-Control": "no-store",
      },
    });
  }

  // Rota interna autenticada por HMAC para processamento auto-encadeado em lotes curtos via Service Binding (env.SELF)
  const matchModerarInterno = path.match(
    /^\/__internal\/moderar\/([^/]+)\/v(\d+)$/,
  );
  if (req.method === "POST" && matchModerarInterno) {
    const idSessao = decodificarSegmentoRota(matchModerarInterno[1]);
    if (!idSessao || !validarIdSessao(idSessao)) {
      return respostaJson({ erro: "Identificador de sessão inválido." }, 400);
    }
    const versao = Number.parseInt(matchModerarInterno[2], 10);
    const token = url.searchParams.get("token") ?? "";
    const etapaParam = Number.parseInt(url.searchParams.get("etapa") ?? "0", 10);
    const tentativaParam = Number.parseInt(
      url.searchParams.get("tentativa") ?? "1",
      10,
    );

    const tokenValido = await verificarTokenHmacModeracaoInterna({
      idSessao,
      versao,
      token,
      segredo: env.FIXALOG_INTERNAL_HMAC_SECRET,
    });
    if (!tokenValido) {
      return respostaJson(
        { erro: "Token HMAC de moderação interna inválido." },
        403,
      );
    }

    await garantirColunasProgressoNoD1(env.DB);
    const versaoRow = await env.DB.prepare(
      "SELECT * FROM versoes_laudo_fixalog WHERE id_sessao = ? AND versao = ?",
    )
      .bind(idSessao, versao)
      .first<LinhaVersoesLaudoFixalog>();
    if (!versaoRow) {
      return respostaJson({ erro: "Versão não encontrada." }, 404);
    }
    if (
      versaoRow.status_moderacao === "ativo" ||
      versaoRow.status_moderacao === "bloqueado"
    ) {
      return respostaJson(
        {
          status: versaoRow.status_moderacao,
          verificacao_concluida: versaoRow.verificacao_concluida ?? 0,
          verificacao_total: versaoRow.verificacao_total ?? 1,
        },
        200,
      );
    }

    const objR2 = await env.LAUDOS_BUCKET.get(versaoRow.r2_key);
    if (!objR2) {
      return respostaJson({ erro: "Arquivo EPUB não encontrado no R2." }, 404);
    }
    const epubBytes = new Uint8Array(await objR2.arrayBuffer());
    let indicePreCalculado: MapaIndiceZipEpub | undefined;
    try {
      const parsed = JSON.parse(
        versaoRow.indices_zip_json,
      ) as MapaIndiceZipEpub;
      if (parsed && Object.keys(parsed).length > 0) {
        indicePreCalculado = parsed;
      }
    } catch {
      indicePreCalculado = undefined;
    }

    const laudo = await env.DB.prepare(
      "SELECT * FROM laudos_fixalog WHERE id_sessao = ?",
    )
      .bind(idSessao)
      .first<LinhaLaudosFixalog>();

    const etapaInicial = Math.max(
      Number.isNaN(etapaParam) ? 0 : etapaParam,
      versaoRow.verificacao_concluida ?? 0,
    );
    const tentativaAtual = Math.max(
      1,
      Number.isNaN(tentativaParam) ? 1 : tentativaParam,
    );

    const resultadoLote = await executarModeracaoAssincronaLaudo({
      env,
      idSessao,
      versao,
      userId: laudo?.user_id ?? "sistema-self",
      epubBytes,
      indicePreCalculado,
      etapaInicial,
      maximoImagensPorExecucao: TAMANHO_MAXIMO_LOTE_POR_INVOCACAO,
      tentativaAtual,
      maximoTentativas: 3,
    });

    if (resultadoLote.status === "em_analise" && env.SELF) {
      registrarHeartbeatModeracaoEmExecucao(idSessao, versao);
      const proximoLotePromise = dispararProximoLoteModeracaoViaSelf({
        env,
        idSessao,
        versao,
        etapa: resultadoLote.verificacaoConcluida,
        tentativa: 1,
      });
      if (ctx) {
        ctx.waitUntil(proximoLotePromise);
      } else {
        await proximoLotePromise;
      }
    } else if (resultadoLote.status === "retentar" && env.SELF) {
      registrarHeartbeatModeracaoEmExecucao(idSessao, versao);
      const retentativaPromise = dispararProximoLoteModeracaoViaSelf({
        env,
        idSessao,
        versao,
        etapa: resultadoLote.verificacaoConcluida,
        tentativa: tentativaAtual + 1,
      });
      if (ctx) {
        ctx.waitUntil(retentativaPromise);
      } else {
        await retentativaPromise;
      }
    } else {
      await invalidarCacheBordaLaudo(env, idSessao, versao);
    }

    return respostaJson(
      {
        status: resultadoLote.status,
        verificacao_concluida: resultadoLote.verificacaoConcluida,
        verificacao_total: resultadoLote.verificacaoTotal,
      },
      202,
    );
  }

  // 1. POST /api/v1/chaves
  if (req.method === "POST" && path === "/api/v1/chaves") {
    const auth = await autenticarRequisicaoApiFixalog(req, env);
    if ("erroResposta" in auth) return auth.erroResposta;
    const { usuario } = auth;

    const body = (await req.json()) as RequisicaoRegistroChaveFixalog;
    const validacaoOidc = await validarAtestadoOidcOpenPubkey({
      atestadoOidcJwt: body.atestado_oidc_jwt,
      chavePublicaPem: body.chave_publica_pem,
      fetchFn: env.fetchExterno,
    });
    if (!validacaoOidc.valido) {
      return respostaJson(
        { erro: validacaoOidc.motivoErro ?? "Atestado OIDC inválido." },
        400,
      );
    }

    const agora = new Date().toISOString();
    const registro: ChaveUsuarioFixalog = {
      fingerprint_sha256: validacaoOidc.fingerprintSha256,
      user_id: usuario.userId,
      chave_publica_pem: body.chave_publica_pem,
      certificado_x509_pem: body.certificado_x509_pem,
      atestado_oidc_jwt: body.atestado_oidc_jwt,
      provedor_oidc: validacaoOidc.provedorOidc,
      nome_declarado: body.nome_declarado,
      clube_declarado: body.clube_declarado ?? null,
      criado_em: agora,
    };

    await env.DB.prepare(
      "INSERT OR REPLACE INTO chaves_usuario_fixalog VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(
        registro.fingerprint_sha256,
        registro.user_id,
        registro.chave_publica_pem,
        registro.certificado_x509_pem,
        registro.atestado_oidc_jwt,
        registro.provedor_oidc,
        registro.nome_declarado,
        registro.clube_declarado,
        registro.criado_em,
      )
      .run();

    return respostaJson(registro, 201);
  }

  // 2. GET /api/v1/laudos
  if (req.method === "GET" && path === "/api/v1/laudos") {
    const auth = await autenticarRequisicaoApiFixalog(req, env);
    if ("erroResposta" in auth) return auth.erroResposta;
    const { usuario } = auth;

    const { results } = await env.DB.prepare(
      "SELECT * FROM laudos_fixalog WHERE user_id = ?",
    )
      .bind(usuario.userId)
      .all<LinhaLaudosFixalog>();

    const resposta: RespostaListaLaudosFixalog = {
      laudos: results.map((r) => ({
        ...r,
        categoria: r.categoria as "MANUTENCAO" | "MATERIAL",
      })),
    };
    return respostaJson(resposta, 200);
  }

  // 3. GET /api/v1/laudos/:id/status
  const matchStatus = path.match(/^\/api\/v1\/laudos\/([^/]+)\/status$/);
  if (req.method === "GET" && matchStatus) {
    const auth = await autenticarRequisicaoApiFixalog(req, env);
    if ("erroResposta" in auth) return auth.erroResposta;
    const { usuario } = auth;

    const idSessao = decodificarSegmentoRota(matchStatus[1]);
    if (!idSessao || !validarIdSessao(idSessao)) {
      return respostaJson({ erro: "Identificador de sessão inválido." }, 400);
    }
    const sha256 = url.searchParams.get("sha256")?.toLowerCase() ?? null;
    if (sha256 !== null && !REGEX_SHA256_HEX.test(sha256)) {
      return respostaJson({ erro: "Parâmetro sha256 inválido." }, 400);
    }

    await garantirColunasProgressoNoD1(env.DB);

    const laudoExistente = await env.DB.prepare(
      "SELECT * FROM laudos_fixalog WHERE id_sessao = ?",
    )
      .bind(idSessao)
      .first<LinhaLaudosFixalog>();

    if (laudoExistente && laudoExistente.user_id !== usuario.userId) {
      return respostaJson(
        {
          erro: "Apenas a conta proprietária do laudo pode consultar seu status de processamento.",
        },
        403,
      );
    }

    let versaoEncontrada: LinhaVersoesLaudoFixalog | null = null;
    if (sha256) {
      versaoEncontrada = await env.DB.prepare(
        "SELECT * FROM versoes_laudo_fixalog WHERE id_sessao = ? AND hash_epub_sha256 = ?",
      )
        .bind(idSessao, sha256)
        .first<LinhaVersoesLaudoFixalog>();
    } else if (laudoExistente) {
      versaoEncontrada = await env.DB.prepare(
        "SELECT * FROM versoes_laudo_fixalog WHERE id_sessao = ? AND versao = ?",
      )
        .bind(idSessao, laudoExistente.versao_atual ?? 1)
        .first<LinhaVersoesLaudoFixalog>();
    }

    if (versaoEncontrada) {
      versaoEncontrada = await reagendarModeracaoSeErroTecnico({
        env,
        db: env.DB,
        bucket: env.LAUDOS_BUCKET,
        ctx,
        idSessao,
        userId: usuario.userId,
        versaoRow: versaoEncontrada,
        respeitarNotificacaoPendente: true,
      });
      const resposta: RespostaStatusLaudoFixalog = {
        id_sessao: idSessao,
        sha256: versaoEncontrada.hash_epub_sha256,
        ja_enviado: true,
        versao: versaoEncontrada.versao,
        status_moderacao: versaoEncontrada.status_moderacao ?? "em_analise",
        motivo_moderacao: versaoEncontrada.motivo_moderacao ?? null,
        verificacao_concluida: versaoEncontrada.verificacao_concluida ?? 0,
        verificacao_total: versaoEncontrada.verificacao_total ?? 1,
        chunks_recebidos: [],
      };
      return respostaJson(resposta, 200);
    }

    const chunksRecebidos = sha256
      ? await listarChunksRecebidosNoR2(env.LAUDOS_BUCKET, idSessao, sha256)
      : [];

    const resposta: RespostaStatusLaudoFixalog = {
      id_sessao: idSessao,
      sha256,
      ja_enviado: false,
      versao: null,
      status_moderacao: null,
      motivo_moderacao: null,
      verificacao_concluida: 0,
      verificacao_total: 1,
      chunks_recebidos: chunksRecebidos,
    };
    return respostaJson(resposta, 200);
  }

  // 4. PUT /api/v1/laudos/:id/chunk
  const matchChunk = path.match(/^\/api\/v1\/laudos\/([^/]+)\/chunk$/);
  if (req.method === "PUT" && matchChunk) {
    const auth = await autenticarRequisicaoApiFixalog(req, env);
    if ("erroResposta" in auth) return auth.erroResposta;
    const { usuario } = auth;

    const idSessao = decodificarSegmentoRota(matchChunk[1]);
    if (!idSessao || !validarIdSessao(idSessao)) {
      return respostaJson({ erro: "Identificador de sessão inválido." }, 400);
    }
    const sha256 = url.searchParams.get("sha256")?.toLowerCase() ?? "";
    const index = Number.parseInt(url.searchParams.get("index") ?? "-1", 10);
    const total = Number.parseInt(url.searchParams.get("total") ?? "0", 10);

    if (
      !REGEX_SHA256_HEX.test(sha256) ||
      Number.isNaN(index) ||
      Number.isNaN(total) ||
      index < 0 ||
      total < 1 ||
      index >= total
    ) {
      return respostaJson(
        { erro: "Parâmetros sha256, index ou total inválidos." },
        400,
      );
    }

    const laudoExistente = await env.DB.prepare(
      "SELECT * FROM laudos_fixalog WHERE id_sessao = ?",
    )
      .bind(idSessao)
      .first<LinhaLaudosFixalog>();

    if (laudoExistente && laudoExistente.user_id !== usuario.userId) {
      return respostaJson(
        {
          erro: "Apenas a conta autora original pode publicar novas versões deste laudo.",
        },
        403,
      );
    }

    const versaoExistente = await env.DB.prepare(
      "SELECT * FROM versoes_laudo_fixalog WHERE id_sessao = ? AND hash_epub_sha256 = ?",
    )
      .bind(idSessao, sha256)
      .first<LinhaVersoesLaudoFixalog>();

    if (versaoExistente) {
      const versaoAtualizada = await reagendarModeracaoSeErroTecnico({
        env,
        db: env.DB,
        bucket: env.LAUDOS_BUCKET,
        ctx,
        idSessao,
        userId: usuario.userId,
        versaoRow: versaoExistente,
        respeitarNotificacaoPendente: false,
      });
      const respostaJaEnviado: RespostaChunkLaudoFixalog = {
        id_sessao: idSessao,
        sha256: versaoAtualizada.hash_epub_sha256,
        finalizado: true,
        ja_enviado: true,
        versao: versaoAtualizada.versao,
        status_moderacao: versaoAtualizada.status_moderacao ?? "em_analise",
        url_publica: `https://fixalog.app/v/${encodeURIComponent(idSessao)}`,
        chunks_recebidos: [],
      };
      return respostaJson(respostaJaEnviado, 200);
    }

    const bytesChunk = new Uint8Array(await req.arrayBuffer());
    const chaveChunk = `staging/${idSessao}/${sha256}/chunk_${index}`;
    await env.LAUDOS_BUCKET.put(chaveChunk, bytesChunk);

    const chunksRecebidos = await listarChunksRecebidosNoR2(
      env.LAUDOS_BUCKET,
      idSessao,
      sha256,
    );

    if (chunksRecebidos.length < total) {
      const respostaParcial: RespostaChunkLaudoFixalog = {
        id_sessao: idSessao,
        sha256,
        finalizado: false,
        ja_enviado: false,
        versao: null,
        status_moderacao: null,
        url_publica: null,
        chunks_recebidos: chunksRecebidos,
      };
      return respostaJson(respostaParcial, 200);
    }

    // Todos os blocos 0..total-1 estão presentes: concatena e finaliza
    const partes: Uint8Array[] = [];
    const chavesStaging: string[] = [];
    let tamanhoTotal = 0;
    for (let i = 0; i < total; i++) {
      const k = `staging/${idSessao}/${sha256}/chunk_${i}`;
      chavesStaging.push(k);
      const obj = await env.LAUDOS_BUCKET.get(k);
      if (!obj) {
        return respostaJson(
          { erro: `Bloco ausente no staging R2: chunk_${i}` },
          400,
        );
      }
      const arr = new Uint8Array(await obj.arrayBuffer());
      partes.push(arr);
      tamanhoTotal += arr.byteLength;
    }

    const epubCompleto = new Uint8Array(tamanhoTotal);
    let offsetCursor = 0;
    for (const p of partes) {
      epubCompleto.set(p, offsetCursor);
      offsetCursor += p.byteLength;
    }

    const hashCalculado = (await calcularSha256Hex(epubCompleto)).toLowerCase();
    if (hashCalculado !== sha256) {
      await env.LAUDOS_BUCKET.delete(chavesStaging);
      return respostaJson(
        {
          erro: `Divergência de integridade SHA-256 nos blocos concatenados: esperado ${sha256}, obtido ${hashCalculado}.`,
        },
        400,
      );
    }

    const resultado = await persistirVersaoEpubValidada({
      env,
      db: env.DB,
      bucket: env.LAUDOS_BUCKET,
      ctx,
      idSessao,
      userId: usuario.userId,
      epubBytes: epubCompleto,
      hashEpub: hashCalculado,
    });

    if ("erro" in resultado) {
      if (resultado.statusHttp === 400) {
        await env.LAUDOS_BUCKET.delete(chavesStaging);
      }
      return respostaJson({ erro: resultado.erro }, resultado.statusHttp);
    }

    await env.LAUDOS_BUCKET.delete(chavesStaging);

    const respostaFinal: RespostaChunkLaudoFixalog = {
      id_sessao: idSessao,
      sha256: resultado.hashEpub,
      finalizado: true,
      ja_enviado: resultado.jaEnviado,
      versao: resultado.versao,
      status_moderacao: resultado.statusModeracao,
      url_publica: resultado.urlPublica,
      chunks_recebidos: chunksRecebidos,
    };
    return respostaJson(respostaFinal, resultado.statusHttp);
  }

  // 5. PUT /api/v1/laudos/:id
  const matchUpload = path.match(/^\/api\/v1\/laudos\/([^/]+)$/);
  if (req.method === "PUT" && matchUpload) {
    const auth = await autenticarRequisicaoApiFixalog(req, env);
    if ("erroResposta" in auth) return auth.erroResposta;
    const { usuario } = auth;

    const idSessao = decodificarSegmentoRota(matchUpload[1]);
    if (!idSessao || !validarIdSessao(idSessao)) {
      return respostaJson({ erro: "Identificador de sessão inválido." }, 400);
    }
    const epubBytes = new Uint8Array(await req.arrayBuffer());
    const hashEpub = (await calcularSha256Hex(epubBytes)).toLowerCase();

    const resultado = await persistirVersaoEpubValidada({
      env,
      db: env.DB,
      bucket: env.LAUDOS_BUCKET,
      ctx,
      idSessao,
      userId: usuario.userId,
      epubBytes,
      hashEpub,
    });

    if ("erro" in resultado) {
      return respostaJson({ erro: resultado.erro }, resultado.statusHttp);
    }

    const resposta: RespostaUploadLaudoFixalog = {
      id_sessao: idSessao,
      versao: resultado.versao,
      status_moderacao: resultado.statusModeracao,
      url_publica: resultado.urlPublica,
      hash_epub_sha256: resultado.hashEpub,
      ja_enviado: resultado.jaEnviado,
    };
    return respostaJson(resposta, resultado.statusHttp);
  }

  // 5b. DELETE /api/v1/laudos/:id (exclusão pelo autor no R2, D1 e Cache de Borda)
  if (req.method === "DELETE" && matchUpload) {
    const auth = await autenticarRequisicaoApiFixalog(req, env);
    if ("erroResposta" in auth) return auth.erroResposta;
    const { usuario } = auth;

    const idSessao = decodificarSegmentoRota(matchUpload[1]);
    if (!idSessao || !validarIdSessao(idSessao)) {
      return respostaJson({ erro: "Identificador de sessão inválido." }, 400);
    }
    const laudoExistente = await env.DB.prepare(
      "SELECT * FROM laudos_fixalog WHERE id_sessao = ?",
    )
      .bind(idSessao)
      .first<LinhaLaudosFixalog>();

    if (!laudoExistente) {
      return respostaJson({ erro: "Laudo não encontrado." }, 404);
    }
    if (laudoExistente.user_id !== usuario.userId) {
      return respostaJson(
        { erro: "Apenas a conta autora original pode remover este laudo." },
        403,
      );
    }

    const objetosLaudo = await env.LAUDOS_BUCKET.list({
      prefix: `laudos/${idSessao}/`,
    });
    const objetosStaging = await env.LAUDOS_BUCKET.list({
      prefix: `staging/${idSessao}/`,
    });
    const chavesParaRemover = [
      ...objetosLaudo.objects.map((o) => o.key),
      ...objetosStaging.objects.map((o) => o.key),
    ];
    if (chavesParaRemover.length > 0) {
      await env.LAUDOS_BUCKET.delete(chavesParaRemover);
    }

    await env.DB.prepare("DELETE FROM versoes_laudo_fixalog WHERE id_sessao = ?")
      .bind(idSessao)
      .run();
    await env.DB.prepare("DELETE FROM laudos_fixalog WHERE id_sessao = ?")
      .bind(idSessao)
      .run();
    await invalidarCacheBordaLaudo(
      env,
      idSessao,
      laudoExistente.versao_atual ?? 10,
    );

    return respostaJson({ removido: true, id_sessao: idSessao }, 200);
  }

  // 6. POST /api/v1/laudos/:id/denunciar (exige autenticação para evitar derrubada anônima em massa)
  const matchDenuncia = path.match(/^\/api\/v1\/laudos\/([^/]+)\/denunciar$/);
  if (req.method === "POST" && matchDenuncia) {
    const auth = await autenticarRequisicaoApiFixalog(req, env);
    if ("erroResposta" in auth) return auth.erroResposta;
    const { usuario } = auth;

    const idSessao = decodificarSegmentoRota(matchDenuncia[1]);
    if (!idSessao || !validarIdSessao(idSessao)) {
      return respostaJson({ erro: "Identificador de sessão inválido." }, 400);
    }
    const laudo = await env.DB.prepare(
      "SELECT * FROM laudos_fixalog WHERE id_sessao = ?",
    )
      .bind(idSessao)
      .first<LinhaLaudosFixalog>();

    if (!laudo) {
      return respostaJson({ erro: "Laudo não encontrado." }, 404);
    }

    let body: RequisicaoDenunciaLaudoFixalog;
    try {
      body = (await req.json()) as RequisicaoDenunciaLaudoFixalog;
    } catch {
      return respostaJson({ erro: "Corpo JSON da denúncia inválido." }, 400);
    }
    const motivoLimpo =
      typeof body?.motivo === "string" ? body.motivo.trim() : "";
    const detalhesLimpos =
      typeof body?.detalhes === "string" ? body.detalhes.trim() : null;
    if (
      !motivoLimpo ||
      motivoLimpo.length > 200 ||
      (detalhesLimpos !== null && detalhesLimpos.length > 2000)
    ) {
      return respostaJson(
        { erro: "Motivo obrigatório (máx. 200 caracteres) ou detalhes acima do limite." },
        400,
      );
    }

    const versaoAlvo = laudo.versao_atual ?? 1;

    await env.DB.prepare(
      "UPDATE versoes_laudo_fixalog SET status_moderacao = ?, motivo_moderacao = ? WHERE id_sessao = ? AND versao = ?",
    )
      .bind("suspenso", `DENUNCIA:${motivoLimpo}`, idSessao, versaoAlvo)
      .run();

    await invalidarCacheBordaLaudo(env, idSessao, versaoAlvo);

    await dispararAlertaSegurancaFixalog({
      env,
      idSessao,
      versao: versaoAlvo,
      userId: laudo.user_id,
      denuncianteUserId: usuario.userId,
      tipoEvento: "DENUNCIA_LAUDO",
      motivo: motivoLimpo,
      detalhes: detalhesLimpos,
    });

    const resposta: RespostaDenunciaLaudoFixalog = {
      registrado: true,
      status_moderacao: "suspenso",
    };
    return respostaJson(resposta, 200);
  }

  // 7. GET /v/:id/midias/*
  const matchMidia = path.match(/^\/v\/([^/]+)\/midias\/(.+)$/);
  if (req.method === "GET" && matchMidia) {
    const idSessao = decodificarSegmentoRota(matchMidia[1]);
    if (!idSessao || !validarIdSessao(idSessao)) {
      return new Response("Identificador de sessão inválido.", { status: 400 });
    }
    const caminhoInterno = decodificarSegmentoRota(matchMidia[2]);
    if (!caminhoInterno) {
      return new Response("Caminho de mídia inválido.", { status: 400 });
    }
    const versaoQuery = extrairVersaoQueryEstrita(url);
    if (!versaoQuery.valida) {
      return new Response("Parâmetro de versão inválido.", { status: 400 });
    }

    const laudo = await env.DB.prepare(
      "SELECT * FROM laudos_fixalog WHERE id_sessao = ?",
    )
      .bind(idSessao)
      .first<LinhaLaudosFixalog>();
    if (!laudo) {
      return new Response("Laudo não encontrado.", { status: 404 });
    }

    const versaoSolicitada = versaoQuery.versao ?? (laudo.versao_atual ?? 1);
    const versao = await env.DB.prepare(
      "SELECT * FROM versoes_laudo_fixalog WHERE id_sessao = ? AND versao = ?",
    )
      .bind(idSessao, versaoSolicitada)
      .first<LinhaVersoesLaudoFixalog>();

    if (!versao) {
      return new Response("Versão do laudo não encontrada.", { status: 404 });
    }
    if (versao.status_moderacao !== "ativo") {
      return new Response(
        "Mídia indisponível enquanto o laudo não estiver com status ativo.",
        { status: versao.status_moderacao === "em_analise" ? 403 : 451 },
      );
    }

    const indice = JSON.parse(versao.indices_zip_json) as MapaIndiceZipEpub;
    const entrada =
      indice[caminhoInterno] ?? indice[`OEBPS/${caminhoInterno}`];
    if (!entrada) {
      return new Response("Mídia não encontrada no índice do EPUB.", {
        status: 404,
      });
    }

    const cabecalhoRange = req.headers.get("Range");
    const cacheBorda = obterCacheBorda(env);
    const chaveCacheMidia = `https://fixalog.app/__cache_midia/${encodeURIComponent(idSessao)}/v${versao.versao}/${versao.hash_epub_sha256.slice(0, 16)}/${caminhoInterno.split("/").map(encodeURIComponent).join("/")}`;
    if (!cabecalhoRange) {
      const hitMidia = await cacheBorda?.match(chaveCacheMidia);
      if (hitMidia) {
        return hitMidia;
      }
    }

    const respostaMidia = await servirMidiaByteRangeDoR2({
      bucket: env.LAUDOS_BUCKET,
      r2Key: versao.r2_key,
      entrada,
      cabecalhoRange,
    });
    if (!cabecalhoRange && respostaMidia.status === 200) {
      await cacheBorda?.put(chaveCacheMidia, respostaMidia.clone());
    }
    return respostaMidia;
  }

  // 8. GET /v/:id/epub e GET /v/:id/pdf
  const matchDownload = path.match(/^\/v\/([^/]+)\/(epub|pdf)$/);
  if (req.method === "GET" && matchDownload) {
    const idSessao = decodificarSegmentoRota(matchDownload[1]);
    if (!idSessao || !validarIdSessao(idSessao)) {
      return new Response("Identificador de sessão inválido.", { status: 400 });
    }
    const versaoQuery = extrairVersaoQueryEstrita(url);
    if (!versaoQuery.valida) {
      return new Response("Parâmetro de versão inválido.", { status: 400 });
    }
    const formato = matchDownload[2];

    const laudo = await env.DB.prepare(
      "SELECT * FROM laudos_fixalog WHERE id_sessao = ?",
    )
      .bind(idSessao)
      .first<LinhaLaudosFixalog>();
    if (!laudo) {
      return new Response("Laudo não encontrado.", { status: 404 });
    }

    const versaoSolicitada = versaoQuery.versao ?? (laudo.versao_atual ?? 1);
    const versao = await env.DB.prepare(
      "SELECT * FROM versoes_laudo_fixalog WHERE id_sessao = ? AND versao = ?",
    )
      .bind(idSessao, versaoSolicitada)
      .first<LinhaVersoesLaudoFixalog>();
    if (!versao) {
      return new Response("Versão do laudo não encontrada.", { status: 404 });
    }
    if (versao.status_moderacao !== "ativo") {
      return new Response("Artefato indisponível.", {
        status: versao.status_moderacao === "em_analise" ? 403 : 451,
      });
    }

    const cacheBorda = obterCacheBorda(env);
    const chaveCacheEpub = `https://fixalog.app/__cache_epub/${encodeURIComponent(idSessao)}/v${versao.versao}/${versao.hash_epub_sha256.slice(0, 16)}.epub`;
    if (formato === "epub") {
      const hitEpub = await cacheBorda?.match(chaveCacheEpub);
      if (hitEpub) {
        return hitEpub;
      }
    }

    const obj = await env.LAUDOS_BUCKET.get(versao.r2_key);
    if (!obj) {
      return new Response("Arquivo não encontrado no R2.", { status: 404 });
    }

    if (formato === "epub") {
      const resEpub = new Response(await obj.arrayBuffer(), {
        status: 200,
        headers: {
          "Content-Type": "application/epub+zip",
          "Content-Disposition": `attachment; filename="${idSessao}-v${versao.versao}.epub"`,
          "Cache-Control": CABECALHO_CACHE_MIDIA_IMUTAVEL,
          ...CABECALHOS_SEGURANCA_FIXALOG,
        },
      });
      await cacheBorda?.put(chaveCacheEpub, resEpub.clone());
      return resEpub;
    }

    const langQueryPdf = normalizarIdiomaOficial(url.searchParams.get("lang"));
    const sufixoLangPdf = langQueryPdf ? `&lang=${langQueryPdf}` : "";
    return new Response(null, {
      status: 302,
      headers: {
        Location: `/v/${encodeURIComponent(idSessao)}?v=${versao.versao}&print=1${sufixoLangPdf}`,
      },
    });
  }

  // 9. GET /v/:id
  const matchPagina = path.match(/^\/v\/([^/]+)$/);
  if (req.method === "GET" && matchPagina) {
    const resolucaoReqIdioma = resolverIdiomaRequisicao({
      queryLang: url.searchParams.get("lang"),
      acceptLanguage: req.headers.get("Accept-Language"),
    });
    const idiomaSemEpub = resolverIdiomaCascaLaudo(resolucaoReqIdioma, null);

    const idSessao = decodificarSegmentoRota(matchPagina[1]);
    if (!idSessao || !validarIdSessao(idSessao)) {
      return responderErroHtmlLaudo({
        status: 400,
        tipoErro: "parametro_invalido",
        idiomaCasca: idiomaSemEpub,
        variarPorAcceptLanguage: resolucaoReqIdioma.variarPorAcceptLanguage,
        caminhoBaseSeletor: "",
      });
    }

    const versaoQuery = extrairVersaoQueryEstrita(url);
    if (!versaoQuery.valida) {
      return responderErroHtmlLaudo({
        status: 400,
        tipoErro: "parametro_invalido",
        idiomaCasca: idiomaSemEpub,
        variarPorAcceptLanguage: resolucaoReqIdioma.variarPorAcceptLanguage,
        caminhoBaseSeletor: `/v/${encodeURIComponent(idSessao)}`,
      });
    }

    const caminhoBaseLaudo = `/v/${encodeURIComponent(idSessao)}`;
    const laudo = await env.DB.prepare(
      "SELECT * FROM laudos_fixalog WHERE id_sessao = ?",
    )
      .bind(idSessao)
      .first<LinhaLaudosFixalog>();

    if (!laudo) {
      return responderErroHtmlLaudo({
        status: 404,
        tipoErro: "laudo_nao_encontrado",
        idiomaCasca: idiomaSemEpub,
        variarPorAcceptLanguage: resolucaoReqIdioma.variarPorAcceptLanguage,
        caminhoBaseSeletor: caminhoBaseLaudo,
      });
    }

    const versaoSolicitada = versaoQuery.versao ?? (laudo.versao_atual ?? 1);
    let versaoExibida = await env.DB.prepare(
      "SELECT * FROM versoes_laudo_fixalog WHERE id_sessao = ? AND versao = ?",
    )
      .bind(idSessao, versaoSolicitada)
      .first<LinhaVersoesLaudoFixalog>();

    if (!versaoExibida) {
      return responderErroHtmlLaudo({
        status: 404,
        tipoErro: "versao_nao_encontrada",
        idiomaCasca: idiomaSemEpub,
        variarPorAcceptLanguage: resolucaoReqIdioma.variarPorAcceptLanguage,
        caminhoBaseSeletor: caminhoBaseLaudo,
      });
    }

    versaoExibida = await reagendarModeracaoSeErroTecnico({
      env,
      db: env.DB,
      bucket: env.LAUDOS_BUCKET,
      ctx,
      idSessao,
      userId: laudo.user_id,
      versaoRow: versaoExibida,
      respeitarNotificacaoPendente: true,
    });

    if (versaoExibida.status_moderacao === "em_analise") {
      const headersAnalise: Record<string, string> = {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy": CABECALHO_CSP_EM_ANALISE,
        ...CABECALHOS_SEGURANCA_FIXALOG,
      };
      if (resolucaoReqIdioma.variarPorAcceptLanguage) {
        headersAnalise["Vary"] = "Accept-Language";
      }
      return new Response(
        renderizarPaginaEmAnaliseLaudo({
          laudo,
          versaoExibida,
          idiomaCasca: idiomaSemEpub,
          versaoQueryExplicita: versaoQuery.versao,
        }),
        { status: 202, headers: headersAnalise },
      );
    }

    if (versaoExibida.status_moderacao !== "ativo") {
      return responderErroHtmlLaudo({
        status: 451,
        tipoErro: "laudo_bloqueado",
        idiomaCasca: idiomaSemEpub,
        variarPorAcceptLanguage: resolucaoReqIdioma.variarPorAcceptLanguage,
        caminhoBaseSeletor: caminhoBaseLaudo,
      });
    }

    const { results: todasVersoes } = await env.DB.prepare(
      "SELECT * FROM versoes_laudo_fixalog WHERE id_sessao = ?",
    )
      .bind(idSessao)
      .all<LinhaVersoesLaudoFixalog>();

    const contagemRow = await env.DB.prepare(
      "SELECT COUNT(DISTINCT id_sessao) AS total FROM versoes_laudo_fixalog WHERE fingerprint_chave = ?",
    )
      .bind(versaoExibida.fingerprint_chave)
      .first<{ total: number }>();

    const totalLaudos = contagemRow?.total ?? 1;
    const cacheBorda = obterCacheBorda(env);
    const chaveCache = `https://fixalog.app/__cache/v/${encodeURIComponent(idSessao)}?v=${versaoExibida.versao}&va=${laudo.versao_atual ?? versaoExibida.versao}&h=${versaoExibida.hash_epub_sha256.slice(0, 16)}&n=${totalLaudos}&m=${resolucaoReqIdioma.modo}&l=${resolucaoReqIdioma.idioma ?? "auto"}${versaoQuery.versao !== null ? "&vq=1" : ""}`;
    const hitPagina = await cacheBorda?.match(chaveCache);
    if (hitPagina) {
      return hitPagina;
    }

    const chaveInfo = await env.DB.prepare(
      "SELECT * FROM chaves_usuario_fixalog WHERE fingerprint_sha256 = ?",
    )
      .bind(versaoExibida.fingerprint_chave)
      .first<LinhaChavesUsuarioFixalog>();

    const indice = JSON.parse(
      versaoExibida.indices_zip_json,
    ) as MapaIndiceZipEpub;
    const entradaXhtml = indice["OEBPS/relatorio.xhtml"];
    const entradaCss = indice["OEBPS/estilo.css"];

    let xhtmlOriginal = "<body></body>";
    if (entradaXhtml) {
      const bytesXhtml = await lerBytesEntradaDoR2({
        bucket: env.LAUDOS_BUCKET,
        r2Key: versaoExibida.r2_key,
        entrada: entradaXhtml,
      });
      if (bytesXhtml) {
        xhtmlOriginal = new TextDecoder().decode(bytesXhtml);
      }
    }

    const metaXhtmlInicial = extrairIdiomaEDirecaoXhtml(xhtmlOriginal);
    let contentOpfXml: string | null = null;
    if (!metaXhtmlInicial.possuiLangNoXhtml) {
      const entradaOpf = indice["OEBPS/content.opf"] ?? indice["content.opf"];
      if (entradaOpf) {
        const bytesOpf = await lerBytesEntradaDoR2({
          bucket: env.LAUDOS_BUCKET,
          r2Key: versaoExibida.r2_key,
          entrada: entradaOpf,
        });
        if (bytesOpf) {
          contentOpfXml = new TextDecoder().decode(bytesOpf);
        }
      }
    }
    const metaXhtmlFinal = contentOpfXml
      ? extrairIdiomaEDirecaoXhtml(xhtmlOriginal, contentOpfXml)
      : metaXhtmlInicial;
    const idiomaCasca = resolverIdiomaCascaLaudo(
      resolucaoReqIdioma,
      metaXhtmlFinal.idiomaEpubBruto,
    );

    let cssOriginal = "";
    if (entradaCss) {
      const bytesCss = await lerBytesEntradaDoR2({
        bucket: env.LAUDOS_BUCKET,
        r2Key: versaoExibida.r2_key,
        entrada: entradaCss,
      });
      if (bytesCss) {
        cssOriginal = new TextDecoder().decode(bytesCss);
      }
    }

    const materiaisAnexosXhtml: MaterialAnexoXhtml[] = [];
    for (const [caminhoZip, entradaMat] of Object.entries(indice)) {
      const matchMat = caminhoZip.match(
        /^(OEBPS\/materiais\/([^/]+)(?:\/OEBPS)?)\/relatorio\.xhtml$/,
      );
      if (matchMat) {
        const bytesMat = await lerBytesEntradaDoR2({
          bucket: env.LAUDOS_BUCKET,
          r2Key: versaoExibida.r2_key,
          entrada: entradaMat,
        });
        if (bytesMat) {
          materiaisAnexosXhtml.push({
            idMaterial: matchMat[2],
            xhtml: new TextDecoder().decode(bytesMat),
            prefixoInternoOebps: matchMat[1],
          });
        }
      }
    }

    const html = renderizarPaginaPublicaLaudo({
      laudo,
      versaoExibida,
      todasVersoes,
      chaveInfo,
      totalLaudosAssinadosPelaChave: totalLaudos,
      xhtmlOriginal,
      cssOriginal,
      materiaisAnexosXhtml,
      idiomaCasca,
      idiomaExplicitoQuery: resolucaoReqIdioma.modo === "q"
        ? resolucaoReqIdioma.idioma
        : null,
      versaoQueryExplicita: versaoQuery.versao,
      contentOpfXml,
    });

    const headersPagina: Record<string, string> = {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": CABECALHO_CACHE_MIDIA_IMUTAVEL,
      "Content-Security-Policy": CABECALHO_CSP_LAUDO_PUBLICO,
      ...CABECALHOS_SEGURANCA_FIXALOG,
    };
    if (resolucaoReqIdioma.variarPorAcceptLanguage) {
      headersPagina["Vary"] = "Accept-Language";
    }
    const respostaPagina = new Response(html, {
      status: 200,
      headers: headersPagina,
    });
    await cacheBorda?.put(chaveCache, respostaPagina.clone());
    return respostaPagina;
  }

  return respostaJson({ erro: "Rota não encontrada." }, 404);
}

export default {
  async fetch(
    req: Request,
    env: AmbienteFixalog,
    ctx?: ContextoExecucaoFixalog,
  ): Promise<Response> {
    try {
      return await processarRequisicaoFixalog(req, env, ctx);
    } catch (erro) {
      if (env.SENTRY_DSN) {
        await relatarErroSentry(erro, {
          dsn: env.SENTRY_DSN,
          servico: "aresta-fixalog-worker",
          requisicao: req,
          contextoExecucao: ctx,
          fetchFn: (env.fetchExterno ?? fetch) as typeof fetch,
        });
      }
      return respostaJson({ erro: "Erro interno no Worker do Fixalog." }, 500);
    }
  },

  async scheduled(
    evento: { scheduledTime?: number; cron?: string },
    env: AmbienteFixalog,
    ctx?: ContextoExecucaoFixalog,
  ): Promise<void> {
    if (!env.LAUDOS_BUCKET) return;
    const executarLimpezaDiaria =
      !evento.cron || evento.cron === "0 4 * * *";
    const tarefa = (async () => {
      await retomarModeracoesEmAnalisePendentesNoD1(env, ctx);
      if (executarLimpezaDiaria && env.LAUDOS_BUCKET) {
        await limparStagingExpiradoNoR2(
          env.LAUDOS_BUCKET,
          evento.scheduledTime ?? Date.now(),
        );
      }
    })();
    if (ctx) {
      ctx.waitUntil(tarefa);
    } else {
      await tarefa;
    }
  },
};
