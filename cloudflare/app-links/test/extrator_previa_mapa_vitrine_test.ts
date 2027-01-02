// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  assert,
  assertEquals,
  assertFalse,
} from "@std/assert";
import { FonteMidia_Enum } from "../../../aresta_api/proto/generated/ts/beta.ts";
import {
  Croqui,
  decodificarCroqui,
  decodificarEscalada,
  decodificarGrupo,
  decodificarMapa,
  decodificarPico,
  decodificarSetor,
  LinhaTrajeto_EstiloTraco,
  Mapa,
  NoTrajeto_TipoNo,
} from "../../../aresta_api/proto/generated/ts/croqui.ts";
import {
  extrairBannerMapaThumbnailGrupo,
  extrairBannerMapaThumbnailPico,
  extrairBannerMapaThumbnailSetor,
  extrairPreviaMapaEscaladaVitrine,
  resolverUrlImagemServingComSha256,
} from "../src/extrator_previa_mapa_vitrine.ts";

function criarCroquiBase(idSlug = "serra-do-cipo"): Croqui {
  const croqui = decodificarCroqui(new Uint8Array(0));
  croqui.id = idSlug;
  croqui.uid = "CROQUI_UID_001";
  croqui.nome = "Serra do Cipó";
  return croqui;
}

function criarMapaTeste(
  caminho: string,
  largura = 1600,
  altura = 1200
): Mapa {
  const mapa = decodificarMapa(new Uint8Array(0));
  mapa.caminho_imagem_mapa = caminho;
  mapa.largura_mapa = largura;
  mapa.altura_mapa = altura;
  return mapa;
}

Deno.test("resolverUrlImagemServingComSha256 monta URL imutável na CDN quando caminho possui checksum_sha256", () => {
  const croqui = criarCroquiBase("serra-do-cipo");
  croqui.arquivos_externos = [
    {
      caminho: "imagens/setor vale_p0.webp",
      checksum_sha256: "a1b2c3d4e5f60123456789abcdef",
    },
  ];

  assertEquals(
    resolverUrlImagemServingComSha256(croqui, "./imagens/setor vale_p0.webp"),
    "https://serving.arestaclimb.com/v4/serra-do-cipo/imagens/setor%20vale_p0.webp?v=a1b2c3d4e5f60123456789abcdef"
  );
});

Deno.test("resolverUrlImagemServingComSha256 retorna null sem fallback quando falta id_slug, caminho ou hash SHA-256", () => {
  const croqui = criarCroquiBase("serra-do-cipo");
  croqui.arquivos_externos = [
    { caminho: "imagens/sem_hash.webp", checksum_sha256: "   " },
    { caminho: "   ", checksum_sha256: "hashorfao" },
  ];

  assertEquals(
    resolverUrlImagemServingComSha256(croqui, "imagens/sem_hash.webp"),
    null
  );
  assertEquals(
    resolverUrlImagemServingComSha256(croqui, "imagens/inexistente.webp"),
    null
  );
  assertEquals(resolverUrlImagemServingComSha256(croqui, "   "), null);

  const croquiSemId = criarCroquiBase("   ");
  croquiSemId.arquivos_externos = [
    { caminho: "imagens/ok.webp", checksum_sha256: "sha256ok" },
  ];
  assertEquals(
    resolverUrlImagemServingComSha256(croquiSemId, "imagens/ok.webp"),
    null
  );
});

