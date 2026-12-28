// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  FonteMidia_Enum,
  MidiaBeta,
} from "../../../aresta_api/proto/generated/ts/beta.ts";
import {
  Croqui,
  Escalada,
  Grupo,
  LinhaTrajeto_EstiloTraco,
  Mapa,
  Mapa_PontoDeInteresse,
  NoTrajeto_TipoNo,
  Pico,
  Setor,
} from "../../../aresta_api/proto/generated/ts/croqui.ts";
import { URL_BASE_SERVING_CDN_V4 } from "./cliente_serving_cdn.ts";
import { IdiomaOficialAresta } from "../../../aresta_api/openapi/generated/ts/idiomas_oficiais.ts";
import { obterDicionarioVitrine } from "./i18n_vitrine.ts";

/** Janela retangular nítida da máscara SVG de *spotlight* sobre um mapa compartilhado. */
export interface JanelaSpotlightMapa {
  x: number;
  y: number;
  largura: number;
  altura: number;
  raioBorda: number;
  desfoque: number;
}

/** Marcador semântico posicionado ao longo de uma `LinhaTrajeto`. */
export interface MarcadorLinhaSvgVitrine {
  x: number;
  y: number;
  anguloGraus: number;
  tipo: NoTrajeto_TipoNo;
  rotulo: string;
  raio: number;
  tamanhoFonte: number;
}

/** Elemento vetorial estático destacado sobre a foto da escalada na vitrine web. */
export type ElementoDestaqueMapaVitrine =
  | {
      tipo: "linha";
      caminhoSvg: string;
      estilo: LinhaTrajeto_EstiloTraco;
      espessura: number;
      corBase: string;
      corDestaque: string;
      marcadores: MarcadorLinhaSvgVitrine[];
    }
  | {
      tipo: "circulo";
      cx: number;
      cy: number;
      raio: number;
      corBase: string;
      corDestaque: string;
      preenchido: boolean;
      textoVisivel: string | null;
      tamanhoFonte: number;
    }
  | {
      tipo: "retangulo";
      cx: number;
      cy: number;
      largura: number;
      altura: number;
      anguloGraus: number;
      corBase: string;
      corDestaque: string;
      preenchido: boolean;
      textoVisivel: string | null;
      tamanhoFonte: number;
    }
  | {
      tipo: "poligono";
      pontosSvg: string;
      centroX: number;
      centroY: number;
      corBase: string;
      corDestaque: string;
      preenchido: boolean;
      textoVisivel: string | null;
      tamanhoFonte: number;
    };

/** Metadados completos para renderização SSR de 1 único mapa estático na página da escalada. */
export interface PreviaMapaEscaladaVitrine {
  urlImagem: string;
  larguraMapa: number;
  alturaMapa: number;
  janelaSpotlight: JanelaSpotlightMapa | null;
  elementosDestaque: ElementoDestaqueMapaVitrine[];
  textoBarraConversao: string;
  totalMapasExtrasEscalada: number;
  totalOutrosMapasSetor: number;
  totalBetas: number;
}

/** Metadados para o banner horizontal escurecido (`MapaThumbnail`) em Pico, Grupo e Setor. */
export interface BannerMapaThumbnailVitrine {
  urlImagemFundo: string;
  totalMapasInterativos: number;
  textoBotao: string;
}

/** Contexto hierárquico de uma escalada dentro do `Croqui` para seleção do mapa principal. */
export interface ContextoExtracaoPreviaEscalada {
  croqui: Croqui;
  picoPai?: Pico | null;
  grupoPai: Grupo | null;
  setorPai: Setor;
  escalada: Escalada;
  idioma?: IdiomaOficialAresta;
  resolverTextoPoi?: (uid: string, textoOriginal: string) => string;
}

const FONTES_VIDEO_BETA = new Set<number>([
  FonteMidia_Enum.YOUTUBE,
  FonteMidia_Enum.INSTAGRAM,
  FonteMidia_Enum.TIKTOK,
  FonteMidia_Enum.FACEBOOK,
]);

