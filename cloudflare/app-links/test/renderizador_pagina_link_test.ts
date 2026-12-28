// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "@std/assert";
import {
  renderizarPaginaEntidade,
  renderizarPaginaNaoEncontrada,
  serializarJsonSeguroParaScript,
} from "../src/renderizador_pagina_link.ts";
import {
  MetadadosRotaLink,
  ResumoEntidadeLink,
} from "../../../aresta_api/openapi/generated/ts/app_links.ts";
import {
  LinhaTrajeto_EstiloTraco,
  NoTrajeto_TipoNo,
} from "../../../aresta_api/proto/generated/ts/croqui.ts";

const ROTA_COMPARTILHAMENTO: MetadadosRotaLink = {
  uid: "ESCALA12345678",
  prefixo: null,
  abrir_mapa: false,
  origem_link: "compartilhamento",
  utm_source: "compartilhamento",
  utm_medium: "social",
};

Deno.test("renderizador_pagina_link: gera meta tags OpenGraph, canonical /croquis/<uid>/<slug>, JSON-LD BreadcrumbList, breadcrumbs clicaveis e botao Google Maps", () => {
  const escalada: ResumoEntidadeLink = {
    uid: "ESCALA12345678",
    tipo: "escalada",
    nome: "Rapa Nui",
    croqui_uid: "CROQUI12345678",
    id_slug: "br_mg_serra_do_cipo",
    croqui_nome: "Serra do Cipó",
    cidade: "Santana do Riacho",
    estado: "MG",
    escalada_grau: "7b",
    escalada_tipo: "esportiva",
    setor_uid: "SETOR123456789",
    setor_nome: "Vale da Lua",
    grupo_uid: "GRUPO123456789",
    grupo_nome: "Grupo Cipó",
    latitude_e7: -193456780,
    longitude_e7: -436123450,
    url_google_maps: "https://maps.app.goo.gl/SerraDoCipo",
  };

  const html = renderizarPaginaEntidade(escalada, ROTA_COMPARTILHAMENTO);

  assertStringIncludes(
    html,
    '<meta property="og:title" content="Rapa Nui (7b) — Serra do Cipó | Aresta">'
  );
  assertStringIncludes(
    html,
    '<link rel="canonical" href="https://arestaclimb.com/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui">'
  );
  assertStringIncludes(html, '"@type":"BreadcrumbList"');
  assertStringIncludes(
    html,
    'href="/croquis/CROQUI12345678/mg-santana-do-riacho-serra-do-cipo"'
  );
  assertStringIncludes(
    html,
    'href="/croquis/GRUPO123456789/mg-serra-do-cipo-grupo-cipo"'
  );
  assertStringIncludes(
    html,
    'href="/croquis/SETOR123456789/mg-serra-do-cipo-vale-da-lua"'
  );
  assertStringIncludes(html, 'href="https://maps.app.goo.gl/SerraDoCipo"');
  assertStringIncludes(html, "Ver região no Google Maps");
  assertStringIncludes(
    html,
    '<meta property="og:image" content="https://aresta.cc/og/br_mg_serra_do_cipo.webp">'
  );

  const htmlComVersaoOg = renderizarPaginaEntidade(
    escalada,
    ROTA_COMPARTILHAMENTO,
    null,
    "470aeac79c6f"
  );
  assertStringIncludes(
    htmlComVersaoOg,
    '<meta property="og:image" content="https://aresta.cc/og/br_mg_serra_do_cipo.webp?v=470aeac79c6f">'
  );
  assertStringIncludes(
    htmlComVersaoOg,
    '<meta property="og:image:secure_url" content="https://aresta.cc/og/br_mg_serra_do_cipo.webp?v=470aeac79c6f">'
  );
  assertStringIncludes(
    htmlComVersaoOg,
    '<meta name="twitter:image" content="https://aresta.cc/og/br_mg_serra_do_cipo.webp?v=470aeac79c6f">'
  );
  assertStringIncludes(
    htmlComVersaoOg,
    '<img class="miniatura" src="https://aresta.cc/og/br_mg_serra_do_cipo.webp?v=470aeac79c6f"'
  );

  const idxOgImage = html.indexOf('<meta property="og:image:height"');
  const idxPrimeiroScript = html.indexOf("<script>");
  const idxPrimeiroStyle = html.indexOf("<style>");
  assert(idxOgImage > 0 && idxOgImage < idxPrimeiroScript);
  assert(idxOgImage < idxPrimeiroStyle);
  assertStringIncludes(
    html,
    'href="aresta://arestaclimb.com/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui"'
  );
});

