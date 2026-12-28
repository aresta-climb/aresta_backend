// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  CATALOGO_IDIOMAS_OFICIAIS_ARESTA,
  IDIOMAS_OFICIAIS_ARESTA,
  IdiomaOficialAresta,
  MetadadosIdiomaAresta,
} from "../../../aresta_api/openapi/generated/ts/idiomas_oficiais.ts";
import { ResumoEntidadeLink } from "../../../aresta_api/openapi/generated/ts/app_links.ts";

const DOMINIO_VITRINE_CANONICO = "https://arestaclimb.com";
const REGEX_BCP47_SEGURO = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;
const IDIOMAS_RTL_CONHECIDOS = new Set(["ar", "he", "fa", "ur"]);

const MAPA_METADADOS_POR_IDIOMA = new Map<
  IdiomaOficialAresta,
  MetadadosIdiomaAresta
>(CATALOGO_IDIOMAS_OFICIAIS_ARESTA.map((m) => [m.codigo_base, m]));

const SET_PREFIXOS_LOCALIZADOS = new Set<string>(
  CATALOGO_IDIOMAS_OFICIAIS_ARESTA.filter((m) => m.prefixo_web.length > 0).map(
    (m) => m.codigo_base,
  ),
);

/** Dicionário completo de interface da vitrine web e deep-links nos 9 idiomas oficiais. */
export interface DicionarioVitrine {
  nomeSite: string;
  logoAria: string;
  alternarTemaAria: string;
  rotuloCroquis: string;
  conhecerAppLongo: string;
  conhecerAppCurto: string;
  seletorIdiomaAria: string;
  rodapeTexto: string;
  rodapeExplorarCroquis: string;
  disponivelNa: string;
  baixarAppStoreAria: string;
  baixarGooglePlayAria: string;
  navegacaoEstruturalAria: string;
  mapaInterativo: string;
  grauProjeto: string;
  // Modalidades e tipos
  tipoCroqui: string;
  tipoGrupo: string;
  tipoSetor: string;
  tipoEscalada: string;
  tipoBoulder: string;
  tipoHighline: string;
  modalidadeEsportiva: string;
  modalidadeTradicional: string;
  modalidadeBoulder: string;
  modalidadeMultiplas: string;
  modalidadeHighline: string;
  contadorEsportivas: string;
  contadorTradicionais: string;
  contadorBoulders: string;
  contadorMultiplas: string;
  contadorHighlines: string;
  // Inclinação e proteção
  paredePositivo: string;
  paredeVertical: string;
  paredeNegativo: string;
  protecaoTodaFixa: string;
  protecaoMista: string;
  protecaoTodaMovel: string;
  // Seções de páginas e Highline
  secaoRegrasTitulo: string;
  secaoExplorarTitulo: string;
  secaoComunidadeTitulo: string;
  highlineAcessoTitulo: string;
  highlineAncoragemTitulo: string;
  // Página índice (/croquis)
  tituloIndice: string;
  descricaoIndice: (totalCroquis: number, totalEscaladas: number) => string;
  heroIndiceTitulo: string;
  heroIndiceSubtitulo: string;
  pesquisarCatalogoAria: string;
  placeholderBusca: string;
  filtrarPorEstadoAria: string;
  formatarTodosFiltro: (total: number) => string;
  estadoOutros: string;
  paisPadrao: string;
  formatarContagemSetores: (n: number) => string;
  formatarContagemEscaladas: (n: number) => string;
  formatarContagemGuias: (n: number) => string;
  estadoVazioCatalogo: string;
  mapaPicosAria: string;
  buscaSemResultados: string;
  buscaRotuloCroqui: string;
  buscaTipos: Record<"croqui" | "grupo" | "setor" | "escalada", string>;
  popupVerGuia: string;
  // Página de entidade
  tituloCroquiOg: (nome: string) => string;
  tituloEntidadeGrauOg: (nome: string, grau: string, croqui: string) => string;
  tituloEntidadeOg: (nome: string, croqui: string) => string;
  subtituloGraduacao: (grau: string) => string;
  metaModalidade: (mod: string) => string;
  metaSetor: (nome: string) => string;
  metaGrupo: (nome: string) => string;
  metaCroqui: (nome: string) => string;
  metaLocal: (local: string) => string;
  sufixoDescricaoOg: string;
  bannerAppAria: string;
  bannerAppTopo: string;
  bannerAppDesc: string;
  jaTemApp: string;
  abrirNoApp: string;
  cardCroquiTitulo: (nome: string) => string;
  cardCroquiSub: string;
  cardGrupoTitulo: (nome: string) => string;
  cardGrupoSub: string;
  cardSetorTitulo: (nome: string) => string;
  cardSetorSub: string;
  cardGraduacaoTitulo: (grau: string) => string;
  cardGraduacaoSub: string;
  cardModalidadeTitulo: (mod: string) => string;
  cardModalidadeSub: string;
  cardMapsTitulo: string;
  cardMapsSub: string;
  cardLocalizacaoTitulo: (local: string) => string;
  cardLocalizacaoSub: string;
  // Subentidades
  tituloSubentidadesCroqui: (n: number) => string;
  tituloSubentidadesGrupo: (n: number) => string;
  tituloSubentidadesSetor: (n: number) => string;
  tituloViasIrmas: (n: number) => string;
  subtituloSubentidades: string;
  metaSubGrupo: string;
  metaSubSetor: string;
  metaSubSetorComGrupo: (grupo: string) => string;
  // Ficha técnica e blocos enriquecidos
  resumoLogisticaAria: string;
  logisticaSinalCelular: string;
  logisticaCriancas: string;
  logisticaBebes: string;
  fichaTecnicaAria: string;
  fichaTecnicaTitulo: string;
  seloDestaqueSetor: string;
  fichaEquivalenciaGrau: string;
  fichaGrauBr: string;
  fichaGrauFr: string;
  fichaGrauYds: string;
  fichaGrauVScale: string;
  fichaGrauArtificial: string;
  fichaInclinacaoParede: string;
  fichaExtensao: string;
  fichaAltura: string;
  fichaEnfiadas: string;
  formatarMaiorEnfiada: (m: number) => string;
  fichaEstiloProtecao: string;
  fichaProtecoesFixas: string;
  formatarProtecoesIntermediarias: (n: number) => string;
  formatarProtecoesParada: (n: number) => string;
  fichaAncoragem: string;
  fichaEquipamentoMovel: string;
  fichaExposicao: string;
  fichaDuracao: string;
  fichaConquista: string;
  fichaDataAbertura: string;
  fichaUltimaManutencao: string;
  secaoSobreAria: string;
  secaoSobreTitulo: string;
  secaoInstitucionalAria: string;
  secaoInstitucionalTitulo: string;
  rotuloCreditosGuia: string;
  rotuloAssociacaoLocal: string;
  rotuloApoioLocal: string;
  // Mapas e betas
  formatarSufixoBetas: (total: number, todosVideos: boolean) => string;
  barraConversaoMapasEscalada: (extras: number, sufixoBeta: string) => string;
  barraConversaoMapasSetor: (extras: number, sufixoBeta: string) => string;
  barraConversaoViasVizinhas: (sufixoBeta: string) => string;
  botaoMapaInterativo: (escopo: "pico" | "grupo" | "setor", total: number) => string;
  altMapaEscalada: (nome: string, croqui: string) => string;
  // Transparência de tradução
  avisoTraducaoIa: string;
  avisoTraducaoDesatualizada: string;
  avisoConteudoOriginal: (siglaIdiomaOriginal: string) => string;
  // 404
  erro404TituloAba: string;
  erro404Badge: string;
  erro404Titulo: string;
  erro404Descricao: string;
  erro404BotaoExplorar: string;
}