interface EnvelopeCaixa {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

class AcumuladorEnvelope {
  private atual: EnvelopeCaixa | null = null;

  incluirCaixa(minX: number, minY: number, maxX: number, maxY: number): void {
    if (!this.atual) {
      this.atual = { minX, minY, maxX, maxY };
      return;
    }
    this.atual.minX = Math.min(this.atual.minX, minX);
    this.atual.minY = Math.min(this.atual.minY, minY);
    this.atual.maxX = Math.max(this.atual.maxX, maxX);
    this.atual.maxY = Math.max(this.atual.maxY, maxY);
  }

  incluirPontoComRaio(x: number, y: number, raio: number): void {
    this.incluirCaixa(x - raio, y - raio, x + raio, y + raio);
  }

  obter(): EnvelopeCaixa | null {
    return this.atual;
  }
}

function normalizarCaminhoRelativo(caminho: string): string {
  return caminho.trim().replace(/^(?:\.\/|\/)+/, "");
}

function indexarHashesArquivosExternos(
  croqui: Croqui
): ReadonlyMap<string, string> {
  const indice = new Map<string, string>();
  for (const arq of croqui.arquivos_externos) {
    const caminho = normalizarCaminhoRelativo(arq.caminho);
    const sha256 = arq.checksum_sha256.trim();
    if (caminho && sha256) {
      indice.set(caminho, sha256);
    }
  }
  return indice;
}

function resolverUrlComIndice(
  idSlug: string,
  indiceHashes: ReadonlyMap<string, string>,
  caminhoRelativo: string
): string | null {
  const slug = idSlug.trim();
  const caminho = normalizarCaminhoRelativo(caminhoRelativo);
  if (!slug || !caminho) {
    return null;
  }
  const sha256 = indiceHashes.get(caminho);
  if (!sha256) {
    return null;
  }
  const caminhoCodificado = caminho
    .split("/")
    .map((segmento) => encodeURIComponent(segmento))
    .join("/");
  return `${URL_BASE_SERVING_CDN_V4}/${encodeURIComponent(slug)}/${caminhoCodificado}?v=${encodeURIComponent(sha256)}`;
}

/**
 * Resolve uma imagem relativa do croqui para sua URL pública imutável na CDN com `?v=<checksum_sha256>`,
 * retornando `null` (Fail-Fast, sem fallback não-versionado) caso falte `id_slug` ou hash em `arquivos_externos`.
 */
export function resolverUrlImagemServingComSha256(
  croqui: Croqui,
  caminhoRelativo: string
): string | null {
  return resolverUrlComIndice(
    croqui.id,
    indexarHashesArquivosExternos(croqui),
    caminhoRelativo
  );
}

function normalizarCorHexPoi(corBruta: string): string {
  const limpa = corBruta.trim().replace(/^#/, "").toUpperCase();
  if (/^[0-9A-F]{6}$/.test(limpa)) {
    return `#${limpa}`;
  }
  if (/^[0-9A-F]{8}$/.test(limpa)) {
    return `#${limpa.slice(2)}`;
  }
  return "#FFD600";
}

function obterCorDestaqueHex(corBase: string): string {
  return corBase === "#FFD600" ? "#FF6D00" : "#FFD600";
}

function textoVisivelOuNulo(texto: string): string | null {
  const limpo = texto.trim();
  return limpo ? limpo : null;
}

function converterPontoDeInteresse(
  ponto: Mapa_PontoDeInteresse,
  envelope: AcumuladorEnvelope,
  resolverTextoPoi?: (uid: string, textoOriginal: string) => string
): ElementoDestaqueMapaVitrine | null {
  const corBase = normalizarCorHexPoi(ponto.cor);
  const corDestaque = obterCorDestaqueHex(corBase);
  const textoResolvido =
    resolverTextoPoi && ponto.uid.trim() && ponto.texto_visivel.trim()
      ? resolverTextoPoi(ponto.uid.trim(), ponto.texto_visivel)
      : ponto.texto_visivel;
  const textoVisivel = textoVisivelOuNulo(textoResolvido);
  const tamanhoFontePoi = ponto.tamanho_fonte > 0 ? ponto.tamanho_fonte : 14;

  if (ponto.linha) {
    const espessura = ponto.linha.espessura > 0 ? ponto.linha.espessura : 3;
    const compilado = ponto.linha.compilado;
    if (compilado && compilado.caminho_svg.trim()) {
      const caminhoSvg = compilado.caminho_svg.trim();
      const marcadores: MarcadorLinhaSvgVitrine[] = [];
      for (const m of compilado.marcadores) {
        if (m.tipo === NoTrajeto_TipoNo.PASSAGEM) continue;
        const raio = m.raio > 0 ? m.raio : 12;
        envelope.incluirPontoComRaio(m.x, m.y, raio);
        marcadores.push({
          x: m.x,
          y: m.y,
          anguloGraus: m.angulo_graus_x100 / 100,
          tipo: m.tipo,
          rotulo: m.rotulo.trim(),
          raio,
          tamanhoFonte: m.tamanho_fonte > 0 ? m.tamanho_fonte : 8,
        });
      }

      const caixa = compilado.caixa_delimitadora;
      if (caixa && (caixa.comprimento > 0 || caixa.largura > 0)) {
        envelope.incluirCaixa(
          caixa.x - caixa.comprimento / 2,
          caixa.y - caixa.largura / 2,
          caixa.x + caixa.comprimento / 2,
          caixa.y + caixa.largura / 2
        );
      } else {
        const numeros = Array.from(
          caminhoSvg.matchAll(/-?\d+(?:\.\d+)?/g),
          (par) => Number(par[0])
        );
        for (let i = 0; i + 1 < numeros.length; i += 2) {
          envelope.incluirPontoComRaio(numeros[i], numeros[i + 1], espessura);
        }
      }

      return {
        tipo: "linha",
        caminhoSvg,
        estilo: ponto.linha.estilo,
        espessura,
        corBase,
        corDestaque,
        marcadores,
      };
    }

    const nos = ponto.linha.conteudo?.nos ?? [];
    if (nos.length >= 2) {
      const caminhoSvg = nos
        .map((n, idx) => `${idx === 0 ? "M" : "L"} ${n.x} ${n.y}`)
        .join(" ");
      const marcadores: MarcadorLinhaSvgVitrine[] = [];
      for (const n of nos) {
        const raioNo = n.raio > 0 ? n.raio : 12;
        envelope.incluirPontoComRaio(
          n.x,
          n.y,
          n.tipo === NoTrajeto_TipoNo.PASSAGEM ? espessura : raioNo
        );
        if (n.tipo === NoTrajeto_TipoNo.PASSAGEM) continue;
        marcadores.push({
          x: n.x,
          y: n.y,
          anguloGraus: 0,
          tipo: n.tipo,
          rotulo: n.rotulo.trim(),
          raio: raioNo,
          tamanhoFonte: n.tamanho_fonte > 0 ? n.tamanho_fonte : 8,
        });
      }

      return {
        tipo: "linha",
        caminhoSvg,
        estilo: ponto.linha.estilo,
        espessura,
        corBase,
        corDestaque,
        marcadores,
      };
    }
  }

  if (ponto.circulo && ponto.circulo.raio > 0) {
    const c = ponto.circulo;
    envelope.incluirPontoComRaio(c.x, c.y, c.raio);
    return {
      tipo: "circulo",
      cx: c.x,
      cy: c.y,
      raio: c.raio,
      corBase,
      corDestaque,
      preenchido: ponto.preenchido,
      textoVisivel,
      tamanhoFonte: tamanhoFontePoi,
    };
  }

  if (ponto.quadrado && ponto.quadrado.lado > 0) {
    const q = ponto.quadrado;
    envelope.incluirPontoComRaio(q.x, q.y, q.lado / 2);
    return {
      tipo: "retangulo",
      cx: q.x,
      cy: q.y,
      largura: q.lado,
      altura: q.lado,
      anguloGraus: 0,
      corBase,
      corDestaque,
      preenchido: ponto.preenchido,
      textoVisivel,
      tamanhoFonte: tamanhoFontePoi,
    };
  }

  if (
    ponto.retangulo &&
    ponto.retangulo.comprimento > 0 &&
    ponto.retangulo.largura > 0
  ) {
    const r = ponto.retangulo;
    const anguloGraus = r.angulo_graus_x100 / 100;
    const rad = (Math.abs(anguloGraus) * Math.PI) / 180;
    const meiaLarg =
      (r.comprimento * Math.abs(Math.cos(rad)) +
        r.largura * Math.abs(Math.sin(rad))) /
      2;
    const meiaAlt =
      (r.comprimento * Math.abs(Math.sin(rad)) +
        r.largura * Math.abs(Math.cos(rad))) /
      2;
    envelope.incluirCaixa(
      r.x - meiaLarg,
      r.y - meiaAlt,
      r.x + meiaLarg,
      r.y + meiaAlt
    );
    return {
      tipo: "retangulo",
      cx: r.x,
      cy: r.y,
      largura: r.comprimento,
      altura: r.largura,
      anguloGraus,
      corBase,
      corDestaque,
      preenchido: ponto.preenchido,
      textoVisivel,
      tamanhoFonte: tamanhoFontePoi,
    };
  }

  if (ponto.poligono && ponto.poligono.coordenadas.length >= 6) {
    const coords = ponto.poligono.coordenadas;
    const vertices: Array<[number, number]> = [];
    let somaX = 0;
    let somaY = 0;
    for (let i = 0; i + 1 < coords.length; i += 2) {
      const px = coords[i];
      const py = coords[i + 1];
      vertices.push([px, py]);
      somaX += px;
      somaY += py;
      envelope.incluirPontoComRaio(px, py, 2);
    }
    return {
      tipo: "poligono",
      pontosSvg: vertices.map(([px, py]) => `${px},${py}`).join(" "),
      centroX: Math.round(somaX / vertices.length),
      centroY: Math.round(somaY / vertices.length),
      corBase,
      corDestaque,
      preenchido: ponto.preenchido,
      textoVisivel,
      tamanhoFonte: tamanhoFontePoi,
    };
  }

  return null;
}

function selecionarPontosDaEscaladaNoMapa(
  mapa: Mapa,
  escaladaUid: string,
  ehMapaProprioEscalada: boolean
): Mapa_PontoDeInteresse[] {
  const referenciasVia = mapa.referencias.filter(
    (ref) => ref.alvo_uid.trim() === escaladaUid
  );
  if (referenciasVia.length === 0 && ehMapaProprioEscalada) {
    return mapa.pontos_de_interesse;
  }

  const uidsAlvo = new Set<string>();
  const idsAlvo = new Set<string>();
  for (const ref of referenciasVia) {
    for (const pUid of ref.pontos_uids) {
      if (pUid.trim()) uidsAlvo.add(pUid.trim());
    }
    for (const idLegado of ref.ids) {
      if (idLegado.trim()) idsAlvo.add(idLegado.trim());
    }
  }

  return mapa.pontos_de_interesse.filter(
    (p) =>
      (p.uid.trim() !== "" && uidsAlvo.has(p.uid.trim())) ||
      (p.id.trim() !== "" && idsAlvo.has(p.id.trim()))
  );
}

function calcularJanelaSpotlight(
  larguraMapa: number,
  alturaMapa: number,
  envelope: EnvelopeCaixa
): JanelaSpotlightMapa {
  const margem = Math.max(
    48,
    Math.round(Math.max(larguraMapa, alturaMapa) * 0.08)
  );
  const x = Math.max(0, Math.floor(envelope.minX - margem));
  const y = Math.max(0, Math.floor(envelope.minY - margem));
  const xMax = Math.min(larguraMapa, Math.ceil(envelope.maxX + margem));
  const yMax = Math.min(alturaMapa, Math.ceil(envelope.maxY + margem));

  return {
    x,
    y,
    largura: Math.max(1, xMax - x),
    altura: Math.max(1, yMax - y),
    raioBorda: Math.round(Math.max(24, margem * 0.6)),
    desfoque: Math.round(Math.max(14, margem * 0.35)),
  };
}

function formatarSufixoBetas(
  betas: MidiaBeta[],
  idioma: IdiomaOficialAresta
): string {
  const total = betas.length;
  if (total === 0) {
    return "";
  }
  const todosVideos = betas.every((b) => FONTES_VIDEO_BETA.has(b.fonte));
  return obterDicionarioVitrine(idioma).formatarSufixoBetas(total, todosVideos);
}

function formatarTextoBarraConversaoEscalada(
  mapasExtrasEscalada: number,
  outrosMapasSetor: number,
  betas: MidiaBeta[],
  idioma: IdiomaOficialAresta
): string {
  const dic = obterDicionarioVitrine(idioma);
  const sufixoBeta = formatarSufixoBetas(betas, idioma);
  if (mapasExtrasEscalada >= 1) {
    return dic.barraConversaoMapasEscalada(mapasExtrasEscalada, sufixoBeta);
  }
  if (outrosMapasSetor >= 1) {
    return dic.barraConversaoMapasSetor(outrosMapasSetor, sufixoBeta);
  }
  return dic.barraConversaoViasVizinhas(sufixoBeta);
}

interface MapaResolvido {
  mapa: Mapa;
  caminhoNormalizado: string;
  urlImagem: string;
  ehMapaProprioEscalada: boolean;
}

function tentarResolverMapa(
  idSlug: string,
  indiceHashes: ReadonlyMap<string, string>,
  mapa: Mapa,
  ehMapaProprioEscalada: boolean
): MapaResolvido | null {
  if (mapa.largura_mapa <= 0 || mapa.altura_mapa <= 0) {
    return null;
  }
  const urlImagem = resolverUrlComIndice(
    idSlug,
    indiceHashes,
    mapa.caminho_imagem_mapa
  );
  if (!urlImagem) {
    return null;
  }
  return {
    mapa,
    caminhoNormalizado: normalizarCaminhoRelativo(mapa.caminho_imagem_mapa),
    urlImagem,
    ehMapaProprioEscalada,
  };
}

/**
 * Seleciona deterministicamente 1 único mapa estático para a escalada (`Escalada.mapas` ->
 * `Setor.mapas` -> `Grupo.mapas` -> `Pico.mapas_gerais`), extraindo os vetores SVG, a janela de
 * *spotlight* e a frase de conversão com singular/plural e contagem de vídeos de beta.
 */
export function extrairPreviaMapaEscaladaVitrine(
  ctx: ContextoExtracaoPreviaEscalada
): PreviaMapaEscaladaVitrine | null {
  const indiceHashes = indexarHashesArquivosExternos(ctx.croqui);
  const idSlug = ctx.croqui.id;
  const uidEscalada = ctx.escalada.uid.trim();

  const candidatosEscalada: MapaResolvido[] = [];
  for (const m of ctx.escalada.mapas) {
    const resolvido = tentarResolverMapa(idSlug, indiceHashes, m, true);
    if (resolvido) {
      candidatosEscalada.push(resolvido);
    }
  }

  const mapasGeraisCroqui =
    ctx.croqui.mapas_gerais?.conteudo?.mapas ??
    ctx.picoPai?.mapas_gerais?.conteudo?.mapas ??
    [];
  const mapasHierarquia = [
    ...ctx.setorPai.mapas,
    ...(ctx.grupoPai ? ctx.grupoPai.mapas : []),
    ...mapasGeraisCroqui,
  ];
  const candidatosHierarquia: MapaResolvido[] = [];
  for (const m of mapasHierarquia) {
    const referenciaVia = m.referencias.some(
      (r) => r.alvo_uid.trim() === uidEscalada
    );
    if (!referenciaVia) continue;
    const resolvido = tentarResolverMapa(idSlug, indiceHashes, m, false);
    if (resolvido) {
      candidatosHierarquia.push(resolvido);
    }
  }

  const selecionado = candidatosEscalada[0] ?? candidatosHierarquia[0];
  if (!selecionado) {
    return null;
  }

  const caminhosMapasDaEscalada = new Set<string>();
  for (const c of candidatosEscalada) {
    caminhosMapasDaEscalada.add(c.caminhoNormalizado);
  }
  for (const c of candidatosHierarquia) {
    caminhosMapasDaEscalada.add(c.caminhoNormalizado);
  }
  const totalMapasExtrasEscalada = caminhosMapasDaEscalada.size - 1;

  const caminhosOutrosMapasSetor = new Set<string>();
  for (const m of ctx.setorPai.mapas) {
    const resolvido = tentarResolverMapa(idSlug, indiceHashes, m, false);
    if (
      resolvido &&
      resolvido.caminhoNormalizado !== selecionado.caminhoNormalizado
    ) {
      caminhosOutrosMapasSetor.add(resolvido.caminhoNormalizado);
    }
  }
  const totalOutrosMapasSetor = caminhosOutrosMapasSetor.size;

  const pontosDaVia = selecionarPontosDaEscaladaNoMapa(
    selecionado.mapa,
    uidEscalada,
    selecionado.ehMapaProprioEscalada
  );
  const acumuladorEnvelope = new AcumuladorEnvelope();
  const elementosDestaque: ElementoDestaqueMapaVitrine[] = [];
  for (const p of pontosDaVia) {
    const el = converterPontoDeInteresse(
      p,
      acumuladorEnvelope,
      ctx.resolverTextoPoi
    );
    if (el) {
      elementosDestaque.push(el);
    }
  }

  const possuiOutrasReferencias = selecionado.mapa.referencias.some(
    (r) => r.alvo_uid.trim() !== "" && r.alvo_uid.trim() !== uidEscalada
  );
  const deveAplicarSpotlight =
    !selecionado.ehMapaProprioEscalada || possuiOutrasReferencias;
  const envelopeFinal = acumuladorEnvelope.obter();
  const janelaSpotlight =
    deveAplicarSpotlight && envelopeFinal
      ? calcularJanelaSpotlight(
          selecionado.mapa.largura_mapa,
          selecionado.mapa.altura_mapa,
          envelopeFinal
        )
      : null;

  return {
    urlImagem: selecionado.urlImagem,
    larguraMapa: selecionado.mapa.largura_mapa,
    alturaMapa: selecionado.mapa.altura_mapa,
    janelaSpotlight,
    elementosDestaque,
    textoBarraConversao: formatarTextoBarraConversaoEscalada(
      totalMapasExtrasEscalada,
      totalOutrosMapasSetor,
      ctx.escalada.betas,
      ctx.idioma ?? "pt"
    ),
    totalMapasExtrasEscalada,
    totalOutrosMapasSetor,
    totalBetas: ctx.escalada.betas.length,
  };
}

function construirBannerEscopo(
  croqui: Croqui,
  mapasEscopo: Mapa[],
  caminhosCapasPreferenciais: string[],
  substantivoEscopo: "pico" | "grupo" | "setor",
  idioma: IdiomaOficialAresta = "pt"
): BannerMapaThumbnailVitrine | null {
  const indiceHashes = indexarHashesArquivosExternos(croqui);
  const urlsMapasUnicos = new Map<string, string>();

  for (const m of mapasEscopo) {
    const resolvido = tentarResolverMapa(croqui.id, indiceHashes, m, false);
    if (resolvido && !urlsMapasUnicos.has(resolvido.caminhoNormalizado)) {
      urlsMapasUnicos.set(resolvido.caminhoNormalizado, resolvido.urlImagem);
    }
  }

  const totalMapasInterativos = urlsMapasUnicos.size;
  if (totalMapasInterativos === 0) {
    return null;
  }

  let urlImagemFundo: string | null = null;
  for (const capa of caminhosCapasPreferenciais) {
    const urlCapa = resolverUrlComIndice(croqui.id, indiceHashes, capa);
    if (urlCapa) {
      urlImagemFundo = urlCapa;
      break;
    }
  }
  const primeiraUrlMapa = urlsMapasUnicos.values().next().value!;

  const textoBotao = obterDicionarioVitrine(idioma).botaoMapaInterativo(
    substantivoEscopo,
    totalMapasInterativos
  );

  return {
    urlImagemFundo: urlImagemFundo ?? primeiraUrlMapa,
    totalMapasInterativos,
    textoBotao,
  };
}

function coletarMapasSetor(setor: Setor): Mapa[] {
  return [...setor.mapas, ...setor.escaladas.flatMap((e) => e.mapas)];
}

/** Extrai o banner escurecido `MapaThumbnail` de um `Setor` (com singular/plural). */
export function extrairBannerMapaThumbnailSetor(
  croqui: Croqui,
  setor: Setor,
  idioma: IdiomaOficialAresta = "pt"
): BannerMapaThumbnailVitrine | null {
  return construirBannerEscopo(
    croqui,
    coletarMapasSetor(setor),
    [setor.caminho_imagem_capa],
    "setor",
    idioma
  );
}

/** Extrai o banner escurecido `MapaThumbnail` de um `Grupo` (com singular/plural). */
export function extrairBannerMapaThumbnailGrupo(
  croqui: Croqui,
  grupo: Grupo,
  idioma: IdiomaOficialAresta = "pt"
): BannerMapaThumbnailVitrine | null {
  const setoresFilhos: Setor[] = [];
  for (const arqSetor of grupo.setores) {
    if (arqSetor.conteudo) {
      setoresFilhos.push(arqSetor.conteudo);
    }
  }
  const mapas = [
    ...grupo.mapas,
    ...setoresFilhos.flatMap((s) => coletarMapasSetor(s)),
  ];
  const capasPreferenciais = [
    grupo.caminho_imagem_capa,
    ...grupo.mapas.map((m) => m.caminho_imagem_mapa),
    ...setoresFilhos.map((s) => s.caminho_imagem_capa),
  ];
  return construirBannerEscopo(croqui, mapas, capasPreferenciais, "grupo", idioma);
}

/** Extrai o banner escurecido `MapaThumbnail` de um `Pico` / `Croqui` (com suporte v4 raiz + legado). */
export function extrairBannerMapaThumbnailPico(
  croqui: Croqui,
  idioma: IdiomaOficialAresta = "pt"
): BannerMapaThumbnailVitrine | null {
  const mapas: Mapa[] = [];
  const capasPreferenciais: string[] = [];

  const geraisRaiz = croqui.mapas_gerais?.conteudo?.mapas ?? [];
  mapas.push(...geraisRaiz);
  capasPreferenciais.push(...geraisRaiz.map((m) => m.caminho_imagem_mapa));

  const processarSetoresOuGrupos = (
    itens: Croqui["setores_ou_grupos"]
  ): void => {
    for (const item of itens) {
      if (item.setor?.conteudo) {
        const s = item.setor.conteudo;
        capasPreferenciais.push(s.caminho_imagem_capa);
        mapas.push(...coletarMapasSetor(s));
      } else if (item.grupo?.conteudo) {
        const g = item.grupo.conteudo;
        capasPreferenciais.push(g.caminho_imagem_capa);
        mapas.push(...g.mapas);
        for (const arqSetor of g.setores) {
          if (arqSetor.conteudo) {
            capasPreferenciais.push(arqSetor.conteudo.caminho_imagem_capa);
            mapas.push(...coletarMapasSetor(arqSetor.conteudo));
          }
        }
      }
    }
  };

  const possuiRaizV4 =
    geraisRaiz.length > 0 || croqui.setores_ou_grupos.length > 0;
  if (croqui.setores_ou_grupos.length > 0) {
    processarSetoresOuGrupos(croqui.setores_ou_grupos);
  }
  if (!possuiRaizV4) {
    for (const pico of croqui.picos) {
      const gerais = pico.mapas_gerais?.conteudo?.mapas ?? [];
      mapas.push(...gerais);
      capasPreferenciais.push(...gerais.map((m) => m.caminho_imagem_mapa));
      processarSetoresOuGrupos(pico.setores_ou_grupos);
    }
  }

  return construirBannerEscopo(croqui, mapas, capasPreferenciais, "pico", idioma);
}