Deno.test("renderizador_pagina_link: renderiza subentidades clicaveis em paginas de croqui, grupo e setor sem expor betas ou croquis riscados", () => {
  const rota: MetadadosRotaLink = {
    uid: "SETOR123456789",
    prefixo: null,
    abrir_mapa: false,
    origem_link: null,
    utm_source: null,
    utm_medium: null,
  };

  const setorComVias: ResumoEntidadeLink = {
    uid: "SETOR123456789",
    tipo: "setor",
    nome: "Setor Deslize",
    croqui_uid: "CROQUI12345678",
    id_slug: "br_mg_sabara_pedra_rachada",
    croqui_nome: "Pedra Rachada",
    cidade: "Sabará",
    estado: "MG",
    escalada_grau: null,
    escalada_tipo: null,
    setor_nome: null,
    grupo_nome: null,
    latitude_e7: -198800000,
    longitude_e7: -438000000,
    url_google_maps: null,
    subentidades: [
      {
        uid: "VIA_DESLIZE_12",
        tipo: "escalada",
        nome: "Deslize",
        escalada_grau: "7a",
        escalada_tipo: "esportiva",
      },
      {
        uid: "BOULDER_SEM_GR",
        tipo: "escalada",
        nome: "Bloco Livre",
        escalada_grau: null,
        escalada_tipo: null,
      },
    ],
  };

  const htmlSetor = renderizarPaginaEntidade(setorComVias, rota);
  assertStringIncludes(htmlSetor, "Vias e Boulders deste Setor (2)");
  assertStringIncludes(
    htmlSetor,
    'href="/croquis/VIA_DESLIZE_12/mg-pedra-rachada-deslize"'
  );
  assertStringIncludes(htmlSetor, "7a");
  assertStringIncludes(htmlSetor, "Esportiva");
  assertStringIncludes(
    htmlSetor,
    "https://www.google.com/maps/search/?api=1&amp;query=-19.88,-43.8"
  );

  const croquiComSetores: ResumoEntidadeLink = {
    ...setorComVias,
    uid: "CROQUI12345678",
    tipo: "croqui",
    nome: "Pedra Rachada",
    subentidades: [
      { uid: "GRUPO_NORTE_12", tipo: "grupo", nome: "Grupo Norte" },
      {
        uid: "SETOR123456789",
        tipo: "setor",
        nome: "Setor Deslize",
        grupo_nome: "Grupo Norte",
      },
    ],
  };
  const htmlCroqui = renderizarPaginaEntidade(croquiComSetores, rota);
  assertStringIncludes(htmlCroqui, "Setores e Grupos deste Pico (2)");

  const grupoComSetores: ResumoEntidadeLink = {
    ...setorComVias,
    uid: "GRUPO_NORTE_12",
    tipo: "grupo",
    nome: "Grupo Norte",
    subentidades: [
      { uid: "SETOR123456789", tipo: "setor", nome: "Setor Deslize" },
    ],
  };
  const htmlGrupo = renderizarPaginaEntidade(grupoComSetores, rota);
  assertStringIncludes(htmlGrupo, "Setores deste Grupo (1)");
});

Deno.test("renderizador_pagina_link: formata modalidade com inicial maiuscula, usa etiqueta Boulder/Highline e remove prefixos Setor e Grupo duplicados", () => {
  const boulder: ResumoEntidadeLink = {
    uid: "BOULDER1234567",
    tipo: "escalada",
    nome: "Sobe e desce",
    croqui_uid: "CROQUI12345678",
    id_slug: "br_mg_igarape_pedra_grande",
    croqui_nome: "Igarameca - Complexo Pedra Grande",
    cidade: "Igarapé",
    estado: "MG",
    escalada_grau: "VB",
    escalada_tipo: "boulder",
    setor_nome: "Setor Tramontina",
    grupo_nome: "Grupo Sherpa",
  };

  const htmlBoulder = renderizarPaginaEntidade(boulder, ROTA_COMPARTILHAMENTO);

  assertStringIncludes(
    htmlBoulder,
    "Boulder • Modalidade: Boulder • Setor: Tramontina • Grupo: Sherpa"
  );
  assertEquals(htmlBoulder.includes("Setor: Setor Tramontina"), false);
  assertEquals(htmlBoulder.includes("Grupo: Grupo Sherpa"), false);

  const highline: ResumoEntidadeLink = {
    ...boulder,
    uid: "HIGHLINE123456",
    nome: "Travessia do Céu",
    escalada_grau: "80m",
    escalada_tipo: "highline",
    setor_nome: "Setor",
    grupo_nome: "Grupo",
  };

  const htmlHighline = renderizarPaginaEntidade(
    highline,
    ROTA_COMPARTILHAMENTO
  );
  assertStringIncludes(
    htmlHighline,
    "Highline • Modalidade: Highline • Setor: Setor • Grupo: Grupo"
  );
});