const DICIONARIOS_VITRINE: Record<IdiomaOficialAresta, DicionarioVitrine> = {
  pt: {
    nomeSite: "Aresta Croquis de Escalada",
    logoAria: "Aresta Climb - Início",
    alternarTemaAria: "Alternar tema claro e escuro",
    rotuloCroquis: "Croquis",
    conhecerAppLongo: "Conhecer o App ↗",
    conhecerAppCurto: "App ↗",
    seletorIdiomaAria: "Selecionar idioma",
    rodapeTexto: "© 2026 Aresta Climb · Croquis de escalada 100% offline",
    rodapeExplorarCroquis: "Explorar Croquis",
    disponivelNa: "Disponível na",
    baixarAppStoreAria: "Baixar na Apple App Store",
    baixarGooglePlayAria: "Baixar no Google Play",
    navegacaoEstruturalAria: "Navegação estrutural",
    mapaInterativo: "Mapa interativo",
    grauProjeto: "Projeto",
    tipoCroqui: "Croqui de Escalada",
    tipoGrupo: "Grupo de Setores",
    tipoSetor: "Setor de Escalada",
    tipoEscalada: "Via de Escalada",
    tipoBoulder: "Boulder",
    tipoHighline: "Highline",
    modalidadeEsportiva: "Esportiva",
    modalidadeTradicional: "Tradicional",
    modalidadeBoulder: "Boulder",
    modalidadeMultiplas: "Múltiplas enfiadas",
    modalidadeHighline: "Highline",
    contadorEsportivas: "Esportivas",
    contadorTradicionais: "Tradicional / Móvel",
    contadorBoulders: "Boulders",
    contadorMultiplas: "Múltiplas enfiadas",
    contadorHighlines: "Highlines",
    paredePositivo: "Positivo",
    paredeVertical: "Vertical",
    paredeNegativo: "Negativo",
    protecaoTodaFixa: "Toda fixa",
    protecaoMista: "Mista (fixa e móvel)",
    protecaoTodaMovel: "Toda em móvel",
    secaoRegrasTitulo: "Regras",
    secaoExplorarTitulo: "Explorar",
    secaoComunidadeTitulo: "Comunidade",
    highlineAcessoTitulo: "Acesso ao Highline",
    highlineAncoragemTitulo: "Ancoragem",
    tituloIndice: "Croquis de Escalada no Brasil | Aresta Climb",
    descricaoIndice: (c, e) =>
      `Explore ${c} guias de escalada e ${e} vias e boulders catalogados no Aresta Climb. Encontre picos no mapa e baixe croquis 100% offline no aplicativo.`,
    heroIndiceTitulo: "Croquis de Escalada no Brasil",
    heroIndiceSubtitulo:
      "Explore picos, setores e vias catalogados pela comunidade. Para fotos das paredes com linhas traçadas, betas e GPS 100% offline na rocha, baixe gratuitamente o aplicativo Aresta Climb.",
    pesquisarCatalogoAria: "Pesquisar no catálogo",
    placeholderBusca: "Buscar pico, cidade, setor, via ou boulder (ex: Cipó, Deslize, 7a)...",
    filtrarPorEstadoAria: "Filtrar por estado",
    formatarTodosFiltro: (t) => `Todos (${t})`,
    estadoOutros: "Outros",
    paisPadrao: "Brasil",
    formatarContagemSetores: (n) => (n === 1 ? "1 setor" : `${n} setores`),
    formatarContagemEscaladas: (n) => (n === 1 ? "1 escalada" : `${n} escaladas`),
    formatarContagemGuias: (n) => (n === 1 ? "1 guia" : `${n} guias`),
    estadoVazioCatalogo: "Nenhum croqui publicado no momento.",
    mapaPicosAria: "Mapa de picos de escalada",
    buscaSemResultados: "Nenhuma via, setor ou pico encontrado.",
    buscaRotuloCroqui: "Croqui",
    buscaTipos: { croqui: "Croqui", grupo: "Grupo", setor: "Setor", escalada: "Via" },
    popupVerGuia: "Ver guia →",
    tituloCroquiOg: (nome) => `${nome} | Aresta Croquis de Escalada`,
    tituloEntidadeGrauOg: (n, g, c) => `${n} (${g}) — ${c} | Aresta`,
    tituloEntidadeOg: (n, c) => `${n} — ${c} | Aresta`,
    subtituloGraduacao: (g) => `Graduação ${g}`,
    metaModalidade: (m) => `Modalidade: ${m}`,
    metaSetor: (s) => `Setor: ${s}`,
    metaGrupo: (g) => `Grupo: ${g}`,
    metaCroqui: (c) => `Croqui: ${c}`,
    metaLocal: (l) => `Local: ${l}`,
    sufixoDescricaoOg: "Abra no aplicativo Aresta para visualizar croquis e rotas offline.",
    bannerAppAria: "Download do aplicativo Aresta Climb",
    bannerAppTopo: "CROQUI OFFLINE NO APLICATIVO",
    bannerAppDesc:
      "Salve o guia completo no celular para consultar fotos da parede, linhas das vias, betas e mapas 100% offline na rocha.",
    jaTemApp: "Já tem o Aresta instalado?",
    abrirNoApp: "Abrir no aplicativo →",
    cardCroquiTitulo: (n) => `Croqui: ${n}`,
    cardCroquiSub: "Ver todos os setores deste pico →",
    cardGrupoTitulo: (n) => `Grupo: ${n}`,
    cardGrupoSub: "Agrupamento de setores do pico",
    cardSetorTitulo: (n) => `Setor: ${n}`,
    cardSetorSub: "Ver todas as vias deste setor →",
    cardGraduacaoTitulo: (g) => `Graduação: ${g}`,
    cardGraduacaoSub: "Grau técnico registrado no guia",
    cardModalidadeTitulo: (m) => `Modalidade: ${m}`,
    cardModalidadeSub: "Estilo e proteções detalhados no aplicativo",
    cardMapsTitulo: "Ver região no Google Maps ↗",
    cardMapsSub: "Trilhas internas e GPS offline no app",
    cardLocalizacaoTitulo: (l) => `Localização: ${l}`,
    cardLocalizacaoSub: "Rotas de acesso e aproximação no aplicativo",
    tituloSubentidadesCroqui: (n) => `Setores e Grupos deste Pico (${n})`,
    tituloSubentidadesGrupo: (n) => `Setores deste Grupo (${n})`,
    tituloSubentidadesSetor: (n) => `Vias e Boulders deste Setor (${n})`,
    tituloViasIrmas: (n) => `Outras Vias neste Setor (${n})`,
    subtituloSubentidades:
      "Fotos traçadas das paredes e betas completos disponíveis offline no app Aresta.",
    metaSubGrupo: "Grupo de setores",
    metaSubSetor: "Setor de escalada",
    metaSubSetorComGrupo: (g) => `Setor • ${g}`,
    resumoLogisticaAria: "Resumo e logística",
    logisticaSinalCelular: "📶 Sinal de celular",
    logisticaCriancas: "🧒 Amigável a crianças",
    logisticaBebes: "👶 Amigável a bebês",
    fichaTecnicaAria: "Ficha técnica da escalada",
    fichaTecnicaTitulo: "Ficha Técnica",
    seloDestaqueSetor: "★ Destaque do setor",
    fichaEquivalenciaGrau: "Equivalência de grau",
    fichaGrauBr: "BR",
    fichaGrauFr: "Francês",
    fichaGrauYds: "YDS",
    fichaGrauVScale: "Graduação V-Scale",
    fichaGrauArtificial: "Grau em artificial",
    fichaInclinacaoParede: "Inclinação da parede",
    fichaExtensao: "Extensão / Comprimento",
    fichaAltura: "Altura",
    fichaEnfiadas: "Enfiadas",
    formatarMaiorEnfiada: (m) => ` (maior enfiada: ${m} m)`,
    fichaEstiloProtecao: "Estilo de proteção",
    fichaProtecoesFixas: "Proteções fixas / Costuras",
    formatarProtecoesIntermediarias: (n) => `${n} proteções`,
    formatarProtecoesParada: (n) => `${n} na parada`,
    fichaAncoragem: "Ancoragem / Parada",
    fichaEquipamentoMovel: "Equipamento móvel",
    fichaExposicao: "Exposição",
    fichaDuracao: "Duração estimada",
    fichaConquista: "Conquista",
    fichaDataAbertura: "Ano / Data de abertura",
    fichaUltimaManutencao: "Última manutenção",
    secaoSobreAria: "Descrição e informações",
    secaoSobreTitulo: "Sobre este local / linha",
    secaoInstitucionalAria: "Créditos e associação local",
    secaoInstitucionalTitulo: "Comunidade e Créditos",
    rotuloCreditosGuia: "Créditos do guia:",
    rotuloAssociacaoLocal: "Associação local:",
    rotuloApoioLocal: "Apoio local:",
    formatarSufixoBetas: (t, v) =>
      t === 1 ? (v ? ", 1 vídeo de beta" : ", 1 beta") : v ? `, ${t} vídeos de beta` : `, ${t} betas`,
    barraConversaoMapasEscalada: (e, s) =>
      e === 1
        ? `Prévia estática · Abra com zoom + mais 1 mapa desta escalada${s} e modo offline no App →`
        : `Prévia estática · Abra com zoom + mais ${e} mapas desta escalada${s} e modo offline no App →`,
    barraConversaoMapasSetor: (e, s) =>
      e === 1
        ? `Prévia estática · Abra com zoom + mais 1 mapa deste setor${s} e modo offline no App →`
        : `Prévia estática · Abra com zoom + mais ${e} mapas deste setor${s} e modo offline no App →`,
    barraConversaoViasVizinhas: (s) =>
      `Prévia estática · Abra com zoom, vias vizinhas clicáveis${s} e modo offline no App →`,
    botaoMapaInterativo: (escopo, t) =>
      t === 1
        ? `🗺 Abrir 1 mapa interativo deste ${escopo} no App`
        : `🗺 Abrir os ${t} mapas interativos deste ${escopo} no App`,
    altMapaEscalada: (n, c) => `Mapa estático da escalada ${n} em ${c}`,
    avisoTraducaoIa: "✨ Tradução assistida por IA · Pode conter imprecisões em relação ao guia original.",
    avisoTraducaoDesatualizada: "⚠ Esta tradução pode estar desatualizada em relação à versão mais recente do guia.",
    avisoConteudoOriginal: (sigla) =>
      `🌐 Conteúdo exibido no idioma original (${sigla}) — tradução ainda indisponível para este croqui.`,
    erro404TituloAba: "Link não encontrado | Aresta Croquis de Escalada",
    erro404Badge: "Erro 404",
    erro404Titulo: "Link não encontrado",
    erro404Descricao:
      "O croqui, setor ou via de escalada solicitado não foi encontrado ou o endereço está incorreto.",
    erro404BotaoExplorar: "Explorar croquis no Aresta",
  },
  en: {
    nomeSite: "Aresta Climbing Guidebooks",
    logoAria: "Aresta Climb - Home",
    alternarTemaAria: "Toggle light and dark theme",
    rotuloCroquis: "Guidebooks",
    conhecerAppLongo: "Explore the App ↗",
    conhecerAppCurto: "App ↗",
    seletorIdiomaAria: "Select language",
    rodapeTexto: "© 2026 Aresta Climb · 100% offline climbing guidebooks",
    rodapeExplorarCroquis: "Explore Guidebooks",
    disponivelNa: "Available on",
    baixarAppStoreAria: "Download on the Apple App Store",
    baixarGooglePlayAria: "Get it on Google Play",
    navegacaoEstruturalAria: "Breadcrumb navigation",
    mapaInterativo: "Interactive map",
    grauProjeto: "Project",
    tipoCroqui: "Climbing Guidebook",
    tipoGrupo: "Sector Group",
    tipoSetor: "Climbing Sector",
    tipoEscalada: "Climbing Route",
    tipoBoulder: "Boulder",
    tipoHighline: "Highline",
    modalidadeEsportiva: "Sport",
    modalidadeTradicional: "Trad",
    modalidadeBoulder: "Boulder",
    modalidadeMultiplas: "Multi-pitch",
    modalidadeHighline: "Highline",
    contadorEsportivas: "Sport",
    contadorTradicionais: "Trad",
    contadorBoulders: "Boulders",
    contadorMultiplas: "Multi-pitch",
    contadorHighlines: "Highlines",
    paredePositivo: "Slab",
    paredeVertical: "Vertical",
    paredeNegativo: "Overhanging",
    protecaoTodaFixa: "All bolted",
    protecaoMista: "Mixed (bolts & gear)",
    protecaoTodaMovel: "All trad gear",
    secaoRegrasTitulo: "Rules",
    secaoExplorarTitulo: "Explore",
    secaoComunidadeTitulo: "Community",
    highlineAcessoTitulo: "Highline Access",
    highlineAncoragemTitulo: "Anchor",
    tituloIndice: "Climbing Guidebooks in Brazil | Aresta Climb",
    descricaoIndice: (c, e) =>
      `Explore ${c} climbing guidebooks and ${e} routes and boulders on Aresta Climb. Find crags on the map and download 100% offline topos in the app.`,
    heroIndiceTitulo: "Climbing Guidebooks in Brazil",
    heroIndiceSubtitulo:
      "Explore crags, sectors, and routes cataloged by the community. Download the free Aresta Climb app for wall photos with drawn lines, betas, and 100% offline GPS.",
    pesquisarCatalogoAria: "Search the catalog",
    placeholderBusca: "Search crag, city, sector, route or boulder (e.g. Cipó, 7a)...",
    filtrarPorEstadoAria: "Filter by state",
    formatarTodosFiltro: (t) => `All (${t})`,
    estadoOutros: "Other",
    paisPadrao: "Brazil",
    formatarContagemSetores: (n) => (n === 1 ? "1 sector" : `${n} sectors`),
    formatarContagemEscaladas: (n) => (n === 1 ? "1 climb" : `${n} climbs`),
    formatarContagemGuias: (n) => (n === 1 ? "1 guide" : `${n} guides`),
    estadoVazioCatalogo: "No guidebooks published at the moment.",
    mapaPicosAria: "Climbing crags map",
    buscaSemResultados: "No route, sector, or crag found.",
    buscaRotuloCroqui: "Guidebook",
    buscaTipos: { croqui: "Guide", grupo: "Group", setor: "Sector", escalada: "Route" },
    popupVerGuia: "View guide →",
    tituloCroquiOg: (nome) => `${nome} | Aresta Climbing Guidebooks`,
    tituloEntidadeGrauOg: (n, g, c) => `${n} (${g}) — ${c} | Aresta`,
    tituloEntidadeOg: (n, c) => `${n} — ${c} | Aresta`,
    subtituloGraduacao: (g) => `Grade ${g}`,
    metaModalidade: (m) => `Style: ${m}`,
    metaSetor: (s) => `Sector: ${s}`,
    metaGrupo: (g) => `Group: ${g}`,
    metaCroqui: (c) => `Guidebook: ${c}`,
    metaLocal: (l) => `Location: ${l}`,
    sufixoDescricaoOg: "Open in the Aresta app for offline topos and routes.",
    bannerAppAria: "Download Aresta Climb app",
    bannerAppTopo: "OFFLINE GUIDEBOOK IN THE APP",
    bannerAppDesc:
      "Save the full guidebook on your phone for wall photos, route lines, betas, and 100% offline maps at the crag.",
    jaTemApp: "Already have Aresta installed?",
    abrirNoApp: "Open in app →",
    cardCroquiTitulo: (n) => `Guidebook: ${n}`,
    cardCroquiSub: "See all sectors at this crag →",
    cardGrupoTitulo: (n) => `Group: ${n}`,
    cardGrupoSub: "Group of sectors at the crag",
    cardSetorTitulo: (n) => `Sector: ${n}`,
    cardSetorSub: "See all routes in this sector →",
    cardGraduacaoTitulo: (g) => `Grade: ${g}`,
    cardGraduacaoSub: "Technical grade recorded in the guide",
    cardModalidadeTitulo: (m) => `Style: ${m}`,
    cardModalidadeSub: "Style and protection details in the app",
    cardMapsTitulo: "View area on Google Maps ↗",
    cardMapsSub: "Internal trails and offline GPS in the app",
    cardLocalizacaoTitulo: (l) => `Location: ${l}`,
    cardLocalizacaoSub: "Approach trails and access in the app",
    tituloSubentidadesCroqui: (n) => `Sectors and Groups at this Crag (${n})`,
    tituloSubentidadesGrupo: (n) => `Sectors in this Group (${n})`,
    tituloSubentidadesSetor: (n) => `Routes and Boulders in this Sector (${n})`,
    tituloViasIrmas: (n) => `Other Routes in this Sector (${n})`,
    subtituloSubentidades:
      "Drawn wall photos and full betas available offline in the Aresta app.",
    metaSubGrupo: "Sector group",
    metaSubSetor: "Climbing sector",
    metaSubSetorComGrupo: (g) => `Sector • ${g}`,
    resumoLogisticaAria: "Summary and logistics",
    logisticaSinalCelular: "📶 Cell reception",
    logisticaCriancas: "🧒 Kid-friendly",
    logisticaBebes: "👶 Baby-friendly",
    fichaTecnicaAria: "Route technical sheet",
    fichaTecnicaTitulo: "Technical Sheet",
    seloDestaqueSetor: "★ Sector highlight",
    fichaEquivalenciaGrau: "Grade equivalence",
    fichaGrauBr: "BR",
    fichaGrauFr: "French",
    fichaGrauYds: "YDS",
    fichaGrauVScale: "V-Scale Grade",
    fichaGrauArtificial: "Aid grade",
    fichaInclinacaoParede: "Wall angle",
    fichaExtensao: "Length",
    fichaAltura: "Height",
    fichaEnfiadas: "Pitches",
    formatarMaiorEnfiada: (m) => ` (longest pitch: ${m} m)`,
    fichaEstiloProtecao: "Protection style",
    fichaProtecoesFixas: "Bolts / Quickdraws",
    formatarProtecoesIntermediarias: (n) => `${n} bolts`,
    formatarProtecoesParada: (n) => `${n} at anchor`,
    fichaAncoragem: "Anchor",
    fichaEquipamentoMovel: "Trad gear",
    fichaExposicao: "Exposure",
    fichaDuracao: "Estimated duration",
    fichaConquista: "First ascent",
    fichaDataAbertura: "Opening date",
    fichaUltimaManutencao: "Last maintenance",
    secaoSobreAria: "Description and details",
    secaoSobreTitulo: "About this area / line",
    secaoInstitucionalAria: "Credits and local association",
    secaoInstitucionalTitulo: "Community & Credits",
    rotuloCreditosGuia: "Guide credits:",
    rotuloAssociacaoLocal: "Local association:",
    rotuloApoioLocal: "Local support:",
    formatarSufixoBetas: (t, v) =>
      t === 1 ? (v ? ", 1 beta video" : ", 1 beta") : v ? `, ${t} beta videos` : `, ${t} betas`,
    barraConversaoMapasEscalada: (e, s) =>
      e === 1
        ? `Static preview · Open with zoom + 1 more map of this climb${s} and offline mode in the App →`
        : `Static preview · Open with zoom + ${e} more maps of this climb${s} and offline mode in the App →`,
    barraConversaoMapasSetor: (e, s) =>
      e === 1
        ? `Static preview · Open with zoom + 1 more map of this sector${s} and offline mode in the App →`
        : `Static preview · Open with zoom + ${e} more maps of this sector${s} and offline mode in the App →`,
    barraConversaoViasVizinhas: (s) =>
      `Static preview · Open with zoom, clickable neighbor routes${s} and offline mode in the App →`,
    botaoMapaInterativo: (escopo, t) => {
      const alvo = escopo === "pico" ? "crag" : escopo === "grupo" ? "group" : "sector";
      return t === 1
        ? `🗺 Open 1 interactive map of this ${alvo} in the App`
        : `🗺 Open all ${t} interactive maps of this ${alvo} in the App`;
    },
    altMapaEscalada: (n, c) => `Static topo map of ${n} at ${c}`,
    avisoTraducaoIa: "✨ AI-assisted translation · May contain minor differences from the original guide.",
    avisoTraducaoDesatualizada: "⚠ This translation may be outdated compared to the latest guide version.",
    avisoConteudoOriginal: (sigla) =>
      `🌐 Content displayed in its original language (${sigla}) — translation not yet available for this guidebook.`,
    erro404TituloAba: "Link not found | Aresta Climbing Guidebooks",
    erro404Badge: "Error 404",
    erro404Titulo: "Link not found",
    erro404Descricao:
      "The requested climbing guidebook, sector, or route could not be found or the address is incorrect.",
    erro404BotaoExplorar: "Explore guidebooks on Aresta",
  },
  es: {
    nomeSite: "Aresta Guías de Escalada",
    logoAria: "Aresta Climb - Inicio",
    alternarTemaAria: "Cambiar tema claro y oscuro",
    rotuloCroquis: "Guías",
    conhecerAppLongo: "Conocer la App ↗",
    conhecerAppCurto: "App ↗",
    seletorIdiomaAria: "Seleccionar idioma",
    rodapeTexto: "© 2026 Aresta Climb · Guías de escalada 100% sin conexión",
    rodapeExplorarCroquis: "Explorar Guías",
    disponivelNa: "Disponible en",
    baixarAppStoreAria: "Descargar en Apple App Store",
    baixarGooglePlayAria: "Descargar en Google Play",
    navegacaoEstruturalAria: "Ruta de navegación",
    mapaInterativo: "Mapa interactivo",
    grauProjeto: "Proyecto",
    tipoCroqui: "Guía de Escalada",
    tipoGrupo: "Grupo de Sectores",
    tipoSetor: "Sector de Escalada",
    tipoEscalada: "Vía de Escalada",
    tipoBoulder: "Bloque",
    tipoHighline: "Highline",
    modalidadeEsportiva: "Deportiva",
    modalidadeTradicional: "Clásica",
    modalidadeBoulder: "Bloque",
    modalidadeMultiplas: "Varios largos",
    modalidadeHighline: "Highline",
    contadorEsportivas: "Deportivas",
    contadorTradicionais: "Clásica / Autoprotección",
    contadorBoulders: "Bloques",
    contadorMultiplas: "Varios largos",
    contadorHighlines: "Highlines",
    paredePositivo: "Placa tumbada",
    paredeVertical: "Vertical",
    paredeNegativo: "Desplomada",
    protecaoTodaFixa: "Equipada",
    protecaoMista: "Mixta (chapas y flotante)",
    protecaoTodaMovel: "Autoprotección",
    secaoRegrasTitulo: "Normas",
    secaoExplorarTitulo: "Explorar",
    secaoComunidadeTitulo: "Comunidad",
    highlineAcessoTitulo: "Acceso al Highline",
    highlineAncoragemTitulo: "Anclaje",
    tituloIndice: "Guías de Escalada en Brasil | Aresta Climb",
    descricaoIndice: (c, e) =>
      `Explora ${c} guías de escalada y ${e} vías y bloques en Aresta Climb. Encuentra zonas en el mapa y descarga croquis 100% sin conexión en la app.`,
    heroIndiceTitulo: "Guías de Escalada en Brasil",
    heroIndiceSubtitulo:
      "Explora zonas, sectores y vías catalogados por la comunidad. Descarga gratis Aresta Climb para fotos con líneas trazadas, betas y GPS 100% sin conexión.",
    pesquisarCatalogoAria: "Buscar en el catálogo",
    placeholderBusca: "Buscar zona, ciudad, sector, vía o bloque (ej: Cipó, 7a)...",
    filtrarPorEstadoAria: "Filtrar por estado",
    formatarTodosFiltro: (t) => `Todos (${t})`,
    estadoOutros: "Otros",
    paisPadrao: "Brasil",
    formatarContagemSetores: (n) => (n === 1 ? "1 sector" : `${n} sectores`),
    formatarContagemEscaladas: (n) => (n === 1 ? "1 vía" : `${n} vías`),
    formatarContagemGuias: (n) => (n === 1 ? "1 guía" : `${n} guías`),
    estadoVazioCatalogo: "No hay guías publicadas por el momento.",
    mapaPicosAria: "Mapa de zonas de escalada",
    buscaSemResultados: "No se encontró ninguna vía, sector o zona.",
    buscaRotuloCroqui: "Guía",
    buscaTipos: { croqui: "Guía", grupo: "Grupo", setor: "Sector", escalada: "Vía" },
    popupVerGuia: "Ver guía →",
    tituloCroquiOg: (nome) => `${nome} | Aresta Guías de Escalada`,
    tituloEntidadeGrauOg: (n, g, c) => `${n} (${g}) — ${c} | Aresta`,
    tituloEntidadeOg: (n, c) => `${n} — ${c} | Aresta`,
    subtituloGraduacao: (g) => `Grado ${g}`,
    metaModalidade: (m) => `Modalidad: ${m}`,
    metaSetor: (s) => `Sector: ${s}`,
    metaGrupo: (g) => `Grupo: ${g}`,
    metaCroqui: (c) => `Guía: ${c}`,
    metaLocal: (l) => `Ubicación: ${l}`,
    sufixoDescricaoOg: "Abre la app Aresta para consultar croquis y rutas sin conexión.",
    bannerAppAria: "Descargar la app Aresta Climb",
    bannerAppTopo: "GUÍA SIN CONEXIÓN EN LA APP",
    bannerAppDesc:
      "Guarda la guía completa en tu móvil para ver fotos de la pared, líneas de vías, betas y mapas 100% sin conexión en la roca.",
    jaTemApp: "¿Ya tienes Aresta instalado?",
    abrirNoApp: "Abrir en la app →",
    cardCroquiTitulo: (n) => `Guía: ${n}`,
    cardCroquiSub: "Ver todos los sectores de esta zona →",
    cardGrupoTitulo: (n) => `Grupo: ${n}`,
    cardGrupoSub: "Agrupación de sectores de la zona",
    cardSetorTitulo: (n) => `Sector: ${n}`,
    cardSetorSub: "Ver todas las vías de este sector →",
    cardGraduacaoTitulo: (g) => `Grado: ${g}`,
    cardGraduacaoSub: "Grado técnico registrado en la guía",
    cardModalidadeTitulo: (m) => `Modalidad: ${m}`,
    cardModalidadeSub: "Estilo y protecciones detallados en la app",
    cardMapsTitulo: "Ver zona en Google Maps ↗",
    cardMapsSub: "Senderos internos y GPS sin conexión en la app",
    cardLocalizacaoTitulo: (l) => `Ubicación: ${l}`,
    cardLocalizacaoSub: "Accesos y aproximaciones en la app",
    tituloSubentidadesCroqui: (n) => `Sectores y Grupos de esta Zona (${n})`,
    tituloSubentidadesGrupo: (n) => `Sectores de este Grupo (${n})`,
    tituloSubentidadesSetor: (n) => `Vías y Bloques de este Sector (${n})`,
    tituloViasIrmas: (n) => `Otras Vías en este Sector (${n})`,
    subtituloSubentidades:
      "Fotos con líneas trazadas y betas completos disponibles sin conexión en la app Aresta.",
    metaSubGrupo: "Grupo de sectores",
    metaSubSetor: "Sector de escalada",
    metaSubSetorComGrupo: (g) => `Sector • ${g}`,
    resumoLogisticaAria: "Resumen y logística",
    logisticaSinalCelular: "📶 Señal móvil",
    logisticaCriancas: "🧒 Apto para niños",
    logisticaBebes: "👶 Apto para bebés",
    fichaTecnicaAria: "Ficha técnica de la vía",
    fichaTecnicaTitulo: "Ficha Técnica",
    seloDestaqueSetor: "★ Destacada del sector",
    fichaEquivalenciaGrau: "Equivalencia de grado",
    fichaGrauBr: "BR",
    fichaGrauFr: "Francés",
    fichaGrauYds: "YDS",
    fichaGrauVScale: "Grado V-Scale",
    fichaGrauArtificial: "Grado en artificial",
    fichaInclinacaoParede: "Inclinación de la pared",
    fichaExtensao: "Longitud",
    fichaAltura: "Altura",
    fichaEnfiadas: "Largos",
    formatarMaiorEnfiada: (m) => ` (largo máximo: ${m} m)`,
    fichaEstiloProtecao: "Estilo de protección",
    fichaProtecoesFixas: "Seguros fijos / Cintas",
    formatarProtecoesIntermediarias: (n) => `${n} seguros`,
    formatarProtecoesParada: (n) => `${n} en la reunión`,
    fichaAncoragem: "Reunión / Anclaje",
    fichaEquipamentoMovel: "Material flotante",
    fichaExposicao: "Exposición",
    fichaDuracao: "Duración estimada",
    fichaConquista: "Apertura",
    fichaDataAbertura: "Fecha de apertura",
    fichaUltimaManutencao: "Último mantenimiento",
    secaoSobreAria: "Descripción e información",
    secaoSobreTitulo: "Sobre este lugar / línea",
    secaoInstitucionalAria: "Créditos y asociación local",
    secaoInstitucionalTitulo: "Comunidad y Créditos",
    rotuloCreditosGuia: "Créditos de la guía:",
    rotuloAssociacaoLocal: "Asociación local:",
    rotuloApoioLocal: "Apoyo local:",
    formatarSufixoBetas: (t, v) =>
      t === 1 ? (v ? ", 1 vídeo de beta" : ", 1 beta") : v ? `, ${t} vídeos de beta` : `, ${t} betas`,
    barraConversaoMapasEscalada: (e, s) =>
      e === 1
        ? `Vista previa estática · Abre con zoom + 1 mapa más de esta vía${s} y modo sin conexión en la App →`
        : `Vista previa estática · Abre con zoom + ${e} mapas más de esta vía${s} y modo sin conexión en la App →`,
    barraConversaoMapasSetor: (e, s) =>
      e === 1
        ? `Vista previa estática · Abre con zoom + 1 mapa más de este sector${s} y modo sin conexión en la App →`
        : `Vista previa estática · Abre con zoom + ${e} mapas más de este sector${s} y modo sin conexión en la App →`,
    barraConversaoViasVizinhas: (s) =>
      `Vista previa estática · Abre con zoom, vías vecinas interactivas${s} y modo sin conexión en la App →`,
    botaoMapaInterativo: (escopo, t) => {
      const alvo = escopo === "pico" ? "zona" : escopo === "grupo" ? "grupo" : "sector";
      return t === 1
        ? `🗺 Abrir 1 mapa interactivo de este ${alvo} en la App`
        : `🗺 Abrir los ${t} mapas interactivos de este ${alvo} en la App`;
    },
    altMapaEscalada: (n, c) => `Mapa estático de la vía ${n} en ${c}`,
    avisoTraducaoIa: "✨ Traducción asistida por IA · Puede presentar pequeñas diferencias respecto a la guía original.",
    avisoTraducaoDesatualizada: "⚠ Esta traducción puede estar desactualizada respecto a la versión más reciente.",
    avisoConteudoOriginal: (sigla) =>
      `🌐 Contenido mostrado en su idioma original (${sigla}) — traducción aún no disponible para esta guía.`,
    erro404TituloAba: "Enlace no encontrado | Aresta Guías de Escalada",
    erro404Badge: "Error 404",
    erro404Titulo: "Enlace no encontrado",
    erro404Descricao:
      "La guía, sector o vía de escalada solicitada no se encontró o la dirección es incorrecta.",
    erro404BotaoExplorar: "Explorar guías en Aresta",
  },
  fr: {
    nomeSite: "Aresta Topos d'Escalade",
    logoAria: "Aresta Climb - Accueil",
    alternarTemaAria: "Basculer le thème clair et sombre",
    rotuloCroquis: "Topos",
    conhecerAppLongo: "Découvrir l'App ↗",
    conhecerAppCurto: "App ↗",
    seletorIdiomaAria: "Choisir la langue",
    rodapeTexto: "© 2026 Aresta Climb · Topos d'escalade 100 % hors ligne",
    rodapeExplorarCroquis: "Explorer les Topos",
    disponivelNa: "Disponible sur",
    baixarAppStoreAria: "Télécharger dans l'Apple App Store",
    baixarGooglePlayAria: "Télécharger sur Google Play",
    navegacaoEstruturalAria: "Fil d'Ariane",
    mapaInterativo: "Carte interactive",
    grauProjeto: "Projet",
    tipoCroqui: "Topo d'Escalade",
    tipoGrupo: "Groupe de Secteurs",
    tipoSetor: "Secteur d'Escalade",
    tipoEscalada: "Voie d'Escalade",
    tipoBoulder: "Bloc",
    tipoHighline: "Highline",
    modalidadeEsportiva: "Sportive",
    modalidadeTradicional: "Terrain d'aventure",
    modalidadeBoulder: "Bloc",
    modalidadeMultiplas: "Grande voie",
    modalidadeHighline: "Highline",
    contadorEsportivas: "Sportives",
    contadorTradicionais: "Trad / Coinceurs",
    contadorBoulders: "Blocs",
    contadorMultiplas: "Grandes voies",
    contadorHighlines: "Highlines",
    paredePositivo: "Dalle",
    paredeVertical: "Vertical",
    paredeNegativo: "Dévers",
    protecaoTodaFixa: "Entièrement équipée",
    protecaoMista: "Mixte (spits et coinceurs)",
    protecaoTodaMovel: "Terrain d'aventure",
    secaoRegrasTitulo: "Règles",
    secaoExplorarTitulo: "Explorer",
    secaoComunidadeTitulo: "Communauté",
    highlineAcessoTitulo: "Accès au Highline",
    highlineAncoragemTitulo: "Ancrage",
    tituloIndice: "Topos d'Escalade au Brésil | Aresta Climb",
    descricaoIndice: (c, e) =>
      `Explorez ${c} topos d'escalade et ${e} voies et blocs sur Aresta Climb. Trouvez les falaises sur la carte et téléchargez les topos 100 % hors ligne.`,
    heroIndiceTitulo: "Topos d'Escalade au Brésil",
    heroIndiceSubtitulo:
      "Explorez falaises, secteurs et voies répertoriés par la communauté. Téléchargez gratuitement Aresta Climb pour les photos tracées, betas et GPS hors ligne.",
    pesquisarCatalogoAria: "Rechercher dans le catalogue",
    placeholderBusca: "Rechercher falaise, ville, secteur, voie ou bloc (ex : Cipó, 7a)...",
    filtrarPorEstadoAria: "Filtrer par État",
    formatarTodosFiltro: (t) => `Tous (${t})`,
    estadoOutros: "Autres",
    paisPadrao: "Brésil",
    formatarContagemSetores: (n) => (n === 1 ? "1 secteur" : `${n} secteurs`),
    formatarContagemEscaladas: (n) => (n === 1 ? "1 voie" : `${n} voies`),
    formatarContagemGuias: (n) => (n === 1 ? "1 topo" : `${n} topos`),
    estadoVazioCatalogo: "Aucun topo publié pour le moment.",
    mapaPicosAria: "Carte des falaises d'escalade",
    buscaSemResultados: "Aucune voie, secteur ou falaise trouvé.",
    buscaRotuloCroqui: "Topo",
    buscaTipos: { croqui: "Topo", grupo: "Groupe", setor: "Secteur", escalada: "Voie" },
    popupVerGuia: "Voir le topo →",
    tituloCroquiOg: (nome) => `${nome} | Aresta Topos d'Escalade`,
    tituloEntidadeGrauOg: (n, g, c) => `${n} (${g}) — ${c} | Aresta`,
    tituloEntidadeOg: (n, c) => `${n} — ${c} | Aresta`,
    subtituloGraduacao: (g) => `Cotation ${g}`,
    metaModalidade: (m) => `Style : ${m}`,
    metaSetor: (s) => `Secteur : ${s}`,
    metaGrupo: (g) => `Groupe : ${g}`,
    metaCroqui: (c) => `Topo : ${c}`,
    metaLocal: (l) => `Lieu : ${l}`,
    sufixoDescricaoOg: "Ouvrez l'application Aresta pour consulter les topos et voies hors ligne.",
    bannerAppAria: "Télécharger l'application Aresta Climb",
    bannerAppTopo: "TOPO HORS LIGNE DANS L'APP",
    bannerAppDesc:
      "Enregistrez le topo complet sur votre téléphone pour consulter photos des parois, tracés, betas et cartes 100 % hors ligne.",
    jaTemApp: "Vous avez déjà Aresta ?",
    abrirNoApp: "Ouvrir dans l'app →",
    cardCroquiTitulo: (n) => `Topo : ${n}`,
    cardCroquiSub: "Voir tous les secteurs de ce site →",
    cardGrupoTitulo: (n) => `Groupe : ${n}`,
    cardGrupoSub: "Regroupement de secteurs du site",
    cardSetorTitulo: (n) => `Secteur : ${n}`,
    cardSetorSub: "Voir toutes les voies de ce secteur →",
    cardGraduacaoTitulo: (g) => `Cotation : ${g}`,
    cardGraduacaoSub: "Cotation technique enregistrée dans le topo",
    cardModalidadeTitulo: (m) => `Style : ${m}`,
    cardModalidadeSub: "Style et équipement détaillés dans l'app",
    cardMapsTitulo: "Voir la zone sur Google Maps ↗",
    cardMapsSub: "Sentiers d'approche et GPS hors ligne dans l'app",
    cardLocalizacaoTitulo: (l) => `Lieu : ${l}`,
    cardLocalizacaoSub: "Accès et marches d'approche dans l'app",
    tituloSubentidadesCroqui: (n) => `Secteurs et Groupes de ce Site (${n})`,
    tituloSubentidadesGrupo: (n) => `Secteurs de ce Groupe (${n})`,
    tituloSubentidadesSetor: (n) => `Voies et Blocs de ce Secteur (${n})`,
    tituloViasIrmas: (n) => `Autres Voies de ce Secteur (${n})`,
    subtituloSubentidades:
      "Photos tracées des parois et betas complets disponibles hors ligne dans l'app Aresta.",
    metaSubGrupo: "Groupe de secteurs",
    metaSubSetor: "Secteur d'escalade",
    metaSubSetorComGrupo: (g) => `Secteur • ${g}`,
    resumoLogisticaAria: "Résumé et logistique",
    logisticaSinalCelular: "📶 Réseau mobile",
    logisticaCriancas: "🧒 Adapté aux enfants",
    logisticaBebes: "👶 Adapté aux bébés",
    fichaTecnicaAria: "Fiche technique de la voie",
    fichaTecnicaTitulo: "Fiche Technique",
    seloDestaqueSetor: "★ Incontournable du secteur",
    fichaEquivalenciaGrau: "Équivalence de cotation",
    fichaGrauBr: "BR",
    fichaGrauFr: "Français",
    fichaGrauYds: "YDS",
    fichaGrauVScale: "Cotation V-Scale",
    fichaGrauArtificial: "Cotation artificielle",
    fichaInclinacaoParede: "Inclinaison de la paroi",
    fichaExtensao: "Longueur",
    fichaAltura: "Hauteur",
    fichaEnfiadas: "Longueurs",
    formatarMaiorEnfiada: (m) => ` (plus grande longueur : ${m} m)`,
    fichaEstiloProtecao: "Type de protection",
    fichaProtecoesFixas: "Points fixes / Dégaines",
    formatarProtecoesIntermediarias: (n) => `${n} points`,
    formatarProtecoesParada: (n) => `${n} au relais`,
    fichaAncoragem: "Relais / Ancrage",
    fichaEquipamentoMovel: "Matériel amovible",
    fichaExposicao: "Exposition",
    fichaDuracao: "Durée estimée",
    fichaConquista: "Ouverture",
    fichaDataAbertura: "Date d'ouverture",
    fichaUltimaManutencao: "Dernier entretien",
    secaoSobreAria: "Description et informations",
    secaoSobreTitulo: "À propos de ce lieu / ligne",
    secaoInstitucionalAria: "Crédits et association locale",
    secaoInstitucionalTitulo: "Communauté et Crédits",
    rotuloCreditosGuia: "Crédits du topo :",
    rotuloAssociacaoLocal: "Association locale :",
    rotuloApoioLocal: "Soutien local :",
    formatarSufixoBetas: (t, v) =>
      t === 1 ? (v ? ", 1 vidéo de beta" : ", 1 beta") : v ? `, ${t} vidéos de beta` : `, ${t} betas`,
    barraConversaoMapasEscalada: (e, s) =>
      e === 1
        ? `Aperçu statique · Ouvrez avec zoom + 1 autre carte de cette voie${s} et mode hors ligne dans l'App →`
        : `Aperçu statique · Ouvrez avec zoom + ${e} autres cartes de cette voie${s} et mode hors ligne dans l'App →`,
    barraConversaoMapasSetor: (e, s) =>
      e === 1
        ? `Aperçu statique · Ouvrez avec zoom + 1 autre carte de ce secteur${s} et mode hors ligne dans l'App →`
        : `Aperçu statique · Ouvrez avec zoom + ${e} autres cartes de ce secteur${s} et mode hors ligne dans l'App →`,
    barraConversaoViasVizinhas: (s) =>
      `Aperçu statique · Ouvrez avec zoom, voies voisines cliquables${s} et mode hors ligne dans l'App →`,
    botaoMapaInterativo: (escopo, t) => {
      const alvo = escopo === "pico" ? "site" : escopo === "grupo" ? "groupe" : "secteur";
      return t === 1
        ? `🗺 Ouvrir 1 carte interactive de ce ${alvo} dans l'App`
        : `🗺 Ouvrir les ${t} cartes interactives de ce ${alvo} dans l'App`;
    },
    altMapaEscalada: (n, c) => `Carte statique de la voie ${n} à ${c}`,
    avisoTraducaoIa: "✨ Traduction assistée par IA · Peut comporter des nuances par rapport au topo original.",
    avisoTraducaoDesatualizada: "⚠ Cette traduction peut être obsolète par rapport à la version la plus récente.",
    avisoConteudoOriginal: (sigla) =>
      `🌐 Contenu affiché dans sa langue d'origine (${sigla}) — traduction non encore disponible pour ce topo.`,
    erro404TituloAba: "Lien introuvable | Aresta Topos d'Escalade",
    erro404Badge: "Erreur 404",
    erro404Titulo: "Lien introuvable",
    erro404Descricao:
      "Le topo, secteur ou voie d'escalade demandé est introuvable ou l'adresse est incorrecte.",
    erro404BotaoExplorar: "Explorer les topos sur Aresta",
  },
  de: {
    nomeSite: "Aresta Kletterführer",
    logoAria: "Aresta Climb - Startseite",
    alternarTemaAria: "Helles und dunkles Design umschalten",
    rotuloCroquis: "Kletterführer",
    conhecerAppLongo: "App entdecken ↗",
    conhecerAppCurto: "App ↗",
    seletorIdiomaAria: "Sprache auswählen",
    rodapeTexto: "© 2026 Aresta Climb · 100 % Offline-Kletterführer",
    rodapeExplorarCroquis: "Kletterführer entdecken",
    disponivelNa: "Erhältlich bei",
    baixarAppStoreAria: "Im Apple App Store laden",
    baixarGooglePlayAria: "Bei Google Play holen",
    navegacaoEstruturalAria: "Brotkrümelnavigation",
    mapaInterativo: "Interaktive Karte",
    grauProjeto: "Projekt",
    tipoCroqui: "Kletterführer",
    tipoGrupo: "Sektorgruppe",
    tipoSetor: "Klettersektor",
    tipoEscalada: "Kletterroute",
    tipoBoulder: "Boulder",
    tipoHighline: "Highline",
    modalidadeEsportiva: "Sportklettern",
    modalidadeTradicional: "Trad",
    modalidadeBoulder: "Boulder",
    modalidadeMultiplas: "Mehrseillänge",
    modalidadeHighline: "Highline",
    contadorEsportivas: "Sportklettern",
    contadorTradicionais: "Trad / Mobil",
    contadorBoulders: "Boulder",
    contadorMultiplas: "Mehrseillängen",
    contadorHighlines: "Highlines",
    paredePositivo: "Platte",
    paredeVertical: "Senkrecht",
    paredeNegativo: "Überhängend",
    protecaoTodaFixa: "Komplett gebohrt",
    protecaoMista: "Gemischt (Bohrhaken & mobil)",
    protecaoTodaMovel: "Rein mobil",
    secaoRegrasTitulo: "Regeln",
    secaoExplorarTitulo: "Entdecken",
    secaoComunidadeTitulo: "Community",
    highlineAcessoTitulo: "Zustieg zur Highline",
    highlineAncoragemTitulo: "Verankerung",
    tituloIndice: "Kletterführer in Brasilien | Aresta Climb",
    descricaoIndice: (c, e) =>
      `Entdecke ${c} Kletterführer und ${e} Routen und Boulder auf Aresta Climb. Finde Gebiete auf der Karte und lade Topos 100 % offline in die App.`,
    heroIndiceTitulo: "Kletterführer in Brasilien",
    heroIndiceSubtitulo:
      "Entdecke von der Community erfasste Klettergebiete, Sektoren und Routen. Lade Aresta Climb kostenlos herunter für Wandfotos, Betas und Offline-GPS.",
    pesquisarCatalogoAria: "Im Katalog suchen",
    placeholderBusca: "Gebiet, Stadt, Sektor, Route oder Boulder suchen (z. B. Cipó, 7a)...",
    filtrarPorEstadoAria: "Nach Bundesstaat filtern",
    formatarTodosFiltro: (t) => `Alle (${t})`,
    estadoOutros: "Sonstige",
    paisPadrao: "Brasilien",
    formatarContagemSetores: (n) => (n === 1 ? "1 Sektor" : `${n} Sektoren`),
    formatarContagemEscaladas: (n) => (n === 1 ? "1 Route" : `${n} Routen`),
    formatarContagemGuias: (n) => (n === 1 ? "1 Führer" : `${n} Führer`),
    estadoVazioCatalogo: "Derzeit sind keine Kletterführer veröffentlicht.",
    mapaPicosAria: "Karte der Klettergebiete",
    buscaSemResultados: "Keine Route, kein Sektor und kein Gebiet gefunden.",
    buscaRotuloCroqui: "Führer",
    buscaTipos: { croqui: "Führer", grupo: "Gruppe", setor: "Sektor", escalada: "Route" },
    popupVerGuia: "Führer ansehen →",
    tituloCroquiOg: (nome) => `${nome} | Aresta Kletterführer`,
    tituloEntidadeGrauOg: (n, g, c) => `${n} (${g}) — ${c} | Aresta`,
    tituloEntidadeOg: (n, c) => `${n} — ${c} | Aresta`,
    subtituloGraduacao: (g) => `Grad ${g}`,
    metaModalidade: (m) => `Stil: ${m}`,
    metaSetor: (s) => `Sektor: ${s}`,
    metaGrupo: (g) => `Gruppe: ${g}`,
    metaCroqui: (c) => `Führer: ${c}`,
    metaLocal: (l) => `Ort: ${l}`,
    sufixoDescricaoOg: "Öffne die Aresta-App für Offline-Topos und Routen.",
    bannerAppAria: "Aresta Climb App herunterladen",
    bannerAppTopo: "OFFLINE-TOPO IN DER APP",
    bannerAppDesc:
      "Speichere den kompletten Führer auf deinem Handy für Wandfotos, Routenlinien, Betas und 100 % Offline-Karten am Fels.",
    jaTemApp: "Aresta bereits installiert?",
    abrirNoApp: "In der App öffnen →",
    cardCroquiTitulo: (n) => `Führer: ${n}`,
    cardCroquiSub: "Alle Sektoren dieses Gebiets ansehen →",
    cardGrupoTitulo: (n) => `Gruppe: ${n}`,
    cardGrupoSub: "Sektorgruppe dieses Gebiets",
    cardSetorTitulo: (n) => `Sektor: ${n}`,
    cardSetorSub: "Alle Routen dieses Sektors ansehen →",
    cardGraduacaoTitulo: (g) => `Grad: ${g}`,
    cardGraduacaoSub: "Im Führer erfasster Schwierigkeitsgrad",
    cardModalidadeTitulo: (m) => `Stil: ${m}`,
    cardModalidadeSub: "Stil und Absicherung im Detail in der App",
    cardMapsTitulo: "Gebiet auf Google Maps ansehen ↗",
    cardMapsSub: "Zustiegspfade und Offline-GPS in der App",
    cardLocalizacaoTitulo: (l) => `Ort: ${l}`,
    cardLocalizacaoSub: "Zugang und Zustieg in der App",
    tituloSubentidadesCroqui: (n) => `Sektoren und Gruppen in diesem Gebiet (${n})`,
    tituloSubentidadesGrupo: (n) => `Sektoren in dieser Gruppe (${n})`,
    tituloSubentidadesSetor: (n) => `Routen und Boulder in diesem Sektor (${n})`,
    tituloViasIrmas: (n) => `Weitere Routen in diesem Sektor (${n})`,
    subtituloSubentidades:
      "Eingezeichnete Wandfotos und vollständige Betas offline in der Aresta-App.",
    metaSubGrupo: "Sektorgruppe",
    metaSubSetor: "Klettersektor",
    metaSubSetorComGrupo: (g) => `Sektor • ${g}`,
    resumoLogisticaAria: "Überblick und Logistik",
    logisticaSinalCelular: "📶 Mobilfunkempfang",
    logisticaCriancas: "🧒 Kinderfreundlich",
    logisticaBebes: "👶 Babyfreundlich",
    fichaTecnicaAria: "Technische Daten der Route",
    fichaTecnicaTitulo: "Technische Daten",
    seloDestaqueSetor: "★ Highlight im Sektor",
    fichaEquivalenciaGrau: "Gradumrechnung",
    fichaGrauBr: "BR",
    fichaGrauFr: "Französisch",
    fichaGrauYds: "YDS",
    fichaGrauVScale: "V-Skala",
    fichaGrauArtificial: "Technischer Grad",
    fichaInclinacaoParede: "Wandneigung",
    fichaExtensao: "Länge",
    fichaAltura: "Höhe",
    fichaEnfiadas: "Seillängen",
    formatarMaiorEnfiada: (m) => ` (längste Seillänge: ${m} m)`,
    fichaEstiloProtecao: "Absicherung",
    fichaProtecoesFixas: "Bohrhaken / Expressen",
    formatarProtecoesIntermediarias: (n) => `${n} Zwischensicherungen`,
    formatarProtecoesParada: (n) => `${n} am Stand`,
    fichaAncoragem: "Standplatz / Umlenker",
    fichaEquipamentoMovel: "Mobile Sicherungsmittel",
    fichaExposicao: "Ausgesetztheit",
    fichaDuracao: "Geschätzte Dauer",
    fichaConquista: "Erstbegehung",
    fichaDataAbertura: "Erstbegehungsdatum",
    fichaUltimaManutencao: "Letzte Wartung",
    secaoSobreAria: "Beschreibung und Informationen",
    secaoSobreTitulo: "Über dieses Gebiet / diese Linie",
    secaoInstitucionalAria: "Mitwirkende und lokaler Verein",
    secaoInstitucionalTitulo: "Community & Mitwirkende",
    rotuloCreditosGuia: "Autoren des Führers:",
    rotuloAssociacaoLocal: "Lokaler Verein:",
    rotuloApoioLocal: "Lokale Unterstützung:",
    formatarSufixoBetas: (t, v) =>
      t === 1 ? (v ? ", 1 Beta-Video" : ", 1 Beta") : v ? `, ${t} Beta-Videos` : `, ${t} Betas`,
    barraConversaoMapasEscalada: (e, s) =>
      e === 1
        ? `Statische Vorschau · Mit Zoom + 1 weiterer Karte dieser Route${s} und Offline-Modus in der App öffnen →`
        : `Statische Vorschau · Mit Zoom + ${e} weiteren Karten dieser Route${s} und Offline-Modus in der App öffnen →`,
    barraConversaoMapasSetor: (e, s) =>
      e === 1
        ? `Statische Vorschau · Mit Zoom + 1 weiterer Karte dieses Sektors${s} und Offline-Modus in der App öffnen →`
        : `Statische Vorschau · Mit Zoom + ${e} weiteren Karten dieses Sektors${s} und Offline-Modus in der App öffnen →`,
    barraConversaoViasVizinhas: (s) =>
      `Statische Vorschau · Mit Zoom, klickbaren Nachbarrouten${s} und Offline-Modus in der App öffnen →`,
    botaoMapaInterativo: (escopo, t) => {
      const alvo = escopo === "pico" ? "Gebiets" : escopo === "grupo" ? "Gruppe" : "Sektors";
      return t === 1
        ? `🗺 1 interaktive Karte dieses ${alvo} in der App öffnen`
        : `🗺 Alle ${t} interaktiven Karten dieses ${alvo} in der App öffnen`;
    },
    altMapaEscalada: (n, c) => `Statische Topo-Karte von ${n} in ${c}`,
    avisoTraducaoIa: "✨ KI-gestützte Übersetzung · Kann leichte Abweichungen vom Originalführer enthalten.",
    avisoTraducaoDesatualizada: "⚠ Diese Übersetzung ist möglicherweise nicht mehr auf dem neuesten Stand.",
    avisoConteudoOriginal: (sigla) =>
      `🌐 Inhalt in der Originalsprache (${sigla}) angezeigt — für diesen Führer ist noch keine Übersetzung verfügbar.`,
    erro404TituloAba: "Link nicht gefunden | Aresta Kletterführer",
    erro404Badge: "Fehler 404",
    erro404Titulo: "Link nicht gefunden",
    erro404Descricao:
      "Der angeforderte Kletterführer, Sektor oder die Route wurde nicht gefunden oder die Adresse ist fehlerhaft.",
    erro404BotaoExplorar: "Kletterführer auf Aresta entdecken",
  },
  it: {
    nomeSite: "Aresta Guide di Arrampicata",
    logoAria: "Aresta Climb - Home",
    alternarTemaAria: "Cambia tema chiaro e scuro",
    rotuloCroquis: "Guide",
    conhecerAppLongo: "Scopri l'App ↗",
    conhecerAppCurto: "App ↗",
    seletorIdiomaAria: "Seleziona lingua",
    rodapeTexto: "© 2026 Aresta Climb · Guide di arrampicata 100% offline",
    rodapeExplorarCroquis: "Esplora le Guide",
    disponivelNa: "Disponibile su",
    baixarAppStoreAria: "Scarica su Apple App Store",
    baixarGooglePlayAria: "Disponibile su Google Play",
    navegacaoEstruturalAria: "Percorso di navigazione",
    mapaInterativo: "Mappa interattiva",
    grauProjeto: "Progetto",
    tipoCroqui: "Guida di Arrampicata",
    tipoGrupo: "Gruppo di Settori",
    tipoSetor: "Settore di Arrampicata",
    tipoEscalada: "Via di Arrampicata",
    tipoBoulder: "Boulder",
    tipoHighline: "Highline",
    modalidadeEsportiva: "Sportiva",
    modalidadeTradicional: "Trad",
    modalidadeBoulder: "Boulder",
    modalidadeMultiplas: "Multipitch",
    modalidadeHighline: "Highline",
    contadorEsportivas: "Sportive",
    contadorTradicionais: "Trad / Protezioni veloci",
    contadorBoulders: "Boulder",
    contadorMultiplas: "Multipitch",
    contadorHighlines: "Highline",
    paredePositivo: "Placca",
    paredeVertical: "Verticale",
    paredeNegativo: "Strapiombo",
    protecaoTodaFixa: "Interamente a spit",
    protecaoMista: "Mista (spit e trad)",
    protecaoTodaMovel: "Interamente trad",
    secaoRegrasTitulo: "Regole",
    secaoExplorarTitulo: "Esplora",
    secaoComunidadeTitulo: "Comunità",
    highlineAcessoTitulo: "Accesso all'Highline",
    highlineAncoragemTitulo: "Ancoraggio",
    tituloIndice: "Guide di Arrampicata in Brasile | Aresta Climb",
    descricaoIndice: (c, e) =>
      `Esplora ${c} guide di arrampicata e ${e} vie e boulder su Aresta Climb. Trova le falesie sulla mappa e scarica i topo 100% offline nell'app.`,
    heroIndiceTitulo: "Guide di Arrampicata in Brasile",
    heroIndiceSubtitulo:
      "Esplora falesie, settori e vie catalogati dalla comunità. Scarica gratis Aresta Climb per foto delle pareti con linee tracciate, beta e GPS 100% offline.",
    pesquisarCatalogoAria: "Cerca nel catalogo",
    placeholderBusca: "Cerca falesia, città, settore, via o boulder (es: Cipó, 7a)...",
    filtrarPorEstadoAria: "Filtra per stato",
    formatarTodosFiltro: (t) => `Tutti (${t})`,
    estadoOutros: "Altri",
    paisPadrao: "Brasile",
    formatarContagemSetores: (n) => (n === 1 ? "1 settore" : `${n} settori`),
    formatarContagemEscaladas: (n) => (n === 1 ? "1 via" : `${n} vie`),
    formatarContagemGuias: (n) => (n === 1 ? "1 guida" : `${n} guide`),
    estadoVazioCatalogo: "Nessuna guida pubblicata al momento.",
    mapaPicosAria: "Mappa delle falesie di arrampicata",
    buscaSemResultados: "Nessuna via, settore o falesia trovata.",
    buscaRotuloCroqui: "Guida",
    buscaTipos: { croqui: "Guida", grupo: "Gruppo", setor: "Settore", escalada: "Via" },
    popupVerGuia: "Vedi guida →",
    tituloCroquiOg: (nome) => `${nome} | Aresta Guide di Arrampicata`,
    tituloEntidadeGrauOg: (n, g, c) => `${n} (${g}) — ${c} | Aresta`,
    tituloEntidadeOg: (n, c) => `${n} — ${c} | Aresta`,
    subtituloGraduacao: (g) => `Grado ${g}`,
    metaModalidade: (m) => `Stile: ${m}`,
    metaSetor: (s) => `Settore: ${s}`,
    metaGrupo: (g) => `Gruppo: ${g}`,
    metaCroqui: (c) => `Guida: ${c}`,
    metaLocal: (l) => `Località: ${l}`,
    sufixoDescricaoOg: "Apri l'app Aresta per consultare topo e vie offline.",
    bannerAppAria: "Scarica l'app Aresta Climb",
    bannerAppTopo: "GUIDA OFFLINE NELL'APP",
    bannerAppDesc:
      "Salva la guida completa sul telefono per foto delle pareti, linee delle vie, beta e mappe 100% offline in falesia.",
    jaTemApp: "Hai già installato Aresta?",
    abrirNoApp: "Apri nell'app →",
    cardCroquiTitulo: (n) => `Guida: ${n}`,
    cardCroquiSub: "Vedi tutti i settori di questa falesia →",
    cardGrupoTitulo: (n) => `Gruppo: ${n}`,
    cardGrupoSub: "Gruppo di settori della falesia",
    cardSetorTitulo: (n) => `Settore: ${n}`,
    cardSetorSub: "Vedi tutte le vie di questo settore →",
    cardGraduacaoTitulo: (g) => `Grado: ${g}`,
    cardGraduacaoSub: "Grado tecnico registrato nella guida",
    cardModalidadeTitulo: (m) => `Stile: ${m}`,
    cardModalidadeSub: "Stile e protezioni dettagliati nell'app",
    cardMapsTitulo: "Vedi zona su Google Maps ↗",
    cardMapsSub: "Sentieri interni e GPS offline nell'app",
    cardLocalizacaoTitulo: (l) => `Località: ${l}`,
    cardLocalizacaoSub: "Accesso e avvicinamento nell'app",
    tituloSubentidadesCroqui: (n) => `Settori e Gruppi di questa Falesia (${n})`,
    tituloSubentidadesGrupo: (n) => `Settori di questo Gruppo (${n})`,
    tituloSubentidadesSetor: (n) => `Vie e Boulder di questo Settore (${n})`,
    tituloViasIrmas: (n) => `Altre Vie in questo Settore (${n})`,
    subtituloSubentidades:
      "Foto delle pareti con linee tracciate e beta completi offline nell'app Aresta.",
    metaSubGrupo: "Gruppo di settori",
    metaSubSetor: "Settore di arrampicata",
    metaSubSetorComGrupo: (g) => `Settore • ${g}`,
    resumoLogisticaAria: "Riepilogo e logistica",
    logisticaSinalCelular: "📶 Segnale cellulare",
    logisticaCriancas: "🧒 Adatto ai bambini",
    logisticaBebes: "👶 Adatto ai neonati",
    fichaTecnicaAria: "Scheda tecnica della via",
    fichaTecnicaTitulo: "Scheda Tecnica",
    seloDestaqueSetor: "★ Classica del settore",
    fichaEquivalenciaGrau: "Equivalenza di grado",
    fichaGrauBr: "BR",
    fichaGrauFr: "Francese",
    fichaGrauYds: "YDS",
    fichaGrauVScale: "Grado V-Scale",
    fichaGrauArtificial: "Grado in artificiale",
    fichaInclinacaoParede: "Inclinazione della parete",
    fichaExtensao: "Lunghezza",
    fichaAltura: "Altezza",
    fichaEnfiadas: "Tiri",
    formatarMaiorEnfiada: (m) => ` (tiro più lungo: ${m} m)`,
    fichaEstiloProtecao: "Tipo di protezione",
    fichaProtecoesFixas: "Spit / Rinvii",
    formatarProtecoesIntermediarias: (n) => `${n} protezioni`,
    formatarProtecoesParada: (n) => `${n} in sosta`,
    fichaAncoragem: "Sosta / Ancoraggio",
    fichaEquipamentoMovel: "Protezioni veloci",
    fichaExposicao: "Esposizione",
    fichaDuracao: "Durata stimata",
    fichaConquista: "Prima salita",
    fichaDataAbertura: "Data di apertura",
    fichaUltimaManutencao: "Ultima manutenzione",
    secaoSobreAria: "Descrizione e informazioni",
    secaoSobreTitulo: "Su questo luogo / linea",
    secaoInstitucionalAria: "Crediti e associazione locale",
    secaoInstitucionalTitulo: "Comunità e Crediti",
    rotuloCreditosGuia: "Crediti della guida:",
    rotuloAssociacaoLocal: "Associazione locale:",
    rotuloApoioLocal: "Supporto locale:",
    formatarSufixoBetas: (t, v) =>
      t === 1 ? (v ? ", 1 video beta" : ", 1 beta") : v ? `, ${t} video beta` : `, ${t} beta`,
    barraConversaoMapasEscalada: (e, s) =>
      e === 1
        ? `Anteprima statica · Apri con zoom + 1 altra mappa di questa via${s} e modalità offline nell'App →`
        : `Anteprima statica · Apri con zoom + altre ${e} mappe di questa via${s} e modalità offline nell'App →`,
    barraConversaoMapasSetor: (e, s) =>
      e === 1
        ? `Anteprima statica · Apri con zoom + 1 altra mappa di questo settore${s} e modalità offline nell'App →`
        : `Anteprima statica · Apri con zoom + altre ${e} mappe di questo settore${s} e modalità offline nell'App →`,
    barraConversaoViasVizinhas: (s) =>
      `Anteprima statica · Apri con zoom, vie vicine cliccabili${s} e modalità offline nell'App →`,
    botaoMapaInterativo: (escopo, t) => {
      const alvo = escopo === "pico" ? "falesia" : escopo === "grupo" ? "gruppo" : "settore";
      return t === 1
        ? `🗺 Apri 1 mappa interattiva di questo ${alvo} nell'App`
        : `🗺 Apri tutte le ${t} mappe interattive di questo ${alvo} nell'App`;
    },
    altMapaEscalada: (n, c) => `Mappa statica della via ${n} a ${c}`,
    avisoTraducaoIa: "✨ Traduzione assistita da IA · Potrebbe contenere leggere imprecisioni rispetto alla guida originale.",
    avisoTraducaoDesatualizada: "⚠ Questa traduzione potrebbe non essere aggiornata rispetto all'ultima versione.",
    avisoConteudoOriginal: (sigla) =>
      `🌐 Contenuto mostrato nella lingua originale (${sigla}) — traduzione non ancora disponibile per questa guida.`,
    erro404TituloAba: "Link non trovato | Aresta Guide di Arrampicata",
    erro404Badge: "Errore 404",
    erro404Titulo: "Link non trovato",
    erro404Descricao:
      "La guida, il settore o la via richiesta non è stata trovata oppure l'indirizzo non è corretto.",
    erro404BotaoExplorar: "Esplora le guide su Aresta",
  },
  nl: {
    nomeSite: "Aresta Klimgidsen",
    logoAria: "Aresta Climb - Startpagina",
    alternarTemaAria: "Licht en donker thema wisselen",
    rotuloCroquis: "Klimgidsen",
    conhecerAppLongo: "Ontdek de App ↗",
    conhecerAppCurto: "App ↗",
    seletorIdiomaAria: "Taal selecteren",
    rodapeTexto: "© 2026 Aresta Climb · 100% offline klimgidsen",
    rodapeExplorarCroquis: "Klimgidsen verkennen",
    disponivelNa: "Beschikbaar in",
    baixarAppStoreAria: "Download in de Apple App Store",
    baixarGooglePlayAria: "Ontdek het op Google Play",
    navegacaoEstruturalAria: "Broodkruimelnavigatie",
    mapaInterativo: "Interactieve kaart",
    grauProjeto: "Project",
    tipoCroqui: "Klimgids",
    tipoGrupo: "Sectorgroep",
    tipoSetor: "Klimsector",
    tipoEscalada: "Klimroute",
    tipoBoulder: "Boulder",
    tipoHighline: "Highline",
    modalidadeEsportiva: "Sportklimmen",
    modalidadeTradicional: "Trad",
    modalidadeBoulder: "Boulder",
    modalidadeMultiplas: "Multipitch",
    modalidadeHighline: "Highline",
    contadorEsportivas: "Sportklimmen",
    contadorTradicionais: "Trad / Mobiel",
    contadorBoulders: "Boulders",
    contadorMultiplas: "Multipitch",
    contadorHighlines: "Highlines",
    paredePositivo: "Plaat",
    paredeVertical: "Verticaal",
    paredeNegativo: "Overhangend",
    protecaoTodaFixa: "Volledig behaakt",
    protecaoMista: "Gemengd (haken & mobiel)",
    protecaoTodaMovel: "Volledig trad",
    secaoRegrasTitulo: "Regels",
    secaoExplorarTitulo: "Verkennen",
    secaoComunidadeTitulo: "Gemeenschap",
    highlineAcessoTitulo: "Toegang tot de Highline",
    highlineAncoragemTitulo: "Anker",
    tituloIndice: "Klimgidsen in Brazilië | Aresta Climb",
    descricaoIndice: (c, e) =>
      `Verken ${c} klimgidsen en ${e} routes en boulders op Aresta Climb. Vind gebieden op de kaart en download topo's 100% offline in de app.`,
    heroIndiceTitulo: "Klimgidsen in Brazilië",
    heroIndiceSubtitulo:
      "Verken klimgebieden, sectoren en routes verzameld door de gemeenschap. Download Aresta Climb gratis voor wandfoto's, beta's en 100% offline GPS.",
    pesquisarCatalogoAria: "Zoeken in de catalogus",
    placeholderBusca: "Zoek gebied, stad, sector, route of boulder (bijv. Cipó, 7a)...",
    filtrarPorEstadoAria: "Filteren op staat",
    formatarTodosFiltro: (t) => `Alle (${t})`,
    estadoOutros: "Overig",
    paisPadrao: "Brazilië",
    formatarContagemSetores: (n) => (n === 1 ? "1 sector" : `${n} sectoren`),
    formatarContagemEscaladas: (n) => (n === 1 ? "1 klim" : `${n} klimroutes`),
    formatarContagemGuias: (n) => (n === 1 ? "1 gids" : `${n} gidsen`),
    estadoVazioCatalogo: "Momenteel zijn er geen klimgidsen gepubliceerd.",
    mapaPicosAria: "Kaart van klimgebieden",
    buscaSemResultados: "Geen route, sector of klimgebied gevonden.",
    buscaRotuloCroqui: "Gids",
    buscaTipos: { croqui: "Gids", grupo: "Groep", setor: "Sector", escalada: "Route" },
    popupVerGuia: "Gids bekijken →",
    tituloCroquiOg: (nome) => `${nome} | Aresta Klimgidsen`,
    tituloEntidadeGrauOg: (n, g, c) => `${n} (${g}) — ${c} | Aresta`,
    tituloEntidadeOg: (n, c) => `${n} — ${c} | Aresta`,
    subtituloGraduacao: (g) => `Waardering ${g}`,
    metaModalidade: (m) => `Stijl: ${m}`,
    metaSetor: (s) => `Sector: ${s}`,
    metaGrupo: (g) => `Groep: ${g}`,
    metaCroqui: (c) => `Gids: ${c}`,
    metaLocal: (l) => `Locatie: ${l}`,
    sufixoDescricaoOg: "Open de Aresta-app voor offline topo's en routes.",
    bannerAppAria: "Aresta Climb-app downloaden",
    bannerAppTopo: "OFFLINE KLIMGIDS IN DE APP",
    bannerAppDesc:
      "Sla de volledige gids op je telefoon op voor wandfoto's, routelijnen, beta's en 100% offline kaarten bij de rots.",
    jaTemApp: "Heb je Aresta al geïnstalleerd?",
    abrirNoApp: "Openen in de app →",
    cardCroquiTitulo: (n) => `Gids: ${n}`,
    cardCroquiSub: "Alle sectoren van dit gebied bekijken →",
    cardGrupoTitulo: (n) => `Groep: ${n}`,
    cardGrupoSub: "Groep van sectoren in dit gebied",
    cardSetorTitulo: (n) => `Sector: ${n}`,
    cardSetorSub: "Alle routes in deze sector bekijken →",
    cardGraduacaoTitulo: (g) => `Waardering: ${g}`,
    cardGraduacaoSub: "Technische waardering in de gids",
    cardModalidadeTitulo: (m) => `Stijl: ${m}`,
    cardModalidadeSub: "Stijl en beveiliging in detail in de app",
    cardMapsTitulo: "Gebied bekijken op Google Maps ↗",
    cardMapsSub: "Aanlooppaden en offline GPS in de app",
    cardLocalizacaoTitulo: (l) => `Locatie: ${l}`,
    cardLocalizacaoSub: "Toegang en aanlooproutes in de app",
    tituloSubentidadesCroqui: (n) => `Sectoren en Groepen in dit Gebied (${n})`,
    tituloSubentidadesGrupo: (n) => `Sectoren in deze Groep (${n})`,
    tituloSubentidadesSetor: (n) => `Routes en Boulders in deze Sector (${n})`,
    tituloViasIrmas: (n) => `Andere Routes in deze Sector (${n})`,
    subtituloSubentidades:
      "Ingetekende wandfoto's en volledige beta's offline beschikbaar in de Aresta-app.",
    metaSubGrupo: "Sectorgroep",
    metaSubSetor: "Klimsector",
    metaSubSetorComGrupo: (g) => `Sector • ${g}`,
    resumoLogisticaAria: "Overzicht en logistiek",
    logisticaSinalCelular: "📶 Mobiel bereik",
    logisticaCriancas: "🧒 Kindvriendelijk",
    logisticaBebes: "👶 Babyvriendelijk",
    fichaTecnicaAria: "Technische gegevens van de route",
    fichaTecnicaTitulo: "Technische Gegevens",
    seloDestaqueSetor: "★ Aanrader van de sector",
    fichaEquivalenciaGrau: "Graadvergelijking",
    fichaGrauBr: "BR",
    fichaGrauFr: "Frans",
    fichaGrauYds: "YDS",
    fichaGrauVScale: "V-schaal",
    fichaGrauArtificial: "Artificiële graad",
    fichaInclinacaoParede: "Wandhelling",
    fichaExtensao: "Lengte",
    fichaAltura: "Hoogte",
    fichaEnfiadas: "Touwlengtes",
    formatarMaiorEnfiada: (m) => ` (langste touwlengte: ${m} m)`,
    fichaEstiloProtecao: "Beveiligingsstijl",
    fichaProtecoesFixas: "Haken / Setjes",
    formatarProtecoesIntermediarias: (n) => `${n} tussenzekeringen`,
    formatarProtecoesParada: (n) => `${n} aan het anker`,
    fichaAncoragem: "Anker / Standplaats",
    fichaEquipamentoMovel: "Mobiele zekeringen",
    fichaExposicao: "Blootstelling",
    fichaDuracao: "Geschatte duur",
    fichaConquista: "Eerste beklimming",
    fichaDataAbertura: "Openingsdatum",
    fichaUltimaManutencao: "Laatste onderhoud",
    secaoSobreAria: "Beschrijving en informatie",
    secaoSobreTitulo: "Over deze plek / lijn",
    secaoInstitucionalAria: "Credits en lokale vereniging",
    secaoInstitucionalTitulo: "Gemeenschap & Credits",
    rotuloCreditosGuia: "Gidscredits:",
    rotuloAssociacaoLocal: "Lokale vereniging:",
    rotuloApoioLocal: "Lokale steun:",
    formatarSufixoBetas: (t, v) =>
      t === 1 ? (v ? ", 1 betavideo" : ", 1 beta") : v ? `, ${t} betavideo's` : `, ${t} beta's`,
    barraConversaoMapasEscalada: (e, s) =>
      e === 1
        ? `Statisch voorbeeld · Open met zoom + 1 extra kaart van deze route${s} en offline modus in de App →`
        : `Statisch voorbeeld · Open met zoom + ${e} extra kaarten van deze route${s} en offline modus in de App →`,
    barraConversaoMapasSetor: (e, s) =>
      e === 1
        ? `Statisch voorbeeld · Open met zoom + 1 extra kaart van deze sector${s} en offline modus in de App →`
        : `Statisch voorbeeld · Open met zoom + ${e} extra kaarten van deze sector${s} en offline modus in de App →`,
    barraConversaoViasVizinhas: (s) =>
      `Statisch voorbeeld · Open met zoom, klikbare buurroutes${s} en offline modus in de App →`,
    botaoMapaInterativo: (escopo, t) => {
      const alvo = escopo === "pico" ? "gebied" : escopo === "grupo" ? "groep" : "sector";
      return t === 1
        ? `🗺 1 interactieve kaart van dit ${alvo} openen in de App`
        : `🗺 Alle ${t} interactieve kaarten van dit ${alvo} openen in de App`;
    },
    altMapaEscalada: (n, c) => `Statische topokaart van ${n} in ${c}`,
    avisoTraducaoIa: "✨ AI-ondersteunde vertaling · Kan kleine afwijkingen bevatten t.o.v. de originele gids.",
    avisoTraducaoDesatualizada: "⚠ Deze vertaling is mogelijk verouderd t.o.v. de nieuwste versie van de gids.",
    avisoConteudoOriginal: (sigla) =>
      `🌐 Inhoud weergegeven in de oorspronkelijke taal (${sigla}) — vertaling is nog niet beschikbaar voor deze gids.`,
    erro404TituloAba: "Link niet gevonden | Aresta Klimgidsen",
    erro404Badge: "Fout 404",
    erro404Titulo: "Link niet gevonden",
    erro404Descricao:
      "De opgevraagde klimgids, sector of route is niet gevonden of het adres is onjuist.",
    erro404BotaoExplorar: "Klimgidsen verkennen op Aresta",
  },
  ja: {
    nomeSite: "Aresta クライミングトポ",
    logoAria: "Aresta Climb - ホーム",
    alternarTemaAria: "ライト・ダークテーマを切り替え",
    rotuloCroquis: "トポ一覧",
    conhecerAppLongo: "アプリを見る ↗",
    conhecerAppCurto: "アプリ ↗",
    seletorIdiomaAria: "言語を選択",
    rodapeTexto: "© 2026 Aresta Climb · 完全オフライン対応クライミングトポ",
    rodapeExplorarCroquis: "トポを探す",
    disponivelNa: "ダウンロード",
    baixarAppStoreAria: "Apple App Storeからダウンロード",
    baixarGooglePlayAria: "Google Playで手に入れよう",
    navegacaoEstruturalAria: "パンくずリスト",
    mapaInterativo: "インタラクティブマップ",
    grauProjeto: "プロジェクト",
    tipoCroqui: "クライミングトポ",
    tipoGrupo: "エリアグループ",
    tipoSetor: "エリア・セクター",
    tipoEscalada: "ルート",
    tipoBoulder: "ボルダー",
    tipoHighline: "ハイライン",
    modalidadeEsportiva: "スポーツ",
    modalidadeTradicional: "トラッド",
    modalidadeBoulder: "ボルダー",
    modalidadeMultiplas: "マルチピッチ",
    modalidadeHighline: "ハイライン",
    contadorEsportivas: "スポーツ",
    contadorTradicionais: "トラッド",
    contadorBoulders: "ボルダー",
    contadorMultiplas: "マルチピッチ",
    contadorHighlines: "ハイライン",
    paredePositivo: "スラブ",
    paredeVertical: "垂壁",
    paredeNegativo: "薄被り・オーバーハング",
    protecaoTodaFixa: "オールボルト",
    protecaoMista: "ミックス（ボルト＆ギア）",
    protecaoTodaMovel: "オールトラッド",
    secaoRegrasTitulo: "ルール",
    secaoExplorarTitulo: "探索",
    secaoComunidadeTitulo: "コミュニティ",
    highlineAcessoTitulo: "ハイラインへのアクセス",
    highlineAncoragemTitulo: "アンカー",
    tituloIndice: "ブラジルのクライミングトポ | Aresta Climb",
    descricaoIndice: (c, e) =>
      `Aresta Climbで${c}件のクライミングトポと${e}本のルート・ボルダーを探索。マップで岩場を探し、アプリで100%オフライン利用できます。`,
    heroIndiceTitulo: "ブラジルのクライミングトポ",
    heroIndiceSubtitulo:
      "コミュニティが整備した岩場・エリア・ルートを探索。ライン入り岩壁写真、ムーブ動画、完全オフラインGPSは無料のAresta Climbアプリで。",
    pesquisarCatalogoAria: "カタログを検索",
    placeholderBusca: "岩場、都市、エリア、ルート、グレードを検索（例: Cipó, 7a）...",
    filtrarPorEstadoAria: "州で絞り込む",
    formatarTodosFiltro: (t) => `すべて (${t})`,
    estadoOutros: "その他",
    paisPadrao: "ブラジル",
    formatarContagemSetores: (n) => `${n}エリア`,
    formatarContagemEscaladas: (n) => `${n}本`,
    formatarContagemGuias: (n) => `${n}件のトポ`,
    estadoVazioCatalogo: "現在公開されているトポはありません。",
    mapaPicosAria: "クライミング岩場マップ",
    buscaSemResultados: "該当するルート、エリア、岩場が見つかりません。",
    buscaRotuloCroqui: "トポ",
    buscaTipos: { croqui: "トポ", grupo: "グループ", setor: "エリア", escalada: "ルート" },
    popupVerGuia: "トポを見る →",
    tituloCroquiOg: (nome) => `${nome} | Aresta クライミングトポ`,
    tituloEntidadeGrauOg: (n, g, c) => `${n} (${g}) — ${c} | Aresta`,
    tituloEntidadeOg: (n, c) => `${n} — ${c} | Aresta`,
    subtituloGraduacao: (g) => `グレード ${g}`,
    metaModalidade: (m) => `スタイル: ${m}`,
    metaSetor: (s) => `エリア: ${s}`,
    metaGrupo: (g) => `グループ: ${g}`,
    metaCroqui: (c) => `トポ: ${c}`,
    metaLocal: (l) => `所在地: ${l}`,
    sufixoDescricaoOg: "Arestaアプリでオフラインのトポとルートを確認できます。",
    bannerAppAria: "Aresta Climbアプリをダウンロード",
    bannerAppTopo: "アプリでオフライン閲覧",
    bannerAppDesc:
      "ガイド全体をスマホに保存して、岩壁写真・ルートライン・ムーブ情報・マップを岩場で100%オフライン確認できます。",
    jaTemApp: "すでにArestaをお持ちですか？",
    abrirNoApp: "アプリで開く →",
    cardCroquiTitulo: (n) => `トポ: ${n}`,
    cardCroquiSub: "この岩場の全エリアを見る →",
    cardGrupoTitulo: (n) => `グループ: ${n}`,
    cardGrupoSub: "この岩場のエリアグループ",
    cardSetorTitulo: (n) => `エリア: ${n}`,
    cardSetorSub: "このエリアの全ルートを見る →",
    cardGraduacaoTitulo: (g) => `グレード: ${g}`,
    cardGraduacaoSub: "トポに登録された技術グレード",
    cardModalidadeTitulo: (m) => `スタイル: ${m}`,
    cardModalidadeSub: "詳細なスタイルとプロテクションはアプリで",
    cardMapsTitulo: "Googleマップで周辺を見る ↗",
    cardMapsSub: "アプローチとオフラインGPSはアプリで利用可能",
    cardLocalizacaoTitulo: (l) => `所在地: ${l}`,
    cardLocalizacaoSub: "アクセス・アプローチ情報はアプリで確認",
    tituloSubentidadesCroqui: (n) => `この岩場のエリア・グループ (${n})`,
    tituloSubentidadesGrupo: (n) => `このグループのエリア (${n})`,
    tituloSubentidadesSetor: (n) => `このエリアのルート・ボルダー (${n})`,
    tituloViasIrmas: (n) => `このエリアの他のルート (${n})`,
    subtituloSubentidades: "ライン入り岩壁写真と詳細なムーブはArestaアプリでオフライン閲覧できます。",
    metaSubGrupo: "エリアグループ",
    metaSubSetor: "クライミングエリア",
    metaSubSetorComGrupo: (g) => `エリア • ${g}`,
    resumoLogisticaAria: "概要・設備情報",
    logisticaSinalCelular: "📶 携帯電波あり",
    logisticaCriancas: "🧒 子ども向け",
    logisticaBebes: "👶 乳幼児連れ可",
    fichaTecnicaAria: "ルート詳細データ",
    fichaTecnicaTitulo: "テクニカルデータ",
    seloDestaqueSetor: "★ おすすめルート",
    fichaEquivalenciaGrau: "グレード換算",
    fichaGrauBr: "BR",
    fichaGrauFr: "フレンチ",
    fichaGrauYds: "YDS",
    fichaGrauVScale: "Vグレード",
    fichaGrauArtificial: "エイドグレード",
    fichaInclinacaoParede: "壁の傾斜",
    fichaExtensao: "長さ",
    fichaAltura: "高さ",
    fichaEnfiadas: "ピッチ数",
    formatarMaiorEnfiada: (m) => `（最長ピッチ: ${m} m）`,
    fichaEstiloProtecao: "プロテクション形式",
    fichaProtecoesFixas: "ボルト・ヌンチャク",
    formatarProtecoesIntermediarias: (n) => `中間支点 ${n}`,
    formatarProtecoesParada: (n) => `終了点 ${n}`,
    fichaAncoragem: "終了点・アンカー",
    fichaEquipamentoMovel: "必要カム・ナッツ",
    fichaExposicao: "ランナウト・危険度",
    fichaDuracao: "所要時間目安",
    fichaConquista: "初登者",
    fichaDataAbertura: "初登日・年",
    fichaUltimaManutencao: "最終整備日",
    secaoSobreAria: "解説と情報",
    secaoSobreTitulo: "解説・詳細",
    secaoInstitucionalAria: "クレジットと地元団体",
    secaoInstitucionalTitulo: "コミュニティとクレジット",
    rotuloCreditosGuia: "トポ制作:",
    rotuloAssociacaoLocal: "地元クライミング団体:",
    rotuloApoioLocal: "地域サポーター:",
    formatarSufixoBetas: (t, v) => (v ? `・ベータ動画${t}件` : `・ベータ${t}件`),
    barraConversaoMapasEscalada: (e, s) =>
      `静的プレビュー · アプリでズーム＋このルートの他${e}枚のマップ${s}とオフライン表示 →`,
    barraConversaoMapasSetor: (e, s) =>
      `静的プレビュー · アプリでズーム＋このエリアの他${e}枚のマップ${s}とオフライン表示 →`,
    barraConversaoViasVizinhas: (s) =>
      `静的プレビュー · アプリでズーム・隣接ルート選択${s}・オフライン表示 →`,
    botaoMapaInterativo: (escopo, t) => {
      const alvo = escopo === "pico" ? "岩場" : escopo === "grupo" ? "グループ" : "エリア";
      return `🗺 この${alvo}のインタラクティブマップ（${t}枚）をアプリで開く`;
    },
    altMapaEscalada: (n, c) => `${c}のルート「${n}」の静的トポマップ`,
    avisoTraducaoIa: "✨ AI支援翻訳 · 原文トポと細部が異なる場合があります。",
    avisoTraducaoDesatualizada: "⚠ この翻訳は最新のトポ内容より古い可能性があります。",
    avisoConteudoOriginal: (sigla) =>
      `🌐 原文言語（${sigla}）で表示しています — このトポの翻訳はまだ公開されていません。`,
    erro404TituloAba: "リンクが見つかりません | Aresta クライミングトポ",
    erro404Badge: "エラー 404",
    erro404Titulo: "リンクが見つかりません",
    erro404Descricao:
      "指定されたクライミングトポ、エリア、またはルートが見つからないか、URLが正しくありません。",
    erro404BotaoExplorar: "Arestaでトポを探す",
  },
  ar: {
    nomeSite: "أريستا لأدلة التسلق",
    logoAria: "Aresta Climb - الرئيسية",
    alternarTemaAria: "تبديل المظهر الفاتح والداكن",
    rotuloCroquis: "الأدلة",
    conhecerAppLongo: "استكشف التطبيق ↗",
    conhecerAppCurto: "التطبيق ↗",
    seletorIdiomaAria: "اختيار اللغة",
    rodapeTexto: "© 2026 Aresta Climb · أدلة تسلق تعمل 100% دون اتصال",
    rodapeExplorarCroquis: "استكشف الأدلة",
    disponivelNa: "متوفر على",
    baixarAppStoreAria: "التنزيل من Apple App Store",
    baixarGooglePlayAria: "احصل عليه من Google Play",
    navegacaoEstruturalAria: "مسار التنقل",
    mapaInterativo: "خريطة تفاعلية",
    grauProjeto: "مشروع",
    tipoCroqui: "دليل تسلق",
    tipoGrupo: "مجموعة قطاعات",
    tipoSetor: "قطاع تسلق",
    tipoEscalada: "مسار تسلق",
    tipoBoulder: "بولدر",
    tipoHighline: "هايلاين",
    modalidadeEsportiva: "تسلق رياضي",
    modalidadeTradicional: "تسلق تقليدي",
    modalidadeBoulder: "بولدر",
    modalidadeMultiplas: "متعدد المراحل",
    modalidadeHighline: "هايلاين",
    contadorEsportivas: "رياضية",
    contadorTradicionais: "تقليدية",
    contadorBoulders: "بولدر",
    contadorMultiplas: "متعددة المراحل",
    contadorHighlines: "هايلاين",
    paredePositivo: "مائل للخلف",
    paredeVertical: "عمودي",
    paredeNegativo: "متدلٍ",
    protecaoTodaFixa: "مسامير ثابتة بالكامل",
    protecaoMista: "مختلطة (ثابتة ومتحركة)",
    protecaoTodaMovel: "حماية متحركة بالكامل",
    secaoRegrasTitulo: "القواعد",
    secaoExplorarTitulo: "استكشاف",
    secaoComunidadeTitulo: "المجتمع",
    highlineAcessoTitulo: "الوصول إلى الهايلاين",
    highlineAncoragemTitulo: "نقطة التثبيت",
    tituloIndice: "أدلة التسلق في البرازيل | Aresta Climb",
    descricaoIndice: (c, e) =>
      `استكشف ${c} دليل تسلق و${e} مسار وبولدر على Aresta Climb. اعثر على مواقع التسلق على الخريطة وحمّل الأدلة للعمل 100% دون اتصال.`,
    heroIndiceTitulo: "أدلة التسلق في البرازيل",
    heroIndiceSubtitulo:
      "استكشف مواقع وقطاعات ومسارات التسلق الموثقة من المجتمع. حمّل تطبيق Aresta Climb مجاناً لصور الجدران وخطوط المسارات وGPS دون اتصال.",
    pesquisarCatalogoAria: "البحث في الدليل",
    placeholderBusca: "ابحث عن موقع أو مدينة أو قطاع أو مسار أو درجة (مثال: Cipó, 7a)...",
    filtrarPorEstadoAria: "تصفية حسب الولاية",
    formatarTodosFiltro: (t) => `الكل (${t})`,
    estadoOutros: "أخرى",
    paisPadrao: "البرازيل",
    formatarContagemSetores: (n) => (n === 1 ? "قطاع واحد" : `${n} قطاعات`),
    formatarContagemEscaladas: (n) => (n === 1 ? "مسار واحد" : `${n} مسار`),
    formatarContagemGuias: (n) => (n === 1 ? "دليل واحد" : `${n} أدلة`),
    estadoVazioCatalogo: "لا توجد أدلة منشورة حالياً.",
    mapaPicosAria: "خريطة مواقع التسلق",
    buscaSemResultados: "لم يتم العثور على أي مسار أو قطاع أو موقع.",
    buscaRotuloCroqui: "دليل",
    buscaTipos: { croqui: "دليل", grupo: "مجموعة", setor: "قطاع", escalada: "مسار" },
    popupVerGuia: "عرض الدليل ←",
    tituloCroquiOg: (nome) => `${nome} | أريستا لأدلة التسلق`,
    tituloEntidadeGrauOg: (n, g, c) => `${n} (${g}) — ${c} | Aresta`,
    tituloEntidadeOg: (n, c) => `${n} — ${c} | Aresta`,
    subtituloGraduacao: (g) => `الدرجة ${g}`,
    metaModalidade: (m) => `النوع: ${m}`,
    metaSetor: (s) => `القطاع: ${s}`,
    metaGrupo: (g) => `المجموعة: ${g}`,
    metaCroqui: (c) => `الدليل: ${c}`,
    metaLocal: (l) => `الموقع: ${l}`,
    sufixoDescricaoOg: "افتح تطبيق Aresta لعرض الأدلة والمسارات دون اتصال.",
    bannerAppAria: "تنزيل تطبيق Aresta Climb",
    bannerAppTopo: "دليل دون اتصال في التطبيق",
    bannerAppDesc:
      "احفظ الدليل الكامل على هاتفك لعرض صور الجدار وخطوط المسارات والمعلومات والخرائط 100% دون اتصال.",
    jaTemApp: "هل لديك تطبيق Aresta بالفعل؟",
    abrirNoApp: "فتح في التطبيق ←",
    cardCroquiTitulo: (n) => `الدليل: ${n}`,
    cardCroquiSub: "عرض جميع قطاعات هذا الموقع ←",
    cardGrupoTitulo: (n) => `المجموعة: ${n}`,
    cardGrupoSub: "مجموعة قطاعات في الموقع",
    cardSetorTitulo: (n) => `القطاع: ${n}`,
    cardSetorSub: "عرض جميع مسارات هذا القطاع ←",
    cardGraduacaoTitulo: (g) => `الدرجة: ${g}`,
    cardGraduacaoSub: "الدرجة الفنية المسجلة في الدليل",
    cardModalidadeTitulo: (m) => `النوع: ${m}`,
    cardModalidadeSub: "تفاصيل الأسلوب والحماية داخل التطبيق",
    cardMapsTitulo: "عرض المنطقة على خرائط Google ↗",
    cardMapsSub: "المسارات الداخلية وGPS دون اتصال في التطبيق",
    cardLocalizacaoTitulo: (l) => `الموقع: ${l}`,
    cardLocalizacaoSub: "مسارات الوصول والاقتراب داخل التطبيق",
    tituloSubentidadesCroqui: (n) => `قطاعات ومجموعات هذا الموقع (${n})`,
    tituloSubentidadesGrupo: (n) => `قطاعات هذه المجموعة (${n})`,
    tituloSubentidadesSetor: (n) => `مسارات وبولدر هذا القطاع (${n})`,
    tituloViasIrmas: (n) => `مسارات أخرى في هذا القطاع (${n})`,
    subtituloSubentidades:
      "صور الجدران المرسومة وتفاصيل التسلق الكاملة متوفرة دون اتصال في تطبيق Aresta.",
    metaSubGrupo: "مجموعة قطاعات",
    metaSubSetor: "قطاع تسلق",
    metaSubSetorComGrupo: (g) => `قطاع • ${g}`,
    resumoLogisticaAria: "الملخص والخدمات",
    logisticaSinalCelular: "📶 تغطية خلوية",
    logisticaCriancas: "🧒 مناسب للأطفال",
    logisticaBebes: "👶 مناسب للرضّع",
    fichaTecnicaAria: "البطاقة الفنية للمسار",
    fichaTecnicaTitulo: "البطاقة الفنية",
    seloDestaqueSetor: "★ أبرز مسارات القطاع",
    fichaEquivalenciaGrau: "معادلة الدرجة",
    fichaGrauBr: "BR",
    fichaGrauFr: "فرنسي",
    fichaGrauYds: "YDS",
    fichaGrauVScale: "مقياس V",
    fichaGrauArtificial: "درجة التسلق الصناعي",
    fichaInclinacaoParede: "ميل الجدار",
    fichaExtensao: "الطول",
    fichaAltura: "الارتفاع",
    fichaEnfiadas: "المراحل",
    formatarMaiorEnfiada: (m) => ` (أطول مرحلة: ${m} م)`,
    fichaEstiloProtecao: "نوع الحماية",
    fichaProtecoesFixas: "نقاط ثابتة / حلقات سريعة",
    formatarProtecoesIntermediarias: (n) => `${n} نقطة حماية`,
    formatarProtecoesParada: (n) => `${n} في المحطة`,
    fichaAncoragem: "المحطة / التثبيت",
    fichaEquipamentoMovel: "معدات الحماية المتحركة",
    fichaExposicao: "مستوى التعرض",
    fichaDuracao: "المدة المقدرة",
    fichaConquista: "أول صعود",
    fichaDataAbertura: "تاريخ الفتح",
    fichaUltimaManutencao: "آخر صيانة",
    secaoSobreAria: "الوصف والمعلومات",
    secaoSobreTitulo: "حول هذا الموقع / المسار",
    secaoInstitucionalAria: "الاعتمادات والجمعية المحلية",
    secaoInstitucionalTitulo: "المجتمع والاعتمادات",
    rotuloCreditosGuia: "إعداد الدليل:",
    rotuloAssociacaoLocal: "الجمعية المحلية:",
    rotuloApoioLocal: "الدعم المحلي:",
    formatarSufixoBetas: (t, v) =>
      t === 1 ? (v ? "، فيديو بيتا واحد" : "، بيتا واحد") : v ? `، ${t} فيديوهات بيتا` : `، ${t} بيتا`,
    barraConversaoMapasEscalada: (e, s) =>
      e === 1
        ? `معاينة ثابتة · افتح مع التكبير + خريطة إضافية لهذا المسار${s} والوضع دون اتصال في التطبيق ←`
        : `معاينة ثابتة · افتح مع التكبير + ${e} خرائط إضافية لهذا المسار${s} والوضع دون اتصال في التطبيق ←`,
    barraConversaoMapasSetor: (e, s) =>
      e === 1
        ? `معاينة ثابتة · افتح مع التكبير + خريطة إضافية لهذا القطاع${s} والوضع دون اتصال في التطبيق ←`
        : `معاينة ثابتة · افتح مع التكبير + ${e} خرائط إضافية لهذا القطاع${s} والوضع دون اتصال في التطبيق ←`,
    barraConversaoViasVizinhas: (s) =>
      `معاينة ثابتة · افتح مع التكبير والمسارات المجاورة القابلة للنقر${s} والوضع دون اتصال في التطبيق ←`,
    botaoMapaInterativo: (escopo, t) => {
      const alvo = escopo === "pico" ? "الموقع" : escopo === "grupo" ? "المجموعة" : "القطاع";
      return t === 1
        ? `🗺 فتح خريطة تفاعلية واحدة لهذا ${alvo} في التطبيق`
        : `🗺 فتح جميع الخرائط التفاعلية (${t}) لهذا ${alvo} في التطبيق`;
    },
    altMapaEscalada: (n, c) => `خريطة ثابتة لمسار ${n} في ${c}`,
    avisoTraducaoIa: "✨ ترجمة بمساعدة الذكاء الاصطناعي · قد تحتوي على فروق طفيفة عن الدليل الأصلي.",
    avisoTraducaoDesatualizada: "⚠ قد تكون هذه الترجمة قديمة مقارنة بأحدث إصدار من الدليل.",
    avisoConteudoOriginal: (sigla) =>
      `🌐 المحتوى معروض بلغته الأصلية (${sigla}) — الترجمة غير متوفرة بعد لهذا الدليل.`,
    erro404TituloAba: "الرابط غير موجود | أريستا لأدلة التسلق",
    erro404Badge: "خطأ 404",
    erro404Titulo: "الرابط غير موجود",
    erro404Descricao:
      "لم يتم العثور على دليل التسلق أو القطاع أو المسار المطلوب أو أن العنوان غير صحيح.",
    erro404BotaoExplorar: "استكشف الأدلة على أريستا",
  },
};

