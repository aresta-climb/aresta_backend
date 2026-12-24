// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  CODIGO_ERRO_CONTA_EXCLUSAO_AGENDADA,
  LIMITE_BYTES_AVATAR_WEBP,
  URL_CDN_SERVING_PERFIL,
  construirChaveR2MidiaPerfil,
  construirPrefixoR2MidiaPerfil,
  construirUrlPublicaMidiaPerfil,
  validarAssinaturaWebp,
  validarAutorIdPublico,
} from "../../../aresta_api/openapi/generated/ts/identidade_perfil.ts";
import {
  ErroMidiaPerfil,
  ROTA_ENVIAR_AVATAR_MIDIA_PERFIL,
  ROTA_REMOVER_MIDIA_PERFIL,
  ROTA_REMOVER_MIDIA_PERFIL_ADMIN,
  ROTA_VERIFICAR_SAUDE_ADMIN_MIDIA_PERFIL,
  RespostaRemocaoMidiaPerfil,
  RespostaSaudeAdminMidiaPerfil,
  RespostaUploadMidiaPerfil,
} from "../../../aresta_api/openapi/generated/ts/midia_perfil.ts";
import {
  ROTA_CONSULTAR_PERFIS,
  URL_SERVIDOR_PADRAO as URL_SUPABASE_PADRAO,
} from "../../../aresta_api/openapi/generated/ts/perfil.ts";
import {
  ContextoExecucaoAssincrona,
  InterfaceRelatorSentry,
  relatarErroSentry,
} from "../../../supabase/functions/compartilhado/relator_sentry.ts";

export interface MetadadosHttpR2 {
  contentType?: string;
  cacheControl?: string;
}

export interface OpcoesEscritaR2 {
  httpMetadata?: MetadadosHttpR2;
}

export interface OpcoesListagemR2 {
  prefix: string;
  cursor?: string;
}

export interface ObjetoListadoR2 {
  key: string;
  size: number;
}

export interface ResultadoListagemR2 {
  objects: ObjetoListadoR2[];
  truncated?: boolean;
  cursor?: string;
}

export interface BucketR2MidiaPerfil {
  put(
    chave: string,
    valor: Uint8Array,
    opcoes?: OpcoesEscritaR2,
  ): Promise<unknown>;
  list(opcoes: OpcoesListagemR2): Promise<ResultadoListagemR2>;
  delete(chaves: string | string[]): Promise<void>;
}

/**
 * Estado retornado pela consulta RLS em `public.perfis` para um JWT Bearer.
 */
export type ResultadoVerificacaoPerfilSupabase =
  | { status: "ativo"; autorIdPublico: string }
  | {
      status: "exclusao_agendada";
      autorIdPublico: string;
      exclusaoAgendadaEm: string;
    }
  | { status: "nao_autorizado" };

export interface VerificadorPerfilSupabase {
  verificarPerfilAutenticado(
    tokenBearer: string,
  ): Promise<ResultadoVerificacaoPerfilSupabase>;
}

export interface AmbienteMidiaPerfil {
  SERVING_BUCKET?: BucketR2MidiaPerfil;
  SUPABASE_URL?: string;
  SUPABASE_PUBLISHABLE_KEY?: string;
  ARESTA_ADMIN_MIDIA_TOKEN?: string;
  SENTRY_DSN?: string;
  relatorSentry?: InterfaceRelatorSentry;
  verificadorPerfil?: VerificadorPerfilSupabase;
  relogio?: () => Date;
}

const NOME_SERVICO_SENTRY_MIDIA = "cloudflare-app-links-midia-perfil";
const TAMANHO_MINIMO_TOKEN_ADMIN = 32;
const CHAVE_PUBLICA_SUPABASE_PADRAO =
  "sb_publishable_dHPpa5I1hOmKQ9RiNcaXWA_TP5edNam";

const CABECALHO_CACHE_AVATAR_IMUTAVEL =
  "public, max-age=31536000, s-maxage=31536000, immutable";

const [PREFIXO_ROTA_ADMIN_MIDIA, SUFIXO_ROTA_ADMIN_MIDIA] =
  ROTA_REMOVER_MIDIA_PERFIL_ADMIN.split("{autor_id_publico}");

export const cabecalhosCorsMidiaPerfil = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "X-Robots-Tag": "noindex, nofollow",
};

