// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  Croqui,
  decodificarCroqui,
} from "../../../aresta_api/proto/generated/ts/croqui.ts";
import {
  Indice,
  decodificarIndice,
} from "../../../aresta_api/proto/generated/ts/indice.ts";
import {
  PacoteTraducaoCroqui,
  decodificarPacoteTraducaoCroqui,
} from "../../../aresta_api/proto/generated/ts/traducao_croqui.ts";
import { idiomasBcp47Equivalentes } from "./i18n_vitrine.ts";

/** Interface mínima do cache programático do Cloudflare Workers (`ctx.cache`). */
export interface CacheWorkersPurga {
  purge(opcoes: { tags: string[] }): Promise<void>;
}

/** Resposta binária do proxy de miniaturas OpenGraph (`/og/<id_slug>.webp`). */
export interface RespostaThumbnailOg {
  status: number;
  corpo: BodyInit | null;
  contentType: string;
}

/** Totais pré-computados de um croqui extraídos de `v4/indice.binarypb`. */
export interface TotaisCroquiIndice {
  totalGrupos: number;
  totalSetores: number;
  totalEscaladas: number;
}

/** Snapshot compacto extraído de `v4/indice.binarypb` para sitemap e vitrine. */
export interface SnapshotIndiceServing {
  mapaLastmodPorCroquiUid: ReadonlyMap<string, string>;
  mapaChecksumThumbnailCurtoPorSlug: ReadonlyMap<string, string>;
  mapaTotaisPorCroquiUid: ReadonlyMap<string, TotaisCroquiIndice>;
  tetoEntradasSitemap: number | null;
}

/**
 * Constrói o snapshot compacto de `v4/indice.binarypb`, extraindo datas `<lastmod>`,
 * hashes curtos de miniaturas, totais pré-computados por croqui e o teto exato de
 * entradas do sitemap quando todos os croquis possuem `precomputados`.
 */
export function construirSnapshotIndice(
  indice: Indice | null
): SnapshotIndiceServing {
  const mapaLastmod = new Map<string, string>();
  const mapaThumbnails = new Map<string, string>();
  const mapaTotais = new Map<string, TotaisCroquiIndice>();
  let todosComPrecomputados = Boolean(indice && indice.croquis.length > 0);
  let somaEntradas = 1;

  if (indice) {
    for (const resumo of indice.croquis) {
      const uid = resumo.croqui_uid.trim();
      const segundos = resumo.timestamp_update?.seconds ?? 0;
      if (uid && segundos > 0) {
        mapaLastmod.set(
          uid,
          new Date(segundos * 1000).toISOString().slice(0, 10)
        );
      }

      const slug = resumo.id.trim();
      const curto = abreviarChecksumThumbnail(resumo.checksum_sha256_thumbnail);
      if (slug && curto) {
        mapaThumbnails.set(slug, curto);
      }

      if (uid && resumo.precomputados) {
        const totalGrupos = resumo.precomputados.total_grupos;
        const totalSetores = resumo.precomputados.total_setores;
        const totalEscaladas = resumo.precomputados.total_escaladas;
        mapaTotais.set(uid, {
          totalGrupos,
          totalSetores,
          totalEscaladas,
        });
        somaEntradas += 1 + totalGrupos + totalSetores + totalEscaladas;
      } else {
        todosComPrecomputados = false;
      }
    }
  }

  return {
    mapaLastmodPorCroquiUid: mapaLastmod,
    mapaChecksumThumbnailCurtoPorSlug: mapaThumbnails,
    mapaTotaisPorCroquiUid: mapaTotais,
    tetoEntradasSitemap: todosComPrecomputados ? somaEntradas : null,
  };
}

/** Pacote `Croqui` decodificado acompanhado do hash curto da thumbnail do pico. */
export interface ResultadoPacoteCroquiServing {
  croqui: Croqui | null;
  checksumThumbnailCurto: string | null;
}

/**
 * Contrato de leitura dos artefatos públicos em `https://serving.arestaclimb.com/v4`
 * compartilhando cache busting `?v=<sha256>` na CDN da Cloudflare com o `aresta_app`.
 */