Deno.test("renderizador_pagina_link: gera titulo OpenGraph adequado para croqui, setor, grupo e escalada sem grau, usando fallback de imagem quando id_slug for vazio", () => {
  const rotaDireta: MetadadosRotaLink = {
    uid: "CROQUI12345678",
    prefixo: null,
    abrir_mapa: false,
    origem_link: null,
    utm_source: null,
    utm_medium: null,
  };

  const croqui: ResumoEntidadeLink = {
    uid: "CROQUI12345678",
    tipo: "croqui",
    nome: "Serra do Cipó",
    croqui_uid: "CROQUI12345678",
    id_slug: "",
    croqui_nome: "Serra do Cipó",
    cidade: "Santana do Riacho",
    estado: null,
    escalada_grau: null,
    escalada_tipo: null,
    setor_nome: null,
    grupo_nome: null,
  };

  const htmlCroqui = renderizarPaginaEntidade(croqui, rotaDireta);
  assertStringIncludes(
    htmlCroqui,
    '<meta property="og:title" content="Serra do Cipó | Aresta Croquis de Escalada">'
  );
  assertStringIncludes(
    htmlCroqui,
    '<meta property="og:image" content="https://arestaclimb.com/og.png">'
  );
  assertStringIncludes(
    htmlCroqui,
    '<meta property="og:image:type" content="image/png">'
  );

  const setor: ResumoEntidadeLink = {
    ...croqui,
    uid: "SETOR123456789",
    tipo: "setor",
    nome: "Setor Sul",
    cidade: null,
    estado: "MG",
  };
  const htmlSetor = renderizarPaginaEntidade(setor, {
    ...rotaDireta,
    uid: "SETOR123456789",
    abrir_mapa: true,
  });
  assertStringIncludes(
    htmlSetor,
    '<meta property="og:title" content="Setor Sul — Serra do Cipó | Aresta">'
  );
  assertStringIncludes(htmlSetor, "Mapa interativo");

  const grupo: ResumoEntidadeLink = {
    ...croqui,
    uid: "GRUPO123456789",
    tipo: "grupo",
    nome: "Grupo Norte",
    cidade: null,
    estado: null,
  };
  const htmlGrupo = renderizarPaginaEntidade(grupo, rotaDireta);
  assertStringIncludes(
    htmlGrupo,
    '<meta property="og:title" content="Grupo Norte — Serra do Cipó | Aresta">'
  );

  const escaladaSemGrau: ResumoEntidadeLink = {
    ...croqui,
    uid: "ESCALA_SEM_GR1",
    tipo: "escalada",
    nome: "Via Livre",
  };
  const htmlEscaladaSemGrau = renderizarPaginaEntidade(
    escaladaSemGrau,
    rotaDireta
  );
  assertStringIncludes(
    htmlEscaladaSemGrau,
    '<meta property="og:title" content="Via Livre — Serra do Cipó | Aresta">'
  );
});

Deno.test("renderizador_pagina_link: inclui script do Umami que le window.location.search para mapa e UTMs e atualiza link aresta://", () => {
  const entidade: ResumoEntidadeLink = {
    uid: "ESCALA12345678",
    tipo: "escalada",
    nome: "Rapa Nui",
    croqui_uid: "CROQUI12345678",
    id_slug: "br_mg_serra_do_cipo",
    croqui_nome: "Serra do Cipó",
    cidade: "Santana do Riacho",
    estado: "MG",
    escalada_grau: "7b",
    escalada_tipo: "esportiva",
    setor_nome: null,
    grupo_nome: null,
  };

  const rotaQrMapa: MetadadosRotaLink = {
    uid: "ESCALA12345678",
    prefixo: null,
    abrir_mapa: true,
    origem_link: "qrcode",
    utm_source: "placa_rocha",
    utm_medium: "qrcode",
  };

  const html = renderizarPaginaEntidade(entidade, rotaQrMapa);

  assertStringIncludes(
    html,
    'src="https://analytics.arestaclimb.com/script.js"'
  );
  assertStringIncludes(html, "app-link-acesso");
  assertStringIncludes(html, 'params.get("mapa")');
  assertStringIncludes(html, "linkAbrirAppMobile");
});

Deno.test("renderizador_pagina_link: escapa caracteres especiais HTML contra XSS em todos os campos interpolados", () => {
  const entidadeMaliciosa: ResumoEntidadeLink = {
    uid: "ESCALA12345678",
    tipo: "escalada",
    nome: '<script>alert("xss")</script> & \'Via\'',
    croqui_uid: "CROQUI12345678",
    id_slug: "br_mg_cipo",
    croqui_nome: 'Croqui "Perigoso" <1>',
    cidade: "Cidade <X>",
    estado: "MG",
    escalada_grau: "7b",
    escalada_tipo: "esportiva",
    setor_nome: null,
    grupo_nome: null,
  };

  const html = renderizarPaginaEntidade(
    entidadeMaliciosa,
    ROTA_COMPARTILHAMENTO
  );

  assertEquals(html.includes('<script>alert("xss")</script>'), false);
  assertStringIncludes(
    html,
    "&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; &#39;Via&#39;"
  );
});

Deno.test("renderizador_pagina_link: aplica Design System Light/Dark, store badges com SVG e pagina 404 apontando para /croquis", () => {
  const escalada: ResumoEntidadeLink = {
    uid: "BOULDER1234567",
    tipo: "escalada",
    nome: "Sobe e desce",
    croqui_uid: "CROQUI12345678",
    id_slug: "br_mg_igarape_pedra_grande",
    croqui_nome: "Igarameca - Complexo Pedra Grande",
    cidade: "Igarapé",
    estado: "MG",
    escalada_grau: "VB",
    escalada_tipo: "boulder",
    setor_nome: "Setor Tramontina",
    grupo_nome: null,
  };

  const html = renderizarPaginaEntidade(escalada, ROTA_COMPARTILHAMENTO);

  assertStringIncludes(html, 'data-theme="dark"');
  assertStringIncludes(html, 'id="themeToggle"');
  assertStringIncludes(html, 'class="store-badge"');
  assertStringIncludes(
    html,
    "app-id=6776467893, app-argument=https://arestaclimb.com/croquis/BOULDER1234567/"
  );

  const html404 = renderizarPaginaNaoEncontrada();
  assertStringIncludes(html404, "Link não encontrado");
  assertStringIncludes(html404, "https://arestaclimb.com/croquis");
});