function escaparAtributoHtml(texto: string): string {
  return texto
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Lista todos os códigos-base presentes no dicionário da vitrine para teste de paridade 1:1. */
export function listarIdiomasDicionarioVitrine(): readonly IdiomaOficialAresta[] {
  return Object.keys(DICIONARIOS_VITRINE) as IdiomaOficialAresta[];
}

/** Obtém os metadados oficiais de `aresta_api` para um dos 9 idiomas da vitrine. */
export function obterMetadadosIdiomaVitrine(
  idioma: IdiomaOficialAresta,
): MetadadosIdiomaAresta {
  return MAPA_METADADOS_POR_IDIOMA.get(idioma)!;
}

/** Obtém o dicionário localizado da vitrine para o idioma oficial informado. */
export function obterDicionarioVitrine(
  idioma: IdiomaOficialAresta,
): DicionarioVitrine {
  return DICIONARIOS_VITRINE[idioma];
}

/**
 * Normaliza uma tag BCP 47 arbitrária (ex.: `pt-BR`, `ar_SA`, `JA`) para um dos 9 códigos-base
 * oficiais de `IDIOMAS_OFICIAIS_ARESTA`, retornando `null` se não pertencer ao catálogo.
 */
export function normalizarIdiomaOficialVitrine(
  bruto: string | null | undefined,
): IdiomaOficialAresta | null {
  const limpo = (bruto ?? "").trim().replaceAll("_", "-");
  if (!limpo || !REGEX_BCP47_SEGURO.test(limpo)) {
    return null;
  }
  const base = limpo.split("-")[0].toLowerCase();
  return (IDIOMAS_OFICIAIS_ARESTA as readonly string[]).includes(base)
    ? (base as IdiomaOficialAresta)
    : null;
}

/**
 * Valida e normaliza uma tag BCP 47 externa (ex.: `croqui.idioma_original`) contra injeção de atributo HTML,
 * promovendo vazio, `"pt"` ou formato inválido para `"pt-BR"`.
 */
export function sanitizarTagBcp47Vitrine(bruto: string | null | undefined): string {
  const limpo = (bruto ?? "").trim().replaceAll("_", "-");
  if (!limpo || !REGEX_BCP47_SEGURO.test(limpo)) {
    return "pt-BR";
  }
  const partes = limpo.split("-");
  const saida: string[] = [partes[0].toLowerCase()];
  for (let i = 1; i < partes.length; i++) {
    const sub = partes[i];
    if (sub.length === 4 && /^[a-zA-Z]+$/.test(sub)) {
      saida.push(sub[0].toUpperCase() + sub.slice(1).toLowerCase());
    } else if (sub.length === 2 && /^[a-zA-Z]+$/.test(sub)) {
      saida.push(sub.toUpperCase());
    } else {
      saida.push(sub.toLowerCase());
    }
  }
  const resultado = saida.join("-");
  return resultado === "pt" ? "pt-BR" : resultado;
}

/** Infere a direção bidirecional (`rtl` | `ltr`) de uma tag BCP 47. */
export function inferirDirecaoTagBcp47(tag: string): "rtl" | "ltr" {
  const base = sanitizarTagBcp47Vitrine(tag).split("-")[0].toLowerCase();
  return IDIOMAS_RTL_CONHECIDOS.has(base) ? "rtl" : "ltr";
}

/** Verifica se duas tags BCP 47 representam o mesmo idioma via negociação hierárquica. */
export function idiomasBcp47Equivalentes(tagA: string, tagB: string): boolean {
  const normA = sanitizarTagBcp47Vitrine(tagA);
  const normB = sanitizarTagBcp47Vitrine(tagB);
  if (normA.toLowerCase() === normB.toLowerCase()) {
    return true;
  }
  const oficialA = normalizarIdiomaOficialVitrine(normA);
  const oficialB = normalizarIdiomaOficialVitrine(normB);
  return oficialA !== null && oficialA === oficialB;
}

/**
 * Negocia o melhor idioma oficial de `IDIOMAS_OFICIAIS_ARESTA` a partir de `Accept-Language`
 * conforme RFC 9110 (ordenação estável por `q`-value, ignorando `q <= 0`, `q > 1`, `NaN` e `*`).
 */
export function negociarIdiomaAcceptLanguageVitrine(
  cabecalho: string | null | undefined,
): IdiomaOficialAresta | null {
  const bruto = (cabecalho ?? "").trim();
  if (!bruto) {
    return null;
  }
  const candidatos: Array<{ idioma: IdiomaOficialAresta; q: number; ordem: number }> = [];
  const entradas = bruto.split(",");
  for (let i = 0; i < entradas.length; i++) {
    const pedacos = entradas[i].trim().split(";");
    const tag = pedacos[0]?.trim() ?? "";
    if (!tag || tag === "*") continue;
    let q = 1;
    let qValido = true;
    for (let j = 1; j < pedacos.length; j++) {
      const [chave, valor] = pedacos[j].trim().split("=");
      if (chave?.trim().toLowerCase() === "q") {
        const parsed = Number(valor?.trim());
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
          qValido = false;
        } else {
          q = parsed;
        }
      }
    }
    if (!qValido || q <= 0) continue;
    const idioma = normalizarIdiomaOficialVitrine(tag);
    if (idioma) {
      candidatos.push({ idioma, q, ordem: i });
    }
  }
  candidatos.sort((a, b) => (b.q !== a.q ? b.q - a.q : a.ordem - b.ordem));
  return candidatos[0]?.idioma ?? null;
}

