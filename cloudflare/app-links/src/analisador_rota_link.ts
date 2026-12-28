// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { MetadadosRotaLink } from "../../../aresta_api/openapi/generated/ts/app_links.ts";
import { IdiomaOficialAresta } from "../../../aresta_api/openapi/generated/ts/idiomas_oficiais.ts";
import {
  extrairPrefixoIdiomaVitrine,
  normalizarIdiomaOficialVitrine,
} from "./i18n_vitrine.ts";

/**
 * Expressão regular para validar UIDs canônicos do Aresta (14 caracteres alfanuméricos).
 * Evita consultas desnecessárias ao Cloudflare D1 para caminhos arbitrários ou bots.
 */
const REGEX_UID_CANONICO = /^[A-Za-z0-9]{14}$/;

/**
 * Expressão regular para validar rotas de miniatura OpenGraph (`/og/<id_slug>.webp`),
 * aceitando exclusivamente identificadores em snake_case minúsculo alfanumérico.
 */
const REGEX_ROTA_THUMBNAIL_OG = /^\/og\/([a-z0-9_]+)\.webp$/;

/**
 * Resultado da análise de uma rota de entidade da vitrine `/croquis/<uid>[/<slug>]`
 * ou `/<lang>/croquis/<uid>[/<slug>]`.
 */
export interface RotaVitrineAnalisada {
  idioma: IdiomaOficialAresta;
  metadados: MetadadosRotaLink;
  slugInformado: string | null;
}

/** Resultado da análise de uma rota de sub-sitemap `/croquis/sitemap-<lang>[-p<N>].xml`. */
export interface RotaSubsitemapVitrineAnalisada {
  idioma: IdiomaOficialAresta;
  pagina: number;
}

/**
 * Analisa uma rota de sub-sitemap `/croquis/sitemap-<lang>.xml` ou `/croquis/sitemap-<lang>-p<N>.xml` (`N >= 2`),
 * rejeitando idiomas fora do catálogo oficial e páginas redundantes/inválidas (`p0`, `p1`).
 */
export function analisarRotaSubsitemapVitrine(
  caminho: string
): RotaSubsitemapVitrineAnalisada | null {
  const match = caminho.match(/^\/croquis\/sitemap-([a-z]{2})(?:-p([1-9]\d*))?\.xml$/);
  if (!match) {
    return null;
  }
  const idioma = normalizarIdiomaOficialVitrine(match[1]);
  if (!idioma || idioma !== match[1]) {
    return null;
  }
  if (match[2] !== undefined) {
    const pagina = Number.parseInt(match[2], 10);
    if (pagina < 2) {
      return null;
    }
    return { idioma, pagina };
  }
  return { idioma, pagina: 1 };
}

/**
 * Extrai o `id_slug` do croqui a partir de um caminho `/og/<id_slug>.webp`.
 * Retorna `null` se o caminho não corresponder ao formato esperado.
 */
export function extrairSlugThumbnailOg(caminho: string): string | null {
  const correspondencia = caminho.match(REGEX_ROTA_THUMBNAIL_OG);
  return correspondencia ? correspondencia[1] : null;
}

interface ConfiguracaoPrefixo {
  abrir_mapa: boolean;
  origem_link: "compartilhamento" | "qrcode" | null;
  utm_source_padrao: string | null;
  utm_medium_padrao: string | null;
}

const PREFIXOS_SUPORTADOS: Record<string, ConfiguracaoPrefixo> = {
  m: {
    abrir_mapa: true,
    origem_link: null,
    utm_source_padrao: null,
    utm_medium_padrao: null,
  },
  s: {
    abrir_mapa: false,
    origem_link: "compartilhamento",
    utm_source_padrao: "compartilhamento",
    utm_medium_padrao: "social",
  },
  sm: {
    abrir_mapa: true,
    origem_link: "compartilhamento",
    utm_source_padrao: "compartilhamento",
    utm_medium_padrao: "social",
  },
  ms: {
    abrir_mapa: true,
    origem_link: "compartilhamento",
    utm_source_padrao: "compartilhamento",
    utm_medium_padrao: "social",
  },
  q: {
    abrir_mapa: false,
    origem_link: "qrcode",
    utm_source_padrao: "placa_rocha",
    utm_medium_padrao: "qrcode",
  },
  qm: {
    abrir_mapa: true,
    origem_link: "qrcode",
    utm_source_padrao: "placa_rocha",
    utm_medium_padrao: "qrcode",
  },
  mq: {
    abrir_mapa: true,
    origem_link: "qrcode",
    utm_source_padrao: "placa_rocha",
    utm_medium_padrao: "qrcode",
  },
};

/**
 * Mapeamento estático imutável das 8 placas físicas legadas existentes em Igarapé
 * (`https://app.arestaclimb.com/br_mg_igarape_pedra_grande/...`) para seus respectivos UIDs.
 */