Deno.test("renderizador_pagina_link: aplica noindex em vias placeholder e renderiza ficha tecnica, descricoes Markdown, logistica, creditos e vias irmas do .binarypb", () => {
  const viaPlaceholder: ResumoEntidadeLink = {
    uid: "ESC_PLACEHOLDR",
    tipo: "escalada",
    nome: "(via inacabada)",
    croqui_uid: "CROQUI12345678",
    id_slug: "br_mg_serra_do_cipo",
    croqui_nome: "Serra do Cipó",
    cidade: "Santana do Riacho",
    estado: "MG",
    escalada_grau: null,
    escalada_tipo: "esportiva",
    setor_nome: "Setor Sul",
    grupo_nome: null,
  };
  const htmlPlaceholder = renderizarPaginaEntidade(
    viaPlaceholder,
    ROTA_COMPARTILHAMENTO
  );
  assertStringIncludes(
    htmlPlaceholder,
    '<meta name="robots" content="noindex, follow">'
  );

  const viaReal: ResumoEntidadeLink = {
    ...viaPlaceholder,
    uid: "ESCALA12345678",
    nome: "Rapa Nui",
    escalada_grau: "7b",
  };
  const htmlEnriquecido = renderizarPaginaEntidade(
    viaReal,
    ROTA_COMPARTILHAMENTO,
    {
      descricoesHtml: ["<p>Crux de resistência em <small>teto negativo</small>.</p>"],
      secoesExtras: [{ titulo: "Ancoragem", html: "<p>Dupla com argola inox.</p>" }],
      textoResumoPlano: "Crux de resistência em teto negativo.",
      estatisticasModalidades: [],
      fichaTecnicaEscalada: {
        destaque: true,
        equivalenciaGrau: { br: "7b", fr: "6c+", yds: "5.11c" },
        grauBoulder: null,
        grauArtificial: "A0",
        exposicao: "E2",
        duracao: "D1",
        tipoParede: "Negativo",
        extensaoMetros: 28,
        alturaMetros: 30,
        numeroEnfiadas: 2,
        comprimentoMaiorEnfiadaMetros: 18,
        estiloProtecaoMultiplas: "Toda fixa",
        protecoesIntermediarias: 11,
        protecoesParada: 2,
        tipoAncoragem: "Parabolt duplo",
        equipamentoMovel: "1 Camalot #1 opcional",
        conquistadores: ["Fulano Silva", "Beltrano Souza"],
        dataAbertura: "2004-07",
        dataManutencao: "2023-05",
      },
      viasIrmasSetor: [
        {
          uid: "VIA_IRMA_12345",
          tipo: "escalada",
          nome: "Via Vizinha",
          escalada_grau: "7a",
          escalada_tipo: "Esportiva",
        },
      ],
    }
  );
  assertEquals(htmlEnriquecido.includes('name="robots"'), false);
  assertStringIncludes(htmlEnriquecido, "Crux de resistência em teto negativo.");
  assertStringIncludes(htmlEnriquecido, "<small>teto negativo</small>");
  assertStringIncludes(htmlEnriquecido, "Ancoragem");
  assertStringIncludes(htmlEnriquecido, "Destaque do setor");
  assertStringIncludes(htmlEnriquecido, "6c+");
  assertStringIncludes(htmlEnriquecido, "5.11c");
  assertStringIncludes(htmlEnriquecido, "28 m");
  assertStringIncludes(htmlEnriquecido, "11 proteções");
  assertStringIncludes(htmlEnriquecido, "Fulano Silva, Beltrano Souza");
  assertStringIncludes(htmlEnriquecido, "Outras Vias neste Setor (1)");
  assertStringIncludes(htmlEnriquecido, "Via Vizinha");

  const croquiReal: ResumoEntidadeLink = {
    ...viaPlaceholder,
    uid: "CROQUI12345678",
    tipo: "croqui",
    nome: "Serra do Cipó",
  };
  const htmlCroquiRico = renderizarPaginaEntidade(
    croquiReal,
    ROTA_COMPARTILHAMENTO,
    {
      descricoesHtml: ["<p>Parque clássico.</p>"],
      secoesExtras: [],
      textoResumoPlano: "Parque clássico.",
      estatisticasModalidades: [
        { rotulo: "Esportivas", quantidade: 42 },
        { rotulo: "Boulders", quantidade: 10 },
      ],
      logisticaSetor: {
        sinalDeCelular: true,
        amigavelACriancas: true,
        amigavelABebes: true,
      },
      institucionalPico: {
        creditos: ["Autor Guia"],
        nomeAssociacao: "ACECMG",
        urlFiliacaoAssociacao: "https://acecmg.org",
        patrocinadores: [
          {
            nome: "Loja Rocha",
            mensagem: "Apoio local",
            urlLink: "https://lojarocha.com",
          },
          {
            nome: "Apoiador Sem Link",
            mensagem: null,
            urlLink: null,
          },
        ],
      },
      viasIrmasSetor: [],
    }
  );
  assertStringIncludes(htmlCroquiRico, "42 Esportivas");
  assertStringIncludes(htmlCroquiRico, "Sinal de celular");
  assertStringIncludes(htmlCroquiRico, "ACECMG");
  assertStringIncludes(htmlCroquiRico, "https://acecmg.org");
  assertStringIncludes(htmlCroquiRico, "Autor Guia");
  assertStringIncludes(htmlCroquiRico, "Loja Rocha");
  assertStringIncludes(htmlCroquiRico, "Apoiador Sem Link");

  // Boulder com V-Scale e ficha vazia omitida
  const htmlBoulderFicha = renderizarPaginaEntidade(
    { ...viaReal, escalada_tipo: "boulder", escalada_grau: "V6" },
    ROTA_COMPARTILHAMENTO,
    {
      descricoesHtml: [],
      secoesExtras: [],
      textoResumoPlano: null,
      estatisticasModalidades: [],
      fichaTecnicaEscalada: {
        destaque: false,
        equivalenciaGrau: null,
        grauBoulder: "V6",
        grauArtificial: null,
        exposicao: null,
        duracao: null,
        tipoParede: null,
        extensaoMetros: null,
        alturaMetros: null,
        numeroEnfiadas: null,
        comprimentoMaiorEnfiadaMetros: null,
        estiloProtecaoMultiplas: null,
        protecoesIntermediarias: null,
        protecoesParada: null,
        tipoAncoragem: null,
        equipamentoMovel: null,
        conquistadores: [],
        dataAbertura: null,
        dataManutencao: null,
      },
      viasIrmasSetor: [],
    }
  );
  assertStringIncludes(htmlBoulderFicha, "Graduação V-Scale");

  const htmlFichaVazia = renderizarPaginaEntidade(
    viaReal,
    ROTA_COMPARTILHAMENTO,
    {
      descricoesHtml: [],
      secoesExtras: [],
      textoResumoPlano: null,
      estatisticasModalidades: [],
      fichaTecnicaEscalada: {
        destaque: false,
        equivalenciaGrau: null,
        grauBoulder: null,
        grauArtificial: null,
        exposicao: null,
        duracao: null,
        tipoParede: null,
        extensaoMetros: null,
        alturaMetros: null,
        numeroEnfiadas: null,
        comprimentoMaiorEnfiadaMetros: null,
        estiloProtecaoMultiplas: null,
        protecoesIntermediarias: null,
        protecoesParada: null,
        tipoAncoragem: null,
        equipamentoMovel: null,
        conquistadores: [],
        dataAbertura: null,
        dataManutencao: null,
      },
      viasIrmasSetor: [],
    }
  );
  assertEquals(htmlFichaVazia.includes("Ficha Técnica"), false);
});

