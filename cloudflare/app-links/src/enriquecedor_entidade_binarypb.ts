// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  Croqui,
  Escalada,
  GrauArtificial_GrauArtificial,
  GrauBoulder_GrauBoulder,
  GrauDuracao_GrauDuracao,
  GrauExposicao_GrauExposicao,
  GrauVia_GrauVia,
  Grupo,
  Pico,
  SecaoPaginas,
  Setor,
  TipoParede_TipoParede,
  ViaMultiplasEnfiadas_TipoViaMultiplasEnfiadas,
} from "../../../aresta_api/proto/generated/ts/croqui.ts";
import {
  OrigemTraducaoPacote_Enum,
  PacoteTraducaoCroqui,
} from "../../../aresta_api/proto/generated/ts/traducao_croqui.ts";
import { IdiomaOficialAresta } from "../../../aresta_api/openapi/generated/ts/idiomas_oficiais.ts";
import {
  ResumoEntidadeLink,
  SubentidadeVitrine,
} from "../../../aresta_api/openapi/generated/ts/app_links.ts";
import {
  BannerMapaThumbnailVitrine,
  ContextoExtracaoPreviaEscalada,
  extrairBannerMapaThumbnailGrupo,
  extrairBannerMapaThumbnailPico,
  extrairBannerMapaThumbnailSetor,
  extrairPreviaMapaEscaladaVitrine,
  PreviaMapaEscaladaVitrine,
} from "./extrator_previa_mapa_vitrine.ts";
import {
  idiomasBcp47Equivalentes,
  inferirDirecaoTagBcp47,
  obterDicionarioVitrine,
  obterMetadadosIdiomaVitrine,
  sanitizarTagBcp47Vitrine,
} from "./i18n_vitrine.ts";

export interface EquivalenciaGrauVia {
  br: string;
  fr: string | null;
  yds: string | null;
}

export interface ItemEstatisticaModalidade {
  rotulo: string;
  quantidade: number;
}

export interface LogisticaSetorVitrine {
  sinalDeCelular: boolean;
  amigavelACriancas: boolean;
  amigavelABebes: boolean;
}

export interface PatrocinadorVitrine {
  nome: string;
  mensagem: string | null;
  urlLink: string | null;
}

export interface InstitucionalPicoVitrine {
  creditos: string[];
  nomeAssociacao: string | null;
  urlFiliacaoAssociacao: string | null;
  patrocinadores: PatrocinadorVitrine[];
}

export interface FichaTecnicaEscaladaVitrine {
  destaque: boolean;
  equivalenciaGrau: EquivalenciaGrauVia | null;
  grauBoulder: string | null;
  grauArtificial: string | null;
  exposicao: string | null;
  duracao: string | null;
  tipoParede: string | null;
  extensaoMetros: number | null;
  alturaMetros: number | null;
  numeroEnfiadas: number | null;
  comprimentoMaiorEnfiadaMetros: number | null;
  estiloProtecaoMultiplas: string | null;
  protecoesIntermediarias: number | null;
  protecoesParada: number | null;
  tipoAncoragem: string | null;
  equipamentoMovel: string | null;
  conquistadores: string[];
  dataAbertura: string | null;
  dataManutencao: string | null;
}

export interface SecaoMarkdownExtraVitrine {
  titulo: string;
  subtitulo?: string | null;
  html: string;
  emIdiomaOriginal?: boolean;
  tituloEmIdiomaOriginal?: boolean;
  subtituloEmIdiomaOriginal?: boolean;
}

/** Estado de transparência editorial da tradução dos textos exibidos na página da entidade. */
export interface TransparenciaTraducaoVitrine {
  status: "nenhum" | "ia" | "desatualizada" | "original_fallback";
  idiomaOriginal: string;
  dirConteudoOriginal: "rtl" | "ltr";
}

/** Resultado da consulta prévia de disponibilidade de pacote de tradução em `Croqui`. */
export type LocalizacaoTraducaoCroqui =
  | { status: "mesmo_idioma"; idiomaOriginal: string }
  | { status: "ausente"; idiomaOriginal: string }
  | { status: "inconsistente"; locale: string; idiomaOriginal: string }
  | {
      status: "disponivel";
      locale: string;
      checksumSha256: string;
      idiomaOriginal: string;
    };

/** Opções de localização e sobreposição de tradução para `extrairDetalhesEntidadeBinaryPb`. */
export interface OpcoesExtracaoDetalhesVitrine {
  idioma?: IdiomaOficialAresta;
  pacoteTraducao?: PacoteTraducaoCroqui | null;
}

export interface DetalhesEntidadeVitrine {
  descricoesHtml: string[];
  descricoesEmIdiomaOriginal?: boolean[];
  secoesExtras: SecaoMarkdownExtraVitrine[];
  textoResumoPlano: string | null;
  estatisticasModalidades: ItemEstatisticaModalidade[];
  logisticaSetor?: LogisticaSetorVitrine;
  institucionalPico?: InstitucionalPicoVitrine;
  fichaTecnicaEscalada?: FichaTecnicaEscaladaVitrine;
  previaMapaEscalada?: PreviaMapaEscaladaVitrine;
  bannerMapaThumbnail?: BannerMapaThumbnailVitrine;
  viasIrmasSetor: SubentidadeVitrine[];
  transparenciaTraducao?: TransparenciaTraducaoVitrine;
}

const GRAUS_VIA_INTEIROS: ReadonlyArray<[number, string, string | null, string | null]> = [
  [GrauVia_GrauVia.PROJETO, "Projeto", null, null],
  [GrauVia_GrauVia.BR_1, "1", null, null],
  [GrauVia_GrauVia.BR_1SUP, "1sup", "1", "5.0"],
  [GrauVia_GrauVia.BR_2, "2", "2a", "5.2"],
  [GrauVia_GrauVia.BR_2SUP, "2sup", "2c", "5.3"],
  [GrauVia_GrauVia.BR_3, "3", "3b", "5.5"],
  [GrauVia_GrauVia.BR_3SUP, "3sup", "4a", "5.6"],
  [GrauVia_GrauVia.BR_4, "4", "4b+", "5.7"],
  [GrauVia_GrauVia.BR_4SUP, "4sup", "5a+", "5.9"],
  [GrauVia_GrauVia.BR_5, "5", "5c", "5.10a"],
  [GrauVia_GrauVia.BR_5SUP, "5sup", "6a+", "5.10b"],
  [GrauVia_GrauVia.BR_6, "6", "6b", "5.10c"],
  [GrauVia_GrauVia.BR_6SUP, "6sup", "6b+", "5.10d"],
  [GrauVia_GrauVia.BR_7A, "7a", "6c", "5.11a"],
  [GrauVia_GrauVia.BR_7B, "7b", "6c+", "5.11c"],
  [GrauVia_GrauVia.BR_7C, "7c", "7a", "5.11d"],
  [GrauVia_GrauVia.BR_8A, "8a", "7a+", "5.12a"],
  [GrauVia_GrauVia.BR_8B, "8b", "7b", "5.12b"],
  [GrauVia_GrauVia.BR_8C, "8c", "7b+", "5.12c"],
  [GrauVia_GrauVia.BR_9A, "9a", "7c", "5.12d"],
  [GrauVia_GrauVia.BR_9B, "9b", "7c+", "5.13a"],
  [GrauVia_GrauVia.BR_9C, "9c", "8a", "5.13b"],
  [GrauVia_GrauVia.BR_10A, "10a", "8a+", "5.13c"],
  [GrauVia_GrauVia.BR_10B, "10b", "8b", "5.13d"],
  [GrauVia_GrauVia.BR_10C, "10c", "8b+", "5.14a"],
  [GrauVia_GrauVia.BR_11A, "11a", "8c", "5.14b"],
  [GrauVia_GrauVia.BR_11B, "11b", "8c+", "5.14c"],
  [GrauVia_GrauVia.BR_11C, "11c", "9a", "5.14d"],
  [GrauVia_GrauVia.BR_12A, "12a", "9a+", "5.15a"],
  [GrauVia_GrauVia.BR_12B, "12b", "9b", "5.15b"],
  [GrauVia_GrauVia.BR_12C, "12c", "9b+", "5.15c"],
  [GrauVia_GrauVia.BR_13A, "13a", "9c", "5.15d"],
];