/**
 * Extrai o segmento bruto de `autor_id_publico` de uma rota admin
 * `/api/v1/admin/perfil/{autor_id_publico}/midia` sem validar ainda o formato,
 * permitindo que a autenticação administrativa execute antes da validação de entrada.
 */
function extrairSegmentoAutorIdRotaAdmin(caminho: string): string | null {
  if (
    !caminho.startsWith(PREFIXO_ROTA_ADMIN_MIDIA) ||
    !caminho.endsWith(SUFIXO_ROTA_ADMIN_MIDIA)
  ) {
    return null;
  }
  const segmento = caminho.slice(
    PREFIXO_ROTA_ADMIN_MIDIA.length,
    caminho.length - SUFIXO_ROTA_ADMIN_MIDIA.length,
  );
  if (!segmento || segmento.includes("/")) {
    return null;
  }
  return segmento;
}

/**
 * Indica se o `pathname` corresponde a uma rota de mídia de perfil (usuário ou admin).
 */
export function ehRotaMidiaPerfil(caminho: string): boolean {
  return (
    caminho === ROTA_ENVIAR_AVATAR_MIDIA_PERFIL ||
    caminho === ROTA_REMOVER_MIDIA_PERFIL ||
    caminho === ROTA_VERIFICAR_SAUDE_ADMIN_MIDIA_PERFIL ||
    extrairSegmentoAutorIdRotaAdmin(caminho) !== null
  );
}

/**
 * Consulta `public.perfis` no PostgREST repassando o JWT do usuário para que a
 * política de RLS (`auth.uid() = user_id`) devolva o `autor_id_publico` e o estado
 * de carência (`exclusao_agendada_em`) do titular autenticado.
 * Falhas `5xx` do Supabase são propagadas como exceção para resposta `502` + Sentry.
 */
export class VerificadorPerfilSupabaseHttp implements VerificadorPerfilSupabase {
  private readonly urlSupabase: string;
  private readonly chavePublica: string;

  constructor(
    urlSupabase: string = URL_SUPABASE_PADRAO,
    chavePublica: string = CHAVE_PUBLICA_SUPABASE_PADRAO,
  ) {
    this.urlSupabase = urlSupabase.trim().replace(/\/+$/, "");
    this.chavePublica = chavePublica.trim();
  }

  async verificarPerfilAutenticado(
    tokenBearer: string,
  ): Promise<ResultadoVerificacaoPerfilSupabase> {
    const uri =
      `${this.urlSupabase}${ROTA_CONSULTAR_PERFIS}?select=autor_id_publico,exclusao_agendada_em&limit=1`;
    const resposta = await fetch(uri, {
      method: "GET",
      headers: {
        apikey: this.chavePublica,
        Authorization: `Bearer ${tokenBearer}`,
        Accept: "application/json",
      },
    });
    if (resposta.status >= 500) {
      throw new Error(
        `Supabase PostgREST indisponível ao verificar perfil (HTTP ${resposta.status}).`,
      );
    }
    if (!resposta.ok) {
      return { status: "nao_autorizado" };
    }
    const corpo = (await resposta.json()) as Array<{
      autor_id_publico?: unknown;
      exclusao_agendada_em?: unknown;
    }>;
    if (!Array.isArray(corpo) || corpo.length === 0) {
      return { status: "nao_autorizado" };
    }
    const id = corpo[0]?.autor_id_publico;
    if (typeof id !== "string" || !validarAutorIdPublico(id)) {
      return { status: "nao_autorizado" };
    }
    const exclusaoEm = corpo[0]?.exclusao_agendada_em;
    if (typeof exclusaoEm === "string" && exclusaoEm.trim().length > 0) {
      return {
        status: "exclusao_agendada",
        autorIdPublico: id,
        exclusaoAgendadaEm: exclusaoEm,
      };
    }
    return { status: "ativo", autorIdPublico: id };
  }
}

function responderJsonMidia(
  corpo:
    | RespostaUploadMidiaPerfil
    | RespostaRemocaoMidiaPerfil
    | RespostaSaudeAdminMidiaPerfil
    | ErroMidiaPerfil,
  status: number,
  cabecalhosExtras?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: {
      ...cabecalhosCorsMidiaPerfil,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...cabecalhosExtras,
    },
  });
}