Deno.test("renderizador_pagina_link: renderiza previa estatica de mapa na escalada com proporcao original, spotlight SVG, linhas, marcadores e formas, preservando og:image 600x600", () => {
  const escalada: ResumoEntidadeLink = {
    uid: "ESCALA12345678",
    tipo: "escalada",
    nome: "Rapa Nui",
    croqui_uid: "CROQUI12345678",
    id_slug: "br_mg_serra_do_cipo",
    croqui_nome: "Serra do Cipó",
    cidade: "Santana do Riacho",
    estado: "MG",
    escalada_grau: "7b",
    escalada_tipo: "esportiva",
    setor_uid: "SETOR123456789",
    setor_nome: "Vale da Lua",
    grupo_nome: null,
  };

  const htmlComSpotlight = renderizarPaginaEntidade(
    escalada,
    ROTA_COMPARTILHAMENTO,
    {
      descricoesHtml: [],
      secoesExtras: [],
      textoResumoPlano: null,
      estatisticasModalidades: [],
      previaMapaEscalada: {
        urlImagem:
          "https://serving.arestaclimb.com/v4/br_mg_serra_do_cipo/imagens/setor_p0.webp?v=sha256abc",
        larguraMapa: 1200,
        alturaMapa: 1800,
        janelaSpotlight: {
          x: 200,
          y: 300,
          largura: 500,
          altura: 1100,
          raioBorda: 48,
          desfoque: 24,
        },
        elementosDestaque: [
          {
            tipo: "linha",
            caminhoSvg: "M 400 1300 L 420 420",
            estilo: LinhaTrajeto_EstiloTraco.TRACEJADO,
            espessura: 4,
            corBase: "#FFD600",
            corDestaque: "#FF6D00",
            marcadores: [
              {
                x: 400,
                y: 1300,
                anguloGraus: 0,
                tipo: NoTrajeto_TipoNo.CIRCULO_IDENTIFICADOR,
                rotulo: "01",
                raio: 14,
                tamanhoFonte: 10,
              },
              {
                x: 420,
                y: 420,
                anguloGraus: 15,
                tipo: NoTrajeto_TipoNo.TOP_PARADA,
                rotulo: "",
                raio: 12,
                tamanhoFonte: 9,
              },
              {
                x: 410,
                y: 900,
                anguloGraus: 0,
                tipo: NoTrajeto_TipoNo.CIRCULO_IDENTIFICADOR,
                rotulo: "",
                raio: 10,
                tamanhoFonte: 8,
              },
            ],
          },
          {
            tipo: "linha",
            caminhoSvg: "M 100 200 L 180 180",
            estilo: LinhaTrajeto_EstiloTraco.PONTILHADO,
            espessura: 3,
            corBase: "#00E5FF",
            corDestaque: "#FFD600",
            marcadores: [],
          },
          {
            tipo: "linha",
            caminhoSvg: "M 100 250 L 180 250",
            estilo: LinhaTrajeto_EstiloTraco.CAMINHADA,
            espessura: 3,
            corBase: "#00E5FF",
            corDestaque: "#FFD600",
            marcadores: [],
          },
          {
            tipo: "linha",
            caminhoSvg: "M 100 300 L 180 300",
            estilo: LinhaTrajeto_EstiloTraco.SOLIDO,
            espessura: 3,
            corBase: "#00E5FF",
            corDestaque: "#FFD600",
            marcadores: [],
          },
          {
            tipo: "circulo",
            cx: 600,
            cy: 700,
            raio: 32,
            corBase: "#FFD600",
            corDestaque: "#FF6D00",
            preenchido: true,
            textoVisivel: "B1 <x>",
            tamanhoFonte: 15,
          },
          {
            tipo: "retangulo",
            cx: 750,
            cy: 800,
            largura: 100,
            altura: 50,
            anguloGraus: 25,
            corBase: "#3366FF",
            corDestaque: "#FFD600",
            preenchido: false,
            textoVisivel: "Teto",
            tamanhoFonte: 14,
          },
          {
            tipo: "poligono",
            pontosSvg: "800,900 860,920 830,980",
            centroX: 830,
            centroY: 933,
            corBase: "#FF1744",
            corDestaque: "#FFD600",
            preenchido: true,
            textoVisivel: " Diedro ",
            tamanhoFonte: 14,
          },
        ],
        textoBarraConversao:
          "Prévia estática · Abra com zoom + mais 2 mapas desta escalada, 1 vídeo de beta e modo offline no App →",
        totalMapasExtrasEscalada: 2,
        totalOutrosMapasSetor: 3,
        totalBetas: 1,
      },
      viasIrmasSetor: [],
    },
    "470aeac79c6f"
  );

  // Mantém og:image 600x600 para WhatsApp
  assertStringIncludes(
    htmlComSpotlight,
    '<meta property="og:image" content="https://aresta.cc/og/br_mg_serra_do_cipo.webp?v=470aeac79c6f">'
  );
  assertStringIncludes(
    htmlComSpotlight,
    '<meta property="og:image:width" content="600">'
  );

  // Figura proporcional estática + SVG spotlight + formas + barra de conversão
  assertStringIncludes(htmlComSpotlight, 'class="previa-mapa-escalada"');
  assertStringIncludes(htmlComSpotlight, "aspect-ratio: 1200 / 1800");
  assertStringIncludes(
    htmlComSpotlight,
    'src="https://serving.arestaclimb.com/v4/br_mg_serra_do_cipo/imagens/setor_p0.webp?v=sha256abc"'
  );
  assertStringIncludes(htmlComSpotlight, 'viewBox="0 0 1200 1800"');
  assertStringIncludes(htmlComSpotlight, 'id="mascaraSpotlightMapa"');
  assertStringIncludes(htmlComSpotlight, 'stroke-dasharray="12 6"');
  assertStringIncludes(htmlComSpotlight, 'stroke-dasharray="3 5"');
  assertStringIncludes(htmlComSpotlight, 'stroke-dasharray="8 4"');
  assertStringIncludes(htmlComSpotlight, ">01</text>");
  assertStringIncludes(htmlComSpotlight, ">XX</text>");
  assertStringIncludes(htmlComSpotlight, "B1 &lt;x&gt;");
  assertStringIncludes(htmlComSpotlight, "rotate(25 750 800)");
  assertStringIncludes(htmlComSpotlight, 'points="800,900 860,920 830,980"');
  assertStringIncludes(
    htmlComSpotlight,
    "Prévia estática · Abra com zoom + mais 2 mapas desta escalada, 1 vídeo de beta e modo offline no App →"
  );
  assertStringIncludes(
    htmlComSpotlight,
    'data-deep-link="aresta://arestaclimb.com/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui?mapa=1"'
  );
  assertEquals(htmlComSpotlight.includes('class="miniatura"'), false);

  // Mapa dedicado sem spotlight e formas sem texto/preenchimento/rotação
  const htmlSemSpotlight = renderizarPaginaEntidade(
    escalada,
    ROTA_COMPARTILHAMENTO,
    {
      descricoesHtml: [],
      secoesExtras: [],
      textoResumoPlano: null,
      estatisticasModalidades: [],
      previaMapaEscalada: {
        urlImagem:
          "https://serving.arestaclimb.com/v4/br_mg_serra_do_cipo/imagens/via_p0.webp?v=sha256via",
        larguraMapa: 1000,
        alturaMapa: 1000,
        janelaSpotlight: null,
        elementosDestaque: [
          {
            tipo: "circulo",
            cx: 300,
            cy: 300,
            raio: 20,
            corBase: "#FFD600",
            corDestaque: "#FF6D00",
            preenchido: false,
            textoVisivel: null,
            tamanhoFonte: 14,
          },
          {
            tipo: "retangulo",
            cx: 500,
            cy: 500,
            largura: 80,
            altura: 80,
            anguloGraus: 0,
            corBase: "#FFD600",
            corDestaque: "#FF6D00",
            preenchido: true,
            textoVisivel: null,
            tamanhoFonte: 14,
          },
          {
            tipo: "poligono",
            pontosSvg: "100,100 150,100 125,150",
            centroX: 125,
            centroY: 117,
            corBase: "#FFD600",
            corDestaque: "#FF6D00",
            preenchido: false,
            textoVisivel: null,
            tamanhoFonte: 14,
          },
        ],
        textoBarraConversao:
          "Prévia estática · Abra com zoom, vias vizinhas clicáveis e modo offline no App →",
        totalMapasExtrasEscalada: 0,
        totalOutrosMapasSetor: 0,
        totalBetas: 0,
      },
      viasIrmasSetor: [],
    }
  );
  assertEquals(htmlSemSpotlight.includes("mascaraSpotlightMapa"), false);
});