/** Resultado da negociação de idioma para rotas sem prefixo (`aresta.cc` / `app.arestaclimb.com`). */
export interface ResolucaoIdiomaNegociadoVitrine {
  idioma: IdiomaOficialAresta;
  explicitoQuery: boolean;
  variarPorAcceptLanguage: boolean;
}

/** Resolve idioma pela cascata fechada `?lang=` → `Accept-Language` → `pt` (`pt-BR`). */
export function resolverIdiomaNegociadoVitrine(
  queryLang: string | null | undefined,
  acceptLanguage: string | null | undefined,
): ResolucaoIdiomaNegociadoVitrine {
  const explicito = normalizarIdiomaOficialVitrine(queryLang);
  if (explicito) {
    return {
      idioma: explicito,
      explicitoQuery: true,
      variarPorAcceptLanguage: false,
    };
  }
  const negociado = negociarIdiomaAcceptLanguageVitrine(acceptLanguage);
  return {
    idioma: negociado ?? "pt",
    explicitoQuery: false,
    variarPorAcceptLanguage: true,
  };
}

/** Resultado da extração de prefixo de idioma em rotas `/croquis*` e `/<lang>/croquis*`. */
export interface PrefixoIdiomaVitrineExtraido {
  idioma: IdiomaOficialAresta;
  caminhoBase: string;
  possuiPrefixo: boolean;
}