const MAPA_ROTAS_LEGADAS_PLACAS_IGARAPE: Record<string, string> = {
  "br_mg_igarape_pedra_grande/bloco_democracia": "sQ7YgEG6ONsPXt",
  "br_mg_igarape_pedra_grande/bloco_viva_o_climb": "xNOT4evG3tUx7A",
  "br_mg_igarape_pedra_grande/grupo_sherpa": "cqT5nqQ4pvPub7",
  "br_mg_igarape_pedra_grande/setor_estacionamento": "hv7YWgTBQGyWOX",
  "br_mg_igarape_pedra_grande/setor_familia_i": "ZTPu3KeCXIJisV",
  "br_mg_igarape_pedra_grande/setor_familia_ii": "4GJDAcwWEJb4Ca",
  "br_mg_igarape_pedra_grande/bloco_fugitivos_i": "7TPrkAyBIkfebu",
  "br_mg_igarape_pedra_grande/bloco_fugitivos_ii": "jPzv6byW0dO0Gj",
};

/**
 * Analisa uma URL de App Link curto (`https://aresta.cc/...`) ou rota legada das 8 placas
 * físicas de Igarapé (`https://app.arestaclimb.com/br_mg_igarape_pedra_grande/...`) e extrai
 * o UID da entidade, o prefixo de contexto (`m`, `s`, `sm`, `ms`, `q`, `qm`, `mq`), a flag
 * de abertura no mapa e os parâmetros UTM.
 */
export function analisarRotaLink(url: URL): MetadadosRotaLink | null {
  const segmentos = url.pathname
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  let prefixo: string | null = null;
  let uid: string;
  let configPrefixo: ConfiguracaoPrefixo = {
    abrir_mapa: false,
    origem_link: null,
    utm_source_padrao: null,
    utm_medium_padrao: null,
  };

  if (segmentos.length === 1) {
    uid = segmentos[0];
  } else if (segmentos.length === 2) {
    const candidatoPrefixo = segmentos[0];
    const configEncontrada = PREFIXOS_SUPORTADOS[candidatoPrefixo];
    if (configEncontrada) {
      prefixo = candidatoPrefixo;
      configPrefixo = configEncontrada;
      uid = segmentos[1];
    } else {
      const chaveLegada = `${segmentos[0].toLowerCase()}/${segmentos[1].toLowerCase()}`;
      const uidPlacaLegada = MAPA_ROTAS_LEGADAS_PLACAS_IGARAPE[chaveLegada];
      if (!uidPlacaLegada) {
        return null;
      }
      configPrefixo = PREFIXOS_SUPORTADOS.q;
      uid = uidPlacaLegada;
    }
  } else {
    return null;
  }

  if (!REGEX_UID_CANONICO.test(uid)) {
    return null;
  }

  const utmSourceQuery = url.searchParams.get("utm_source")?.trim() || null;
  const utmMediumQuery = url.searchParams.get("utm_medium")?.trim() || null;

  return {
    uid,
    prefixo,
    abrir_mapa: configPrefixo.abrir_mapa,
    origem_link: configPrefixo.origem_link,
    utm_source: utmSourceQuery ?? configPrefixo.utm_source_padrao,
    utm_medium: utmMediumQuery ?? configPrefixo.utm_medium_padrao,
  };
}

/**
 * Analisa uma rota da vitrine canônica `/croquis/<uid>[/<slug>]` ou `/<lang>/croquis/<uid>[/<slug>]`,
 * extraindo o idioma da URL, o UID de 14 caracteres, o slug opcional e os CGI args (`mapa`, `utm_*`).
 */
export function analisarRotaVitrineEntidade(
  url: URL
): RotaVitrineAnalisada | null {
  const prefixo = extrairPrefixoIdiomaVitrine(url.pathname);
  if (!prefixo) {
    return null;
  }

  const segmentos = prefixo.caminhoBase
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  if (
    segmentos[0] !== "croquis" ||
    segmentos.length < 2 ||
    segmentos.length > 3
  ) {
    return null;
  }

  const uid = segmentos[1];
  if (!REGEX_UID_CANONICO.test(uid)) {
    return null;
  }

  const slugInformado = segmentos.length === 3 ? segmentos[2] : null;
  const mapaQuery = url.searchParams.get("mapa")?.trim().toLowerCase() ?? "";
  const abrirMapa = mapaQuery === "1" || mapaQuery === "true";
  const utmSource = url.searchParams.get("utm_source")?.trim() || null;
  const utmMedium = url.searchParams.get("utm_medium")?.trim() || null;

  let origemLink: "compartilhamento" | "qrcode" | null = null;
  if (utmSource === "compartilhamento") {
    origemLink = "compartilhamento";
  } else if (utmSource === "placa_rocha" || utmMedium === "qrcode") {
    origemLink = "qrcode";
  }

  return {
    idioma: prefixo.idioma,
    slugInformado,
    metadados: {
      uid,
      prefixo: null,
      abrir_mapa: abrirMapa,
      origem_link: origemLink,
      utm_source: utmSource,
      utm_medium: utmMedium,
    },
  };
}