Deno.test("extrairPreviaMapaEscaladaVitrine prioriza mapa próprio em Escalada.mapas sem aplicar spotlight quando dedicado à via", () => {
  const croqui = criarCroquiBase();
  croqui.arquivos_externos = [
    { caminho: "imagens/via_dedicada.webp", checksum_sha256: "hash_via_1" },
    { caminho: "imagens/setor_geral.webp", checksum_sha256: "hash_setor_1" },
  ];

  const pico = decodificarPico(new Uint8Array(0));
  const setor = decodificarSetor(new Uint8Array(0));
  setor.uid = "SETOR_01";

  const mapaSetor = criarMapaTeste("imagens/setor_geral.webp", 2000, 1500);
  mapaSetor.referencias = [
    {
      alvo_uid: "ESC_01",
      pontos_uids: ["POI_SETOR"],
      ids: [],
      grupo: "",
      setor: "",
      escalada: "",
    },
  ];
  setor.mapas = [mapaSetor];

  const mapaVia = criarMapaTeste("imagens/via_dedicada.webp", 1080, 1920);
  mapaVia.pontos_de_interesse = [
    {
      uid: "POI_VIA",
      id: "1",
      label: "",
      rotulo: "1",
      texto_visivel: "",
      tamanho_fonte: 0,
      cor: "#FFD600",
      preenchido: false,
      linha: {
        estilo: LinhaTrajeto_EstiloTraco.TRACEJADO,
        espessura: 4,
        compilado: {
          caminho_svg: "M 500 1700 L 520 400",
          caixa_delimitadora: {
            x: 510,
            y: 1050,
            comprimento: 40,
            largura: 1300,
            angulo_graus_x100: 0,
          },
          marcadores: [
            {
              x: 500,
              y: 1700,
              angulo_graus_x100: 0,
              tipo: NoTrajeto_TipoNo.CIRCULO_IDENTIFICADOR,
              rotulo: "01",
              raio: 14,
              tamanho_fonte: 10,
              cor: "",
            },
            {
              x: 520,
              y: 400,
              angulo_graus_x100: 0,
              tipo: NoTrajeto_TipoNo.TOP_PARADA,
              rotulo: "",
              raio: 0,
              tamanho_fonte: 0,
              cor: "",
            },
            {
              x: 510,
              y: 1050,
              angulo_graus_x100: 0,
              tipo: NoTrajeto_TipoNo.PASSAGEM,
              rotulo: "",
              raio: 0,
              tamanho_fonte: 0,
              cor: "",
            },
          ],
        },
      },
    },
  ];

  const escalada = decodificarEscalada(new Uint8Array(0));
  escalada.uid = "ESC_01";
  escalada.mapas = [mapaVia];
  escalada.betas = [
    {
      url: "https://youtube.com/watch?v=abc",
      titulo: "Beta Rapa Nui",
      fonte: FonteMidia_Enum.YOUTUBE,
    },
  ];

  const previa = extrairPreviaMapaEscaladaVitrine({
    croqui,
    picoPai: pico,
    grupoPai: null,
    setorPai: setor,
    escalada,
  });

  assert(previa !== null);
  assertEquals(
    previa.urlImagem,
    "https://serving.arestaclimb.com/v4/serra-do-cipo/imagens/via_dedicada.webp?v=hash_via_1"
  );
  assertEquals(previa.larguraMapa, 1080);
  assertEquals(previa.alturaMapa, 1920);
  assertEquals(previa.janelaSpotlight, null);
  assertEquals(previa.totalMapasExtrasEscalada, 1);
  assertEquals(previa.totalOutrosMapasSetor, 1);
  assertEquals(previa.totalBetas, 1);
  assertEquals(
    previa.textoBarraConversao,
    "Prévia estática · Abra com zoom + mais 1 mapa desta escalada, 1 vídeo de beta e modo offline no App →"
  );
  assertEquals(previa.elementosDestaque.length, 1);
  assertEquals(previa.elementosDestaque[0], {
    tipo: "linha",
    caminhoSvg: "M 500 1700 L 520 400",
    estilo: LinhaTrajeto_EstiloTraco.TRACEJADO,
    espessura: 4,
    corBase: "#FFD600",
    corDestaque: "#FF6D00",
    marcadores: [
      {
        x: 500,
        y: 1700,
        anguloGraus: 0,
        tipo: NoTrajeto_TipoNo.CIRCULO_IDENTIFICADOR,
        rotulo: "01",
        raio: 14,
        tamanhoFonte: 10,
      },
      {
        x: 520,
        y: 400,
        anguloGraus: 0,
        tipo: NoTrajeto_TipoNo.TOP_PARADA,
        rotulo: "",
        raio: 12,
        tamanhoFonte: 8,
      },
    ],
  });
});

