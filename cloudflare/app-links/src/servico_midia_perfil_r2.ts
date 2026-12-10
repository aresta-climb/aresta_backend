// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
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

export interface ObjetoListadoR2 {
  key: string;
  size: number;
}

export interface ResultadoListagemR2 {
  objects: ObjetoListadoR2[];
}

export interface BucketR2MidiaPerfil {
  put(
    chave: string,
    valor: Uint8Array,
    opcoes?: OpcoesEscritaR2,
  ): Promise<unknown>;
  list(opcoes: { prefix: string }): Promise<ResultadoListagemR2>;
  delete(chaves: string | string[]): Promise<void>;
}

export interface VerificadorPerfilSupabase {
  resolverAutorIdPublicoAutenticado(tokenBearer: string): Promise<string | null>;
}

export interface AmbienteMidiaPerfil {
  SERVING_BUCKET?: BucketR2MidiaPerfil;
  SUPABASE_URL?: string;
  SUPABASE_PUBLISHABLE_KEY?: string;
  SENTRY_DSN?: string;
  relatorSentry?: InterfaceRelatorSentry;
  verificadorPerfil?: VerificadorPerfilSupabase;
}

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
 * Consulta `public.perfis` no PostgREST repassando o JWT do usuário para que a
 * política de RLS (`auth.uid() = user_id`) devolva apenas o `autor_id_publico`
 * pertencente ao titular autenticado, sem necessidade de `service_role`.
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

  async resolverAutorIdPublicoAutenticado(
    tokenBearer: string,
  ): Promise<string | null> {
    const uri = `${this.urlSupabase}${ROTA_CONSULTAR_PERFIS}?select=autor_id_publico&limit=1`;
    const resposta = await fetch(uri, {
      method: "GET",
      headers: {
        apikey: this.chavePublica,
        Authorization: `Bearer ${tokenBearer}`,
        Accept: "application/json",
      },
    });
    if (!resposta.ok) {
      return null;
    }
    const corpo = (await resposta.json()) as Array<{
      autor_id_publico?: unknown;
    }>;
    if (!Array.isArray(corpo) || corpo.length === 0) {
      return null;
    }
    const id = corpo[0]?.autor_id_publico;
    if (typeof id !== "string" || !validarAutorIdPublico(id)) {
      return null;
    }
    return id;
  }
}

function responderJsonMidia(
  corpo: RespostaUploadMidiaPerfil | RespostaRemocaoMidiaPerfil | ErroMidiaPerfil,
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
 * Processa `PUT /api/v1/perfil/midia/avatar.webp` e `DELETE /api/v1/perfil/midia`
 * gravando e limpando diretamente no bucket R2 `aresta-serving` (`SERVING_BUCKET`).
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
    const autorIdPublico = await obterVerificadorPerfil(
      env,
    ).resolverAutorIdPublicoAutenticado(tokenBearer);
    if (!autorIdPublico) {
      return responderJsonMidia(
        {
          erro: "nao_autorizado",
          mensagem:
            "Sessão inválida ou perfil público ainda não inicializado em public.perfis.",
        },
        401,
      );
    }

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

    const prefixo = construirPrefixoR2MidiaPerfil(autorIdPublico);
    const listagem = await env.SERVING_BUCKET.list({ prefix: prefixo });
    const chaves = listagem.objects.map((o) => o.key);
    if (chaves.length > 0) {
      await env.SERVING_BUCKET.delete(chaves);
    }
    return responderJsonMidia(
      {
        autor_id_publico: autorIdPublico,
        arquivos_removidos: chaves.length,
      },
      200,
    );
  } catch (erro: unknown) {
    await relatarErroSentry(
      erro,
      {
        dsn: env.SENTRY_DSN,
        servico: "cloudflare-app-links-midia-perfil",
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