export interface ClienteServingCdn {
  obterSnapshotIndice(): Promise<SnapshotIndiceServing>;
  obterPacoteCroqui(idSlug: string): Promise<ResultadoPacoteCroquiServing>;
  obterPacoteTraducaoCroqui(
    idSlug: string,
    locale: string,
    checksumSha256: string,
    croquiUidEsperado?: string
  ): Promise<PacoteTraducaoCroqui>;
  obterThumbnail(idSlug: string, metodo: string): Promise<RespostaThumbnailOg>;
}

/**
 * Valida invariantes pós-decodificação de `PacoteTraducaoCroqui` (Fail-Fast):
 * rejeita payload vazio, idioma divergente do solicitado ou `croqui_uid` incompatível.
 */
export function validarPacoteTraducaoDecodificado(
  bytes: Uint8Array,
  localeSolicitado: string,
  croquiUidEsperado?: string
): PacoteTraducaoCroqui {
  if (bytes.byteLength === 0) {
    throw new Error(
      `Pacote de tradução ${localeSolicitado} vazio (0 bytes) retornado pela CDN`
    );
  }
  const pacote = decodificarPacoteTraducaoCroqui(bytes);
  const idiomaPacote = pacote.idioma.trim();
  if (!idiomaPacote || !idiomasBcp47Equivalentes(idiomaPacote, localeSolicitado)) {
    throw new Error(
      `Pacote de tradução inválido: idioma '${idiomaPacote || "(vazio)"}' diverge do solicitado '${localeSolicitado}'`
    );
  }
  const uidEsperado = croquiUidEsperado?.trim() ?? "";
  if (uidEsperado && pacote.croqui_uid.trim() !== uidEsperado) {
    throw new Error(
      `Pacote de tradução inválido: croqui_uid '${pacote.croqui_uid.trim() || "(vazio)"}' diverge do esperado '${uidEsperado}'`
    );
  }
  return pacote;
}

export const URL_BASE_SERVING_CDN_V4 = "https://serving.arestaclimb.com/v4";
const TTL_CDN_SETE_DIAS_SEGUNDOS = 604800;
const TTL_CDN_UM_ANO_IMUTAVEL_SEGUNDOS = 31536000;

/** Abrevia um hash SHA-256 hexadecimal para 12 caracteres (48 bits) para cache busting em `og:image`. */
export function abreviarChecksumThumbnail(checksum: string): string | null {
  const limpo = checksum.trim();
  return limpo ? limpo.slice(0, 12) : null;
}

const TIMEOUT_HTTP_SERVING_CDN_MS = 10_000;

function criarOpcoesFetchCdn(
  metodo: string,
  cacheTtl: number
): RequestInit {
  return {
    method: metodo,
    signal: AbortSignal.timeout(TIMEOUT_HTTP_SERVING_CDN_MS),
    ...({
      cf: {
        cacheTtl,
        cacheEverything: true,
      },
    } as RequestInit),
  };
}

/**
 * Implementação HTTP de borda que consome `serving.arestaclimb.com/v4` com `cf.cacheEverything`,
 * utilizando `indice.binarypb` (já purgado pelo `update_serving.py`) para construir exatamente
 * as mesmas URLs imutáveis `?v=<sha256>` consumidas pelo `aresta_app`.
 */
export class ClienteServingCdnHttp implements ClienteServingCdn {
  constructor(private readonly fetchFn: typeof fetch = globalThis.fetch) {}

  private executarFetch(
    url: string,
    opcoes: RequestInit
  ): Promise<Response> {
    return this.fetchFn.call(globalThis, url, opcoes);
  }

  private async carregarIndice(): Promise<Indice | null> {
    const url = `${URL_BASE_SERVING_CDN_V4}/indice.binarypb`;
    const resposta = await this.executarFetch(
      url,
      criarOpcoesFetchCdn("GET", TTL_CDN_SETE_DIAS_SEGUNDOS)
    );
    if (resposta.status === 404) {
      return null;
    }
    if (!resposta.ok) {
      throw new Error(
        `Falha HTTP ${resposta.status} ao buscar indice.binarypb na CDN`
      );
    }
    return decodificarIndice(new Uint8Array(await resposta.arrayBuffer()));
  }

  async obterSnapshotIndice(): Promise<SnapshotIndiceServing> {
    const indice = await this.carregarIndice();
    return construirSnapshotIndice(indice);
  }