/**
 * Identifica rotas da vitrine `/croquis*` (`pt`) ou `/<lang>/croquis*` (os 8 idiomas não-`pt`),
 * retornando o idioma e o caminho base sem prefixo (ex.: `/croquis/UID/slug`).
 */
export function extrairPrefixoIdiomaVitrine(
  pathname: string,
): PrefixoIdiomaVitrineExtraido | null {
  if (pathname === "/croquis" || pathname.startsWith("/croquis/")) {
    return { idioma: "pt", caminhoBase: pathname, possuiPrefixo: false };
  }
  const match = pathname.match(/^\/([a-z]{2})(\/croquis(?:\/.*)?)$/);
  if (!match || !SET_PREFIXOS_LOCALIZADOS.has(match[1])) {
    return null;
  }
  return {
    idioma: match[1] as IdiomaOficialAresta,
    caminhoBase: match[2],
    possuiPrefixo: true,
  };
}

/** Aplica o `prefixo_web` oficial de `aresta_api` sobre um caminho base (`/croquis...`). */
export function construirCaminhoLocalizadoVitrine(
  idioma: IdiomaOficialAresta,
  caminhoBase: string,
): string {
  const prefixo = obterMetadadosIdiomaVitrine(idioma).prefixo_web;
  return `${prefixo}${caminhoBase}`;
}