Deno.test("extrairPreviaMapaEscaladaVitrine respeita hierarquia Setor -> Grupo -> Pico e gera spotlight em mapa compartilhado", () => {
  const croqui = criarCroquiBase();
  croqui.arquivos_externos = [
    { caminho: "imagens/setor.webp", checksum_sha256: "hash_s" },
    { caminho: "imagens/grupo.webp", checksum_sha256: "hash_g" },
    { caminho: "imagens/pico.webp", checksum_sha256: "hash_p" },
  ];

  const mapaPico = criarMapaTeste("imagens/pico.webp", 2400, 1600);
  mapaPico.pontos_de_interesse = [
    {
      uid: "POI_P",
      id: "p1",
      label: "",
      rotulo: "",
      texto_visivel: "B1",
      tamanho_fonte: 16,
      cor: "#00E5FF",
      preenchido: true,
      circulo: { x: 400, y: 500, raio: 30 },
    },
  ];
  mapaPico.referencias = [
    {
      alvo_uid: "ESC_ALVO",
      pontos_uids: ["POI_P"],
      ids: [],
      grupo: "",
      setor: "",
      escalada: "",
    },
    {
      alvo_uid: "ESC_OUTRA",
      pontos_uids: [],
      ids: [],
      grupo: "",
      setor: "",
      escalada: "",
    },
  ];

  const pico = decodificarPico(new Uint8Array(0));
  pico.mapas_gerais = { conteudo: { mapas: [mapaPico] } };

  const grupo = decodificarGrupo(new Uint8Array(0));
  const mapaGrupo = criarMapaTeste("imagens/grupo.webp", 2000, 1200);
  mapaGrupo.pontos_de_interesse = [
    {
      uid: "POI_G",
      id: "g1",
      label: "",
      rotulo: "",
      texto_visivel: "",
      tamanho_fonte: 0,
      cor: "#FF1744",
      preenchido: false,
      circulo: { x: 900, y: 600, raio: 40 },
    },
  ];
  mapaGrupo.referencias = [
    {
      alvo_uid: "ESC_ALVO",
      pontos_uids: ["POI_G"],
      ids: [],
      grupo: "",
      setor: "",
      escalada: "",
    },
  ];
  grupo.mapas = [mapaGrupo];

  const setor = decodificarSetor(new Uint8Array(0));
  const mapaSetor = criarMapaTeste("imagens/setor.webp", 1600, 1000);
  mapaSetor.pontos_de_interesse = [
    {
      uid: "POI_S",
      id: "s1",
      label: "",
      rotulo: "",
      texto_visivel: "Via 3",
      tamanho_fonte: 14,
      cor: "#FF00AA55",
      preenchido: false,
      circulo: { x: 800, y: 500, raio: 25 },
    },
  ];
  mapaSetor.referencias = [
    {
      alvo_uid: "ESC_ALVO",
      pontos_uids: ["POI_S"],
      ids: [],
      grupo: "",
      setor: "",
      escalada: "",
    },
  ];
  setor.mapas = [mapaSetor];

  const escalada = decodificarEscalada(new Uint8Array(0));
  escalada.uid = "ESC_ALVO";
  escalada.betas = [
    { url: "https://instagram.com/reel/1", titulo: "R1", fonte: FonteMidia_Enum.INSTAGRAM },
    { url: "https://tiktok.com/@a/video/2", titulo: "R2", fonte: FonteMidia_Enum.TIKTOK },
  ];

  // 1) Encontra primeiro em Setor.mapas (total K=3 => E=2 mapas extras da escalada)
  const previaSetor = extrairPreviaMapaEscaladaVitrine({
    croqui,
    picoPai: pico,
    grupoPai: grupo,
    setorPai: setor,
    escalada,
  });
  assert(previaSetor !== null);
  assert(previaSetor.urlImagem.includes("/imagens/setor.webp?v=hash_s"));
  assert(previaSetor.janelaSpotlight !== null);
  assert(previaSetor.janelaSpotlight.x < 775);
  assert(previaSetor.janelaSpotlight.y < 475);
  assert(previaSetor.janelaSpotlight.largura > 50);
  assert(previaSetor.janelaSpotlight.altura > 50);
  assertEquals(previaSetor.totalMapasExtrasEscalada, 2);
  assertEquals(
    previaSetor.textoBarraConversao,
    "Prévia estática · Abra com zoom + mais 2 mapas desta escalada, 2 vídeos de beta e modo offline no App →"
  );
  assertEquals(previaSetor.elementosDestaque[0], {
    tipo: "circulo",
    cx: 800,
    cy: 500,
    raio: 25,
    corBase: "#00AA55",
    corDestaque: "#FFD600",
    preenchido: false,
    textoVisivel: "Via 3",
    tamanhoFonte: 14,
  });

  // 2) Sem referência no Setor, cai para Grupo.mapas
  setor.mapas = [];
  const previaGrupo = extrairPreviaMapaEscaladaVitrine({
    croqui,
    picoPai: pico,
    grupoPai: grupo,
    setorPai: setor,
    escalada,
  });
  assert(previaGrupo !== null);
  assert(previaGrupo.urlImagem.includes("/imagens/grupo.webp?v=hash_g"));

  // 3) Sem Grupo, cai para Pico.mapas_gerais
  const previaPico = extrairPreviaMapaEscaladaVitrine({
    croqui,
    picoPai: pico,
    grupoPai: null,
    setorPai: setor,
    escalada,
  });
  assert(previaPico !== null);
  assert(previaPico.urlImagem.includes("/imagens/pico.webp?v=hash_p"));
});