const GRAUS_VIA_BARRA: ReadonlyArray<[number, number, number]> = [
  [GrauVia_GrauVia.BR_1_BARRA_1SUP, GrauVia_GrauVia.BR_1, GrauVia_GrauVia.BR_1SUP],
  [GrauVia_GrauVia.BR_1SUP_BARRA_2, GrauVia_GrauVia.BR_1SUP, GrauVia_GrauVia.BR_2],
  [GrauVia_GrauVia.BR_2_BARRA_2SUP, GrauVia_GrauVia.BR_2, GrauVia_GrauVia.BR_2SUP],
  [GrauVia_GrauVia.BR_2SUP_BARRA_3, GrauVia_GrauVia.BR_2SUP, GrauVia_GrauVia.BR_3],
  [GrauVia_GrauVia.BR_3_BARRA_3SUP, GrauVia_GrauVia.BR_3, GrauVia_GrauVia.BR_3SUP],
  [GrauVia_GrauVia.BR_3SUP_BARRA_4, GrauVia_GrauVia.BR_3SUP, GrauVia_GrauVia.BR_4],
  [GrauVia_GrauVia.BR_4_BARRA_4SUP, GrauVia_GrauVia.BR_4, GrauVia_GrauVia.BR_4SUP],
  [GrauVia_GrauVia.BR_4SUP_BARRA_5, GrauVia_GrauVia.BR_4SUP, GrauVia_GrauVia.BR_5],
  [GrauVia_GrauVia.BR_5_BARRA_5SUP, GrauVia_GrauVia.BR_5, GrauVia_GrauVia.BR_5SUP],
  [GrauVia_GrauVia.BR_5SUP_BARRA_6, GrauVia_GrauVia.BR_5SUP, GrauVia_GrauVia.BR_6],
  [GrauVia_GrauVia.BR_6_BARRA_6SUP, GrauVia_GrauVia.BR_6, GrauVia_GrauVia.BR_6SUP],
  [GrauVia_GrauVia.BR_6SUP_BARRA_7A, GrauVia_GrauVia.BR_6SUP, GrauVia_GrauVia.BR_7A],
  [GrauVia_GrauVia.BR_7A_BARRA_7B, GrauVia_GrauVia.BR_7A, GrauVia_GrauVia.BR_7B],
  [GrauVia_GrauVia.BR_7B_BARRA_7C, GrauVia_GrauVia.BR_7B, GrauVia_GrauVia.BR_7C],
  [GrauVia_GrauVia.BR_7C_BARRA_8A, GrauVia_GrauVia.BR_7C, GrauVia_GrauVia.BR_8A],
  [GrauVia_GrauVia.BR_8A_BARRA_8B, GrauVia_GrauVia.BR_8A, GrauVia_GrauVia.BR_8B],
  [GrauVia_GrauVia.BR_8B_BARRA_8C, GrauVia_GrauVia.BR_8B, GrauVia_GrauVia.BR_8C],
  [GrauVia_GrauVia.BR_8C_BARRA_9A, GrauVia_GrauVia.BR_8C, GrauVia_GrauVia.BR_9A],
  [GrauVia_GrauVia.BR_9A_BARRA_9B, GrauVia_GrauVia.BR_9A, GrauVia_GrauVia.BR_9B],
  [GrauVia_GrauVia.BR_9B_BARRA_9C, GrauVia_GrauVia.BR_9B, GrauVia_GrauVia.BR_9C],
  [GrauVia_GrauVia.BR_9C_BARRA_10A, GrauVia_GrauVia.BR_9C, GrauVia_GrauVia.BR_10A],
  [GrauVia_GrauVia.BR_10A_BARRA_10B, GrauVia_GrauVia.BR_10A, GrauVia_GrauVia.BR_10B],
  [GrauVia_GrauVia.BR_10B_BARRA_10C, GrauVia_GrauVia.BR_10B, GrauVia_GrauVia.BR_10C],
  [GrauVia_GrauVia.BR_10C_BARRA_11A, GrauVia_GrauVia.BR_10C, GrauVia_GrauVia.BR_11A],
  [GrauVia_GrauVia.BR_11A_BARRA_11B, GrauVia_GrauVia.BR_11A, GrauVia_GrauVia.BR_11B],
  [GrauVia_GrauVia.BR_11B_BARRA_11C, GrauVia_GrauVia.BR_11B, GrauVia_GrauVia.BR_11C],
  [GrauVia_GrauVia.BR_11C_BARRA_12A, GrauVia_GrauVia.BR_11C, GrauVia_GrauVia.BR_12A],
  [GrauVia_GrauVia.BR_12A_BARRA_12B, GrauVia_GrauVia.BR_12A, GrauVia_GrauVia.BR_12B],
  [GrauVia_GrauVia.BR_12B_BARRA_12C, GrauVia_GrauVia.BR_12B, GrauVia_GrauVia.BR_12C],
  [GrauVia_GrauVia.BR_12C_BARRA_13A, GrauVia_GrauVia.BR_12C, GrauVia_GrauVia.BR_13A],
];

const MAPA_GRAU_VIA: ReadonlyMap<number, EquivalenciaGrauVia> = (() => {
  const mapa = new Map<number, EquivalenciaGrauVia>();
  for (const [cod, br, fr, yds] of GRAUS_VIA_INTEIROS) {
    mapa.set(cod, { br, fr, yds });
  }
  for (const [codBarra, codEsq, codDir] of GRAUS_VIA_BARRA) {
    const esq = mapa.get(codEsq)!;
    const dir = mapa.get(codDir)!;
    mapa.set(codBarra, {
      br: `${esq.br}/${dir.br}`,
      fr: esq.fr && dir.fr ? `${esq.fr}/${dir.fr}` : dir.fr,
      yds: esq.yds && dir.yds ? `${esq.yds}/${dir.yds}` : dir.yds,
    });
  }
  return mapa;
})();