/** Constrói a URL canônica absoluta da vitrine no idioma informado. */
export function construirUrlLocalizadaVitrine(
  idioma: IdiomaOficialAresta,
  caminhoBase: string,
): string {
  return `${DOMINIO_VITRINE_CANONICO}${construirCaminhoLocalizadoVitrine(idioma, caminhoBase)}`;
}

/** Constrói a URL da página inicial do site institucional `arestaclimb.com` no idioma informado. */
export function construirUrlSiteLocalizado(idioma: IdiomaOficialAresta): string {
  const prefixo = obterMetadadosIdiomaVitrine(idioma).prefixo_web;
  return prefixo ? `${DOMINIO_VITRINE_CANONICO}${prefixo}/` : DOMINIO_VITRINE_CANONICO;
}

/** Emite as 9 tags `<link rel="alternate" hreflang="<bcp47>">` + `x-default` → `pt-BR`. */
export function renderizarTagsHreflangVitrine(caminhoBase: string): string {
  const tags = CATALOGO_IDIOMAS_OFICIAIS_ARESTA.map((meta) => {
    const url = `${DOMINIO_VITRINE_CANONICO}${meta.prefixo_web}${caminhoBase}`;
    return `<link rel="alternate" hreflang="${meta.codigo_bcp47}" href="${escaparAtributoHtml(url)}">`;
  });
  tags.push(
    `<link rel="alternate" hreflang="x-default" href="${escaparAtributoHtml(`${DOMINIO_VITRINE_CANONICO}${caminhoBase}`)}">`,
  );
  return tags.join("\n  ");
}