Deno.test("extrairPreviaMapaEscaladaVitrine extrai formas quadrado, retângulo rotacionado, polígono e linha por nós de conteúdo ou ids legados", () => {
  const croqui = criarCroquiBase();
  croqui.arquivos_externos = [
    { caminho: "imagens/bloco.webp", checksum_sha256: "hash_bloco" },
  ];

  const mapa = criarMapaTeste("imagens/bloco.webp", 1200, 900);
  mapa.pontos_de_interesse = [
    {
      uid: "",
      id: "id_quad",
      label: "",
      rotulo: "",
      texto_visivel: "Q1",
      tamanho_fonte: 0,
      cor: "",
      preenchido: true,
      quadrado: { x: 200, y: 200, lado: 60 },
    },
    {
      uid: "UID_RET",
      id: "id_ret",
      label: "",
      rotulo: "",
      texto_visivel: "",
      tamanho_fonte: 18,
      cor: "invalida",
      preenchido: false,
      retangulo: {
        x: 500,
        y: 400,
        comprimento: 120,
        largura: 60,
        angulo_graus_x100: 3000,
      },
    },
    {
      uid: "UID_POLI",
      id: "id_poli",
      label: "",
      rotulo: "",
      texto_visivel: "Área",
      tamanho_fonte: 15,
      cor: "3366FF",
      preenchido: true,
      poligono: { coordenadas: [700, 200, 820, 220, 760, 340] },
    },
    {
      uid: "UID_LINHA_NOS",
      id: "id_nos",
      label: "",
      rotulo: "",
      texto_visivel: "",
      tamanho_fonte: 0,
      cor: "#FFD600",
      preenchido: false,
      linha: {
        estilo: LinhaTrajeto_EstiloTraco.SOLIDO,
        espessura: 0,
        conteudo: {
          nos: [
            {
              x: 300,
              y: 750,
              tipo: NoTrajeto_TipoNo.INICIO_AGACHADO,
              rotulo: "SS",
              raio: 0,
              tamanho_fonte: 0,
              cor: "",
            },
            {
              x: 340,
              y: 520,
              tipo: NoTrajeto_TipoNo.PASSAGEM,
              rotulo: "",
              raio: 0,
              tamanho_fonte: 0,
              cor: "",
            },
            {
              x: 360,
              y: 320,
              tipo: NoTrajeto_TipoNo.FIM_TOP,
              rotulo: "T",
              raio: 12,
              tamanho_fonte: 9,
              cor: "",
            },
          ],
        },
      },
    },
    {
      uid: "UID_LINHA_SEM_CAIXA",
      id: "id_sem_caixa",
      label: "",
      rotulo: "",
      texto_visivel: "",
      tamanho_fonte: 0,
      cor: "#FFD600",
      preenchido: false,
      linha: {
        estilo: LinhaTrajeto_EstiloTraco.PONTILHADO,
        espessura: 3,
        compilado: {
          caminho_svg: "M 100 800 C 110 600 130 400 140 250",
          marcadores: [],
        },
      },
    },
    {
      uid: "UID_VAZIO_IGNORADO",
      id: "id_vazio",
      label: "",
      rotulo: "",
      texto_visivel: "",
      tamanho_fonte: 0,
      cor: "",
      preenchido: false,
    },
  ];
  mapa.referencias = [
    {
      alvo_uid: "ESC_FORMAS",
      pontos_uids: [
        "UID_RET",
        "UID_POLI",
        "UID_LINHA_NOS",
        "UID_LINHA_SEM_CAIXA",
        "UID_VAZIO_IGNORADO",
      ],
      ids: ["id_quad"],
      grupo: "",
      setor: "",
      escalada: "",
    },
  ];

  const setor = decodificarSetor(new Uint8Array(0));
  setor.mapas = [mapa];
  const escalada = decodificarEscalada(new Uint8Array(0));
  escalada.uid = "ESC_FORMAS";

  const previa = extrairPreviaMapaEscaladaVitrine({
    croqui,
    picoPai: decodificarPico(new Uint8Array(0)),
    grupoPai: null,
    setorPai: setor,
    escalada,
  });

  assert(previa !== null);
  assertEquals(previa.elementosDestaque.length, 5);
  assertEquals(previa.elementosDestaque[0].tipo, "retangulo");
  assertEquals(previa.elementosDestaque[1], {
    tipo: "retangulo",
    cx: 500,
    cy: 400,
    largura: 120,
    altura: 60,
    anguloGraus: 30,
    corBase: "#FFD600",
    corDestaque: "#FF6D00",
    preenchido: false,
    textoVisivel: null,
    tamanhoFonte: 18,
  });
  assertEquals(previa.elementosDestaque[2], {
    tipo: "poligono",
    pontosSvg: "700,200 820,220 760,340",
    centroX: 760,
    centroY: 253,
    corBase: "#3366FF",
    corDestaque: "#FFD600",
    preenchido: true,
    textoVisivel: "Área",
    tamanhoFonte: 15,
  });
  assertEquals(previa.elementosDestaque[3], {
    tipo: "linha",
    caminhoSvg: "M 300 750 L 340 520 L 360 320",
    estilo: LinhaTrajeto_EstiloTraco.SOLIDO,
    espessura: 3,
    corBase: "#FFD600",
    corDestaque: "#FF6D00",
    marcadores: [
      {
        x: 300,
        y: 750,
        anguloGraus: 0,
        tipo: NoTrajeto_TipoNo.INICIO_AGACHADO,
        rotulo: "SS",
        raio: 12,
        tamanhoFonte: 8,
      },
      {
        x: 360,
        y: 320,
        anguloGraus: 0,
        tipo: NoTrajeto_TipoNo.FIM_TOP,
        rotulo: "T",
        raio: 12,
        tamanhoFonte: 9,
      },
    ],
  });
  assertEquals(previa.elementosDestaque[4].tipo, "linha");
  assert(previa.janelaSpotlight !== null);
});