Deno.test("renderizador_pagina_link: renderiza banner escurecido MapaThumbnail em croqui, grupo e setor quando disponivel e omite quando ausente", () => {
  const setor: ResumoEntidadeLink = {
    uid: "SETOR123456789",
    tipo: "setor",
    nome: "Setor Vale da Lua",
    croqui_uid: "CROQUI12345678",
    id_slug: "br_mg_serra_do_cipo",
    croqui_nome: "Serra do Cipó",
    cidade: "Santana do Riacho",
    estado: "MG",
    escalada_grau: null,
    escalada_tipo: null,
    setor_nome: null,
    grupo_nome: null,
  };

  const htmlSemBanner = renderizarPaginaEntidade(setor, ROTA_COMPARTILHAMENTO);
  assertEquals(
    htmlSemBanner.includes('class="banner-mapa-thumbnail'),
    false
  );

  const htmlComBanner = renderizarPaginaEntidade(
    setor,
    ROTA_COMPARTILHAMENTO,
    {
      descricoesHtml: [],
      secoesExtras: [],
      textoResumoPlano: null,
      estatisticasModalidades: [],
      bannerMapaThumbnail: {
        urlImagemFundo:
          "https://serving.arestaclimb.com/v4/br_mg_serra_do_cipo/imagens/capa_vale.webp?v=sha256capa",
        totalMapasInterativos: 4,
        textoBotao: "🗺 Abrir os 4 mapas interativos deste setor no App",
      },
      viasIrmasSetor: [],
    }
  );

  assertStringIncludes(htmlComBanner, 'class="banner-mapa-thumbnail');
  assertStringIncludes(
    htmlComBanner,
    'src="https://serving.arestaclimb.com/v4/br_mg_serra_do_cipo/imagens/capa_vale.webp?v=sha256capa"'
  );
  assertStringIncludes(
    htmlComBanner,
    "🗺 Abrir os 4 mapas interativos deste setor no App"
  );
  assertStringIncludes(
    htmlComBanner,
    'data-deep-link="aresta://arestaclimb.com/croquis/SETOR123456789/mg-serra-do-cipo-setor-vale-da-lua?mapa=1"'
  );
});