function extrairTokenBearer(req: Request): string {
  const cabecalho = req.headers.get("Authorization")?.trim() ?? "";
  if (!cabecalho.toLowerCase().startsWith("bearer ")) {
    return "";
  }
  return cabecalho.slice(7).trim();
}

/**
 * Compara dois segredos em tempo constante utilizando digests SHA-256 de 32 bytes
 * para eliminar vazamento por tamanho ou prefixo.
 */
async function compararSegredoSha256TempoConstante(
  recebido: string,
  esperado: string,
): Promise<boolean> {
  const encoder = new TextEncoder();
  const [hashRecebido, hashEsperado] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(recebido)),
    crypto.subtle.digest("SHA-256", encoder.encode(esperado)),
  ]);
  const bytesA = new Uint8Array(hashRecebido);
  const bytesB = new Uint8Array(hashEsperado);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  return diff === 0;
}

async function calcularSha256HexBytes(bytes: Uint8Array): Promise<string> {
  const copia = new Uint8Array(bytes.byteLength);
  copia.set(bytes);
  const resumo = await crypto.subtle.digest("SHA-256", copia);
  return Array.from(new Uint8Array(resumo))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function obterVerificadorPerfil(
  env: AmbienteMidiaPerfil,
): VerificadorPerfilSupabase {
  if (env.verificadorPerfil) {
    return env.verificadorPerfil;
  }
  return new VerificadorPerfilSupabaseHttp(
    env.SUPABASE_URL ?? URL_SUPABASE_PADRAO,
    env.SUPABASE_PUBLISHABLE_KEY ?? CHAVE_PUBLICA_SUPABASE_PADRAO,
  );
}

/**
 * Remove integralmente todos os objetos sob `perfil/{autor_id_publico}/` no R2,
 * percorrendo todas as páginas (`truncated`/`cursor`) até esvaziar o prefixo.
 */
async function removerTodosArquivosPerfilNoR2(
  bucket: BucketR2MidiaPerfil,
  autorIdPublico: string,
): Promise<number> {
  const prefixo = construirPrefixoR2MidiaPerfil(autorIdPublico);
  let cursor: string | undefined = undefined;
  let totalRemovidos = 0;

  while (true) {
    const listagem = await bucket.list(
      cursor === undefined ? { prefix: prefixo } : { prefix: prefixo, cursor },
    );
    const chaves = listagem.objects.map((o) => o.key);
    if (chaves.length > 0) {
      await bucket.delete(chaves);
      totalRemovidos += chaves.length;
    }
    if (!listagem.truncated) {
      break;
    }
    cursor = listagem.cursor;
  }

  return totalRemovidos;
}

async function processarRotaAdminMidiaPerfil(
  req: Request,
  caminho: string,
  autorIdBruto: string | null,
  env: AmbienteMidiaPerfil,
  ctx?: ContextoExecucaoAssincrona,
): Promise<Response> {
  const ehSaude = caminho === ROTA_VERIFICAR_SAUDE_ADMIN_MIDIA_PERFIL;
  if (ehSaude && req.method !== "GET") {
    return responderJsonMidia(
      {
        erro: "metodo_nao_permitido",
        mensagem: "Use GET para verificar saúde administrativa.",
      },
      405,
      { Allow: "GET, OPTIONS" },
    );
  }
  if (!ehSaude && req.method !== "DELETE") {
    return responderJsonMidia(
      {
        erro: "metodo_nao_permitido",
        mensagem: "Use DELETE para remover mídia administrativa de perfil.",
      },
      405,
      { Allow: "DELETE, OPTIONS" },
    );
  }

  const segredoAdmin = env.ARESTA_ADMIN_MIDIA_TOKEN?.trim() ?? "";
  if (segredoAdmin.length < TAMANHO_MINIMO_TOKEN_ADMIN) {
    await relatarErroSentry(
      new Error(
        "Segredo ARESTA_ADMIN_MIDIA_TOKEN ausente ou inferior a 32 caracteres no Worker R2.",
      ),
      {
        dsn: env.SENTRY_DSN,
        servico: NOME_SERVICO_SENTRY_MIDIA,
        requisicao: req,
        contextoExecucao: ctx,
      },
      env.relatorSentry,
    );
    return responderJsonMidia(
      {
        erro: "configuracao_admin_invalida",
        mensagem: "Configuração administrativa de mídia de perfil ausente ou inválida.",
      },
      500,
    );
  }

  const tokenBearer = extrairTokenBearer(req);
  if (!tokenBearer) {
    return responderJsonMidia(
      {
        erro: "nao_autorizado",
        mensagem: "Token Bearer administrativo ausente.",
      },
      401,
    );
  }

  const tokenValido = await compararSegredoSha256TempoConstante(
    tokenBearer,
    segredoAdmin,
  );
  if (!tokenValido) {
    return responderJsonMidia(
      {
        erro: "acesso_negado",
        mensagem: "Token administrativo inválido.",
      },
      403,
    );
  }

  if (!env.SERVING_BUCKET) {
    await relatarErroSentry(
      new Error("Binding SERVING_BUCKET ausente na rota administrativa de mídia de perfil."),
      {
        dsn: env.SENTRY_DSN,
        servico: NOME_SERVICO_SENTRY_MIDIA,
        requisicao: req,
        contextoExecucao: ctx,
      },
      env.relatorSentry,
    );
    return responderJsonMidia(
      {
        erro: "bucket_indisponivel",
        mensagem: "Binding de armazenamento R2 indisponível na rota administrativa.",
      },
      500,
    );
  }

  try {
    if (ehSaude) {
      await env.SERVING_BUCKET.list({ prefix: "__saude_admin_perfil__/" });
      const agora = (env.relogio ?? (() => new Date()))();
      return responderJsonMidia(
        {
          status: "ok",
          servico: NOME_SERVICO_SENTRY_MIDIA,
          verificado_em: agora.toISOString(),
        },
        200,
      );
    }

    if (!validarAutorIdPublico(autorIdBruto as string)) {
      return responderJsonMidia(
        {
          erro: "autor_id_invalido",
          mensagem: "Parâmetro autor_id_publico inválido (esperado NanoID de 14 caracteres).",
        },
        400,
      );
    }

    const autorIdValidado = autorIdBruto as string;
    const totalRemovidos = await removerTodosArquivosPerfilNoR2(
      env.SERVING_BUCKET,
      autorIdValidado,
    );
    return responderJsonMidia(
      {
        autor_id_publico: autorIdValidado,
        arquivos_removidos: totalRemovidos,
      },
      200,
    );
  } catch (erro: unknown) {
    await relatarErroSentry(
      erro,
      {
        dsn: env.SENTRY_DSN,
        servico: NOME_SERVICO_SENTRY_MIDIA,
        requisicao: req,
        contextoExecucao: ctx,
      },
      env.relatorSentry,
    );
    return responderJsonMidia(
      {
        erro: "falha_interna_midia",
        mensagem: "Falha ao processar operação administrativa de mídia de perfil no R2.",
      },
      502,
    );
  }
}

/**
 * Processa as rotas de mídia de perfil de usuário (`PUT /api/v1/perfil/midia/avatar.webp`
 * e `DELETE /api/v1/perfil/midia`) e administrativas (`DELETE /api/v1/admin/perfil/{id}/midia`
 * e `GET /api/v1/admin/perfil/saude`) no bucket R2 `aresta-serving` (`SERVING_BUCKET`).
 */
export async function processarRequisicaoMidiaPerfil(
  req: Request,
  env: AmbienteMidiaPerfil,
  ctx?: ContextoExecucaoAssincrona,
): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: cabecalhosCorsMidiaPerfil,
    });
  }

  const url = new URL(req.url);
  const caminho = url.pathname;

  const autorIdRotaAdmin = extrairSegmentoAutorIdRotaAdmin(caminho);
  if (
    caminho === ROTA_VERIFICAR_SAUDE_ADMIN_MIDIA_PERFIL ||
    autorIdRotaAdmin !== null
  ) {
    return processarRotaAdminMidiaPerfil(req, caminho, autorIdRotaAdmin, env, ctx);
  }

  if (caminho === ROTA_ENVIAR_AVATAR_MIDIA_PERFIL && req.method !== "PUT") {
    return responderJsonMidia(
      { erro: "metodo_nao_permitido", mensagem: "Use PUT para enviar avatar." },
      405,
      { Allow: "PUT, OPTIONS" },
    );
  }

  if (caminho === ROTA_REMOVER_MIDIA_PERFIL && req.method !== "DELETE") {
    return responderJsonMidia(
      { erro: "metodo_nao_permitido", mensagem: "Use DELETE para remover mídia." },
      405,
      { Allow: "DELETE, OPTIONS" },
    );
  }

  if (!env.SERVING_BUCKET) {
    return responderJsonMidia(
      {
        erro: "bucket_indisponivel",
        mensagem: "Armazenamento de mídia de perfil temporariamente indisponível.",
      },
      503,
    );
  }

  const tokenBearer = extrairTokenBearer(req);
  if (!tokenBearer) {
    return responderJsonMidia(
      {
        erro: "nao_autorizado",
        mensagem: "Token Bearer do Supabase ausente.",
      },
      401,
    );
  }

  try {
    const verificacao = await obterVerificadorPerfil(
      env,
    ).verificarPerfilAutenticado(tokenBearer);
    if (verificacao.status === "nao_autorizado") {
      return responderJsonMidia(
        {
          erro: "nao_autorizado",
          mensagem:
            "Sessão inválida ou perfil público ainda não inicializado em public.perfis.",
        },
        401,
      );
    }
    if (verificacao.status === "exclusao_agendada") {
      return responderJsonMidia(
        {
          erro: CODIGO_ERRO_CONTA_EXCLUSAO_AGENDADA,
          mensagem:
            "Conta agendada para exclusão não pode alterar ou remover mídia de perfil.",
        },
        403,
      );
    }
    const autorIdPublico = verificacao.autorIdPublico;

    if (caminho === ROTA_ENVIAR_AVATAR_MIDIA_PERFIL) {
      const contentLength = Number(req.headers.get("Content-Length") ?? "0");
      if (Number.isFinite(contentLength) && contentLength > LIMITE_BYTES_AVATAR_WEBP) {
        return responderJsonMidia(
          {
            erro: "arquivo_muito_grande",
            mensagem: "O avatar excede o limite máximo de 512 KB.",
          },
          413,
        );
      }

      const bytes = new Uint8Array(await req.arrayBuffer());
      if (bytes.byteLength === 0) {
        return responderJsonMidia(
          {
            erro: "payload_vazio",
            mensagem: "Nenhum byte de imagem recebido.",
          },
          400,
        );
      }
      if (bytes.byteLength > LIMITE_BYTES_AVATAR_WEBP) {
        return responderJsonMidia(
          {
            erro: "arquivo_muito_grande",
            mensagem: "O avatar excede o limite máximo de 512 KB.",
          },
          413,
        );
      }
      if (!validarAssinaturaWebp(bytes)) {
        return responderJsonMidia(
          {
            erro: "formato_invalido",
            mensagem: "O arquivo enviado deve estar no formato WebP válido (RIFF....WEBP).",
          },
          400,
        );
      }

      const sha256 = await calcularSha256HexBytes(bytes);
      const chaveR2 = construirChaveR2MidiaPerfil(autorIdPublico);
      await env.SERVING_BUCKET.put(chaveR2, bytes, {
        httpMetadata: {
          contentType: "image/webp",
          cacheControl: CABECALHO_CACHE_AVATAR_IMUTAVEL,
        },
      });
      const avatarUrl = construirUrlPublicaMidiaPerfil(
        autorIdPublico,
        sha256,
        undefined,
        URL_CDN_SERVING_PERFIL,
      );
      return responderJsonMidia(
        {
          autor_id_publico: autorIdPublico,
          avatar_url: avatarUrl,
          sha256,
          tamanho_bytes: bytes.byteLength,
        },
        200,
      );
    }

    const totalRemovidos = await removerTodosArquivosPerfilNoR2(
      env.SERVING_BUCKET,
      autorIdPublico,
    );
    return responderJsonMidia(
      {
        autor_id_publico: autorIdPublico,
        arquivos_removidos: totalRemovidos,
      },
      200,
    );
  } catch (erro: unknown) {
    await relatarErroSentry(
      erro,
      {
        dsn: env.SENTRY_DSN,
        servico: NOME_SERVICO_SENTRY_MIDIA,
        requisicao: req,
        contextoExecucao: ctx,
      },
      env.relatorSentry,
    );
    return responderJsonMidia(
      {
        erro: "falha_interna_midia",
        mensagem: "Falha ao processar operação de mídia de perfil no R2.",
      },
      502,
    );
  }
}