Deno.test("extrairPreviaMapaEscaladaVitrine diferencia singular e plural para mapas do setor, betas não-vídeo e ausência de mapa válido", () => {
  const croqui = criarCroquiBase();
  croqui.arquivos_externos = [
    { caminho: "imagens/m1.webp", checksum_sha256: "h1" },
    { caminho: "imagens/m2.webp", checksum_sha256: "h2" },
    { caminho: "imagens/m3.webp", checksum_sha256: "h3" },
  ];

  const m1 = criarMapaTeste("imagens/m1.webp", 1000, 800);
  m1.referencias = [
    { alvo_uid: "ESC_1", pontos_uids: [], ids: [], grupo: "", setor: "", escalada: "" },
  ];
  const m2 = criarMapaTeste("imagens/m2.webp", 1000, 800);
  const m3 = criarMapaTeste("imagens/m3.webp", 1000, 800);
  const mInvalidoDimensao = criarMapaTeste("imagens/m1.webp", 0, 800);
  const mSemHash = criarMapaTeste("imagens/sem_hash.webp", 1000, 800);

  const pico = decodificarPico(new Uint8Array(0));
  const setor = decodificarSetor(new Uint8Array(0));
  const escalada = decodificarEscalada(new Uint8Array(0));
  escalada.uid = "ESC_1";

  // Caso A: E=0, M=0, B=0 (mapa único no setor, sem betas e sem spotlight por falta de geometria)
  setor.mapas = [mInvalidoDimensao, mSemHash, m1];
  const pUnico = extrairPreviaMapaEscaladaVitrine({
    croqui,
    picoPai: pico,
    grupoPai: null,
    setorPai: setor,
    escalada,
  });
  assert(pUnico !== null);
  assertEquals(pUnico.janelaSpotlight, null);
  assertEquals(
    pUnico.textoBarraConversao,
    "Prévia estática · Abra com zoom, vias vizinhas clicáveis e modo offline no App →"
  );
  assertFalse(pUnico.textoBarraConversao.includes("HD"));

  // Caso B: E=0, M=1, B=1 não-vídeo (BLOG)
  setor.mapas = [m1, m2];
  escalada.betas = [
    { url: "https://blog.exemplo/via", titulo: "Relato", fonte: FonteMidia_Enum.BLOG },
  ];
  const pMaisUmSetor = extrairPreviaMapaEscaladaVitrine({
    croqui,
    picoPai: pico,
    grupoPai: null,
    setorPai: setor,
    escalada,
  });
  assertEquals(
    pMaisUmSetor?.textoBarraConversao,
    "Prévia estática · Abra com zoom + mais 1 mapa deste setor, 1 beta e modo offline no App →"
  );

  // Caso C: E=0, M=2, B=2 mistos (FACEBOOK + BLOG => "2 betas")
  setor.mapas = [m1, m2, m3];
  escalada.betas = [
    { url: "https://fb.com/v1", titulo: "V1", fonte: FonteMidia_Enum.FACEBOOK },
    { url: "https://blog.exemplo/via", titulo: "Relato", fonte: FonteMidia_Enum.BLOG },
  ];
  const pMaisDoisSetor = extrairPreviaMapaEscaladaVitrine({
    croqui,
    picoPai: pico,
    grupoPai: null,
    setorPai: setor,
    escalada,
  });
  assertEquals(
    pMaisDoisSetor?.textoBarraConversao,
    "Prévia estática · Abra com zoom + mais 2 mapas deste setor, 2 betas e modo offline no App →"
  );

  // Caso D: Escalada não aparece em nenhum mapa válido => retorna null
  const escaladaSemMapa = decodificarEscalada(new Uint8Array(0));
  escaladaSemMapa.uid = "ESC_INEXISTENTE";
  assertEquals(
    extrairPreviaMapaEscaladaVitrine({
      croqui,
      picoPai: pico,
      grupoPai: null,
      setorPai: setor,
      escalada: escaladaSemMapa,
    }),
    null
  );
});