const MAPA_GRAU_BOULDER: ReadonlyMap<number, string> = (() => {
  const m = new Map<number, string>([
    [GrauBoulder_GrauBoulder.PROJETO, "Projeto"],
    [GrauBoulder_GrauBoulder.VB, "VB"],
    [GrauBoulder_GrauBoulder.VB_BARRA_V0, "VB/V0"],
  ]);
  for (let i = 0; i <= 17; i++) {
    m.set(i + 2, `V${i}`);
  }
  for (let i = 0; i <= 16; i++) {
    m.set(i + 21, `V${i}/V${i + 1}`);
  }
  return m;
})();

const MAPA_GRAU_ARTIFICIAL = new Map<number, string>([
  [GrauArtificial_GrauArtificial.A0, "A0"],
  [GrauArtificial_GrauArtificial.A0_MAIS, "A0+"],
  [GrauArtificial_GrauArtificial.A1, "A1"],
  [GrauArtificial_GrauArtificial.A1_MAIS, "A1+"],
  [GrauArtificial_GrauArtificial.A2, "A2"],
  [GrauArtificial_GrauArtificial.A2_MAIS, "A2+"],
  [GrauArtificial_GrauArtificial.A3, "A3"],
  [GrauArtificial_GrauArtificial.A3_MAIS, "A3+"],
  [GrauArtificial_GrauArtificial.A4, "A4"],
  [GrauArtificial_GrauArtificial.A4_MAIS, "A4+"],
  [GrauArtificial_GrauArtificial.A5, "A5"],
  [GrauArtificial_GrauArtificial.A5_MAIS, "A5+"],
]);

const MAPA_EXPOSICAO = new Map<number, string>([
  [GrauExposicao_GrauExposicao.E1, "E1"],
  [GrauExposicao_GrauExposicao.E2, "E2"],
  [GrauExposicao_GrauExposicao.E3, "E3"],
  [GrauExposicao_GrauExposicao.E4, "E4"],
  [GrauExposicao_GrauExposicao.E5, "E5"],
]);

const MAPA_DURACAO = new Map<number, string>([
  [GrauDuracao_GrauDuracao.D1, "D1"],
  [GrauDuracao_GrauDuracao.D2, "D2"],
  [GrauDuracao_GrauDuracao.D3, "D3"],
  [GrauDuracao_GrauDuracao.D4, "D4"],
  [GrauDuracao_GrauDuracao.D5, "D5"],
  [GrauDuracao_GrauDuracao.D6, "D6"],
  [GrauDuracao_GrauDuracao.D7, "D7"],
]);

const PLACEHOLDERS_EXATOS = new Set([
  "sem nome",
  "via sem nome",
  "boulder sem nome",
  "highline sem nome",
  "sem informacao",
  "via sem informacao",
  "inacabada",
  "via inacabada",
  "em conquista",
  "a definir",
  "desconhecida",
  "desconhecido",
  "sn",
  "s/n",
]);

/**
 * Identifica nomes genéricos/placeholder de vias ainda sem batismo (`?`, `Sem nome`,
 * `(via inacabada)`, `Projeto`, etc.) para aplicação de `noindex` e exclusão do `sitemap.xml`.
 */
