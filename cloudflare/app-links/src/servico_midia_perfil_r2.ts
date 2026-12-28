// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  CODIGO_ERRO_CONTA_EXCLUSAO_AGENDADA,
  LIMITE_BYTES_AVATAR_WEBP,
  URL_CDN_MIDIA_PERFIL,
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
  RespostaRemocaoMidiaPerfil,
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
  PERFIL_BUCKET?: BucketR2MidiaPerfil;
  SUPABASE_URL?: string;
  SUPABASE_PUBLISHABLE_KEY?: string;
  SENTRY_DSN?: string;
  relatorSentry?: InterfaceRelatorSentry;
  verificadorPerfil?: VerificadorPerfilSupabase;
}

const NOME_SERVICO_SENTRY_MIDIA = "cloudflare-app-links-midia-perfil";
const CHAVE_PUBLICA_SUPABASE_PADRAO =
  "sb_publishable_dHPpa5I1hOmKQ9RiNcaXWA_TP5edNam";

const CABECALHO_CACHE_AVATAR_IMUTAVEL =
  "public, max-age=31536000, s-maxage=31536000, immutable";

export const cabecalhosCorsMidiaPerfil = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "X-Robots-Tag": "noindex, nofollow",
};

/**
 * Indica se o `pathname` corresponde a uma rota de mídia de perfil autenticada do titular.
 */
export function ehRotaMidiaPerfil(caminho: string): boolean {
  return (
    caminho === ROTA_ENVIAR_AVATAR_MIDIA_PERFIL ||
    caminho === ROTA_REMOVER_MIDIA_PERFIL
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
    private readonly fetchFn: typeof fetch = globalThis.fetch,
  ) {
    this.urlSupabase = urlSupabase.trim().replace(/\/+$/, "");
    this.chavePublica = chavePublica.trim();
  }

  async verificarPerfilAutenticado(
    tokenBearer: string,
  ): Promise<ResultadoVerificacaoPerfilSupabase> {
    const uri =
      `${this.urlSupabase}${ROTA_CONSULTAR_PERFIS}?select=autor_id_publico,exclusao_agendada_em&limit=1`;
    const resposta = await this.fetchFn(uri, {
      method: "GET",
      signal: AbortSignal.timeout(10_000),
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
 * Remove integralmente todos os objetos sob `{autor_id_publico}/` no bucket R2 `aresta-perfil`,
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

/**
 * Processa as rotas de mídia de perfil do titular autenticado
 * (`PUT /api/v1/perfil/midia/avatar.webp` e `DELETE /api/v1/perfil/midia`)
 * no bucket R2 dedicado `aresta-perfil` (`PERFIL_BUCKET`).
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

  if (!env.PERFIL_BUCKET) {
    await relatarErroSentry(
      new Error("Binding PERFIL_BUCKET ausente no Cloudflare Worker app-links."),
      {
        dsn: env.SENTRY_DSN,
        servico: NOME_SERVICO_SENTRY_MIDIA,
        requisicao: req,
        contextoExecucao: ctx,
        nivel: "fatal",
        tags: { etapa: "binding_r2_ausente" },
      },
      env.relatorSentry,
    );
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
      await env.PERFIL_BUCKET.put(chaveR2, bytes, {
        httpMetadata: {
          contentType: "image/webp",
          cacheControl: CABECALHO_CACHE_AVATAR_IMUTAVEL,
        },
      });
      const avatarUrl = construirUrlPublicaMidiaPerfil(
        autorIdPublico,
        sha256,
        undefined,
        URL_CDN_MIDIA_PERFIL,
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
      env.PERFIL_BUCKET,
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