Deno.test("extrairBannerMapaThumbnailSetor, Grupo e Pico contam mapas únicos com singular/plural, preferem capa com SHA-256 e retornam null quando vazio", () => {
  const croqui = criarCroquiBase();
  croqui.arquivos_externos = [
    { caminho: "imagens/capa_setor.webp", checksum_sha256: "h_capa_s" },
    { caminho: "imagens/capa_grupo.webp", checksum_sha256: "h_capa_g" },
    { caminho: "imagens/mapa_s1.webp", checksum_sha256: "h_ms1" },
    { caminho: "imagens/mapa_s2.webp", checksum_sha256: "h_ms2" },
    { caminho: "imagens/mapa_via.webp", checksum_sha256: "h_mvia" },
    { caminho: "imagens/mapa_pico.webp", checksum_sha256: "h_mpico" },
  ];

  const setorVazio = decodificarSetor(new Uint8Array(0));
  assertEquals(extrairBannerMapaThumbnailSetor(croqui, setorVazio), null);

  // Setor com 1 único mapa (singular) e capa com SHA-256
  const setor1 = decodificarSetor(new Uint8Array(0));
  setor1.caminho_imagem_capa = "imagens/capa_setor.webp";
  setor1.mapas = [criarMapaTeste("imagens/mapa_s1.webp")];
  assertEquals(extrairBannerMapaThumbnailSetor(croqui, setor1), {
    urlImagemFundo:
      "https://serving.arestaclimb.com/v4/serra-do-cipo/imagens/capa_setor.webp?v=h_capa_s",
    totalMapasInterativos: 1,
    textoBotao: "🗺 Abrir 1 mapa interativo deste setor no App",
  });

  // Setor com múltiplos mapas deduplicados (setor + escalada) e capa ausente -> usa 1º mapa
  const viaComMapa = decodificarEscalada(new Uint8Array(0));
  viaComMapa.mapas = [
    criarMapaTeste("imagens/mapa_s1.webp"),
    criarMapaTeste("imagens/mapa_via.webp"),
  ];
  const setorMultiplo = decodificarSetor(new Uint8Array(0));
  setorMultiplo.caminho_imagem_capa = "imagens/capa_sem_hash.webp";
  setorMultiplo.mapas = [
    criarMapaTeste("imagens/mapa_s1.webp"),
    criarMapaTeste("imagens/mapa_s2.webp"),
  ];
  setorMultiplo.escaladas = [viaComMapa];
  assertEquals(extrairBannerMapaThumbnailSetor(croqui, setorMultiplo), {
    urlImagemFundo:
      "https://serving.arestaclimb.com/v4/serra-do-cipo/imagens/mapa_s1.webp?v=h_ms1",
    totalMapasInterativos: 3,
    textoBotao: "🗺 Abrir os 3 mapas interativos deste setor no App",
  });

  // Grupo vazio -> null; Grupo com 1 mapa singular; Grupo com múltiplos mapas
  const grupoVazio = decodificarGrupo(new Uint8Array(0));
  assertEquals(extrairBannerMapaThumbnailGrupo(croqui, grupoVazio), null);

  const grupoSingular = decodificarGrupo(new Uint8Array(0));
  grupoSingular.setores = [{ conteudo: setor1 }];
  assertEquals(extrairBannerMapaThumbnailGrupo(croqui, grupoSingular), {
    urlImagemFundo:
      "https://serving.arestaclimb.com/v4/serra-do-cipo/imagens/capa_setor.webp?v=h_capa_s",
    totalMapasInterativos: 1,
    textoBotao: "🗺 Abrir 1 mapa interativo deste grupo no App",
  });

  const grupoMultiplo = decodificarGrupo(new Uint8Array(0));
  grupoMultiplo.caminho_imagem_capa = "imagens/capa_grupo.webp";
  grupoMultiplo.setores = [{ conteudo: setorMultiplo }, { caminho: "externo.yaml" }];
  assertEquals(extrairBannerMapaThumbnailGrupo(croqui, grupoMultiplo), {
    urlImagemFundo:
      "https://serving.arestaclimb.com/v4/serra-do-cipo/imagens/capa_grupo.webp?v=h_capa_g",
    totalMapasInterativos: 3,
    textoBotao: "🗺 Abrir os 3 mapas interativos deste grupo no App",
  });

  // Pico vazio -> null; Pico com 1 mapa singular; Pico com múltiplos mapas (geral + grupo + setor direto)
  assertEquals(extrairBannerMapaThumbnailPico(croqui), null);

  const picoSingular = decodificarPico(new Uint8Array(0));
  picoSingular.mapas_gerais = {
    conteudo: { mapas: [criarMapaTeste("imagens/mapa_pico.webp")] },
  };
  croqui.picos = [picoSingular];
  assertEquals(extrairBannerMapaThumbnailPico(croqui), {
    urlImagemFundo:
      "https://serving.arestaclimb.com/v4/serra-do-cipo/imagens/mapa_pico.webp?v=h_mpico",
    totalMapasInterativos: 1,
    textoBotao: "🗺 Abrir 1 mapa interativo deste pico no App",
  });

  picoSingular.setores_ou_grupos = [
    { grupo: { conteudo: grupoMultiplo } },
    { setor: { conteudo: setor1 } },
  ];
  assertEquals(extrairBannerMapaThumbnailPico(croqui), {
    urlImagemFundo:
      "https://serving.arestaclimb.com/v4/serra-do-cipo/imagens/mapa_pico.webp?v=h_mpico",
    totalMapasInterativos: 4,
    textoBotao: "🗺 Abrir os 4 mapas interativos deste pico no App",
  });
});