export function ehNomeEscaladaPlaceholder(nome: string): boolean {
  const normalizado = nome
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/^[\(\[\{\s\-_?.#]+|[\)\]\}\s\-_?.#]+$/g, "")
    .replace(/\s+/g, " ");

  if (!normalizado || !/[a-z0-9]/.test(normalizado)) {
    return true;
  }
  if (PLACEHOLDERS_EXATOS.has(normalizado)) {
    return true;
  }
  if (/^(?:via\s+)?(?:sem\s+nome|sem\s+informacao|inacabada)(?:\s+\d+)?$/.test(normalizado)) {
    return true;
  }
  return /^projeto(?:\s+\d+)?$/.test(normalizado);
}

function escaparTextoHtml(texto: string): string {
  return texto
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatarMarkdownInline(linhaBruta: string): string {
  let html = escaparTextoHtml(linhaBruta);

  // Restaura apenas tags literais <small>...</small> sem atributos (usadas nos croquis)
  html = html.replace(
    /&lt;small&gt;([\s\S]*?)&lt;\/small&gt;/gi,
    "<small>$1</small>"
  );

  // Código inline `...`
  html = html.replace(/`([^`]+)`/g, "<code>$1</code>");

  // Links [texto](url) restritos a https://, http:// ou caminho relativo simples (bloqueando // e /\)
  html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, rotulo: string, urlEscapada: string) => {
    if (/^https?:\/\//i.test(urlEscapada)) {
      return `<a href="${urlEscapada}" target="_blank" rel="noopener noreferrer">${rotulo}</a>`;
    }
    if (
      urlEscapada.startsWith("/") &&
      !urlEscapada.startsWith("//") &&
      !urlEscapada.startsWith("/\\")
    ) {
      return `<a href="${urlEscapada}">${rotulo}</a>`;
    }
    return rotulo;
  });

  // Negrito **...** e itálico *...*
  html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/\*([^*\n]+)\*/g, "<em>$1</em>");

  return html;
}

/**
 * Converte Markdown autoral dos `.binarypb` para HTML semântico sanitizado contra XSS.
 */
export function renderizarMarkdownSeguroHtml(markdown: string): string {
  const limpo = markdown.replace(/\r\n/g, "\n").trim();
  if (!limpo) {
    return "";
  }

  const linhas = limpo.split("\n");
  const blocosHtml: string[] = [];
  let paragrafoAtual: string[] = [];
  let listaAtual: { ordenada: boolean; itens: string[] } | null = null;

  const fecharParagrafo = () => {
    if (paragrafoAtual.length > 0) {
      blocosHtml.push(`<p>${paragrafoAtual.join("<br>")}</p>`);
      paragrafoAtual = [];
    }
  };

  const fecharLista = () => {
    if (listaAtual) {
      const tag = listaAtual.ordenada ? "ol" : "ul";
      const itens = listaAtual.itens.map((it) => `<li>${it}</li>`).join("");
      blocosHtml.push(`<${tag}>${itens}</${tag}>`);
      listaAtual = null;
    }
  };

  for (const linhaOriginal of linhas) {
    const linha = linhaOriginal.trim();
    if (!linha) {
      fecharParagrafo();
      fecharLista();
      continue;
    }

    const matchTitulo = /^(#{1,6})\s+(.+)$/.exec(linha);
    if (matchTitulo) {
      fecharParagrafo();
      fecharLista();
      const tagTitulo = matchTitulo[1].length <= 2 ? "h3" : "h4";
      blocosHtml.push(`<${tagTitulo}>${formatarMarkdownInline(matchTitulo[2])}</${tagTitulo}>`);
      continue;
    }

    const matchUl = /^[-*]\s+(.+)$/.exec(linha);
    if (matchUl) {
      fecharParagrafo();
      if (!listaAtual || listaAtual.ordenada) {
        fecharLista();
        listaAtual = { ordenada: false, itens: [] };
      }
      listaAtual.itens.push(formatarMarkdownInline(matchUl[1]));
      continue;
    }

    const matchOl = /^\d+\.\s+(.+)$/.exec(linha);
    if (matchOl) {
      fecharParagrafo();
      if (!listaAtual || !listaAtual.ordenada) {
        fecharLista();
        listaAtual = { ordenada: true, itens: [] };
      }
      listaAtual.itens.push(formatarMarkdownInline(matchOl[1]));
      continue;
    }

    fecharLista();
    paragrafoAtual.push(formatarMarkdownInline(linha));
  }

  fecharParagrafo();
  fecharLista();
  return blocosHtml.join("\n");
}

function extrairResumoPlano(textosMarkdown: string[]): string | null {
  const bruto = textosMarkdown
    .map((t) => t.trim())
    .filter(Boolean)
    .join(" ")
    .replace(/<\/?small>/gi, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[#*_`>]/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!bruto) {
    return null;
  }
  return bruto.length <= 160 ? bruto : `${bruto.slice(0, 157).trimEnd()}...`;
}

/** Obtém a equivalência BR / Francesa / YDS para um valor do enum `GrauVia`, localizando `Projeto`. */
export function obterEquivalenciaGrauVia(
  grauEnum: number,
  idioma: IdiomaOficialAresta = "pt"
): EquivalenciaGrauVia | null {
  if (grauEnum <= 0) {
    return null;
  }
  const base = MAPA_GRAU_VIA.get(grauEnum) ?? null;
  if (!base) {
    return null;
  }
  if (grauEnum === GrauVia_GrauVia.PROJETO && idioma !== "pt") {
    return {
      br: obterDicionarioVitrine(idioma).grauProjeto,
      fr: base.fr,
      yds: base.yds,
    };
  }
  return base;
}

function obterGrauBoulderLocalizado(
  grauEnum: number,
  idioma: IdiomaOficialAresta
): string | null {
  if (grauEnum === GrauBoulder_GrauBoulder.PROJETO) {
    return obterDicionarioVitrine(idioma).grauProjeto;
  }
  return MAPA_GRAU_BOULDER.get(grauEnum) ?? null;
}

function obterParedeLocalizada(
  paredeEnum: number,
  idioma: IdiomaOficialAresta
): string | null {
  const dic = obterDicionarioVitrine(idioma);
  if (paredeEnum === TipoParede_TipoParede.POSITIVO) return dic.paredePositivo;
  if (paredeEnum === TipoParede_TipoParede.VERTICAL) return dic.paredeVertical;
  if (paredeEnum === TipoParede_TipoParede.NEGATIVO) return dic.paredeNegativo;
  return null;
}

function obterTipoMultiplasLocalizado(
  tipoEnum: number,
  idioma: IdiomaOficialAresta
): string | null {
  const dic = obterDicionarioVitrine(idioma);
  if (tipoEnum === ViaMultiplasEnfiadas_TipoViaMultiplasEnfiadas.TODA_FIXA) {
    return dic.protecaoTodaFixa;
  }
  if (tipoEnum === ViaMultiplasEnfiadas_TipoViaMultiplasEnfiadas.MISTA) {
    return dic.protecaoMista;
  }
  if (tipoEnum === ViaMultiplasEnfiadas_TipoViaMultiplasEnfiadas.TODA_MOVEL) {
    return dic.protecaoTodaMovel;
  }
  return null;
}

function extrairContadoresModalidades(
  pre:
    | {
        total_esportivas: number;
        total_moveis: number;
        total_boulders: number;
        total_multiplas_enfiadas: number;
        total_highlines: number;
      }
    | undefined,
  idioma: IdiomaOficialAresta
): ItemEstatisticaModalidade[] {
  if (!pre) {
    return [];
  }
  const dic = obterDicionarioVitrine(idioma);
  const pares: Array<[string, number]> = [
    [dic.contadorEsportivas, pre.total_esportivas],
    [dic.contadorTradicionais, pre.total_moveis],
    [dic.contadorBoulders, pre.total_boulders],
    [dic.contadorMultiplas, pre.total_multiplas_enfiadas],
    [dic.contadorHighlines, pre.total_highlines],
  ];
  return pares
    .filter(([, qtd]) => qtd > 0)
    .map(([rotulo, quantidade]) => ({ rotulo, quantidade }));
}

function resumirEscaladaIrma(
  esc: Escalada,
  idioma: IdiomaOficialAresta
): SubentidadeVitrine | null {
  const uid = esc.uid.trim();
  if (!uid) return null;

  const dic = obterDicionarioVitrine(idioma);
  let nome = "";
  let grau: string | null = null;
  let modalidade: string | null = null;

  if (esc.via_esportiva) {
    nome = esc.via_esportiva.nome.trim();
    grau = obterEquivalenciaGrauVia(esc.via_esportiva.dificuldade, idioma)?.br ?? null;
    modalidade = dic.modalidadeEsportiva;
  } else if (esc.via_movel) {
    nome = esc.via_movel.nome.trim();
    grau = obterEquivalenciaGrauVia(esc.via_movel.dificuldade, idioma)?.br ?? null;
    modalidade = dic.modalidadeTradicional;
  } else if (esc.boulder) {
    nome = esc.boulder.nome.trim();
    grau = obterGrauBoulderLocalizado(esc.boulder.dificuldade, idioma);
    modalidade = dic.modalidadeBoulder;
  } else if (esc.via_multiplas_enfiadas) {
    nome = esc.via_multiplas_enfiadas.nome.trim();
    const dif =
      esc.via_multiplas_enfiadas.dificuldade_maxima ||
      esc.via_multiplas_enfiadas.dificuldade_media;
    grau = obterEquivalenciaGrauVia(dif, idioma)?.br ?? null;
    modalidade = dic.modalidadeMultiplas;
  } else if (esc.highline) {
    nome = esc.highline.nome.trim();
    grau = esc.highline.distancia > 0 ? `${esc.highline.distancia}m` : null;
    modalidade = dic.modalidadeHighline;
  }

  if (ehNomeEscaladaPlaceholder(nome)) {
    return null;
  }

  return {
    uid,
    tipo: "escalada",
    nome,
    escalada_grau: grau,
    escalada_tipo: modalidade,
  };
}

/**
 * Consulta `croqui.idioma_original`, `precomputados.idiomas_traducao_disponiveis` e
 * `croqui.arquivos_externos` para decidir se há pacote `traducoes/<tag>.binarypb` pronto na CDN.
 */
export function localizarPacoteTraducaoCroqui(
  croqui: Croqui,
  idiomaAlvo: IdiomaOficialAresta
): LocalizacaoTraducaoCroqui {
  const idiomaOriginal = sanitizarTagBcp47Vitrine(croqui.idioma_original);
  const tagAlvo = obterMetadadosIdiomaVitrine(idiomaAlvo).codigo_bcp47;
  if (idiomasBcp47Equivalentes(tagAlvo, idiomaOriginal)) {
    return { status: "mesmo_idioma", idiomaOriginal };
  }

  const disponiveis =
    croqui.precomputados && croqui.precomputados.idiomas_traducao_disponiveis.length > 0
      ? croqui.precomputados.idiomas_traducao_disponiveis
      : (croqui.picos[0]?.precomputados?.idiomas_traducao_disponiveis ?? []);

  const tagEncontrada = disponiveis.find((cand) =>
    idiomasBcp47Equivalentes(tagAlvo, cand)
  );
  if (!tagEncontrada) {
    return { status: "ausente", idiomaOriginal };
  }

  const caminhoEsperado = `traducoes/${tagEncontrada}.binarypb`;
  const arq = croqui.arquivos_externos.find(
    (item) => item.caminho.trim().replace(/^\/+/, "") === caminhoEsperado
  );
  const checksum = arq?.checksum_sha256.trim() ?? "";
  if (!checksum) {
    return { status: "inconsistente", locale: tagEncontrada, idiomaOriginal };
  }

  return {
    status: "disponivel",
    locale: tagEncontrada,
    checksumSha256: checksum,
    idiomaOriginal,
  };
}

class RastreadorTraducaoEntidade {
  private readonly idiomaOriginal: string;
  private readonly mesmoIdioma: boolean;
  private readonly origemGeral: number;
  private readonly desatualizada: boolean;
  private readonly camposPorChave = new Map<string, string>();
  private totalCamposAutorais = 0;
  private totalTraduzidos = 0;
  private totalFallback = 0;

  constructor(
    croqui: Croqui,
    idioma: IdiomaOficialAresta,
    pacote?: PacoteTraducaoCroqui | null
  ) {
    this.idiomaOriginal = sanitizarTagBcp47Vitrine(
      pacote?.idioma_original || croqui.idioma_original
    );
    const tagAlvo = obterMetadadosIdiomaVitrine(idioma).codigo_bcp47;
    this.mesmoIdioma = idiomasBcp47Equivalentes(tagAlvo, this.idiomaOriginal);
    this.origemGeral =
      pacote?.precomputados?.origem_geral ?? OrigemTraducaoPacote_Enum.INDEFINIDO;
    this.desatualizada = Boolean(
      pacote?.precomputados?.contem_traducao_desatualizada
    );

    if (pacote && !this.mesmoIdioma) {
      for (const [uid, entidade] of Object.entries(pacote.entidades)) {
        for (const [campo, valor] of Object.entries(entidade.campos)) {
          if (valor.trim()) {
            this.camposPorChave.set(`${uid}::${campo}`, valor);
          }
        }
      }
    }
  }

  resolverComStatus(
    uid: string,
    campo: string,
    textoOriginal: string
  ): { texto: string; emIdiomaOriginal: boolean } {
    if (!textoOriginal.trim() || this.mesmoIdioma) {
      return { texto: textoOriginal, emIdiomaOriginal: false };
    }
    this.totalCamposAutorais++;
    const traduzido = uid.trim()
      ? this.camposPorChave.get(`${uid.trim()}::${campo}`)
      : undefined;
    if (traduzido) {
      this.totalTraduzidos++;
      return { texto: traduzido, emIdiomaOriginal: false };
    }
    this.totalFallback++;
    return { texto: textoOriginal, emIdiomaOriginal: true };
  }

  resolver(uid: string, campo: string, textoOriginal: string): string {
    return this.resolverComStatus(uid, campo, textoOriginal).texto;
  }

  get estaNoMesmoIdioma(): boolean {
    return this.mesmoIdioma;
  }

  finalizarTransparencia(): TransparenciaTraducaoVitrine {
    const dirConteudoOriginal = inferirDirecaoTagBcp47(this.idiomaOriginal);
    if (this.mesmoIdioma || this.totalCamposAutorais === 0) {
      return {
        status: "nenhum",
        idiomaOriginal: this.idiomaOriginal,
        dirConteudoOriginal,
      };
    }
    if (this.totalTraduzidos > 0) {
      if (this.desatualizada) {
        return {
          status: "desatualizada",
          idiomaOriginal: this.idiomaOriginal,
          dirConteudoOriginal,
        };
      }
      if (
        this.origemGeral === OrigemTraducaoPacote_Enum.TOTALMENTE_IA ||
        this.origemGeral === OrigemTraducaoPacote_Enum.MISTA_IA_E_HUMANA
      ) {
        return {
          status: "ia",
          idiomaOriginal: this.idiomaOriginal,
          dirConteudoOriginal,
        };
      }
      return {
        status: "nenhum",
        idiomaOriginal: this.idiomaOriginal,
        dirConteudoOriginal,
      };
    }
    return {
      status: "original_fallback",
      idiomaOriginal: this.idiomaOriginal,
      dirConteudoOriginal,
    };
  }
}

function adicionarSecaoPaginasCroqui(
  secoesExtras: SecaoMarkdownExtraVitrine[],
  croquiUid: string,
  chaveSecao: "regras" | "explorar" | "comunidade",
  tituloBase: string,
  secao: SecaoPaginas | undefined,
  rastreador: RastreadorTraducaoEntidade
): void {
  if (!secao) return;
  const mdBaseOriginal = secao.conteudo?.conteudo ?? "";
  if (mdBaseOriginal.trim()) {
    const resBase = rastreador.resolverComStatus(
      croquiUid,
      `paginas.${chaveSecao}.conteudo`,
      mdBaseOriginal
    );
    const htmlBase = renderizarMarkdownSeguroHtml(resBase.texto);
    if (htmlBase) {
      secoesExtras.push({
        titulo: tituloBase,
        html: htmlBase,
        ...(resBase.emIdiomaOriginal ? { emIdiomaOriginal: true } : {}),
      });
    }
  }
  for (const sub of secao.subpaginas) {
    const mdSubOriginal = sub.conteudo?.conteudo ?? "";
    const tituloOriginal = sub.titulo.trim();
    if (!tituloOriginal || !mdSubOriginal.trim()) continue;
    const resTitulo = rastreador.resolverComStatus(sub.uid, "titulo", tituloOriginal);
    const subtituloOriginal = sub.subtitulo.trim();
    const resSubtitulo = subtituloOriginal
      ? rastreador.resolverComStatus(sub.uid, "subtitulo", subtituloOriginal)
      : null;
    const resMd = rastreador.resolverComStatus(sub.uid, "conteudo", mdSubOriginal);
    const htmlSub = renderizarMarkdownSeguroHtml(resMd.texto);
    if (htmlSub) {
      secoesExtras.push({
        titulo: resTitulo.texto,
        subtitulo: resSubtitulo ? resSubtitulo.texto : null,
        html: htmlSub,
        ...(resMd.emIdiomaOriginal ? { emIdiomaOriginal: true } : {}),
        ...(resTitulo.emIdiomaOriginal ? { tituloEmIdiomaOriginal: true } : {}),
        ...(resSubtitulo?.emIdiomaOriginal ? { subtituloEmIdiomaOriginal: true } : {}),
      });
    }
  }
}

function textoOuNulo(valor: string): string | null {
  const limpo = valor.trim();
  return limpo ? limpo : null;
}

function urlHttpSeguraOuNula(valor: string): string | null {
  const limpo = valor.trim();
  return /^https?:\/\//i.test(limpo) ? limpo : null;
}

function positivoOuNulo(valor: number): number | null {
  return valor > 0 ? valor : null;
}

function extrairDetalhesCroqui(
  croqui: Croqui,
  idioma: IdiomaOficialAresta,
  rastreador: RastreadorTraducaoEntidade
): DetalhesEntidadeVitrine {
  const dic = obterDicionarioVitrine(idioma);
  const picoPrincipal: Pico | undefined = croqui.picos[0];
  const blocosDescricao: Array<{ texto: string; emIdiomaOriginal: boolean }> = [];
  const resumoOriginal = croqui.resumo.trim() || croqui.descricao.trim();
  if (resumoOriginal) {
    const resResumo = rastreador.resolverComStatus(
      croqui.uid,
      "resumo",
      resumoOriginal
    );
    blocosDescricao.push(resResumo);
  }
  const descricaoPicoOriginal = picoPrincipal?.descricao.trim() ?? "";
  if (descricaoPicoOriginal && descricaoPicoOriginal !== resumoOriginal) {
    blocosDescricao.push(
      croqui.resumo.trim()
        ? {
            texto: descricaoPicoOriginal,
            emIdiomaOriginal: !rastreador.estaNoMesmoIdioma,
          }
        : rastreador.resolverComStatus(croqui.uid, "resumo", descricaoPicoOriginal)
    );
  }

  const secoesExtras: SecaoMarkdownExtraVitrine[] = [];
  if (croqui.paginas) {
    adicionarSecaoPaginasCroqui(
      secoesExtras,
      croqui.uid,
      "regras",
      dic.secaoRegrasTitulo,
      croqui.paginas.regras,
      rastreador
    );
    adicionarSecaoPaginasCroqui(
      secoesExtras,
      croqui.uid,
      "explorar",
      dic.secaoExplorarTitulo,
      croqui.paginas.explorar,
      rastreador
    );
    adicionarSecaoPaginasCroqui(
      secoesExtras,
      croqui.uid,
      "comunidade",
      dic.secaoComunidadeTitulo,
      croqui.paginas.comunidade,
      rastreador
    );
  }
  if (secoesExtras.length === 0) {
    for (const botao of croqui.botoes) {
      const mdBotaoOriginal = botao.destino?.secao_textual?.conteudo ?? "";
      if (botao.texto.trim() && mdBotaoOriginal.trim()) {
        const resTituloBotao = rastreador.resolverComStatus(
          botao.uid,
          "titulo",
          botao.texto.trim()
        );
        const resMdBotao = rastreador.resolverComStatus(
          botao.uid,
          "conteudo",
          mdBotaoOriginal
        );
        const htmlBotao = renderizarMarkdownSeguroHtml(resMdBotao.texto);
        if (htmlBotao) {
          secoesExtras.push({
            titulo: resTituloBotao.texto,
            html: htmlBotao,
            ...(resMdBotao.emIdiomaOriginal ? { emIdiomaOriginal: true } : {}),
            ...(resTituloBotao.emIdiomaOriginal ? { tituloEmIdiomaOriginal: true } : {}),
          });
        }
      }
    }
  }

  const creditos = croqui.creditos.map((c) => c.trim()).filter(Boolean);
  const listaPatrocinadores =
    croqui.patrocinadores.length > 0
      ? croqui.patrocinadores
      : (picoPrincipal?.patrocinadores ?? []);
  const patrocinadores: PatrocinadorVitrine[] = listaPatrocinadores
    .filter((p) => p.nome.trim().length > 0)
    .map((p) => {
      const msgOrig = textoOuNulo(p.mensagem);
      return {
        nome: p.nome.trim(),
        mensagem: msgOrig ? rastreador.resolver(p.uid, "mensagem", msgOrig) : null,
        urlLink: urlHttpSeguraOuNula(p.url_link),
      };
    });

  const nomeAssociacao =
    textoOuNulo(croqui.nome_associacao) ??
    (picoPrincipal ? textoOuNulo(picoPrincipal.nome_associacao) : null);
  const urlFiliacaoAssociacao =
    urlHttpSeguraOuNula(croqui.url_filiacao_associacao) ??
    (picoPrincipal ? urlHttpSeguraOuNula(picoPrincipal.url_filiacao_associacao) : null);

  const possuiInstitucional =
    creditos.length > 0 || Boolean(nomeAssociacao) || patrocinadores.length > 0;

  const preModalidades = croqui.precomputados ?? picoPrincipal?.precomputados;
  const bannerMapaThumbnail =
    extrairBannerMapaThumbnailPico(croqui, idioma) ?? undefined;

  const descricoesHtml: string[] = [];
  const descricoesEmIdiomaOriginal: boolean[] = [];
  for (const bloco of blocosDescricao) {
    const html = renderizarMarkdownSeguroHtml(bloco.texto);
    if (html) {
      descricoesHtml.push(html);
      descricoesEmIdiomaOriginal.push(bloco.emIdiomaOriginal);
    }
  }

  return {
    descricoesHtml,
    descricoesEmIdiomaOriginal,
    secoesExtras,
    textoResumoPlano: extrairResumoPlano(blocosDescricao.map((b) => b.texto)),
    estatisticasModalidades: extrairContadoresModalidades(preModalidades, idioma),
    institucionalPico: possuiInstitucional
      ? {
          creditos,
          nomeAssociacao,
          urlFiliacaoAssociacao,
          patrocinadores,
        }
      : undefined,
    bannerMapaThumbnail,
    viasIrmasSetor: [],
    transparenciaTraducao: rastreador.finalizarTransparencia(),
  };
}

function extrairDetalhesGrupo(
  croqui: Croqui,
  grupo: Grupo,
  idioma: IdiomaOficialAresta,
  rastreador: RastreadorTraducaoEntidade
): DetalhesEntidadeVitrine {
  const resDesc = rastreador.resolverComStatus(grupo.uid, "descricao", grupo.descricao);
  const html = renderizarMarkdownSeguroHtml(resDesc.texto);
  return {
    descricoesHtml: html ? [html] : [],
    descricoesEmIdiomaOriginal: html ? [resDesc.emIdiomaOriginal] : [],
    secoesExtras: [],
    textoResumoPlano: extrairResumoPlano([resDesc.texto]),
    estatisticasModalidades: extrairContadoresModalidades(
      grupo.precomputados,
      idioma
    ),
    bannerMapaThumbnail:
      extrairBannerMapaThumbnailGrupo(croqui, grupo, idioma) ?? undefined,
    viasIrmasSetor: [],
    transparenciaTraducao: rastreador.finalizarTransparencia(),
  };
}

function extrairDetalhesSetor(
  croqui: Croqui,
  setor: Setor,
  idioma: IdiomaOficialAresta,
  rastreador: RastreadorTraducaoEntidade
): DetalhesEntidadeVitrine {
  const resDesc = rastreador.resolverComStatus(setor.uid, "descricao", setor.descricao);
  const html = renderizarMarkdownSeguroHtml(resDesc.texto);
  const possuiLogistica =
    setor.sinal_de_celular ||
    setor.amigavel_a_criancas ||
    setor.amigavel_a_bebes;

  return {
    descricoesHtml: html ? [html] : [],
    descricoesEmIdiomaOriginal: html ? [resDesc.emIdiomaOriginal] : [],
    secoesExtras: [],
    textoResumoPlano: extrairResumoPlano([resDesc.texto]),
    estatisticasModalidades: extrairContadoresModalidades(
      setor.precomputados,
      idioma
    ),
    logisticaSetor: possuiLogistica
      ? {
          sinalDeCelular: setor.sinal_de_celular,
          amigavelACriancas: setor.amigavel_a_criancas,
          amigavelABebes: setor.amigavel_a_bebes,
        }
      : undefined,
    bannerMapaThumbnail:
      extrairBannerMapaThumbnailSetor(croqui, setor, idioma) ?? undefined,
    viasIrmasSetor: [],
    transparenciaTraducao: rastreador.finalizarTransparencia(),
  };
}

function extrairDetalhesEscalada(
  ctxMapa: ContextoExtracaoPreviaEscalada,
  idioma: IdiomaOficialAresta,
  rastreador: RastreadorTraducaoEntidade
): DetalhesEntidadeVitrine {
  const dic = obterDicionarioVitrine(idioma);
  const esc = ctxMapa.escalada;
  const setorPai = ctxMapa.setorPai;
  let resDescricaoPrincipal: { texto: string; emIdiomaOriginal: boolean } = {
    texto: "",
    emIdiomaOriginal: false,
  };
  const secoesExtras: SecaoMarkdownExtraVitrine[] = [];
  let ficha: FichaTecnicaEscaladaVitrine;

  if (esc.via_esportiva) {
    const v = esc.via_esportiva;
    resDescricaoPrincipal = rastreador.resolverComStatus(
      esc.uid,
      "descricao",
      v.descricao
    );
    const ancoragemOrig = textoOuNulo(v.tipo_ancoragem);
    ficha = {
      destaque: v.destaque,
      equivalenciaGrau: obterEquivalenciaGrauVia(v.dificuldade, idioma),
      grauBoulder: null,
      grauArtificial: MAPA_GRAU_ARTIFICIAL.get(v.dificuldade_artificial) ?? null,
      exposicao: MAPA_EXPOSICAO.get(v.exposicao) ?? null,
      duracao: null,
      tipoParede: obterParedeLocalizada(v.tipo_parede, idioma),
      extensaoMetros: positivoOuNulo(v.extensao),
      alturaMetros: null,
      numeroEnfiadas: null,
      comprimentoMaiorEnfiadaMetros: null,
      estiloProtecaoMultiplas: null,
      protecoesIntermediarias: positivoOuNulo(v.quantidade_protecoes_intermediarias),
      protecoesParada: positivoOuNulo(v.quantidade_protecoes_parada),
      tipoAncoragem: ancoragemOrig
        ? rastreador.resolver(esc.uid, "tipo_ancoragem", ancoragemOrig)
        : null,
      equipamentoMovel: null,
      conquistadores: v.conquistadores.map((c) => c.trim()).filter(Boolean),
      dataAbertura: textoOuNulo(v.data_abertura),
      dataManutencao: textoOuNulo(v.data_manutencao),
    };
  } else if (esc.via_movel) {
    const v = esc.via_movel;
    resDescricaoPrincipal = rastreador.resolverComStatus(
      esc.uid,
      "descricao",
      v.descricao
    );
    const ancoragemOrig = textoOuNulo(v.tipo_ancoragem);
    const moveisOrig = textoOuNulo(v.protecoes_moveis);
    ficha = {
      destaque: v.destaque,
      equivalenciaGrau: obterEquivalenciaGrauVia(v.dificuldade, idioma),
      grauBoulder: null,
      grauArtificial: MAPA_GRAU_ARTIFICIAL.get(v.dificuldade_artificial) ?? null,
      exposicao: MAPA_EXPOSICAO.get(v.exposicao) ?? null,
      duracao: null,
      tipoParede: obterParedeLocalizada(v.tipo_parede, idioma),
      extensaoMetros: positivoOuNulo(v.extensao),
      alturaMetros: null,
      numeroEnfiadas: null,
      comprimentoMaiorEnfiadaMetros: null,
      estiloProtecaoMultiplas: null,
      protecoesIntermediarias: positivoOuNulo(v.quantidade_protecoes_intermediarias),
      protecoesParada: positivoOuNulo(v.quantidade_protecoes_parada),
      tipoAncoragem: ancoragemOrig
        ? rastreador.resolver(esc.uid, "tipo_ancoragem", ancoragemOrig)
        : null,
      equipamentoMovel: moveisOrig
        ? rastreador.resolver(esc.uid, "protecoes_moveis", moveisOrig)
        : null,
      conquistadores: v.conquistadores.map((c) => c.trim()).filter(Boolean),
      dataAbertura: textoOuNulo(v.data_abertura),
      dataManutencao: textoOuNulo(v.data_manutencao),
    };
  } else if (esc.boulder) {
    const b = esc.boulder;
    resDescricaoPrincipal = rastreador.resolverComStatus(
      esc.uid,
      "descricao",
      b.descricao
    );
    ficha = {
      destaque: b.destaque,
      equivalenciaGrau: null,
      grauBoulder: obterGrauBoulderLocalizado(b.dificuldade, idioma),
      grauArtificial: null,
      exposicao: null,
      duracao: null,
      tipoParede: obterParedeLocalizada(b.tipo_parede, idioma),
      extensaoMetros: null,
      alturaMetros: null,
      numeroEnfiadas: null,
      comprimentoMaiorEnfiadaMetros: null,
      estiloProtecaoMultiplas: null,
      protecoesIntermediarias: null,
      protecoesParada: null,
      tipoAncoragem: null,
      equipamentoMovel: null,
      conquistadores: b.conquistadores.map((c) => c.trim()).filter(Boolean),
      dataAbertura: textoOuNulo(b.data_abertura),
      dataManutencao: null,
    };
  } else if (esc.via_multiplas_enfiadas) {
    const m = esc.via_multiplas_enfiadas;
    resDescricaoPrincipal = rastreador.resolverComStatus(
      esc.uid,
      "descricao",
      m.descricao
    );
    const difPrincipal = m.dificuldade_maxima || m.dificuldade_media;
    const equipOrig = textoOuNulo(m.equipamento_recomendado);
    ficha = {
      destaque: m.destaque,
      equivalenciaGrau: obterEquivalenciaGrauVia(difPrincipal, idioma),
      grauBoulder: null,
      grauArtificial: MAPA_GRAU_ARTIFICIAL.get(m.dificuldade_artificial) ?? null,
      exposicao: MAPA_EXPOSICAO.get(m.exposicao) ?? null,
      duracao: MAPA_DURACAO.get(m.duracao) ?? null,
      tipoParede: null,
      extensaoMetros: positivoOuNulo(m.comprimento_total),
      alturaMetros: null,
      numeroEnfiadas: positivoOuNulo(m.numero_enfiadas),
      comprimentoMaiorEnfiadaMetros: positivoOuNulo(m.comprimento_maior_enfiada),
      estiloProtecaoMultiplas: obterTipoMultiplasLocalizado(
        m.tipo_via_multiplas_enfiadas,
        idioma
      ),
      protecoesIntermediarias: positivoOuNulo(m.quantidade_costuras_intermediarias),
      protecoesParada: positivoOuNulo(m.quantidade_equipamentos_parada),
      tipoAncoragem: null,
      equipamentoMovel: equipOrig
        ? rastreador.resolver(esc.uid, "equipamento_recomendado", equipOrig)
        : null,
      conquistadores: m.conquistadores.map((c) => c.trim()).filter(Boolean),
      dataAbertura: textoOuNulo(m.data_abertura),
      dataManutencao: textoOuNulo(m.data_manutencao),
    };
  } else {
    const h = esc.highline!;
    resDescricaoPrincipal = rastreador.resolverComStatus(
      esc.uid,
      "descricao",
      h.descricao
    );
    const resAcesso = rastreador.resolverComStatus(
      esc.uid,
      "descricao_acesso",
      h.descricao_acesso
    );
    const htmlAcesso = renderizarMarkdownSeguroHtml(resAcesso.texto);
    if (htmlAcesso) {
      secoesExtras.push({
        titulo: dic.highlineAcessoTitulo,
        html: htmlAcesso,
        ...(resAcesso.emIdiomaOriginal ? { emIdiomaOriginal: true } : {}),
      });
    }
    const resAncoragem = rastreador.resolverComStatus(
      esc.uid,
      "descricao_ancoragem",
      h.descricao_ancoragem
    );
    const htmlAncoragem = renderizarMarkdownSeguroHtml(resAncoragem.texto);
    if (htmlAncoragem) {
      secoesExtras.push({
        titulo: dic.highlineAncoragemTitulo,
        html: htmlAncoragem,
        ...(resAncoragem.emIdiomaOriginal ? { emIdiomaOriginal: true } : {}),
      });
    }
    ficha = {
      destaque: h.destaque,
      equivalenciaGrau: null,
      grauBoulder: null,
      grauArtificial: null,
      exposicao: null,
      duracao: null,
      tipoParede: null,
      extensaoMetros: positivoOuNulo(h.distancia),
      alturaMetros: positivoOuNulo(h.altura),
      numeroEnfiadas: null,
      comprimentoMaiorEnfiadaMetros: null,
      estiloProtecaoMultiplas: null,
      protecoesIntermediarias: null,
      protecoesParada: null,
      tipoAncoragem: null,
      equipamentoMovel: null,
      conquistadores: h.conquistadores.map((c) => c.trim()).filter(Boolean),
      dataAbertura: textoOuNulo(h.data_abertura),
      dataManutencao: textoOuNulo(h.data_manutencao),
    };
  }

  const viasIrmasSetor: SubentidadeVitrine[] = [];
  for (const candidata of setorPai.escaladas) {
    if (candidata.uid === esc.uid) continue;
    const resumo = resumirEscaladaIrma(candidata, idioma);
    if (resumo) {
      viasIrmasSetor.push(resumo);
    }
  }

  const previaMapaEscalada =
    extrairPreviaMapaEscaladaVitrine({
      ...ctxMapa,
      idioma,
      resolverTextoPoi: (poiUid, textoOriginal) =>
        rastreador.resolver(poiUid, "texto_visivel", textoOriginal),
    }) ?? undefined;

  const htmlDesc = renderizarMarkdownSeguroHtml(resDescricaoPrincipal.texto);
  return {
    descricoesHtml: htmlDesc ? [htmlDesc] : [],
    descricoesEmIdiomaOriginal: htmlDesc
      ? [resDescricaoPrincipal.emIdiomaOriginal]
      : [],
    secoesExtras,
    textoResumoPlano: extrairResumoPlano([resDescricaoPrincipal.texto]),
    estatisticasModalidades: [],
    fichaTecnicaEscalada: ficha,
    previaMapaEscalada,
    viasIrmasSetor,
    transparenciaTraducao: rastreador.finalizarTransparencia(),
  };
}

interface ContextoSetorHierarquia {
  pico: Pico | null;
  grupo: Grupo | null;
  setor: Setor;
}

function listarHierarquiaCroqui(croqui: Croqui): {
  grupos: Grupo[];
  setores: ContextoSetorHierarquia[];
} {
  const grupos: Grupo[] = [];
  const setores: ContextoSetorHierarquia[] = [];
  const adicionarItens = (
    itens: Croqui["setores_ou_grupos"],
    pico: Pico | null
  ): void => {
    for (const item of itens) {
      if (item.setor?.conteudo) {
        setores.push({ pico, grupo: null, setor: item.setor.conteudo });
      } else if (item.grupo?.conteudo) {
        const grupo = item.grupo.conteudo;
        grupos.push(grupo);
        for (const arqSetor of grupo.setores) {
          if (arqSetor.conteudo) {
            setores.push({ pico, grupo, setor: arqSetor.conteudo });
          }
        }
      }
    }
  };

  if (croqui.setores_ou_grupos.length > 0) {
    adicionarItens(croqui.setores_ou_grupos, croqui.picos[0] ?? null);
  } else {
    for (const pico of croqui.picos) {
      adicionarItens(pico.setores_ou_grupos, pico);
    }
  }
  return { grupos, setores };
}

/**
 * Localiza uma entidade (`croqui`, `grupo`, `setor` ou `escalada`) pelo `uid` dentro do
 * pacote `Croqui` decodificado e extrai todos os metadados editoriais e técnicos para SSR,
 * aplicando localização de enums e overlay opcional de `PacoteTraducaoCroqui`.
 */
export function extrairDetalhesEntidadeBinaryPb(
  croqui: Croqui,
  tipo: ResumoEntidadeLink["tipo"],
  uid: string,
  opcoes: OpcoesExtracaoDetalhesVitrine = {}
): DetalhesEntidadeVitrine | null {
  const idioma = opcoes.idioma ?? "pt";
  const rastreador = new RastreadorTraducaoEntidade(
    croqui,
    idioma,
    opcoes.pacoteTraducao
  );

  if (tipo === "croqui") {
    return croqui.uid === uid
      ? extrairDetalhesCroqui(croqui, idioma, rastreador)
      : null;
  }

  const { grupos, setores } = listarHierarquiaCroqui(croqui);

  if (tipo === "grupo") {
    const grupo = grupos.find((g) => g.uid === uid);
    return grupo ? extrairDetalhesGrupo(croqui, grupo, idioma, rastreador) : null;
  }

  if (tipo === "setor") {
    const ctxSetor = setores.find((s) => s.setor.uid === uid);
    return ctxSetor
      ? extrairDetalhesSetor(croqui, ctxSetor.setor, idioma, rastreador)
      : null;
  }

  for (const ctxSetor of setores) {
    const esc = ctxSetor.setor.escaladas.find((e) => e.uid === uid);
    if (
      esc &&
      (esc.via_esportiva ||
        esc.via_movel ||
        esc.boulder ||
        esc.via_multiplas_enfiadas ||
        esc.highline)
    ) {
      return extrairDetalhesEscalada(
        {
          croqui,
          picoPai: ctxSetor.pico,
          grupoPai: ctxSetor.grupo,
          setorPai: ctxSetor.setor,
          escalada: esc,
        },
        idioma,
        rastreador
      );
    }
  }
  return null;
}