/** Renderiza o seletor zero-JS de idiomas (`SIGLA · Autônimo`, sem bandeiras) preservando o caminho atual. */
export function renderizarSeletorIdiomaVitrine(
  idiomaAtivo: IdiomaOficialAresta,
  caminhoBase: string,
): string {
  const metaAtivo = obterMetadadosIdiomaVitrine(idiomaAtivo);
  const dic = obterDicionarioVitrine(idiomaAtivo);
  const siglaAtiva = metaAtivo.codigo_base.toUpperCase();
  const opcoes = CATALOGO_IDIOMAS_OFICIAIS_ARESTA.map((meta) => {
    const href = construirCaminhoLocalizadoVitrine(meta.codigo_base, caminhoBase);
    const dir = meta.eh_rtl ? "rtl" : "ltr";
    const sigla = meta.codigo_base.toUpperCase();
    const attrAtual = meta.codigo_base === idiomaAtivo ? ' aria-current="true"' : "";
    return `<li><a href="${escaparAtributoHtml(href)}" lang="${meta.codigo_bcp47}" dir="${dir}"${attrAtual}>${sigla} · ${meta.nome_autonimo}</a></li>`;
  }).join("");

  return `<details class="seletor-idioma">
          <summary aria-label="${escaparAtributoHtml(dic.seletorIdiomaAria)}"><span class="seletor-sigla">${siglaAtiva}</span><span class="seletor-autonimo"> · ${metaAtivo.nome_autonimo}</span></summary>
          <ul class="menu-idioma">${opcoes}</ul>
        </details>`;
}