Deno.test("extrator_previa_mapa_vitrine: localiza banners e barra de conversao em 9 idiomas, aplica resolverTextoPoi e usa dual-read v4 raiz sem duplicar picos[0]", () => {
  const croquiV4 = criarCroquiBase("serra-do-cipo");
  croquiV4.arquivos_externos = [
    { caminho: "imagens/geral_v4.webp", checksum_sha256: "h_gv4" },
    { caminho: "imagens/setor_v4.webp", checksum_sha256: "h_sv4" },
    { caminho: "imagens/legado_duplicado.webp", checksum_sha256: "h_leg" },
  ];

  const mapaGeral = criarMapaTeste("imagens/geral_v4.webp", 1600, 1000);
  const mapaSetor = criarMapaTeste("imagens/setor_v4.webp", 1600, 1000);
  mapaSetor.pontos_de_interesse = [
    {
      uid: "POI_TRAD_001",
      id: "p1",
      label: "",
      rotulo: "",
      texto_visivel: "Início da via",
      tamanho_fonte: 14,
      cor: "#FFD600",
      preenchido: false,
      circulo: { x: 800, y: 500, raio: 30 },
    },
  ];
  mapaSetor.referencias = [
    {
      alvo_uid: "ESC_V4_000001",
      pontos_uids: ["POI_TRAD_001"],
      ids: [],
      grupo: "",
      setor: "",
      escalada: "",
    },
  ];

  const setorV4 = decodificarSetor(new Uint8Array(0));
  setorV4.mapas = [mapaSetor];
  const escV4 = decodificarEscalada(new Uint8Array(0));
  escV4.uid = "ESC_V4_000001";
  setorV4.escaladas = [escV4];

  croquiV4.mapas_gerais = { conteudo: { mapas: [mapaGeral] } };
  croquiV4.setores_ou_grupos = [{ setor: { conteudo: setorV4 } }];
  // Espelho dual-write legado em picos[0]: não pode ser recontado quando v4 raiz existe
  const picoEspelho = decodificarPico(new Uint8Array(0));
  picoEspelho.mapas_gerais = {
    conteudo: { mapas: [criarMapaTeste("imagens/legado_duplicado.webp")] },
  };
  croquiV4.picos = [picoEspelho];

  const bannerPicoEn = extrairBannerMapaThumbnailPico(croquiV4, "en");
  assertEquals(bannerPicoEn, {
    urlImagemFundo:
      "https://serving.arestaclimb.com/v4/serra-do-cipo/imagens/geral_v4.webp?v=h_gv4",
    totalMapasInterativos: 2,
    textoBotao: "🗺 Open all 2 interactive maps of this crag in the App",
  });

  const previaEn = extrairPreviaMapaEscaladaVitrine({
    croqui: croquiV4,
    picoPai: null,
    grupoPai: null,
    setorPai: setorV4,
    escalada: escV4,
    idioma: "en",
    resolverTextoPoi: (uid, orig) =>
      uid === "POI_TRAD_001" ? "Route start" : orig,
  });
  assert(previaEn !== null);
  assert(previaEn.textoBarraConversao.includes("Static preview"));
  assertEquals(
    previaEn.elementosDestaque[0].tipo === "circulo"
      ? previaEn.elementosDestaque[0].textoVisivel
      : "",
    "Route start"
  );
});