  async obterPacoteCroqui(
    idSlug: string
  ): Promise<ResultadoPacoteCroquiServing> {
    const slugLimpo = idSlug.trim();
    if (!slugLimpo) {
      return { croqui: null, checksumThumbnailCurto: null };
    }

    const indice = await this.carregarIndice();
    const resumo = indice?.croquis.find((c) => c.id.trim() === slugLimpo);
    const checksumThumbnailCurto = resumo
      ? abreviarChecksumThumbnail(resumo.checksum_sha256_thumbnail)
      : null;

    const caminhoRelativo =
      resumo?.caminho_relativo.trim() || `${slugLimpo}/compilado.binarypb`;
    const checksumCroqui = resumo?.checksum_sha256_croqui.trim() || "";
    const sufixoVersao = checksumCroqui
      ? `?v=${encodeURIComponent(checksumCroqui)}`
      : "";
    const ttlCdn = checksumCroqui
      ? TTL_CDN_UM_ANO_IMUTAVEL_SEGUNDOS
      : TTL_CDN_SETE_DIAS_SEGUNDOS;

    const url = `${URL_BASE_SERVING_CDN_V4}/${caminhoRelativo}${sufixoVersao}`;
    const resposta = await this.executarFetch(url, criarOpcoesFetchCdn("GET", ttlCdn));
    if (resposta.status === 404) {
      return { croqui: null, checksumThumbnailCurto };
    }
    if (!resposta.ok) {
      throw new Error(
        `Falha HTTP ${resposta.status} ao buscar compilado.binarypb de ${slugLimpo} na CDN`
      );
    }

    return {
      croqui: decodificarCroqui(new Uint8Array(await resposta.arrayBuffer())),
      checksumThumbnailCurto,
    };
  }

  async obterPacoteTraducaoCroqui(
    idSlug: string,
    locale: string,
    checksumSha256: string,
    croquiUidEsperado?: string
  ): Promise<PacoteTraducaoCroqui> {
    const slugLimpo = idSlug.trim();
    const localeLimpo = locale.trim();
    const checksumLimpo = checksumSha256.trim();
    if (!slugLimpo || !localeLimpo || !checksumLimpo) {
      throw new Error(
        "Parâmetros inválidos ao buscar pacote de tradução de croqui na CDN"
      );
    }

    const url = `${URL_BASE_SERVING_CDN_V4}/${encodeURIComponent(slugLimpo)}/traducoes/${encodeURIComponent(localeLimpo)}.binarypb?v=${encodeURIComponent(checksumLimpo)}`;
    const resposta = await this.executarFetch(
      url,
      criarOpcoesFetchCdn("GET", TTL_CDN_UM_ANO_IMUTAVEL_SEGUNDOS)
    );
    if (!resposta.ok) {
      throw new Error(
        `Falha HTTP ${resposta.status} ao buscar traducoes/${localeLimpo}.binarypb de ${slugLimpo} na CDN`
      );
    }

    const bytes = new Uint8Array(await resposta.arrayBuffer());
    return validarPacoteTraducaoDecodificado(bytes, localeLimpo, croquiUidEsperado);
  }

  async obterThumbnail(
    idSlug: string,
    metodo: string
  ): Promise<RespostaThumbnailOg> {
    const indice = await this.carregarIndice();
    const resumo = indice?.croquis.find((c) => c.id.trim() === idSlug);
    const checksumThumb = resumo?.checksum_sha256_thumbnail.trim() || "";
    const sufixoVersao = checksumThumb
      ? `?v=${encodeURIComponent(checksumThumb)}`
      : "";
    const ttlCdn = checksumThumb
      ? TTL_CDN_UM_ANO_IMUTAVEL_SEGUNDOS
      : TTL_CDN_SETE_DIAS_SEGUNDOS;

    const url = `${URL_BASE_SERVING_CDN_V4}/thumbnails/${encodeURIComponent(idSlug)}.webp${sufixoVersao}`;
    const resposta = await this.executarFetch(url, criarOpcoesFetchCdn(metodo, ttlCdn));

    return {
      status: resposta.status,
      corpo: metodo === "HEAD" ? null : resposta.body,
      contentType: resposta.headers.get("Content-Type") || "image/webp",
    };
  }
}