/** Localiza uma modalidade textual vinda do D1 ou Protobuf (em PT-BR) para o idioma alvo. */
export function traduzirModalidadeVitrine(
  modalidadeBruta: string | null | undefined,
  idioma: IdiomaOficialAresta,
): string | null {
  const limpo = (modalidadeBruta ?? "").trim();
  if (!limpo) {
    return null;
  }
  const dic = obterDicionarioVitrine(idioma);
  const norm = limpo
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  if (norm === "esportiva") return dic.modalidadeEsportiva;
  if (norm === "tradicional" || norm === "movel") return dic.modalidadeTradicional;
  if (norm === "boulder") return dic.modalidadeBoulder;
  if (norm === "multiplas enfiadas" || norm === "multiplas_enfiadas") {
    return dic.modalidadeMultiplas;
  }
  if (norm === "highline") return dic.modalidadeHighline;
  return limpo.charAt(0).toUpperCase() + limpo.slice(1).toLowerCase();
}

/** Localiza o rótulo semântico principal de uma entidade (`croqui`, `grupo`, `setor`, `escalada`/`boulder`/`highline`). */
export function traduzirTipoEntidadeVitrine(
  tipo: ResumoEntidadeLink["tipo"],
  escaladaTipo: string | null | undefined,
  idioma: IdiomaOficialAresta,
): string {
  const dic = obterDicionarioVitrine(idioma);
  const modNorm = (escaladaTipo ?? "").trim().toLowerCase();
  if (tipo === "escalada" && modNorm === "boulder") return dic.tipoBoulder;
  if (tipo === "escalada" && modNorm === "highline") return dic.tipoHighline;
  if (tipo === "croqui") return dic.tipoCroqui;
  if (tipo === "grupo") return dic.tipoGrupo;
  if (tipo === "setor") return dic.tipoSetor;
  return dic.tipoEscalada;
}