Deno.test("renderizador_pagina_link: renderiza RTL arabe com hreflang, deep-links mobile sem prefixo, transparencia editorial e 404 sem CORS cross-origin", () => {
  const via: ResumoEntidadeLink = {
    uid: "ESCALA12345678",
    tipo: "escalada",
    nome: "Rapa Nui",
    croqui_uid: "CROQUI12345678",
    id_slug: "br_mg_serra_do_cipo",
    croqui_nome: "Serra do Cipó",
    cidade: "Santana do Riacho",
    estado: "MG",
    escalada_grau: "7b",
    escalada_tipo: "esportiva",
    setor_uid: "SETOR123456789",
    setor_nome: "Setor Vale da Lua",
    grupo_nome: null,
  };

  const htmlArFallback = renderizarPaginaEntidade(
    via,
    ROTA_COMPARTILHAMENTO,
    {
      descricoesHtml: ["<p>Texto em português original.</p>"],
      secoesExtras: [
        {
          titulo: "Estacionamento",
          subtitulo: "Acesso principal",
          html: "<p>Área sinalizada.</p>",
        },
      ],
      textoResumoPlano: "Texto em português original.",
      estatisticasModalidades: [],
      viasIrmasSetor: [],
      transparenciaTraducao: {
        status: "original_fallback",
        idiomaOriginal: "pt-BR",
        dirConteudoOriginal: "ltr",
      },
    },
    null,
    "ar"
  );

  assertStringIncludes(htmlArFallback, '<html lang="ar" dir="rtl" data-theme="dark">');
  assertStringIncludes(htmlArFallback, '<meta property="og:locale" content="ar_AR">');
  assertStringIncludes(
    htmlArFallback,
    '<link rel="canonical" href="https://arestaclimb.com/ar/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui">'
  );
  assertStringIncludes(
    htmlArFallback,
    '<link rel="alternate" hreflang="x-default" href="https://arestaclimb.com/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui">'
  );
  // Deep-links mobile e Smart App Banner permanecem SEM prefixo de idioma
  assertStringIncludes(
    htmlArFallback,
    'href="aresta://arestaclimb.com/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui"'
  );
  assertStringIncludes(
    htmlArFallback,
    'content="app-id=6776467893, app-argument=https://arestaclimb.com/croquis/ESCALA12345678/mg-serra-do-cipo-rapa-nui"'
  );
  assertStringIncludes(htmlArFallback, "/fonts/NotoSansArabic-Regular.ttf");
  assertStringIncludes(htmlArFallback, '<div class="bloco-idioma-original" lang="pt-BR" dir="ltr"><p>Texto em português original.</p></div>');
  assertStringIncludes(htmlArFallback, "PT-BR");
  assertStringIncludes(htmlArFallback, "Acesso principal");
  assertStringIncludes(htmlArFallback, "padding-inline-start: 20px");
  assertStringIncludes(htmlArFallback, "letter-spacing: 0 !important");

  // Tradução parcial em árabe RTL: bloco traduzido fica em dir=rtl sem wrapper ltr; seção em fallback recebe lang="pt-BR" dir="ltr"
  const htmlArParcial = renderizarPaginaEntidade(
    via,
    ROTA_COMPARTILHAMENTO,
    {
      descricoesHtml: ["<p>وصف مترجم بالعربية.</p>"],
      descricoesEmIdiomaOriginal: [false],
      secoesExtras: [
        {
          titulo: "قواعد",
          html: "<p>Use capacete na base.</p>",
          emIdiomaOriginal: true,
        },
        {
          titulo: "Estacionamento",
          subtitulo: "Acesso pela portaria",
          html: "<p>Estacionar antes da ponte.</p>",
          emIdiomaOriginal: true,
          tituloEmIdiomaOriginal: true,
          subtituloEmIdiomaOriginal: true,
        },
      ],
      textoResumoPlano: "وصف مترجم بالعربية.",
      estatisticasModalidades: [],
      viasIrmasSetor: [],
      transparenciaTraducao: {
        status: "ia",
        idiomaOriginal: "pt-BR",
        dirConteudoOriginal: "ltr",
      },
    },
    null,
    "ar"
  );
  assertStringIncludes(htmlArParcial, "<p>وصف مترجم بالعربية.</p>");
  assertEquals(
    htmlArParcial.includes(
      '<div class="bloco-idioma-original" lang="pt-BR" dir="ltr"><p>وصف مترجم بالعربية.</p></div>'
    ),
    false
  );
  assertStringIncludes(
    htmlArParcial,
    '<h3>قواعد</h3><div class="bloco-idioma-original" lang="pt-BR" dir="ltr"><p>Use capacete na base.</p></div>'
  );
  assertStringIncludes(
    htmlArParcial,
    '<h3 lang="pt-BR" dir="ltr">Estacionamento</h3><p class="subtitulo-secao-markdown" lang="pt-BR" dir="ltr">Acesso pela portaria</p>'
  );

  // Proteção anti-XSS refletido / cache poisoning em payloadTelemetriaJson
  const htmlXssQuery = renderizarPaginaEntidade(
    via,
    {
      uid: "ESCALA12345678",
      prefixo: null,
      abrir_mapa: false,
      origem_link: null,
      utm_source: "</script><script>alert(1)</script>\u2028",
      utm_medium: "a&b>c\u2029",
    },
    null,
    null,
    "en"
  );
  assertEquals(htmlXssQuery.includes("alert(1)"), false);
  assertEquals(htmlXssQuery.includes("</script><script>"), false);
  assertStringIncludes(htmlXssQuery, '"utm_source":null,"utm_medium":null');
  assertEquals(
    serializarJsonSeguroParaScript({ s: "</script>&>\u2028\u2029" }),
    '{"s":"\\u003c/script\\u003e\\u0026\\u003e\\u2028\\u2029"}'
  );

  // Banners IA e desatualizada
  const htmlEnIa = renderizarPaginaEntidade(
    via,
    ROTA_COMPARTILHAMENTO,
    {
      descricoesHtml: ["<p>Translated.</p>"],
      secoesExtras: [],
      textoResumoPlano: "Translated.",
      estatisticasModalidades: [],
      viasIrmasSetor: [],
      transparenciaTraducao: {
        status: "ia",
        idiomaOriginal: "pt-BR",
        dirConteudoOriginal: "ltr",
      },
    },
    null,
    "en"
  );
  assertStringIncludes(htmlEnIa, "AI-assisted translation");

  const htmlJaDesat = renderizarPaginaEntidade(
    via,
    ROTA_COMPARTILHAMENTO,
    {
      descricoesHtml: ["<p>翻訳</p>"],
      secoesExtras: [],
      textoResumoPlano: "翻訳",
      estatisticasModalidades: [],
      viasIrmasSetor: [],
      transparenciaTraducao: {
        status: "desatualizada",
        idiomaOriginal: "pt-BR",
        dirConteudoOriginal: "ltr",
      },
    },
    null,
    "ja"
  );
  assertStringIncludes(htmlJaDesat, "古い可能性");

  // 404 cross-origin (aresta.cc) omite @font-face para evitar bloqueio CORS
  const html404CrossOrigin = renderizarPaginaNaoEncontrada("ar", {
    mesmaOrigemFontes: false,
  });
  assertStringIncludes(html404CrossOrigin, '<html lang="ar" dir="rtl" data-theme="dark">');
  assertEquals(html404CrossOrigin.includes("@font-face"), false);
});
